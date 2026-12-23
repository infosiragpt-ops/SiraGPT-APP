'use strict';

// Isolated PostgreSQL over a disposable Unix socket. Exercise the actual
// conversation query, source receipts, extractor and final SQL transaction.
// The extractor model is synthetic. No HTTP session or provider required.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { postgres, load } = require('./private-store.cjs');
const { seedProjectConversation } = require('./project-memory-tables.cjs');

async function waitForWriter(sql) {
  for (let i = 0; i < 200; ++i) {
    const { rowCount } = await sql.query(
      'SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))'
    );
    if (rowCount) return;
    await delay(10);
  }
  assert.fail('Expected a final automatic project write waiting on this transaction');
}

test('automatic project memory rechecks the exact turn, revision and preference under contention', {
  timeout: 60_000,
}, async t => {
  const pg = await postgres(t);
  const { db, sql } = await pg(t, 'private_project_memory');
  await seedProjectConversation(sql);
  await sql.query(`
    INSERT INTO messages (id, "chatId", role, content) VALUES
      ('question', 'chat-1', 'USER', 'Prueba local'), ('answer', 'chat-1', 'ASSISTANT', 'Conclusión'),
      ('question-q', 'other-chat', 'USER', 'Prueba local'), ('answer-q', 'other-chat', 'ASSISTANT', 'Conclusión'),
      ('question-r', 'peer-chat', 'USER', 'Prueba local'), ('answer-r', 'peer-chat', 'ASSISTANT', 'Conclusión');
  `);
  const database = load.resolve('./src/config/database');
  const original = require.cache[database];
  require.cache[database] = { id: database, filename: database, loaded: true, exports: db };
  t.after(() => { if (original) require.cache[database] = original; else delete require.cache[database]; });
  const { loadConversationContext } = load('./src/services/ai/conversation-context');
  const { projectTurn, readFacts, currentProjectTurn } = load('./src/services/ai/project-turn');
  const memory = load('./src/services/project-memory');
  const erasure = load('./src/services/memory/erasure');
  const owner = 'owner';
  const chatId = 'chat-1';
  const disable = `UPDATE users SET settings = '{"capabilities":{"memories":false}}' WHERE id='owner'`;
  const enable = "UPDATE users SET settings = NULL WHERE id='owner'";
  const loaded = await loadConversationContext(db, { userId: owner, chatId, existingChat: true });
  assert.equal(loaded[0].project.memories, undefined);
  const { project, receipt } = projectTurn(loaded[0], owner, chatId);
  assert.deepEqual(project.files.map(f => f.id), ['f']);
  assert.deepEqual(project.documents.map(d => d.id), ['d']);
  assert.deepEqual(project.memories, []);
  assert.ok(!projectTurn(loaded[0], 'other', chatId));
  assert.ok(!projectTurn(loaded[0], owner, 'other-chat'));
  const facts = await readFacts(db, receipt);
  assert.deepEqual(facts.map(f => f.id), ['m']);
  receipt.factIds = facts.map(f => f.id);
  assert.equal(await currentProjectTurn(db, receipt), true);
  assert.equal(await currentProjectTurn(db, { ...receipt, userId: 'other' }), false);
  assert.equal(await currentProjectTurn(db, { ...receipt, projectId: 'q' }), false);
  assert.equal(await currentProjectTurn(db, { ...receipt, chatId: 'other-chat' }), false);
  assert.equal(await currentProjectTurn(db, { ...receipt, factIds: ['n'] }), false);
  assert.equal(await currentProjectTurn(db, { ...receipt, fileIds: ['other-file'] }), false);

  const calls = [];
  async function extract(label, source = {}) {
    const lease = erasure.begin(owner);
    try {
      await memory.extractAndSave({
        receipt, lease, userMessage: 'Prueba local', assistantMessage: 'Conclusión',
        userMessageId: 'question', assistantMessageId: 'answer', ...source,
      }, {
        chat: { completions: { create: async () => {
          calls.push(label);
          return { choices: [{ message: { content: JSON.stringify({ facts: [label] }) } }] };
        } } },
      });
    } finally { lease.close(); }
  }
  const results = async () => (await sql.query(
    'SELECT "projectId", "sourceChatId", fact FROM project_memories WHERE "sourceChatId" IS NOT NULL ORDER BY fact'
  )).rows;
  await t.test('closed account preference vetoes the extractor and keeps explicit materials', async () => {
    await sql.query(disable);
    assert.equal(await currentProjectTurn(db, receipt), false);
    assert.equal(await currentProjectTurn(db, receipt, { automatic: false }), true);
    await extract('no-grant');
    assert.deepEqual(calls, []);
    assert.deepEqual(await results(), []);
    await sql.query(enable);
  });
  await t.test('the extractor cannot use an edited or foreign pair, even with identical texts', async () => {
    await extract('question-moved', { userMessageId: 'question-q' });
    await extract('answer-moved', { assistantMessageId: 'answer-q' });
    await extract('other-account', { userMessageId: 'question-r', assistantMessageId: 'answer-r' });
    await extract('edited-question', { userMessage: 'Prueba local ' });
    await extract('edited-answer', { assistantMessage: 'Conclusión previa' });
    await extract('no-question', { userMessageId: null });
    await extract('no-answer', { assistantMessageId: null });
    assert.deepEqual(calls, []);
    assert.deepEqual(await results(), []);
  });
  // Start with a live grant and uncommitted concurrent change. Wait for
  // the extractor's final SQL to block, commit the winner, inspect the DB.
  async function race(label, change) {
    const count = calls.length;
    let pending;
    let committed = false;
    await sql.query('BEGIN');
    try {
      await sql.query(change);
      pending = extract(label);
      await waitForWriter(sql);
      await sql.query('COMMIT');
      committed = true;
    } finally {
      if (!committed) await sql.query('ROLLBACK');
      await pending;
    }
    assert.deepEqual(calls.slice(count), [label]);
    // A later attempt starting from the stale receipt must be refused
    // even before any content is handed to the extractor.
    await extract('after-' + label);
    assert.deepEqual(calls.slice(count), [label]);
  }
  const mutations = [
    ['revoked', disable, enable],
    ['moved', `UPDATE chats SET "projectId"='q' WHERE id='chat-1'`, `UPDATE chats SET "projectId"='p' WHERE id='chat-1'`],
    ['chat-deleted', `UPDATE chats SET "deletedAt"=now() WHERE id='chat-1'`, `UPDATE chats SET "deletedAt"=NULL WHERE id='chat-1'`],
    ['other-owner', `UPDATE projects SET "userId"='other' WHERE id='p'`, `UPDATE projects SET "userId"='owner' WHERE id='p'`],
    ['project-deleted', `UPDATE projects SET "deletedAt"=now() WHERE id='p'`, `UPDATE projects SET "deletedAt"=NULL WHERE id='p'`],
    ['file-detached', `UPDATE files SET "projectId"=NULL WHERE id='f'`, `UPDATE files SET "projectId"='p' WHERE id='f'`],
    ['question-deleted', "DELETE FROM messages WHERE id='question'",
      `INSERT INTO messages (id, "chatId", role, content) VALUES ('question','chat-1','USER','Prueba local')`],
    ['question-edited', "UPDATE messages SET content='Nueva consulta' WHERE id='question'",
      "UPDATE messages SET content='Prueba local' WHERE id='question'"],
    ['answer-deleted', `UPDATE messages SET "deletedAt"=now() WHERE id='answer'`,
      `UPDATE messages SET "deletedAt"=NULL WHERE id='answer'`],
    ['answer-edited', "UPDATE messages SET content='Respuesta nueva' WHERE id='answer'",
      "UPDATE messages SET content='Conclusión' WHERE id='answer'"],
    ['project-edited', `UPDATE projects SET "updatedAt"="updatedAt"+interval '1 second' WHERE id='p'`,
      `UPDATE projects SET "updatedAt"="updatedAt"-interval '1 second' WHERE id='p'`],
    ['note-edited', `UPDATE project_documents SET "updatedAt"="updatedAt"+interval '1 second' WHERE id='d'`,
      `UPDATE project_documents SET "updatedAt"="updatedAt"-interval '1 second' WHERE id='d'`],
  ];
  for (const [label, change, restore] of mutations) {
    await t.test(label + ' during extraction', async () => {
      try {
        await race(label, change);
        assert.deepEqual(await results(), []);
      } finally {
        await sql.query(restore);
      }
      assert.equal(await currentProjectTurn(db, receipt), true);
    });
  }
  await t.test('valid concurrent writes deduplicate the same fact and retain the original source', async () => {
    await Promise.all([extract('válido'), extract('válido')]);
    assert.deepEqual(await results(), [{ projectId: 'p', sourceChatId: chatId, fact: 'válido' }]);
    assert.equal(await currentProjectTurn(db, receipt), true);
  });
  await t.test('manual erasure remains available and invalidates a pending proposal', async () => {
    await race('obsoleto', "DELETE FROM project_memories WHERE id='m'");
    assert.equal(await currentProjectTurn(db, receipt), false);
    assert.deepEqual(await results(), [{ projectId: 'p', sourceChatId: chatId, fact: 'válido' }]);
    await sql.query(disable);
    const [{ id: factId }] = await memory.listMemory('p');
    assert.equal((await memory.deleteMemory({ userId: 'other', projectId: 'p', factId })).ok, false);
    assert.equal((await memory.deleteMemory({ userId: owner, projectId: 'p', factId })).ok, true);
    assert.deepEqual(await results(), []);
    assert.equal((await memory.listMemory('q')).length, 1);
    assert.equal((await memory.listMemory('r')).length, 1);
  });
});
