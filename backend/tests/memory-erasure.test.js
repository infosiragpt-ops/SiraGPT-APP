'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-memory-erase-'));
process.env.SIRAGPT_COWORK_STORE_DIR = path.join(root, 'local');
process.env.SIRAGPT_MEMORY_SEARCH_PATH = path.join(root, 'sessions.json');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const auth = require.resolve('../src/middleware/auth');
require.cache[auth] = { id: auth, filename: auth, loaded: true, exports: {
  authenticateToken(req, res, next) { req.user = { id: req.get('X-Fixture-Actor') }; next(); },
} };
const lifetime = require('../src/services/memory/erasure');
const long = require('../src/services/long-term-memory');
const pg = require('../src/services/user-memory-store');
const vault = require('../src/services/memory/vault');
const space = require('../src/services/active-memory');
const document = require('../src/services/memory-document');
const rag = require('../src/services/rag-service');
const sessions = require('../src/services/memory-search-persist');
const episodes = require('../src/services/agent-runner/memory');
const runner = require('../src/orchestration/memory-adapter');
const app = express().use('/api/memory', require('../src/routes/memory'));
const remove = user => request(app).delete('/api/memory?userId=other').set('X-Fixture-Actor', user);
const tick = () => new Promise(resolve => setImmediate(resolve));
const enabled = { SIRAGPT_AGENT_MEMORY: '1' };

function prepare(t, { failure } = {}) {
  const records = [];
  const index = new Set();
  const vector = new Set();
  const scoped = (uid, name) => [uid, name].join('|');
  for (const uid of ['owner', 'other']) {
    index.add(scoped(uid, 'facts:' + uid));
    index.add(scoped(uid, 'agent-episodes:' + uid));
    index.add(scoped(uid, 'documents'));
    vector.add(uid);
  }
  t.mock.method(rag, 'clear', async (uid, name) => {
    records.push(name);
    if (failure === name) throw new Error('fixture failure');
    index.delete(scoped(uid, name));
  });
  t.mock.method(pg, 'getStore', () => ({
    async clear(uid) {
      records.push('vector:' + uid);
      if (failure === 'pg') throw new Error('fixture failure');
      vector.delete(uid);
    },
  }));
  vault.setDeps({ prisma: {
    async $transaction(fn, options) {
      assert.equal(options.isolationLevel, 'Serializable');
      return fn({
        userMemory: { deleteMany({ where }) {
          assert.deepEqual(where, { userId: 'owner' });
          records.push('vault:' + where.userId);
          if (failure === 'vault') throw new Error('fixture failure');
          return { count: 1 };
        } },
        systemSettings: { async deleteMany() {}, async upsert() {} },
      });
    },
  }, log: { warn() {} } });
  t.after(() => { vault.resetForTests(); });
  return { records, index, vector };
}

test('DELETE retires owned facts, short-term entries and both session stores while retaining other data', async t => {
  const { records, index, vector } = prepare(t);
  for (const uid of ['owner', 'other']) {
    document.addEntry(uid, { text: 'Mi proyecto ficticio ' + uid });
    space.createMemoryEntry(uid, 'Proyecto de lectura ' + uid, { source: 'test' });
    runner.addShortTerm(uid, 'Proyecto de pruebas');
    sessions.persistEpisode({ userId: uid, text: 'Nota del proyecto' });
    long.upsertFactMeta(uid, 'Proyecto ficticio');
  }
  const res = await remove('owner');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(records.sort(), ['agent-episodes:owner', 'facts:owner', 'lexicon:owner', 'vault:owner', 'vector:owner']);
  assert.deepEqual([...index].sort(), ['other|agent-episodes:other', 'other|documents', 'other|facts:other', 'owner|documents']);
  assert.deepEqual([...vector], ['other']);
  for (const uid of ['owner', 'other']) {
    const expected = Number(uid === 'other');
    assert.equal(document.getDocument(uid).entries.length, expected);
    assert.equal(space.listEntries(uid).length, expected);
    assert.equal(runner.recallShortTerm(uid, 'proyecto').length, expected);
    assert.equal(sessions.loadUserEpisodes(uid).length, expected);
    assert.equal(long.listFactMeta(uid).length, expected);
  }
  assert.equal((await remove('owner')).status, 200);
  space.clearUserMemory('other');
});

for (const failure of ['facts:owner', 'agent-episodes:owner', 'lexicon:owner', 'pg', 'vault', 'sessions']) {
  test('HTTP does not confirm complete erasure when ' + failure + ' fails and accepts a clean retry', async t => {
    const { records } = prepare(t, { failure });
    if (failure === 'sessions') t.mock.method(sessions, 'deleteUserEpisodes', () => ({ ok: false, error: 'failed' }));
    const res = await remove('owner');
    assert.equal(res.status, 500);
    assert.equal(res.body.partial, true);
    assert.notEqual(res.body.ok, true);
    assert.equal(records.length, 5);
    assert.equal(lifetime.erasing('owner'), false);
    t.mock.restoreAll();
    prepare(t);
    assert.equal((await remove('owner')).status, 200);
  });
}

test('an active write drains before erase, an independent user proceeds and a new write can follow', async t => {
  const { records } = prepare(t);
  const delay = Promise.withResolvers();
  const started = Promise.withResolvers();
  const ongoing = episodes.persistEpisode({ userId: 'owner', instruction: 'Primera tarea', env: enabled, store: {
    async persist() {
      started.resolve();
      await delay.promise;
      records.push('admitted-write');
      sessions.persistEpisode({ userId: 'owner', text: 'Anterior' });
      return { stored: 1 };
    },
  } });
  await started.promise;
  const pending = remove('owner').then(res => res);
  const limit = Date.now() + 2000;
  while (!lifetime.erasing('owner') && Date.now() < limit) await tick();
  assert.ok(lifetime.erasing('owner'));
  assert.deepEqual(records, []);
  assert.equal((await remove('owner')).status, 503);
  const call = uid => episodes.persistEpisode({ userId: uid, instruction: 'Nueva tarea', env: enabled,
    store: { async persist() { return { stored: 1 }; } } });
  assert.equal((await call('owner')).stored, 0);
  assert.equal((await call('other')).stored, 1);
  delay.resolve();
  await ongoing;
  assert.equal((await pending).status, 200);
  assert.equal(records[0], 'admitted-write');
  assert.ok(records.includes('vault:owner'));
  assert.equal(sessions.loadUserEpisodes('owner').length, 0);
  assert.equal((await call('owner')).stored, 1);
});

test('a late extractor and a read that started before erasure cannot revive an old memory', async t => {
  prepare(t);
  let writes = 0;
  t.mock.method(vault, 'recordFacts', async () => { writes++; });
  t.mock.method(document, 'recordFacts', () => { writes++; });
  const delay = Promise.withResolvers();
  const started = Promise.withResolvers();
  const oldResult = { fact: 'Trabajo con una editorial ficticia', category: 'work', confidence: 0.92 };
  long.extractFactsAsync({
    userId: 'owner', userMessage: 'Estoy trabajando en una editorial ficticia de diseño.', assistantMessage: 'Perfecto.',
    openai: { chat: { completions: { async create() {
      started.resolve();
      await delay.promise;
      return { choices: [{ message: { content: JSON.stringify({ facts: [oldResult] }) } }] };
    } } } },
  });
  const lookup = episodes.recallForTurn({ userId: 'owner', query: 'editorial', env: enabled, store: {
    async recall() { await delay.promise; return [{ userId: 'owner', text: oldResult.fact, score: 1 }]; },
  } });
  await started.promise;
  assert.equal((await remove('owner')).status, 200);
  delay.resolve();
  assert.deepEqual(await lookup, []);
  await tick();
  assert.equal(writes, 0);
});

test('mixed owner output, invalid scores and duplicates cannot contaminate a new runner memory block', async () => {
  const hits = await episodes.recallForTurn({ userId: 'owner', query: 'editorial', env: enabled, store: {
    async recall() { return [
      { userId: 'owner', text: 'Editorial uno', score: 0.83 },
      { userId: 'other', text: 'Editorial dos', score: 0.95 },
      { ownerId: 'other', text: 'Editorial tres', score: 0.95 },
      { userId: 'owner', text: 'Editorial cuatro', score: Infinity },
      { userId: 'owner', text: 'EDITORIAL UNO', score: 0.04 },
    ]; },
  } });
  assert.deepEqual(hits.map(h => h.text), ['Editorial uno']);
});

test('deferred work cannot start or finish on a retired turn, another owner remains current', async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const observed = [];
  lifetime.defer('owner', async lease => {
    started.resolve();
    await release.promise;
    await lease.commit(() => observed.push('late'));
  });
  await started.promise;
  lifetime.defer('owner', () => observed.push('queued'));
  lifetime.defer('other', () => observed.push('unrelated'));
  await lifetime.erase('owner', () => observed.push('cleared'));
  release.resolve();
  lifetime.defer('owner', lease => lease.commit(() => observed.push('new')));
  await tick();
  assert.deepEqual(observed, ['cleared', 'unrelated', 'new']);
});

test('an outstanding cross-chat embedding cannot write after clear, a fresh request can', async () => {
  const cross = require('../src/services/cross-chat-retrieval');
  const vector = Promise.withResolvers();
  const queries = [];
  const opts = {
    userId: 'owner', chatId: 'cv1', content: 'Explora el índice de la colección de poesía ficticia.',
    role: 'user', embedder: () => vector.promise,
    prismaClient: { async $executeRawUnsafe(sql, ...params) { queries.push({ sql, params }); } },
  };
  const request = cross.indexTurn(opts);
  await lifetime.erase('owner', () => {});
  vector.resolve([new Float32Array(1536).fill(0.001)]);
  assert.deepEqual(await request, { ok: false, reason: 'memory_cleared' });
  assert.equal(queries.length, 0);
  assert.ok((await cross.indexTurn(opts)).ok);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].params[0], 'owner');
  assert.equal(queries[0].params[7], 'chat:cv1');
});

test('the pgvector facts adapter scopes access updates and excludes conversation entries (SQL contract)', async () => {
  const calls = [];
  const store = pg.createPgUserMemoryStore({
    storageWidth: () => pg.EMBED_DIM,
    embedder: async () => [Array(pg.EMBED_DIM).fill(0.25)],
    prisma: { async $queryRawUnsafe(sql, ...args) { calls.push({ sql, args }); return []; } },
  });
  assert.deepEqual(await store.recall('owner', 'tema', 4), []);
  await store.stats('owner');
  assert.equal(calls.length, 2);
  for (const { sql, args } of calls) {
    assert.match(sql, /WHERE user_id = \$1/);
    assert.equal(args[0], 'owner');
    assert.match(sql, /source IS NULL OR source NOT LIKE 'chat:%'/);
    assert.match(sql, /category IS NULL OR category NOT IN \('conversation-turn-user', 'conversation-turn-assistant'/);
  }
  assert.match(calls[0].sql, /WHERE user_id = \$1 AND id IN \(SELECT id FROM ranked\)/);
  assert.equal(calls[0].args[2], 4);
});

test('a stuck write bounds the wait, blocks early success and releases the owner for retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hold = Promise.withResolvers();
  const writing = lifetime.write('slow', () => hold.promise);
  let clears = 0;
  const clear = () => lifetime.erase('slow', () => { clears++; });
  const result = assert.rejects(clear(), /memory_write_pending/);
  t.mock.timers.tick(11000);
  await result;
  assert.equal(clears, 0);
  assert.equal(lifetime.erasing('slow'), true);
  await assert.rejects(clear(), /memory_clear_in_progress/);
  hold.resolve();
  await writing;
  await tick();
  await clear();
  assert.equal(clears, 1);
  assert.equal(lifetime.erasing('slow'), false);
});

test('a multi-fact reflection cannot resume a retired batch after its first operation', async () => {
  const adapter = runner.createMemoryAdapter();
  const first = Promise.withResolvers();
  let count = 0;
  adapter.add = async () => { count++; await first.promise; return { added: true }; };
  const attempt = adapter.reflectOnChat({ userId: 'owner', messages: [
    { role: 'user', content: 'Prefiero el café.' }, { role: 'user', content: 'Me gusta el teatro.' },
  ] });
  assert.equal(count, 1);
  await lifetime.erase('owner', () => {});
  first.resolve();
  assert.deepEqual(await attempt, { persisted: 0, facts: [] });
  assert.equal(count, 1);
});

test('adapter defers one guarded access, respects erasure or opt-out and never upserts hit text', async t => {
  const owner = 'fixture-recall-owner';
  const updates = [];
  let enabled = true;
  let embeds = 0;
  let revokeAtEmbedding = false;
  const profile = () => ({ id: owner, settings: { capabilities: { memories: enabled } } });
  const db = {
    user: { findUnique: async () => profile() },
    $queryRawUnsafe: async (query, uid) => {
      assert.equal(uid, owner);
      if (query.includes('FROM users')) return [profile()];
      assert.doesNotMatch(query, /UPDATE user_memories/);
      return [{ content: 'Usar informes sintéticos', category: 'work', importance_score: 0.85,
        id: 'fact-1', revision: '17', access_count: 1, cosine: 0.8 }];
    },
    $transaction: async operation => operation(db),
    $executeRawUnsafe: async (query, uid, data, reinforce) => {
      updates.push({ query, uid, data, reinforce });
      return 1;
    },
  };
  const store = pg.createPgUserMemoryStore({
    prisma: db,
    storageWidth: () => pg.EMBED_DIM,
    embedder: async () => {
      embeds++;
      if (revokeAtEmbedding) enabled = false;
      return [Array(pg.EMBED_DIM).fill(0.5)];
    },
  });
  t.mock.method(pg, 'getStore', () => store);
  const adapter = runner.createMemoryAdapter();
  const recall = () => adapter.recall(owner, 'informe');
  const hits = await recall();
  assert.deepEqual(hits.map(hit => hit.content), ['Usar informes sintéticos']);
  assert.doesNotMatch(JSON.stringify(hits), /fact-1|revision/);
  enabled = false;
  await tick();
  assert.deepEqual(updates, []);
  assert.deepEqual(await recall(), []);
  assert.equal(embeds, 1);

  enabled = true;
  revokeAtEmbedding = true;
  assert.deepEqual(await recall(), []);
  revokeAtEmbedding = false;
  enabled = true;
  assert.equal((await recall()).length, 1);
  await lifetime.erase(owner, () => {});
  await tick();
  assert.deepEqual(updates, []);

  assert.equal((await recall()).length, 1);
  await tick();
  await runner.createMemoryAdapter({ consolidateOnRecall: false }).recall(owner, 'informe');
  await tick();
  assert.equal(embeds, 5);
  assert.deepEqual(updates.map(update => update.reinforce), [true, false]);
  for (const { query, uid, data } of updates) {
    assert.equal(uid, owner);
    assert.doesNotMatch(query, /INSERT|embedding/);
    assert.deepEqual(JSON.parse(data), [{ id: 'fact-1', revision: '17' }]);
  }
});
