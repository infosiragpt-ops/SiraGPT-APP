'use strict';

// Exercise the real joins and bound arguments with a disposable relational
// fixture. SQLite adapts casts/functions and cosine distance only. This is
// NOT a PostgreSQL syntax, migration, pgvector index or lock test.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const memory = require('../src/services/cross-chat-retrieval');
const pg = require('../src/services/user-memory-store');

function fixture(t) {
  const prev = process.env.ENABLE_CROSS_CHAT_RECALL;
  process.env.ENABLE_CROSS_CHAT_RECALL = '1';
  const db = new DatabaseSync(':memory:');
  const errors = [];
  t.after(() => {
    db.close();
    if (prev === undefined) delete process.env.ENABLE_CROSS_CHAT_RECALL;
    else process.env.ENABLE_CROSS_CHAT_RECALL = prev;
    assert.deepEqual(errors, [], 'application did not swallow a query error');
  });
  db.function('LEAST', (a, b) => Math.min(a, b));
  db.function('GREATEST', (a, b) => Math.max(a, b));
  db.function('gen_random_uuid', () => require('node:crypto').randomUUID());
  db.function('split_part', (value, token, n) => value.split(token)[n - 1] || '');
  db.function('left_text', (value, n) => value?.slice(0, n) ?? null);
  db.function('btrim', value => value.trim());
  db.function('regexp_replace', (value, regex, replacement, flag) => {
    assert.equal(regex, '[[:space:]]+');
    assert.equal(flag, 'g');
    return value?.replace(/\s+/g, replacement) ?? null;
  });
  db.function('cosine_distance', (col, vec) => {
    const a = JSON.parse(col);
    const b = JSON.parse(vec);
    assert.equal(a.length, b.length);
    return 1 - a.reduce((sum, x, i) => sum + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
  });
  db.exec([
    'CREATE TABLE chats(id TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "deletedAt" TEXT)',
    'CREATE TABLE messages(id TEXT PRIMARY KEY, "chatId" TEXT, role TEXT, content TEXT, metadata TEXT, timestamp INT, "deletedAt" TEXT)',
    'CREATE TABLE user_memories(id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, user_id TEXT, content TEXT, category TEXT, content_hash TEXT, embedding TEXT,' +
      ' importance_score REAL, confidence REAL, access_count INT, source TEXT, last_accessed_at TEXT DEFAULT CURRENT_TIMESTAMP,' +
      ' created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, content_hash))',
  ].join(';'));
  function statement(method, sql, args) {
    const adapted = sql.replace(/::(?:vector|int|text|timestamptz)\b/g, '')
      .replace(/embedding <=> \$2/g, 'cosine_distance(embedding, $$2)')
      .replace(/\bleft\(/g, 'left_text(').replace(/\bNOW\(\)/g, 'CURRENT_TIMESTAMP');
    const bound = Object.fromEntries(args.map((v, i) => ['$' + (i + 1), v]));
    try { return db.prepare(adapted)[method](bound); }
    catch (error) { errors.push(error.message); throw error; }
  }
  const prismaClient = {
    async $queryRawUnsafe(sql, ...args) { return statement('all', sql, args); },
    async $executeRawUnsafe(sql, ...args) { return statement('run', sql, args).changes; },
  };
  const embedder = async () => [[0.8, 0.6]];
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function turn(chat, n, question, answer) {
    for (const [idx, role] of ['USER', 'ASSISTANT'].entries()) {
      run('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, NULL)', chat + (idx ? '-a' : '-q') + n,
        chat, role, idx ? answer : question, JSON.stringify({ idempotencyKey: chat + ':' + n }), n * 10 + idx);
    }
  }
  const index = (chatId, n, content, userId = 'A') => memory.indexTurn({
    chatId, userId, role: 'user', content, replyId: n ? chatId + '-a' + n : undefined, embedder, prismaClient,
  });
  const find = (opts = {}) => memory.recallSimilarTurns({
    userId: 'A', currentPrompt: '¿Qué indicaciones tenía el libro?', k: 10, prismaClient, embedder, ...opts,
  });
  return { db, run, turn, index, find, prismaClient };
}

const question = 'Necesito pautas para el próximo capítulo de la novela.';
const second = 'Resume los objetivos de la próxima reunión de trabajo.';


test('two turns, two owners, retry and forged index row resolve only the exact active reply (SQLite)', async t => {
  const { run, db, turn, index, find, prismaClient } = fixture(t);
  run("INSERT INTO chats VALUES ('libro','A',NULL),('otro','B',NULL)");
  turn('libro', 1, second, 'Respuesta del primer turno');
  turn('libro', 2, question, 'Respuesta \n  del segundo turno');
  turn('otro', 1, question, 'Respuesta de B');
  assert.ok((await index('libro', 2, question)).ok);
  assert.ok((await index('libro', 2, question)).ok);
  assert.ok((await index('otro', 1, question, 'B')).ok);
  assert.ok((await index('otro', 1, question)).ok);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_memories').get().n, 3);
  const answers = async opts => (await find(opts)).map(row => row.answer);
  assert.deepEqual(await answers(), ['Respuesta del segundo turno']);
  assert.deepEqual(await answers({ userId: 'B' }), ['Respuesta de B']);
  assert.deepEqual(await answers({ excludeChatId: 'libro' }), []);
  run("UPDATE messages SET content=? WHERE id='libro-q2'", second);
  assert.deepEqual(await find(), []);
  run("UPDATE messages SET content=? WHERE id='libro-q2'", question);
  run("UPDATE messages SET metadata=? WHERE id='libro-a2'", '{"idempotencyKey":"other"}');
  assert.deepEqual(await find(), []);
  run("UPDATE messages SET metadata=? WHERE id='libro-a2'", '{"idempotencyKey":"libro:2"}');
  assert.deepEqual(await answers(), ['Respuesta del segundo turno']);
  const store = pg.createPgUserMemoryStore({ prisma: prismaClient });
  assert.equal((await store.clear('A')).removed, 2);
  assert.deepEqual(await find(), []);
  assert.deepEqual(await answers({ userId: 'B' }), ['Respuesta de B']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 6);
});

test('archived indexes cannot expose deleted turns or stale text and legacy answers are never guessed (SQLite)', async t => {
  const { run, turn, index, find } = fixture(t);
  run("INSERT INTO chats VALUES ('libro','A',NULL)");
  turn('libro', 1, question, 'Primera versión');
  assert.ok((await index('libro', 1, question)).ok);
  for (const [table, id] of [['messages', 'libro-q1'], ['messages', 'libro-a1'], ['chats', 'libro']]) {
    assert.equal((await find())[0].answer, 'Primera versión');
    run('UPDATE ' + table + ' SET "deletedAt" = CURRENT_TIMESTAMP WHERE id = ?', id);
    assert.deepEqual(await find(), []);
    run('UPDATE ' + table + ' SET "deletedAt" = NULL WHERE id = ?', id);
  }
  run("UPDATE messages SET content='Versión actualizada' WHERE id='libro-a1'");
  assert.equal((await find())[0].answer, 'Versión actualizada');
  run('DELETE FROM user_memories');
  assert.ok((await index('libro', null, question)).ok);
  const hits = await find();
  assert.equal(hits.length, 1);
  assert.equal(hits[0].question, question);
  assert.equal(hits[0].answer, null);
  run("DELETE FROM messages WHERE role='USER'");
  assert.deepEqual(await find(), []);
});

test('exact answer for the repeated text and no fallback to a different turn (SQLite)', async t => {
  const { run, turn, index, find } = fixture(t);
  run("INSERT INTO chats VALUES ('libro','A',NULL)");
  turn('libro', 1, question, 'Respuesta anterior');
  turn('libro', 2, question, 'Segunda respuesta');
  turn('libro', 3, second, 'Otra respuesta');
  assert.ok((await index('libro', 2, question)).ok);
  assert.deepEqual((await find()).map(row => row.answer), ['Segunda respuesta']);
  run("DELETE FROM messages WHERE id='libro-q2'");
  assert.deepEqual(await find(), []);
});

test('an in-flight embedding cannot recreate an edited/deleted memory, replace a manual category or touch a peer (SQLite)', async t => {
  const { run, db, prismaClient } = fixture(t);
  const item = { fact: 'Prefiero el resumen Nimbo', source: 'manual', category: 'work' };
  const hash = pg.contentHash(item.fact);
  const store = pg.createPgUserMemoryStore({
    prisma: prismaClient, storageWidth: () => 1024,
    embedder: async inputs => inputs.map(() => Array(1024).fill(0.125)),
  });
  for (const uid of ['A','B']) {
    run('INSERT INTO user_memories(id, user_id, content, content_hash, source, category, updated_at) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP)',
      'row-' + uid, uid, item.fact, hash, item.source, item.category);
  }
  const attach = () => store.upsertFacts('A', [{ ...item, category: 'generic', source: 'mem:0.80' }], { existingOnly: true });
  assert.deepEqual(await attach(), { upserted: 1 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_memories').get().n, 2);
  const read = uid => db.prepare('SELECT * FROM user_memories WHERE user_id=?').get(uid);
  assert.equal(JSON.parse(read('A').embedding).length, 1024);
  assert.equal(read('A').source, 'manual');
  assert.equal(read('A').category, 'work');
  assert.equal(read('B').embedding, null);
  run("UPDATE user_memories SET content='Otra preferencia', content_hash='edited', embedding=NULL WHERE user_id='A'");
  assert.deepEqual(await attach(), { upserted: 0 });
  assert.equal(read('A').embedding, null);
  await store.clear('A');
  assert.deepEqual(await attach(), { upserted: 0 });
  assert.equal(read('A'), undefined);
  assert.equal(read('B').embedding, null);
  assert.deepEqual(await store.upsertFacts('A', [item]), { upserted: 1 });
  assert.deepEqual(await store.upsertFacts('A', [{ ...item, category: 'other', source: 'adapter' }]), { upserted: 1 });
  assert.equal(read('A').category, 'work');
  assert.equal(read('A').source, 'manual');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_memories').get().n, 2);
});
