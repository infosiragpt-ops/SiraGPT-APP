'use strict';

// Read the list with real Prisma delegates on an isolated Unix socket.
// No provider, accounts or authentication middleware in this fixture.
const { test } = require('node:test');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { postgres, ownsPgSocket, backend, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

test('the chat work list observes reservations and runs without settling a turn or reusing another chat', async t => {
  const start = await postgres(t);
  const { db, sql, pgSocket } = await start(t, 'qa_chat_work');
  assert.ok(ownsPgSocket(db, pgSocket + '/.s.PGSQL.5432'));
  const directory = mkdtempSync(join(tmpdir(), 'sira-summary-'));
  const previous = process.env.AGENT_TASK_STORE_DIR;
  process.env.AGENT_TASK_STORE_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  });

  await seedConversation(sql);
  await sql.query(readFileSync(join(backend, 'prisma', 'migrations',
    '20260523000000_add_chat_runs_and_pinned', 'migration.sql'), 'utf8'));
  const { readChatWork } = load('./src/services/chat-work-summary');
  const { claimDocumentTurn } = load('./src/services/document-editor/document-turn');
  const owner = 'owner';
  const ids = ['peer-chat', 'other-chat', 'chat-1', 'unknown'];
  const inspect = async () => readChatWork(db, owner, ids);
  const statuses = result => result.items.map(row => [row.chatId, row.kind, row.phase]);
  const snapshot = async () => Promise.all([
    db.message.findMany({ select: { id: true, metadata: true, timestamp: true } }),
    db.chatRun.findMany({ select: { id: true, updatedAt: true, status: true } }),
  ]);
  assert.deepEqual(statuses(await inspect()), []);
  for (const [chatId, userId] of [['peer-chat', 'other'], ['other-chat', owner]]) {
    await db.chatRun.create({ data: { id: 'run-' + chatId, chatId, userId,
      status: 'running', model: 'fixture', inputPayload: { prompt: 'private question' } } });
  }
  const claim = await claimDocumentTurn(db, {
    userId: owner, chatId: 'chat-1', idempotencyKey: 'private-followup', prompt: 'private question',
    processedFiles: [], fileIds: [], streamId: 'internal-only', budgetMs: 90_000,
  }, async () => ({ ok: true }));
  assert.ok(claim.turn?.id);
  const expected = [['other-chat', 'response', 'running'], ['chat-1', 'document', 'running']];
  const before = await snapshot();
  const reads = await Promise.all(Array.from({ length: 6 }, inspect));
  for (const read of reads) {
    assert.deepEqual(statuses(read), expected);
    assert.doesNotMatch(JSON.stringify(read), /private|peer-chat|internal-only|run-other-chat/);
  }
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(statuses(await readChatWork(db, 'other', ids)), [['peer-chat', 'response', 'running']]);

  const turn = before[0][0];
  const metadata = turn.metadata;
  metadata.documentEdit.cancelRequested = true;
  const edit = () => db.message.update({ where: { id: turn.id }, data: { metadata }, select: { id: true } });
  await edit();
  await db.chatRun.update({ where: { id: 'run-other-chat' }, data: { status: 'completed' } });
  assert.deepEqual(statuses(await inspect()), [['chat-1', 'document', 'stopping']]);
  metadata.documentEdit.startedAt = Date.now() - 10_000;
  metadata.documentEdit.expiresAt = Date.now() - 500;
  await edit();
  const expired = await snapshot();
  assert.deepEqual(statuses(await inspect()), [['chat-1', 'document', 'stale']]);
  assert.deepEqual(await snapshot(), expired, 'a dashboard read must not expire or settle an edit');
  await sql.query("UPDATE chats SET \"isArchived\" = true WHERE id = 'chat-1'");
  assert.deepEqual(statuses(await inspect()), []);
  await sql.query("UPDATE chats SET \"isArchived\" = false, \"projectId\" = 'separate' WHERE id = 'chat-1'");
  assert.deepEqual(statuses(await inspect()), []);
  await sql.query("UPDATE chats SET \"projectId\" = NULL, \"deletedAt\" = now() WHERE id = 'chat-1'");
  assert.deepEqual(statuses(await inspect()), []);
});

test('GET chat pages have a stable total order under ties across two independent Prisma routers', { timeout: 90_000 }, async t => {
  const start = await postgres(t);
  const { db, sql, pgSocket, client } = await start(t, 'qa_chat_pages');
  assert.ok(ownsPgSocket(db, pgSocket + '/.s.PGSQL.5432'));
  const peer = client();
  t.after(() => peer.$disconnect());
  await seedConversation(sql);
  await sql.query(readFileSync(join(backend, 'prisma', 'migrations',
    '20260523000000_add_chat_runs_and_pinned', 'migration.sql'), 'utf8'));
  await sql.query(`
    INSERT INTO users VALUES ('list-owner'), ('list-peer');
    INSERT INTO chats (id, "userId", title, "updatedAt")
       SELECT 'atlas-' || lpad(n::text, 3, '0'), 'list-owner', 'Cuaderno ' || n,
              TIMESTAMP '2026-01-01 10:00:00'
       FROM generate_series(1,101) n ORDER BY (n * 31) % 101;
    INSERT INTO chats (id, "userId", title, "updatedAt", "projectId", "isArchived", "deletedAt") VALUES
      ('not-visible-1','list-peer','Private',TIMESTAMP '2027-01-01',NULL,false,NULL),
      ('not-visible-2','list-owner','Archived',TIMESTAMP '2027-01-01',NULL,true,NULL),
      ('not-visible-3','list-owner','Deleted',TIMESTAMP '2027-01-01',NULL,false,now()),
      ('not-visible-4','list-owner','Project',TIMESTAMP '2027-01-01','team',false,NULL);`);
  const directory = mkdtempSync(join(tmpdir(), 'sira-summary-pages-'));
  const previous = process.env.AGENT_TASK_STORE_DIR;
  process.env.AGENT_TASK_STORE_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const { router } = require('./shared-chat-http.cjs');
  const a = router(db, 'list-owner'), b = router(peer, 'list-owner'), other = router(peer, 'list-peer');
  const expected = Array.from({ length: 101 }, (_, i) => 'atlas-' + String(101 - i).padStart(3, '0'));
  const order = [];
  const before = await sql.query('SELECT id, xmin::text AS tx FROM chats ORDER BY id');
  for (let page = 1; page <= 7; page++) {
    const { body } = await (page % 2 ? a : b).list(page).expect(200);
    assert.deepEqual(body.pagination, { page, limit: 20, total: 101, pages: 6 });
    assert.ok(body.chats.every(row => row.userId === 'list-owner' && !row.deletedAt && !row.projectId && !row.isArchived));
    order.push(...body.chats.map(row => row.id));
  }
  assert.deepEqual(order, expected);
  const repeated = await a.list(2).expect(200);
  assert.deepEqual(repeated.body.chats.map(row => row.id), expected.slice(20, 40));
  const second = await other.list(1).expect(200);
  assert.deepEqual(second.body.chats.map(row => row.id), ['not-visible-1']);
  const summary = await b.work(expected.slice(0, 40)).expect(200);
  assert.deepEqual(summary.body.items, []);
  assert.match(summary.headers['cache-control'], /no-store/);
  await b.work(expected.slice(0, 41)).expect(400);
  assert.deepEqual((await sql.query('SELECT id, xmin::text AS tx FROM chats ORDER BY id')).rows, before.rows);
});
