'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, redis } = require('./private-store.cjs');
const admission = load('./src/services/agents/agent-task-admission');
const { attemptId } = load('./src/services/agents/agent-task-retry');
const { exerciseDelivery } = load('./tests/helpers/worker-delivery.cjs');

test('real Redis on a private socket fences an earlier worker and confirms only its authorized successor', async t => {
  const connect = await redis(t);
  const producer = connect(), worker = connect(), separate = connect();
  // A separate empty logical database models an unavailable receipt.
  // All three clients are scoped to this test's Unix socket.
  try {
    await separate.select(1);
    await exerciseDelivery(t, { producer, worker, redisUrl: producer.options.path });
    for (const adapter of ['bullmq', 'temporal']) {
      for (const scenario of ['valid', 'stopped', 'different', 'missing', 'unstarted', 'boot-stop']) {
        const name = 'qa-' + adapter + '-' + scenario;
        const data = { user: { id: 'qa-owner' }, chatId: 'qa-chat', taskId: 'qa-task',
          retryOf: 'qa-task', disableMemory: true,
          ...(scenario === 'boot-stop' ? { bootResume: true, previousJobId: 'prior' } : { manualRetry: true }) };
        const jobId = 'retry-' + attemptId({ taskId: data.taskId, userId: data.user.id, jobId: 'prior' });
        await admission.reserveAttempt(producer, name, adapter, data, jobId);
        assert.equal(await admission.claimDelivery(worker, name, adapter, data, jobId), true);
        const verify = admission.deliveryCheck(name, data, jobId);
        assert.equal(admission.deliveryCheck(name, data, jobId), null);
        if (scenario === 'boot-stop') await admission.recordStop(producer, name, 'prior');
        if (scenario === 'stopped') await admission.recordStop(producer, name, jobId);
        if (scenario === 'different') data.disableMemory = false;
        if (scenario === 'missing') {
          await assert.rejects(verify(() => separate), /retry_outcome_unknown/);
        } else if (scenario === 'unstarted') {
          await admission.reserveAttempt(separate, name, adapter, data, jobId);
          assert.equal(await verify(() => separate), false);
        } else assert.equal(await verify(() => worker), scenario === 'valid');
      }
    }
  } finally {
    producer.disconnect();
    worker.disconnect();
    separate.disconnect();
  }
});
