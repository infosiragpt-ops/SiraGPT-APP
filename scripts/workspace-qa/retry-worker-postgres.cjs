'use strict';

// Exercise the window *after* both producers check the conversation and
// *before* the resumed worker can consume its first model step. One process,
// separate local snapshot directories, real Redis/BullMQ, PostgreSQL, task
// runner and search tool. Session, quota, LLM and search service are fixtures.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { withRetryApi } = require('./agent-task-retry-http.cjs');
const { withReadRetry } = load('./tests/helpers/agent-retry-runner.cjs');
const { Worker } = load('bullmq');

async function takeJob(api, id, runner, expected) {
  const task = await api.replicas[0].queue.getAgentTaskQueue().getJob(id);
  const starts = [];
  const errors = [];
  const failures = [];
  const worker = new Worker(api.queueName, async job => {
    starts.push(job.id);
    await runner.run(job);
    return job.data.taskId;
  }, { connection: { path: api.socket, maxRetriesPerRequest: null }, concurrency: 1 });
  worker.on('error', error => errors.push(error));
  worker.on('failed', (_job, error) => failures.push(error.code));
  try {
    for (let i = 0; i < 1000; i++) {
      const state = await task.getState();
      if (state === 'failed' || state === 'completed') break;
      await delay(30);
    }
    assert.equal(await task.getState(), expected);
  } finally {
    await worker.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(starts, [id]);
  assert.deepEqual(failures, expected === 'completed' ? [] : ['E_TASK_CONTEXT_CHANGED']);
}

const changes = [
  ['unchanged'],
  ['edited', "UPDATE messages SET content = 'Pregunta nueva' WHERE id = $1"],
  ['replaced', "UPDATE messages SET id = 'new-id' WHERE id = $1"],
  ['deleted', 'UPDATE messages SET "deletedAt" = now() WHERE id = $1'],
  ['reply-removed', 'UPDATE messages SET "deletedAt" = now() WHERE id = $1', 'assistant'],
  ['reply-replaced', "UPDATE messages SET id = 'new-answer-id' WHERE id = $1", 'assistant'],
  ['transferred', `UPDATE chats SET "userId" = 'other' WHERE id = $1`, 'chat'],
];

test('cold workers revalidate the exact message pair after a retry is already queued', { timeout: 180_000 }, async t => {
  const pg = await postgres(t);
  const { sql, db } = await pg(t, 'cold_worker');
  await seedConversation(sql);
  for (const [name, change, row] of changes) {
    await t.test(name, async trial => {
      const seed = { taskId: 'cold-' + name, userId: 'owner', chatId: 'cold-chat-' + name, prompt: 'Consulta la guía de ejemplo' };
      await sql.query('INSERT INTO chats(id, "userId") VALUES ($1,$2)', [seed.chatId, seed.userId]);
      const history = async () => (await sql.query(`
        SELECT id, role, content, metadata, "deletedAt", xmin::text AS revision
        FROM messages WHERE "chatId" = $1 ORDER BY role, id
      `, [seed.chatId])).rows;
      await withRetryApi(trial, { seed, db, count: 2, seedSnapshot: false }, async api => {
        const [producer, cold] = api.replicas;
        const storeDir = producer.store.getTaskStoreDir();
        await withReadRetry({ ...seed, storeDir, db }, async runner => {
          const { retry } = await producer.events();
          assert.equal(retry.mode, 'resume');
          const { jobId } = await producer.retry(retry.attemptId);
          const original = await history();
          const job = await producer.queue.getAgentTaskQueue().getJob(jobId);
          assert.deepEqual(original.map(r => [r.id, r.role]), [
            [job.data.userMessageId, 'USER'], [job.data.assistantMessageId, 'ASSISTANT'],
          ]);
          assert.equal(original[1].metadata.status, 'failed');
          if (change) {
            const id = row === 'chat' ? seed.chatId : original[row === 'assistant' ? 1 : 0].id;
            assert.equal((await sql.query(change, [id])).rowCount, 1);
          }
          const before = await history();
          assert.equal(cold.store.readTaskSnapshot(seed.taskId), null);
          // No local state survives the move. Only the queue envelope and
          // persisted PostgreSQL rows identify this exact interrupted turn.
          process.env.AGENT_TASK_STORE_DIR = cold.store.getTaskStoreDir();
          await takeJob(api, jobId, runner, change ? 'failed' : 'completed');
          const after = await history();
          const stats = runner.stats();
          assert.equal(stats.reads, 1);
          assert.equal(stats.requests, change ? 2 : 3);
          assert.equal(stats.results.length, change ? 1 : 2);
          if (change) {
            assert.deepEqual(after, before);
            assert.notEqual(cold.store.readTaskSnapshot(seed.taskId)?.status, 'completed');
          } else {
            assert.equal(after.length, 2);
            assert.deepEqual(after[0], before[0]);
            assert.equal(after[1].id, before[1].id);
            assert.equal(after[1].metadata.status, 'completed');
            assert.match(after[1].content, /referencia azul/);
            const done = cold.store.readTaskSnapshot(seed.taskId);
            assert.equal(done.status, 'completed');
            assert.equal(done.userMessageId, before[0].id);
            assert.equal(done.assistantMessageId, before[1].id);
          }
        });
      });
    });
  }
});
