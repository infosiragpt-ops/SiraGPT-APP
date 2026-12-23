'use strict';

// HTTP, the Prisma scope lookup, disk snapshots and BullMQ are real. The
// session, quota gate and task persistence mirrors are isolated test doubles.
// No worker runs here. Inspect the queued payload without executing it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { failedTask, withRetryApi, attachRetryHistory } = require('./agent-task-retry-http.cjs');


test('history must refresh an earlier answer when a later question is unchanged', { timeout: 60_000 }, async t => {
  const store = await postgres(t);
  const { sql, db } = await store(t, 'retry_etag');
  await seedConversation(sql);
  await sql.query(`
    INSERT INTO messages(id,"chatId",role,content,metadata,timestamp) VALUES
    ('first','chat-1','USER','Busca montañas',NULL,'2026-01-01 00:00:01'),
    ('answer','chat-1','ASSISTANT','Buscando','{"taskId":"qa-task","status":"running"}','2026-01-01 00:00:02'),
    ('later','chat-1','USER','Compara lagos',NULL,'2026-01-01 00:00:03')
  `);
  const app = load('express')();
  attachRetryHistory({ app, store: {} }, db, 'owner');
  const api = load('supertest')(app);
  const read = tag => {
    const request = api.get('/api/chats/chat-1').timeout({ deadline: 15_000 });
    return tag ? request.set('If-None-Match', tag) : request;
  };
  const initial = await read().expect(200);
  const original = initial.headers.etag;
  assert.ok(original);
  await read(original).expect(304);
  const expected = ['first', 'answer', 'later'];
  assert.deepEqual(initial.body.chat.messages.map(m => m.id), expected);
  await sql.query(`UPDATE messages SET content='Resultado disponible',
    metadata='{"taskId":"qa-task","status":"completed"}' WHERE id='answer'`);
  const update = await read(original).expect(200);
  assert.notEqual(update.headers.etag, original);
  assert.deepEqual(update.body.chat.messages.map(m => m.id), expected);
  assert.equal(update.body.chat.messages[1].content, 'Resultado disponible');
  assert.equal(update.body.chat.messages[1].metadata.status, 'completed');
  assert.deepEqual(update.body.chat.messages[2], initial.body.chat.messages[2]);
  await read(update.headers.etag).expect(304);
  // A change to activity alone must also be visible.
  await sql.query(`UPDATE messages SET metadata=metadata || '{"recovered":true}'::jsonb WHERE id='answer'`);
  const withActivity = await read(update.headers.etag).expect(200);
  assert.equal(withActivity.body.chat.messages[1].metadata.recovered, true);
  await sql.query(`UPDATE messages SET "deletedAt"=NOW() WHERE id='first'`);
  const visible = await read(withActivity.headers.etag).expect(200);
  assert.deepEqual(visible.body.chat.messages.map(m => m.id), ['answer', 'later']);
  await sql.query(`UPDATE chats SET title='Datos de montaña' WHERE id='chat-1'`);
  const named = await read(visible.headers.etag).expect(200);
  assert.equal(named.body.chat.title, 'Datos de montaña');
  await sql.query(`UPDATE chats SET "userId"='other' WHERE id='chat-1'`);
  await read(named.headers.etag).expect(404);
});

test('manual retry rechecks current composer permission and PostgreSQL scope before dispatch', {
  timeout: 60_000,
}, async t => {
  const store = await postgres(t);
  const { sql, db } = await store(t, 'retry_scope');
  await seedConversation(sql);
  await sql.query(`
    INSERT INTO projects (id, "userId", name) VALUES ('north', 'owner', 'Norte'), ('south', 'owner', 'Sur');
    UPDATE chats SET "projectId" = 'north' WHERE id = 'chat-1';
    INSERT INTO files (id, "userId", "projectId", filename, path)
    VALUES ('standalone', 'owner', NULL, 'one.txt', 'fixture-one'),
           ('in-project', 'owner', 'north', 'two.txt', 'fixture-two');
  `);
  const seed = { ...failedTask(), userId: 'owner', chatId: 'chat-1', userClearance: 'enterprise',
    fileIds: ['standalone', 'in-project'], userMessageId: 'question', assistantMessageId: 'answer' };
  const question = { taskId: seed.taskId, source: 'agent-task-user', fileIds: seed.fileIds };
  const answer = { taskId: seed.taskId, source: 'agent-task', status: 'failed' };
  await sql.query(`INSERT INTO messages (id,"chatId",role,content,metadata) VALUES
    ('question', $1, 'USER', $2, $3), ('answer', $1, 'ASSISTANT', 'Interrumpido', $4),
    ('unrelated', 'peer-chat', 'USER', 'Otra conversación', $3)`, [seed.chatId, seed.displayGoal, question, answer]);
  // Include row versions so even an UPDATE that restores identical values
  // during the request would fail the non-mutation assertion.
  const resources = async () => (await sql.query(`
    SELECT 'chat' AS kind, id, xmin::text, to_jsonb(c) FROM chats c
    UNION ALL SELECT 'project', id, xmin::text, to_jsonb(p) FROM projects p
    UNION ALL SELECT 'file', id, xmin::text, to_jsonb(f) FROM files f
    UNION ALL SELECT 'message', id, xmin::text, to_jsonb(m) FROM messages m
    ORDER BY 1, 2
  `)).rows;

  await withRetryApi(t, { seed, db }, async ({ replicas: [api] }) => {
    const queue = api.queue.getAgentTaskQueue();
    const snapshot = () => api.store.getTaskSnapshotForUser(seed.taskId, seed.userId);
    const initial = snapshot();
    const offer = async () => {
      const { retry } = await api.events();
      assert.equal(retry.mode, 'resume');
      assert.ok(retry.attemptId);
      return retry.attemptId;
    };
    async function denied(attempt, overrides, code = 409, reason = 'retry_scope_changed') {
      const before = await resources();
      assert.equal((await api.retry(attempt, code, overrides)).error, reason);
      assert.deepEqual(await resources(), before);
      assert.deepEqual(snapshot(), initial);
      assert.equal(await queue.count(), 0);
    }
    await denied(await offer(), { permission: 'read' }, 403, 'interactive_review_required');
    await denied(await offer(), { chatId: 'other-chat' });

    // Change one identity or lifecycle flag *after* GET but before POST,
    // using a separate SQL connection from the one handling the request.
    for (const [table, id] of [['chats', seed.chatId], ['projects', 'north'], ['files', 'in-project']]) {
      const changes = [['deletedAt', new Date(), null], ['userId', 'other', seed.userId]];
      if (table !== 'projects') changes.push(['projectId', 'south', 'north']);
      for (const [field, changed, prior] of changes) {
        await t.test(table + '.' + field + ' changed after lookup', async () => {
          const attempt = await offer();
          const update = value => sql.query('UPDATE ' + table + ' SET "' + field + '" = $1 WHERE id = $2', [value, id]);
          assert.equal((await update(changed)).rowCount, 1);
          try { await denied(attempt); }
          finally { await update(prior); }
        });
      }
    }

    await t.test('a changed question cannot be silently answered from the old checkpoint', async () => {
      const attempt = await offer();
      assert.equal((await sql.query('UPDATE messages SET content = $1 WHERE id = $2', ['Nueva pregunta', 'question'])).rowCount, 1);
      try { await denied(attempt); }
      finally { await sql.query('UPDATE messages SET content = $1 WHERE id = $2', [seed.displayGoal, 'question']); }
    });

    for (const id of ['question', 'answer']) {
      const original = id === 'question' ? question : answer;
      for (const [field, changed, prior, title] of [
        ['deletedAt', new Date(), null, 'deleted'],
        ['id', id + '-new', id, 'replaced under another identifier'],
        ['chatId', 'other-chat', seed.chatId, 'moved to another chat'],
        ['metadata', { ...original, source: 'unrelated' }, original, 'changed origin'],
        ['metadata', { ...original, taskId: 'other-task' }, original, 'another task'],
        id === 'question'
          ? ['metadata', { ...question, fileIds: [...seed.fileIds].reverse() }, question, 'attachment order changed']
          : ['metadata', { ...answer, status: 'completed' }, answer, 'already completed'],
      ]) {
        await t.test(id + ' ' + title, async () => {
          const attempt = await offer();
          const set = (row, value) => sql.query('UPDATE messages SET "' + field + '" = $1 WHERE id = $2', [value, row]);
          assert.equal((await set(id, changed)).rowCount, 1);
          try { await denied(attempt); }
          finally { assert.equal((await set(field === 'id' ? changed : id, prior)).rowCount, 1); }
        });
      }
      await t.test(id + ' appears twice in the same chat', async () => {
        const attempt = await offer();
        await sql.query('INSERT INTO messages (id,"chatId",role,content,metadata) SELECT $1,"chatId",role,content,metadata FROM messages WHERE id = $2',
          ['ambiguous', id]);
        try { await denied(attempt); }
        finally { await sql.query("DELETE FROM messages WHERE id = 'ambiguous'"); }
      });
    }

    const before = await resources();
    const attempt = await offer();
    const ack = await api.retry(attempt);
    assert.equal(ack.status, 'queued');
    assert.equal(ack.jobId, 'retry-' + attempt);
    assert.equal(await queue.count(), 1);
    const job = await queue.getJob(ack.jobId);
    assert.equal(job.data.chatId, seed.chatId);
    assert.equal(job.data.userMessageId, 'question');
    assert.equal(job.data.assistantMessageId, 'answer');
    assert.equal(snapshot().userMessageId, 'question');
    assert.equal(snapshot().assistantMessageId, 'answer');
    assert.deepEqual(job.data.files, seed.fileIds);
    assert.equal(job.data.user.id, seed.userId);
    assert.equal(job.data.user.clearance, 'paid', 'use current session, not historical enterprise access');
    assert.equal((await api.events()).retry.allowed, false);
    assert.deepEqual(await resources(), before);
  });
});
