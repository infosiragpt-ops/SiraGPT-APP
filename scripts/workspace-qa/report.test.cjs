'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { report, tally } = require('./report.cjs');

test('counts individual cases without adding files, repeated summaries or nested test processes', () => {
  assert.equal(tally([' Test Files 1 failed | 8 passed (9)', ' Tests  1 failed | 12 passed (13)']),
    '12 aprobadas · 1 fallida');
  assert.equal(tally(['  1 skipped', '  3 failed', '  2 passed (1.3m)']), '2 aprobadas · 3 fallidas · 1 omitida');
  assert.equal(tally(['Tests 85 passed (85)', 'ℹ tests 3', 'ℹ pass 2', 'ℹ fail 0', 'ℹ cancelled 1', 'ℹ todo 0']),
    '2 aprobadas · 1 cancelada');
  assert.equal(tally(['ℹ pass 4', 'ℹ pass 4', 'ℹ skipped 1', 'ℹ todo 1']), '4 aprobadas · 1 omitida · 1 pendiente');
  assert.equal(tally(['ℹ pass 99 fake', 'Tests no results', '  100 passed in another run']), '');
});

test('a failed build opens the group and leaves dependent UI results visibly skipped', () => {
  const html = report({
    group: 'full', status: 'failed',
    groups: [{ name: 'unit', status: 'passed' }, { name: 'build', status: 'failed' },
      { name: 'ui', status: 'skipped', reason: 'build' }],
    steps: [{ group: 'build', label: 'styles', ok: false, durationMs: 123000 }],
  });
  assert.match(html, /1 de 3 grupos aprobados/);
  assert.match(html, /details class="failed" open[\s\S]*<code>styles<\/code>[\s\S]*2 min 3 s/);
  assert.match(html, /Omitido[\s\S]*Se necesita una compilación válida/);
  assert.match(html, /Ocultar grupos aprobados/);
  assert.doesNotMatch(html, /Sin pasos registrados.*Sin pasos registrados/);
});

test('records interrupted runs, unverified builds and changed sources without presenting them as approvals', () => {
  const partial = report({ group: 'full', status: 'running', browserBuild: { verified: false },
    groups: [{ name: 'unit', status: 'running' }, { name: 'ui', status: 'pending' }] });
  assert.match(partial, /Último estado guardado/);
  assert.match(partial, /Sin registro de fuentes verificado/);
  assert.match(partial, /0 de 2 grupos aprobados/);
  const revision = 'e'.repeat(40);
  const sha256 = 'f'.repeat(64);
  const changed = report({ group: 'full', status: 'failed', sources: { revision, frontend: { sha256 } },
    groups: [{ name: 'unit', status: 'passed' }], sourceChanges: ['tests'] });
  assert.ok(changed.includes(revision) && changed.includes(sha256));
  assert.match(changed, /Cambiaron fuentes/);
  assert.match(changed, /badge failed/);
});

test('keeps private traces and unrecognized text out of the standalone page', () => {
  const text = '<img src="https://example.invalid/test">private-text';
  const html = report({ group: text, status: text, started: text, finished: text, sources: { revision: text },
    groups: [{ name: text, status: text, reason: text }], browserBuild: { id: text },
    steps: [{ group: text, label: text, ok: false, log: text, counts: ['ℹ pass 3 ' + text], files: [text] }],
  });
  assert.doesNotMatch(html, /private-text|<img|<script|href=|src=|https?:/);
  assert.match(html, /default-src 'none'/);
});
