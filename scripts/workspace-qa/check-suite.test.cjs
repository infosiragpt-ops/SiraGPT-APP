'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { core, compiled, full, schedule, runBackend, conclusion } = require('./suite.cjs');
const { sources, frontend, record, verify } = require('./provenance.cjs');

test('wall-clock limits run serially, with all requested files executed once', () => {
  const a = 'tests/document-extract-fastpath.test.js', b = 'tests/ocr-scanned-pdf.test.js';
  const other = 'tests/agent-task-worker-start.test.js';
  const short = 'tests/pdf-short-text.test.js', budget = 'tests/agent-runner-time-budget.test.js';
  const manifest = fs.readFileSync(path.join(__dirname, 'backend.txt'), 'utf8').trim().split(/\r?\n/);
  for (const name of [a, b, short, budget, other]) assert.ok(manifest.includes(name), name);
  for (const tests of [[a], [b], [other], [a, other, b], [other, b, a], [short], [budget], [other, short, a, budget, b], manifest]) {
    const invoked = [];
    runBackend(tests, (label, concurrency, files) => {
      invoked.push(...files);
      assert.ok(files.length);
      for (const name of files) {
        const group = [a, b].includes(name) ? 'backend-pdf-latency'
          : [short, budget].includes(name) ? 'backend-deadlines' : 'backend';
        assert.equal(label, group, name);
        assert.equal(concurrency, group === 'backend' ? 2 : 1, name);
      }
    }, () => false);
    assert.deepEqual(invoked.sort(), [...tests].sort());
  }
});

test('a failed timing assertion still fails backend, and loopback blocks halt it immediately', () => {
  const tests = ['tests/document-extract-fastpath.test.js', 'tests/agent-task-worker-start.test.js'];
  for (const stop of [false, true]) {
    const invoked = [];
    assert.throws(() => runBackend(tests, (label, concurrency, files) => {
      invoked.push(...files);
      if (concurrency === 1) throw Error('latency exceeded');
    }, () => stop), /latency exceeded/);
    assert.deepEqual(invoked, stop ? tests.slice(0, 1) : tests);
  }
  const mixed = [tests[0], 'tests/agent-runner-time-budget.test.js', tests[1]];
  for (const stop of [false, true]) {
    const invoked = [];
    assert.throws(() => runBackend(mixed, (label, _, files) => {
      invoked.push(...files);
      if (label === 'backend-deadlines') throw Error('deadline failed');
    }, () => stop), /deadline failed/);
    assert.deepEqual(invoked, stop ? mixed.slice(0, 2) : mixed);
  }
  assert.throws(() => runBackend(tests, (_, concurrency) => {
    if (concurrency === 2) throw Error('ordinary test failed');
  }, () => false), /ordinary test failed/);
});

function simulate(groups, failures = [], { keepGoing = true, blocked = false } = {}) {
  const snapshots = [], invoked = [], errors = [];
  const ok = schedule(groups, {
    save: state => snapshots.push(structuredClone(state)),
    failed: name => errors.push(name),
    blocked: () => blocked,
    keepGoing,
    execute: name => {
      invoked.push(name);
      if (failures.includes(name)) throw Error('synthetic failure');
    },
  });
  assert.equal(snapshots[0][0].status, 'running');
  return { ok, invoked, errors, groups: snapshots.at(-1) };
}

test('full runs all groups once, with one build before browsers and no historical snapshots', () => {
  const result = simulate(full);
  assert.equal(result.ok, true);
  assert.deepEqual(result.invoked, full);
  assert.equal(new Set(full).size, full.length);
  assert.equal(full.includes('historical'), false);
  assert.ok(core.every(name => full.includes(name)));
  assert.ok(compiled.every(name => full.indexOf(name) > full.indexOf('build')));
  assert.ok(result.groups.every(item => item.status === 'passed'));
});

test('group failures stay red even when the last group passes', () => {
  const result = simulate(['backend', 'build', 'ui', 'formats'], ['backend', 'ui']);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, ['backend', 'ui']);
  assert.deepEqual(result.groups.map(r => r.status), ['failed', 'passed', 'failed', 'passed']);
});

test('failed compilation never tests yesterday’s build', () => {
  const result = simulate(['build', ...compiled, 'turns'], ['build']);
  assert.equal(result.ok, false);
  assert.deepEqual(result.invoked, ['build', 'turns']);
  assert.ok(result.groups.slice(1, -1).every(item => item.status === 'skipped' && item.reason === 'build'));
});

test('a loopback violation halts every subsequent stage, including independent groups', () => {
  const result = simulate(['backend', 'build', 'turns'], ['backend'], { blocked: true });
  assert.equal(result.ok, false);
  assert.deepEqual(result.invoked, ['backend']);
  assert.ok(result.groups.slice(1).every(item => item.reason === 'loopback'));
});

test('core groups still stop on a failed prerequisite', () => {
  const result = simulate(core, ['types'], { keepGoing: false });
  assert.deepEqual(result.invoked, ['types']);
  assert.ok(result.groups.slice(1).every(item => item.reason === 'previous-failure'));
});

test('the final line distinguishes failures, skips and source drift without blaming passed groups', () => {
  const run = (groups, failures, options) => simulate(groups, failures, options).groups;
  const selected = ['unit', 'backend', 'build', 'ui'];
  assert.equal(conclusion({ status: 'failed', groups: run(selected, ['backend', 'build']) }),
    'Failed 2/4 groups (backend, build). Skipped 1 (ui). Passed 1.');
  assert.equal(conclusion({ status: 'failed', groups: run(selected, ['unit'], { blocked: true }) }),
    'Failed 1/4 groups (unit). Skipped 3 (backend, build, ui). Passed 0.');
  assert.equal(conclusion({ status: 'failed', groups: run(selected), sourceChanges: ['frontend'] }),
    'Failed verification. Passed 4/4 groups. Sources changed (frontend).');
  assert.equal(conclusion({ status: 'passed', groups: run(selected) }), 'Completed unit, backend, build, ui.');
  assert.equal(conclusion({ status: 'passed', groups: run(['types']), sourceChanges: ['tests'] }),
    'Completed types. Sources changed (tests).');
});

test('compiled styles must retain the active composer keyboard rule, including when minified', () => {
  const { checkKeyboardDock } = require('./check-styles.cjs');
  const compiled = '.chat-viewport[data-chat-keyboard=open] .chat-composer-dock{padding-bottom:calc(.375rem + var(--chat-mobile-bottom-clearance, env(safe-area-inset-bottom, 0px)))}';
  assert.doesNotThrow(() => checkKeyboardDock(compiled));
  assert.doesNotThrow(() => checkKeyboardDock(compiled.replace('=open', '="open"').replace('.375', '0.375')));
  const initial = compiled.replace('chat-composer-dock', 'chat-initial-stage');
  const fixed = '.chat-viewport[data-chat-keyboard=open] .chat-composer-dock{position:fixed;bottom:0}';
  assert.throws(() => checkKeyboardDock(initial + fixed), /Missing keyboard clearance/);
  assert.throws(() => checkKeyboardDock(compiled.replace('.375', '.625')), /Missing keyboard clearance/);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-qa-stamp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['.next', 'lib', 'messages', 'backend/src', 'tests']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  const write = (name, value) => fs.writeFileSync(path.join(root, name), value);
  write('lib/view.tsx', 'export default "one"');
  write('messages/es.json', '{}');
  write('.next/BUILD_ID', 'build-one');
  return { root, write };
}

test('standalone builds without a record are labeled, and cannot verify as part of full', t => {
  const { root } = fixture(t);
  assert.deepEqual(verify(root), { id: 'build-one', verified: false });
  assert.throws(() => verify(root, true));
});

test('same-size source or translation edits invalidate compiled checks, including mid-build changes', t => {
  const { root, write } = fixture(t);
  const before = frontend(root);
  assert.equal(before.files, 2);
  write('lib/view.tsx', 'export default "two"');
  assert.throws(() => record(root, before), /changed/);
  record(root, frontend(root));
  assert.equal(verify(root, true).verified, true);
  write('messages/es.json', '[]');
  assert.throws(() => verify(root), /does not match/);
  record(root, frontend(root));
  write('.next/BUILD_ID', 'build-two');
  assert.throws(() => verify(root), /does not match/);
});

test('client builds include shared runtime modules, transitive dependencies, types and policies', t => {
  const { root, write } = fixture(t);
  for (const name of [
    'services/docx-engine/section-request.js',
    'services/docx-engine/section-request.d.ts',
    'services/document-editing/document-output-intent.js',
    'services/document-editing/client-policy.json',
    'modules/doc-sandbox/shared/pdf-selection.js',
    'services/agent-harness/activity-kinds.json',
  ]) {
    const rel = 'backend/src/' + name;
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    write(rel, '1');
    const before = frontend(root);
    record(root, before);
    write(rel, '2');
    assert.throws(() => verify(root, true), /does not match/, name);
    assert.throws(() => record(root, before), /changed/, name);
  }
  record(root, frontend(root));
  write('backend/src/route.js', 'module.exports = true');
  assert.equal(verify(root, true).verified, true);
});

test('source stamps skip a symlink anywhere in the selected path', t => {
  const { root, write } = fixture(t);
  const start = frontend(root);
  fs.mkdirSync(path.join(root, 'tests', 'agents'));
  fs.symlinkSync(path.join(root, 'tests'), path.join(root, 'backend/src/services'), 'dir');
  write('tests/agents/react-run-outcome.js', 'module.exports = 1');
  assert.deepEqual(frontend(root), start);
});

test('records separate backend and fixture changes without following links or reading unrelated folders', t => {
  const { root, write } = fixture(t);
  const start = sources(root);
  fs.symlinkSync(path.join(root, 'tests'), path.join(root, 'lib', 'linked'));
  write('tests/sample.ts', 'export {}');
  write('backend/src/route.js', 'module.exports = 1');
  write('lib/.ignored.ts', 'export {}');
  write('private.txt', 'synthetic marker');
  const end = sources(root);
  assert.deepEqual(start.frontend, end.frontend);
  assert.notEqual(start.backend.sha256, end.backend.sha256);
  assert.notEqual(start.tests.sha256, end.tests.sha256);
  assert.ok(!JSON.stringify(end).includes('synthetic marker'));
});
