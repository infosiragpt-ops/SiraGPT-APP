'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { getEventListeners } = require('node:events');
const { createTaskTurn } = require('../src/services/agents/task-io-turn');

test('ready turns share one wake-up, retain caller context and never wait for earlier work to finish', async () => {
  const callbacks = [];
  const taskTurn = createTaskTurn(callback => callbacks.push(callback));
  const scope = new AsyncLocalStorage();
  const waiting = Promise.withResolvers();
  const seen = [];
  const controllers = Array.from({ length: 128 }, () => new AbortController());
  const jobs = controllers.map(({ signal }, i) => scope.run('chat-' + i, () =>
    taskTurn(signal, () => {
      seen.push(scope.getStore());
      return i === 0 ? waiting.promise : i;
    })));
  assert.equal(seen.length, 0);
  for (let i = 0; i < jobs.length; i++) {
    assert.equal(callbacks.length, 1);
    callbacks.shift()();
    await Promise.resolve();
    assert.equal(seen.length, i + 1);
    assert.equal(seen[i], 'chat-' + i);
    assert.equal(getEventListeners(controllers[i].signal, 'abort').length, 0);
  }
  assert.equal(callbacks.length, 0);
  waiting.resolve(0);
  assert.deepEqual(await Promise.all(jobs), jobs.map((_, i) => i));
});

test('Stop before wake-up or just after dequeue cannot launch work or consume another waiter', async () => {
  const callbacks = [];
  const taskTurn = createTaskTurn(callback => callbacks.push(callback));
  const before = new AbortController();
  const after = new AbortController();
  const seen = [];
  const first = taskTurn(before.signal, () => seen.push('early'));
  const second = taskTurn(after.signal, () => seen.push('late'));
  const last = taskTurn(undefined, () => seen.push('live'));
  before.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.throws(() => taskTurn(before.signal, () => seen.push('cancelled')), { name: 'AbortError' });
  callbacks.shift()();
  after.abort();
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(callbacks.length, 1);
  callbacks.shift()();
  await last;
  assert.deepEqual(seen, ['live']);
  for (const controller of [before, after]) assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(callbacks.length, 0);
});

test('an empty wake-up and a failing continuation cannot wedge the scheduler', async () => {
  const taskTurn = createTaskTurn();
  const controller = new AbortController();
  const skipped = taskTurn(controller.signal, () => assert.fail('must not run'));
  controller.abort();
  await assert.rejects(skipped, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  const failure = taskTurn(null, () => { throw Error('synthetic failure'); });
  const next = taskTurn(null, () => 42);
  await assert.rejects(failure, /synthetic failure/);
  assert.equal(await next, 42);
});
