'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TOOLS } = require('../src/services/codex/build-tools');
const { FileStateTracker } = require('../src/services/codex/file-state');
const { applyEdit } = require('../src/services/codex/edit-matching');
const { accessFor, scheduleToolCalls } = require('../src/services/codex/tool-scheduler');

const read = path => ({ name: 'read_file', args: { path } });
const edit = path => ({ name: 'edit_file', args: { path } });
const batches = calls => scheduleToolCalls(calls).map(batch => batch.map(call => calls.indexOf(call)));

test('path aliases and directory replacements cannot race in one scheduled turn', () => {
  for (const alias of ['./src/./café.ts', 'src//café.ts', 'src\\café.ts', 'src/cafe\u0301.ts', 'SRC/CAFÉ.TS']) {
    const path = 'src/café.ts';
    assert.deepEqual(batches([read(path), edit(alias), read(path)]), [[0], [1], [2]], alias);
    assert.deepEqual(batches([read(path), read(alias)]), [[0, 1]]);
  }
  assert.deepEqual(batches([edit('src'), edit('src/a.js'), read('src/b.js')]), [[0], [1, 2]]);
  assert.deepEqual(batches([edit('src/a.js'), read('src'), read('src/b.js')]), [[0], [1, 2]]);
  assert.deepEqual(batches([edit('src/a'), edit('src/ab'), edit('src2/a')]), [[0, 1, 2]]);
  assert.deepEqual(batches([edit('a.js'), edit(''), read('b.js')]), [[0], [1], [2]]);
  assert.deepEqual(batches([edit('a.js'), { name: 'repo_map' }, read('b.js')]), [[0], [1, 2]]);
});

test('a multi-file patch identifies both sides of moves while retaining an exclusive batch', () => {
  const patch = [
    '*** Begin Patch', '*** Update File: app/notes.js', '*** Move to: src/notes.js',
    '@@', '-a', '+b', '*** Add File: README.md', '+texto',
    '*** Delete File: old.txt', '*** End Patch',
  ].join('\n');
  const call = { name: 'apply_patch', args: { path: 'unrelated.txt', patch } };
  const info = accessFor(call);
  assert.equal(info.kind, 'file-write');
  assert.equal(info.parallel, false);
  assert.deepEqual(info.writes, new Set(['app/notes.js', 'src/notes.js', 'readme.md', 'old.txt']));
  assert.deepEqual(info.reads, new Set(['app/notes.js', 'old.txt']));
  assert.deepEqual(batches([read('a'), read('b'), call, edit('z')]), [[0, 1], [2], [3]]);
  for (const args of [{ path: 'one.js' }, { patch: 'incomplete' }, null]) {
    const a = accessFor({ name: 'apply_patch', args });
    assert.equal(a.parallel, false);
    assert.deepEqual(a.writes, new Set(['*']));
  }
});

test('the Coding tool selects the exact repetition only on a current read and preserves surrounding bytes', async () => {
  const name = 'notas.ts';
  const draft = '\uFEFFconst a = "Lima";\r\nconst b = "Lima";\r\n';
  let value = draft;
  const writes = [];
  const runner = {
    readFile: async () => ({ content: value }),
    async writeFiles(_project, files) { writes.push(files); value = files[0].content; },
  };
  const ctx = { runner, project: 'qa-project', fileStateTracker: new FileStateTracker() };
  const load = () => TOOLS.read_file.execute({ path: name }, ctx);
  const change = arg => TOOLS.edit_file.execute({ path: name, find: 'Lima', replace: '$& · Q2', ...arg }, ctx);
  assert.equal((await change({ occurrence: 2 })).isError, true);
  await load();
  for (const option of [{}, { replaceAll: 'false' }, { occurrence: 0 }, { occurrence: null }, { occurrence: true },
    { occurrence: 1, replaceAll: true }, { occurrence: 2.5 }, { occurrence: 3 }]) {
    assert.equal((await change(option)).isError, true);
  }
  assert.equal(writes.length, 0);
  value += '// cambio externo\n';
  assert.match((await change({ occurrence: 2 })).observation, /cambió/);
  assert.equal(writes.length, 0);
  value = draft;
  await load();
  const applied = await change({ occurrence: 2 });
  assert.equal(applied.isError, false);
  assert.match(applied.observation, /aparición 2/);
  assert.equal(value, '\uFEFFconst a = "Lima";\r\nconst b = "$& · Q2";\r\n');
  assert.equal(writes.length, 1);
});

test('numbered edits do not normalize or silently fall back to another occurrence', () => {
  for (const [text, find] of [['“Lima”', '"Lima"'], ['x\r\ny', 'x\ny'], ['  a\n  b', 'a\nb']]) {
    assert.equal(applyEdit(text, find, 'Q2').ok, true);
    assert.equal(applyEdit(text, find, 'Q2', { occurrence: 1 }).ok, false);
  }
  assert.equal(applyEdit('aaa', 'aa', 'b').reason, 'ambiguous');
  assert.equal(applyEdit('aaa', 'aa', 'b', { occurrence: 2 }).next, 'ab');
  assert.equal(applyEdit('aaa', 'aa', 'b', { replaceAll: true }).next, 'ba');
  assert.equal(applyEdit('aaa', 'aa', 'b', { replaceAll: false, occurrence: 1 }).next, 'ba');
  assert.equal(applyEdit('x'.repeat(100001), 'x', 'y', { replaceAll: true }).reason, 'edit_too_large');
});
