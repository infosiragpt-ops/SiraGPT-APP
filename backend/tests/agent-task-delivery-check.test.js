'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const admission = require('../src/services/agents/agent-task-admission');
const { exerciseDelivery } = require('./helpers/worker-delivery.cjs');

test('a delayed worker honors a newer reservation and only the authorized retry resumes the read', async t => {
  // Ordered transport replies only. The Lua behavior is tested separately
  // against an ephemeral private socket in agent-task-worker-redis.cjs.
  const replies = [
    1, 0, 1, 1, 1, 1, // superseded delivery, claim and three confirmed boundaries
    1, -2, 1, 1, -2, // stopped after settings or after the pair
    1, -2, 1, // stopped before publication, then an unavailable shared read
  ];
  const worker = { eval: async () => replies.shift() };
  let reserves = 0;
  const producer = { set: async () => 'OK', eval: async () => { reserves++; return 1; } };
  await exerciseDelivery(t, { producer, worker, redisUrl: '/unused-synthetic-fixture.sock' });
  assert.equal(reserves, 1);
  assert.deepEqual(replies, []);
});

for (const stage of ['connection', 'command']) {
  test('delivery confirmation is bounded at the ' + stage + ' and late completion has no effect', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const gate = Promise.withResolvers();
    const issued = Promise.withResolvers();
    let commands = 0;
    const client = { eval: async () => { commands++; issued.resolve(); return gate.promise; } };
    const verify = admission.deliveryCheck('qa', { taskId: 'task' }, 'job');
    const result = verify(() => stage === 'connection' ? gate.promise : client);
    if (stage === 'command') await issued.promise;
    t.mock.timers.tick(3000);
    await assert.rejects(result, /queue_outcome_unknown/);
    gate.resolve(stage === 'connection' ? client : 1);
    await Promise.resolve();
    assert.equal(commands, stage === 'connection' ? 0 : 1);
  });
}
