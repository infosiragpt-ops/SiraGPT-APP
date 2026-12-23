'use strict';

// Real local HTTP, Express router, vault and prompt rendering. Only identity,
// the legacy document and the DB are replaced. No app server or model call.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { createFakePrisma } = require('./helpers/fake-memory-prisma');
const auth = require.resolve('../src/middleware/auth');
require.cache[auth] = { id: auth, filename: auth, loaded: true, exports: {
  authenticateToken(req, _res, next) {
    req.user = { id: req.get('fixture-user') };
    next();
  },
} };
const legacy = require('../src/services/memory-document');
legacy.getDocument = () => ({ entries: [] });
const vault = require('../src/services/memory/vault');
const consolidation = require('../src/services/memory/consolidation');
const app = express();
app.use(express.json());
app.use('/api/memory', require('../src/routes/memory'));
let db;
beforeEach(() => {
  vault.resetForTests();
  db = createFakePrisma();
  vault.setDeps({ prisma: db, log: { warn() {}, info() {} } });
  consolidation.setDeps({ prisma: db, log: { warn() {}, info() {} } });
});
const client = (verb, path = '', user = 'alice') => request(app)[verb]('/api/memory' + path).set('fixture-user', user);

test('memory indicator returns an uncached count only, excludes raw chat turns and never borrows an identity', async () => {
  await client('get', '/status', '').expect(401);
  await client('post').send({ text: 'Prefiero tablas de datos', userId: 'bob' }).expect(201);
  await db.userMemory.create({ data: { userId: 'alice', source: 'chat:123', content: 'Texto del chat' } });
  db.userMemory.findMany = () => assert.fail('status must not load the text');
  const status = await client('get', '/status').expect(200);
  assert.match(status.headers['cache-control'], /no-store/);
  assert.deepEqual(status.body, { stats: { total: 1 } });
  assert.deepEqual((await client('get', '/status', 'bob').expect(200)).body, { stats: { total: 0 } });
});

test('save, use in prompt, edit, delete and denied cross-owner edits use the same durable identity', async () => {
  const payload = { text: 'Quiero resultados en tablas', category: 'preference' };
  const first = (await client('post').send(payload).expect(201)).body;
  const again = (await client('post').send(payload).expect(201)).body;
  assert.equal(first.entry.id, again.entry.id);
  assert.equal(again.created, false);
  assert.deepEqual(again.entry, first.entry, 'a manual retry cannot change ranking, dates or the edit revision');
  assert.match(await vault.buildIndexBlock('alice'), /resultados en tablas/);
  assert.doesNotMatch(await vault.buildIndexBlock('bob') || '', /resultados en tablas/);
  const path = '/' + first.entry.id;
  await client('patch', path, 'bob').send({ text: 'Reemplazo' }).expect(404);
  await client('delete', path, 'bob').expect(404);
  await client('patch', path).send({ text: 'Prefiero viñetas' }).expect(200);
  const updated = await client('get').expect(200);
  assert.match(updated.headers['cache-control'], /no-store/);
  assert.equal(updated.body.entries[0].text, 'Prefiero viñetas');
  assert.equal(updated.body.stats.total, 1);
  await client('delete', path).expect(200);
  assert.equal((await client('get')).body.entries.length, 0);
  assert.doesNotMatch(await vault.buildIndexBlock('alice') || '', /Prefiero viñetas/);
});

test('the settings API distinguishes an outage from an empty vault without exposing internal errors', async () => {
  db.userMemory.count = db.userMemory.findMany = async () => { throw new Error('private fixture'); };
  for (const path of ['', '/status']) {
    const response = await client('get', path).expect(503);
    assert.deepEqual(response.body, { error: 'memory_unavailable' });
  }
  assert.deepEqual(await vault.list('alice'), [], 'chat can continue when optional recall is unavailable');
});

test('manual memory never commits a silently truncated entry or a malformed patch', async () => {
  await client('post').send({ text: 'a'.repeat(401) }).expect(400);
  await client('post').send({ text: ['a', 'b', 'c'] }).expect(400);
  const first = await client('post').send({ text: 'Usa el formato breve' }).expect(201);
  await client('patch', '/' + first.body.entry.id).send({ text: 'b'.repeat(401) }).expect(400);
  await client('patch', '/' + first.body.entry.id).send({}).expect(400);
  const doc = (await client('get')).body;
  assert.equal(doc.entries.length, 1);
  assert.equal(doc.entries[0].text, 'Usa el formato breve');
});

test('opening a counter cannot import a legacy file or create rows', async () => {
  const read = legacy.getDocument;
  let calls = 0;
  legacy.getDocument = () => { calls++; return { entries: [{ text: 'Nota ficticia heredada' }] }; };
  try {
    assert.equal((await client('get', '/status').expect(200)).body.stats.total, 0);
    assert.equal(calls, 0);
    assert.equal(await db.userMemory.count({ where: { userId: 'alice' } }), 0);
  } finally { legacy.getDocument = read; }
});

test('a concurrent insert conflict resolves only to the exact same scoped fact', async () => {
  const writes = await Promise.all(Array.from({ length: 8 }, () => vault.write('alice', { text: 'Usar dos decimales' })));
  assert.equal(writes.filter(r => r.ok).length, 8);
  assert.equal(writes.filter(r => r.created).length, 1);
  assert.equal(new Set(writes.map(r => r.entry.id)).size, 1);
  assert.equal(await db.userMemory.count({ where: { userId: 'alice' } }), 1);
  const other = await vault.write('bob', { text: 'Usar dos decimales' });
  assert.notEqual(other.entry.id, writes[0].entry.id);
  db.userMemory.create = async () => { throw Object.assign(new Error('fixture'), { code: 'P2002' }); };
  await client('post').send({ text: 'Otra preferencia distinta' }).expect(409);
});

test('edit conflicts are not downplayed as missing and storage errors disclose no private internals', async () => {
  const first = (await client('post').send({ text: 'Usar fechas largas' }).expect(201)).body.entry;
  const second = (await client('post').send({ text: 'Mostrar los meses' }).expect(201)).body.entry;
  const conflict = await client('patch', '/' + first.id).send({ text: second.text }).expect(409);
  assert.equal(conflict.body.error, 'memory_duplicate');
  assert.equal((await vault.list('alice')).length, 2);
  await client('post').send({ text: 'Guardar algo', topic: ['work'] }).expect(400);
  await client('patch', '/' + first.id).send({ category: {} }).expect(400);
  await client('post').send({ text: 'Resultado en español', category: '__proto__' }).expect(201);
  assert.equal((await vault.list('alice')).find(e => e.text === 'Resultado en español').topic, 'knowledge');
  db.userMemory.create = db.userMemory.update = db.userMemory.deleteMany = async () => { throw new Error('private fixture'); };
  for (const op of [client('post').send({ text: 'Formato de lunes' }),
    client('patch', '/' + first.id).send({ text: 'Datos de prueba' }), client('delete', '/' + first.id)]) {
    assert.deepEqual((await op.expect(503)).body, { error: 'memory_unavailable' });
  }
});

test('a conflicting raw message must never be returned as a memory', async () => {
  const text = 'Contenido de prueba';
  await db.userMemory.create({ data: { userId: 'alice', content: text, contentHash: vault.contentHash(text), source: 'chat:turn' } });
  const conflict = await client('post').send({ text }).expect(409);
  assert.deepEqual(conflict.body, { error: 'memory_conflict' });
  assert.equal((await vault.list('alice')).length, 0);
  assert.equal((await db.userMemory.findFirst({})).source, 'chat:turn');
});

test('reports fail closed on an outage, omit the recovery data and reject an unguarded undo', async () => {
  const key = 'memory.consolidation.alice';
  db._state.settings.set(key, JSON.stringify({ reports: [{ id: 'old', snapshot: [{ text: 'fixture' }] }] }));
  const response = await client('get', '/consolidation').expect(200);
  assert.deepEqual(response.body.reports, [{ id: 'old', canRevert: false, snapshotSize: 1 }]);
  await client('post', '/consolidation/old/revert', 'bob').expect(404);
  assert.deepEqual((await client('post', '/consolidation/old/revert').expect(409)).body, { error: 'unsafe_snapshot' });
  db.systemSettings.findUnique = async () => { throw new Error('private fixture'); };
  assert.deepEqual((await client('get', '/consolidation').expect(503)).body, { error: 'memory_unavailable' });
  assert.deepEqual((await client('post', '/consolidation/old/revert').expect(503)).body, { error: 'revert_failed' });
});

test('a provider failure never exposes its internal message over the consolidation route', async () => {
  await client('post').send({ text: 'Quiero listas claras' }).expect(201);
  await client('post').send({ text: 'Mejor con listas' }).expect(201);
  consolidation.setDeps({ llm: { chat: { completions: { create: async () => { throw new Error('private fixture'); } } } } });
  try {
    assert.deepEqual((await client('post', '/consolidation/run').expect(503)).body, { error: 'consolidation_failed' });
    assert.equal((await client('get').expect(200)).body.entries.length, 2);
  } finally { consolidation.setDeps({ llm: null }); }
});

test('concurrent legacy imports share one attempt and the last forgotten entry stays forgotten at restart', async () => {
  const read = legacy.getDocument;
  let calls = 0;
  legacy.getDocument = () => { calls++; return { entries: [{ text: 'Preferencia antigua' }] }; };
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => vault.getDocument('alice')));
    assert.equal(calls, 1);
    assert.ok(results.every(x => x.entries.length === 1));
    assert.equal(new Set(results.map(x => x.entries[0].id)).size, 1);
    await client('delete', '/' + results[0].entries[0].id).expect(200);
    vault.resetForTests();
    vault.setDeps({ prisma: db });
    assert.equal((await client('get').expect(200)).body.entries.length, 0);
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify([...db._state.settings]), /Preferencia antigua/);
    assert.equal((await client('get', '', 'bob').expect(200)).body.entries.length, 1);
  } finally { legacy.getDocument = read; }
});

test('an interrupted import commits neither marker nor partial rows and can retry beyond the interactive rate limit', async () => {
  const read = legacy.getDocument;
  const upsert = db.systemSettings.upsert;
  const entries = Array.from({ length: 80 }, (_, i) => ({ text: 'Preferencia histórica de ejemplo ' + i }));
  legacy.getDocument = () => ({ entries });
  let attempted = 0;
  db.systemSettings.upsert = async () => {
    attempted = db._state.memories.length;
    throw new Error('private test marker failure');
  };
  try {
    const failure = await client('get').expect(503);
    assert.deepEqual(failure.body, { error: 'memory_unavailable' });
    assert.equal(attempted, entries.length);
    assert.equal(db._state.memories.length, 0);
    assert.equal(db._state.settings.size, 0);
    assert.equal((await client('get', '/status').expect(200)).body.stats.total, 0);
    db.systemSettings.upsert = upsert;
    const result = (await client('get').expect(200)).body;
    assert.equal(result.entries.length, entries.length);
    assert.deepEqual(new Set(result.entries.map(x => x.text)), new Set(entries.map(x => x.text)));
    assert.equal((await client('get', '/status').expect(200)).body.stats.total, entries.length);
    assert.equal(db._state.settings.size, 1);
    assert.doesNotMatch(JSON.stringify([...db._state.settings]), /histórica/);
  } finally {
    legacy.getDocument = read;
    db.systemSettings.upsert = upsert;
  }
});

test('links list is read-only, authenticated, private and strips everything except eligible public links', async () => {
  await client('get', '/links', '').expect(401);
  const text = 'https://docs.example.org/manual/Guia?lang=es';
  await client('post').send({ text, category: 'work' }).expect(201);
  for (const [content, source = 'manual', category = 'work', userId = 'alice'] of [
    ['https://docs.example.org/preferences', 'manual', 'personal'],
    ['https://docs.example.org/auto', 'auto'],
    ['https://docs.example.org/chat', 'chat:current'],
    ['https://docs.example.org/bob', 'manual', 'work', 'bob'],
    ['https://docs.example.org/page?code=fake'],
    ['http://localhost/private'], ['https://docs.example.org:8080/notes'],
    ['https://docs.example.org/text and a private note'],
    ['https://docs.example.org/a#sensitive'], ['https://docs.example.org/\\path'],
    ['Abrir https://docs.example.org/otra'], ['https://docs.example.org/' + 'x'.repeat(405)],
  ]) await db.userMemory.create({ data: { userId, category, content, source } });
  const before = structuredClone(db._state);
  const result = await client('get', '/links?userId=bob').expect(200);
  assert.match(result.headers['cache-control'], /private, no-store/);
  assert.deepEqual(result.body, { links: [text], truncated: false });
  assert.deepEqual(db._state, before);
  assert.deepEqual((await client('get', '/links', 'bob').expect(200)).body.links, ['https://docs.example.org/bob']);
  db.userMemory.findMany = async () => { throw new Error('private database diagnostic'); };
  assert.deepEqual((await client('get', '/links').expect(503)).body, { error: 'memory_unavailable' });
});

test('bookmarks count only eligible unique links across stable pages, including tied modification times', async () => {
  const latest = 'https://docs.example.org/new';
  const first = 'https://docs.example.org/earlier';
  const second = 'https://docs.example.org/oldest';
  const add = (id, content, ms, userId = 'alice') => db.userMemory.create({ data: {
    id, userId, source: 'manual', category: 'work', content, updatedAt: new Date(ms),
  } });
  await add('another', 'https://docs.example.org/other', 9000, 'bob');
  await add('before', latest, 7000);
  for (let i = 0; i < 260; i++) {
    await add('n' + i, 'https://example.org/' + i + ' nota personal', 6000);
  }
  await add('k', latest, 6000);
  await add('j', first, 6000);
  await add('i', second, 5000);
  const before = structuredClone(db._state);
  const links = (await client('get', '/links').expect(200)).body;
  assert.deepEqual(links, { links: [latest, first, second], truncated: false });
  assert.deepEqual(await vault.savedLinks('alice'), links);
  assert.deepEqual(db._state, before);
});

test('bookmarks stop at 100 visible links or 512 scanned candidates, reporting only real truncation', async () => {
  const reads = [];
  const find = db.userMemory.findMany;
  db.userMemory.findMany = async opts => { reads.push(opts.take); return find(opts); };
  const add = (userId, content, i) => db.userMemory.create({ data: {
    userId, source: 'manual', category: 'work', content, updatedAt: new Date(2000 - i),
  } });
  const expected = Array.from({ length: 100 }, (_, i) => 'https://docs.example.org/' + i);
  for (const [i, content] of expected.entries()) await add('alice', content, i);
  await add('alice', 'https://docs.example.org/note text', 100);
  assert.deepEqual(await vault.savedLinks('alice'), { links: expected, truncated: false });
  await add('alice', 'https://docs.example.org/101', 101);
  assert.deepEqual(await vault.savedLinks('alice'), { links: expected, truncated: true });
  for (let i = 0; i < 511; i++) await add('bob', 'https://example.org/' + i + ' nota', i);
  const last = 'https://docs.example.org/512';
  await add('bob', last, 511);
  reads.length = 0;
  assert.deepEqual(await vault.savedLinks('bob'), { links: [last], truncated: false });
  assert.deepEqual(reads, [128, 128, 128, 129]);
  await add('bob', 'https://docs.example.org/513', 512);
  reads.length = 0;
  assert.deepEqual(await vault.savedLinks('bob'), { links: [last], truncated: true });
  assert.deepEqual(reads, [128, 128, 128, 129]);
});

test('a remembered address preserves case, exact recall and deletion identity, including older folded rows', async () => {
  const upper = 'https://docs.example.org/Informe?mes=Ene';
  const lower = 'https://docs.example.org/informe?mes=ene';
  const legacyHash = require('node:crypto').createHash('sha256').update(upper.toLowerCase()).digest('hex').slice(0, 32);
  const row = await db.userMemory.create({ data: {
    content: upper, contentHash: legacyHash, source: 'manual', userId: 'alice', category: 'work',
  } });
  const again = (await client('post').send({ text: upper, category: 'work' }).expect(201)).body;
  assert.equal(again.created, false);
  assert.equal(again.entry.id, row.id);
  const replay = (await client('post').send({ text: upper, category: 'work' }).expect(201)).body;
  assert.deepEqual(replay.entry, again.entry, 'a replay preserves a legacy bookmark');
  const note = (await client('post').send({ text: upper, category: 'knowledge' }).expect(201)).body;
  assert.deepEqual(note, { ...again, bookmarkPreserved: true });
  assert.equal(await vault.removalCandidate('alice', { query: lower }), null);
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    client('post').send({ text: lower, category: 'work' }).expect(201)));
  assert.equal(results.filter(r => r.body.created).length, 1);
  const id = results[0].body.entry.id;
  assert.notEqual(id, row.id);
  for (const res of results) assert.equal(res.body.entry.text, lower);
  assert.deepEqual(new Set((await client('get', '/links').expect(200)).body.links), new Set([upper, lower]));
  const { results: matches } = await vault.search('alice', upper);
  assert.deepEqual(matches.map(r => r.id), [row.id]);
  assert.equal((await vault.removalCandidate('alice', { query: lower })).id, id);
  await client('patch', '/' + id).send({ text: upper }).expect(409);
  await client('delete', '/' + id).expect(200);
  assert.deepEqual((await client('get', '/links').expect(200)).body.links, [upper]);
  assert.equal(vault.contentHash('Prefiero CAFÉ'), vault.contentHash('Prefiero cafe'));
  assert.notEqual(vault.contentHash(upper), vault.contentHash(lower));
});

test('adding a bookmarked answer preserves its row and revision until an explicit edit or removal', async () => {
  const text = 'https://docs.example.org/Notas?mes=Enero';
  const add = (category, owner = 'alice') => client('post', '', owner)
    .set('X-Memory-Account', owner).send({ text, category }).expect(201);
  const { entry } = (await add('work')).body;
  const path = '/' + entry.id;
  const tag = '"memory-' + entry.revision + '"';
  const other = (await add('knowledge', 'bob')).body;
  assert.equal(other.created, true);
  assert.notEqual(other.entry.id, entry.id);
  const before = structuredClone(db._state.memories);
  for (const category of ['knowledge', 'project']) {
    assert.deepEqual((await add(category)).body, { entry, created: false, bookmarkPreserved: true });
  }
  await client('post', '', 'bob').set('X-Memory-Account', 'alice').send({ text, category: 'work' }).expect(409);
  await client('patch', path, 'bob').set('If-Match', tag).send({ category: 'personal' }).expect(404);
  await client('delete', path, 'bob').set('If-Match', tag).expect(404);
  assert.deepEqual(db._state.memories, before);
  assert.deepEqual((await vault.savedLinks('alice')).links, [text]);
  assert.deepEqual((await vault.savedLinks('bob')).links, []);
  const edit = (await client('patch', path).set('If-Match', tag).send({ category: 'personal' }).expect(200)).body.entry;
  assert.equal(edit.id, entry.id);
  assert.equal(edit.category, 'personal');
  assert.notEqual(edit.revision, entry.revision);
  assert.deepEqual((await vault.savedLinks('alice')).links, []);
  await client('delete', path).set('If-Match', tag).expect(412);
  await client('delete', path).set('If-Match', '"memory-' + edit.revision + '"').expect(200);
  assert.equal(await vault.countEntries('alice'), 0);
  assert.equal(await vault.countEntries('bob'), 1);
});

test('bookmarking an existing note promotes one exact row and retries do not alter it', async () => {
  const text = 'https://docs.example.org/Informe';
  const add = (category, value = text) => client('post').send({ text: value, category }).expect(201);
  const note = (await add('knowledge')).body.entry;
  const sibling = (await add('knowledge', text.toLowerCase())).body.entry;
  const bookmark = (await add('work')).body;
  assert.equal(bookmark.created, false);
  assert.equal(bookmark.entry.category, 'work');
  assert.equal(bookmark.entry.source, 'manual');
  assert.equal(bookmark.entry.id, note.id);
  assert.equal(bookmark.entry.text, note.text);
  assert.equal(bookmark.entry.createdAt, note.createdAt);
  assert.equal(bookmark.entry.importance, note.importance);
  assert.notEqual(bookmark.entry.revision, note.revision);
  assert.equal(db._state.memories.find(row => row.id === note.id).accessCount, 0);
  assert.deepEqual((await add('work')).body, bookmark);
  assert.deepEqual((await add('knowledge')).body, { ...bookmark, bookmarkPreserved: true });
  assert.deepEqual((await vault.savedLinks('alice')).links, [text]);
  const path = '/' + note.id;
  await client('patch', path).set('If-Match', '"memory-' + note.revision + '"').send({ category: 'project' }).expect(412);
  await client('delete', path).set('If-Match', '"memory-' + bookmark.entry.revision + '"').expect(200);
  assert.deepEqual((await vault.savedLinks('alice')).links, []);
  assert.deepEqual((await vault.list('alice')).map(e => e.id), [sibling.id]);
});

test('private, malformed and fragment URLs never receive bookmark confirmations or become active', async () => {
  for (const text of ['http://127.0.0.1/private', 'https://docs.example.org/tema#nota',
    'https://docs.example.org:8080/otra', 'https://docs.example.org/una nota']) {
    const first = (await client('post').send({ text, category: 'work' }).expect(201)).body;
    assert.deepEqual((await vault.savedLinks('alice')).links, []);
    const note = (await client('post').send({ text, category: 'knowledge' }).expect(201)).body;
    assert.equal(note.bookmarkPreserved, undefined);
    assert.equal(note.entry.id, first.entry.id);
    assert.equal(note.entry.category, 'knowledge');
    await client('post').send({ text, category: 'work' }).expect(201);
    assert.deepEqual((await vault.savedLinks('alice')).links, []);
  }
});

test('a concurrent bookmark winning the insert is acknowledged without rewriting it as an answer', async () => {
  const text = 'https://docs.example.org/InformeSemanal';
  const create = db.userMemory.create;
  db.userMemory.create = async args => {
    await create({ data: { ...args.data, category: 'work', source: 'manual' } });
    return create(args);
  };
  const note = (await client('post').send({ text, category: 'knowledge' }).expect(201)).body;
  assert.equal(note.created, false);
  assert.equal(note.bookmarkPreserved, true);
  assert.equal(note.entry.category, 'work');
  assert.equal(await vault.countEntries('alice'), 1);
  assert.deepEqual((await vault.savedLinks('alice')).links, [text]);
});

test('a slow note Add cannot undo a bookmark saved after its initial read', async () => {
  const text = 'https://docs.example.org/Curso';
  await client('post').send({ text, category: 'personal' }).expect(201);
  const update = db.userMemory.update;
  let bookmark;
  db.userMemory.update = async args => {
    db.userMemory.update = update;
    bookmark = (await client('post').send({ text, category: 'work' }).expect(201)).body;
    return update(args);
  };
  const note = (await client('post').send({ text, category: 'knowledge' }).expect(201)).body;
  assert.deepEqual(note, { ...bookmark, bookmarkPreserved: true });
  assert.deepEqual((await vault.savedLinks('alice')).links, [text]);
  assert.equal(await vault.countEntries('alice'), 1);
});

test('a stale bookmark promotion cannot overwrite an explicit edit or restore a forgotten entry', async () => {
  const text = 'https://docs.example.org/Hoja';
  const { entry } = (await client('post').send({ text, category: 'knowledge' }).expect(201)).body;
  const update = db.userMemory.update;
  db.userMemory.update = async args => {
    db.userMemory.update = update;
    await client('patch', '/' + entry.id).set('If-Match', '"memory-' + entry.revision + '"')
      .send({ category: 'personal' }).expect(200);
    return update(args);
  };
  await client('post').send({ text, category: 'work' }).expect(409);
  assert.deepEqual((await vault.list('alice')).map(e => e.category), ['personal']);
  assert.deepEqual((await vault.savedLinks('alice')).links, []);
  db.userMemory.update = async args => {
    // Simulate deletion from another worker, outside the local erasure lease.
    await db.userMemory.deleteMany({ where: { id: entry.id, userId: 'alice' } });
    return update(args);
  };
  await client('post').send({ text, category: 'work' }).expect(409);
  assert.equal(await vault.countEntries('alice'), 0);
});

test('manual URLs are not proposed for rewriting by consolidation or confused with auto-captured notes', async () => {
  const revision = require('../src/services/memory/revisions');
  const url = 'https://docs.example.org/Manual';
  await vault.write('alice', { text: url, source: 'auto', topic: 'work' });
  assert.deepEqual((await client('get', '/links').expect(200)).body.links, []);
  await client('post').send({ text: url, category: 'work' }).expect(201);
  await client('post').send({ text: 'Prefiero respuestas breves', category: 'preference' }).expect(201);
  assert.deepEqual((await client('get', '/links').expect(200)).body.links, [url]);
  assert.deepEqual((await revision.inputs(db, 'alice')).map(e => e.text), ['Prefiero respuestas breves']);
  assert.deepEqual(await vault.clear('alice'), { ok: true });
  assert.deepEqual((await client('get', '/links').expect(200)).body.links, []);
});

test('only the last 100 eligible links are shown and filtering or an exact recall never calls another provider', async () => {
  const base = 'https://docs.example.org/last-';
  for (let i = 1; i <= 103; i++) {
    await db.userMemory.create({ data: {
      userId: 'alice', category: 'work', content: base + i, source: 'manual', updatedAt: new Date(i * 1000),
    } });
  }
  const find = db.userMemory.findMany;
  db.userMemory.findMany = args => {
    assert.equal(args.take, 128);
    assert.deepEqual(args.select, { id: true, updatedAt: true, content: true });
    assert.deepEqual(args.orderBy, [{ updatedAt: 'desc' }, { id: 'desc' }]);
    assert.equal(args.where.userId, 'alice');
    return find(args);
  };
  const listed = (await client('get', '/links').expect(200)).body;
  assert.equal(listed.truncated, true);
  assert.equal(listed.links.length, 100);
  assert.equal(listed.links[0], base + 103);
  assert.equal(listed.links.at(-1), base + 4);
  db.userMemory.findMany = find;
  let calls = 0;
  const found = await vault.search('alice', base + 1, {
    vectorRecall() { calls++; return []; }, env: { SIRAGPT_MEMORY_GREP_MAX_CHARS: '2000' },
  });
  assert.ok(found.corpusChars > 2000);
  assert.deepEqual(found.results.map(e => e.text), [base + 1]);
  assert.equal(calls, 0);
});

test('automated recall cannot re-file a saved URL or suggest deleting it by fuzzy match', async () => {
  const text = 'https://docs.example.org/BibliotecaSolar';
  assert.equal((await vault.write('alice', { text: text + 'a'.repeat(405) })).error, 'memory_text_too_long');
  const { entry } = (await client('post').send({ text, category: 'work' }).expect(201)).body;
  await vault.write('alice', { text, topic: 'personal', source: 'auto' });
  assert.deepEqual((await vault.savedLinks('alice')).links, [text]);
  assert.equal(await vault.removalCandidate('alice', { query: 'BibliotecaSolar' }), null);
  assert.deepEqual((await vault.forgetMatching('alice', 'BibliotecaSolar')).removed, []);
  await client('patch', '/' + entry.id).send({ text: text + 'Revisada' }).expect(200);
  assert.equal((await vault.forget('alice', entry.id, { expectedText: text })).error, 'memory_changed');
  assert.deepEqual((await vault.savedLinks('alice')).links, [text + 'Revisada']);
});

test('an automatic write winning a race does not cause a false-positive bookmark confirmation', async () => {
  const text = 'https://docs.example.org/race';
  const create = db.userMemory.create;
  let inject = true;
  db.userMemory.create = async args => {
    if (inject) {
      inject = false;
      await create({ data: { ...args.data, category: 'personal', source: 'auto' } });
    }
    return create(args);
  };
  await client('post').send({ text, category: 'work' }).expect(409);
  assert.deepEqual((await vault.savedLinks('alice')).links, []);
  await client('post').send({ text, category: 'work' }).expect(201);
  assert.deepEqual((await vault.savedLinks('alice')).links, [text]);
  assert.equal(db._state.memories.length, 1);
});

test('live bookmark lists confirm the authenticated account and keep the legacy response compatible', async () => {
  await client('get', '/links?confirmAccount=1', '').expect(401);
  const text = 'https://atlas.example.org/energias';
  await client('post').send({ text, category: 'work' }).expect(201);
  await client('post').send({ text: 'Prefiero tablas', category: 'personal' }).expect(201);
  assert.deepEqual((await client('get', '/links').expect(200)).body, { links: [text], truncated: false });
  const self = await client('get', '/links?confirmAccount=1&owner=bob').expect(200);
  assert.deepEqual(self.body, { links: [text], truncated: false, account: 'alice' });
  assert.match(self.headers['cache-control'], /no-store/);
  const other = await client('get', '/links?confirmAccount=1&owner=alice', 'bob').expect(200);
  assert.deepEqual(other.body, { links: [], truncated: false, account: 'bob' });
});

test('a bookmark saved during an account change never writes to the newer session', async () => {
  const text = 'https://atlas.example.org/pronostico';
  const body = { text, category: 'work' };
  await client('post', '', 'bob').set('X-Memory-Account', 'alice').send(body).expect(409);
  for (const other of ['', '0', 'alice, bob', 'alice%', 'alice%00']) {
    await client('post').set('X-Memory-Account', other).send(body).expect(409);
  }
  assert.equal(await db.userMemory.count({ where: { userId: 'alice' } }), 0);
  assert.equal(await db.userMemory.count({ where: { userId: 'bob' } }), 0);
  await client('post').set('X-Memory-Account', 'alice').send(body).expect(201);
  assert.deepEqual((await client('get', '/links').expect(200)).body.links, [text]);
});

test('stale memory panel identity blocks reads, edits, consolidation and erasure at the authenticated boundary', async () => {
  const start = await client('post').send({ text: 'Prefiero ejemplos cortos', category: 'work' }).expect(201);
  const { id } = start.body.entry;
  const cases = [
    ...['', '/index', '/status', '/links', '/search?q=ejemplos', '/topics/work', '/consolidation'].map(path => ['get', path]),
    ['post', ''], ['post', '/consolidation/run'], ['post', '/consolidation/old/revert'],
    ['patch', '/' + id], ['delete', '/' + id], ['delete', ''],
  ];
  for (const [method, path] of cases) {
    const req = client(method, path).set('X-Memory-Account', 'bob');
    if (method === 'post' || method === 'patch') req.send({ text: 'Guardar ejemplo' });
    assert.deepEqual((await req.expect(409)).body, { error: 'memory_account_changed' });
  }
  const final = await client('get').set('X-Memory-Account', 'alice').expect(200);
  assert.deepEqual(final.body.entries.map(e => e.text), ['Prefiero ejemplos cortos']);
  assert.equal(await db.userMemory.count({ where: { userId: 'bob' } }), 0);
});

test('memory searches for initials and non-Latin terms must match the entry, not just its rank', async () => {
  for (const text of ['Notas de IA', 'Lecturas de 東京', 'Resultados trimestrales']) {
    await client('post').send({ text, category: 'knowledge' }).expect(201);
  }
  for (const [q, expected] of [['IA', ['Notas de IA']], ['東京', ['Lecturas de 東京']], ['XY', []], ['%', []]]) {
    const { results } = (await client('get', '/search').query({ q }).expect(200)).body;
    assert.deepEqual(results.map(item => item.text), expected);
  }
});

test('memory finds a saved accented phrase, hides other owners and literal conversational turns', async () => {
  const text = 'Análisis de la producción agrícola';
  await client('post').send({ text, category: 'project' }).expect(201);
  await client('post', '', 'bob').send({ text: 'Producción en otro espacio' }).expect(201);
  await db.userMemory.create({ data: { userId: 'alice', source: 'chat:x', content: 'La produccion del turno' } });
  await db.userMemory.create({ data: { userId: 'alice', category: 'chat_turn_user', content: 'Producción original' } });
  for (const q of ['produccion', 'PRODUCCIÓN', 'produccio\u0301n', 'análisis agrícola']) {
    const { results } = (await client('get', '/search').query({ q }).expect(200)).body;
    assert.deepEqual(results.map(r => r.text), [text]);
  }
});

test('memory search bounds text queries, leaves public addresses intact and rejects malformed input', async () => {
  const prefix = 'https://example.org/';
  const q = prefix + 'R'.repeat(400 - prefix.length);
  await client('post').send({ text: q, category: 'work' }).expect(201);
  const found = (await client('get', '/search').query({ q }).expect(200)).body;
  assert.equal(found.query, q);
  assert.deepEqual(found.results.map(entry => entry.text), [q]);
  assert.deepEqual((await client('get', '/search').query({ q: q.toLowerCase() }).expect(200)).body.results, []);
  await client('get', '/search').query({ q: 'á'.repeat(200) }).expect(200);
  for (const bad of ['ü'.repeat(201), q + 'x', ['x', 'y'], 'cero\u0000incrustado']) {
    await client('get', '/search').query({ q: bad }).expect(400);
  }
  assert.deepEqual((await client('get', '/search').expect(200)).body, { query: '', results: [] });
});

test('only the signed-in owner can explicitly consolidate while automatic memory remains disabled', async () => {
  db.user.findUnique = async () => ({ settings: { capabilities: { memories: false } } });
  for (const user of ['alice', 'bob']) {
    await client('post', '', user).send({ text: user + ' usa tablas breves' }).expect(201);
    await client('post', '', user).send({ text: user + ' prefiere tablas cortas' }).expect(201);
  }
  const prompts = [];
  consolidation.setDeps({ llm: { chat: { completions: { create: async body => {
    const prompt = body.messages[1].content;
    prompts.push(prompt);
    const from = prompt.split('\n').slice(1).map(line => JSON.parse(line).id);
    const proposal = { entries: [{ text: 'Prefiere tablas breves', topic: 'preference', from }], drop: [] };
    return { choices: [{ message: { content: JSON.stringify(proposal) } }] };
  } } } } });
  try {
    const body = { userId: 'bob', force: true, manual: true, env: {}, disableMemory: false };
    await client('post', '/consolidation/run', '').send(body).expect(401);
    assert.equal((await consolidation.consolidateUser('alice', body)).skipped, 'memory_disabled');
    assert.equal(prompts.length, 0);
    const response = await client('post', '/consolidation/run').send(body).expect(200);
    assert.equal(response.body.report.after, 1);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /alice/);
    assert.doesNotMatch(prompts[0], /bob/);
    assert.equal((await vault.list('bob')).length, 2);
    assert.equal((await consolidation.consolidateUser('alice', body)).skipped, 'memory_disabled');
    assert.equal((await consolidation.revert('alice', response.body.report.id)).ok, true);
    assert.equal((await vault.list('alice')).length, 2);
  } finally { consolidation.setDeps({ llm: null }); }
});
