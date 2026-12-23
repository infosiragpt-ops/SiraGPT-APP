'use strict';

// Exercise the optional gateway in isolation. These loopback tests do not
// mount it in the application or use accounts, a model or an external queue.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { createGateway, gatewayReplayFrom } = require('../src/services/agent-gateway');
const { createGatewayRouter } = require('../src/services/agent-gateway/http');
const { createEventLog } = require('../src/services/agent-gateway/event-log');
const { encodeReq } = require('../src/services/agent-gateway/protocol');

function fixture(opts = {}) {
  const calls = [];
  const writes = [];
  const gateway = createGateway({
    runner: async args => { calls.push(args); return { text: 'Informe de prueba ' + args.userId }; },
    memory: { persistEpisode: async row => { writes.push(row); return { ok: true }; } },
    env: {}, ...opts,
  });
  const app = express().use(express.json()).use((req, res, next) => {
    if (req.get('X-Actor')) req.user = { id: req.get('X-Actor') };
    next();
  });
  createGatewayRouter(gateway).attach(app);
  const post = (actor, method, body) => request(app).post('/api/gateway/' + method).set('X-Actor', actor).send(body);
  return { app, gateway, calls, writes, post };
}

const payload = sessionKey => ({ sessionKey, surface: 'chat', message: 'Redacta una nota breve.' });
const frame = (gw, actor, method, params) => gw.handleFrame({ handshakeDone: true, userId: actor }, encodeReq('req', method, params));

test('an authenticated start cannot overwrite an owner, see prior events or displace another writer', async () => {
  const { gateway: gw, calls, writes, post } = fixture();
  const body = { ...payload('lane-start'), userId: 'B' };
  const accepted = await post('A', 'agent', body);
  assert.equal(accepted.status, 202);
  await gw.waitForRun(accepted.body.runId, 2000, 'A');
  const foreign = await post('B', 'agent', { ...body, sessionKey: ' lane-start ' });
  if (foreign.status === 202) await gw.waitForRun(foreign.body.runId, 2000, 'B');
  assert.equal(foreign.status, 403);
  assert.equal(gw.getSession(body.sessionKey).userId, 'A');
  assert.equal(calls.length, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].userId, 'A');
  assert.deepEqual(gatewayReplayFrom(gw, body.sessionKey, 0, 'B'), []);
  assert.ok(gatewayReplayFrom(gw, body.sessionKey, 0, 'A').length);
  await assert.rejects(gw.waitForRun(accepted.body.runId, 100, 'B'), { code: 'forbidden' });
  assert.throws(() => gw.abortSession(body.sessionKey, 'stop', 'B'), { code: 'forbidden' });
});

test('the authenticated connection is authoritative on connect, reconnect and later RPC calls', async () => {
  const calls = [];
  const { gateway: gw } = fixture({ memory: {
    async search(q, uid) { calls.push(uid); return [uid]; },
    async persistEpisode({ userId }) { calls.push(userId); },
  } });
  const conn = { userId: 'A' };
  const bad = await gw.handleFrame(conn, encodeReq('id', 'connect', { sessionKey: 'connect', userId: 'B' }));
  assert.equal(bad.ok, false);
  assert.equal(conn.userId, 'A');
  assert.ok(!conn.handshakeDone);
  const good = await gw.handleFrame(conn, encodeReq('id2', 'connect', { sessionKey: 'connect' }));
  assert.ok(good.ok);
  for (const method of ['connect', 'memory.search', 'memory.persist', 'agent.abort', 'skills.list', 'cron.list']) {
    const response = await gw.handleFrame(conn, encodeReq('attempt', method, {
      userId: 'B', sessionKey: 'connect', text: 'texto de ejemplo', q: 'consulta',
    }));
    assert.equal(response.error?.code, 'forbidden', method);
  }
  assert.deepEqual(calls, []);
  assert.equal((await frame(gw, undefined, 'memory.search', { userId: 'A', q: 'prueba' })).ok, false);
  assert.deepEqual(calls, []);
  await gw.handleFrame(conn, encodeReq('owned', 'memory.search', { q: 'consulta' }));
  assert.deepEqual(calls, ['A']);
});

test('concurrent copies coalesce while peers can reuse an idempotency key independently', async () => {
  const saved = [];
  const { gateway: gw } = fixture({ skills: {
    async persist(name, userId) {
      saved.push(userId);
      await new Promise(resolve => setImmediate(resolve));
      return { persisted: true, label: 'nota-' + userId };
    },
  } });
  const save = (uid, body = 'Cuerpo sintético') => frame(gw, uid, 'skills.persist', {
    name: 'prueba', body, idempotencyKey: 'request-local-1',
  });
  const [one, two, peer, conflict] = await Promise.all([save('A'), save('A'), save('B'), save('A', 'otro')]);
  assert.deepEqual(saved.sort(), ['A', 'B']);
  assert.equal(one.payload.label, 'nota-A');
  assert.deepEqual(two.payload, one.payload);
  assert.equal(peer.payload.label, 'nota-B');
  assert.equal(conflict.error.code, 'idempotency_conflict');
  assert.deepEqual((await save('A')).payload, one.payload);
  assert.equal((await save('B')).payload.label, 'nota-B');
  assert.equal(saved.length, 2);
});

test('event log cannot be relabelled by incoming metadata or a caller-supplied replacement owner', () => {
  const log = createEventLog();
  log.remember('lane-log', { type: 'event', event: 'assistant', payload: { text: 'Mensaje de A' } }, { ownerUserId: 'A' });
  assert.deepEqual(log.replayFrom('lane-log', 0, { actorUserId: 'B', ownerUserId: 'B' }), []);
  log.remember('lane-log', { type: 'event', event: 'assistant', payload: { text: 'Mensaje de B' } }, { ownerUserId: 'B' });
  assert.equal(log.ownerOf('lane-log'), 'A');
  assert.equal(log.size('lane-log'), 1);
  assert.deepEqual(log.replayFrom('lane-log', 0, { actorUserId: 'B' }), []);
});

test('the first keyed launch succeeds, delivery retries return one run and a changed payload conflicts', async () => {
  const { post, calls, writes, gateway } = fixture();
  const body = { ...payload('retry'), idempotencyKey: 'client-request' };
  const [first, follow] = await Promise.all([post('A', 'agent', body), post('A', 'agent', body)]);
  assert.equal(first.status, 202);
  assert.equal(follow.status, 202);
  assert.equal(first.body.runId, follow.body.runId);
  await gateway.waitForRun(first.body.runId, 2000, 'A');
  const repeat = await post('A', 'agent', body);
  assert.equal(repeat.body.runId, first.body.runId);
  assert.equal(calls.length, 1);
  assert.equal(writes.length, 1);
  const conflict = await post('A', 'agent', { ...body, message: 'Otro pedido' });
  assert.equal(conflict.status, 409);
  const independent = await post('A', 'agent', { ...body, sessionKey: 'another' });
  assert.equal(independent.status, 202);
  assert.notEqual(independent.body.runId, first.body.runId);
  await gateway.waitForRun(independent.body.runId, 2000, 'A');
  assert.equal(calls.length, 2);
});

const defer = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const read = (gw, key) => gatewayReplayFrom(gw, key, 0, 'A');

test('KV replay keeps a burst in order, preserves cursor gaps and isolates an identical key after restart', async t => {
  const dur = require('../src/services/agent-runner/engine-durability');
  const kv = dur.createMemoryKv();
  t.mock.method(dur, 'getSharedKv', () => kv);
  const log = createEventLog();
  const key = 'test-kv-01';
  const actor = { actorUserId: 'A', requireOwner: true };
  log.stampOwner(key, 'A');
  for (let i = 1; i <= 10; i++) log.remember(key, { type: 'event', event: 'tool', payload: { i } });
  const burst = await log.replayFromDurable(key, 0, actor);
  assert.deepEqual(burst.map(row => row.seq), Array.from({ length: 10 }, (_, i) => i + 1));
  const fresh = createEventLog();
  fresh.stampOwner(key, 'A');
  assert.deepEqual((await fresh.hydrate(key, 0, actor)).frames, burst);
  assert.deepEqual(fresh.replayFrom(key, 3, actor), burst.slice(3));
  assert.equal(fresh.remember(key, { type: 'event', seq: 10 }), 10);
  fresh.remember(key, { type: 'event', seq: 12 });
  const [gap, resumed] = fresh.replayFrom(key, 10, actor);
  assert.equal(gap.type, 'sse_gap');
  assert.equal(gap.from, 11);
  assert.equal(resumed.seq, 12);
  assert.equal(fresh.watermark(key), 12);
  const other = createEventLog();
  other.stampOwner(key, 'B');
  assert.deepEqual((await other.hydrate(key, 0, { ...actor, actorUserId: 'B' })).frames, []);
  assert.equal((await other.hydrate(key, 0, actor)).ok, false);
  await fresh.replayFromDurable(key, 0, actor);
});

test('abort during restore ends once without starting an adapter or overwriting recovered cursors', async t => {
  const { gateway: gw, calls, writes } = fixture();
  const key = 'pending-restore';
  const barrier = defer();
  t.mock.method(gw.eventLog, 'hydrate', async () => {
    await barrier.promise;
    gw.eventLog.remember(key, { type: 'event', event: 'presence', seq: 1 }, { restoring: true });
    return { ok: true };
  });
  const accepted = gw.startAgent({ ...payload(key), userId: 'A' });
  await tick();
  gw.abortSession(key, 'stop', 'A');
  assert.equal((await gw.waitForRun(accepted.runId, 1000, 'A')).aborted, true);
  assert.equal(read(gw, key).length, 0);
  barrier.resolve();
  await tick();
  assert.equal(calls.length, 0);
  assert.equal(writes.length, 0);
  assert.deepEqual(read(gw, key).map(e => [e.seq, e.payload?.phase]), [[1, undefined], [2, 'abort'], [3, 'end']]);
});

test('abort propagates to the running adapter and pending turns, ignoring late events and text', async () => {
  const hold = defer();
  const started = defer();
  let launches = 0;
  const { gateway: gw, writes } = fixture({ runner: async args => {
    launches++;
    if (launches === 1) {
      started.resolve(args);
      await hold.promise;
      args.onEvent({ type: 'tool', name: 'result_late' });
    }
    return { ok: true, text: 'Texto sintético ' + launches };
  } });
  const key = 'pending-stop';
  const turn = { ...payload(key), userId: 'A' };
  const one = gw.startAgent(turn);
  const args = await started.promise;
  const two = gw.startAgent({ ...turn, message: 'Segunda nota' });
  gw.abortSession(key, 'stop', 'A');
  gw.abortSession(key, 'stop', 'A');
  hold.resolve();
  assert.equal(args.signal.aborted, true);
  for (const acc of [one, two]) {
    const result = await gw.waitForRun(acc.runId, 2000, 'A');
    assert.equal(result.aborted, true);
    const life = read(gw, key).filter(e => e.payload?.runId === acc.runId);
    assert.deepEqual(gw.sessionDlq.list({ userId: 'A' }).filter(r => r.runId === acc.runId).map(r => r.error), ['user_abort']);
    assert.equal(life.filter(e => e.payload.phase === 'abort').length, 1);
    assert.equal(life.filter(e => e.payload.phase === 'end').length, 1);
  }
  assert.equal(writes.length, 0);
  assert.equal(launches, 1);
  assert.ok(read(gw, key).every(e => e.event === 'lifecycle'));
  const next = gw.startAgent(turn);
  assert.equal((await gw.waitForRun(next.runId, 2000, 'A')).ok, true);
  assert.equal(launches, 2);
  assert.equal(writes.length, 1);
});

test('a newer accepted turn suppresses both provisional tools and the superseded answer', async () => {
  const hold = defer();
  const started = defer();
  const { gateway: gw, writes } = fixture({ runner: async args => {
    if (args.message === 'primera') {
      started.resolve();
      await hold.promise;
      args.onEvent({ type: 'tool', name: 'too_late' });
    }
    return { text: args.message };
  } });
  const key = 'replace-writer';
  const turn = { ...payload(key), userId: 'A' };
  const one = gw.startAgent({ ...turn, message: 'primera' });
  await started.promise;
  const two = gw.startAgent({ ...turn, message: 'segunda' });
  hold.resolve();
  assert.equal((await gw.waitForRun(one.runId, 2000, 'A')).superseded, true);
  assert.equal((await gw.waitForRun(two.runId, 2000, 'A')).text, 'segunda');
  assert.deepEqual(writes.map(e => e.text), ['segunda']);
  assert.deepEqual(read(gw, key).filter(e => e.event === 'assistant').map(e => e.payload.text), ['segunda']);
  assert.ok(!read(gw, key).some(e => e.event === 'tool'));
});

test('timeout, failure, empty response, missing adapter and stub never fabricate a completed turn', async () => {
  const hold = defer();
  const cases = [
    ['unavailable', null, 'adapter_unavailable'],
    ['failed', async () => ({ ok: false, text: 'debía fallar' }), 'turn_failed'],
    ['empty', async () => ({}), 'turn_failed'],
    ['stub', async () => ({ stub: true, text: 'respuesta de muestra' }), 'turn_failed'],
    ['throw', async () => { throw new Error('mensaje-interno-sintético'); }, 'turn_failed'],
    ['delayed', async args => { await hold.promise; args.onEvent({ type: 'tool' }); return { text: 'tarde' }; }, 'turn_timeout'],
  ];
  for (const [key, runner, code] of cases) {
    const { gateway: gw, writes } = fixture({ runner, env: { SIRAGPT_GATEWAY_TURN_TIMEOUT_MS: '50' } });
    const accepted = gw.startAgent({ ...payload(key), userId: 'A' });
    const result = await gw.waitForRun(accepted.runId, 1000, 'A');
    if (code === 'turn_timeout') hold.resolve();
    await tick();
    assert.equal(result.ok, false, key);
    assert.equal(result.code, code, key);
    assert.equal(writes.length, 0);
    assert.ok(read(gw, key).every(e => e.event === 'lifecycle'));
    assert.deepEqual(read(gw, key).filter(e => e.payload.phase === 'end').map(e => e.payload.ok), [false]);
    assert.doesNotMatch(JSON.stringify([result, gw.status(), read(gw, key)]), /mensaje-interno-sintético/);
  }
});


test('account capacity follows authenticated turns across chats without displacing another writer', async () => {
  const hold = defer();
  const calls = [];
  const { gateway: gw, post } = fixture({ runner: async args => {
    calls.push(args.message);
    if (args.userId === 'A') await hold.promise;
    return { text: args.message };
  } });
  const send = (owner, lane) => post(owner, 'agent', {
    ...payload(lane), message: lane, idempotencyKey: 'turn-' + lane,
  });
  const one = await send('A', 'north');
  const two = await send('A', 'south');
  const third = await send('A', 'east');
  try {
    assert.equal(one.status, 202);
    assert.equal(two.status, 202);
    assert.equal(third.status, 429);
    assert.equal(gw.queue.snapshot().pending, 2);
    assert.equal(gw.queue.activeWriterRunId('east'), null);
    assert.equal(gw.queue.activeWriterRunId('north'), one.body.runId);
    assert.equal((await send('A', 'north')).body.runId, one.body.runId);
    const peer = await send('B', 'west');
    assert.equal(peer.status, 202);
    assert.equal((await gw.waitForRun(peer.body.runId, 2000, 'B')).text, 'west');
    assert.equal(calls.includes('east'), false);
  } finally {
    hold.resolve();
    for (const row of [one, two, third]) {
      if (row.status === 202) await gw.waitForRun(row.body.runId, 2000, 'A');
    }
  }
  const retry = await send('A', 'east');
  assert.equal(retry.status, 202);
  assert.equal((await gw.waitForRun(retry.body.runId, 2000, 'A')).text, 'east');
  assert.deepEqual(calls.sort(), ['east', 'north', 'south', 'west']);
  assert.equal(gw.queue.snapshot().pending, 0);
});

test('user permits release after a failed or cancelled turn without colliding on delimited keys', async () => {
  const queue = require('../src/services/agent-gateway/queue').createSessionQueue();
  const hold = defer();
  const started = defer();
  const opts = { userId: 'test-owner', idempotencyKey: 'alpha:two' };
  const first = queue.enqueue('gateway:1', async () => {
    started.resolve();
    await hold.promise;
    throw new Error('scripted failure');
  }, opts);
  const firstDone = assert.rejects(first, /scripted failure/);
  await started.promise;
  try {
    const peer = await queue.enqueue('gateway:1:alpha', async () => 42, { userId: 'another-owner', idempotencyKey: 'two' });
    assert.equal(peer, 42);
    const pending = queue.enqueue('gateway:1', async () => assert.fail('unexpected late job'), { userId: 'test-owner' });
    const cancelled = assert.rejects(pending, e => ['session_aborted', 'queue_cancel'].includes(e.code));
    await assert.rejects(queue.enqueue('gateway:2', () => 12, { userId: 'test-owner' }), { code: 'generate_overloaded' });
    queue.abortSession('gateway:1', 'user_abort');
    hold.resolve();
    await cancelled;
  } finally {
    hold.resolve();
    await firstDone;
  }
  const a = queue.enqueue('gateway:3', () => 3, opts);
  const b = queue.enqueue('gateway:4', () => 4, opts);
  assert.deepEqual(await Promise.all([a, b]), [3, 4]);
  assert.equal(queue.snapshot().pending, 0);
});

test('a full queue preserves the latest accepted writer and permits retry of the non-admitted key', async () => {
  const hold = defer();
  const started = defer();
  const { gateway: gw, post, writes } = fixture({ runner: async args => {
    started.resolve();
    await hold.promise;
    return { text: args.message };
  } });
  const key = 'full-lane';
  const send = message => post('A', 'agent', { ...payload(key), message, idempotencyKey: 'retry-' + message });
  const one = await send('primero');
  await started.promise;
  const two = await send('segundo');
  assert.equal(two.status, 202);
  assert.equal((await send('tercero')).status, 429);
  assert.equal(gw.queue.activeWriterRunId(key), two.body.runId);
  assert.equal(gw.getSession(key).lastRunId, two.body.runId);
  hold.resolve();
  assert.equal((await gw.waitForRun(one.body.runId, 2000, 'A')).superseded, true);
  assert.equal((await gw.waitForRun(two.body.runId, 2000, 'A')).text, 'segundo');
  const retry = await send('tercero');
  assert.equal(retry.status, 202);
  await gw.waitForRun(retry.body.runId, 2000, 'A');
  assert.deepEqual(writes.map(e => e.text), ['segundo', 'tercero']);
  assert.equal(gw.queue.size(), 0);
  assert.equal(gw.queue.activeWriterRunId(key), null);
});

test('idempotent HTTP memory writes have one effect per account and conflicting text returns 409', async () => {
  const { post, writes } = fixture();
  const send = (actor, text) => post(actor, 'memory', { text, chatId: 'ch-1' }).set('Idempotency-Key', 'intent-5');
  const responses = await Promise.all([send('A', 'uno'), send('B', 'dos'), send('A', 'uno')]);
  assert.deepEqual(responses.map(r => r.status), [201, 201, 201]);
  assert.equal((await send('A', 'tres')).status, 409);
  assert.deepEqual(writes.map(e => e.userId + e.text).sort(), ['Auno', 'Bdos']);
});


test('loopback SSE sends the exact stored sequence and resumes after the cursor without peer events', async t => {
  const { gateway: gw, app, post } = fixture();
  const { once } = require('node:events');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const lane = 'lane-sse';
  const url = 'http://127.0.0.1:' + server.address().port + '/api/gateway/events?sessionKey=' + lane;
  const open = (actor, seq = 0) => fetch(url, {
    headers: { ...(actor ? { 'X-Actor': actor } : {}), 'Last-Event-ID': String(seq) },
    signal: AbortSignal.timeout(4500),
  });
  const take = async response => {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let raw = '';
    try {
      while (!raw.includes('"phase":"end"')) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        raw += decoder.decode(value, { stream: true });
      }
      return raw.split('\n\n').filter(s => s.includes('data: ')).map(block => {
        const ids = [...block.matchAll(/^id: (\d+)$/gm)].map(m => Number(m[1]));
        const data = JSON.parse(block.match(/^data: (.+)$/m)[1]);
        assert.deepEqual(ids, [data.seq]);
        assert.equal(data.id, data.seq);
        return data;
      });
    } finally { await reader.cancel(); }
  };
  assert.equal((await post('A', 'connect', { sessionKey: lane })).status, 200);
  const anonymous = await open('');
  assert.equal(anonymous.status, 401);
  await anonymous.body.cancel();
  const forbidden = await open('B');
  assert.equal(forbidden.status, 403);
  await forbidden.body.cancel();
  assert.throws(() => gw.subscribe(lane, () => {}, 'B'), { code: 'forbidden' });
  const stream = await open('A');
  const peer = await post('B', 'agent', payload(lane + '-other'));
  await gw.waitForRun(peer.body.runId, 2000, 'B');
  const accepted = await post('A', 'agent', payload(lane));
  await gw.waitForRun(accepted.body.runId, 2000, 'A');
  const live = await take(stream);
  assert.deepEqual(live, read(gw, lane));
  assert.deepEqual(live.map(x => x.seq), [1, 2, 3, 4]);
  assert.deepEqual(live.map(x => x.event), ['presence', 'lifecycle', 'assistant', 'lifecycle']);
  assert.equal(live[2].payload.text, 'Informe de prueba A');
  assert.deepEqual(await take(await open('A', live[1].id)), live.slice(2));
});


test('wait applies transport authentication before looking up a run, including a forged payload', async () => {
  const { gateway: gw, post } = fixture();
  const { runId } = gw.startAgent({ ...payload('wait-authority'), userId: 'A' });
  const params = { userId: 'A', runId, timeoutMs: 1000 };
  for (const [uid, code] of [[null, 'user_required'], ['B', 'forbidden']]) {
    const reply = await frame(gw, uid, 'agent.wait', params);
    assert.equal(reply.ok, false);
    assert.equal(reply.error.code, code);
    assert.doesNotMatch(JSON.stringify(reply), /Informe/);
  }
  assert.equal((await post('B', 'agent/wait', params)).status, 403);
  const valid = await frame(gw, 'A', 'agent.wait', { runId });
  assert.equal(valid.payload.text, 'Informe de prueba A');
});

test('idle owners and completed results expire while subscribed lanes remain private', async t => {
  const { gateway: gw } = fixture();
  const key = 'expires';
  const { runId } = gw.startAgent({ ...payload(key), userId: 'A' });
  await gw.waitForRun(runId, 2000, 'A');
  const stop = gw.subscribe(key, () => {}, 'A');
  let time = Date.now() + 31 * 60_000;
  t.mock.method(Date, 'now', () => time);
  await assert.rejects(gw.waitForRun(runId, 2000, 'A'), { code: 'not_found' });
  assert.equal(gw.getSession(key).userId, 'A');
  assert.throws(() => gw.startAgent({ ...payload(key), userId: 'B' }), { code: 'forbidden' });
  stop();
  time += 61_000;
  assert.equal(gw.getSession(key), null);
  assert.equal(gw.eventLog.ownerOf(key), '');
  const peer = gw.startAgent({ ...payload(key), userId: 'B' });
  await gw.waitForRun(peer.runId, 2000, 'B');
  assert.equal(read(gw, key).length, 0);
  assert.deepEqual(gatewayReplayFrom(gw, key, 0, 'B').filter(e => e.event === 'assistant').map(e => e.payload.text), ['Informe de prueba B']);
});

test('direct readers require a trusted actor even before looking up a run or subscribing to events', async () => {
  const { gateway: gw } = fixture();
  const key = 'read-with-identity';
  const { runId } = gw.startAgent({ ...payload(key), userId: 'A' });
  const heard = [];
  for (const actor of [undefined, null, '', '  ', ['A'], { userId: 'A' }]) {
    await assert.rejects(gw.waitForRun(runId, 2000, actor), { code: 'user_required' });
    await assert.rejects(gw.waitForRun('missing', 2000, actor), { code: 'user_required' });
    assert.throws(() => gw.subscribe(key, value => heard.push(value), actor), { code: 'user_required' });
    assert.deepEqual(gatewayReplayFrom(gw, key, 0, actor), []);
  }
  assert.equal((await gw.waitForRun(runId, 2000, 'A')).text, 'Informe de prueba A');
  await assert.rejects(gw.waitForRun(runId, 2000), { code: 'user_required' });
  assert.deepEqual(gatewayReplayFrom(gw, key, 0), []);
  assert.ok(gatewayReplayFrom(gw, key, 0, 'A').length);
  assert.deepEqual(heard, []);
});
