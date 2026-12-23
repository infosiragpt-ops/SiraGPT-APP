'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { interruptedRead, fakeHistory } = require('./helpers/boot-checkpoint.cjs');

const redisOnly = {
  skip: !(process.env.NODE_ENV === 'test' && process.env.SIRA_QA_OUTPUT) && 'Use node scripts/workspace-qa/check.cjs redis',
  timeout: 30_000,
};

// Exercise the real adapter functions with an in-memory scheduler and
// model. The queue, its admission scripts and task store are real.
function adapter(kind, queue, calls) {
  const temporal = kind === 'temporal';
  const source = temporal ? '../src/services/agents/temporal/activities/agent-task.activity'
    : '../src/services/agents/agent-task-worker';
  const filename = require.resolve(source);
  const mod = { exports: {} };
  const info = { workflowExecution: {} };
  const ports = {
    bullmq: { Worker: class {
      constructor(name, processor) { this.process = processor; }
      on() {}
    } },
    '@temporalio/activity': {
      Context: { current: () => ({ info }) },
      ApplicationFailure: { create: fields => Object.assign(new Error(fields.message), fields) },
    },
    './redis-resilience': { installProcessGuards() {} },
    './agent-task-cancel': {},
    './agent-task-queue': { ...queue, createRedisConnection() {} },
    '../../agent-task-queue': queue,
  };
  const inject = name => {
    if (name.endsWith('agent-task-runner')) return { runAgentTaskJob: async (_data, job) => calls.push(job.id) };
    if (name.endsWith('task-error-classifier')) return { classifyTaskError: () => ({ retryable: true }) };
    if (!Object.hasOwn(ports, name)) throw Error('Unexpected adapter dependency ' + name);
    return ports[name];
  };
  require('node:vm').compileFunction(require('node:fs').readFileSync(filename, 'utf8'),
    ['module', 'require', 'process'], { filename })(mod, inject, { env: {} });
  if (temporal) return (data, id, attempt = 1) => {
    info.workflowExecution.workflowId = id;
    info.attempt = attempt;
    return mod.exports.runAgentTaskActivity(data);
  };
  const worker = mod.exports.startAgentTaskWorker();
  return (data, id, attempt = 1) => worker.process({ id, data, attemptsStarted: attempt });
}

async function waitForJob(queue, jobId, expected) {
  const job = await queue.getJob(jobId);
  assert.ok(job);
  for (let i = 0; i < 300; i++) {
    if (await job.getState() === expected) return;
    await delay(20);
  }
  assert.fail('Expected ' + expected + ', observed ' + await job.getState());
}

test('two independent boots enqueue one read, reject altered and stale deliveries and admit one winner', redisOnly, async t => {
  const { withRetryApi } = require('../../scripts/workspace-qa/agent-task-retry-http.cjs');
  const { attemptId } = require('../src/services/agents/agent-task-retry');
  const seed = interruptedRead('qa-boot', { disableMemory: true, modelPinned: true });
  const db = fakeHistory(seed);
  await withRetryApi(t, { seed, db, count: 2 }, async ({ replicas }) => {
    const [fresh, stale] = replicas;
    const q = fresh.queue.getAgentTaskQueue();
    const results = await Promise.all(replicas.map(replica => {
      const { recovered } = replica.store.recoverStaleRunningTasks({ staleAfterMs: 0, reason: 'recovered_after_boot' });
      assert.equal(recovered.length, 1);
      return replica.resume({ recoveredRows: recovered });
    }));
    assert.ok(results.every(result => result.resumed === 1));
    assert.equal(await q.count(), 1);
    const id = 'retry-' + attemptId(seed);
    const job = await q.getJob(id);
    assert.equal(job.data.bootResume, true);
    assert.equal(job.data.manualRetry, undefined);
    assert.equal(job.data.disableMemory, true);
    assert.equal(job.data.modelPinned, true);
    assert.equal(job.data.previousJobId, seed.jobId);
    const claim = (worker, data, key = id) => worker.queue.claimAgentTaskDelivery('bullmq', data, key);
    for (const change of [
      { user: { id: 'other' } }, { chatId: 'other' }, { disableMemory: false },
      { resumeCheckpoint: null }, { files: ['unrelated'] }, { assistantMessageId: 'another' },
    ]) assert.equal(await claim(fresh, { ...job.data, ...change }), false);
    assert.equal(await fresh.queue.claimAgentTaskDelivery('temporal', job.data, id), false);

    // Lose the queued delivery before its first pickup. Only one replica
    // observes the cancellation and a subsequent authorized manual retry.
    const removed = await fresh.queue.cancelQueuedTask(id);
    assert.equal(removed.cancelled, true);
    await assert.rejects(stale.queue.enqueueAgentTask(job.data, { jobId: id, requireConfirmation: true }),
      /retry_attempt_changed/, 'Stop must hold on the peer before a new attempt exists');
    assert.equal(await claim(stale, job.data), false);
    const queued = fresh.store.readTaskSnapshot(seed.taskId);
    const state = { steps: [], done: true, errorCode: 'E_CANCELLED' };
    fresh.store.appendTaskEvent(queued, {
      type: 'error', code: 'E_CANCELLED', reason: 'aborted', removedBeforeDispatch: true,
    }, state);
    fresh.store.markTaskStatus(queued, 'cancelled', { streamState: state });
    const next = await fresh.events();
    assert.equal(next.retry.allowed, true, next.retry.reason);
    const accepted = await fresh.retry(next.retry.attemptId);
    assert.notEqual(accepted.jobId, id);
    assert.equal(stale.store.readTaskSnapshot(seed.taskId).jobId, id);
    assert.equal(await claim(stale, job.data), false, 'late first delivery on stale disk must not execute');
    const runs = [];
    const late = adapter('bullmq', stale.queue, runs);
    await late(job.data, id, 2);
    assert.equal(stale.store.readTaskSnapshot(seed.taskId).status, 'queued', 'no stale terminal write');
    assert.equal(fresh.store.readTaskSnapshot(seed.taskId).jobId, accepted.jobId);
    assert.deepEqual(runs, []);
    await assert.rejects(stale.queue.enqueueAgentTask(job.data, { jobId: id, requireConfirmation: true }),
      /retry_attempt_changed/);
    assert.equal(await q.count(), 1);
    const manual = await q.getJob(accepted.jobId);
    await Promise.all(replicas.map(replica => adapter('bullmq', replica.queue, runs)(manual.data, manual.id)));
    assert.deepEqual(runs, [manual.id]);
    assert.equal(await claim(stale, manual.data, manual.id), false);
    t.diagnostic('Two boots, one queued job, zero stale pickups, one admitted manual delivery');
  });
});

test('a chat redelivery closes only the current attempt on both adapters and never repeats work', redisOnly, async t => {
  const { withRetryApi } = require('../../scripts/workspace-qa/agent-task-retry-http.cjs');
  const seed = interruptedRead('qa-ordinary', { jobId: 'qa-ordinary', status: 'queued', runnerCheckpoint: null });
  await withRetryApi(t, { seed }, async ({ replicas: [r] }) => {
    const data = { taskId: seed.taskId, user: { id: seed.userId }, chatId: seed.chatId };
    for (const kind of ['bullmq', 'temporal']) {
      const calls = [];
      const deliver = adapter(kind, r.queue, calls);
      r.store.writeTaskSnapshot(seed);
      await deliver(data, seed.jobId);
      assert.deepEqual(calls, [seed.jobId]);
      r.store.updateTaskSnapshot(seed.taskId, seed.userId, { status: 'running' });
      await assert.rejects(deliver(data, seed.jobId, 2),
        err => kind === 'temporal' ? err.nonRetryable : err.code === 'queue_outcome_unknown');
      const receipt = r.store.readTaskSnapshot(seed.taskId);
      assert.equal(receipt.status, 'error');
      assert.equal(receipt.streamState.done, true);
      assert.equal(receipt.streamState.errorCode, 'E_ATTEMPT_UNCONFIRMED');
      assert.match(receipt.events.at(-1).message, /no pude confirmar/);
      assert.equal(receipt.events.at(-1).retryable, false);
      await deliver(data, seed.jobId, 3);
      assert.equal(r.store.readTaskSnapshot(seed.taskId).lastEventSeq, receipt.lastEventSeq);
      r.store.writeTaskSnapshot({ ...seed, jobId: 'newer' });
      await deliver(data, seed.jobId, 2);
      assert.equal(r.store.readTaskSnapshot(seed.taskId).status, 'queued');
      // Simulate a missing Redis receipt for the current retry. A foreign
      // or duplicate claim must not leave this queued row open forever.
      const retry = { ...data, retryOf: seed.taskId, manualRetry: true };
      await assert.rejects(deliver(retry, 'newer'),
        err => kind === 'temporal' ? err.nonRetryable : err.code === 'queue_outcome_unknown');
      assert.equal(r.store.readTaskSnapshot(seed.taskId).streamState.errorCode, 'E_ATTEMPT_UNCONFIRMED');
      assert.deepEqual(calls, [seed.jobId]);
    }
  });
});

test('a simulated Temporal boot checks the prior workflow, never falls back and delivers once', redisOnly, async t => {
  const { withRetryApi } = require('../../scripts/workspace-qa/agent-task-retry-http.cjs');
  const seed = interruptedRead('qa-temporal-boot');
  const starts = [];
  let previous = 'RUNNING';
  const temporalClient = {
    shouldUseTemporalForTaskType: () => true,
    getTemporalClient: async () => ({ workflow: { getHandle: id => {
      assert.equal(id, seed.jobId);
      return { describe: async () => ({ status: { name: previous } }) };
    } } }),
    startAgentTaskWorkflow: async input => {
      starts.push(input);
      return { workflowId: input.idempotencyKey, runId: 'test-run' };
    },
  };
  await withRetryApi(t, { seed, db: fakeHistory(seed), temporalClient }, async ({ replicas: [r] }) => {
    const boot = async () => {
      r.store.writeTaskSnapshot(seed);
      const { recovered } = r.store.recoverStaleRunningTasks({ staleAfterMs: 0, reason: 'recovered_after_boot' });
      return r.resume({ recoveredRows: recovered });
    };
    assert.equal((await boot()).resumed, 0);
    assert.equal(starts.length, 0);
    previous = 'FAILED';
    assert.equal((await boot()).resumed, 1);
    assert.equal(starts.length, 1);
    const { idempotencyKey: id, jobData } = starts[0];
    assert.equal(id, r.store.readTaskSnapshot(seed.taskId).jobId);
    assert.equal(await r.queue.getAgentTaskQueue().count(), 0);
    const runs = [];
    const deliver = adapter('temporal', r.queue, runs);
    await deliver(jobData, id);
    await deliver(jobData, id);
    assert.deepEqual(runs, [id]);
    await assert.rejects(deliver(jobData, id, 2), err => err.nonRetryable);
    assert.equal(r.store.readTaskSnapshot(seed.taskId).streamState.errorCode, 'E_ATTEMPT_UNCONFIRMED');
    assert.deepEqual(runs, [id]);
  });
});

test('manual resume across two producers dispatches one BullMQ job per prior attempt', {
  skip: !(process.env.NODE_ENV === 'test' && process.env.SIRA_QA_OUTPUT) && 'Use node scripts/workspace-qa/check.cjs redis',
  timeout: 30_000,
}, async t => {
  const { failedTask, withRetryApi } = require('../../scripts/workspace-qa/agent-task-retry-http.cjs');
  const { Worker } = require('bullmq');
  const seed = failedTask();
  await withRetryApi(t, { seed, count: 2 }, async ({ replicas, queueName, inspector, socket }) => {
    const effects = queueName + '-effects';
    const errors = [];
    const [a, b] = replicas;
    const q = a.queue.getAgentTaskQueue();
    assert.notEqual(q, b.queue.getAgentTaskQueue());
    const [first, peer] = await Promise.all(replicas.map(r => r.events()));
    assert.equal(first.retry.allowed, true);
    assert.equal(first.retry.mode, 'resume');
    assert.deepEqual(peer.retry, first.retry);
    const previous = first.retry.attemptId;
    assert.ok(previous);
    const id = 'retry-' + previous;
    // Neither replica can observe the other's write to its snapshot.
    const acks = await Promise.all(replicas.map(r => r.retry(previous)));
    for (const ack of acks) {
      assert.deepEqual(ack, { ok: true, taskId: seed.taskId, jobId: id, status: 'queued', queue: queueName, after: 1 });
    }
    assert.equal(await q.count(), 1);
    const job = await q.getJob(id);
    assert.equal(job.name, 'agent-task');
    assert.equal(job.data.retryOf, seed.taskId);
    assert.equal(job.data.manualRetry, true);
    assert.equal(job.data.user.id, seed.userId);
    assert.equal(job.data.chatId, seed.chatId);
    assert.deepEqual(job.data.resumeCheckpoint, seed.runnerCheckpoint);
    assert.equal((await b.events()).retry.allowed, false);

    // A synthetic processor records each invocation in Redis without any
    // idempotency filter. A duplicate execution is an extra observable effect.
    const worker = new Worker(queueName, async current => {
      await inspector.rpush(effects, current.id);
      if (current.id === id) throw new Error('model_error');
      return 'finished';
    }, { connection: { path: socket, maxRetriesPerRequest: null }, concurrency: 2 });
    worker.on('error', error => errors.push(error.message));
    try {
      await waitForJob(q, id, 'failed');
      assert.deepEqual(await inspector.lrange(effects, 0, -1), [id]);

      // Publish the synthetic worker failure to one replica using the real
      // disk-store transition. A stale click must not claim the next attempt.
      const queued = a.store.getTaskSnapshotForUser(seed.taskId, seed.userId);
      assert.equal(queued.jobId, id);
      const closed = a.store.appendTaskEvent(queued, { type: 'done', stoppedReason: 'model_error' }, seed.streamState);
      const next = await a.events();
      assert.equal(next.status, 'failed');
      assert.equal(next.retry.mode, 'resume');
      assert.notEqual(next.retry.attemptId, previous);
      assert.equal((await a.retry(previous, 409)).error, 'retry_attempt_changed');
      const accepted = await a.retry(next.retry.attemptId);
      assert.equal(accepted.after, closed.lastEventSeq);
      assert.equal(accepted.jobId, 'retry-' + next.retry.attemptId);
      await waitForJob(q, accepted.jobId, 'completed');
      assert.equal(await q.getFailedCount(), 1);
      assert.equal(await q.getCompletedCount(), 1);
      assert.equal(await q.count(), 0);
      assert.deepEqual(await inspector.lrange(effects, 0, -1), [id, accepted.jobId]);
      assert.deepEqual(errors, []);
      t.diagnostic('Two producers, one failed execution, one fresh attempt completed, two Redis effects');
    } finally {
      await worker.close();
    }
  });
});
