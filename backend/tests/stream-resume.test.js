/**
 * stream-resume — covers the SSE resumption token store used by
 * /api/ai/generate. Exercises parse, open/append/complete/fail, replay
 * behaviour, and graceful fallback when no Redis is configured.
 */

'use strict';

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const streamResume = require('../src/services/ai/stream-resume');
const NOOP_REDIS = {
  async get() { return null; },
  async set() { return 'OK'; },
  async del() { return 0; },
};

beforeEach(() => {
  streamResume._resetForTests();
  streamResume._setInjectedRedis(NOOP_REDIS);
});

describe('parseLastEventId', () => {
  test('parses streamId:position', () => {
    const out = streamResume.parseLastEventId('abc-123:7');
    assert.deepEqual(out, { streamId: 'abc-123', position: 7 });
  });
  test('treats bare streamId as position 0', () => {
    assert.deepEqual(streamResume.parseLastEventId('abc-123'), { streamId: 'abc-123', position: 0 });
  });
  test('returns null on garbage', () => {
    assert.equal(streamResume.parseLastEventId(''), null);
    assert.equal(streamResume.parseLastEventId(null), null);
    assert.equal(streamResume.parseLastEventId(':5'), null);
    assert.equal(streamResume.parseLastEventId('abc:-1'), null);
    assert.equal(streamResume.parseLastEventId('abc:notanumber'), null);
  });
});

describe('generateStreamId', () => {
  test('returns a string distinct per call', () => {
    const a = streamResume.generateStreamId();
    const b = streamResume.generateStreamId();
    assert.equal(typeof a, 'string');
    assert.ok(a.length > 8);
    assert.notEqual(a, b);
  });
});

describe('open / append / load (memory fallback)', () => {
  test('uses a bounded configurable lease that active owners can renew indefinitely', () => {
    assert.ok(streamResume.DEFAULT_TTL_SECONDS >= 5 * 60);
    assert.ok(streamResume.DEFAULT_TTL_SECONDS <= 60 * 60);
  });

  test('open without streamId mints a new session', async () => {
    const session = await streamResume.open({});
    assert.ok(session.streamId);
    assert.equal(session.isResume, false);
    assert.deepEqual(session.record.chunks, []);
  });

  test('append grows the chunk list and load returns it', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.append(streamId, 'hello ');
    await streamResume.append(streamId, 'world');
    const record = await streamResume.load(streamId);
    assert.deepEqual(record.chunks, ['hello ', 'world']);
  });

  test('open with known streamId resumes the existing record', async () => {
    const first = await streamResume.open({});
    await streamResume.append(first.streamId, 'partial');
    const second = await streamResume.open({ streamId: first.streamId });
    assert.equal(second.isResume, true);
    assert.deepEqual(second.record.chunks, ['partial']);
  });

  test('read-only replay is granted at creation, never by a follower or append, and reads cannot renew it', async () => {
    let now = 0;
    streamResume._setNowForTests(() => now);
    const context = '2026-01-01T00:00:00.000Z';
    const legacy = await streamResume.open({ streamId: 'legacy' });
    const attempt = await streamResume.open({ streamId: legacy.streamId, getReplayCreatedAt: context });
    assert.equal(attempt.isResume, true);
    assert.equal(attempt.record.getReplayCreatedAt, undefined);
    const owner = await streamResume.open({ streamId: 'personal', ttlSeconds: 10, getReplayCreatedAt: context });
    assert.equal(owner.record.getReplayCreatedAt, context);
    const follower = await streamResume.open({ streamId: owner.streamId, getReplayCreatedAt: 'new' });
    assert.equal(follower.record.getReplayCreatedAt, context);
    now = 9_999;
    assert.equal((await streamResume.openExisting({ streamId: owner.streamId })).record.getReplayCreatedAt, context);
    now += 2;
    assert.equal((await streamResume.openExisting({ streamId: owner.streamId })).found, false);
    await streamResume.append(owner.streamId, 'later');
    assert.equal((await streamResume.load(owner.streamId)).getReplayCreatedAt, undefined);
  });

  test('openExisting does not create a missing explicit resume record', async () => {
    const result = await streamResume.openExisting({ streamId: 'expired-cursor' });
    assert.equal(result.isResume, true);
    assert.equal(result.found, false);
    assert.equal(result.record, null);
    assert.equal(result.storeError, false);
    assert.equal(await streamResume.load('expired-cursor'), null);
  });

  test('complete marks the record terminal', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.append(streamId, 'x');
    await streamResume.complete(streamId);
    const record = await streamResume.load(streamId);
    assert.equal(record.complete, true);
  });

  test('fail stores an error string', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.fail(streamId, 'upstream_timeout');
    const record = await streamResume.load(streamId);
    assert.equal(record.error, 'upstream_timeout');
  });

  test('resumes preserve public failure codes without trusting arbitrary labels or retry hints', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.fail(streamId, 'context unavailable', { code: 'E_CONTEXT_UNAVAILABLE', retryable: true });
    const record = await streamResume.load(streamId);
    assert.equal(record.errorCode, 'E_CONTEXT_UNAVAILABLE');
    assert.equal(record.retryable, undefined);
    await streamResume.fail(streamId, 'failed again', { code: 'private cause' });
    assert.equal((await streamResume.load(streamId)).errorCode, undefined);
  });

  test('destroy removes the record', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.destroy(streamId);
    assert.equal(await streamResume.load(streamId), null);
  });

  test('append after complete does not grow chunks', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.append(streamId, 'a');
    await streamResume.complete(streamId);
    await streamResume.append(streamId, 'b');
    const record = await streamResume.load(streamId);
    assert.deepEqual(record.chunks, ['a']);
  });

  test('append ignores empty / non-string payloads', async () => {
    const { streamId } = await streamResume.open({});
    await streamResume.append(streamId, '');
    await streamResume.append(streamId, null);
    await streamResume.append(streamId, undefined);
    const record = await streamResume.load(streamId);
    assert.deepEqual(record.chunks, []);
  });

  test('touch keeps a silent detached owner reconnectable past the old five-minute TTL', async () => {
    let now = 0;
    streamResume._setNowForTests(() => now);
    const session = await streamResume.open({ streamId: 'silent-owner', ttlSeconds: 300 });

    now = 290_000;
    assert.equal(await streamResume.touch(session.streamId), true);
    now = 310_000; // past the original five-minute expiry

    const resumed = await streamResume.openExisting({ streamId: session.streamId });
    assert.equal(resumed.found, true);
    assert.equal(resumed.record.complete, false);
  });

  test('terminal records still expire after the bounded default lease', async () => {
    let now = 0;
    streamResume._setNowForTests(() => now);
    const session = await streamResume.open({ streamId: 'terminal-owner' });
    await streamResume.complete(session.streamId);

    now = (streamResume.DEFAULT_TTL_SECONDS * 1000) + 1;
    assert.equal(await streamResume.load(session.streamId), null);
  });
});

describe('injected redis backend', () => {
  test('GET marker survives serialized append, touch, Stop, failure and restart without a second write on read', async () => {
    for (const state of ['complete', 'failure', 'stopped']) {
      const context = '2026-01-01T00:00:00.000Z';
      let raw;
      let writes = 0;
      const fake = { get: async () => raw, set: async (_, value) => { writes++; raw = value; } };
      streamResume._setInjectedRedis(fake);
      const { streamId } = await streamResume.open({ getReplayCreatedAt: context });
      assert.equal(JSON.parse(raw).getReplayCreatedAt, context);
      await streamResume.append(streamId, 'A');
      await streamResume.touch(streamId);
      if (state === 'failure') await streamResume.fail(streamId, 'unavailable');
      else await streamResume.complete(streamId, { stoppedByUser: state === 'stopped' });
      streamResume._resetForTests();
      streamResume._setInjectedRedis(fake);
      const before = writes;
      const { record } = await streamResume.openExisting({ streamId });
      assert.equal(record.getReplayCreatedAt, context);
      assert.equal(record.complete, state !== 'failure');
      assert.equal(!!record.stoppedByUser, state === 'stopped');
      assert.equal(writes, before);
    }
  });

  test('only a verified terminal count can certify an exact-cap replay after eviction', async () => {
    const cap = streamResume.DEFAULT_MAX_CHUNKS;
    const chunks = Array(cap).fill('x');
    assert.equal(streamResume.isReplayDegraded({ chunks, complete: true }), true);
    assert.equal(streamResume.isReplayDegraded({ chunks: ['legacy'], complete: true }), false);
    let raw = JSON.stringify({ chunks: chunks.slice(1), complete: false });
    const fake = { get: async () => raw, set: async (_, data) => { raw = data; } };
    streamResume._setInjectedRedis(fake);
    const id = 'exact-boundary';
    await streamResume.append(id, 'final', { position: cap });
    await streamResume.complete(id, { expectedChunks: cap });
    streamResume._resetForTests();
    streamResume._setInjectedRedis(fake);
    const { record } = await streamResume.openExisting({ streamId: id });
    assert.equal(record.completedChunks, cap);
    assert.equal(record.chunks.at(-1), 'final');
    assert.equal(streamResume.isReplayDegraded(record), false);
    assert.equal(streamResume.isReplayDegraded({ ...record, chunks: record.chunks.slice(1) }), true);
    assert.equal(streamResume.isReplayDegraded({ chunks: ['first', null], completedChunks: 2, complete: true }), true);
    assert.equal(streamResume.isReplayDegraded(record, { resumeDegraded: true }), true);
  });

  test('a failed Redis append can recover when the owner commits every local frame together', async () => {
    let raw;
    const fake = {
      get: async () => raw,
      set: async (_, data) => {
        if (!JSON.parse(data).complete) throw new Error('offline');
        raw = data;
      },
    };
    streamResume._setInjectedRedis(fake);
    const id = 'retained-owner';
    await streamResume.append(id, 'before', { position: 1 });
    await streamResume.append(id, 'after', { position: 2, replace: true });
    await streamResume.complete(id, { expectedChunks: 2 });
    const record = JSON.parse(raw);
    assert.equal(streamResume.isReplayDegraded(record), false);
    assert.equal(record.complete, true);
    assert.deepEqual(record.chunks, ['', 'after']);
  });

  test('the owner repeats a lost degradation marker at completion, even after losing its local cache', async () => {
    const id = 'lost-warning';
    let raw = JSON.stringify({ chunks: ['discarded'], complete: false });
    let failNext = true;
    const fake = {
      get: async () => raw,
      set: async (_, data) => {
        if (failNext) { failNext = false; throw new Error('offline'); }
        raw = data;
      },
    };
    streamResume._setInjectedRedis(fake);
    await streamResume.markDegraded(id);
    assert.equal(streamResume.isReplayDegraded(await streamResume.load(id)), true);
    assert.equal(JSON.parse(raw).complete, false);
    streamResume._resetForTests();
    streamResume._setInjectedRedis(fake);
    await streamResume.complete(id, { expectedChunks: 1, resumeDegraded: true });
    await streamResume.complete(id, { expectedChunks: 0 });
    const record = JSON.parse(raw);
    assert.equal(streamResume.isReplayDegraded(record), true);
    assert.equal(record.complete, false);
    assert.equal(record.error, 'stream_resume_degraded');
    assert.doesNotMatch(raw, /discarded/);
  });

  for (const lost of ['middle', 'last']) {
    test(`a lost ${lost} write never shifts later positions or certifies a prefix`, async () => {
      const id = 'missing-chunk';
      let raw = JSON.stringify({ chunks: ['old'], complete: false });
      let failNext = true;
      const fake = {
        get: async () => raw,
        set: async (_, data) => {
          if (failNext) { failNext = false; throw new Error('offline'); }
          raw = data;
        },
      };
      streamResume._setInjectedRedis(fake);
      await streamResume.append(id, 'correction', { position: 2, replace: true });
      streamResume._resetForTests();
      streamResume._setInjectedRedis(fake);
      if (lost === 'middle') {
        await streamResume.append(id, 'suffix', { position: 3 });
        assert.equal(streamResume.isReplayDegraded(JSON.parse(raw)), true);
      }
      await streamResume.complete(id, { expectedChunks: lost === 'middle' ? 3 : 2 });
      const record = JSON.parse(raw);
      assert.equal(streamResume.isReplayDegraded(record), true);
      assert.equal(record.complete, false);
      assert.deepEqual(record.chunks, []);
    });
  }

  test('uses injected client for get/set/del', async () => {
    const calls = [];
    const fake = {
      store: new Map(),
      async get(k) { calls.push(['get', k]); return this.store.get(k) || null; },
      async set(k, v, _ex, _ttl) { calls.push(['set', k, v]); this.store.set(k, v); return 'OK'; },
      async del(k) { calls.push(['del', k]); this.store.delete(k); return 1; },
    };
    streamResume._setInjectedRedis(fake);

    const session = await streamResume.open({});
    await streamResume.append(session.streamId, 'chunk-1');
    await streamResume.complete(session.streamId);

    // Should have set keys with the sira:sse-resume: prefix
    assert.ok(calls.some(c => c[0] === 'set' && c[1].startsWith('sira:sse-resume:')));
    const stored = await streamResume.load(session.streamId);
    assert.equal(stored.complete, true);
    assert.deepEqual(stored.chunks, ['chunk-1']);
  });

  test('pending writes and two replacements preserve IDs and erase obsolete text in the serialized record', async () => {
    let raw;
    const fake = { get: async () => raw, set: async (_key, data) => { raw = data; } };
    streamResume._setInjectedRedis(fake);
    const { streamId } = await streamResume.open({});
    const positions = await Promise.all([
      streamResume.append(streamId, 'Old'),
      streamResume.append(streamId, ' alternative', { replace: true }),
      streamResume.append(streamId, '', { replace: true }),
      streamResume.append(streamId, 'discard'),
      streamResume.append(streamId, 'Final', { replace: true }),
      streamResume.append(streamId, ' result.'),
      streamResume.complete(streamId),
    ]);
    assert.deepEqual(positions.slice(0, 6), [1, 2, 3, 4, 5, 6]);
    assert.doesNotMatch(raw, /Old|alternative|discard/);
    streamResume._resetForTests();
    streamResume._setInjectedRedis(fake);
    const { record } = await streamResume.openExisting({ streamId });
    assert.equal(record.complete, true);
    assert.equal(record.replaceAt, 5);
    assert.deepEqual(record.chunks, ['', '', '', '', 'Final', ' result.']);
  });

  test('redis errors do not break the request path', async () => {
    const flaky = {
      async get() { throw new Error('boom'); },
      async set() { throw new Error('boom'); },
      async del() { throw new Error('boom'); },
    };
    streamResume._setInjectedRedis(flaky);
    // Should still operate via memory store
    const session = await streamResume.open({});
    const pos = await streamResume.append(session.streamId, 'hi');
    assert.equal(pos, 1);
    const record = await streamResume.load(session.streamId);
    assert.deepEqual(record.chunks, ['hi']);
  });

  test('openExisting reports Redis failure without creating or dispatching a session', async () => {
    const calls = [];
    const flaky = {
      async get() { calls.push('get'); throw new Error('redis unavailable'); },
      async set() { calls.push('set'); throw new Error('redis unavailable'); },
      async del() { calls.push('del'); throw new Error('redis unavailable'); },
    };
    streamResume._setInjectedRedis(flaky);

    const result = await streamResume.openExisting({ streamId: 'valid-owned-cursor' });
    assert.equal(result.found, false);
    assert.equal(result.record, null);
    assert.equal(result.storeError, true);
    assert.deepEqual(calls, ['get']);
  });

  test('memory-first lookup preserves the local tail while Redis is stale', async () => {
    const key = 'sira:sse-resume:owner-stream';
    const fake = {
      store: new Map(),
      async get(k) { return this.store.get(k) || null; },
      async set(k, value) { this.store.set(k, value); return 'OK'; },
      async del(k) { this.store.delete(k); return 1; },
    };
    streamResume._setInjectedRedis(fake);
    const owner = await streamResume.open({ streamId: 'owner-stream' });
    await streamResume.append(owner.streamId, 'durable-prefix');
    fake.store.set(key, JSON.stringify({
      chunks: ['durable-prefix'],
      complete: false,
      error: null,
    }));

    let releaseRedisWrite;
    const redisWriteGate = new Promise(resolve => { releaseRedisWrite = resolve; });
    fake.set = async (k, value) => {
      await redisWriteGate;
      fake.store.set(k, value);
      return 'OK';
    };

    const pendingAppend = streamResume.append(owner.streamId, 'local-tail');
    await new Promise(resolve => setImmediate(resolve));
    const reopened = await streamResume.open({ streamId: owner.streamId });
    assert.equal(reopened.isResume, true);
    assert.deepEqual(reopened.record.chunks, ['durable-prefix', 'local-tail']);
    const resumed = await streamResume.openExisting({ streamId: owner.streamId });
    assert.equal(resumed.found, true);
    assert.deepEqual(resumed.record.chunks, ['durable-prefix', 'local-tail']);

    releaseRedisWrite();
    await pendingAppend;
  });
});
