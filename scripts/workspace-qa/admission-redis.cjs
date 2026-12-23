'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, redis } = require('./private-store.cjs');
const { createApp } = load('./tests/helpers/limiter-app');
const { createRateLimitStore } = load('./src/middleware/rate-limit-store');

test('two HTTP stacks share a bounded stop budget without sharing it with another identity or activity', { timeout: 20_000 }, async t => {
  const connect = await redis(t);
  const clients = [connect(), connect()];
  try {
    await Promise.all(clients.map(client => client.ping()));
    const servers = clients.map(client => createApp({
      api: 2, expensive: 5,
      // Synthetic keys only. The browser-facing app obtains its key from
      // verified JWT claims or the remote IP, never from this test header.
      keyGenerator: req => 'fixture-' + req.get('x-test-owner'),
      storeFor(bucket) {
        const options = { redis: client, prefix: 'qa:' + bucket + ':', commandTimeoutMs: 3000 };
        const result = createRateLimitStore({ RATE_LIMIT_STORE: 'redis', REDIS_URL: 'private-socket' }, options);
        assert.equal(result.mode, 'redis');
        return result.store;
      },
    }));
    const send = (i, verb, path, user = 'a') => servers[i % 2][verb](path).set('x-test-owner', user);
    for (let i = 0; i < 5; i++) assert.equal((await send(i, 'post', '/api/agent/task')).status, 200);
    assert.equal((await send(1, 'post', '/api/ai/generate')).status, 429);
    assert.equal((await send(1, 'get', '/api/agent/task/id')).status, 200);
    assert.equal((await send(0, 'get', '/api/chats')).status, 200);
    assert.equal((await send(0, 'get', '/api/chats')).status, 429);

    const paths = ['/api/agent/task/id/cancel', '/api/ai/stop-stream', '/api/codex/runs/run/cancel'];
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => send(i, 'post', paths[i % paths.length])));
    const allowed = results.filter(r => r.status === 200);
    assert.deepEqual(allowed.map(r => Number(r.headers['ratelimit-remaining'])).sort(), [0, 1, 2, 3, 4]);
    assert.equal(results.filter(r => r.status === 429 && Number(r.headers['retry-after']) > 0).length, 7);
    const second = await send(1, 'post', paths[1], 'b');
    assert.equal(second.status, 200);
    assert.equal(second.headers['ratelimit-remaining'], '4');
    assert.equal((await send(0, 'post', paths[2], 'b')).headers['ratelimit-remaining'], '3');
    assert.equal((await send(0, 'post', paths[2], 'a')).status, 429);
    const counters = await clients[0].mget('qa:expensive:fixture-a', 'qa:api:fixture-a',
      'qa:run-control:fixture-a', 'qa:run-control:fixture-b');
    assert.deepEqual(counters, ['6', '3', '13', '2']);
    assert.ok(await clients[0].pttl('qa:run-control:fixture-a') > 0);

    // The next stack to receive a document request can see the other
    // stack's last admission. A busy editor cannot spend a stop token.
    for (const [i, endpoint] of [
      '/api/ai/document-edit', '/api/doc/generate', '/api/agent/task', '/api/ai/generate', '/api/docs/jobs',
    ].entries()) assert.equal((await send(i, 'post', endpoint, 'c')).status, 200);
    assert.equal((await send(1, 'post', '/api/ai/document-edit', 'c')).status, 429);
    assert.equal((await send(0, 'get', '/api/doc/receipt?key=synthetic', 'c')).status, 200);
    assert.equal((await send(1, 'get', '/api/docs/jobs/job-1/events', 'c')).status, 200);
    assert.equal((await send(0, 'get', '/api/docs/jobs/job-1', 'c')).status, 429);
    const stops = await Promise.all(Array.from({ length: 9 },
      (_, i) => send(i, 'post', '/api/docs/jobs/job-1/cancel', 'c')));
    assert.equal(stops.filter(r => r.status === 200).length, 5);
    assert.equal(stops.filter(r => r.status === 429).length, 4);
    assert.deepEqual(await clients[1].mget('qa:expensive:fixture-c', 'qa:api:fixture-c',
      'qa:run-control:fixture-c', 'qa:run-control:fixture-b'), ['6', '3', '9', '2']);
  } finally {
    for (const client of clients) client.disconnect();
  }
});
