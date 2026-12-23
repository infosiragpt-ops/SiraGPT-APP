'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./chat-qa-process.cjs');
const { redis } = require('./private-store.cjs');

test('Stop on another Express process acknowledges only the matching live chat owner', { timeout: 45_000 }, async t => {
  const connect = await redis(t);
  const inspector = connect();
  const socket = inspector.options.path;
  let owner, peer;
  try {
    owner = await start(socket);
    peer = await start(socket);
    assert.notEqual(owner.pid, peer.pid);
    const a = { streamId: 'stream-shared', chatId: 'chat-1', idempotencyKey: 'request-shared' };
    const b = { ...a, chatId: 'chat-2' };
    for (const target of [a, b]) assert.equal((await owner.ask('start', target)).status, 200);
    const target = { ...a, scope: 'chat' };
    const stop = (changes = {}, foreign = false) => peer.ask('stop', { ...target, ...changes }, foreign);
    assert.equal((await stop({}, true)).stopped, false);
    for (const changes of [
      { scope: 'webdev' }, { scope: undefined }, { idempotencyKey: true }, { idempotencyKey: ' ' },
    ]) assert.deepEqual(await stop(changes), { status: 400, error: 'invalid_stream_target' });
    for (const changes of [
      { chatId: 'unrelated' }, { streamId: 'unknown' }, { scope: 'webdev', idempotencyKey: undefined },
      { scope: undefined, idempotencyKey: undefined }, { idempotencyKey: 'another' }, { idempotencyKey: undefined },
    ]) assert.equal((await stop(changes)).stopped, false);
    assert.deepEqual((await owner.ask('stats')).active, [0, 0]);
    const confirmations = await Promise.all([stop(), stop()]);
    assert.ok(confirmations.some(reply => reply.stopped), 'the owning process must observe the Stop');
    assert.deepEqual((await owner.ask('stats')).active, [1, 0], 'ack after abort, peer chat untouched');
    assert.deepEqual(await owner.ask('finish', a), {
      aborts: 1, saved: 'Inicio chat-1', stopped: true, markers: 1, terminals: 1, late: false,
    });
    assert.deepEqual(await owner.ask('finish', b), {
      aborts: 0, saved: 'Inicio chat-2 terminado', stopped: false, markers: 0, terminals: 1, late: false,
    });

    const newer = { ...a, idempotencyKey: 'request-fresh' };
    assert.equal((await owner.ask('start', newer)).status, 200);
    assert.equal((await stop()).stopped, false, 'an old Stop cannot cancel a reused stream ID');
    assert.deepEqual(await peer.ask('compete', newer), { status: 409, error: 'stream_in_progress' });
    const retry = { ...newer, streamId: 'stream-reconnected' };
    const concurrent = await peer.ask('compete', retry);
    assert.deepEqual({ concurrent, peer: await peer.ask('stats') }, {
      concurrent: { status: 409, error: 'turn_in_progress' },
      peer: { active: [], model: 0, reads: 0, rows: 0, quota: 0, usage: 0, unexpected: [] },
    });
    assert.deepEqual(await peer.ask('compete', { ...retry, prompt: 'Una tarea distinta sin páginas.' }),
      { status: 409, error: 'idempotency_conflict' });
    assert.equal((await stop({ ...retry, scope: 'chat' })).stopped, false);
    assert.deepEqual((await owner.ask('stats')).active, [0]);
    assert.equal((await stop(newer)).stopped, true);
    assert.equal((await owner.ask('finish', newer)).aborts, 1);

    const audit = { owner: await owner.ask('stats'), peer: await peer.ask('stats') };
    assert.deepEqual(audit, {
      owner: { active: [], model: 3, reads: 3, rows: 6, quota: 3, usage: 3, unexpected: [] },
      peer: { active: [], model: 0, reads: 0, rows: 0, quota: 0, usage: 0, unexpected: [] },
    });
    const keys = await inspector.keys('*');
    for (const key of keys) {
      const value = await inspector.get(key);
      assert.doesNotMatch(key + value, /owner|stream-shared|chat-1|request-shared|Inicio|ficticio/);
      assert.ok(await inspector.pttl(key) > 0);
    }
    t.diagnostic(JSON.stringify({ ...audit, deliveries: confirmations.filter(r => r.stopped).length }));
  } finally {
    try { await Promise.all([owner?.close(), peer?.close()]); }
    finally { inspector.disconnect(); }
  }
});

test('real Redis fences delayed Stop requests and delayed polls across a reused identity', { timeout: 12_000 }, async t => {
  const { createStopRelay } = require('../../backend/src/services/ai/turn-stop-relay');
  const { setTimeout: delay } = require('node:timers/promises');
  const connect = await redis(t);
  const client = connect();
  const key = JSON.stringify(['qa-owner', 's', 'qa-chat', 'chat']);
  const id = 'qa-idempotency';
  const entered = Promise.withResolvers();
  const deliver = Promise.withResolvers();
  const polled = Promise.withResolvers();
  const handle = Promise.withResolvers();
  const closing = new Set();
  let calls = 0;
  try {
    await client.ping();
    const relay = createStopRelay({ client, pollMs: 15, waitMs: 180 });
    const stalled = createStopRelay({ pollMs: 15, waitMs: 180, client: {
      status: 'ready',
      get: async name => {
        const result = await client.get(name);
        entered.resolve();
        await deliver.promise;
        return result;
      },
      eval: (...args) => client.eval(...args),
    } });
    const register = async (owner = relay) => {
      const lease = await owner.register(key, id, () => { calls++; return true; });
      assert.equal(typeof lease?.close, 'function');
      closing.add(lease);
      return lease;
    };
    const first = await register();
    const race = stalled.requestStop(key, id);
    await entered.promise;
    const ownerKeys = await client.keys('sira:stop:*');
    assert.equal(ownerKeys.length, 1);
    assert.doesNotMatch(ownerKeys[0] + await client.get(ownerKeys[0]), /qa-owner|qa-chat|qa-idempotency/);
    assert.ok(await client.pttl(ownerKeys[0]) > 0);
    await first.close();
    const second = await register();
    deliver.resolve();
    assert.equal(await race, 'missing');
    assert.equal(calls, 0);
    await second.close();

    const delayedOwner = createStopRelay({ pollMs: 15, waitMs: 180, client: {
      status: 'ready',
      set: (...args) => client.set(...args),
      eval: async (...args) => {
        const result = await client.eval(...args);
        if (args[1] === 2 && result === 1) {
          polled.resolve();
          await handle.promise;
        }
        return result;
      },
    } });
    const third = await register(delayedOwner);
    const late = relay.requestStop(key, id);
    await polled.promise;
    await third.close();
    const fourth = await register();
    handle.resolve();
    assert.equal(await late, 'unconfirmed');
    assert.equal(calls, 0, 'a delayed reader must not abort or acknowledge a replacement');
    assert.equal(await relay.requestStop(key, id), 'confirmed');
    assert.equal(calls, 1);
    await fourth.close();
    await delay(420);
    assert.deepEqual(await client.keys('sira:stop:*'), []);
  } finally {
    deliver.resolve();
    handle.resolve();
    await Promise.all([...closing].map(lease => lease.close()));
    client.disconnect();
  }
});

test('a stale turn cannot seal or clear a replacement, and a sealed receipt outlives the lease', { timeout: 10_000 }, async t => {
  const { createTurnCoordinator } = require('../../backend/src/services/ai/turn-coordination');
  const { setTimeout: delay } = require('node:timers/promises');
  const connect = await redis(t);
  const client = connect();
  const leaseMs = 1200;
  const scope = JSON.stringify(['private actor', 'private chat', 'private key']);
  const claim = createTurnCoordinator({ connect: async () => client, leaseMs }).claim;
  const one = () => claim(scope, 'request one', 'stream1');
  const two = () => claim(scope, 'request two', 'stream2');
  const cleanup = new Set();
  const acquired = async fn => {
    const lease = await fn();
    assert.equal(lease.outcome, 'acquired');
    cleanup.add(lease);
    return lease;
  };
  try {
    const slow = await acquired(one);
    const [live] = await client.keys('sira:turn:v1:*:live');
    assert.doesNotMatch(live + await client.get(live), /private|request|stream1/);
    assert.equal((await one()).outcome, 'stream_in_progress');
    assert.equal((await two()).outcome, 'conflict');
    await client.pexpire(live, 1);
    await delay(15);
    const replacement = await acquired(two);
    assert.equal(await slow.seal(), false);
    await Promise.all([slow.close(), slow.close()]);
    assert.equal((await two()).outcome, 'stream_in_progress');
    assert.equal(await replacement.seal(), true);
    assert.equal(await replacement.seal(), false);
    await delay(leaseMs + 100);
    assert.equal((await two()).outcome, 'stream_in_progress', 'a live owner renews past the initial lease');
    await replacement.close();
    assert.equal((await one()).outcome, 'conflict');
    assert.equal((await two()).outcome, 'verify');
    assert.equal(await client.exists(live), 0);
  } finally {
    await Promise.all([...cleanup].map(lease => lease.close()));
    client.disconnect();
  }
});

test('a missing acknowledgement after Redis writes the dispatch receipt never grants another launch', async t => {
  const { createTurnCoordinator } = require('../../backend/src/services/ai/turn-coordination');
  const connect = await redis(t);
  const real = connect();
  let drop = false;
  const transport = {
    async eval(...args) {
      const reply = await real.eval(...args);
      if (drop) {
        drop = false;
        throw Error('synthetic lost reply');
      }
      return reply;
    },
  };
  const { claim } = createTurnCoordinator({ connect: async () => transport });
  const attempt = () => claim('actor-chat-a', 'request-a', 'stream');
  let first;
  try {
    first = await attempt();
    assert.equal(first.outcome, 'acquired');
    drop = true;
    assert.equal(await first.seal(), false);
    await first.close();
    assert.equal((await attempt()).outcome, 'verify');
  } finally {
    await first?.close?.();
    real.disconnect();
  }
});
