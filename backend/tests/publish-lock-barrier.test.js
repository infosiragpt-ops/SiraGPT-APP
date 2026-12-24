'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const LOCK_HELPER = path.join(ROOT, 'deploy/iliagpt/publish-lock.sh');
const ROLLBACK_SCRIPT = path.join(ROOT, 'deploy/iliagpt/rollback-reviewed.sh');
const PUBLISH_SCRIPT = path.join(ROOT, 'deploy/iliagpt/publish-reviewed.sh');
const ORCH_SCRIPT = path.join(ROOT, 'deploy/iliagpt/publish-computer-orchestrator.sh');
const WORKFLOW_FILE = path.join(ROOT, '.github/workflows/publish-production.yml');
const DB_BACKUP_WORKFLOW = path.join(ROOT, '.github/workflows/db-backup.yml');
const VOLUMES_BACKUP_WORKFLOW = path.join(ROOT, '.github/workflows/volumes-backup.yml');
const DB_RESTORE_DRILL_WORKFLOW = path.join(ROOT, '.github/workflows/db-restore-drill.yml');
const RUNTIME_HOST = require(path.join(ROOT, 'infra/doc-validation/install-runtime-host.cjs'));

const PRIOR_COMMIT = '1'.repeat(40);
const NEW_COMMIT = '2'.repeat(40);
const PRIOR_DOC_IMG = `sha256:${'a'.repeat(64)}`;
const NEW_DOC_IMG = `sha256:${'b'.repeat(64)}`;
const PRIOR_PRESERVE_SHA = 'c'.repeat(64);
const WRONG_PRESERVE_SHA = 'd'.repeat(64);
const CATALOG_SHA = 'e'.repeat(64);

function makeSandboxDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runLockHelper(args, env) {
  return spawnSync('bash', [LOCK_HELPER, ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
    timeout: 15000,
  });
}

function waitForFile(filePath, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (fs.existsSync(filePath)) return resolve();
      if (Date.now() > deadline) return reject(new Error(`Timed out waiting for ${filePath}`));
      setTimeout(poll, 25);
    };
    poll();
  });
}

function waitForExit(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr?.on('data', (d) => { stderr += d.toString('utf8'); });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`Process timed out after ${timeoutMs}ms\nstdout=${stdout}\nstderr=${stderr}`));
    }, timeoutMs);
    // «close», not «exit»: its last words may still be on their way.
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

const DOCKER_FIXTURE = `
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = process.env.FIXTURE_ROOT;
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const stateFile = path.join(root, 'state.json');
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(root, 'commands.jsonl'), JSON.stringify({ cmd: 'docker', args }) + '\\n');
const fail = (msg = 'fixture docker failure', code = 1) => { process.stderr.write(msg + '\\n'); process.exit(code); };

if (args[0] === 'compose') {
  const s = readState();
  if (args.includes('config') && args.includes('-q')) {
    if (cfg.composeConfigFail) fail('compose config fail');
    process.exit(0);
  }
  if (args.includes('stop')) {
    const svc = args[args.length - 1];
    if (svc === 'backend' && cfg.stopBackendFail) fail('stop backend fail');
    s.services[svc].running = false;
    writeState(s);
    process.exit(0);
  }
  if (args.includes('ps') && args.includes('-q')) {
    const svc = args[args.length - 1];
    if (cfg.composePsFail) fail('compose ps fail');
    if (s.services[svc] && s.services[svc].running) {
      process.stdout.write(svc + '-cid\\n');
    }
    process.exit(0);
  }
  if (args.includes('up')) {
    const idx = args.indexOf('never');
    const svcs = args.slice(idx + 1);
    if (svcs.includes('backend') && cfg.backendUpFail) fail('backend up fail');
    if (svcs.includes('runner') && cfg.runnerFrontendUpFail) fail('runner/frontend up fail');
    for (const svc of svcs) {
      s.services[svc].running = true;
      s.services[svc].healthy = !(cfg.unhealthyService === svc);
      if (svc === 'backend') {
        s.liveCommit = cfg.rollbackBackendCommit || cfg.targetCommit;
      }
    }
    writeState(s);
    process.exit(0);
  }
  fail('unexpected compose args: ' + args.join(' '));
}

if (args[0] === 'ps') {
  const s = readState();
  if (args.includes('-a')) {
    if (cfg.dockerPsAFail) fail('docker ps -a failed');
    const filterArg = args[args.indexOf('--filter') + 1] || '';
    const m = filterArg.match(/^name=\\^\\/(.+)\\$$/);
    const name = m ? m[1] : '';
    if (s.containers[name]) process.stdout.write(name + '\\n');
    process.exit(0);
  }
  if (args.includes('-q')) {
    if (cfg.drainPsFail) fail('docker ps ancestor error');
    if (cfg.pauseOnDrain) {
      fs.writeFileSync(path.join(root, 'drain-entered'), '1');
      if (cfg.pauseMs) {
        const end = Date.now() + cfg.pauseMs;
        while (Date.now() < end) {}
      }
    }
    if (s.drainPollsLeft > 0) {
      s.drainPollsLeft -= 1;
      writeState(s);
      for (const e of s.ephemeral) process.stdout.write(e.id + '\\n');
      process.exit(0);
    }
    if (cfg.stuckEphemeral) {
      for (const e of s.ephemeral) process.stdout.write(e.id + '\\n');
    }
    process.exit(0);
  }
  if (cfg.drainAllPsFail) fail('docker ps format error');
  if (s.drainPollsLeft > 0 || cfg.stuckEphemeral) {
    for (const e of s.ephemeral) process.stdout.write(e.id + ' ' + e.image + ' ' + e.name + '\\n');
  }
  process.exit(0);
}

if (args[0] === 'top') {
  if (cfg.dockerTopFail) fail('docker top failed');
  if (cfg.pauseOnPreflight) {
    fs.writeFileSync(path.join(root, 'preflight-entered'), '1');
    if (cfg.pauseMs) {
      const end = Date.now() + cfg.pauseMs;
      while (Date.now() < end) {}
    }
  }
  let out = 'UID PID CMD\\n1000 10 /runner/bin/Runner.Listener\\n';
  if (cfg.activeRunnerWorker) out += '1000 22 /runner/bin/Runner.Worker spawnclient\\n';
  process.stdout.write(out);
  process.exit(0);
}

if (args[0] === 'stop') {
  const name = args[1];
  const s = readState();
  if (name === cfg.runnerContainer && cfg.stopRunnerFail) fail('stop runner fail');
  if (name === cfg.sandboxContainer && cfg.stopSandboxFail) fail('stop sandbox fail');
  if (s.containers[name]) {
    s.containers[name].status = 'exited';
    writeState(s);
  }
  process.exit(0);
}

if (args[0] === 'start') {
  const name = args[1];
  const s = readState();
  if (name === cfg.runnerContainer && cfg.startRunnerFail) fail('start runner fail');
  if (name === cfg.sandboxContainer && cfg.startSandboxFail) fail('start sandbox fail');
  if (s.containers[name]) {
    s.containers[name].status = 'running';
    writeState(s);
  }
  process.exit(0);
}

if (args[0] === 'inspect') {
  const fmt = args[args.indexOf('--format') + 1] || '';
  const target = args[args.length - 1];
  const s = readState();
  if (target.endsWith('-cid')) {
    const svc = target.replace(/-cid$/, '');
    const st = s.services[svc];
    if (!st) fail('unknown service cid');
    const health = st.healthy ? 'healthy' : 'unhealthy';
    process.stdout.write((st.running ? 'running' : 'exited') + ' ' + health + '\\n');
    process.exit(0);
  }
  if (s.containers[target]) {
    if (fmt.includes('.State.Status')) {
      process.stdout.write(s.containers[target].status + '\\n');
      process.exit(0);
    }
  }
  fail('unknown inspect target: ' + target);
}

if (args[0] === 'image' && args[1] === 'inspect') {
  const ref = args[args.length - 1];
  const s = readState();
  if (ref === 'siragpt-doc-sandbox:latest') {
    process.stdout.write(s.docSandboxLatest + '\\n');
    process.exit(0);
  }
  if (ref === cfg.priorDocSandbox) {
    if (cfg.missingPriorDocSandbox) fail('missing prior doc sandbox');
    process.stdout.write(cfg.priorDocSandbox + '\\n');
    process.exit(0);
  }
  if (ref.startsWith('iliagpt-')) {
    if (cfg.missingRollbackImage && ref.includes(cfg.missingRollbackImage)) fail('missing rollback image');
    process.stdout.write('sha256:' + '9'.repeat(64) + '\\n');
    process.exit(0);
  }
  fail('unknown image inspect: ' + ref);
}

if (args[0] === 'image' && args[1] === 'tag') {
  const src = args[2];
  const dst = args[3];
  const s = readState();
  if (cfg.retagFail) fail('retag fail');
  if (dst === 'siragpt-doc-sandbox:latest') {
    s.docSandboxLatest = cfg.wrongRetagDigest || src;
    s.retagged = true;
    writeState(s);
  }
  process.exit(0);
}

if (args[0] === 'run') {
  const s = readState();
  const isVerifyEnv = args.includes('/opt/sira/verify_env.py');
  if (isVerifyEnv) {
    if (cfg.verifyEnvFail) fail('verify_env failed');
    if (cfg.postRetagVerifyEnvFail && s.retagged) fail('post-retag verify_env failed');
    process.stdout.write('OK\\n');
    process.exit(0);
  }
  const cIdx = args.indexOf('-c');
  if (cIdx !== -1 && (args[cIdx + 1] || '').includes('sira_preserve.py')) {
    const sha = (cfg.postRetagWrongPreserveSha && s.retagged)
      ? cfg.postRetagWrongPreserveSha
      : (cfg.preserveShaReturned || cfg.priorPreserveSha);
    process.stdout.write(sha + '\\n');
    process.exit(0);
  }
  fail('unexpected docker run: ' + args.join(' '));
}

if (args[0] === 'exec') {
  const nodeIdx = args.indexOf('node');
  if (nodeIdx !== -1 && args[nodeIdx + 1] === '-e') {
    const script = args[nodeIdx + 2];
    const extra = args.slice(nodeIdx + 3);
    const stdinData = fs.readFileSync(0);
    const r = cp.spawnSync(process.execPath, ['-e', script, ...extra], { input: stdinData, encoding: 'utf8' });
    process.stdout.write(r.stdout || '');
    process.stderr.write(r.stderr || '');
    process.exit(r.status ?? 1);
  }
  if (nodeIdx !== -1 && args[nodeIdx + 1] === '-') {
    const expectedCatalog = args[nodeIdx + 2];
    fs.readFileSync(0); // drain stdin script
    if (cfg.sandboxRuntimeFail || expectedCatalog !== cfg.catalogSha) fail('sandbox runtime verification failed');
    process.stdout.write('SANDBOX_OK\\n');
    process.exit(0);
  }
  fail('unexpected docker exec: ' + args.join(' '));
}

fail('unexpected docker command: ' + args.join(' '));
`;

const CURL_FIXTURE = `
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.FIXTURE_ROOT;
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const state = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'));
const url = process.argv[process.argv.length - 1] || '';
fs.appendFileSync(path.join(root, 'commands.jsonl'), JSON.stringify({ cmd: 'curl', url }) + '\\n');
if (url.endsWith('/api/version')) {
  if (cfg.versionHttpFail) process.exit(22);
  process.stdout.write(JSON.stringify({ commit: state.liveCommit }) + '\\n');
  process.exit(0);
}
if (url.endsWith('/api/health/ready')) {
  if (cfg.readyHttpFail) {
    process.stdout.write(JSON.stringify({ status: 'degraded', checks: [] }) + '\\n');
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({
    status: 'healthy',
    checks: [
      { name: 'database', status: 'healthy', critical: true },
      { name: 'redis', status: 'healthy', critical: true },
      { name: 'migrations', status: 'healthy', critical: true },
    ],
  }) + '\\n');
  process.exit(0);
}
process.exit(22);
`;

function setupRollbackFixture(t, overrides = {}) {
  const dir = makeSandboxDir(t, 'siragpt-rollback-fixture-');
  const deploy = path.join(dir, 'deploy');
  const repo = path.join(dir, 'repo');
  const backup = path.join(deploy, 'backups', 'reviewed-111111111111-abc');
  const bin = path.join(dir, 'bin');
  const legacyLock = path.join(dir, 'tmp-legacy.lock');
  fs.mkdirSync(backup, { recursive: true });
  fs.mkdirSync(path.join(repo, 'backend/scripts'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });

  const envBefore = [
    'KEEP_ME_FIRST=alpha-value',
    `GIT_COMMIT=${NEW_COMMIT}`,
    'UNRELATED_SECRET=must-stay-untouched-999',
    'SIRAGPT_VERSION=reviewed-222222222222-new',
    'KEEP_ME_LAST=omega=with=equals',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(deploy, '.env'), envBefore, { mode: 0o600 });
  fs.writeFileSync(path.join(deploy, 'compose.yaml'), 'services:\n  backend: {}\n');
  fs.writeFileSync(
    path.join(backup, 'release.keys'),
    `GIT_COMMIT=${PRIOR_COMMIT}\nSIRAGPT_VERSION=reviewed-111111111111-prior\n`,
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(backup, 'rollback.yaml'),
    [
      'services:',
      '  runner:',
      '    image: iliagpt-runner:rollback-reviewed-111111111111-abc',
      '    pull_policy: never',
      '  backend:',
      '    image: iliagpt-backend:rollback-reviewed-111111111111-abc',
      '    pull_policy: never',
      '  frontend:',
      '    image: iliagpt-frontend:rollback-reviewed-111111111111-abc',
      '    pull_policy: never',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(repo, 'backend/scripts/verify-agent-sandbox-runtime.cjs'), '// stub probe\n');

  const config = {
    targetCommit: PRIOR_COMMIT,
    priorDocSandbox: PRIOR_DOC_IMG,
    priorPreserveSha: PRIOR_PRESERVE_SHA,
    catalogSha: CATALOG_SHA,
    runnerContainer: 'siragpt-github-runner',
    sandboxContainer: 'siragpt-sandbox',
    ...overrides,
  };
  const state = {
    liveCommit: NEW_COMMIT,
    docSandboxLatest: NEW_DOC_IMG,
    retagged: false,
    drainPollsLeft: overrides.drainPollsLeft ?? 1,
    ephemeral: overrides.ephemeral ?? [
      { id: 'ephem1', image: 'siragpt-doc-sandbox:latest', name: 'sira-doc-job1' },
    ],
    containers: {
      'siragpt-github-runner': { status: overrides.runnerInitialStatus ?? 'running' },
      'siragpt-sandbox': { status: overrides.sandboxInitialStatus ?? 'running' },
    },
    services: {
      runner: { running: true, healthy: true },
      backend: { running: true, healthy: true },
      frontend: { running: true, healthy: true },
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  fs.writeFileSync(path.join(dir, 'commands.jsonl'), '');
  fs.writeFileSync(path.join(bin, 'docker'), `#!${process.execPath}\n${DOCKER_FIXTURE}`, { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!${process.execPath}\n${CURL_FIXTURE}`, { mode: 0o700 });

  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    FIXTURE_ROOT: dir,
    SIRAGPT_DEPLOY_DIR: deploy,
    SIRAGPT_REPO_DIR: repo,
    SIRAGPT_LEGACY_LOCK: legacyLock,
    SIRAGPT_ORIGIN: 'https://fixture.local',
    SIRAGPT_LOCK_HELPER: LOCK_HELPER,
  };
  const baseArgs = [
    ROLLBACK_SCRIPT,
    '--backup', backup,
    '--target-commit', PRIOR_COMMIT,
    '--doc-sandbox-image', PRIOR_DOC_IMG,
    '--preserve-sha', PRIOR_PRESERVE_SHA,
    '--catalog-sha', CATALOG_SHA,
    '--drain-timeout', String(overrides.drainTimeout ?? 3),
    '--health-attempts', String(overrides.healthAttempts ?? 2),
    '--health-interval', '0',
  ];
  return {
    dir,
    deploy,
    repo,
    backup,
    bin,
    legacyLock,
    sharedLock: path.join(deploy, '.siragpt-publish.lock'),
    env,
    baseArgs,
    readCommands: () => fs.readFileSync(path.join(dir, 'commands.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    readState: () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')),
  };
}

// ---------------------------------------------------------------------------
// 1. Concurrent N-way race & cross-container shared barrier
// ---------------------------------------------------------------------------
// The mkdir of Ubuntu 26.04 (uutils): looks first, and when the folder appears
// meanwhile it says yes to the second one too.
const UUTILS_MKDIR = `#!/bin/bash
[[ ! -e $1 ]] || exit 1
sleep 0.05
/bin/mkdir "$1" 2>/dev/null || [[ -d $1 ]]
`;

for (const [system, mkdir] of [['', null], [' (mkdir of Ubuntu 26.04)', UUTILS_MKDIR]]) test(`N parallel contenders racing on publish-lock.sh produce exactly 1 winner and intact owner receipt${system}`, async (t) => {
  const dir = makeSandboxDir(t, 'siragpt-lock-race-');
  if (mkdir) fs.writeFileSync(path.join(dir, 'mkdir'), mkdir, { mode: 0o700 });
  const deploy = path.join(dir, 'deploy');
  fs.mkdirSync(deploy, { mode: 0o700 });
  const sharedLock = path.join(deploy, '.siragpt-publish.lock');

  const count = 12;
  const children = [];
  for (let i = 0; i < count; i++) {
    const child = spawn('bash', [
      LOCK_HELPER, 'acquire',
      '--holder', `contender-${i}`,
      '--target', NEW_COMMIT,
      '--check-legacy-absent',
    ], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        SIRAGPT_DEPLOY_DIR: deploy,
        // Distinct legacy paths emulate separate containers with private /tmp
        SIRAGPT_LEGACY_LOCK: path.join(dir, `container-tmp-${i}.lock`),
      },
    });
    children.push(waitForExit(child, 10000));
  }

  const results = await Promise.all(children);
  const winners = results.filter((r) => r.code === 0);
  const losers = results.filter((r) => r.code === 1);
  assert.equal(winners.length, 1, `expected exactly 1 winner, got ${winners.length}`);
  assert.equal(losers.length, count - 1, 'all other contenders must fail closed with rc=1');

  const match = winners[0].stdout.match(/^SIRAGPT_LOCK_TOKEN=([0-9a-f]{32})$/m);
  assert.ok(match, `winner must emit 32-hex token, got: ${winners[0].stdout}`);
  const token = match[1];
  const ownerStat = fs.statSync(path.join(sharedLock, 'owner'));
  assert.equal(ownerStat.mode & 0o777, 0o600, 'owner receipt must be 0600');
  const ownerBody = fs.readFileSync(path.join(sharedLock, 'owner'), 'utf8');
  assert.match(ownerBody, new RegExp(`^token=${token}$`, 'm'));

  // Forged token cannot release the winner's lock
  const badRelease = runLockHelper(['release', '--token', '0'.repeat(32)], {
    SIRAGPT_DEPLOY_DIR: deploy,
    SIRAGPT_LEGACY_LOCK: path.join(dir, 'unused.lock'),
  });
  assert.equal(badRelease.status, 2);
  assert.equal(fs.existsSync(sharedLock), true, 'forged token must not remove lock');

  // Winner token releases cleanly
  const okRelease = runLockHelper(['release', '--token', token], {
    SIRAGPT_DEPLOY_DIR: deploy,
    SIRAGPT_LEGACY_LOCK: path.join(dir, 'unused.lock'),
  });
  assert.equal(okRelease.status, 0, okRelease.stderr);
  assert.equal(fs.existsSync(sharedLock), false);
});

// ---------------------------------------------------------------------------
// 2. Old <-> New transition compatibility (zero self-deadlock, no orphan locks)
// ---------------------------------------------------------------------------
test('transition: pre-existing legacy /tmp lock blocks new acquire without leaking shared lock or deleting legacy lock', (t) => {
  const dir = makeSandboxDir(t, 'siragpt-lock-legacy-');
  const deploy = path.join(dir, 'deploy');
  const legacyLock = path.join(dir, 'legacy.lock');
  fs.mkdirSync(deploy);
  fs.mkdirSync(legacyLock);

  for (const flag of ['--with-legacy', '--check-legacy-absent']) {
    const res = runLockHelper(['acquire', '--holder', 'new-caller', flag], {
      SIRAGPT_DEPLOY_DIR: deploy,
      SIRAGPT_LEGACY_LOCK: legacyLock,
    });
    assert.equal(res.status, 1, `flag ${flag} must fail closed`);
    assert.equal(fs.existsSync(path.join(deploy, '.siragpt-publish.lock')), false, `flag ${flag} must not leak shared lock`);
    assert.equal(fs.existsSync(legacyLock), true, `flag ${flag} must not remove pre-existing legacy lock`);
  }
});

test('transition: workflow shared lock delegates cleanly to OLD publish.sh (no self-deadlock) while blocking bastion rollback', (t) => {
  const f = setupRollbackFixture(t);
  const sharedLock = f.sharedLock;
  const runnerLegacyLock = path.join(f.dir, 'runner-tmp.lock');
  const bastionLegacyLock = path.join(f.dir, 'bastion-tmp.lock');

  // Workflow acquires SHARED_LOCK with --check-legacy-absent (does NOT hold runner /tmp lock)
  const acq = runLockHelper(['acquire', '--holder', 'publish-production-workflow', '--target', NEW_COMMIT, '--check-legacy-absent'], {
    SIRAGPT_DEPLOY_DIR: f.deploy,
    SIRAGPT_LEGACY_LOCK: runnerLegacyLock,
  });
  assert.equal(acq.status, 0, acq.stderr);
  const token = acq.stdout.trim().replace(/^SIRAGPT_LOCK_TOKEN=/, '');

  // Concurrent bastion rollback (different container /tmp!) MUST be blocked by SHARED_LOCK
  const blockedRollback = spawnSync('bash', f.baseArgs, {
    env: { ...f.env, SIRAGPT_LEGACY_LOCK: bastionLegacyLock },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(blockedRollback.status, 1, blockedRollback.stdout + blockedRollback.stderr);
  assert.equal(f.readCommands().length, 0, 'blocked rollback must run zero docker/curl commands');
  assert.equal(fs.existsSync(bastionLegacyLock), false, 'blocked rollback must not leave bastion legacy lock');

  // Simulated OLD Lenovo /home/user/deployments/iliagpt/publish.sh (ignores SIRAGPT_LOCK_TOKEN, uses mkdir/rmdir on /tmp lock)
  const oldPublishRes = spawnSync('bash', ['-euo', 'pipefail', '-c', `
    LOCK="$1"
    mkdir "$LOCK"
    trap 'rmdir "$LOCK"' EXIT
    # While old publish.sh runs, SHARED_LOCK is STILL held by parent workflow
    test -d "$2"
  `, 'old-publish', runnerLegacyLock, sharedLock], {
    env: { PATH: process.env.PATH, SIRAGPT_LOCK_TOKEN: token },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(oldPublishRes.status, 0, oldPublishRes.stderr);
  assert.equal(fs.existsSync(runnerLegacyLock), false, 'old publish.sh released its own /tmp lock');
  assert.equal(fs.existsSync(sharedLock), true, 'parent workflow still holds SHARED_LOCK continuously');

  const rel = runLockHelper(['release', '--token', token], {
    SIRAGPT_DEPLOY_DIR: f.deploy,
    SIRAGPT_LEGACY_LOCK: runnerLegacyLock,
  });
  assert.equal(rel.status, 0, rel.stderr);
  assert.equal(fs.existsSync(sharedLock), false);
});

test('delegated SIRAGPT_LOCK_TOKEN (synthetic fake git): both publishers enforce exact git args/order and live locks/token, and reject forged/missing/degraded', (t) => {
  // Synthetic flow: fake git forces controlled pre-activation paths (fetch=0, HEAD=PRIOR_COMMIT,
  // status=0, merge-base=1) to verify live lock/token invariants after token validation.
  // Kept strictly separate from uninstrumented real system git; does not explain any lost run
  // or equate to CI.
  const dir = makeSandboxDir(t, 'siragpt-delegated-synthetic-');
  const repo = path.join(dir, 'repo');
  const deploy = path.join(dir, 'deploy');
  const bin = path.join(dir, 'bin');
  const legacyLock = path.join(dir, 'runner-legacy.lock');
  const sharedLock = path.join(deploy, '.siragpt-publish.lock');
  const probeFile = path.join(dir, 'git-probe.jsonl');
  fs.mkdirSync(repo);
  fs.mkdirSync(deploy);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(deploy, '.env'), `GIT_COMMIT=${PRIOR_COMMIT}\nSIRAGPT_VERSION=v1\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(deploy, 'compose.yaml'), 'services: {}\n');
  fs.writeFileSync(path.join(deploy, 'Caddyfile'), ':80 {}\n');
  fs.writeFileSync(probeFile, '');

  const fakeGit = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const sharedLock = process.env.PROBE_SHARED_LOCK;
const legacyLock = process.env.PROBE_LEGACY_LOCK;
let ownerToken = '';
try {
  const owner = fs.readFileSync(path.join(sharedLock, 'owner'), 'utf8');
  const m = owner.match(/^token=(.+)$/m);
  if (m) ownerToken = m[1].trim();
} catch {}
fs.appendFileSync(process.env.PROBE_FILE, JSON.stringify({
  args,
  legacyLockHeldAtRuntime: fs.existsSync(legacyLock),
  sharedLockHeldAtRuntime: fs.existsSync(sharedLock),
  ownerTokenAtRuntime: ownerToken,
}) + '\\n');
if (args[0] === 'fetch') process.exit(0);
if (args[0] === 'rev-parse' && args[1] === 'HEAD') { process.stdout.write(${JSON.stringify(PRIOR_COMMIT)} + '\\n'); process.exit(0); }
if (args[0] === 'status') process.exit(0);
if (args[0] === 'merge-base') process.exit(1);
process.exit(1);
`;
  fs.writeFileSync(path.join(bin, 'git'), fakeGit, { mode: 0o700 });
  const readProbes = () => fs.readFileSync(probeFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

  const acq = runLockHelper(['acquire', '--holder', 'publish-production-workflow', '--target', NEW_COMMIT, '--check-legacy-absent'], {
    SIRAGPT_DEPLOY_DIR: deploy,
    SIRAGPT_LEGACY_LOCK: legacyLock,
  });
  assert.equal(acq.status, 0, acq.stderr);
  const realToken = acq.stdout.trim().replace(/^SIRAGPT_LOCK_TOKEN=/, '');

  const patched = fs.readFileSync(PUBLISH_SCRIPT, 'utf8')
    .replace('REPO=/home/user/SiraGPT-APP', `REPO='${repo}'`)
    .replace('DEPLOY=/home/user/deployments/iliagpt', `DEPLOY='${deploy}'`)
    .replace('LOCK=/tmp/siragpt-publish.lock', `LOCK='${legacyLock}'`);
  const scriptPath = path.join(dir, 'publish.sh');
  fs.writeFileSync(scriptPath, patched, { mode: 0o700 });

  const orchPatched = fs.readFileSync(ORCH_SCRIPT, 'utf8')
    .replace('REPO=/home/user/SiraGPT-APP', `REPO='${repo}'`)
    .replace('DEPLOY=/home/user/deployments/iliagpt', `DEPLOY='${deploy}'`)
    .replace('LOCK=/tmp/siragpt-publish.lock', `LOCK='${legacyLock}'`);
  const orchPath = path.join(dir, 'publish-orch.sh');
  fs.writeFileSync(orchPath, orchPatched, { mode: 0o700 });

  const probeEnv = (token) => ({
    PATH: `${bin}:${process.env.PATH}`,
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    PROBE_FILE: probeFile,
    PROBE_SHARED_LOCK: sharedLock,
    PROBE_LEGACY_LOCK: legacyLock,
    ...(token !== undefined ? { SIRAGPT_LOCK_TOKEN: token } : {}),
  });

  // 1) Forged token on publish-reviewed.sh MUST fail closed before legacy lock, backups, or git
  const forged = spawnSync('bash', [scriptPath, NEW_COMMIT, PRIOR_COMMIT], {
    env: probeEnv('f'.repeat(32)),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(forged.status, 1, forged.stdout + forged.stderr);
  assert.match(forged.stdout + forged.stderr, /does not match active owner/);
  assert.equal(readProbes().length, 0, 'forged token must never reach post-token git execution');
  assert.equal(fs.existsSync(path.join(deploy, 'backups')), false, 'forged token must not create backups dir');
  assert.equal(fs.existsSync(legacyLock), false);
  assert.equal(fs.existsSync(path.join(sharedLock, 'owner')), true);

  // 2) Missing token on publish-reviewed.sh while parent holds SHARED_LOCK MUST fail closed before git
  const missing = spawnSync('bash', [scriptPath, NEW_COMMIT, PRIOR_COMMIT], {
    env: probeEnv(undefined),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout + missing.stderr, /Another publication or rollback owns the shared lock/);
  assert.equal(readProbes().length, 0, 'missing token must never reach post-token git execution');
  assert.equal(fs.existsSync(legacyLock), false);
  assert.equal(fs.existsSync(path.join(sharedLock, 'owner')), true);

  // 3) Valid delegated token on publish-reviewed.sh (synthetic fake git): exact git args/order + live locks/token on EVERY probe
  const valid = spawnSync('bash', [scriptPath, NEW_COMMIT, PRIOR_COMMIT], {
    env: probeEnv(realToken),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(valid.status, 1, valid.stdout + valid.stderr);
  assert.match(valid.stdout + valid.stderr, /Checkout must be clean and already at the approved target/);
  assert.match(valid.stdout + valid.stderr, /Stopped before activation/);
  const pubProbes = readProbes();
  assert.deepEqual(
    pubProbes.map((p) => p.args),
    [
      ['fetch', '--no-tags', 'origin', 'production-main'],
      ['rev-parse', 'HEAD'],
      ['status', '--porcelain'],
    ],
    'publish-reviewed.sh must run fetch, rev-parse HEAD, and status --porcelain in exact order',
  );
  for (const [idx, probe] of pubProbes.entries()) {
    assert.equal(probe.legacyLockHeldAtRuntime, true, `publish-reviewed probe[${idx}] must hold legacy lock`);
    assert.equal(probe.sharedLockHeldAtRuntime, true, `publish-reviewed probe[${idx}] must observe parent shared lock`);
    assert.equal(probe.ownerTokenAtRuntime, realToken, `publish-reviewed probe[${idx}] must match delegated token`);
  }
  assert.equal(fs.existsSync(legacyLock), false, 'child releases its own legacy lock');
  assert.equal(fs.existsSync(path.join(sharedLock, 'owner')), true, 'parent shared lock stays intact');
  assert.equal(fs.existsSync(path.join(sharedLock, 'degraded')), false, 'pre-activation stop must not mark degraded');

  // 4) Forged and missing token on publish-computer-orchestrator.sh MUST fail closed before git
  const beforeOrchCount = readProbes().length;
  const orchForged = spawnSync('bash', [orchPath, NEW_COMMIT], {
    env: probeEnv('0'.repeat(32)),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(orchForged.status, 1, orchForged.stdout + orchForged.stderr);
  assert.match(orchForged.stdout + orchForged.stderr, /does not match active owner/);
  assert.equal(readProbes().length, beforeOrchCount, 'forged token on orchestrator must never reach git');
  assert.equal(fs.existsSync(legacyLock), false);

  const orchMissing = spawnSync('bash', [orchPath, NEW_COMMIT], {
    env: probeEnv(undefined),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(orchMissing.status, 1, orchMissing.stdout + orchMissing.stderr);
  assert.match(orchMissing.stdout + orchMissing.stderr, /Another publication or rollback owns the shared lock/);
  assert.equal(readProbes().length, beforeOrchCount, 'missing token on orchestrator must never reach git');
  assert.equal(fs.existsSync(legacyLock), false);

  // 5) Valid delegated token on publish-computer-orchestrator.sh (synthetic fake git): exact git args/order + live locks/token on EVERY probe
  const orchValid = spawnSync('bash', [orchPath, NEW_COMMIT], {
    env: probeEnv(realToken),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(orchValid.status, 1, orchValid.stdout + orchValid.stderr);
  assert.match(orchValid.stdout + orchValid.stderr, /Target is not in production-main/);
  assert.match(orchValid.stdout + orchValid.stderr, /Stopped before activation/);
  const orchProbes = readProbes().slice(beforeOrchCount);
  assert.deepEqual(
    orchProbes.map((p) => p.args),
    [
      ['fetch', '--no-tags', 'origin', 'production-main'],
      ['merge-base', '--is-ancestor', NEW_COMMIT, 'refs/remotes/origin/production-main'],
    ],
    'publish-computer-orchestrator.sh must run fetch and merge-base --is-ancestor in exact order',
  );
  for (const [idx, probe] of orchProbes.entries()) {
    assert.equal(probe.legacyLockHeldAtRuntime, true, `orchestrator probe[${idx}] must hold legacy lock`);
    assert.equal(probe.sharedLockHeldAtRuntime, true, `orchestrator probe[${idx}] must observe parent shared lock`);
    assert.equal(probe.ownerTokenAtRuntime, realToken, `orchestrator probe[${idx}] must match delegated token`);
  }
  assert.equal(fs.existsSync(legacyLock), false, 'orchestrator releases its own legacy lock');
  assert.equal(fs.existsSync(path.join(sharedLock, 'owner')), true, 'parent shared lock stays intact after orchestrator');
  assert.equal(fs.existsSync(path.join(sharedLock, 'degraded')), false);

  // 6) Degraded parent SHARED_LOCK MUST block even a valid delegated token with rc=2 before reaching git
  const beforeDegradedCount = readProbes().length;
  fs.writeFileSync(path.join(sharedLock, 'degraded'), 'status=degraded\nreason=injected_test\n', { mode: 0o600 });
  for (const [cmdPath, cmdArgs] of [[scriptPath, [NEW_COMMIT, PRIOR_COMMIT]], [orchPath, [NEW_COMMIT]]]) {
    const blocked = spawnSync('bash', [cmdPath, ...cmdArgs], {
      env: probeEnv(realToken),
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
    assert.match(blocked.stdout + blocked.stderr, /DEGRADED state/);
  }
  assert.equal(readProbes().length, beforeDegradedCount, 'degraded lock must block delegated callers before git');
  assert.equal(fs.existsSync(legacyLock), false);
});

test('delegated SIRAGPT_LOCK_TOKEN (real system git in non-git dir): both publishers exit 128 with verbatim publish.log and release only legacy lock', (t) => {
  // Uninstrumented system git check (no fake bin/git shim) kept strictly separate from the
  // synthetic fake-git test above. Verifies current non-git fixture behavior on both publishers;
  // does not retroactively attribute any lost historical run or assert CI parity.
  const dir = makeSandboxDir(t, 'siragpt-delegated-real-nongit-');
  const repo = path.join(dir, 'repo');
  const deploy = path.join(dir, 'deploy');
  const legacyLock = path.join(dir, 'runner-legacy.lock');
  const sharedLock = path.join(deploy, '.siragpt-publish.lock');
  fs.mkdirSync(repo);
  fs.mkdirSync(deploy);
  fs.writeFileSync(path.join(deploy, '.env'), `GIT_COMMIT=${PRIOR_COMMIT}\nSIRAGPT_VERSION=v1\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(deploy, 'compose.yaml'), 'services: {}\n');
  fs.writeFileSync(path.join(deploy, 'Caddyfile'), ':80 {}\n');

  const acq = runLockHelper(['acquire', '--holder', 'publish-production-workflow', '--target', NEW_COMMIT, '--check-legacy-absent'], {
    SIRAGPT_DEPLOY_DIR: deploy,
    SIRAGPT_LEGACY_LOCK: legacyLock,
  });
  assert.equal(acq.status, 0, acq.stderr);
  const realToken = acq.stdout.trim().replace(/^SIRAGPT_LOCK_TOKEN=/, '');

  const scriptPath = path.join(dir, 'publish.sh');
  fs.writeFileSync(
    scriptPath,
    fs.readFileSync(PUBLISH_SCRIPT, 'utf8')
      .replace('REPO=/home/user/SiraGPT-APP', `REPO='${repo}'`)
      .replace('DEPLOY=/home/user/deployments/iliagpt', `DEPLOY='${deploy}'`)
      .replace('LOCK=/tmp/siragpt-publish.lock', `LOCK='${legacyLock}'`),
    { mode: 0o700 },
  );

  const orchPath = path.join(dir, 'publish-orch.sh');
  fs.writeFileSync(
    orchPath,
    fs.readFileSync(ORCH_SCRIPT, 'utf8')
      .replace('REPO=/home/user/SiraGPT-APP', `REPO='${repo}'`)
      .replace('DEPLOY=/home/user/deployments/iliagpt', `DEPLOY='${deploy}'`)
      .replace('LOCK=/tmp/siragpt-publish.lock', `LOCK='${legacyLock}'`),
    { mode: 0o700 },
  );

  const realEnv = {
    PATH: process.env.PATH,
    LC_ALL: 'C',
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    SIRAGPT_LOCK_TOKEN: realToken,
  };

  for (const [label, cmdPath, cmdArgs] of [
    ['publish-reviewed.sh', scriptPath, [NEW_COMMIT, PRIOR_COMMIT]],
    ['publish-computer-orchestrator.sh', orchPath, [NEW_COMMIT]],
  ]) {
    const res = spawnSync('bash', [cmdPath, ...cmdArgs], {
      env: realEnv,
      encoding: 'utf8',
      timeout: 10000,
    });
    const combined = res.stdout + res.stderr;
    assert.equal(res.status, 128, `${label}: expected rc=128 in non-git dir, got ${res.status}\n${combined}`);
    assert.match(combined, /Stopped before activation/, `${label}: must report pre-activation stop`);
    const evMatch = combined.match(/Private evidence: (\S+)/);
    assert.ok(evMatch, `${label}: private evidence path must be reported`);
    const privateLogPath = path.join(evMatch[1], 'publish.log');
    assert.equal(fs.existsSync(privateLogPath), true, `${label}: publish.log must exist`);
    const privateLog = fs.readFileSync(privateLogPath, 'utf8');
    assert.match(
      privateLog,
      /fatal: not a git repository \(or any of the parent directories\): \.git/,
      `${label}: publish.log must capture verbatim real git non-repository error`,
    );
    assert.equal(fs.existsSync(legacyLock), false, `${label}: must release its own legacy lock`);
    assert.equal(fs.existsSync(path.join(sharedLock, 'owner')), true, `${label}: must preserve parent shared lock`);
    assert.equal(fs.existsSync(path.join(sharedLock, 'degraded')), false, `${label}: pre-activation stop must not mark degraded`);
  }

  const rel = runLockHelper(['release', '--token', realToken], { SIRAGPT_DEPLOY_DIR: deploy });
  assert.equal(rel.status, 0, rel.stderr);
  assert.equal(fs.existsSync(sharedLock), false);
});

// ---------------------------------------------------------------------------
// 3. Rollback end-to-end ordering, .env key-only restore, fail-closed checks
// ---------------------------------------------------------------------------
test('rollback-reviewed.sh enforces exact ordering (lock -> runner stop -> producer stop -> drain -> retag -> env keys -> services -> verify -> runner start -> unlock)', (t) => {
  const f = setupRollbackFixture(t, { drainPollsLeft: 2 });
  const res = spawnSync('bash', f.baseArgs, { env: f.env, encoding: 'utf8', timeout: 20000 });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, new RegExp(`Verified rollback to ${PRIOR_COMMIT}`));
  assert.equal(fs.existsSync(f.sharedLock), false, 'shared lock released after full verification');
  assert.equal(fs.existsSync(f.legacyLock), false, 'legacy lock released after full verification');

  // Verify ONLY GIT_COMMIT and SIRAGPT_VERSION changed in .env, with 0600 mode preserved
  const envAfter = fs.readFileSync(path.join(f.deploy, '.env'), 'utf8');
  assert.equal(
    envAfter,
    [
      'KEEP_ME_FIRST=alpha-value',
      `GIT_COMMIT=${PRIOR_COMMIT}`,
      'UNRELATED_SECRET=must-stay-untouched-999',
      'SIRAGPT_VERSION=reviewed-111111111111-prior',
      'KEEP_ME_LAST=omega=with=equals',
      '',
    ].join('\n'),
  );
  assert.equal(fs.statSync(path.join(f.deploy, '.env')).mode & 0o777, 0o600);
  assert.doesNotMatch(res.stdout + res.stderr, /must-stay-untouched-999/);

  const state = f.readState();
  assert.equal(state.docSandboxLatest, PRIOR_DOC_IMG);
  assert.equal(state.containers['siragpt-github-runner'].status, 'running');
  assert.equal(state.containers['siragpt-sandbox'].status, 'running');

  // Verify strict command ordering
  const cmds = f.readCommands();
  const idx = (pred) => cmds.findIndex(pred);
  const stopRunnerIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'stop' && c.args[1] === 'siragpt-github-runner');
  const stopBackendIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'compose' && c.args.includes('stop') && c.args.includes('backend'));
  const stopSandboxIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'stop' && c.args[1] === 'siragpt-sandbox');
  const lastDrainPsIdx = cmds.map((c, i) => (c.cmd === 'docker' && c.args[0] === 'ps' && c.args.includes('-q') ? i : -1)).filter((i) => i >= 0).at(-1);
  const retagIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'image' && c.args[1] === 'tag');
  const startSandboxIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'start' && c.args[1] === 'siragpt-sandbox');
  const upRunnerFeIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'compose' && c.args.includes('up') && c.args.includes('frontend'));
  const upBackendIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'compose' && c.args.includes('up') && c.args.at(-1) === 'backend');
  const runtimeProbeIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'exec' && c.args.includes(CATALOG_SHA));
  const startRunnerIdx = idx((c) => c.cmd === 'docker' && c.args[0] === 'start' && c.args[1] === 'siragpt-github-runner');

  assert.ok(
    stopRunnerIdx >= 0 &&
    stopBackendIdx > stopRunnerIdx &&
    stopSandboxIdx > stopBackendIdx &&
    lastDrainPsIdx > stopSandboxIdx &&
    retagIdx > lastDrainPsIdx &&
    startSandboxIdx > retagIdx &&
    upRunnerFeIdx > startSandboxIdx &&
    upBackendIdx > upRunnerFeIdx &&
    runtimeProbeIdx > upBackendIdx &&
    startRunnerIdx > runtimeProbeIdx,
    `Unexpected rollback phase order: ${JSON.stringify({ stopRunnerIdx, stopBackendIdx, stopSandboxIdx, lastDrainPsIdx, retagIdx, startSandboxIdx, upRunnerFeIdx, upBackendIdx, runtimeProbeIdx, startRunnerIdx })}`,
  );
});

test('rollback-reviewed.sh aborts pre-mutation (releases locks, stops nothing) when Runner.Worker is active or rollback image missing', (t) => {
  for (const [label, overrides] of [
    ['active Runner.Worker', { activeRunnerWorker: true }],
    ['missing rollback image', { missingRollbackImage: 'iliagpt-backend' }],
    ['docker ps -a failure', { dockerPsAFail: true }],
  ]) {
    const f = setupRollbackFixture(t, overrides);
    const res = spawnSync('bash', f.baseArgs, { env: f.env, encoding: 'utf8', timeout: 15000 });
    assert.equal(res.status, 1, `${label}: expected pre-mutation rc=1, got ${res.status}\n${res.stdout}${res.stderr}`);
    assert.equal(fs.existsSync(f.sharedLock), false, `${label}: pre-mutation abort must release shared lock`);
    assert.equal(fs.existsSync(f.legacyLock), false, `${label}: pre-mutation abort must release legacy lock`);
    const cmds = f.readCommands();
    assert.equal(cmds.some((c) => c.cmd === 'docker' && (c.args[0] === 'stop' || c.args.includes('stop') || c.args[1] === 'tag')), false, `${label}: must not mutate anything`);
  }
});

test('rollback-reviewed.sh fails closed and RETAINS degraded locks on docker ps error, drain timeout, and mid-step failures', (t) => {
  const cases = [
    ['docker ps ancestor fails during drain (empty stdout != 0 containers)', { drainPsFail: true, expectedPhase: 'draining_doc_sandbox' }],
    ['docker ps format fails during drain', { drainAllPsFail: true, expectedPhase: 'draining_doc_sandbox' }],
    ['ephemeral container does not drain before timeout', { stuckEphemeral: true, drainTimeout: 1, expectedPhase: 'draining_doc_sandbox' }],
    ['retag fails after producers stopped', { drainPollsLeft: 0, retagFail: true, expectedPhase: 'retagging_doc_sandbox' }],
    ['post-retag preserve SHA mismatch', { drainPollsLeft: 0, postRetagWrongPreserveSha: WRONG_PRESERVE_SHA, expectedPhase: 'retagging_doc_sandbox' }],
    ['backend up fails after .env restored', { drainPollsLeft: 0, backendUpFail: true, expectedPhase: 'starting_services' }],
    ['sandbox runtime probe fails after backend up', { drainPollsLeft: 0, sandboxRuntimeFail: true, expectedPhase: 'verifying_sandbox_runtime' }],
    ['runner restart fails after verification', { drainPollsLeft: 0, startRunnerFail: true, expectedPhase: 'restarting_runner' }],
  ];

  for (const [label, overrides] of cases) {
    const f = setupRollbackFixture(t, overrides);
    const res = spawnSync('bash', f.baseArgs, { env: f.env, encoding: 'utf8', timeout: 15000 });
    assert.equal(res.status, 2, `${label}: expected degraded rc=2, got ${res.status}\n${res.stdout}${res.stderr}`);
    assert.equal(fs.existsSync(f.sharedLock), true, `${label}: shared lock must be retained`);
    assert.equal(fs.existsSync(f.legacyLock), true, `${label}: legacy lock must be retained`);
    const degradedPath = path.join(f.sharedLock, 'degraded');
    assert.equal(fs.existsSync(degradedPath), true, `${label}: degraded receipt must exist`);
    assert.equal(fs.statSync(degradedPath).mode & 0o777, 0o600, `${label}: degraded receipt must be 0600`);
    const receipt = fs.readFileSync(degradedPath, 'utf8');
    assert.match(receipt, new RegExp(`^phase=${overrides.expectedPhase}$`, 'm'), `${label}: receipt=${receipt}`);

    // While degraded, a subsequent acquire AND wait-unlocked MUST immediately fail with rc=2
    const nextAcquire = runLockHelper(['acquire', '--holder', 'next-publish', '--check-legacy-absent'], f.env);
    assert.equal(nextAcquire.status, 2, `${label}: next acquire must fail with rc=2`);
    const backupWait = runLockHelper(['wait-unlocked', '--max-attempts', '3', '--interval-seconds', '5'], f.env);
    assert.equal(backupWait.status, 2, `${label}: backup wait must fail immediately with rc=2`);
  }
});

// ---------------------------------------------------------------------------
// 4. Real OS signals: SIGTERM, SIGINT, and SIGKILL (pre- vs post-mutation)
// ---------------------------------------------------------------------------
test('OS signals: pre-mutation SIGTERM releases locks cleanly; post-mutation SIGTERM/SIGINT/SIGKILL retain DEGRADED locks', async (t) => {
  // A) Pre-mutation SIGTERM (during docker top preflight) -> clean trap releases both locks
  {
    const f = setupRollbackFixture(t, { pauseOnPreflight: true, pauseMs: 4000 });
    const child = spawn('bash', f.baseArgs, { env: f.env });
    await waitForFile(path.join(f.dir, 'preflight-entered'), 6000);
    child.kill('SIGTERM');
    const res = await waitForExit(child, 8000);
    assert.equal(res.code, 143, `pre-mutation SIGTERM should exit 143, got ${res.code}/${res.signal}\n${res.stdout}${res.stderr}`);
    assert.equal(fs.existsSync(f.sharedLock), false, 'pre-mutation SIGTERM must release shared lock');
    assert.equal(fs.existsSync(f.legacyLock), false, 'pre-mutation SIGTERM must release legacy lock');
  }

  // B) Post-mutation SIGTERM and SIGINT (during drain, after backend + runner stopped) -> trap marks degraded & retains locks (rc=2)
  for (const sig of ['SIGTERM', 'SIGINT']) {
    const f = setupRollbackFixture(t, { pauseOnDrain: true, pauseMs: 4000, drainPollsLeft: 3 });
    const child = spawn('bash', f.baseArgs, { env: f.env });
    await waitForFile(path.join(f.dir, 'drain-entered'), 6000);
    child.kill(sig);
    const res = await waitForExit(child, 8000);
    assert.equal(res.code, 2, `post-mutation ${sig} must exit 2, got ${res.code}/${res.signal}\n${res.stdout}${res.stderr}`);
    assert.equal(fs.existsSync(f.sharedLock), true, `post-mutation ${sig} must retain shared lock`);
    assert.equal(fs.existsSync(f.legacyLock), true, `post-mutation ${sig} must retain legacy lock`);
    const receipt = fs.readFileSync(path.join(f.sharedLock, 'degraded'), 'utf8');
    assert.match(receipt, /^phase=draining_doc_sandbox$/m);
    assert.match(receipt, new RegExp(`^reason=aborted_with_status_${sig === 'SIGTERM' ? 143 : 130}$`, 'm'));
  }

  // C) Post-mutation SIGKILL (untrappable!) -> crash-safe rollback_in_progress degraded guard ALREADY on disk blocks future ops!
  {
    const f = setupRollbackFixture(t, { pauseOnDrain: true, pauseMs: 4000, drainPollsLeft: 3 });
    const child = spawn('bash', f.baseArgs, { env: f.env });
    await waitForFile(path.join(f.dir, 'drain-entered'), 6000);
    child.kill('SIGKILL');
    const res = await waitForExit(child, 8000);
    assert.equal(res.signal, 'SIGKILL');
    assert.equal(fs.existsSync(f.sharedLock), true, 'SIGKILL mid-rollback must leave shared lock on disk');
    assert.equal(fs.existsSync(path.join(f.sharedLock, 'degraded')), true, 'SIGKILL mid-rollback must leave rollback_in_progress degraded marker on disk');
    const receipt = fs.readFileSync(path.join(f.sharedLock, 'degraded'), 'utf8');
    assert.match(receipt, /^reason=rollback_in_progress$/m);
    const nextAcquire = runLockHelper(['acquire', '--holder', 'publisher-after-crash', '--check-legacy-absent'], f.env);
    assert.equal(nextAcquire.status, 2, 'subsequent publish after SIGKILL crash must fail closed with rc=2');
  }
});

// ---------------------------------------------------------------------------
// 5. Verified operator recovery (publish-lock.sh recover) — fail-closed probes
// ---------------------------------------------------------------------------
test('publish-lock.sh recover refuses to clear degraded lock on any failed probe and clears ONLY when all probes pass', (t) => {
  const f = setupRollbackFixture(t, { drainPollsLeft: 0, backendUpFail: true });
  const failed = spawnSync('bash', f.baseArgs, { env: f.env, encoding: 'utf8', timeout: 15000 });
  assert.equal(failed.status, 2);
  assert.equal(fs.existsSync(path.join(f.sharedLock, 'degraded')), true);

  const recoverArgs = [
    'recover',
    '--verify-commit', PRIOR_COMMIT,
    '--expected-doc-sandbox-image', PRIOR_DOC_IMG,
    '--expected-preserve-sha', PRIOR_PRESERVE_SHA,
    '--expected-catalog-sha', CATALOG_SHA,
    '--require-sandbox-container', 'siragpt-sandbox',
    '--require-runner-container', 'siragpt-github-runner',
  ];

  // 1) Still broken (backend down, runner stopped) -> recover MUST refuse (rc=2) and keep degraded lock!
  const rec1 = runLockHelper(recoverArgs, f.env);
  assert.equal(rec1.status, 2, rec1.stdout + rec1.stderr);
  assert.equal(fs.existsSync(path.join(f.sharedLock, 'degraded')), true);

  // 2) Bring services up, but live /api/version still serves NEW_COMMIT -> MUST refuse!
  const s = f.readState();
  s.services.backend.running = true;
  s.services.backend.healthy = true;
  s.containers['siragpt-github-runner'].status = 'running';
  s.containers['siragpt-sandbox'].status = 'running';
  s.liveCommit = NEW_COMMIT;
  fs.writeFileSync(path.join(f.dir, 'state.json'), JSON.stringify(s));
  const rec2 = runLockHelper(recoverArgs, f.env);
  assert.equal(rec2.status, 2, rec2.stdout + rec2.stderr);
  assert.match(rec2.stderr, /\/api\/version commit verification failed/);
  assert.equal(fs.existsSync(path.join(f.sharedLock, 'degraded')), true);

  // 3) Fix /api/version commit, but wrong doc-sandbox digest -> MUST refuse!
  s.liveCommit = PRIOR_COMMIT;
  s.docSandboxLatest = NEW_DOC_IMG;
  fs.writeFileSync(path.join(f.dir, 'state.json'), JSON.stringify(s));
  const rec3 = runLockHelper(recoverArgs, f.env);
  assert.equal(rec3.status, 2, rec3.stdout + rec3.stderr);
  assert.match(rec3.stderr, /siragpt-doc-sandbox:latest digest mismatch/);
  assert.equal(fs.existsSync(path.join(f.sharedLock, 'degraded')), true);

  // 4) Fix doc-sandbox digest & drop unexpected extra file -> MUST refuse forced removal!
  s.docSandboxLatest = PRIOR_DOC_IMG;
  fs.writeFileSync(path.join(f.dir, 'state.json'), JSON.stringify(s));
  fs.writeFileSync(path.join(f.sharedLock, 'unexpected-artifact'), 'x');
  const rec4 = runLockHelper(recoverArgs, f.env);
  assert.equal(rec4.status, 2, rec4.stdout + rec4.stderr);
  assert.match(rec4.stderr, /unexpected entries/);
  assert.equal(fs.existsSync(f.sharedLock), true);

  // Remove unexpected file and recreate degraded/owner so full clean recovery runs
  fs.unlinkSync(path.join(f.sharedLock, 'unexpected-artifact'));
  fs.writeFileSync(path.join(f.sharedLock, 'degraded'), 'status=degraded\nreason=test\n', { mode: 0o600 });
  fs.writeFileSync(path.join(f.sharedLock, 'owner'), `token=${'a'.repeat(32)}\n`, { mode: 0o600 });

  // 5) All live probes pass -> clears degraded + owner + shared lock + legacy lock!
  const rec5 = runLockHelper(recoverArgs, f.env);
  assert.equal(rec5.status, 0, rec5.stdout + rec5.stderr);
  assert.match(rec5.stdout, new RegExp(`Recovery verified for ${PRIOR_COMMIT}`));
  assert.equal(fs.existsSync(f.sharedLock), false);
  assert.equal(fs.existsSync(f.legacyLock), false);

  // New acquire succeeds cleanly after verified recovery
  const postRec = runLockHelper(['acquire', '--holder', 'after-recovery', '--check-legacy-absent'], f.env);
  assert.equal(postRec.status, 0, postRec.stderr);
});

// ---------------------------------------------------------------------------
// 6. Workflow contracts & extracted shell execution (publish, backups, host installer)
// ---------------------------------------------------------------------------
test('publish-production.yml lock step precedes Fast-forward and Finalize step retains lock on post-publish failure or cancellation', (t) => {
  const wf = fs.readFileSync(WORKFLOW_FILE, 'utf8');
  const lockPos = wf.indexOf('      - name: Acquire shared publication lock');
  const ffPos = wf.indexOf('      - name: Fast-forward the Lenovo checkout to the target');
  const finPos = wf.indexOf('      - name: Finalize shared publication lock');
  assert.ok(lockPos > 0 && ffPos > lockPos && finPos > ffPos, 'Acquire must precede Fast-forward and Finalize must come last');
  assert.match(wf, /if: always\(\) && steps\.lock\.outputs\.acquired == '1'/);

  // Extract the exact Finalize step bash script from publish-production.yml and execute it across outcomes!
  const finSection = wf.slice(finPos);
  const runMatch = finSection.match(/run: \|\n([\s\S]+)$/);
  assert.ok(runMatch, 'could not extract Finalize step script');
  const finalizeScript = runMatch[1].replace(/^ {10}/gm, '');

  const runFinalize = (outcomes, { preDegraded = false, mutationState = false } = {}) => {
    const dir = makeSandboxDir(t, 'siragpt-wf-finalize-');
    const deploy = path.join(dir, 'deploy');
    const sharedLock = path.join(deploy, '.siragpt-publish.lock');
    fs.mkdirSync(sharedLock, { recursive: true, mode: 0o700 });
    const tok = 'a'.repeat(32);
    fs.writeFileSync(path.join(sharedLock, 'owner'), `token=${tok}\nholder=publish-production-workflow\n`, { mode: 0o600 });
    if (preDegraded) fs.writeFileSync(path.join(sharedLock, 'degraded'), 'status=degraded\nreason=existing\n', { mode: 0o600 });
    if (mutationState) fs.writeFileSync(path.join(sharedLock, 'mutation-state'), 'phase=doc_sandbox_tagged\n', { mode: 0o600 });

    const res = spawnSync('bash', ['-c', finalizeScript], {
      env: {
        PATH: process.env.PATH,
        DEPLOY: deploy,
        SIRAGPT_LEGACY_LOCK: path.join(dir, 'legacy.lock'),
        TARGET: NEW_COMMIT,
        LIVE: PRIOR_COMMIT,
        SIRAGPT_LOCK_TOKEN: tok,
        PUBLISH_OUTCOME: outcomes.publish,
        VERIFY_BACKEND_OUTCOME: outcomes.verify_backend,
        ORCH_OUTCOME: outcomes.orch,
        VERIFY_PUBLIC_OUTCOME: outcomes.verify_public,
      },
      encoding: 'utf8',
      timeout: 10000,
    });
    return { res, sharedLock };
  };

  // Happy path -> lock released
  const ok = runFinalize({ publish: 'success', verify_backend: 'success', orch: 'success', verify_public: 'success' }, { mutationState: true });
  assert.equal(ok.res.status, 0, ok.res.stdout + ok.res.stderr);
  assert.equal(fs.existsSync(ok.sharedLock), false);

  // Pre-mutation failure (fast-forward failed, publish skipped) -> lock released
  const preFail = runFinalize({ publish: 'skipped', verify_backend: 'skipped', orch: 'skipped', verify_public: 'skipped' });
  assert.equal(preFail.res.status, 0, preFail.res.stdout + preFail.res.stderr);
  assert.equal(fs.existsSync(preFail.sharedLock), false);

  // Post-publish verify_backend failed after app switched -> MUST retain lock + write degraded (rc=2)
  const postFail = runFinalize({ publish: 'success', verify_backend: 'failure', orch: 'skipped', verify_public: 'skipped' }, { mutationState: true });
  assert.equal(postFail.res.status, 2);
  assert.equal(fs.existsSync(path.join(postFail.sharedLock, 'degraded')), true);

  // Publish cancelled mid-step -> MUST retain lock + write degraded (rc=2)
  const cancelled = runFinalize({ publish: 'cancelled', verify_backend: 'skipped', orch: 'skipped', verify_public: 'skipped' });
  assert.equal(cancelled.res.status, 2);
  assert.equal(fs.existsSync(path.join(cancelled.sharedLock, 'degraded')), true);

  // Publish killed leaving mutation-state behind -> MUST retain lock + write degraded (rc=2)
  const unrecoveredMutation = runFinalize({ publish: 'failure', verify_backend: 'skipped', orch: 'skipped', verify_public: 'skipped' }, { mutationState: true });
  assert.equal(unrecoveredMutation.res.status, 2);
  assert.equal(fs.existsSync(path.join(unrecoveredMutation.sharedLock, 'degraded')), true);
});

test('db-backup.yml, volumes-backup.yml, and install-runtime-host.cjs all honor shared lock and fail immediately on degraded state', (t) => {
  for (const [name, file] of [['db-backup.yml', DB_BACKUP_WORKFLOW], ['volumes-backup.yml', VOLUMES_BACKUP_WORKFLOW], ['db-restore-drill.yml', DB_RESTORE_DRILL_WORKFLOW]]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /SHARED_LOCK="\$DEPLOY\/\.siragpt-publish\.lock"/, `${name} must check shared lock`);
    assert.match(text, /\[\[ -e "\$SHARED_LOCK\/degraded" \]\]/, `${name} must fail closed on degraded`);
    assert.doesNotMatch(text, /mkdir\s+"?\$(?:PUBLISH_LOCK|SHARED_LOCK)/, `${name} must never take the publication lock`);
  }

  // Runtime host installer includes shared publish lock first and rejects degraded state
  assert.equal(RUNTIME_HOST.LOCKS[0], '/home/user/deployments/iliagpt/.siragpt-publish.lock');
  const dir = makeSandboxDir(t, 'siragpt-runtime-lock-');
  const l1 = path.join(dir, 'shared.lock');
  const l2 = path.join(dir, 'legacy.lock');
  const l3 = path.join(dir, 'gvisor.lock');

  // Active normal acquire + release
  const held = RUNTIME_HOST.acquireLocks('nonce-1', [l1, l2, l3]);
  assert.equal(fs.existsSync(l1), true);
  assert.equal(fs.existsSync(l2), true);
  assert.equal(fs.existsSync(l3), true);
  RUNTIME_HOST.releaseLocks(held, 'nonce-1');
  assert.equal(fs.existsSync(l1), false);

  // If second lock is already held, first lock is rolled back cleanly
  fs.mkdirSync(l2);
  assert.throws(() => RUNTIME_HOST.acquireLocks('nonce-2', [l1, l2, l3]), { code: 'EEXIST' });
  assert.equal(fs.existsSync(l1), false, 'partial acquire must roll back l1');
  assert.equal(fs.existsSync(l2), true, 'pre-existing l2 must remain untouched');
  fs.rmdirSync(l2);

  // Degraded shared lock -> throws publish_lock_degraded immediately
  fs.mkdirSync(l1);
  fs.writeFileSync(path.join(l1, 'degraded'), 'status=degraded\n');
  assert.throws(() => RUNTIME_HOST.acquireLocks('nonce-3', [l1, l2, l3]), /publish_lock_degraded/);
});


test('transition mitigation: publish-production.yml Acquire refuses legacy publish.sh pre-FF, holds dual locks continuously, and Finalize fails closed on unexpected legacy lock', (t) => {
  const wf = fs.readFileSync(WORKFLOW_FILE, 'utf8');
  const extractStep = (name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = wf.match(new RegExp(`-\\s+name:\\s+${escaped}\\n([\\s\\S]*?)(?=\\n\\s*-\\s+name:|$)`));
    assert.ok(m, `Missing workflow step: ${name}`);
    const rm = m[1].match(/run:\s*\|\n([\s\S]*)/);
    assert.ok(rm, `Missing run block for step: ${name}`);
    const raw = rm[1].split('\n');
    const indents = raw.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
    const minI = Math.min(...indents);
    return raw.map((l) => (l.length >= minI ? l.slice(minI) : '')).join('\n') + '\n';
  };

  const acquireScript = extractStep('Acquire shared publication lock');
  const finalizeScript = extractStep('Finalize shared publication lock');

  // 1. Legacy publish.sh (missing SIRAGPT_LEGACY_LOCK_HELD / SIRAGPT_LOCK_TOKEN) MUST be rejected pre-FF with 0 locks created
  const d1 = makeSandboxDir(t, 'siragpt-wf-legacy-refusal-');
  const deploy1 = path.join(d1, 'deploy');
  fs.mkdirSync(deploy1, { mode: 0o700 });
  const legacyPub = path.join(deploy1, 'publish.sh');
  fs.writeFileSync(legacyPub, '#!/usr/bin/env bash\nmkdir /tmp/siragpt-publish.lock\n', { mode: 0o700 });
  const legLock1 = path.join(d1, 'legacy.lock');
  const ghEnv1 = path.join(d1, 'gh_env');
  const ghOut1 = path.join(d1, 'gh_out');
  fs.writeFileSync(ghEnv1, ''); fs.writeFileSync(ghOut1, '');
  const rRefuse = spawnSync('bash', ['-c', acquireScript], {
    env: {
      PATH: process.env.PATH,
      DEPLOY: deploy1,
      PUBLISH: legacyPub,
      SIRAGPT_LEGACY_LOCK: legLock1,
      TARGET: NEW_COMMIT,
      LIVE: PRIOR_COMMIT,
      GITHUB_RUN_ID: '1001',
      GITHUB_ENV: ghEnv1,
      GITHUB_OUTPUT: ghOut1,
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(rRefuse.status, 1, rRefuse.stdout + rRefuse.stderr);
  assert.match(rRefuse.stdout + rRefuse.stderr, /legacy/i);
  assert.equal(fs.existsSync(path.join(deploy1, '.siragpt-publish.lock')), false);
  assert.equal(fs.existsSync(legLock1), false);

  // 2. Upgraded publish.sh: Acquire atomically takes BOTH shared + legacy locks and delegates cleanly across both publishers
  const d2 = makeSandboxDir(t, 'siragpt-wf-dual-lock-');
  const deploy2 = path.join(d2, 'deploy');
  const repo2 = path.join(d2, 'repo');
  fs.mkdirSync(deploy2, { mode: 0o700 });
  fs.mkdirSync(repo2, { mode: 0o700 });
  const legLock2 = path.join(d2, 'legacy.lock');
  const ghEnv2 = path.join(d2, 'gh_env');
  const ghOut2 = path.join(d2, 'gh_out');
  fs.writeFileSync(ghEnv2, ''); fs.writeFileSync(ghOut2, '');
  const adaptedPub = path.join(deploy2, 'publish.sh');
  fs.writeFileSync(
    adaptedPub,
    fs.readFileSync(PUBLISH_SCRIPT, 'utf8')
      .replace('REPO=/home/user/SiraGPT-APP', `REPO=${repo2}`)
      .replace('DEPLOY=/home/user/deployments/iliagpt', `DEPLOY=${deploy2}`)
      .replace('LOCK=/tmp/siragpt-publish.lock', `LOCK=${legLock2}`),
    { mode: 0o700 },
  );
  const adaptedOrch = path.join(d2, 'publish-orchestrator.sh');
  fs.writeFileSync(
    adaptedOrch,
    fs.readFileSync(ORCH_SCRIPT, 'utf8')
      .replace('REPO=/home/user/SiraGPT-APP', `REPO=${repo2}`)
      .replace('DEPLOY=/home/user/deployments/iliagpt', `DEPLOY=${deploy2}`)
      .replace('LOCK=/tmp/siragpt-publish.lock', `LOCK=${legLock2}`),
    { mode: 0o700 },
  );
  const rAcq = spawnSync('bash', ['-c', acquireScript], {
    env: {
      PATH: process.env.PATH,
      DEPLOY: deploy2,
      PUBLISH: adaptedPub,
      SIRAGPT_LEGACY_LOCK: legLock2,
      TARGET: NEW_COMMIT,
      LIVE: PRIOR_COMMIT,
      GITHUB_RUN_ID: '1002',
      GITHUB_ENV: ghEnv2,
      GITHUB_OUTPUT: ghOut2,
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(rAcq.status, 0, rAcq.stdout + rAcq.stderr);
  const envMap = Object.fromEntries(
    fs.readFileSync(ghEnv2, 'utf8').trim().split('\n').map((l) => l.split('='))
  );
  assert.match(envMap.SIRAGPT_LOCK_TOKEN || '', /^[0-9a-f]{32}$/);
  assert.equal(envMap.SIRAGPT_LEGACY_LOCK_HELD, '1');
  const sharedLock2 = path.join(deploy2, '.siragpt-publish.lock');
  assert.equal(fs.existsSync(sharedLock2), true);
  assert.equal(fs.existsSync(legLock2), true);
  assert.match(fs.readFileSync(path.join(sharedLock2, 'owner'), 'utf8'), /^legacy_lock_held=1$/m);

  // Same-/tmp legacy intruder trying to mkdir legLock2 is blocked immediately
  assert.throws(() => fs.mkdirSync(legLock2), { code: 'EEXIST' });

  // Both delegated publishers run under SIRAGPT_LOCK_TOKEN + SIRAGPT_LEGACY_LOCK_HELD=1 without dropping EITHER lock on exit
  for (const [label, scriptPath, args] of [
    ['publish-reviewed.sh', adaptedPub, [NEW_COMMIT, PRIOR_COMMIT]],
    ['publish-computer-orchestrator.sh', adaptedOrch, [NEW_COMMIT]],
  ]) {
    const rChild = spawnSync('bash', [scriptPath, ...args], {
      env: {
        PATH: process.env.PATH,
        SIRAGPT_LOCK_TOKEN: envMap.SIRAGPT_LOCK_TOKEN,
        SIRAGPT_LEGACY_LOCK_HELD: '1',
      },
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(rChild.status, 1, `${label} expected preflight config failure in empty deploy dir`);
    assert.doesNotMatch(rChild.stdout + rChild.stderr, /owns the lock|legacy lock receipt/i, label);
    assert.equal(fs.existsSync(sharedLock2), true, `${label} must retain shared lock`);
    assert.equal(fs.existsSync(legLock2), true, `${label} must retain workflow-owned legacy lock`);
  }

  // Finalize releases BOTH locks cleanly on pre-mutation failure
  const rFin = spawnSync('bash', ['-c', finalizeScript], {
    env: {
      PATH: process.env.PATH,
      DEPLOY: deploy2,
      SIRAGPT_LEGACY_LOCK: legLock2,
      SIRAGPT_LOCK_TOKEN: envMap.SIRAGPT_LOCK_TOKEN,
      SIRAGPT_LEGACY_LOCK_HELD: '1',
      TARGET: NEW_COMMIT,
      LIVE: PRIOR_COMMIT,
      PUBLISH_OUTCOME: 'failure',
      VERIFY_BACKEND_OUTCOME: 'skipped',
      ORCH_OUTCOME: 'skipped',
      VERIFY_PUBLIC_OUTCOME: 'skipped',
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(rFin.status, 0, rFin.stdout + rFin.stderr);
  assert.equal(fs.existsSync(sharedLock2), false);
  assert.equal(fs.existsSync(legLock2), false);

  // 3. Defense-in-depth Finalize: unexpected LEGACY_LOCK when workflow didn't hold it MUST retain DEGRADED (RC=2)
  const d3 = makeSandboxDir(t, 'siragpt-wf-unexpected-legacy-');
  const deploy3 = path.join(d3, 'deploy');
  const shared3 = path.join(deploy3, '.siragpt-publish.lock');
  const leg3 = path.join(d3, 'legacy.lock');
  fs.mkdirSync(shared3, { recursive: true, mode: 0o700 });
  fs.mkdirSync(leg3, { mode: 0o700 });
  const tok3 = 'f'.repeat(32);
  fs.writeFileSync(path.join(shared3, 'owner'), `token=${tok3}\nholder=publish-production-workflow\n`, { mode: 0o600 });
  const rFinUnexpected = spawnSync('bash', ['-c', finalizeScript], {
    env: {
      PATH: process.env.PATH,
      DEPLOY: deploy3,
      SIRAGPT_LEGACY_LOCK: leg3,
      SIRAGPT_LOCK_TOKEN: tok3,
      SIRAGPT_LEGACY_LOCK_HELD: '0',
      TARGET: NEW_COMMIT,
      LIVE: PRIOR_COMMIT,
      PUBLISH_OUTCOME: 'failure',
      VERIFY_BACKEND_OUTCOME: 'skipped',
      ORCH_OUTCOME: 'skipped',
      VERIFY_PUBLIC_OUTCOME: 'skipped',
    },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(rFinUnexpected.status, 2, rFinUnexpected.stdout + rFinUnexpected.stderr);
  assert.equal(fs.existsSync(path.join(shared3, 'degraded')), true);
  assert.match(fs.readFileSync(path.join(shared3, 'degraded'), 'utf8'), /unexpected_legacy_lock_held_at_finalize/);
  assert.equal(fs.existsSync(leg3), true, 'must never delete someone else legacy lock');
});
