'use strict';

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: flush } = require('node:timers/promises');
const express = require('express');
const request = require('supertest');

const { mockResolvedModule } = require('./http-test-utils');

// Minimal real seq gate so dedup behaves like production.
function realGate() {
  const seen = new Set();
  return { shouldEmit: (s) => (typeof s !== 'number' ? true : seen.has(s) ? false : (seen.add(s), true)), seenCount: () => seen.size };
}

const restoreAuth = mockResolvedModule(require.resolve('../src/middleware/auth'), {
  authenticateToken(req, _res, next) { req.user = { id: 'u-1' }; next(); },
});

let scriptedEvents = [];
const store = {
  createSeqGate: realGate,
  listEvents: async (runId, { afterSeq = 0, limit = Infinity } = {}) => scriptedEvents.filter((e) => e.seq > afterSeq).slice(0, limit),
};
const restoreStore = mockResolvedModule(require.resolve('../src/services/codex/event-store'), store);

let ownedRun = null;
const restoreAccess = mockResolvedModule(require.resolve('../src/services/codex/run-access'), {
  findOwnedRun: async ({ runId, userId }) => (ownedRun && ownedRun.userId === userId && ownedRun.id === runId ? ownedRun : null),
  isTerminalStatus: (s) => ['done', 'error', 'cancelled'].includes(String(s || '')),
});

// Swappable so individual tests can simulate Redis being up (a real subscriber)
// vs down (null). The route reads pubsub.createRunSubscriber at call time.
let subscriberFactory = async () => null; // default: Redis off ⇒ replay-only path
const pubsubMock = {
  createRunSubscriber: (...args) => subscriberFactory(...args),
  publishEvent: async () => false,
};
const restorePubsub = mockResolvedModule(require.resolve('../src/services/codex/redis-pubsub'), pubsubMock);

// project-service + runner-client are imported by the route too; stub them out.
const restoreService = mockResolvedModule(require.resolve('../src/services/codex/project-service'), {
  createProject: async () => ({}), listProjects: async () => [], getProject: async () => null,
});
const restoreRunner = mockResolvedModule(require.resolve('../src/services/codex/runner-client'), {
  createRunnerClient: () => ({}), runnerDevUrl: () => 'http://localhost:5173', RunnerError: class extends Error {},
});

const codexRoutes = require('../src/routes/codex');

after(() => {
  restoreAuth(); restoreStore(); restoreAccess(); restorePubsub(); restoreService(); restoreRunner();
  delete process.env.CODEX_AGENT_V2;
});
beforeEach(() => { process.env.CODEX_AGENT_V2 = '1'; ownedRun = null; scriptedEvents = []; subscriberFactory = async () => null; });

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/codex', codexRoutes);
  return a;
}

test('stream 404s for a run the user does not own', async () => {
  ownedRun = { id: 'run-1', userId: 'someone-else', status: 'done' };
  const res = await request(app()).get('/api/codex/runs/run-1/stream');
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'run_not_found');
});

test('stream replays a terminal run with SSE headers then ends', async () => {
  ownedRun = { id: 'run-1', userId: 'u-1', status: 'done' };
  scriptedEvents = [
    { runId: 'run-1', seq: 1, ts: 't', type: 'run_status', data: { status: 'running' } },
    { runId: 'run-1', seq: 2, ts: 't', type: 'narrative_delta', data: { text: 'hola' } },
    { runId: 'run-1', seq: 3, ts: 't', type: 'run_status', data: { status: 'done' } },
  ];
  const res = await request(app()).get('/api/codex/runs/run-1/stream');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  // All three events present, terminal status closes the stream.
  assert.match(res.text, /"seq":1/);
  assert.match(res.text, /"text":"hola"/);
  assert.match(res.text, /"status":"done"/);
});

test('stream replays only events after afterSeq', async () => {
  ownedRun = { id: 'run-1', userId: 'u-1', status: 'done' };
  scriptedEvents = [
    { runId: 'run-1', seq: 1, ts: 't', type: 'narrative_delta', data: { text: 'a' } },
    { runId: 'run-1', seq: 2, ts: 't', type: 'narrative_delta', data: { text: 'b' } },
    { runId: 'run-1', seq: 3, ts: 't', type: 'run_status', data: { status: 'done' } },
  ];
  const res = await request(app()).get('/api/codex/runs/run-1/stream?afterSeq=1');
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.text, /"text":"a"/); // seq 1 skipped
  assert.match(res.text, /"text":"b"/);
  assert.match(res.text, /"status":"done"/);
});

test('terminal run with a live subscriber and afterSeq past the end still closes (no hang)', async () => {
  // Redis is UP (a real subscriber is attached) and the client reconnects with
  // afterSeq past the terminal run_status, so replay yields nothing. The stream
  // must still close — a terminal run will never publish more events. Before the
  // fix this hung forever (request() would time out) because the auto-close was
  // gated on `!subscriber`.
  ownedRun = { id: 'run-1', userId: 'u-1', status: 'done' };
  scriptedEvents = [
    { runId: 'run-1', seq: 1, ts: 't', type: 'narrative_delta', data: { text: 'a' } },
    { runId: 'run-1', seq: 2, ts: 't', type: 'run_status', data: { status: 'done' } },
  ];
  let closed = false;
  subscriberFactory = async () => ({ close: async () => { closed = true; } });
  const res = await request(app()).get('/api/codex/runs/run-1/stream?afterSeq=2');
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.text, /"status":"done"/); // seq 2 already seen by client
  assert.equal(closed, true); // subscriber was torn down on close (no leak)
});

const status = (seq, value) => ({ runId: 'run-1', seq, type: 'run_status', data: { status: value } });
const delta = seq => ({ runId: 'run-1', seq, type: 'narrative_delta', data: { text: 'Step ' + seq } });

// Exercise the actual route handler with synthetic transport clocks. The HTTP
// tests above cover routing, authentication and the serialized SSE response.
function open(t, query = {}, headers = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_000_000 });
  ownedRun = { id: 'run-1', userId: 'u-1', status: 'running' };
  const req = Object.assign(new EventEmitter(), {
    params: { id: ownedRun.id }, query, headers, user: { id: ownedRun.userId },
  });
  const events = [];
  const res = Object.assign(new EventEmitter(), {
    setHeader() {}, flushHeaders() {}, writableEnded: false,
    write(line) { events.push(JSON.parse(line.slice(6))); return true; },
    end() { this.writableEnded = true; this.emit('close'); },
  });
  const read = t.mock.method(store, 'listEvents');
  const handler = codexRoutes.stack.find(l => l.route?.path === '/runs/:id/stream').route.stack.at(-1).handle;
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  t.after(() => req.emit('close'));
  return { req, res, read, events, tick, seqs: () => events.filter(e => e.type !== 'heartbeat').map(e => e.seq),
    start: () => handler(req, res) };
}

test('without live events a running stream follows durable progress from its cursor and closes', async t => {
  const s = open(t, { afterSeq: '1' });
  scriptedEvents = [delta(1), delta(2)];
  await s.start();
  assert.deepEqual(s.seqs(), [2]);
  scriptedEvents.push(status(3, 'done'));
  ownedRun.status = 'done';
  await s.tick(2_000);
  assert.deepEqual(s.seqs(), [2, 3]);
  assert.equal(s.res.writableEnded, true);
  await s.tick(75_000);
  assert.deepEqual(s.read.mock.calls.map(c => c.arguments[1].afterSeq), [1, 2]);
  assert.ok(s.read.mock.calls.every(c => c.arguments[1].ownerId === 'u-1' && c.arguments[1].limit <= 1000));
});

test('a subscription gap during replay uses the committed order without forwarding duplicate or foreign frames', async t => {
  const s = open(t);
  let publish, releases = 0;
  subscriberFactory = async (_, send) => { publish = send; return { close: () => releases++ }; };
  scriptedEvents = [delta(1), delta(2), status(3, 'done')];
  s.read.mock.mockImplementationOnce(async () => {
    publish(status(3, 'done'));
    publish(delta(1));
    publish({ ...delta(2), runId: 'other' });
    return scriptedEvents.slice(0, 1);
  });
  await s.start();
  await s.tick(2_000);
  assert.deepEqual(s.seqs(), [1, 2, 3]);
  assert.ok(s.events.every(e => e.runId === 'run-1'));
  assert.equal(releases, 1);
  assert.equal(s.res.writableEnded, true);
});

test('active streams skip extra reads, recover a lost last event when quiet and never forward a gap', async t => {
  const s = open(t);
  let publish, releases = 0;
  subscriberFactory = async (_, send) => { publish = send; return { close: () => releases++ }; };
  scriptedEvents = [delta(1)];
  await s.start();
  publish(delta(1));
  publish({ ...delta(2), runId: 'other' });
  await s.tick(20_000);
  publish(delta(2));
  await s.tick(5_000);
  assert.deepEqual(s.seqs(), [1, 2]);
  assert.equal(s.read.mock.callCount(), 1);
  publish(delta(4));
  assert.deepEqual(s.seqs(), [1, 2]);
  scriptedEvents.push(delta(2), delta(3), delta(4));
  await s.tick(2_000);
  publish(delta(4));
  assert.deepEqual(s.seqs(), [1, 2, 3, 4]);
  scriptedEvents.push(status(5, 'done'));
  await s.tick(25_000);
  assert.deepEqual(s.seqs(), [1, 2, 3, 4, 5]);
  assert.equal(releases, 1);
  await s.tick(75_000);
  assert.equal(s.read.mock.callCount(), 3);
});

test('loss of ownership closes a stream before any more durable data is requested', async t => {
  const s = open(t);
  scriptedEvents = [delta(1)];
  await s.start();
  ownedRun = { ...ownedRun, userId: 'u-2' };
  scriptedEvents.push(status(2, 'done'));
  await s.tick(2_000);
  await s.tick(75_000);
  assert.deepEqual(s.seqs(), [1]);
  assert.equal(s.read.mock.callCount(), 1);
  assert.equal(s.res.writableEnded, true);
});

test('disconnect during subscription releases the late handle before reading any events', async t => {
  const s = open(t);
  const started = Promise.withResolvers(), ready = Promise.withResolvers();
  let releases = 0;
  subscriberFactory = async () => { started.resolve(); await ready.promise; return { close: () => releases++ }; };
  const opening = s.start();
  await started.promise;
  s.req.emit('close');
  ready.resolve();
  await opening;
  await s.tick(75_000);
  assert.equal(s.read.mock.callCount(), 0);
  assert.equal(releases, 1);
  assert.deepEqual(s.events, []);
});

test('one pending poll blocks other polls and a disconnect suppresses its late response', async t => {
  const s = open(t);
  await s.start();
  const late = Promise.withResolvers();
  s.read.mock.mockImplementationOnce(() => late.promise);
  await s.tick(2_000);
  await s.tick(4_000);
  assert.equal(s.read.mock.callCount(), 2);
  s.res.emit('close');
  late.resolve([status(1, 'done')]);
  await s.tick(75_000);
  assert.deepEqual(s.events, []);
  assert.equal(s.read.mock.callCount(), 2);
});

test('SSE replay honors the header cursor and keeps the query cursor authoritative', async () => {
  ownedRun = { id: 'run-1', userId: 'u-1', status: 'done' };
  scriptedEvents = [delta(1), delta(2), status(3, 'done')];
  const stream = suffix => request(app()).get('/api/codex/runs/run-1/stream' + suffix).set('Last-Event-ID', '2');
  const resumed = await stream('');
  assert.equal(resumed.status, 200);
  assert.doesNotMatch(resumed.text, /Step [12]/);
  assert.match(resumed.text, /"status":"done"/);
  const explicit = await stream('?afterSeq=1');
  assert.doesNotMatch(explicit.text, /Step 1/);
  assert.match(explicit.text, /Step 2/);
});

test('a completed run spanning multiple bounded pages reaches its last sequence exactly once', async t => {
  const s = open(t);
  ownedRun.status = 'done';
  scriptedEvents = [...Array.from({ length: 2001 }, (_, i) => delta(i + 1)), status(2002, 'done')];
  await s.start();
  await s.tick(1);
  await s.tick(1);
  assert.equal(s.res.writableEnded, true);
  assert.deepEqual(s.seqs(), scriptedEvents.map(e => e.seq));
  assert.deepEqual(s.read.mock.calls.map(c => c.arguments[1].afterSeq), [0, 1000, 2000]);
});

test('an unresolved gap has a finite retry budget and never emits the future result', async t => {
  const s = open(t);
  let publish, releases = 0;
  subscriberFactory = async (_, send) => { publish = send; return { close: () => releases++ }; };
  await s.start();
  publish(status(8, 'done'));
  for (let i = 0; i < 3; i++) await s.tick(250);
  assert.equal(s.res.writableEnded, true);
  await s.tick(75_000);
  assert.equal(releases, 1);
  assert.equal(s.read.mock.callCount(), 4);
  assert.deepEqual(s.events, []);
});

test('an expiring session releases Redis and a late event cannot start a poll', async t => {
  const s = open(t);
  let publish, releases = 0;
  subscriberFactory = async (_, send) => { publish = send; return { close: () => releases++ }; };
  s.req.userSession = { id: 'synthetic', expiresAt: new Date(Date.now() + 1500) };
  await s.start();
  await s.tick(1499);
  assert.equal(releases, 0);
  await s.tick(1);
  publish(delta(1));
  await s.tick(75_000);
  assert.equal(releases, 1);
  assert.equal(s.res.writableEnded, true);
  assert.equal(s.read.mock.callCount(), 1);
  assert.deepEqual(s.events, []);
});

function slowOnce(s) {
  const write = s.res.write;
  let slow = true;
  s.res.write = line => {
    write(line);
    if (slow) { slow = false; return false; }
    // A writer without a boolean return must not block further delivery.
  };
}

test('replay pauses within a page on write(false) and resumes after the accepted frame', async t => {
  const s = open(t, { afterSeq: '1' });
  slowOnce(s);
  let publish, releases = 0;
  subscriberFactory = async (_, send) => { publish = send; return { close: () => releases++ }; };
  scriptedEvents = [...Array.from({ length: 1001 }, (_, i) => delta(i + 1)), status(1002, 'done')];
  const opening = s.start();
  await flush();
  assert.equal(s.events.length, 1);
  assert.deepEqual(s.seqs(), [2]);
  publish(status(1002, 'done'));
  await s.tick(1_000);
  assert.equal(s.read.mock.callCount(), 1);
  assert.equal(s.res.listenerCount('drain'), 1);
  s.res.emit('drain');
  await opening;
  await s.tick(1);
  assert.deepEqual(s.read.mock.calls.map(call => call.arguments[1].afterSeq), [1, 1001]);
  assert.deepEqual(s.seqs(), scriptedEvents.slice(1).map(event => event.seq));
  assert.equal(s.res.listenerCount('drain'), 0);
  assert.equal(s.res.writableEnded, true);
  assert.equal(releases, 1);
});

test('a blocked live writer remembers a high-water mark only and reconciles on drain', async t => {
  const s = open(t);
  slowOnce(s);
  let publish;
  subscriberFactory = async (_, emit) => { publish = emit; return { close() {} }; };
  await s.start();
  scriptedEvents = [delta(1), delta(2), status(3, 'done')];
  publish(delta(1));
  publish(status(3, 'done'));
  publish(delta(2));
  await s.tick(1_000);
  assert.deepEqual(s.seqs(), [1]);
  assert.equal(s.read.mock.callCount(), 1);
  s.res.emit('drain');
  await flush();
  await s.tick(1);
  assert.deepEqual(s.seqs(), [1, 2, 3]);
  assert.deepEqual(s.read.mock.calls.map(call => call.arguments[1].afterSeq), [0, 1]);
  assert.equal(s.res.writableEnded, true);
});

test('no drain closes the transport within a bounded wait and a late drain never restarts replay', async t => {
  const s = open(t);
  slowOnce(s);
  let releases = 0;
  subscriberFactory = async () => ({ close: () => releases++ });
  s.res.destroy = () => { s.res.destroyed = true; s.res.emit('close'); };
  scriptedEvents = [delta(1), delta(2)];
  const opening = s.start();
  await flush();
  await s.tick(5_000);
  assert.equal(s.res.destroyed, true);
  assert.equal(s.res.listenerCount('drain'), 0);
  await opening;
  s.res.emit('drain');
  await s.tick(75_000);
  assert.deepEqual(s.seqs(), [1]);
  assert.equal(s.read.mock.callCount(), 1);
  assert.equal(releases, 1);
});

test('a disconnect releases a pending drain without consuming the rest of a replay page', async t => {
  const s = open(t);
  slowOnce(s);
  scriptedEvents = [delta(1), delta(2)];
  const opening = s.start();
  await flush();
  s.req.emit('close');
  await opening;
  s.res.emit('drain');
  await s.tick(75_000);
  assert.deepEqual(s.seqs(), [1]);
  assert.equal(s.res.listenerCount('drain'), 0);
  assert.equal(s.read.mock.callCount(), 1);
});

test('a terminal frame accepted under pressure drains once before graceful close', async t => {
  const s = open(t);
  slowOnce(s);
  scriptedEvents = [status(1, 'done')];
  const opening = s.start();
  await flush();
  assert.equal(s.res.writableEnded, false);
  s.res.emit('drain');
  await opening;
  assert.deepEqual(s.seqs(), [1]);
  assert.equal(s.res.writableEnded, true);
  assert.equal(s.read.mock.callCount(), 1);
});

test('the HTTP writer drains an oversized frame before writing a terminal event', async () => {
  ownedRun = { id: 'run-1', userId: 'u-1', status: 'done' };
  let exceeded = false, overlapped = false;
  const app = express().use((_req, res, next) => {
    scriptedEvents = [
      { ...delta(1), data: { text: 'x'.repeat(res.writableHighWaterMark + 1) } },
      status(2, 'done'),
    ];
    const write = res.write.bind(res);
    res.write = (...args) => {
      if (res.writableNeedDrain) overlapped = true;
      const ok = write(...args);
      if (ok === false) exceeded = true;
      return ok;
    };
    next();
  }).use('/api/codex', codexRoutes);
  const response = await request(app).get('/api/codex/runs/run-1/stream').timeout(5000);
  assert.equal(response.status, 200);
  assert.equal(exceeded, true);
  assert.equal(overlapped, false);
  assert.deepEqual(response.text.trim().split('\n\n').map(line => JSON.parse(line.slice(6))), scriptedEvents);
});

test('slow drains bound the lifetime of a page even when every individual write drains on time', async t => {
  const s = open(t);
  subscriberFactory = async () => ({ close() {} });
  const write = s.res.write;
  s.res.write = line => { write(line); return false; };
  scriptedEvents = Array.from({ length: 20 }, (_, i) => delta(i + 1));
  const opening = s.start();
  await flush();
  for (let i = 0; i < 7; i++) {
    assert.equal(s.res.listenerCount('drain'), 1);
    await s.tick(4000);
    if (i === 6) ownedRun = null;
    s.res.emit('drain');
    await flush();
  }
  await opening;
  await s.tick(1);
  assert.equal(s.res.writableEnded, true);
  assert.equal(s.read.mock.callCount(), 1);
  assert.deepEqual(s.seqs(), [1, 2, 3, 4, 5, 6, 7]);
});

test('a blocked heartbeat prevents live delivery until a drain or timeout', async t => {
  const s = open(t);
  slowOnce(s);
  let publish;
  subscriberFactory = async (_, send) => { publish = send; return { close() {} }; };
  await s.start();
  await s.tick(25_000);
  assert.equal(s.events[0].type, 'heartbeat');
  publish(delta(1));
  assert.deepEqual(s.seqs(), []);
  await s.tick(5_000);
  assert.equal(s.res.writableEnded, true);
  assert.equal(s.res.listenerCount('drain'), 0);
  assert.equal(s.read.mock.callCount(), 2);
});

test('a replay-only stream bounds idle polling and closes for an authenticated reconnect', async t => {
  const s = open(t);
  await s.start();
  for (let i = 0; i < 30; i++) await s.tick(2_000);
  assert.equal(s.res.writableEnded, true);
  const calls = s.read.mock.callCount();
  assert.ok(calls <= 31);
  assert.deepEqual(s.seqs(), []);
  await s.tick(75_000);
  assert.equal(s.read.mock.callCount(), calls);
});

test('a stalled or failed replay is closed once with no more queries', async t => {
  const s = open(t);
  let releases = 0;
  subscriberFactory = async () => ({ close: async () => { releases++; throw new Error('connection ended'); } });
  const pending = Promise.withResolvers();
  s.read.mock.mockImplementationOnce(() => pending.promise);
  const opening = s.start();
  await flush();
  await s.tick(25_000);
  assert.equal(releases, 1);
  assert.equal(s.res.writableEnded, true);
  pending.reject(new Error('unavailable'));
  await opening;
  await s.tick(75_000);
  assert.equal(releases, 1);
  assert.equal(s.read.mock.callCount(), 1);
  assert.deepEqual(s.events, []);
});

test('an error writing replay frames releases the subscriber even if ending the response also fails', async t => {
  const s = open(t);
  let releases = 0;
  subscriberFactory = async () => ({ close: () => releases++ });
  scriptedEvents = [delta(1)];
  s.res.write = s.res.end = () => { throw new Error('transport closed'); };
  await s.start();
  await s.tick(75_000);
  assert.equal(releases, 1);
  assert.equal(s.read.mock.callCount(), 1);
  assert.deepEqual(s.events, []);
});
