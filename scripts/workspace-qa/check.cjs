'use strict';

// Reproducible local checks. No package managers, downloaded browsers,
// .env files, external providers, account tokens or existing app servers.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const backend = path.join(root, 'backend');
const { report } = require('./report.cjs');
const { core: stages, compiled, full, schedule, runBackend, conclusion } = require('./suite.cjs');
const provenance = require('./provenance.cjs');
// Some historical snapshots expect a previous implementation and are
// known to fail on the unmodified baseline. Expose them explicitly, with
// the same failure semantics, without masking failures in the main suite.
const groups = ['all', 'full', ...full, 'postgres-current', 'historical'];
const group = process.argv[2];
const subset = process.argv.slice(3);
if (!group || !groups.includes(group) || (subset.length && !['ui', 'backend', 'historical'].includes(group))) {
  console.error('Usage: node scripts/workspace-qa/check.cjs <' + groups.join('|') + '> [listed files]');
  process.exit(2);
}

const selected = group === 'all' ? stages : group === 'full' ? full : [group];
for (const dir of [root, backend]) {
  // Frameworks and some backend loaders initialize dotenv before application
  // code. Fail without inspecting any values in a populated working tree.
  for (const suffix of ['', '.local', '.test', '.test.local', '.production', '.production.local']) {
    if (fs.existsSync(path.join(dir, '.env' + suffix))) throw Error('Use a clean fixture checkout without dotenv configuration.');
  }
}
const session = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-workspace-qa-'));
let output = session;
let currentGroup;
console.log('QA output ' + session);
const workingDirs = () => ({
  HOME: output, SIRA_QA_OUTPUT: output,
  SIRAGPT_LATENCY_DIR: path.join(output, 'latency'),
  ENTERPRISE_EXECUTION_STORE_DIR: path.join(output, 'graphs'),
  SIRAGPT_COWORK_STORE_DIR: path.join(output, 'cowork'), AGENT_ARTIFACT_DIR: path.join(output, 'artifacts'),
});
const env = {
  ...workingDirs(),
  PATH: process.env.PATH, LANG: 'C.UTF-8', TZ: 'UTC',
  NODE_ENV: 'test', NEXT_TELEMETRY_DISABLED: '1', PYTHONDONTWRITEBYTECODE: '1',
  SIRA_QA_PORT: process.env.SIRA_QA_PORT || '3431',
  SIRA_TEST_LIBREOFFICE: process.env.SIRA_TEST_LIBREOFFICE === '1' ? '1' : '0',
  SIRA_TEST_PDF: process.env.SIRA_TEST_PDF === '1' ? '1' : '0',
  SIRA_TEST_EPUB: process.env.SIRA_TEST_EPUB === '1' ? '1' : '0',
  SIRA_TEST_NBFORMAT: process.env.SIRA_TEST_NBFORMAT === '1' ? '1' : '0',
  // The statistics group already requires an independent SAV reader.
  // Also use it for the actual downloads when running the combined suite.
  SIRA_TEST_PYREADSTAT: selected.includes('statistics') || process.env.SIRA_TEST_PYREADSTAT === '1' ? '1' : '0',
};
if (selected.some(stage => ['browser', 'backend', ...compiled].includes(stage))) {
  const supplied = process.env.SIRA_TEST_CHROMIUM;
  const local = supplied || ['/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)) ||
    require('playwright').chromium.executablePath();
  if (!path.isAbsolute(local) || !fs.existsSync(local)) throw Error('Set SIRA_TEST_CHROMIUM to an installed browser executable.');
  env.SIRA_TEST_CHROMIUM = local;
}
const guard = path.join(__dirname, 'loopback.cjs');
const tsc = 'node_modules/typescript/bin/tsc';
// Playwright and Vitest spawn Node workers without the parent's execArgv.
// Child HTTP fixtures explicitly preload the same guard with a fresh env.
const workerOptions = { NODE_OPTIONS: '--require ' + JSON.stringify(guard) };
const result = { node: process.version, group, sources: provenance.sources(root),
  started: new Date().toISOString(), status: 'running',
  officeRequested: env.SIRA_TEST_LIBREOFFICE === '1',
  pyreadstatRequested: env.SIRA_TEST_PYREADSTAT === '1',
  pdfRequested: env.SIRA_TEST_PDF === '1',
  notebookRequested: env.SIRA_TEST_NBFORMAT === '1', epubRequested: env.SIRA_TEST_EPUB === '1', steps: [] };

const probe = spawnSync(process.execPath, [path.join(__dirname, 'check-guard.cjs')], { cwd: root, env, encoding: 'utf8' });
if (probe.status !== 0 || probe.stderr.trim().split(/\r?\n/).filter(line => line === 'QA_EXTERNAL_CONNECT_BLOCKED').length !== 3) {
  throw probe.error || Error('Loopback preflight failed');
}

function saveSummary() {
  const file = path.join(session, 'summary.json');
  fs.writeFileSync(file + '.next', JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(file + '.next', file);
  const page = path.join(session, 'report.html');
  fs.writeFileSync(page + '.next', report(result), { mode: 0o600 });
  fs.renameSync(page + '.next', page);
}

function files(stage) {
  const isBackend = stage === 'backend' || stage === 'historical';
  const cwd = isBackend ? backend : path.join(root, 'e2e');
  const manifest = fs.readFileSync(path.join(__dirname, stage + '.txt'), 'utf8').trim().split(/\r?\n/);
  const pattern = isBackend ? /^tests\/[\w.-]+\.test\.js$/ : /^[\w.-]+\.spec\.ts$/;
  const targets = subset.length ? subset : manifest;
  for (const name of targets) {
    if (!pattern.test(name) || !manifest.includes(name) || !fs.statSync(path.join(cwd, name)).isFile()) {
      throw Error('Expected a listed ' + stage + ' fixture');
    }
  }
  if (new Set(targets).size !== targets.length) throw Error('Duplicate ' + stage + ' fixture');
  return targets;
}

function run(label, args, options = {}) {
  console.log('\n> ' + label);
  const start = Date.now();
  const log = path.join(output, label + '.log');
  const fd = fs.openSync(log, 'wx', 0o600);
  let child;
  try {
    const command = options.python ? 'python3' : process.execPath;
    const flags = options.python ? ['-I', '-B'] : ['--require', guard];
    child = spawnSync(command, [...flags, ...args], {
      cwd: options.cwd || root, stdio: ['ignore', fd, fd], env: { ...env, ...options.env },
    });
  } finally { fs.closeSync(fd); }
  const lines = fs.readFileSync(log, 'utf8').replace(/\x1b\[[\d;]*m/g, '').trim().split(/\r?\n/);
  const blocked = lines.some(line => line.includes('QA_EXTERNAL_CONNECT_BLOCKED'));
  const ok = child.status === 0 && !blocked;
  const counts = lines.filter(line => /^(?:ℹ (?:tests|pass|fail|skipped|cancelled|todo) |\s*(?:Test Files |Tests |\d+ (?:passed|failed|skipped)\b))/.test(line));
  result.steps.push({ label, group: currentGroup, log: path.relative(session, log), ok, durationMs: Date.now() - start, code: child.status,
    signal: child.signal, files: options.files, counts, blocked });
  saveSummary();
  if (!ok) {
    // A source-text assertion can include an entire module. Never echo the
    // actual/expected bodies into the console. Keep full traces in this
    // run's private log and print the names and totals for triage.
    const failures = lines.filter(line => /^(?:test at |\s*✖ |\s*FAIL |\s*\d+\) |Error:|.*error TS\d+:)/.test(line));
    console.error([...failures.slice(-16), ...counts].map(line => line.slice(0, 240)).join('\n'));
    throw child.error || Error(label + ' failed. See ' + log);
  }
  console.log(counts.length ? counts.join('\n') : 'OK');
}

function memoryDatabase(currentOnly) {
  const compiler = process.env.SIRA_QA_PRISMA_DIR;
  for (const name of [
    'agent-trace-postgres', 'agent-history-http', 'chat-work-postgres', 'approval-postgres', 'codex-permission-postgres',
    'codex-workspace-review-postgres',
    'memory-settings-postgres', 'memory-commit-postgres', 'memory-postgres',
    'reader-memory-postgres', 'share-postgres', 'file-text-versions-postgres', 'file-restore-postgres', 'agent-edit-postgres', 'upload-receipt-postgres', 'project-create-postgres',
    ...(!currentOnly ? ['project-memory-postgres', 'project-memory-http-postgres'] : []),
  ]) {
    run(name, ['--test', 'scripts/workspace-qa/' + name + '.cjs'], {
      env: {
        ...(compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {}),
        ...(currentOnly && name === 'memory-postgres' ? { SIRA_QA_CURRENT_ONLY: '1' } : {}),
      },
    });
  }
}

function browserFixture(label, flag) {
  const compiler = process.env.SIRA_QA_PRISMA_DIR;
  run(label, ['node_modules/@playwright/test/cli.js', 'test', '-c',
    path.join(__dirname, 'playwright.config.cjs'), '--workers=1'], {
    env: { ...workerOptions, [flag]: '1', ...(compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {}) },
  });
}

const steps = {
  harness() {
    run('harness', ['--test', 'scripts/workspace-qa/check-suite.test.cjs', 'scripts/workspace-qa/report.test.cjs']);
    run('upload-next-contract', ['--test', '--test-concurrency=1', 'scripts/workspace-qa/upload-next-contract.cjs', 'scripts/workspace-qa/upload-expiry.cjs']);
  },
  'memory-ui'() { browserFixture('memory-browser', 'SIRA_QA_MEMORY'); },
  'coding-ui'() { browserFixture('coding-browser', 'SIRA_QA_CODING'); },
  'retry-ui'() { browserFixture('retry-browser', 'SIRA_QA_RETRY'); },
  'apps-ui'() { browserFixture('apps-project-browser', 'SIRA_QA_APPS'); },
  'receipt-ui'() { browserFixture('upload-receipt-browser', 'SIRA_QA_RECEIPT'); },
  'queue-ui'() { browserFixture('queue-browser', 'SIRA_QA_QUEUE'); },
  'reader-ui'() { browserFixture('reader-browser', 'SIRA_QA_READER'); },
  'documents-ui'() { browserFixture('document-browser', 'SIRA_QA_OFFICE'); },
  'text-ui'() {
    const compiler = process.env.SIRA_QA_PRISMA_DIR;
    run('text-browser', ['node_modules/@playwright/test/cli.js', 'test', '-c',
      path.join(__dirname, 'playwright.config.cjs'), '(?:document-editor|file-version-history)\\.spec\\.ts$', '--workers=1'], {
      files: ['document-editor.spec.ts', 'file-version-history.spec.ts'],
      env: { ...workerOptions, SIRA_QA_TEXT: '1', ...(compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {}) },
    });
  },
  formats() {
    browserFixture('formats-browser', 'SIRA_QA_FORMATS');
    run('format-pairs', ['scripts/workspace-qa/check-format-pairs.py', path.join(output, 'examples')], {
      python: true,
      env: process.env.SIRA_TEST_NBFORMAT_PYTHON ? { SIRA_TEST_NBFORMAT_PYTHON: process.env.SIRA_TEST_NBFORMAT_PYTHON } : {},
    });
  },
  turns() {
    const compiler = process.env.SIRA_QA_PRISMA_DIR;
    for (const name of ['agent-task-retry-postgres', 'agent-messages-postgres', 'inline-task-postgres', 'retry-worker-postgres', 'agent-turn-cluster', 'agent-capacity-cluster', 'editor-turn-cluster', 'composer-turn-postgres', 'queued-launch-postgres']) {
      run(name, ['--test', 'scripts/workspace-qa/' + name + '.cjs'], {
        env: compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {},
      });
    }
  },
  documents() {
    const compiler = process.env.SIRA_QA_PRISMA_DIR;
    run('word-review-postgres', ['--test', 'scripts/workspace-qa/word-review-postgres.cjs'], {
      env: compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {},
    });
    run('document-cluster', ['--test', 'scripts/workspace-qa/document-cluster.cjs'], {
      env: compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {},
    });
  },
  greetings() {
    const samples = [];
    for (let i = 1; i <= 5; i++) {
      run('greetings-' + i, [path.join(__dirname, 'greetings.cjs'), String(i)], { cwd: backend });
      samples.push(JSON.parse(fs.readFileSync(path.join(output, 'greetings-' + i + '.json'), 'utf8')));
    }
    const cold = samples.map(s => s.turns[0].textMs);
    const warm = samples.flatMap(s => s.turns.slice(1).map(t => t.textMs)).sort((a, b) => a - b);
    const timings = {
      fixture: 'HTTP with an immediate scripted provider',
      preloadsMs: samples.map(s => s.warmupMs),
      firstTextAfterPreloadMs: cold, subsequentTurns: warm.length,
      p50Ms: warm[Math.ceil(warm.length * .5) - 1], p95Ms: warm[Math.ceil(warm.length * .95) - 1],
      maximumMs: warm.at(-1), replays: samples.reduce((n, s) => n + s.replays, 0),
    };
    fs.writeFileSync(path.join(output, 'greetings.json'), JSON.stringify(timings, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify(timings));
  },
  burst() {
    const compiler = process.env.SIRA_QA_PRISMA_DIR;
    run('agent-burst', ['--test', 'scripts/workspace-qa/agent-burst.cjs'], {
      env: compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {},
    });
  },
  'coding-recovery'() {
    const compiler = process.env.SIRA_QA_PRISMA_DIR;
    run('codex-recovery', ['--test', 'scripts/workspace-qa/codex-recovery.cjs'], {
      env: compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {},
    });
  },
  redis() {
    run('admission-redis', ['--test', 'scripts/workspace-qa/admission-redis.cjs']);
    run('chat-stop-redis', ['--test', 'scripts/workspace-qa/chat-stop-redis.cjs']);
    run('resume-redis', ['--test', 'scripts/workspace-qa/resume-redis.cjs']);
    run('agent-task-retry-redis', ['--test', 'backend/tests/agent-task-retry-redis.test.js']);
    run('agent-task-worker-redis', ['--test', 'scripts/workspace-qa/agent-task-worker-redis.cjs']);
    run('codex-memory-redis', ['--test', 'scripts/workspace-qa/codex-memory-redis.cjs']);
    run('document-redis', ['--test', 'scripts/workspace-qa/document-redis.cjs']);
    run('reader-refresh-redis', ['--test', 'scripts/workspace-qa/reader-refresh-redis.cjs']);
  },
  postgres: () => memoryDatabase(false),
  'postgres-current': () => memoryDatabase(true),
  types() {
    run('types', ['--max-old-space-size=7700', tsc, '--noEmit', '--pretty', 'false', '--tsBuildInfoFile', path.join(output, 'qa.tsbuildinfo')]);
  },
  contracts() {
    run('compile-contracts', [tsc, '-p', 'tests/tsconfig.json']);
    const omitted = /\/(?:scripts\/|native-|publish-|verify-lenovo-|next-auth-|.*(?:billing|payment|deploy|github-secret|prod-release|credential|rollout|stripe))/;
    // Only freshly compiled test sources in the current checkout. Exclude
    // stale output and the separate Vitest directory.
    const tests = fs.globSync('tests/**/*.test.ts', { cwd: root })
      .filter(name => !name.startsWith('tests/lib/') && !omitted.test(name))
      .map(name => '.test-dist/' + name.replace(/\.ts$/, '.js')).sort();
    if (!tests.length) throw Error('No contracts found');
    run('contracts', ['--require', './tests/register-ts-paths.cjs', '--test', '--test-concurrency=2', ...tests], { files: tests.length });
  },
  unit() {
    run('unit', ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2'], { env: workerOptions });
  },
  backend() {
    runBackend(files('backend'), (label, concurrency, tests) => {
      const gc = tests.includes('tests/memory-leak-sse.test.js') ? ['--expose-gc'] : [];
      run(label, [...gc, '--test', '--test-concurrency=' + concurrency, ...tests], { cwd: backend, files: tests });
    }, () => result.steps.some(step => step.blocked));
  },
  statistics() {
    run('sav-xlsx', ['scripts/verify-spss-artifacts.cjs'], { cwd: backend });
    run('statistical-reference', ['scripts/workspace-qa/check-statistics.py'], { python: true });
    run('statistical-sav', ['scripts/workspace-qa/check-statistical-sav.py'], { python: true });
  },
  historical() {
    const tests = files('historical');
    run('historical', ['--test', '--test-concurrency=2', ...tests], { cwd: backend, files: tests });
  },
  browser() {
    run('browser', ['--test', '--test-concurrency=1', 'tests/browser-live-loopback.cjs', 'tests/report-html-browser.cjs'], { cwd: backend });
  },
  build() {
    run('messages', ['--test', 'scripts/workspace-qa/messages.test.cjs']);
    run('editor', ['scripts/prepare-code-editor.cjs']);
    const before = provenance.frontend(root);
    run('build', ['--max-old-space-size=8550', 'node_modules/next/dist/bin/next', 'build', '--no-lint'],
      { env: { NODE_ENV: 'production' } });
    run('styles', ['scripts/workspace-qa/check-styles.cjs']);
    result.build = provenance.record(root, before);
  },
  ui() {
    const tests = files('ui');
    const matches = tests.map(name => name.replace(/\./g, '\\.') + '$');
    run('ui', ['node_modules/@playwright/test/cli.js', 'test', '-c', path.join(__dirname, 'playwright.config.cjs'), ...matches], { files: tests, env: workerOptions });
  },
};

function execute(stage) {
  currentGroup = stage;
  if (group === 'full') {
    output = path.join(session, stage);
    fs.mkdirSync(output, { mode: 0o700 });
    Object.assign(env, workingDirs());
    console.log('\n== ' + stage + ' ==');
  }
  if (compiled.includes(stage)) {
    result.browserBuild = provenance.verify(root, group === 'full');
    if (!result.browserBuild.verified) console.warn('Local build without a QA source record.');
  }
  steps[stage]();
  if (compiled.includes(stage)) {
    const after = provenance.verify(root, group === 'full');
    if (after.id !== result.browserBuild.id) throw Error('The build changed during browser tests.');
  }
}

saveSummary();
try {
  const ok = schedule(selected, {
    execute,
    blocked: () => result.steps.some(step => step.blocked),
    failed(name, error) {
      const message = error?.qaHint || (error instanceof Error && error.message.split('\n')[0]) || 'Unknown error';
      console.error('Failed group ' + name + '. ' + message.slice(0, 230));
    },
    keepGoing: group === 'full',
    save: progress => { result.groups = progress; saveSummary(); },
  });
  const current = provenance.sources(root);
  result.sourceChanges = ['frontend', 'backend', 'tests'].filter(key => result.sources[key].sha256 !== current[key].sha256);
  if (result.sourceChanges.length) console.error('Source changed during checks: ' + result.sourceChanges.join(', '));
  result.status = ok && (group !== 'full' || !result.sourceChanges.length) ? 'passed' : 'failed';
} finally {
  if (result.status === 'running') result.status = 'failed';
  result.finished = new Date().toISOString();
  saveSummary();
}
if (result.status !== 'passed') process.exitCode = 1;
console.log(conclusion(result) + ' Report ' + path.join(session, 'summary.json'));
