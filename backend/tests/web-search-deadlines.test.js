'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { setImmediate: turn } = require('node:timers/promises');

// The built-in multi-step adapters capture node-fetch when they load.
const fetchPath = require.resolve('node-fetch');
const previous = require.cache[fetchPath];
const network = { fetch: async () => { throw new Error('unexpected fetch'); } };
require.cache[fetchPath] = { id: fetchPath, filename: fetchPath, loaded: true, exports: (...args) => network.fetch(...args) };
const { searchFreshContext } = require('../src/orchestration/web-search-tools');
const aggregate = require('../src/services/agents/web-search');
const fast = require('../src/services/agents/web-search/fast-search');
const { runWithTimeout } = require('../src/services/agents/web-search/provider-deadline');
if (previous) require.cache[fetchPath] = previous;
else delete require.cache[fetchPath];

const query = 'bosque sintético';
const hit = { title: query, url: 'https://docs.example.org/bosque', snippet: query };
const rung = (id, run) => ({ id, tier: 'premium', enabled: () => true, run });

function clock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  t.mock.method(require('../src/services/agents/audit-log'), 'audit', () => {});
  t.after(() => { aggregate.resetProviders(); aggregate.clearCache(); });
  return {
    async tick(ms) { t.mock.timers.tick(ms); await turn(); },
    clean(...signals) {
      for (const signal of signals) assert.equal(getEventListeners(signal, 'abort').length, 0);
      const removed = new Set(cleared.mock.calls.map(call => call.arguments[0]));
      for (const timer of scheduled.mock.calls) {
        assert.ok(removed.has(timer.result), 'released timer ' + timer.arguments[1]);
      }
    },
  };
}

test('an expired attempt cannot start or win when the event loop has not run its timers yet', async t => {
  const { clean } = clock(t);
  let starts = 0;
  const first = runWithTimeout(() => ++starts, 100);
  t.mock.timers.setTime(100100);
  await assert.rejects(first.promise, { name: 'TimeoutError' });
  assert.equal(starts, 0);
  const late = Promise.withResolvers();
  const second = runWithTimeout(() => late.promise, 100);
  await turn();
  t.mock.timers.setTime(100200);
  late.resolve([hit]);
  await assert.rejects(second.promise, { name: 'TimeoutError' });
  clean(first.ctrl.signal, second.ctrl.signal);
});

test('a delayed initial dispatch cannot issue a paid request after the global deadline', async t => {
  const { clean } = clock(t);
  let starts = 0;
  const answer = fast.fastSearch(query, {
    deadlineMs: 100, redis: null,
    ladder: [rung('first', () => { starts++; return [hit]; })],
  });
  // Finish the cache lookup, then advance wall time before the queued call.
  await Promise.resolve();
  t.mock.timers.setTime(100100);
  const result = await answer;
  assert.equal(starts, 0);
  assert.equal(result.attempts[0].error, 'cancelled');
  clean();
});

test('a stuck response body times out before a single free fallback and cannot replace its answer', async t => {
  const { tick, clean } = clock(t);
  const body = Promise.withResolvers();
  const parent = new AbortController();
  const attempts = [];
  const answer = searchFreshContext(query, {
    env: { SEARXNG_URL: 'https://search.example.org' }, signal: parent.signal,
    fetchImpl: async (_, { signal }) => {
      attempts.push(signal);
      return { ok: true, json: () => body.promise };
    },
    freeSearch: { searchMany: async (_, { signal }) => {
      attempts.push(signal);
      return { results: [hit], provider: 'example' };
    } },
  });
  await turn();
  await tick(2499);
  assert.equal(attempts.length, 1);
  await tick(1);
  const result = await answer;
  assert.deepEqual(result.errors, [{ provider: 'searxng', message: 'timeout after 2500ms' }]);
  assert.equal(attempts[0].reason.name, 'TimeoutError');
  assert.equal(attempts[1].aborted, false);
  assert.equal(parent.signal.aborted, false);
  clean(parent.signal, ...attempts);
  body.resolve({ results: [{ ...hit, title: 'late' }] });
  await tick(6000);
  assert.equal(attempts.length, 2);
  assert.equal(result.provider, 'free:example');
  assert.equal(result.results[0].title, query);
});

test('sequential attempts share 6 seconds and never start the next provider after expiry', async t => {
  const { tick, clean } = clock(t);
  const calls = [];
  const answer = searchFreshContext(query, {
    env: { TAVILY_API_KEY: 'fixture', EXA_API_KEY: 'fixture', FIRECRAWL_API_KEY: 'fixture',
      SEARXNG_URL: 'https://search.example.org' },
    fetchImpl: (_, { signal }) => { calls.push(signal); return new Promise(() => {}); },
    freeSearch: { search: () => { calls.push('free'); return { results: [] }; } },
  });
  await turn();
  await tick(2500);
  await tick(2500);
  await tick(999);
  assert.deepEqual(calls.map(signal => signal.aborted), [true, true, false]);
  await tick(1);
  const result = await answer;
  assert.equal(result.provider, 'none');
  assert.equal(result.responded, 0);
  assert.deepEqual(result.errors.map(error => error.provider), ['tavily', 'exa', 'firecrawl']);
  assert.equal(result.errors[2].message, 'timeout after 1000ms');
  assert.deepEqual(calls.map(signal => signal.aborted), [true, true, true]);
  clean(...calls);
});

for (const route of ['sequential', 'fast']) {
  test(route + ' reserves time to rank free hits when the outer deadline is closer than the provider timeout', async t => {
    const { tick, clean } = clock(t);
    let slow;
    aggregate.setProviders([
      { id: 'ready', search: () => [hit] },
      { id: 'stuck', search: (_, { signal }) => { slow = signal; return new Promise(() => {}); } },
    ]);
    const answer = route === 'sequential'
      ? searchFreshContext(query, {
        env: { TAVILY_API_KEY: 'fixture', EXA_API_KEY: 'fixture' },
        fetchImpl: () => new Promise(() => {}),
      })
      : fast.fastSearch(query, { aggregateOnly: true, redis: null, deadlineMs: 1000 });
    await turn();
    if (route === 'sequential') {
      await tick(2500);
      await tick(2500);
    }
    await tick(899);
    assert.equal(slow.aborted, false);
    await tick(1);
    const result = await answer;
    assert.equal(result.results[0].title, query);
    assert.equal(result.provider, route === 'sequential' ? 'free:aggregate:1' : 'aggregate:1');
    assert.equal(slow.reason.name, 'TimeoutError');
    clean(slow);
  });
}

for (const id of ['duckduckgo', 'pubmed', 'scielo']) {
  test(id + ' never makes its second request after a cancelled first response arrives', async t => {
    const provider = require('../src/services/agents/web-search/providers/' + id);
    const parent = new AbortController();
    const late = Promise.withResolvers();
    const fetch = t.mock.method(network, 'fetch', () => late.promise);
    const answer = provider.search('10.1234/fixture', { signal: parent.signal });
    assert.equal(fetch.mock.callCount(), 1);
    parent.abort();
    late.resolve({ ok: true, status: 200,
      text: async () => '{}', json: async () => ({ esearchresult: { idlist: ['1'] } }) });
    await assert.rejects(answer, { name: 'AbortError' });
    assert.equal(fetch.mock.callCount(), 1);
  });
}

for (const route of ['sequential', 'aggregate', 'fast']) {
  test(route + ' Stop rejects without ticking time even if the provider ignores it', async t => {
    const { tick, clean } = clock(t);
    const parent = new AbortController();
    const signals = [];
    const pending = Promise.withResolvers();
    const hang = (_, { signal }) => { signals.push(signal); return pending.promise; };
    let retries = 0;
    const retry = () => { retries++; return [hit]; };
    const opts = { signal: parent.signal };
    aggregate.setProviders([{ id: 'stuck', search: hang }, { id: 'already', search: () => [hit] }]);
    const answer = {
      sequential: () => searchFreshContext(query, { ...opts, env: { SEARXNG_URL: 'https://search.example.org' },
        fetchImpl: hang, freeSearch: { search: retry } }),
      aggregate: () => aggregate.searchMany(query, { ...opts, minScore: 0 }),
      fast: () => fast.fastSearch(query, { ...opts, redis: null, ladder: [rung('slow', hang), rung('next', retry)] }),
    }[route]();
    const observed = Promise.allSettled([answer]);
    await turn();
    assert.equal(signals.length, 1);
    parent.abort(new Error('user stopped'));
    const [outcome] = await observed;
    assert.equal(outcome.reason, parent.signal.reason);
    assert.equal(signals[0].reason, parent.signal.reason);
    await turn();
    clean(parent.signal, ...signals);
    pending.reject(new Error('late failure'));
    await tick(10000);
    assert.equal(retries, 0);
    assert.equal(aggregate._manyCache.size, 0);
  });
}

test('aggregate keeps usable rows, timeout classification and ranking after waiting for all peers', async t => {
  const { tick, clean } = clock(t);
  const late = Promise.withResolvers();
  let child;
  aggregate.setProviders([
    { id: 'valid', search: () => [hit] },
    { id: 'slow', search: (_, { signal }) => { child = signal; return late.promise; } },
  ]);
  const answer = aggregate.searchMany(query, { minScore: 0, timeoutMs: 2500 });
  await turn();
  await tick(2499);
  assert.equal(child.aborted, false);
  assert.equal(aggregate._manyCache.size, 0);
  await tick(1);
  const result = await answer;
  assert.equal(child.reason.name, 'TimeoutError');
  assert.equal(result.attempts.find(row => row.id === 'slow').error, 'timeout');
  assert.deepEqual(result.providers, ['valid']);
  clean(child);
  late.resolve([{ ...hit, title: 'obsolete' }]);
  await turn();
  const cached = await aggregate.searchMany(query, { minScore: 0 });
  assert.equal(cached.cached, true);
  assert.equal(cached.results[0].title, query);
});

test('the first useful hedge retires a stuck loser and its timer at once', async t => {
  const { tick, clean } = clock(t);
  const parent = new AbortController();
  const calls = [];
  const answer = fast.fastSearch(query, {
    signal: parent.signal, redis: null, hedgeMs: 800,
    ladder: [
      rung('stuck', (_, { signal }) => { calls.push(signal); return new Promise(() => {}); }),
      rung('ready', (_, { signal }) => { calls.push(signal); return [hit]; }),
    ],
  });
  await turn();
  await tick(799);
  assert.equal(calls.length, 1);
  await tick(1);
  const result = await answer;
  assert.equal(result.provider, 'ready');
  assert.equal(result.latencyMs, 800);
  assert.deepEqual(calls.map(signal => signal.aborted), [true, false]);
  assert.equal(result.attempts.find(row => row.id === 'stuck').error, 'cancelled');
  clean(parent.signal, ...calls);
});

test('cache waits obey Stop and the global deadline without spending an attempt or user quota', async t => {
  const { tick, clean } = clock(t);
  const stalled = Promise.withResolvers();
  const parent = new AbortController();
  let reads = 0, calls = 0;
  const opts = { userId: 'example', userRpm: 1, deadlineMs: 70,
    redis: { get: () => { reads++; return stalled.promise; } },
    ladder: [rung('valid', () => { calls++; return [hit]; })] };
  const stopped = fast.fastSearch(query, { ...opts, signal: parent.signal });
  await turn();
  parent.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  clean(parent.signal);
  const timed = fast.fastSearch(query, opts);
  await turn();
  await tick(70);
  const result = await timed;
  assert.equal(result.latencyMs, 70);
  assert.deepEqual(result.attempts, []);
  assert.equal(reads, 2);
  assert.equal(calls, 0);
  clean(parent.signal);
  stalled.reject(new Error('late cache failure'));
  await turn();
  const retry = await fast.fastSearch(query, { ...opts, redis: null });
  assert.equal(retry.provider, 'valid');
  assert.equal(calls, 1);
});

test('the fast deadline includes a cache miss and leaves only the remaining time to providers', async t => {
  const { tick, clean } = clock(t);
  const cache = Promise.withResolvers();
  let child;
  const answer = fast.fastSearch(query, {
    deadlineMs: 180, redis: { get: () => cache.promise },
    ladder: [rung('stuck', (_, { signal }) => { child = signal; return new Promise(() => {}); })],
  });
  await turn();
  await tick(119);
  assert.equal(child, undefined);
  await tick(1);
  assert.equal(child.aborted, false);
  await tick(60);
  const result = await answer;
  assert.equal(child.aborted, true);
  assert.equal(result.latencyMs, 180);
  assert.equal(result.attempts[0].error, 'cancelled');
  clean(child);
  cache.resolve(null);
});
