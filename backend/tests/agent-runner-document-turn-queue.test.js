'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  createDocumentTurnQueue,
  MAX_DOCUMENT_TURNS_PER_CHAT,
} = require('../src/services/agent-runner/document-turn-queue');

test('seven distinct turns in one chat execute in order; another chat remains parallel', async () => {
  const queue = createDocumentTurnQueue();
  const artifacts = [];
  let active = 0;
  let peak = 0;
  let releaseFirst;
  const firstBlocked = new Promise((resolve) => { releaseFirst = resolve; });
  const seen = [];
  const sameChat = Array.from({ length: 7 }, (_, index) => queue.run({
    userId: 'user-1', chatId: 'chat-1', turnId: `distinct-${index}`,
  }, async () => {
    active += 1;
    peak = Math.max(peak, active);
    seen.push({ index, prior: [...artifacts] });
    try {
      if (index === 0) await firstBlocked;
      artifacts.push(`artifact-${index}`);
      return `done-${index}`;
    } finally {
      active -= 1;
    }
  }));

  await Promise.resolve();
  const differentChat = await queue.run({ userId: 'user-1', chatId: 'chat-2' }, async () => 'parallel');
  assert.equal(differentChat, 'parallel', 'another chat must not wait behind chat-1');
  assert.equal(active, 1);
  releaseFirst();
  assert.deepEqual(await Promise.all(sameChat), Array.from({ length: 7 }, (_, i) => `done-${i}`));
  assert.equal(peak, 1);
  assert.deepEqual(seen.map((entry) => entry.index), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(seen[1].prior, ['artifact-0'],
    'the next turn must resolve files after the first turn persisted its artifact');
});

test('Stop while queued prevents a later document producer', async () => {
  const queue = createDocumentTurnQueue();
  let releaseFirst;
  const firstBlocked = new Promise((resolve) => { releaseFirst = resolve; });
  const first = queue.run({ userId: 'user-1', chatId: 'chat-1' }, () => firstBlocked);
  const controller = new AbortController();
  let started = false;
  const second = queue.run({ userId: 'user-1', chatId: 'chat-1', signal: controller.signal }, async () => {
    started = true;
  });
  controller.abort();
  releaseFirst();
  await first;
  await assert.rejects(second, { name: 'AbortError' });
  assert.equal(started, false);
});

test('the seventeenth turn is rejected visibly without reserving a sandbox', async () => {
  const queue = createDocumentTurnQueue();
  let releaseFirst;
  const blocked = new Promise((resolve) => { releaseFirst = resolve; });
  let started = 0;
  const accepted = Array.from({ length: MAX_DOCUMENT_TURNS_PER_CHAT }, (_, index) => queue.run({
    userId: 'user-1', chatId: 'chat-1', turnId: `distinct-${index}`,
  }, async () => {
    started += 1;
    if (index === 0) await blocked;
    return index;
  }));
  const rejected = await queue.run({ userId: 'user-1', chatId: 'chat-1' }, async () => {
    started += 1;
  }).then(() => null, (error) => error);
  assert.equal(rejected.code, 'E_QUOTA');
  assert.equal(rejected.reason, 'document_turn_queue_full');
  assert.equal(rejected.status, 429);
  assert.equal(started, 1);
  releaseFirst();
  assert.deepEqual(await Promise.all(accepted), Array.from({ length: MAX_DOCUMENT_TURNS_PER_CHAT }, (_, i) => i));
  assert.equal(started, MAX_DOCUMENT_TURNS_PER_CHAT);
});

test('new chats without an id share a per-user admission bucket', async () => {
  const queue = createDocumentTurnQueue();
  let releaseFirst;
  const blocked = new Promise((resolve) => { releaseFirst = resolve; });
  const order = [];
  const first = queue.run({ userId: 'user-1' }, async () => {
    order.push('first-start');
    await blocked;
    order.push('first-end');
  });
  const second = queue.run({ userId: 'user-1' }, async () => { order.push('second'); });
  await Promise.resolve();
  assert.deepEqual(order, ['first-start']);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first-start', 'first-end', 'second']);
});

test('AgentRunner routes the full chat turn through the queue', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'agent-runner', 'index.js'), 'utf8');
  assert.match(source, /documentTurnQueue\.run\(\{[\s\S]*?userId: params\.userId,[\s\S]*?chatId: params\.chatId,[\s\S]*?signal: params\.signal,[\s\S]*?\}, \(\) => executeAgentRunnerTurnUnlocked\(params\)\)/);
  assert.match(source, /async function runAgentRunnerForChat\(/);
  assert.match(source, /const persisted = await persistOutputs\(/);
});

const { getEventListeners } = require('node:events');
const flush = () => new Promise(resolve => setImmediate(resolve));
const scope = { userId: 'qa-user', chatId: 'qa-chat' };
const observe = promise => promise.then(value => value, error => error);

test('cancelled followers settle and release admission before a blocked writer finishes', async () => {
  const queue = createDocumentTurnQueue();
  const gate = Promise.withResolvers();
  const active = new AbortController();
  const calls = [];
  const first = queue.run({ ...scope, signal: active.signal }, async () => {
    calls.push('first');
    await gate.promise;
    calls.push('finished');
  });
  await flush();
  active.abort();
  const second = queue.run(scope, () => calls.push('second'));
  const cancelled = [];
  try {
    for (let i = 0; i < 50; i++) {
      const stop = new AbortController();
      observe(queue.run({ ...scope, signal: stop.signal }, () => calls.push('cancelled')))
        .then(outcome => cancelled.push(outcome.name));
      stop.abort();
      assert.equal(getEventListeners(stop.signal, 'abort').length, 0);
    }
    await flush();
    assert.deepEqual(cancelled, Array(50).fill('AbortError'));
    assert.deepEqual(calls, ['first'], 'an active writer still owns its slot until it actually settles');
  } finally {
    gate.resolve();
    await Promise.all([first, second]);
  }
  assert.deepEqual(calls, ['first', 'finished', 'second']);
});

test('a timed out follower does not wait for the active producer and leaves no abort handler', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2_000_000 });
  const queue = createDocumentTurnQueue(), gate = Promise.withResolvers();
  const calls = [];
  const first = queue.run(scope, () => gate.promise);
  const stop = new AbortController();
  let error;
  const timeout = observe(queue.run({ ...scope, signal: stop.signal,
    startedAtMs: Date.now() - 100, turnDeadlineMs: 250,
  }, () => calls.push('late'))).then(out => { error = out; });
  const next = queue.run(scope, () => calls.push('next'));
  try {
    await flush();
    t.mock.timers.tick(149);
    await flush();
    assert.equal(error, undefined);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(error?.code, 'turn_deadline');
    assert.equal(getEventListeners(stop.signal, 'abort').length, 0);
    assert.deepEqual(calls, []);
  } finally {
    gate.resolve();
    await Promise.all([first, timeout, next]);
  }
  assert.deepEqual(calls, ['next']);
});

test('a cancelled head, thrown callback and colliding labels preserve FIFO and tenant isolation', async () => {
  const queue = createDocumentTurnQueue(), gate = Promise.withResolvers();
  const calls = [];
  const stop = new AbortController();
  const tuple = { userId: 'a:b', chatId: 'c' };
  const head = observe(queue.run({ ...tuple, signal: stop.signal }, () => calls.push('head')));
  const first = queue.run(tuple, () => { calls.push('active'); return gate.promise; });
  const failure = observe(queue.run(tuple, () => { throw new Error('synthetic'); }));
  const tail = queue.run(tuple, () => calls.push('tail'));
  stop.abort();
  await flush();
  assert.equal((await head).name, 'AbortError');
  await Promise.all([{ userId: 'a', chatId: 'b:c' }, { userId: 'z', chatId: 'c' }]
    .map(ids => queue.run(ids, () => calls.push(ids.userId))));
  assert.deepEqual(calls, ['active', 'a', 'z']);
  gate.resolve();
  await Promise.all([first, tail]);
  assert.equal((await failure).message, 'synthetic');
  assert.deepEqual(calls, ['active', 'a', 'z', 'tail']);
});

test('the public turn entry reports an expired deadline before lookup, with one non-retryable trace', async () => {
  const { executeAgentRunnerTurn } = require('../src/services/agent-runner');
  let reads = 0;
  const events = [];
  const params = Object.freeze({ ...scope, instruction: 'Edita el archivo de ejemplo',
    onEvent: event => events.push(event), startedAtMs: Date.now() - 1_000, turnDeadlineMs: 20,
    prisma: new Proxy({}, { get() { reads++; return undefined; } }),
    client: { chat: { completions: { create: () => assert.fail('model invoked') } } },
  });
  const result = await executeAgentRunnerTurn(params);
  assert.equal(result.ok, false);
  assert.equal(result.skipped, false);
  assert.equal(result.stoppedReason, 'turn_deadline');
  assert.deepEqual(result.artifacts, []);
  assert.equal(reads, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].retryable, false);
});
