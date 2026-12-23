'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-retire-'));
process.env.SIRAGPT_COWORK_STORE_DIR = root;
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createFakePrisma } = require('./helpers/fake-memory-prisma');
const vault = require('../src/services/memory/vault');
const { legacyVectorHash } = require('../src/services/memory/fact-identity');
const long = require('../src/services/long-term-memory');
const agent = require('../src/orchestration/memory-adapter');
const active = require('../src/services/active-memory');
const legacy = require('../src/services/memory-document');
const disk = require('../src/services/cowork-disk-persistence');
const curated = require('../src/services/agents/hermes-curated-memory');
const rag = require('../src/services/rag-service');
const chunks = require('../src/services/rag-store');
const old = 'Prefiero el catálogo Nimbo';
const longer = old + ' para los dibujos a color';
const fresh = 'Prefiero el catálogo Brisa';

function setup(t, ...owners) {
  const prisma = createFakePrisma();
  vault.setDeps({ prisma, log: { warn() {} } });
  t.after(async () => {
    vault.resetForTests();
    for (const uid of owners) {
      active.clearUserMemory(uid);
      agent.clearShortTerm(uid);
      await chunks.clearCollection(uid, 'facts:' + uid);
    }
  });
  return prisma;
}

async function populate(db, uid) {
  const data = await vault.write(uid, { text: old, topic: 'preference', source: 'auto' });
  assert.equal(data.ok, true);
  await db.userMemory.create({ data: {
    userId: uid, content: old, category: 'preference', source: 'mem:0.89', contentHash: legacyVectorHash(old),
  } });
  assert.ok((await vault.write(uid, { text: longer })).ok);
  for (const text of [old, longer]) {
    active.createMemoryEntry(uid, text, { category: 'preference' });
    agent.addShortTerm(uid, text);
    long.upsertFactMeta(uid, text);
    legacy.recordFacts(uid, [{ fact: text, category: 'preference' }]);
    curated.learnFromFacts(uid, [{ fact: text, category: 'preference' }]);
    await chunks.appendChunks(uid, 'facts:' + uid, [{ text, source: 'mem:0.89', score: 1 }]);
  }
  await chunks.appendChunks(uid, 'documents', [{ text: old, score: 1 }]);
  return data.entry.id;
}

for (const action of ['edit', 'forget']) {
  test(action + ' retires the exact recalled text everywhere without losing a longer entry or another owner', async t => {
    const uid = 'one-' + action;
    const other = 'two-' + action;
    const db = setup(t, uid, other);
    const id = await populate(db, uid);
    await populate(db, other);
    assert.equal(active.listEntries(uid).length, 2);
    assert.ok(curated.listFacts(uid).some(f => f.text === old));
    assert.ok(curated.listFacts(uid).some(f => f.text === longer));
    assert.equal(agent.recallShortTerm(uid, 'Nimbo').length, 2);
    assert.equal(legacy.getDocument(uid).entries.length, 2);
    assert.equal(long.listFactMeta(uid).length, 2);
    assert.equal((await chunks.getAll(uid, 'facts:' + uid)).length, 2);
    const actionResult = action === 'edit' ? await vault.update(uid, id, { text: fresh })
      : await vault.forget(uid, id, { expectedText: old });
    assert.ok(actionResult.ok);
    assert.deepEqual((await vault.list(uid)).map(f => f.text).sort(),
      (action === 'edit' ? [fresh, longer] : [longer]).sort());
    assert.deepEqual(active.listEntries(uid).map(f => f.fact), [longer]);
    assert.deepEqual(disk.loadMemoryEntries(uid).map(f => f.fact), [longer]);
    assert.deepEqual(agent.recallShortTerm(uid, 'Nimbo').map(f => f.content), [longer]);
    assert.equal(long.listFactMeta(uid).length, 1);
    assert.deepEqual(legacy.getDocument(uid).entries.map(f => f.text), [longer]);
    assert.deepEqual((await chunks.getAll(uid, 'facts:' + uid)).map(f => f.text), [longer]);
    assert.deepEqual((await chunks.getAll(uid, 'documents')).map(f => f.text), [old]);
    assert.ok(curated.listFacts(uid).some(f => f.text === longer));
    assert.ok(!curated.listFacts(uid).some(f => f.text === old));
    assert.ok(!disk.loadCuratedMemory(uid).user.includes(old));
    assert.equal(active.listEntries(other).length, 2);
    assert.equal(legacy.getDocument(other).entries.length, 2);
    assert.equal((await chunks.getAll(other, 'facts:' + other)).length, 2);
    assert.equal((await vault.list(other)).length, 3);
    // Even a stale search service that returns the old chunk, cross-owner
    // content or whole chat excerpts must respect the edited vault.
    t.mock.method(rag, 'retrieve', async () => [
      { text: old, score: 1 }, { text: fresh, userId: other, score: 0.99 },
      { text: fresh, source: 'chat:x', score: 0.98 }, { text: longer, score: 0.95 },
    ]);
    assert.deepEqual((await long.recallFacts(uid, 'Nimbo')).map(hit => hit.text), [longer]);
    assert.deepEqual((await long.recallFacts(other, 'Nimbo')).map(hit => hit.text).sort(), [longer, old].sort());
  });
}

test('a failed disk eviction rolls the vault transaction back and allows the same confirmed retry', async t => {
  const uid = 'failure';
  const db = setup(t, uid);
  const id = await populate(db, uid);
  const blocked = t.mock.method(disk, 'saveCuratedMemory', () => { throw new Error('disk offline'); });
  assert.equal((await vault.forget(uid, id, { expectedText: old })).ok, false);
  assert.equal((await vault.list(uid)).length, 3);
  assert.ok(curated.listFacts(uid).some(f => f.text === old));
  blocked.mock.restore();
  assert.equal((await vault.forget(uid, id, { expectedText: old })).ok, true);
  assert.deepEqual((await vault.list(uid)).map(f => f.text), [longer]);
  assert.ok(!curated.listFacts(uid).some(f => f.text === old));
});

test('a stale confirmation cannot evict caches or the current preference', async t => {
  const uid = 'stale';
  const id = await populate(setup(t, uid), uid);
  assert.deepEqual(await vault.forget(uid, id, { expectedText: fresh }), { ok: false, error: 'memory_changed' });
  assert.equal((await vault.list(uid)).length, 3);
  assert.equal(active.listEntries(uid).length, 2);
  assert.equal((await chunks.getAll(uid, 'facts:' + uid)).length, 2);
  assert.equal(curated.listFacts(uid).length, 2);
});

for (const mode of ['pg', 'rag']) test('only accepted canonical facts reach ' + mode + ' and the legacy document', { timeout: 5000 }, async t => {
  const uid = 'fixture-' + mode;
  setup(t, uid);
  const pg = require('../src/services/user-memory-store');
  const stored = Promise.withResolvers();
  const fixtureFacts = [
    { fact: 'La tarjeta de ficción tiene un número simulado', category: 'work', confidence: 0.98 },
    { fact: 'ab', category: 'work', confidence: 0.98 },
    { fact: old, category: 'preferencias', confidence: 0.98 },
    { fact: old.toUpperCase(), category: 'preferencias', confidence: 0.8 },
  ];
  t.mock.method(pg, 'getStore', () => mode === 'pg' ? {
    async upsertFacts(userId, rows, options) {
      stored.resolve({ userId, texts: rows.map(row => row.fact), options });
    },
  } : null);
  t.mock.method(rag, 'ingest', async (userId, collection, rows) => {
    stored.resolve({ userId, texts: rows.map(row => row.text), collection });
  });
  long.extractFactsAsync({
    userId: uid, userMessage: 'Guarda mis preferencias de edición en el catálogo de prueba.',
    assistantMessage: 'Entiendo tus preferencias de trabajo.',
    openai: { chat: { completions: { async create() {
      return { choices: [{ message: { content: JSON.stringify({ facts: fixtureFacts }) } }] };
    } } } },
  });
  const observed = await stored.promise;
  assert.deepEqual(observed, { userId: uid, texts: [old],
    ...(mode === 'pg' ? { options: { existingOnly: true } } : { collection: 'facts:' + uid }) });
  assert.deepEqual(legacy.getDocument(uid).entries.map(r => r.text), [old]);
  assert.deepEqual((await vault.list(uid)).map(r => r.text), [old]);
});

test('raw chat categories with a missing source are invisible to the vault, ordinary nullable sources remain visible', async t => {
  const uid = 'no-source';
  const db = setup(t, uid);
  for (const category of ['conversation-turn-user', 'conversation-turn-assistant', 'chat_turn_user', 'chat_turn_assistant', null]) {
    await db.userMemory.create({ data: { userId: uid, content: category || fresh, category, source: null } });
  }
  assert.equal(await vault.countEntries(uid), 1);
  assert.deepEqual((await vault.list(uid)).map(r => r.text), [fresh]);
});

test('an edited preference loses the previous vector and embedded entries cannot be merged by plain-text undo', async t => {
  const uid = 'embedded';
  const db = setup(t, uid);
  const revisions = require('../src/services/memory/revisions');
  const id = (await vault.write(uid, { text: old })).entry.id;
  const row = db._state.memories.find(x => x.id === id);
  row.embedding = [1, 0, 0];
  assert.deepEqual(await revisions.inputs(db, uid), []);
  assert.ok((await vault.update(uid, id, { topic: 'project' })).ok);
  assert.deepEqual(row.embedding, [1, 0, 0]);
  assert.ok((await vault.update(uid, id, { text: fresh })).ok);
  assert.equal(row.embedding, null);
  assert.deepEqual((await revisions.inputs(db, uid)).map(entry => entry.text), [fresh]);
});

test('incompatible storage rolls back the edit instead of returning text tied to a stale vector', async t => {
  const uid = 'incompatible';
  const db = setup(t, uid);
  const id = (await vault.write(uid, { text: old })).entry.id;
  db._state.memories[0].embedding = [0, 1];
  t.mock.method(db, '$executeRawUnsafe', async () => { throw new Error('schema rejected vector reset'); });
  assert.equal((await vault.update(uid, id, { text: fresh })).ok, false);
  assert.equal((await vault.list(uid))[0].text, old);
  assert.deepEqual(db._state.memories[0].embedding, [0, 1]);
});
