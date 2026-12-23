'use strict';

// Keep the small commands independently usable. "full" adds the services
// and readers that require a prepared local machine. It never falls back to
// a simulated database or a different PostgreSQL version.
const core = ['types', 'contracts', 'unit', 'backend', 'statistics', 'browser', 'build', 'ui'];
const compiled = ['ui', 'memory-ui', 'documents-ui', 'text-ui', 'coding-ui', 'retry-ui', 'apps-ui', 'queue-ui', 'receipt-ui', 'reader-ui', 'formats'];
const full = [
  'harness', 'types', 'contracts', 'unit', 'backend', 'statistics', 'browser',
  'postgres', 'redis', 'turns', 'documents', 'coding-recovery', 'greetings', 'burst',
  'build', ...compiled,
];

function schedule(stages, { execute, save, keepGoing, blocked, failed }) {
  const report = stages.map(name => ({ name, status: 'pending' }));
  let stop;
  let failedBuild = false;
  for (const item of report) {
    const reason = stop || (failedBuild && compiled.includes(item.name) ? 'build' : null);
    if (reason) {
      item.status = 'skipped';
      item.reason = reason;
      save(report);
      continue;
    }
    const start = Date.now();
    item.status = 'running';
    save(report);
    try {
      execute(item.name);
      item.status = 'passed';
    } catch (error) {
      item.status = 'failed';
      if (item.name === 'build') failedBuild = true;
      if (blocked()) stop = 'loopback';
      else if (!keepGoing) stop = 'previous-failure';
      // Keep full assertion bodies and provider logs out of the roll-up.
      failed(item.name, error);
    }
    item.durationMs = Date.now() - start;
    save(report);
  }
  return report.every(item => item.status === 'passed');
}

function conclusion({ status, groups, sourceChanges = [] }) {
  const names = state => groups.filter(item => item.status === state).map(item => item.name);
  const passed = names('passed');
  const failed = names('failed');
  const skipped = names('skipped');
  const drift = sourceChanges.length ? ' Sources changed (' + sourceChanges.join(', ') + ').' : '';
  if (status === 'passed') return 'Completed ' + passed.join(', ') + '.' + drift;
  if (!failed.length && !skipped.length) {
    return `Failed verification. Passed ${passed.length}/${groups.length} groups.` + drift;
  }
  const summary = failed.length ? `Failed ${failed.length}/${groups.length} groups (${failed.join(', ')}).` : 'Failed verification.';
  const ignored = skipped.length ? ` Skipped ${skipped.length} (${skipped.join(', ')}).` : '';
  return summary + ignored + ` Passed ${passed.length}.` + drift;
}

// Keep real deadlines out of the concurrent batch. The second reader gets
// 3200 ms, and a delay of 500 ms can move a turn past the 5 s cutoff.
// Nothing here changes the time limits or removes files from the manifest.
function runBackend(tests, execute, blocked) {
  const measured = new Set(['tests/document-extract-fastpath.test.js', 'tests/ocr-scanned-pdf.test.js']);
  const deadlines = new Set(['tests/agent-runner-time-budget.test.js', 'tests/pdf-short-text.test.js']);
  const phases = [
    ['backend-pdf-latency', 1, tests.filter(name => measured.has(name))],
    ['backend-deadlines', 1, tests.filter(name => deadlines.has(name))],
    ['backend', 2, tests.filter(name => !measured.has(name) && !deadlines.has(name))],
  ];
  let failure;
  for (const [label, concurrency, files] of phases) {
    if (!files.length) continue;
    try {
      execute(label, concurrency, files);
    } catch (error) {
      if (blocked()) throw error;
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

module.exports = { core, compiled, full, schedule, runBackend, conclusion };
