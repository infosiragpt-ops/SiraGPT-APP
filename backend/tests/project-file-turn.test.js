'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProjectFileTurn, digest } = require('../src/services/codex/project-file-turn');
const { safeSaveEditorFile, safeReadEditorFile } = require('../../scripts/code-runner-fs-helper');
const { formatObservation } = require('../src/services/react-agent');

const code = 'module.exports = 2;\r\n';
function setup(t, original = code, cap = 1000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-checked-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.js');
  if (original !== null) fs.writeFileSync(file, original);
  const saves = [];
  const runner = {
    readEditorFile(id, rel) { return { ok: true, ...safeReadEditorFile(dir, rel) }; },
    saveEditorFile(id, value) {
      saves.push({ id, ...value });
      return { ok: true, ...safeSaveEditorFile(dir, value) };
    },
  };
  const turn = createProjectFileTurn(cap);
  const scope = { userId: 'a', chatId: 'c', projectId: 'p', path: 'a.js', runner };
  const read = (opts = {}) => turn.read({ ...scope, offset: 0, column: 0, limit: 200, maxChars: 80000, ...opts });
  const write = (content, opts) => turn.write({ ...scope, content, ...opts });
  return { file, saves, read, write, runner, turn, scope, cap };
}

for (const [name, content] of [
  ['empty', ''], ['one line', 'A🌎B'.repeat(20000)], ['many lines', 'más\r\n'.repeat(981)],
  ['escaped', '"🟡\n'.repeat(5000)], ['empty lines', '\n'.repeat(1003)],
  ['Unicode and BOM', '\ufeff¿Listo?\r\n🍐\núltima\n'], ['tabs', '\t'.repeat(10000)],
]) {
  test('bounded pages cover the original exactly before an edit of ' + name, async t => {
    const { read, write, cap, saves, file } = setup(t, content);
    let next = { offset: 0, column: 0 }, pages = 0, restored = '';
    while (next) {
      const page = await read(next);
      assert.equal(page.ok, true);
      assert.equal(page.revision, digest(content));
      assert.deepEqual(JSON.parse(formatObservation(page, cap)), page);
      assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(page.content), 'never split a code point');
      restored += page.content;
      if (page.lineBreakAfter) restored += '\n';
      next = page.next;
      pages++;
      assert.ok(pages < 900);
      if (next && restored.length < content.length) {
        assert.equal(page.complete, false);
        assert.equal((await write('too early')).code, 'read_required');
      }
    }
    assert.equal(restored, content);
    assert.equal(saves.length, 0);
    assert.equal((await write('nueva versión')).ok, true);
    assert.deepEqual(saves, [{ id: 'p', path: 'a.js', expectedRevision: digest(content), content: 'nueva versión' }]);
    assert.equal(fs.readFileSync(file, 'utf8'), 'nueva versión');
  });
}

test('out-of-order pages and repeats cannot fill a gap', async t => {
  const s = setup(t, 'alpha\nbeta\ngamma');
  assert.equal((await s.read({ offset: 2 })).complete, false);
  for (let i = 0; i < 2; i++) assert.equal((await s.read({ limit: 1 })).complete, false);
  assert.equal((await s.write('not yet')).code, 'read_required');
  assert.equal((await s.read({ offset: 1, limit: 1 })).complete, true);
  assert.equal((await s.write(code)).ok, true);
});

test('a change between pages or a deletion before save cannot be accepted as a new baseline', async t => {
  const s = setup(t, 'a\nb\nc');
  await s.read({ limit: 1 });
  fs.writeFileSync(s.file, 'a\n7\nc');
  assert.equal((await s.read({ offset: 1 })).code, 'file_conflict');
  assert.equal((await s.write('bad')).ok, false);
  const fresh = setup(t);
  await fresh.read();
  fs.unlinkSync(fresh.file);
  assert.equal((await fresh.write('bad')).code, 'file_conflict');
  assert.equal(fs.existsSync(fresh.file), false);
});

for (const field of ['userId', 'chatId', 'projectId']) {
  test('a read in another ' + field + ' cannot authorize replacement', async t => {
    const s = setup(t);
    await s.read();
    const result = await s.write('incorrect', { [field]: 'other', expectedRevision: digest(code) });
    assert.equal(result.code, 'file_conflict');
    assert.equal(s.saves[0].expectedRevision, null);
    assert.equal(fs.readFileSync(s.file, 'utf8'), code);
  });
}

test('an issued readback verifies all bytes of a multi-page file after checks', async t => {
  const s = setup(t, null);
  const content = '// comentario\n'.repeat(800) + code;
  const write = await s.write(content);
  const read = await s.read();
  assert.equal(read.truncated, true);
  assert.ok(read.content.length < content.length);
  const identity = { projectId: 'p', userId: 'a', chatId: 'c' };
  const ctx = { ...identity, projectFileTurn: s.turn, codingWorkspace: { projectId: 'p' } };
  const guard = require('../src/services/codex/coding-finalize-guard').createCodingFinalizeGuard({
    userQuery: 'Crea a.js y ejecuta las pruebas.', ...identity,
  });
  const run = (observation, expected = content) => guard({ ctx, answer: 'Archivo guardado y comprobado.',
    steps: [{ actions: [
      { tool: 'project_write', args: { path: 'a.js', content: expected }, observation: write },
      { tool: 'project_exec', args: { cmd: ['node', '--test'] },
        observation: { ok: true, exitCode: 0, timedOut: false, truncated: false, stdout: '# tests 1\n# pass 1\n# fail 0\n', stderr: '' } },
      { tool: 'project_read', args: { path: 'a.js' }, observation },
    ] }],
  });
  assert.equal(run(read).ok, true, JSON.stringify(run(read)));
  assert.equal(run(structuredClone(read)).ok, false);
  assert.equal(run(read, content.replace('2;', '9;')).ok, false);
  assert.equal((await setup(t, content).read()).revision, read.revision);
  assert.equal(run(await setup(t, content).read()).ok, false);
});

test('a malformed read cannot grant a write and an uncertain save never falls back', async t => {
  const s = setup(t);
  s.runner.readEditorFile = async () => ({ ok: true, path: 'a.js', content: code,
    sizeBytes: Buffer.byteLength(code), revision: digest(code.trim()) });
  assert.equal((await s.read()).code, 'runner_unreachable');
  assert.equal((await s.write('other')).code, 'file_conflict');
  assert.equal(fs.readFileSync(s.file, 'utf8'), code);
  let attempts = 0;
  s.runner.saveEditorFile = async () => { attempts++; throw new Error('uncertain'); };
  s.runner.writeFiles = async () => assert.fail('no unguarded write');
  assert.equal((await s.write('other')).code, 'incomplete_write');
  assert.equal(attempts, 1);
});

test('batch edits require a complete current file, exact private approval and post-save verification', async t => {
  const before = 'cabecera\r\n' + code + code;
  const after = '// informe\r\n' + code + 'module.exports = 3;\r\n';
  const edits = [{ oldText: '2;', newText: '3;', offset: 2 }, { oldText: 'cabecera', newText: '// informe' }];
  const s = setup(t, before);
  const input = { ...s.scope, edits };
  const bound = async () => true;
  const edit = extra => s.turn.edit({ ...input, ...extra }, bound);
  assert.equal((await edit()).code, 'read_required');
  await s.read({ limit: 1 });
  assert.equal((await edit()).code, 'read_required');
  assert.equal((await s.turn.prepareEditReview(input, bound)).code, 'read_required');
  const previous = await s.read();
  assert.equal((await edit({ edits: [{ oldText: '2;', newText: '3;' }] })).code, 'target_ambiguous');
  const review = await s.turn.prepareEditReview(input, bound);
  assert.equal(review.display.output, digest(after));
  assert.deepEqual(await review.load(), { ...review.display, before, after });
  assert.equal((await edit({ edits: [{ ...edits[0], newText: '4;' }], approved: review.display })).code, 'file_conflict');
  assert.equal((await s.turn.edit(input, async () => false)).code, 'project_changed');
  assert.equal((await edit({ chatId: 'other' })).code, 'read_required');
  assert.equal((await edit({ projectId: 'other' })).code, 'read_required');
  assert.equal((await edit({ userId: 'other' })).code, 'read_required');
  assert.equal(s.saves.length, 0);
  const result = await edit({ approved: review.display });
  assert.equal(s.saves.length, 1);
  assert.equal(fs.readFileSync(s.file, 'utf8'), after);
  assert.equal(result.changes, 2);
  assert.equal(await review.load(), null);
  const read = await s.read();
  const identity = { projectId: 'p', userId: 'a', chatId: 'c' };
  const ctx = { ...identity, projectFileTurn: s.turn, codingWorkspace: { projectId: 'p' } };
  const guard = require('../src/services/codex/coding-finalize-guard').createCodingFinalizeGuard({
    userQuery: 'Edita a.js y ejecuta las pruebas.', ...identity,
  });
  const run = (observation, receipt = result, changes = edits) => guard({ ctx, answer: 'Archivo guardado y comprobado.',
    steps: [{ actions: [
      { tool: 'project_edit', args: { path: 'a.js', edits: changes }, observation: receipt },
      { tool: 'project_exec', args: { cmd: ['node', '--test'] },
        observation: { ok: true, exitCode: 0, timedOut: false, truncated: false, stdout: '# tests 1\n# pass 1\n# fail 0\n', stderr: '' } },
      { tool: 'project_read', args: { path: 'a.js' }, observation },
    ] }],
  });
  assert.equal(run(read).ok, true, JSON.stringify(run(read)));
  assert.equal(run(previous).ok, false);
  assert.equal(run(structuredClone(read)).ok, false);
  assert.equal(run(read, structuredClone(result)).ok, false);
  assert.equal(run(read, result, edits.slice(1)).ok, false);
});

test('a stale or interrupted edit cannot replace a newer file', async t => {
  for (const reason of ['race', 'stop']) {
    const s = setup(t);
    const token = new AbortController();
    await s.read();
    const result = await s.turn.edit({ ...s.scope, edits: [{ oldText: '2', newText: '3' }], signal: token.signal },
      async () => {
        if (reason === 'stop') token.abort();
        else fs.writeFileSync(s.file, 'not the original');
        return true;
      });
    assert.equal(result.code, reason === 'stop' ? 'cancelled' : 'file_conflict');
    assert.equal(fs.readFileSync(s.file, 'utf8'), reason === 'stop' ? code : 'not the original');
  }
});
