'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-edits-'));
process.env.SANDBOX_ROOT = dir;
process.env.SANDBOX_LOCAL_SESSION_TTL_MS = '600000';
process.env.SANDBOX_MAX_FILE_BYTES = '4096';
const sandbox = require('../src/services/sandbox/session-manager');
const { buildSandboxDocTools } = require('../src/services/agent-harness/tools/sandbox-doc-tools');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const userId = 'fictional-editor';
const file = 'Notas.txt';
const before = '\uFEFFLima | Previsión\r\nLima | Previsión\r\nFin\r\n';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function session(t, text = before, owner = userId) {
  const { sessionId: id, workdir } = await sandbox.createSession({ userId: owner });
  t.after(() => sandbox.destroySession(id));
  assert.equal(sandbox.writeFile(id, file, text).ok, true);
  const name = path.join(workdir, file);
  return { id, name, workdir, data: () => fs.readFileSync(name, 'utf8') };
}

test('default patching refuses ambiguous text, leaving both copies byte identical', async t => {
  const { id, data } = await session(t);
  const rejected = sandbox.patchFile(id, file, 'Lima', 'Cusco');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'old_text_not_unique');
  assert.equal(rejected.occurrences, 2);
  assert.equal(data(), before);
  const edited = sandbox.patchFile(id, file, 'Lima', 'Cusco', { occurrence: 2 });
  assert.equal(edited.replacements, 1);
  assert.equal(data(), before.replace('\nLima', '\nCusco'));
});


function edits(id, owner = userId) {
  const { createToolRegistry } = require('../src/services/agent-harness/tool-registry');
  const registry = createToolRegistry();
  for (const tool of buildSandboxDocTools(id, owner)) registry.register(tool);
  return {
    read: registry.toAgentTool('sandbox_read'),
    write: registry.toAgentTool('sandbox_write'),
    patch: registry.toAgentTool('sandbox_patch'),
  };
}

test('a fresh read, a precise change and an explicit bulk change retain exact bytes', async t => {
  const { id, data } = await session(t);
  const { read, patch, write } = edits(id);
  assert.equal(read.cacheable, false);
  assert.equal(patch.cacheable, false);
  assert.equal(write.cacheable, false);
  const target = { path: file, old_text: 'Lima', new_text: '$& · $1 · ☀️' };
  assert.equal((await patch.execute(target)).error, 'read_before_edit');
  assert.equal((await write.execute({ path: file, content: 'Otro documento' })).error, 'read_before_write');
  const initial = await read.execute({ path: file });
  assert.ok(initial.content.includes('Lima | Previsión\r\n'));
  assert.equal(initial.sha256, undefined);
  assert.equal((await patch.execute(target)).error, 'old_text_not_unique');
  await assert.rejects(patch.execute({ ...target, occurrence: '2' }));
  await assert.rejects(patch.execute({ ...target, replace_all: 'false' }));
  assert.equal((await patch.execute({ ...target, replace_all: true, occurrence: 1 })).error, 'invalid_selection');
  assert.equal((await patch.execute({ ...target, occurrence: 3 })).error, 'occurrence_not_found');
  assert.equal(data(), before);
  assert.equal((await patch.execute({ ...target, occurrence: 2 })).replacements, 1);
  const expected = before.replace('\nLima', () => '\n' + target.new_text);
  assert.equal(data(), expected);
  const many = await patch.execute({ path: file, old_text: 'Previsión', new_text: 'Meta', replace_all: true });
  assert.equal(many.replacements, 2);
  const changed = expected.replaceAll('Previsión', 'Meta');
  assert.equal(data(), changed);
  assert.ok((await read.execute({ path: file })).content.includes('Lima | Meta'));
  const fresh = await write.execute({ path: 'copia/otra.txt', content: 'contenido' });
  assert.equal(fresh.ok, true);
  assert.equal((await patch.execute({ path: 'copia/otra.txt', old_text: 'contenido', new_text: '' })).ok, true);
  assert.equal((await read.execute({ path: 'copia/otra.txt' })).content, '');
  assert.equal(data(), changed);
});

test('two tools bound to the same revision have just one writer until the second reads again', async t => {
  const { id, data } = await session(t);
  const turns = [edits(id), edits(id)];
  for (const turn of turns) await turn.read.execute({ path: file });
  const updated = await Promise.all(turns.map((turn, i) => turn.patch.execute({
    path: file, old_text: 'Lima', occurrence: i + 1, new_text: 'Lugar ' + (1 + i),
  })));
  const loser = updated.findIndex(r => r.error === 'changed_since_read');
  assert.ok(loser >= 0);
  assert.equal(updated.filter(r => r.ok).length, 1);
  assert.equal((data().match(/Lugar/g) || []).length, 1);
  const again = { path: file, old_text: 'Lima', new_text: 'Piura' };
  assert.equal((await turns[loser].patch.execute(again)).error, 'read_before_edit');
  await turns[loser].read.execute({ path: file });
  assert.equal((await turns[loser].patch.execute(again)).ok, true);
  assert.match(data(), /Piura/);
  assert.match(data(), /Lugar/);
  assert.equal((await turns[1 - loser].write.execute({ path: file, content: 'Obsoleto' })).error, 'changed_since_read');
  assert.match(data(), /Lugar/);
});

test('failed staging, text decoding, output caps and partial reads leave no residue', async t => {
  const { id, name, workdir, data } = await session(t, 'é'.repeat(100) + 'Fin');
  const original = data();
  const { read, patch, write } = edits(id);
  const clipped = await read.execute({ path: file, maxBytes: 101 });
  assert.ok(clipped.truncated);
  assert.equal(clipped.content, 'é'.repeat(50));
  const change = { path: file, old_text: 'Fin', new_text: 'Opción' };
  assert.equal((await patch.execute(change)).error, 'read_full_file_first');
  assert.equal((await write.execute({ path: file, content: 'otra' })).error, 'read_full_file_first');
  await read.execute({ path: file });
  assert.equal((await patch.execute({ ...change, new_text: '🎨'.repeat(1024) })).error, 'edit_too_large');
  assert.equal((await patch.execute({ ...change, new_text: '\0' })).error, 'not_text');
  assert.equal((await patch.execute({ ...change, new_text: '\ud800' })).error, 'not_text');
  assert.equal(data(), original);
  const move = t.mock.method(fs, 'renameSync', () => { throw new Error('simulated I/O failure'); });
  try { assert.equal((await patch.execute(change)).ok, false); }
  finally { move.mock.restore(); }
  assert.deepEqual(fs.readdirSync(workdir), [file]);
  assert.equal(data(), original);
  assert.equal((await patch.execute(change)).ok, true);
  for (const bytes of [Buffer.from([65, 255]), Buffer.from('A\0B'), Buffer.from('%PDF-1.7')]) {
    fs.writeFileSync(name, bytes);
    assert.equal(sandbox.readFile(id, file).error, 'not_text');
    assert.equal(sandbox.patchFile(id, file, 'A', 'X').error, 'not_text');
    assert.deepEqual(fs.readFileSync(name), bytes);
  }
});

test('a receipt covers the whole file, including a change beyond the visible prefix', async t => {
  const { id, data, name } = await session(t, 'Inicio' + 'a'.repeat(400));
  const first = sandbox.readFile(id, file, { maxBytes: 100 });
  assert.equal(first.sha256, digest(data()));
  fs.appendFileSync(name, 'b');
  assert.equal(sandbox.patchFile(id, file, 'Inicio', 'Arranque', { expectedSha256: first.sha256 }).error, 'changed_since_read');
  assert.equal(data(), 'Inicio' + 'a'.repeat(400) + 'b');
});

test('tool registration is bound to the session owner and does not revive expired workspaces', async t => {
  const a = await session(t);
  const b = await session(t, before, 'another-user');
  assert.throws(() => edits(a.id, 'another-user'), /sandbox_session_unavailable/);
  assert.throws(() => buildSandboxDocTools(a.id, null), /sandbox_session_unavailable/);
  const first = edits(a.id);
  const second = edits(b.id, 'another-user');
  await first.read.execute({ path: file });
  await second.read.execute({ path: file });
  const info = sandbox.snapshot();
  assert.equal(info.sessions, 2);
  assert.equal(info.ttlMs, 600_000);
  assert.ok(!JSON.stringify(info).includes(a.id));
  const now = Date.now();
  sandbox.getSession(a.id).lastTouched = now - info.ttlMs;
  assert.equal(sandbox.destroyExpired(now), 1);
  assert.equal(sandbox.destroyExpired(now), 0);
  assert.equal(sandbox.touchSession(a.id), false);
  assert.equal(sandbox.destroySession(a.id), false);
  assert.equal(fs.existsSync(a.workdir), false);
  const arg = { path: file, old_text: 'Fin', new_text: 'Cierre' };
  assert.equal((await first.patch.execute(arg)).error, 'session_not_found');
  assert.equal((await second.patch.execute(arg)).ok, true);
  assert.equal(b.data(), before.replace('Fin', 'Cierre'));
  sandbox.getSession(b.id).lastTouched = now - info.ttlMs;
  assert.equal(sandbox.getSession(b.id), null);
  assert.equal((await second.read.execute({ path: file })).error, 'session_not_found');
  assert.equal(sandbox.snapshot().sessions, 0);
});


test('the harness emits a paired timeline for a real edit and a fresh reread', async t => {
  const { attachHarness } = require('../src/services/agent-harness/run-agent-turn');
  const { id, data } = await session(t);
  const events = [];
  const harness = await attachHarness({
    userId, chatId: 'fixture-review', sandboxSessionId: id, mcpEnabled: false,
    write: async frame => { events.push(frame); },
  });
  const get = name => harness.tools.find(tool => tool.name === 'sandbox_' + name);
  assert.equal(get('read').cacheable, false);
  const read = await get('read').execute({ path: file }, {});
  assert.ok(read.content.includes('Lima'));
  const task = { path: file, old_text: 'Lima', new_text: 'Arequipa' };
  const ambiguous = await get('patch').execute(task, {});
  assert.equal(ambiguous.error, 'old_text_not_unique');
  const applied = await get('patch').execute({ ...task, occurrence: 2 }, {});
  assert.equal(applied.replacements, 1);
  const fresh = await get('read').execute({ path: file }, {});
  assert.match(fresh.content, /Lima .+[\r\n]+Arequipa/);
  assert.equal(data(), before.replace('\nLima', '\nArequipa'));
  const start = events.filter(f => f.type === 'tool_call_start');
  const end = events.filter(f => f.type === 'tool_result');
  assert.deepEqual(start.map(f => f.name), ['sandbox_read', 'sandbox_patch', 'sandbox_patch', 'sandbox_read']);
  assert.deepEqual(start.map(f => f.id), end.map(f => f.id));
  assert.equal(new Set(start.map(f => f.id)).size, 4);
  assert.deepEqual(end.map(f => f.isError), [false, true, false, false]);
  assert.equal(JSON.stringify(events).includes(digest(before)), false);
});
