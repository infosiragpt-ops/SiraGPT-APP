'use strict';

// Stream this TARGET checkout's script into the old or new backend container.
// The expected catalog hash is an explicit CLI argument from TARGET, never
// inferred from the live backend's release or its runtime-verification module.
const path = require('node:path');
const CATALOG_MARKER = 'SIRA_RELEASE_CATALOG ';
// verify_env.py imports ~260 libraries, in batches, on the session's single CPU.
const ENV_TIMEOUT_MS = 300000;

class ReleaseVerificationError extends Error {
  constructor(code, detail = '') { super(code); this.code = code; if (detail) this.detail = detail; }
}
const fail = (code, detail) => { throw new ReleaseVerificationError(code, detail); };
const count = (value, max = 512) => Number.isInteger(value) && value >= 0 && value <= max;
const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

function buildCatalogProbe(digest, catalogPath = '/opt/sira/capabilities.json') {
  if (!/^[0-9a-f]{64}$/.test(digest || '')) fail('invalid_expected_catalog');
  return `import hashlib, json, sys
try:
    with open(${JSON.stringify(catalogPath)}, 'rb') as handle:
        raw = handle.read(262145)
    if len(raw) > 262144 or hashlib.sha256(raw).hexdigest() != ${JSON.stringify(digest)}:
        raise ValueError('catalog mismatch')
    catalog = json.loads(raw)
    entries = catalog['python']
    proofs = sorted({entry['proof'] for entry in entries if 'proof' in entry})
    report = {'digest': hashlib.sha256(raw).hexdigest(), 'python': len(entries),
              'cli': len(catalog['cli']), 'node': len(catalog['node']), 'proofs': proofs,
              'libraries': sum('proof' in entry for entry in entries)}
    print(${JSON.stringify(CATALOG_MARKER)} + json.dumps(report, separators=(',', ':')))
except Exception:
    print('SIRA_RELEASE_CATALOG_FAILED')
    sys.exit(1)
`;
}

function checkedOutput(result, maxBytes, code) {
  if (result?.exitCode !== 0 || result?.timedOut || result?.aborted
    || typeof result?.stdout !== 'string' || Buffer.byteLength(result.stdout) > maxBytes) fail(code);
  return result.stdout.trim();
}

function parseCatalog(result, digest) {
  const output = checkedOutput(result, 8192, 'catalog_check_failed');
  if (!output.startsWith(CATALOG_MARKER)) fail('catalog_check_failed');
  let value;
  try { value = JSON.parse(output.slice(CATALOG_MARKER.length)); } catch { fail('catalog_check_failed'); }
  if (!value || value.digest !== digest || !count(value.python) || value.python < 1
    || !count(value.cli) || !count(value.node) || !count(value.libraries) || value.libraries < 1
    || value.libraries > value.python || !Array.isArray(value.proofs) || !value.proofs.length
    || value.proofs.length > value.libraries
    || value.proofs.some((id) => typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))
    || new Set(value.proofs).size !== value.proofs.length) fail('catalog_check_failed');
  return value;
}

/**
 * Which proofs failed and with what error class, for the release log. Only
 * catalog-style ids and exception class names leave the sandbox, never messages.
 */
function proofFailureDetail(result) {
  if (result?.timedOut) return 'timeout';
  const exit = `exit=${Number.isInteger(result?.exitCode) ? result.exitCode : 'none'}`;
  let report;
  try { report = JSON.parse(String(result?.stdout || '')); } catch { return `${exit} no_report`; }
  const failed = (Array.isArray(report?.proofs) ? report.proofs : []).filter((proof) => proof && proof.ok !== true)
    .slice(0, 32).map((proof) => {
      const id = /^[a-z0-9][a-z0-9-]{0,63}$/.test(proof.id) ? proof.id : 'unknown';
      const kind = String(proof.error || '').match(/^([A-Za-z_]{1,60}):/);
      return `${id}:${kind ? kind[1] : 'failed'}`;
    });
  return failed.length ? `${exit} ${failed.join(',')}` : `${exit} report_mismatch`;
}

function parseProofs(result, catalog) {
  const output = checkedOutput(result, 65536, 'functional_proof_failed');
  let value;
  try { value = JSON.parse(output); } catch { fail('functional_proof_failed'); }
  if (!value || value.ok !== true || value.complete === false || value.skipped || !count(value.checks, 100000) || value.checks < 1
    || value.libraries !== catalog.libraries || !Array.isArray(value.proofs)
    || value.proofs.length !== catalog.proofs.length) fail('functional_proof_failed');
  const ids = new Set();
  let checks = 0;
  for (const proof of value.proofs) {
    if (!proof || proof.ok !== true || proof.complete === false || proof.skipped || !catalog.proofs.includes(proof.id) || ids.has(proof.id)
      || !count(proof.checks, 100000) || proof.checks < 1
      || !Array.isArray(proof.artifacts) || !proof.artifacts.length
      || proof.artifacts.some((name) => typeof name !== 'string' || !name || name.length > 255)) fail('functional_proof_failed');
    ids.add(proof.id);
    checks += proof.checks;
  }
  if (checks !== value.checks) fail('functional_proof_failed');
  return { proofs: ids.size, checks };
}

const spssSource = [
  'import os, tempfile, pandas as pd, pyreadstat',
  'columns = [f"P{i:02d}" for i in range(1, 21)]',
  'frame = pd.DataFrame([[row * 100 + col for col in range(20)] for row in range(20)], columns=columns)',
  'with tempfile.NamedTemporaryFile(suffix=".sav", dir="/workspace", delete=False) as handle: path = handle.name',
  'try:',
  '    pyreadstat.write_sav(frame, path, column_labels={name: f"Pregunta {i}" for i, name in enumerate(columns, 1)})',
  '    restored, meta = pyreadstat.read_sav(path)',
  '    assert restored.shape == (20, 20)',
  '    assert restored.to_numpy().tolist() == frame.to_numpy().tolist()',
  '    assert sum(bool(label) for label in (meta.column_labels or [])) == 20',
  '    print("SPSS_RUNTIME_OK")',
  'finally:',
  '    os.unlink(path)',
].join('\n');

async function verifySandboxRelease(expectedDigest, { createSandbox } = {}) {
  const probe = buildCatalogProbe(expectedDigest); // validate before allocating
  let sandbox;
  try {
    const create = createSandbox || require(path.join(process.cwd(), 'src/services/doc-agent/sandbox')).createSandbox;
    sandbox = await create(); // no persistKey: probes never touch a user's files
    if (!['remote', 'docker'].includes(sandbox?.driver)) fail('sandbox_not_isolated');
    const catalog = parseCatalog(await sandbox.exec(`/usr/bin/python3 -I -s -c ${shellQuote(probe)}`, { timeoutMs: 10000 }), expectedDigest);
    // Hash agreement binds the image's own version/import checker and required
    // proof IDs to TARGET even when the calling backend is the previous release.
    const env = await sandbox.exec('SIRA_CAPABILITIES=/opt/sira/capabilities.json /usr/bin/python3 -E -s /opt/sira/verify_env.py', { timeoutMs: ENV_TIMEOUT_MS });
    if (checkedOutput(env, 8192, 'environment_check_failed')
      !== `SIRA_ENV_OK python=${catalog.python} cli=${catalog.cli} node=${catalog.node}`) fail('environment_check_failed');
    const spss = await sandbox.exec(`/usr/bin/python3 -I -s -c ${shellQuote(spssSource)}`, { timeoutMs: 30000 });
    if (checkedOutput(spss, 1024, 'spss_check_failed') !== 'SPSS_RUNTIME_OK') fail('spss_check_failed');
    const result = await sandbox.exec('/usr/bin/python3 -E -s /opt/sira/smoke_precision.py /workspace/tmp/release-proof --catalog /opt/sira/capabilities.json', { timeoutMs: 180000 });
    let verified;
    try { verified = parseProofs(result, catalog); } catch (error) { fail(error.code, proofFailureDetail(result)); }
    return { ok: true, driver: sandbox.driver, catalog: expectedDigest,
      python: catalog.python, libraries: catalog.libraries, ...verified };
  } catch (error) {
    if (error instanceof ReleaseVerificationError) throw error;
    fail('sandbox_transport_failed');
  } finally {
    try { await sandbox?.destroy(); } catch { fail('sandbox_cleanup_failed'); }
  }
}

async function main(args = process.argv.slice(2)) {
  try {
    if (args.length !== 1) fail('expected_catalog_argument_required');
    const result = await verifySandboxRelease(args[0]);
    const codeRunner = await verifyIsolatedCodeRunner();
    const documentRuntime = await verifyDocumentRuntime();
    const fields = await verifyProfessionalFields();
    process.stdout.write(`SIRA_SANDBOX_RELEASE_OK ${JSON.stringify({ ...result, codeRunner, ...(documentRuntime ? { documentRuntime } : {}), fields })}\n`);
  } catch (error) {
    // Never replay raw process output, endpoint, keys or session details.
    const code = error instanceof ReleaseVerificationError ? error.code : 'verification_failed';
    const detail = error instanceof ReleaseVerificationError && error.detail ? ` (${error.detail})` : '';
    process.stderr.write(`SIRA_SANDBOX_RELEASE_FAILED ${code}${detail}\n`);
    process.exitCode = 1;
  }
}

// The chat's python_exec / bash_exec / create_document run model-authored
// code through agents/isolated-code-runner.js in production. Prove that exact
// path end to end (container, stdin, file read-back, isolated driver) in the
// release's own backend. A backend that predates the runner (the pre-publish
// probe runs in the previous release) or an operator rollback to host mode
// reports its status instead of failing.
const codeRunnerSource = [
  'import os, sys, pandas as pd',
  'frame = pd.DataFrame({"a": [1, 2], "b": [3, 4]})',
  'os.makedirs("out", exist_ok=True)',
  'frame.to_csv("out/proof.csv", index=False)',
  'print("CODE_RUNNER_OK", sys.stdin.read().strip(), int(frame.values.sum()))',
].join('\n');

async function verifyIsolatedCodeRunner({ loadRunner, env = process.env } = {}) {
  let runner;
  try {
    runner = loadRunner ? loadRunner() : require(path.join(process.cwd(), 'src/services/agents/isolated-code-runner'));
  } catch (error) {
    if (error && error.code === 'MODULE_NOT_FOUND') return { status: 'not_in_release' };
    fail('code_runner_failed');
  }
  if (typeof runner?.runIsolated !== 'function' || typeof runner?.resolveCodeExecutionMode !== 'function') fail('code_runner_failed');
  if (runner.resolveCodeExecutionMode(env) !== 'isolated') return { status: 'host_mode' };
  let result;
  try {
    result = await runner.runIsolated({
      language: 'python',
      source: codeRunnerSource,
      stdin: 'proof',
      timeoutMs: 60000,
      collect: ['out/proof.csv'],
      persistKey: null, // probes never touch a user's files
      env,
    });
  } catch {
    fail('code_runner_failed');
  }
  const driver = result?.isolation?.driver;
  if (!['remote', 'docker'].includes(driver)) fail('code_runner_not_isolated');
  const csv = result?.collected?.['out/proof.csv'];
  if (result.ok !== true || String(result.stdout || '').trim() !== 'CODE_RUNNER_OK proof 10'
    || !Buffer.isBuffer(csv) || csv.toString('utf8').replace(/\r/g, '') !== 'a,b\n1,3\n2,4\n') fail('code_runner_failed');
  const workspace = await verifyWorkspaceComputer(runner, env);
  return { status: 'ok', driver, gvisor: Boolean(result.isolation.gvisor), ...(workspace ? { workspace } : {}) };
}

// The chat's computer mode (python_exec / bash_exec): staged uploads, a real
// bash, and files written to outputs/ handed back by the change detector.
// Exercised through the REAL driver of this release, on an ephemeral
// workspace (persistKey null: no user's files). Reported, never fatal: the
// pre-publish probe runs in the previous backend, and a failure here must
// not block shipping its fix. Older runners without the mode report nothing.
const workspaceSource = [
  'set -e',
  'test -f uploads/probe.txt',
  'tr a-z A-Z < uploads/probe.txt > outputs/probe-out.txt',
  'printf "WORKSPACE_OK %s\\n" "$(wc -l < uploads/probe.txt | tr -d \' \')"',
].join('\n');

async function verifyWorkspaceComputer(runner, env) {
  if (typeof runner.OUTBOX_DETECTOR !== 'string') return null;
  try {
    const result = await runner.runIsolated({
      language: 'bash',
      source: workspaceSource,
      timeoutMs: 60000,
      workdir: 'workspace',
      stage: [{ rel: 'uploads/probe.txt', buffer: Buffer.from('sira probe\n') }],
      outbox: { dir: 'outputs' },
      persistKey: null,
      env,
    });
    if (result?.ok !== true) return 'failed:run';
    if (String(result.stdout || '').trim() !== 'WORKSPACE_OK 1') return 'failed:stdout';
    const files = Array.isArray(result?.outbox?.files) ? result.outbox.files : [];
    const out = files.find((file) => file && file.rel === 'probe-out.txt');
    if (!out || !Buffer.isBuffer(out.buffer) || out.buffer.toString('utf8') !== 'SIRA PROBE\n') return 'failed:outbox';
    return 'ok';
  } catch {
    return 'failed:error';
  }
}

// The document agent checks every workspace with its own runtime probe
// (agent-runner/runtime-verification.js: promised packages in range, no
// shadowing user installs, promised CLI tools). A failure there fails EVERY
// document turn, so prove it against the real driver on each release, in a
// sandbox of its own (no user's files). Reported, never fatal; omitted by a
// backend that predates the module.
async function verifyDocumentRuntime({ loadVerifier, createSandbox } = {}) {
  let verifier;
  try {
    verifier = loadVerifier ? loadVerifier() : require(path.join(process.cwd(), 'src/services/agent-runner/runtime-verification'));
  } catch {
    return null;
  }
  if (!verifier || typeof verifier.verifySandboxRuntime !== 'function') return null;
  let sandbox;
  try {
    const create = createSandbox || require(path.join(process.cwd(), 'src/services/doc-agent/sandbox')).createSandbox;
    sandbox = await create();
    const result = await verifier.verifySandboxRuntime(sandbox);
    if (!result || result.verified !== true) return `unverified:${String(result?.reason || 'unknown').replace(/[^a-z_]/gi, '').slice(0, 40)}`;
    return result.catalogMatches === false ? 'verified_newer_image' : 'verified';
  } catch (error) {
    return `failed:${String(error?.reason || error?.code || 'error').replace(/[^a-z_]/gi, '').slice(0, 40)}`;
  } finally {
    try { await sandbox?.destroy(); } catch { /* reported above or harmless */ }
  }
}

// Real deliverables from the professional fields, produced and reopened in a
// live session of this release (its own limits, no network). Each field reports
// "ok" or the error type; reported, never fatal: the imports, versions and
// precision proofs above already gate the release, and the image build ran the
// whole suite.
const fieldsSource = [
  'import json, os, subprocess, tempfile',
  'report = {}',
  'work = tempfile.mkdtemp(dir="/workspace")',
  'os.chdir(work)',
  'def run(*cmd): subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=100)',
  'def latex():',
  '    from pypdf import PdfReader',
  '    open("t.tex", "w").write(r"\\documentclass{article}\\usepackage[spanish]{babel}\\begin{document}Resumen de la investigaci\\\'on\\end{document}")',
  '    run("pdflatex", "-interaction=nonstopmode", "t.tex")',
  '    assert "Resumen" in PdfReader("t.pdf").pages[0].extract_text()',
  'def gis():',
  '    import geopandas as gpd',
  '    from shapely.geometry import Point',
  '    gpd.GeoDataFrame({"n": ["Lima"]}, geometry=[Point(-77.03, -12.05)], crs=4326).to_file("m.gpkg")',
  '    assert gpd.read_file("m.gpkg").loc[0, "n"] == "Lima"',
  'def statistics():',
  '    import pandas as pd, pingouin as pg',
  '    frame = pd.DataFrame({"x": [1, 2, 3, 4, 5, 6], "y": [2, 1, 4, 3, 6, 5]})',
  '    pg.corr(frame.x, frame.y).to_excel("c.xlsx")',
  '    assert len(pd.read_excel("c.xlsx")) == 1',
  'def ml():',
  '    import lightgbm as lgb, numpy as np',
  '    x = np.arange(200, dtype=float).reshape(-1, 1)',
  '    model = lgb.LGBMRegressor(n_estimators=5, n_jobs=1, verbose=-1).fit(x, x[:, 0])',
  '    model.booster_.save_model("m.txt")',
  '    assert lgb.Booster(model_file="m.txt").num_trees() == 5',
  'def nlp():',
  '    import spacy',
  '    assert len(spacy.load("es_core_news_sm")("La tesis analiza datos.")) == 5',
  'def speech():',
  '    import soundfile',
  '    run("espeak-ng", "-v", "es", "-w", "v.wav", "hola")',
  '    assert soundfile.info("v.wav").frames > 0',
  'for name, check in (("latex", latex), ("gis", gis), ("statistics", statistics), ("ml", ml), ("nlp", nlp), ("speech", speech)):',
  '    try:',
  '        check()',
  '        report[name] = "ok"',
  '    except BaseException as error:',
  '        report[name] = type(error).__name__[:40]',
  'print("SIRA_FIELDS " + json.dumps(report))',
].join('\n');

async function verifyProfessionalFields({ createSandbox } = {}) {
  let sandbox;
  try {
    const create = createSandbox || require(path.join(process.cwd(), 'src/services/doc-agent/sandbox')).createSandbox;
    sandbox = await create();
    const result = await sandbox.exec(`/usr/bin/python3 -E -s -c ${shellQuote(fieldsSource)}`, { timeoutMs: 240000 });
    const line = String(result?.stdout || '').split('\n').find((entry) => entry.startsWith('SIRA_FIELDS '));
    if (!line) return result?.timedOut ? 'failed:timeout' : 'failed:no_report';
    const report = JSON.parse(line.slice('SIRA_FIELDS '.length));
    return Object.fromEntries(Object.entries(report).slice(0, 12)
      .map(([name, status]) => [name.replace(/[^a-z]/g, ''), String(status).replace(/[^A-Za-z]/g, '').slice(0, 40)]));
  } catch {
    return 'failed:error';
  } finally {
    try { await sandbox?.destroy(); } catch { /* the session TTL cleans up */ }
  }
}

if (require.main === module || module.id === '[stdin]') main();
module.exports = {
  verifySandboxRelease, verifyIsolatedCodeRunner, verifyWorkspaceComputer, verifyDocumentRuntime, verifyProfessionalFields, fieldsSource, buildCatalogProbe, parseCatalog, parseProofs, proofFailureDetail, CATALOG_MARKER,
};
