'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { backend, load, postgres } = require('./private-store.cjs');
const vault = load('./src/services/memory/vault');
const chatHistory = load('./src/services/memory/chat-history-search');
const recall = load('./src/services/cross-chat-retrieval');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const { vectorWidth, embedTurns } = load('./src/services/memory/vector-layout');

// These two shapes model different installation histories. The 1024 test
// runs the checked-in migrations directly. The 1536 fixture uses just the
// tables and columns of schema.prisma participating in these operations.
const migrations = [
  "20260520180000_add_user_memories_pgvector",
  "20260520200000_add_user_memories",
  "20260611120000_add_user_memory_confidence",
  "20260612120000_fix_user_memories_embedding_column",
  "20260704050000_add_cross_chat_recall_support"
];
const migration = name => fs.readFileSync(path.join(backend, 'prisma/migrations', name, 'migration.sql'), 'utf8');

const { current, shared } = require('./memory-tables.cjs');

const userId = 'owner', other = 'peer', chatId = 'room-1', replyId = 'answer-1';
const question = '¿Qué zonas del parque ficticio reciben el informe de biodiversidad?';
const answer = 'Las zonas Norte y Sur reciben una copia.';
const text = 'Prefiero las tablas de resultados en español.';

async function setup(t, store, width) {
  const fixture = await store(t, 'memory_' + width);
  const { sql, db } = fixture;
  if (width === 1024) {
    for (const name of migrations) await sql.query(migration(name));
  } else await sql.query(current);
  await sql.query(shared);
  await sql.query(migration('20260519040000_add_message_fts'));
  vault.setDeps({ prisma: db });
  chatHistory.setDeps({ prisma: db });
  t.after(() => { vault.resetForTests(); chatHistory.resetForTests(); });
  assert.equal(await vectorWidth(db), width);
  return fixture;
}

// The database, vector operator, indexes, ORM and application code are real.
// Embeddings use a fixed direction so the isolation checks have equal scores.
async function checkRetrieval({ db, sql }, width) {
  await sql.query("INSERT INTO chats (id,title,\"userId\") VALUES ($1,'Cuaderno',$2),('room-2','Otro',$3)", [chatId, userId, other]);
  await sql.query(`INSERT INTO messages (id, "chatId", role, content, metadata) VALUES
      ('question-1',$1,'USER',$2,'{"idempotencyKey":"alpha"}'),
      ($3,$1,'ASSISTANT',$4,'{"idempotencyKey":"alpha"}'),
      ('question-2','room-2','USER',$2,'{"idempotencyKey":"beta"}'),
      ('answer-2','room-2','ASSISTANT','Solo para otra persona','{"idempotencyKey":"beta"}')`,
    [chatId, question, replyId, answer]);

  const vector = Array.from({ length: width }, (_, i) => i === 1 ? 1 : 0);
  const embedder = texts => embedTurns(db, { embed: async () => [vector] }, texts,
    { embed: async (_, { targetDim }) => { assert.equal(targetDim, width); return [vector]; } });
  const index = options => recall.indexTurn({
    prismaClient: db, userId, content: question, embedder, chatId, replyId, ...options,
  });
  const find = options => recall.recallSimilarTurns({
    userId, prismaClient: db, currentPrompt: question, embedder, ...options,
  });
  const indexed = await Promise.all([index(), index(), index({ userId: other, chatId: 'room-2', replyId: 'answer-2' })]);
  for (const entry of indexed) assert.equal(entry.ok, true, JSON.stringify(entry));
  const { rows } = await sql.query('SELECT user_id, access_count, vector_dims(embedding) AS width FROM user_memories ORDER BY user_id');
  assert.deepEqual(rows, [{ user_id: userId, access_count: 2, width }, { user_id: other, access_count: 1, width }]);
  assert.equal(await vault.countEntries(userId), 0);
  const results = await chatHistory.searchUserMessages(userId, 'biodiversidad');
  assert.equal(results.mode, 'fts');
  assert.deepEqual(results.results.map(row => row.chatId), [chatId]);
  assert.deepEqual((await chatHistory.searchUserMessages(userId, 'biodiversidad', { excludeChatId: chatId })).results, []);

  const hits = await find();
  assert.equal(hits.length, 1);
  assert.equal(hits[0].question, question);
  assert.equal(hits[0].answer, answer);
  assert.equal(hits[0].chatId, chatId);
  assert.deepEqual(await find({ excludeChatId: chatId }), []);
  assert.deepEqual(await find({ userId: 'unrelated' }), []);
  assert.equal((await find({ userId: other }))[0]?.answer, 'Solo para otra persona');
  await sql.query(`UPDATE messages SET metadata = '{"idempotencyKey":"mismatch"}' WHERE id = $1`, [replyId]);
  assert.deepEqual(await find(), []);
  await sql.query(`UPDATE messages SET metadata = '{"idempotencyKey":"alpha"}' WHERE id = $1`, [replyId]);
  assert.equal((await find()).length, 1);
  await sql.query('UPDATE messages SET "deletedAt"=now() WHERE id=$1', [replyId]);
  assert.deepEqual(await find(), []);
  await sql.query('UPDATE messages SET "deletedAt"=NULL WHERE id=$1', [replyId]);
  await sql.query('UPDATE chats SET "deletedAt"=now() WHERE id=$1', [chatId]);
  assert.deepEqual(await find(), []);
  assert.deepEqual((await chatHistory.searchUserMessages(userId, 'biodiversidad')).results, []);
  assert.equal((await find({ userId: other })).length, 1);
}

const review = name => fs.readFileSync(path.join(__dirname, 'fixtures', name + '.sql'), 'utf8');
const allowPlain = review('memory-allow-plain-facts');
async function checkRequiredVector({ db, sql }) {
  const uid = 'required-vector';
  const add = () => vault.write(uid, { text, topic: 'project', source: 'manual', reinforce: false });
  const read = async () => (await sql.query(`SELECT m.id, m.user_id, m.xmin::text AS version,
      m.content, m.content_hash, m.category, m.embedding::text AS original,
      e.id AS child, e.xmin::text AS child_version, e.embedding_vector::text AS linked,
      encode(e.embedding,'hex') AS bytes
    FROM user_memories m LEFT JOIN user_memory_embeddings e ON e.memory_id=m.id
    WHERE m.user_id IN ($1,$2,$3) ORDER BY m.user_id,m.id,e.id`, [uid, userId, other])).rows;
  const prior = await read();
  assert.equal(await vault.countEntries(uid), 0);
  assert.deepEqual(await add(), { ok: false, error: 'memory_write_failed' });
  assert.deepEqual(await read(), prior, 'a rejected note must not leave a row or a placeholder vector');

  // The same note succeeds with a real pgvector column and a synthetic embedder.
  const { createPgUserMemoryStore } = load('./src/services/user-memory-store');
  const store = createPgUserMemoryStore({ prisma: db,
    embedder: async texts => texts.map(() => [1, ...Array(1023).fill(0)]) });
  assert.equal((await store.upsertFacts(uid, [{ fact: text, category: 'project', source: 'manual' }])).upserted, 1);
  const [entry] = await vault.list(uid, { strict: true });
  assert.equal(entry.text, text);
  assert.deepEqual(await load('./src/services/memory/revisions').inputs(db, uid), [],
    'an embedded fact alone must be ineligible for destructive consolidation');
  await sql.query(`INSERT INTO user_memory_embeddings (id,memory_id,embedding,embedding_vector)
    SELECT 'required-linked',id,decode('0123','hex'),embedding FROM user_memories WHERE user_id=$1`, [uid]);
  const before = await read();
  const initial = before.find(row => row.id === entry.id);
  assert.equal(before.length, prior.length + 1);
  assert.equal(initial.original, '[' + [1, ...Array(1023).fill(0)].join(',') + ']');
  assert.equal(initial.linked, initial.original);
  assert.equal(initial.bytes, '0123');
  assert.deepEqual(await add(), { ok: true, created: false, entry });
  assert.deepEqual(await read(), before, 'an identical retry must not bump a revision');

  const expectedRevision = vault.entryRevision(uid, entry);
  const edit = { text: 'Prefiero las tablas en otro idioma.', topic: 'work', expectedRevision };
  assert.deepEqual(await vault.update(uid, entry.id, edit), { ok: false, error: 'memory_update_failed' });
  assert.deepEqual(await read(), before, 'text, hash, category and both vector records must roll back together');

  const moved = await vault.update(uid, entry.id, { topic: 'work', expectedRevision });
  assert.equal(moved.ok, true, moved.error);
  const after = await read();
  const current = after.find(row => row.id === entry.id);
  assert.notEqual(current.version, initial.version);
  assert.deepEqual(after, before.map(row => row.id === entry.id
    ? { ...row, category: 'work', version: current.version } : row));
  assert.deepEqual(await vault.update(uid, entry.id, edit), { ok: false, error: 'memory_changed' });
  assert.deepEqual(await read(), after);
  assert.ok((await vault.forget(uid, entry.id, { expectedRevision: vault.entryRevision(uid, moved.entry) })).ok);
  assert.equal((await sql.query("SELECT 1 FROM user_memory_embeddings WHERE id='required-linked'")).rowCount, 0);
  assert.deepEqual(await read(), prior, 'the two existing conversation turns must be unchanged');
}

async function checkCompatibility({ db, sql }, width) {
  const preflight = async () => {
    const { rows } = await sql.query(review('memory-preflight'));
    const column = key => rows.find(row => row.table_name === 'user_memories' && row.column_name === key);
    assert.equal(column('id').data_type, width === 1024 ? 'uuid' : 'text');
    assert.equal(column('embedding').data_type, 'vector(' + width + ')');
    assert.equal(column('embedding').has_owner_hash_key, true);
    return column('embedding').required;
  };
  assert.equal(await preflight(), width === 1024);
  if (width === 1024) {
    // Exercise only the missing vector constraint, not a client-generated CUID.
    await assert.rejects(db.userMemory.create({ data: {
      id: randomUUID(), userId, content: text, category: 'project', contentHash: vault.contentHash(text),
    } }), { code: 'P2011' });
    await checkRequiredVector({ db, sql });
  }
  await sql.query(`INSERT INTO user_memory_embeddings (id,memory_id,embedding)
    SELECT 'prior',id,decode('0123','hex') FROM user_memories WHERE user_id=$1`, [userId]);
  const snapshot = async () => (await sql.query(`SELECT m.id, m.embedding::text AS original,
    e.memory_id, e.embedding FROM user_memories m LEFT JOIN user_memory_embeddings e ON e.memory_id=m.id
    ORDER BY m.user_id`)).rows;
  const original = await snapshot();
  assert.equal(original.length, 2);
  assert.equal(original[0].id, original[0].memory_id);
  await sql.query('BEGIN');
  try {
    await sql.query(allowPlain);
    assert.equal(await preflight(), false);
  } finally { await sql.query('ROLLBACK'); }
  assert.equal(await preflight(), width === 1024);
  await sql.query(allowPlain);
  await sql.query(allowPlain);
  assert.equal(await preflight(), false);
  assert.deepEqual(await snapshot(), original);
}

async function checkVault({ sql }) {
  const writes = await Promise.all(Array.from({ length: 6 }, () => vault.write(userId, { text, topic: 'project' })));
  assert.ok(writes.every(r => r.ok), JSON.stringify(writes.map(r => r.error || 'ok')));
  assert.equal(writes.filter(r => r.created).length, 1);
  const initial = (await vault.list(userId, { strict: true }))[0];
  assert.equal(initial.text, text);
  const { id } = initial;
  assert.match(id, uuid);
  const expectedRevision = vault.entryRevision(userId, initial);
  assert.equal((await vault.forget(other, id)).ok, false);
  assert.equal((await vault.update(other, id, { text: 'Otro texto.' })).ok, false);
  const updated = await vault.update(userId, id, { text: 'Usa encabezados cortos en las tablas.', expectedRevision });
  assert.ok(updated.ok, updated.error);
  assert.equal((await vault.forget(userId, id, { expectedRevision })).error, 'memory_changed');
  assert.equal((await vault.list(userId, { strict: true }))[0].text, updated.entry.text);
  assert.ok((await vault.forget(userId, id, { expectedRevision: vault.entryRevision(userId, updated.entry) })).ok);
  assert.equal(await vault.countEntries(userId), 0);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM user_memories WHERE user_id = $1', [userId])).rows[0].n, 1);
  assert.equal((await vault.clear(userId)).ok, true);
  assert.deepEqual((await sql.query('SELECT user_id FROM user_memories')).rows, [{ user_id: other }]);
}

// Both operations run through the real vault and Prisma. Hold only the
// target row, leaving their initial SELECTs free to read the same version.
// Release it after PostgreSQL reports the chain locker -> first -> second.
async function competeForRow(sql, uid, id, first, second) {
  const waiter = async blocker => {
    const deadline = Date.now() + 10000;
    do {
      const { rows } = await sql.query(`SELECT pid FROM pg_locks
        WHERE NOT granted AND $1::int = ANY(pg_blocking_pids(pid))`, [blocker]);
      if (rows.length) return rows[0].pid;
      await delay(10);
    } while (Date.now() < deadline);
    assert.fail('Expected a blocked PostgreSQL writer');
  };
  const pending = [];
  await sql.query('BEGIN');
  try {
    const lock = await sql.query(`SELECT pg_backend_pid() AS pid FROM user_memories
      WHERE user_id=$1 AND id::text=$2 FOR UPDATE`, [uid, id]);
    assert.equal(lock.rowCount, 1);
    pending.push(first());
    const writer = await waiter(lock.rows[0].pid);
    pending.push(second());
    const follower = await waiter(writer);
    assert.equal(new Set([lock.rows[0].pid, writer, follower]).size, 3);
  } finally {
    await sql.query('ROLLBACK');
    await Promise.allSettled(pending);
  }
  return Promise.all(pending);
}

async function checkBookmarkRace({ sql }, t) {
  const uid = 'bookmark-owner', peer = 'bookmark-peer';
  const url = 'https://docs.example.org/Notas?mes=Enero';
  const add = (topic, owner = uid) => vault.write(owner, {
    text: url, topic, source: 'manual', reinforce: false, importance: 0.7, confidence: 1,
  });
  const read = async () => (await sql.query(`SELECT user_id, id::text, content, category, source,
      access_count, xmin::text AS version, updated_at,
      (count(*) OVER (PARTITION BY user_id))::int AS n
    FROM user_memories WHERE user_id IN ($1,$2) ORDER BY user_id`, [uid, peer])).rows;
  const note = await add('knowledge');
  assert.equal(note.created, true, note.error);
  const { id } = note.entry;
  const revision = entry => vault.entryRevision(uid, entry);
  assert.equal((await add('knowledge', peer)).created, true);
  const initial = await read();
  assert.deepEqual(initial.map(row => [row.user_id, row.category, row.n]), [[uid, 'knowledge', 1], [peer, 'knowledge', 1]]);
  assert.equal(initial[0].id, id);
  assert.notEqual(initial[1].id, id);

  const [bookmark, answer] = await competeForRow(sql, uid, id, () => add('work'), () => add('personal'));
  assert.equal(bookmark.ok, true, bookmark.error);
  assert.equal(bookmark.created, false);
  assert.equal(bookmark.entry.id, id);
  assert.notEqual(revision(bookmark.entry), revision(note.entry));
  assert.deepEqual(answer, { ...bookmark, bookmarkPreserved: true });
  const promoted = await read();
  assert.equal(promoted.length, 2);
  assert.deepEqual(promoted[1], initial[1]);
  assert.notEqual(promoted[0].version, initial[0].version);
  assert.deepEqual(promoted[0], {
    ...initial[0], category: 'work', version: promoted[0].version, updated_at: promoted[0].updated_at,
  });
  assert.deepEqual((await vault.savedLinks(uid)).links, [url]);
  assert.deepEqual((await vault.savedLinks(peer)).links, []);
  assert.deepEqual(await add('knowledge'), answer);
  assert.deepEqual(await add('work'), bookmark);
  assert.equal((await vault.forget(uid, id, { expectedRevision: revision(note.entry) })).error, 'memory_changed');
  assert.equal((await vault.update(peer, id, { topic: 'project' })).error, 'not_found');
  assert.equal((await vault.forget(peer, id)).error, 'not_found');
  assert.deepEqual(await read(), promoted, 'retries and denied writes must not change either SQL row version');

  const move = (entry, topic) => vault.update(uid, id, { topic, expectedRevision: revision(entry) });
  const edited = await move(bookmark.entry, 'knowledge');
  assert.equal(edited.ok, true, edited.error);
  assert.deepEqual((await vault.savedLinks(uid)).links, []);
  const moved = await read();
  assert.equal(moved[0].category, 'knowledge');
  assert.notEqual(moved[0].version, promoted[0].version);
  const [decision, stale] = await competeForRow(sql, uid, id, () => move(edited.entry, 'project'), () => add('work'));
  assert.equal(decision.ok, true, decision.error);
  assert.deepEqual(stale, { ok: false, error: 'memory_conflict' });
  const final = await read();
  assert.equal(final[0].category, 'project');
  assert.notEqual(final[0].version, moved[0].version);
  assert.deepEqual(final[1], initial[1]);
  assert.deepEqual((await vault.savedLinks(uid)).links, []);
  assert.equal((await vault.forget(uid, id, { expectedRevision: revision(decision.entry) })).ok, true);
  assert.deepEqual(await read(), [initial[1]]);
  t.diagnostic('Bookmark rows (owner count/topic/xmin): ' + [initial, promoted, moved, final]
    .map(([row]) => [row.n, row.category, row.version].join('/')).join(' -> ') +
    ' -> 0; peer unchanged at 1/knowledge/' + initial[1].version + '; conflicts resolved as bookmarkPreserved and ' + stale.error);
}

async function checkLexical({ db }) {
  const uid = 'lexical-owner';
  const phrase = 'Análisis de la PRODUCCIÓN agrícola.';
  const address = 'https://example.org/' + 'MiRuta'.repeat(56);
  for (const [text, topic] of [[phrase, 'project'], ['Notas de IA', 'tool'], ['Nueva lectura 東京', 'knowledge'],
    ['La cancio\u0301n del valle', 'project'], ['Laboratorio de São Paulo', 'people'], [address, 'work']]) {
    const r = await vault.write(uid, { text, topic });
    assert.ok(r.ok, r.error);
  }
  const peer = await vault.write('lexical-other', { text: 'Producción privada de otro usuario.' });
  assert.ok(peer.ok, peer.error);
  await db.userMemory.createMany({ data: [
    { userId: uid, category: 'project', source: 'chat:thread', content: 'Produccion de un turno', contentHash: 'private-turn' },
    { userId: uid, category: 'conversation-turn-assistant', source: 'model', content: 'Producción del asistente', contentHash: 'private-answer' },
    ...Array.from({ length: 330 }, (_, i) => ({
      userId: uid, content: 'Registro neutro ' + i, category: 'project', source: 'manual', contentHash: 'noise-' + i,
    })),
  ].map(row => ({ id: randomUUID(), ...row })) });
  const target = 'Una revisión específica del avión de juguete.';
  assert.ok((await vault.write(uid, { text: target, topic: 'project' })).ok);
  const found = async (q, topic) => (await vault.grep(uid, q, { topic })).map(row => row.text);
  assert.deepEqual(await found('produccion'), [phrase]);
  assert.deepEqual(await found('produccio\u0301n'), [phrase]);
  assert.deepEqual(await found('analisis', 'tool'), []);
  assert.deepEqual(await found('avion', 'project'), [target]);
  assert.deepEqual(await found('canción'), ['La cancio\u0301n del valle']);
  assert.deepEqual(await found('sao'), ['Laboratorio de São Paulo']);
  assert.deepEqual(await found('東京'), ['Nueva lectura 東京']);
  assert.deepEqual(await found('IA'), ['Notas de IA']);
  assert.deepEqual(await found('XY'), []);
  assert.deepEqual(await found('%'), []);
  assert.deepEqual(await found(address), [address]);
  assert.deepEqual(await found(address.toLowerCase()), []);
}

async function checkVectorCleanup({ db, sql }, width) {
  const uid = 'vector-profile';
  const { createPgUserMemoryStore } = load('./src/services/user-memory-store');
  const store = createPgUserMemoryStore({ prisma: db,
    embedder: async texts => texts.map(() => [1, ...Array(1023).fill(0)]) });
  const row = await vault.write(uid, { text, topic: 'project' });
  assert.equal(row.ok, true);
  const { id } = row.entry;
  const add = () => store.upsertFacts(uid, [{ fact: text }], { existingOnly: true });
  assert.equal((await add()).upserted, 1);
  await sql.query("INSERT INTO user_memory_embeddings (id,memory_id,embedding) VALUES ('linked',$1,decode('0123','hex'))", [id]);
  const read = async () => (await sql.query(`SELECT content, vector_dims(embedding) AS width,
    (SELECT count(*)::int FROM user_memory_embeddings WHERE memory_id=m.id) AS linked
    FROM user_memories m WHERE id=$1`, [id])).rows[0];
  const before = { content: text, width, linked: 1 };
  assert.deepEqual(await read(), before);
  const [recalled] = await store.recall(uid, 'tablas de resultados');
  assert.equal(recalled.text, text);
  assert.equal(recalled.cosine, 1);
  assert.deepEqual(await store.recall(other, 'tablas de resultados'), [], 'conversation turns are not facts');
  assert.equal((await vault.update(uid, id, { topic: 'work' })).ok, true);
  assert.deepEqual(await read(), before);
  const corrected = 'Quiero las tablas solo en inglés.';
  await sql.query("INSERT INTO system_settings (id,key,value) VALUES ('invalid','memory.consolidation.vector-profile','broken')");
  const failed = await vault.update(uid, id, { text: corrected });
  assert.equal(failed.ok, false, 'corrupt history must roll back the entire edit');
  assert.deepEqual(await read(), before);
  await sql.query("DELETE FROM system_settings WHERE id='invalid'");
  const result = await vault.update(uid, id, { text: corrected });
  assert.equal(result.ok, true);
  assert.deepEqual(await read(), { content: corrected, width: null, linked: 0 });
  assert.equal((await add()).upserted, 0, 'a late embedding must not reconstruct old text');
  assert.deepEqual(await store.recall(uid, 'tablas de resultados'), []);
  assert.equal((await vault.clear(uid)).ok, true);
}

async function checkRevisions({ db, client, sql }, t) {
  const uid = 'batch-profile';
  // Automatic revisions also lock the owning account's current preference.
  await sql.query('CREATE TABLE users (id text PRIMARY KEY, settings jsonb)');
  await sql.query('INSERT INTO users (id) VALUES ($1)', [uid]);
  const edits = load('./src/services/memory/revisions');
  const history = load('./src/services/memory/history-store');
  const second = client();
  t.after(() => second.$disconnect());
  const [first, next] = await Promise.all([db, second].map(connection =>
    connection.$queryRawUnsafe('SELECT pg_backend_pid() AS pid')));
  assert.notEqual(first[0].pid, next[0].pid);
  for (const value of ['Uso informes breves cada lunes.', 'Prefiero resúmenes breves los lunes.']) {
    assert.equal((await vault.write(uid, { text: value, topic: 'work' })).ok, true);
  }
  const accepted = await edits.inputs(db, uid);
  assert.equal(accepted.length, 2);
  const plan = { entries: [{
    from: accepted.map(e => e.id), text: 'Prefiero un informe breve cada lunes.', topic: 'work', importance: 0.75,
  }], drop: [] };
  const apply = handle => edits.commit(handle, uid, accepted, plan, {}, Date.now);
  const competing = await Promise.all([apply(db), apply(second)]);
  const winner = competing.find(out => out.ok);
  assert.equal(competing.filter(out => out.ok).length, 1, JSON.stringify(competing.map(out => out.error)));
  assert.equal(competing.find(out => !out.ok).error, 'memory_changed');
  assert.equal((await history.read(db, uid)).length, 1);
  const consolidated = await vault.list(uid, { strict: true });
  assert.equal(consolidated.length, 1);
  assert.match(consolidated[0].id, uuid);
  assert.ok(accepted.every(row => row.id !== consolidated[0].id));
  assert.equal((await edits.revert(second, other, winner.report.id, Date.now)).ok, false);
  const undo = await edits.revert(second, uid, winner.report.id, Date.now);
  assert.equal(undo.ok, true, undo.error);
  const snapshot = rows => rows.map(e => [e.id, e.text, e.category, e.createdAt]).sort();
  assert.deepEqual(snapshot(await vault.list(uid)), snapshot(accepted));
  assert.equal((await edits.revert(db, uid, winner.report.id, Date.now)).error, 'already_reverted');
  const fresh = await edits.inputs(second, uid);
  const again = await edits.commit(second, uid, fresh, plan, {}, Date.now);
  assert.equal(again.ok, true, again.error);
  const [row] = await vault.list(uid);
  assert.equal((await vault.update(uid, row.id, { text: 'Prefiero un informe mensual.' })).ok, true);
  assert.equal((await edits.revert(db, uid, again.report.id, Date.now)).error, 'memory_changed');
  assert.equal((await vault.list(uid))[0]?.text, 'Prefiero un informe mensual.');
}

test('memory with isolated PostgreSQL and real pgvector', async t => {
  process.env.ENABLE_CROSS_CHAT_RECALL = '1';
  const store = await postgres(t);
  const widths = process.env.SIRA_QA_CURRENT_ONLY === '1' ? [1536] : [1536, 1024];
  for (const width of widths) {
    await t.test('embedding width ' + width, async suite => {
      const fixture = await setup(suite, store, width);
      await suite.test('turn anchoring, parallel insert, full-text search and account boundaries', () => checkRetrieval(fixture, width));
      await suite.test('catalog preflight, transactional rollback, double apply and existing vectors', () => checkCompatibility(fixture, width));
      await suite.test('concurrent facts, revisions, correction, forgetting and owner erasure', () => checkVault(fixture));
      await suite.test('concurrent bookmark and note saves preserve explicit edits, versions and owners', t => checkBookmarkRace(fixture, t));
      await suite.test('fact similarity, retry after rollback and obsolete vectors', () => checkVectorCleanup(fixture, width));
      await suite.test('two Prisma connections compete to merge facts, undo and respect later edits', t => checkRevisions(fixture, t));
      await suite.test('lexical lookup matches accents and short terms, isolates turns and preserves long URLs', () => checkLexical(fixture));
    });
  }
  await t.test('unexpected layouts abort without modifying the column', async suite => {
    const { sql } = await store(suite, 'unsupported');
    await sql.query('CREATE TABLE user_memories (id text PRIMARY KEY, embedding vector(512) NOT NULL)');
    await assert.rejects(sql.query(allowPlain), { code: 'P0002' });
    const { rows } = await sql.query(review('memory-preflight'));
    const embedding = rows.find(row => row.column_name === 'embedding');
    assert.equal(embedding.required, true);
    assert.equal(embedding.has_owner_hash_key, false);
  });
});
