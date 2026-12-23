'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withReadRetry, payload } = require('./agent-retry-runner.cjs');

// The producer and the worker see different disk images. They share only
// reservation/claim receipts through two Redis ports and the synthetic DB.
async function exerciseDelivery(t, { producer, worker, redisUrl }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-delivery-'));
  const storeDir = path.join(root, 'producer');
  const replica = path.join(root, 'worker');
  const taskId = 'qa-delivery', userId = 'qa-owner', chatId = 'qa-chat';
  const prompt = 'Consulta la guía ficticia y resume la referencia azul.';
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await withReadRetry({ storeDir, userId, chatId, taskId, prompt }, async ({ taskStore: store, stats }) => {
    const queue = require('../../src/services/agents/agent-task-queue');
    const { runAgentTaskJob } = require('../../src/services/agents/agent-task-runner');
    const admission = require('../../src/services/agents/agent-task-admission');
    const { claimRetry } = require('../../src/services/agents/agent-task-retry');
    const name = queue.getQueueName();
    const initial = store.readTaskSnapshot(taskId);
    const retry = claimRetry(initial);
    assert.equal(retry.allowed, true);
    const input = payload(taskId, {
      user: { id: userId }, chatId, goal: prompt, displayGoal: prompt,
      model: initial.model, modelPinned: initial.modelPinned, retryOf: taskId, manualRetry: true,
      userMessageId: initial.userMessageId, assistantMessageId: initial.assistantMessageId,
      resumeCheckpoint: initial.runnerCheckpoint,
    });
    const jobId = retry.jobId;
    const reserve = store.updateTaskSnapshot(taskId, userId, { retryPending: true }, { ifCurrent: initial });
    const previous = process.env.REDIS_URL;
    const gate = Promise.withResolvers();
    const pending = Promise.withResolvers();
    let reads = 0, unavailable = false, stop;
    const get = t.mock.method(queue, 'getAgentTaskQueue', () => {
      reads++;
      if (stop && --stop.remaining === 0) {
        return { client: admission.recordStop(producer, name, stop.jobId).then(() => worker) };
      }
      if (unavailable) return { client: Promise.reject(new Error('synthetic outage')) };
      if (reads === 1) { pending.resolve(); return { client: gate.promise }; }
      return { client: Promise.resolve(worker) };
    });
    try {
      // The peer has only the preceding queued receipt. The original
      // delivery is admitted before the other replica publishes its retry.
      process.env.AGENT_TASK_STORE_DIR = replica;
      const earlier = { ...initial, status: 'queued', streamState: { done: false, steps: [] },
        events: [{ seq: 1, type: 'queue_status', status: 'queued', jobId: initial.jobId }],
        lastEventSeq: 1, failedAt: null, runnerCheckpoint: null };
      store.writeTaskSnapshot(earlier);
      const stale = store.readTaskSnapshot(taskId);
      const ordinary = payload(taskId, {
        user: { id: userId }, chatId, goal: prompt, displayGoal: prompt, model: initial.model, modelPinned: true,
      });
      assert.equal(await admission.currentDelivery(worker, name, taskId, initial.jobId), true);
      process.env.REDIS_URL = redisUrl;
      const late = runAgentTaskJob(ordinary, { id: initial.jobId, data: ordinary });
      await Promise.race([pending.promise, late.then(() => assert.fail('missing shared read'))]);
      await admission.reserveAttempt(producer, name, 'bullmq', input, jobId);
      gate.resolve(worker);
      assert.equal((await late).skipped, true);
      assert.deepEqual(store.readTaskSnapshot(taskId), stale);
      assert.equal(stats().requests, 2);

      // A different payload copy cannot consume the authorized claim or
      // replace even the preceding attempt without exact receipt identity.
      assert.equal(await admission.claimDelivery(worker, name, 'bullmq', input, jobId), true);
      const unclaimed = structuredClone(input);
      assert.equal((await runAgentTaskJob(unclaimed, { id: jobId, data: unclaimed })).skipped, true);
      assert.equal(reads, 1);
      assert.deepEqual(store.readTaskSnapshot(taskId), stale);
      assert.equal((await runAgentTaskJob(input, { id: jobId, data: input })).status, 'completed');
      const saved = store.readTaskSnapshot(taskId);
      assert.equal(saved.jobId, jobId);
      assert.equal(saved.events.filter(e => e.type === 'repair_attempt').length, 1);
      assert.equal(saved.runnerCheckpoint, null);
      assert.equal(stats().reads, 1);
      assert.equal(stats().requests, 3);
      assert.deepEqual(stats().rows.map(row => row.role), ['USER', 'ASSISTANT']);
      assert.match(stats().rows[1].content, /referencia azul/);
      assert.equal(reads, 4);
      // Stop is committed on a peer, invisible on this worker's disk.
      // Hold the receipt read after settings or after the history lookup.
      for (const phase of ['memory', 'history']) {
        const id = 'late-' + phase;
        const data = { ...ordinary, taskId: id };
        const count = stats().rows.length;
        stop = { jobId: id, remaining: phase === 'memory' ? 2 : 3 };
        store.createQueuedSnapshot({ taskId: id, jobId: id, chatId, userId, displayGoal: prompt, status: 'queued' });
        assert.equal((await runAgentTaskJob(data, { id, data })).status, 'cancelled');
        assert.equal(stop.remaining, 0);
        stop = null;
        const cancelled = store.readTaskSnapshot(id);
        assert.equal(cancelled.status, 'cancelled');
        assert.equal(cancelled.streamState.done, true);
        assert.equal(cancelled.events.filter(e => e.code === 'E_CANCELLED').length, 1);
        assert.ok(!cancelled.events.some(e => e.type === 'done'));
        assert.equal(stats().requests, 3);
        assert.equal(stats().rows.length, count + (phase === 'history' ? 2 : 0));
      }
      // A Stop on another replica after the ordinary claim vetoes work
      // without rewriting its stale local row. An unavailable shared read
      // closes only the still-current delivery for explicit review.
      for (const stopped of [true, false]) {
        const id = stopped ? 'after-claim' : 'outage';
        const data = { ...ordinary, taskId: id };
        const local = store.createQueuedSnapshot({
          taskId: id, jobId: id, chatId, userId, displayGoal: prompt, status: 'queued',
        });
        assert.equal(await admission.currentDelivery(worker, name, id, id), true);
        if (stopped) {
          await admission.recordStop(producer, name, id);
          assert.equal((await runAgentTaskJob(data, { id, data })).skipped, true);
          assert.deepEqual(store.readTaskSnapshot(id), local);
        } else {
          unavailable = true;
          await assert.rejects(runAgentTaskJob(data, { id, data }), { code: 'queue_outcome_unknown' });
          const review = store.readTaskSnapshot(id);
          assert.equal(review.status, 'error');
          assert.equal(review.streamState.done, true);
          assert.equal(review.streamState.errorCode, 'E_ATTEMPT_UNCONFIRMED');
          assert.equal(review.streamState.retryable, false);
          assert.equal((await runAgentTaskJob(data, { id, data })).skipped, true);
          assert.deepEqual(store.readTaskSnapshot(id), review);
        }
        assert.equal(stats().requests, 3);
      }
      assert.equal(reads, 11);
      process.env.AGENT_TASK_STORE_DIR = storeDir;
      assert.deepEqual(store.readTaskSnapshot(taskId), reserve);
    } finally {
      gate.resolve(worker);
      retry.release();
      get.mock.restore();
      if (previous === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previous;
    }
  });
}

module.exports = { exerciseDelivery };
