'use strict';

// Real PostgreSQL locks, Prisma transactions and memory stores. This test
// creates a new socket-only server and never loads an embedding provider.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const { backend, load, postgres } = require('./private-store.cjs');
const { current, shared } = require('./memory-tables.cjs');

async function waitForBlock(sql, blocker) {
  for (let i = 0; i < 250; i++) {
    const { rows } = await sql.query(`SELECT DISTINCT pid FROM pg_locks
      WHERE NOT granted AND $1::int = ANY(pg_blocking_pids(pid))`, [blocker]);
    if (rows.length) return rows[0].pid;
    await delay(8);
  }
  assert.fail('Expected a PostgreSQL lock waiter');
}

test('automatic personal memory uses the same transaction as its final account check', { timeout: 90_000 }, async t => {
  const pg = await postgres(t);
  const { db, sql, client } = await pg(t, 'memory_commit');
  const other = client();
  t.after(() => other.$disconnect());
  await sql.query(`
    CREATE TABLE users (id text PRIMARY KEY, settings jsonb, "updatedAt" timestamp DEFAULT now());
    INSERT INTO users (id) VALUES ('owner'), ('peer');
    ${current}
    ${shared}
  `);
  await sql.query(fs.readFileSync(path.join(backend, 'prisma/migrations/20260420000000_rag_store/migration.sql'), 'utf8'));
  const owner = 'owner';
  const peer = 'peer';
  const fact = 'Prefiero ilustraciones en tonos bronce.';
  const entry = { fact, category: 'preference', confidence: 0.95 };
  const vector = [1, ...Array(1535).fill(0)];
  let embeddings = 0;
  const stub = (module, exports) => {
    const file = load.resolve(module);
    const previous = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
    t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
  };
  const previous = process.env.USE_PG_STORE;
  process.env.USE_PG_STORE = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.USE_PG_STORE;
    else process.env.USE_PG_STORE = previous;
  });
  stub('./src/config/database', db);
  stub('./src/services/embedding-provider', {
    expectedSpace: () => 'fixture',
    isAvailable: () => true,
    embed: async texts => { embeddings += texts.length; return texts.map(() => vector); },
  });
  // Manual removal also retires non-SQL caches. Keep those local doubles.
  for (const module of ['orchestration/memory-adapter', 'services/memory-document',
    'services/active-memory', 'services/agents/hermes-curated-memory']) {
    stub('./src/' + module, { forgetExact() {} });
  }
  const vault = load('./src/services/memory/vault');
  vault.setDeps({ prisma: db });
  t.after(() => vault.resetForTests());
  const { memoryWriteCheck } = load('./src/services/memory/automatic');
  const { memoryWrite } = load('./src/services/agents/memory-tools');
  const { createPgUserMemoryStore } = load('./src/services/user-memory-store');
  const { indexTurn } = load('./src/services/cross-chat-retrieval');
  const rag = load('./src/services/rag-service');
  const store = load('./src/services/rag-store');
  assert.equal(store.isPg, true);
  const setting = memories => ({ capabilities: { memories } });
  const toggle = memories => other.user.update({
    where: { id: owner }, data: { settings: setting(memories) }, select: { settings: true },
  });
  const read = async () => (await other.user.findUnique({ where: { id: owner }, select: { settings: true } }))
    .settings.capabilities.memories;
  const canWrite = memoryWriteCheck(db, owner);
  const basic = (uid = owner) => vault.recordFacts(uid, [entry], { automatic: true, includeAccepted: true });
  const episode = text => rag.ingest(owner, 'episodes', [{ text }], { canAppend: canWrite });
  const count = async () => (await sql.query(`SELECT
    (SELECT count(*)::int FROM user_memories WHERE user_id = 'owner') AS facts,
    (SELECT count(*)::int FROM rag_chunks WHERE user_id = 'owner') AS chunks`)).rows[0];
  const pending = operation => {
    const promise = operation();
    promise.catch(() => {});
    return promise;
  };

  await t.test('a committed opt-out wins over the previous snapshot in every automatic sink', async () => {
    const actions = [
      [() => basic(), result => assert.deepEqual(result, { stored: 0, updated: 0, skipped: 1, accepted: [] })],
      [() => memoryWrite.execute({ text: fact }, { userId: owner }), result => assert.equal(result.error, 'memory_disabled')],
      [() => indexTurn({
        userId: owner, chatId: 'solar', role: 'user', content: fact,
        prismaClient: db, mayPersistMemory: canWrite, embedder: async () => [vector],
      }), result => assert.deepEqual(result, { ok: false, reason: 'memory_disabled' })],
      [() => episode('Nota solar aplazada.'), result => assert.deepEqual(result, { chunksAdded: 0, skipped: true })],
    ];
    for (const [action, verify] of actions) {
      await toggle(true);
      await sql.query('BEGIN');
      let write;
      let winner = false;
      try {
        const { rows } = await sql.query(`UPDATE users SET settings = $1 WHERE id = 'owner'
          RETURNING pg_backend_pid() AS locker`, [setting(false)]);
        assert.equal(await canWrite(), true, 'the old committed value is still visible before the write');
        write = pending(action);
        await waitForBlock(sql, rows[0].locker);
        assert.equal((await basic(peer)).skipped, 0, 'an unrelated account must still progress');
        winner = true;
      } finally {
        await sql.query(winner ? 'COMMIT' : 'ROLLBACK');
        if (write) await write;
      }
      verify(await write);
      assert.equal(await read(), false);
      assert.deepEqual(await count(), { facts: 0, chunks: 0 });
    }
    assert.equal(embeddings, 1);
    await episode('Segunda nota sin permiso.');
    assert.equal(embeddings, 1, 'disabled text is not sent to the embedding provider');
  });

  // Hold the target row/table only. An automatic operation must already
  // hold its owner lock by the time it waits for this resource. A settings
  // update on another Prisma client must in turn wait for that operation.
  async function writeFirst(hold, action) {
    await toggle(true);
    await sql.query('BEGIN');
    let write;
    let off;
    try {
      await sql.query(hold);
      const pid = (await sql.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      write = pending(action);
      const saving = await waitForBlock(sql, pid);
      off = pending(() => toggle(false));
      const changing = await waitForBlock(sql, saving);
      assert.equal(new Set([pid, saving, changing]).size, 3);
      assert.equal(await read(), true);
    } finally {
      await sql.query('ROLLBACK');
      await Promise.allSettled([write, off]);
    }
    await off;
    assert.equal(await read(), false);
    return write;
  }

  await t.test('the basic update holds the account lock until its transaction ends', async () => {
    await toggle(true);
    assert.equal((await basic()).stored, 1);
    const result = await writeFirst(
      "SELECT id FROM user_memories WHERE user_id = 'owner' FOR UPDATE", () => basic(),
    );
    assert.equal(result.updated, 1);
    assert.equal((await basic()).skipped, 1);
    const rows = await sql.query("SELECT access_count FROM user_memories WHERE user_id = 'owner'");
    assert.deepEqual(rows.rows, [{ access_count: 1 }]);
  });

  await t.test('the RAG append commits first and further ingestion stops', async () => {
    const added = await writeFirst('LOCK TABLE rag_chunks IN SHARE MODE', () => episode('Nota permitida.'));
    assert.equal(added.chunksAdded, 1);
    assert.equal((await episode('Nota bloqueada.')).chunksAdded, 0);
    assert.deepEqual(await count(), { facts: 1, chunks: 1 });
  });

  await t.test('the vector provider runs outside the transaction and a late vector is not applied', async () => {
    await toggle(true);
    const model = createPgUserMemoryStore({ prisma: db, embedder: async () => {
      // This would wait on the owner's lock if embedding ran in the write transaction.
      await toggle(false);
      return [vector.slice(0, 1024)];
    } });
    const result = await model.upsertFacts(owner, [entry], { existingOnly: true, mayPersistMemory: canWrite });
    assert.equal(result.upserted, 0);
    const state = () => sql.query("SELECT embedding IS NULL AS empty FROM user_memories WHERE user_id = 'owner'");
    assert.deepEqual((await state()).rows, [{ empty: true }]);
    await toggle(true);
    const accepted = createPgUserMemoryStore({ prisma: db, embedder: async () => [vector.slice(0, 1024)] });
    assert.equal((await accepted.upsertFacts(owner, [entry], { existingOnly: true, mayPersistMemory: canWrite })).upserted, 1);
    assert.deepEqual((await state()).rows, [{ empty: false }]);
  });

  await t.test('RAG joins an existing transaction and never retries a failed append outside it', async () => {
    await toggle(true);
    const chunks = [{ text: 'Nota temporal', embedding: vector }];
    await assert.rejects(db.$transaction(async tx => {
      const result = await store.appendChunks(owner, 'episodes', chunks, { automatic: true, transaction: tx });
      assert.equal(result.inserted, 1);
      const rows = await tx.$queryRawUnsafe("SELECT count(*)::int AS n FROM rag_chunks WHERE user_id = 'owner'");
      assert.equal(rows[0].n, 2);
      throw Error('fixture rollback');
    }), /fixture rollback/);
    assert.deepEqual(await count(), { facts: 1, chunks: 1 });
    await assert.rejects(store.appendChunks(owner, 'episodes',
      [...chunks, { text: 'Vector de ancho incorrecto', embedding: [1] }], { automatic: true }));
    assert.deepEqual(await count(), { facts: 1, chunks: 1 });
  });

  await t.test('explicit manual entries and deletions remain available while automatic memory is off', async () => {
    await toggle(false);
    const note = await vault.write(owner, { text: 'Nota manual del ejercicio.', source: 'manual' });
    assert.equal(note.ok, true);
    assert.equal((await vault.forget(owner, note.entry.id)).ok, true);
    assert.equal((await basic()).skipped, 1);
    const [previousFact] = await vault.list(owner);
    assert.equal((await vault.forget(owner, previousFact.id)).ok, true);
    assert.deepEqual(await count(), { facts: 0, chunks: 1 });
    assert.equal((await vault.list(peer)).length, 1);
    assert.equal(await read(), false);
  });

  await t.test('deferred recall only counts and reinforces the original version, under the owner lock', async () => {
    await toggle(true);
    let queries = 0;
    const model = createPgUserMemoryStore({ prisma: db, embedder: async () => {
      queries++;
      return [vector.slice(0, 1024)];
    } });
    const seed = async () => {
      const note = await vault.write(owner, { text: fact, topic: 'preference', importance: 0.85 });
      assert.equal(note.created, true);
      assert.equal((await model.upsertFacts(owner, [entry], { existingOnly: true, mayPersistMemory: canWrite })).upserted, 1);
      return note.entry.id;
    };
    const state = async () => (await sql.query(`SELECT id, access_count, round(importance_score::numeric, 2)::float8 AS score
      FROM user_memories WHERE user_id = 'owner'`)).rows;
    const deferred = async (reinforce = true) => {
      let apply;
      const hits = await model.recall(owner, 'ilustraciones', 5, { reinforce, deferAccess(fn) { apply = fn; } });
      assert.deepEqual(hits.map(hit => hit.text), [fact]);
      assert.equal('id' in hits[0] || 'revision' in hits[0], false);
      assert.equal(typeof apply, 'function');
      return apply;
    };
    const id = await seed();
    const denied = await deferred();
    const initial = [{ id, access_count: 0, score: 0.85 }];
    assert.deepEqual(await state(), initial);
    await toggle(false);
    assert.equal(await denied(), 0);
    assert.deepEqual(await model.recall(owner, 'bloqueada', 5, { deferAccess: assert.fail }), []);
    assert.equal(queries, 2, 'no embedding is generated to reinforce a fact or process a disabled query');
    assert.deepEqual(await state(), initial);
    await toggle(true);
    const edit = await deferred();
    await other.userMemory.update({ where: { id }, data: { category: 'work' }, select: { id: true } });
    assert.equal(await edit(), 0);
    const remove = await deferred();
    assert.equal((await vault.forget(owner, id)).ok, true);
    assert.equal(await remove(), 0);
    assert.deepEqual(await state(), []);
    const next = await seed();
    assert.notEqual(next, id);
    assert.equal(await remove(), 0, 'identical text in a different row is not the original memory');
    const countOnly = await deferred(false);
    assert.equal(await countOnly(), 1);
    assert.deepEqual(await state(), [{ id: next, access_count: 1, score: 0.85 }]);
    const update = await deferred();
    assert.equal(await writeFirst("SELECT id FROM user_memories WHERE user_id = 'owner' FOR UPDATE", update), 1);
    assert.deepEqual(await state(), [{ id: next, access_count: 2, score: 0.9 }]);
    await toggle(true);
    assert.equal(await update(), 0, 'replay of the same access cannot count again');
    assert.equal((await vault.forget(owner, next)).ok, true);
  });

  await t.test('a nightly proposal cannot overwrite a deletion or an opt-out on another connection', async () => {
    const consolidation = load('./src/services/memory/consolidation');
    consolidation.setDeps({ prisma: db, log: { warn() {}, info() {} } });
    t.after(() => consolidation.resetForTests());
    await toggle(true);
    const first = (await vault.write(owner, { text: 'Prefiero cuadros comparativos.' })).entry.id;
    const second = (await vault.write(owner, { text: 'Prefiero tablas breves.' })).entry.id;
    const propose = (whileGenerating = async () => {}) => consolidation.consolidateUser(owner, {
      force: true, manual: true, llm: { chat: { completions: { async create(body) {
        const from = body.messages[1].content.split('\n').slice(1).map(line => JSON.parse(line).id);
        await whileGenerating();
        const plan = { entries: [{ text: 'Usa tablas comparativas', topic: 'preference', from }],
          drop: [], manual: true, force: true };
        return { choices: [{ message: { content: JSON.stringify(plan) } }] };
      } } } },
    });
    assert.deepEqual(await propose(() => toggle(false)), { ok: true, skipped: 'memory_disabled' });
    assert.deepEqual(await consolidation.listReports(owner), []);
    assert.equal((await count()).facts, 2);
    await toggle(true);
    const deleted = await propose(() => other.userMemory.deleteMany({ where: { id: first, userId: owner } }));
    assert.deepEqual(deleted, { ok: false, error: 'memory_changed' });
    assert.deepEqual((await vault.list(owner)).map(row => row.id), [second]);
    assert.deepEqual(await consolidation.listReports(owner), []);
    await vault.write(owner, { text: 'Elige tablas para comparar.' });
    const applied = await writeFirst("SELECT id FROM user_memories WHERE user_id = 'owner' FOR UPDATE", () => propose());
    assert.equal(applied.report.after, 1);
    assert.equal((await consolidation.listReports(owner)).length, 1);
    assert.equal((await consolidation.revert(owner, applied.report.id)).restored, 2);
    assert.equal(await read(), false);
    assert.equal((await count()).facts, 2);
    assert.equal((await vault.list(peer)).length, 1);
  });
});
