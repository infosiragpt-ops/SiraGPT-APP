'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { getEventListeners } = require('node:events');
const { setImmediate: turn, setTimeout: delay } = require('node:timers/promises');
const { createSearchFlights } = require('../src/services/agents/web-search/search-flights');
const search = require('../src/services/agents/web-search/fast-search');

// _resetForTests clears L1, not the Redis shared by CI workers. Keep the
// default cache policy (injecting opts.redis disables flight sharing).
const fixture = randomUUID();

// A real Redis miss can take multiple event-loop turns. Observe both
// provider startup and reader joins before we abort or release a flight.
// Node 22.13 (our minimum) does not yet provide TestContext.waitFor.
async function waitForFlight(tasks, starts, joins) {
  const limit = AbortSignal.timeout(2000);
  while (!limit.aborted && (tasks.length < starts || search.getMetrics().counters.sharedCalls < joins)) {
    await delay(5);
  }
  assert.equal(tasks.length, starts);
  assert.equal(search.getMetrics().counters.sharedCalls, joins);
}

function fakeProvider(t, run) {
  search._internal._resetForTests();
  const old = search.LADDER.splice(0, search.LADDER.length, { id: 'test', enabled: () => true, tier: 'free', run });
  t.after(() => {
    search.LADDER.splice(0, search.LADDER.length, ...old);
    search._internal._resetForTests();
  });
}

function hits(title = 'Atlas') {
  return [{ url: 'https://docs.example.org/atlas', title, snippet: 'energía' }];
}

test('two refreshes share the scoped provider, not a warm answer, and cancellation stays local', async t => {
  const tasks = [];
  fakeProvider(t, async (_, { signal }) => {
    const task = Promise.withResolvers();
    tasks.push({ signal, ...task });
    return task.promise;
  });
  const run = (extra = {}) => search.fastSearch('actualidad ' + fixture, { userId: 'alice', ...extra });
  const first = run();
  const simultaneous = run({ refresh: true });
  await waitForFlight(tasks, 1, 1);
  tasks[0].resolve(hits('before'));
  await Promise.all([first, simultaneous]);
  const ctrl = new AbortController();
  const stopped = run({ refresh: true, signal: ctrl.signal });
  const keep = run({ refresh: true });
  const other = run({ refresh: true, userId: 'bob' });
  const scoped = run({ refresh: true, domains: ['docs.example.org'] });
  assert.equal((await run()).results[0].title, 'before');
  await waitForFlight(tasks, 4, 2);
  ctrl.abort();
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(tasks[1].signal.aborted, false);
  for (const [i, task] of tasks.entries()) task.resolve(hits('after ' + i));
  assert.deepEqual((await Promise.all([keep, other, scoped])).map(result => [result.cached, result.results[0].title]),
    [[false, 'after 1'], [false, 'after 2'], [false, 'after 3']]);
  assert.equal((await run()).results[0].title, 'after 1');
  assert.equal(tasks.length, 4);
});

test('a refresh bypasses Redis and its new answer survives a late cache lookup', async t => {
  const pending = Promise.withResolvers();
  let reads = 0, stored, calls = 0;
  const redis = { get() { reads++; return pending.promise; }, set(_key, value) { stored = value; } };
  fakeProvider(t, async () => hits('update ' + ++calls));
  const run = refresh => search.fastSearch('mercados', { userId: 'alice', redis, refresh });
  const normal = run(false);
  await turn();
  const updated = await run(true);
  assert.equal(reads, 1);
  assert.equal(updated.results[0].title, 'update 1');
  pending.resolve({ ...stored, results: hits('expired version') });
  assert.equal((await normal).results[0].title, 'update 1');
  assert.equal((await run(false)).results[0].title, 'update 1');
  assert.equal((await run(true)).results[0].title, 'update 2');
  assert.equal(stored.results[0].title, 'update 2');
  assert.equal(reads, 1);
});

test('only a confirmed zero-hit refresh drops the old answer, without reusing late Redis data', async t => {
  const pending = Promise.withResolvers();
  let stored, reads = 0, removed = 0;
  const redis = {
    get() { reads++; return pending.promise; },
    set(_key, value) { stored = value; },
    delete() { removed++; stored = null; },
  };
  const run = (refresh, answer) => search.fastSearch('atlas mensual', {
    userId: 'demo', redis, refresh, ladder: [{ id: 'test', enabled: () => true, run: answer }],
  });
  search._internal._resetForTests();
  t.after(() => search._internal._resetForTests());
  const ordinary = run(false, async () => hits('current'));
  await turn();
  await run(true, async () => hits('previous'));
  const old = stored;
  const failure = await run(true, async () => { throw Error('offline'); });
  assert.equal(failure.attempts[0].ok, false);
  assert.equal(removed, 0);
  assert.deepEqual(stored, old);
  assert.equal((await run(false, assert.fail)).results[0].title, 'previous');
  const empty = await run(true, async () => []);
  assert.equal(empty.results.length, 0);
  assert.equal(removed, 1);
  assert.equal(stored, null);
  pending.resolve(old);
  const retry = await ordinary;
  assert.equal(retry.cached, false);
  assert.equal(retry.results[0].title, 'current');
  const fresh = await run(false, async () => hits('new lookup'));
  assert.equal(fresh.cached, false);
  assert.equal(fresh.results[0].title, 'new lookup');
  assert.equal(reads, 1);
});

test('an older provider completion cannot replace or invalidate a later refresh in the same millisecond', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  search._internal._resetForTests();
  t.after(() => search._internal._resetForTests());
  let stored;
  const redis = { get: async () => stored, set(_key, value) { stored = value; }, delete() { stored = undefined; } };
  const run = (query, fn, refresh = true) => search.fastSearch(query, {
    userId: 'demo', redis, refresh, ladder: [{ id: 'test', enabled: () => true, run: fn }],
  });
  for (const stale of [[], hits('outdated')]) {
    const q = 'newest release ' + stale.length;
    const delayed = Promise.withResolvers();
    const older = run(q, () => delayed.promise);
    await turn();
    await run(q, async () => hits('current'));
    delayed.resolve(stale);
    await older;
    assert.equal(stored.results[0].title, 'current');
    const cached = await run(q, assert.fail, false);
    assert.equal(cached.cached, true);
    assert.equal(cached.results[0].title, 'current');
  }
});

test('a cache miss and explicit refresh share the same per-user minute window', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  let calls = 0;
  fakeProvider(t, async () => hits('version ' + ++calls));
  const run = refresh => search.fastSearch('atlas semanal', { userId: 'demo', redis: null, userRpm: 1, refresh });
  assert.equal((await run(false)).cached, false);
  t.mock.timers.setTime(69_999);
  assert.equal((await run(true)).rateLimited, true);
  assert.equal((await run(false)).results[0].title, 'version 1');
  assert.equal(calls, 1);
  t.mock.timers.setTime(70_000);
  assert.equal((await run(true)).results[0].title, 'version 2');
  assert.equal(calls, 2);
});

test('refresh intent belongs to active subscribers, including a joining request and a cancelled lead', async () => {
  const pool = createSearchFlights();
  const gate = Promise.withResolvers();
  const lead = new AbortController();
  const joiner = new AbortController();
  let active;
  const first = pool.join('atlas', lead.signal, (_signal, hasRefresh) => { active = hasRefresh; return gate.promise; }, true);
  const ordinary = pool.join('atlas', null, assert.fail);
  const initial = Promise.allSettled([first.answer, ordinary.answer]);
  await turn();
  assert.equal(active(), true);
  lead.abort();
  assert.equal(active(), false);
  const second = pool.join('atlas', joiner.signal, assert.fail, true);
  assert.equal(active(), true);
  const other = pool.join('other-account', null, (_signal, hasRefresh) => hasRefresh());
  assert.equal(await other.answer, false);
  joiner.abort();
  await assert.rejects(second.answer, { name: 'AbortError' });
  assert.equal(active(), false);
  gate.resolve('complete');
  assert.equal((await initial)[1].value, 'complete');
  assert.equal(pool.size, 0);
});

test('a stuck Redis reservation cannot delay results, trigger unsafe writes or disable local cache hits', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const ticket = Promise.withResolvers();
  let reservations = 0, writes = 0, providerCalls = 0;
  const redis = {
    reserveOrder() { reservations++; return ticket.promise; },
    setIfNewer() { writes++; },
    set() { writes++; },
  };
  fakeProvider(t, async () => { providerCalls++; return hits('available'); });
  const run = refresh => search.fastSearch('cache outage', { userId: 'owner', refresh, redis });
  let served;
  const first = run(true).then(result => { served = result; });
  await turn();
  assert.equal(served.results[0].title, 'available', 'the provider finished without a Redis response or elapsed time');
  assert.equal((await run(false)).cached, true);
  assert.equal(reservations, 1);
  assert.equal(providerCalls, 1);
  t.mock.timers.tick(200);
  await turn();
  ticket.resolve('123');
  await first;
  await turn();
  assert.equal(writes, 0);
  assert.equal(search.getMetrics().counters.cacheWriteErrors, 1);
});

test('a stale write rejection received late cannot erase a newer local hit', async t => {
  const pending = Promise.withResolvers();
  let seq = 0, calls = 0;
  const redis = {
    reserveOrder: async () => String(++seq),
    setIfNewer: (_key, _value, _ttl, order) => order === '1' ? pending.promise : true,
  };
  fakeProvider(t, async () => hits('version ' + ++calls));
  const run = refresh => search.fastSearch('source order', { userId: 'owner', redis, refresh });
  await run(true);
  await run(true);
  pending.resolve(false);
  await turn();
  assert.equal(search.getMetrics().counters.supersededWrites, 1);
  const latest = await run(false);
  assert.equal(latest.cached, true);
  assert.equal(latest.results[0].title, 'version 2');
  assert.equal(calls, 2);
});

test('closing the first, last or middle reader only cancels that reader while others are attached', async t => {
  const tasks = [];
  fakeProvider(t, (_, { signal }) => {
    const task = Promise.withResolvers();
    tasks.push({ signal, ...task });
    return task.promise;
  });
  const readers = Array.from({ length: 6 }, () => new AbortController());
  const run = controller => search.fastSearch('atlas solar ' + fixture, { userId: 'alice', signal: controller.signal });
  const all = Promise.allSettled(readers.map(run));
  await waitForFlight(tasks, 1, 5);
  for (const i of [0, 5, 2]) readers[i].abort(new Error('left ' + i));
  assert.equal(tasks[0].signal.aborted, false);
  tasks[0].resolve(hits());
  const outcomes = await all;
  for (const i of [0, 5, 2]) assert.equal(outcomes[i].reason.message, 'left ' + i);
  const a = outcomes[1].value, b = outcomes[4].value;
  assert.equal(a.cached, false);
  assert.deepEqual(a, b);
  a.providers.pop();
  a.results[0].title = 'private annotation';
  a.attempts[0].id = 'different';
  assert.equal(b.results[0].title, 'Atlas');
  assert.equal(b.attempts[0].id, 'test');
  assert.deepEqual(b.providers, ['test']);
  assert.equal(search.getMetrics().counters.sharedCalls, 5);
  const cached = await run(new AbortController());
  assert.equal(cached.cached, true);
  assert.equal(cached.results[0].title, 'Atlas');
  for (const ctrl of readers) assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
});


test('an immediate retry is independent of late completion from a cancelled flight and cannot be overwritten', async t => {
  const tasks = [];
  fakeProvider(t, (_, { signal }) => {
    const task = Promise.withResolvers();
    tasks.push({ ...task, signal });
    return task.promise;
  });
  const run = signal => search.fastSearch('Reintento ' + fixture, { userId: 'alice', signal });
  const a = new AbortController(), b = new AbortController();
  const cancelled = Promise.allSettled([run(a.signal), run(b.signal)]);
  await waitForFlight(tasks, 1, 1);
  a.abort();
  assert.equal(tasks[0].signal.aborted, false);
  b.abort();
  assert.equal(tasks[0].signal.aborted, true);
  const retry = run();
  tasks[0].resolve(hits('obsolete'));
  for (const result of await cancelled) assert.equal(result.reason.name, 'AbortError');
  await waitForFlight(tasks, 2, 1);
  const another = run();
  await waitForFlight(tasks, 2, 2);
  tasks[1].resolve(hits('current'));
  for (const result of await Promise.all([retry, another])) {
    assert.equal(result.cached, false);
    assert.equal(result.results[0].title, 'current');
  }
  const cached = await run();
  assert.equal(cached.cached, true);
  assert.equal(cached.results[0].title, 'current');
});

test('distinct accounts, scopes, eligibility, languages, freshness, sizes and case never join each other', async t => {
  const requested = [];
  fakeProvider(t, async (q, input) => {
    const actor = input.userId;
    requested.push([actor, q]);
    return hits(actor + '/' + requested.length);
  });
  const run = (extra = {}, q = 'CERA') => search.fastSearch(q + ' ' + fixture, { userId: 'alice', ...extra });
  const calls = [run(), run(), run({ userId: 'bob' }), run({ domains: ['example.org'] }),
    run({ excludeDomains: ['otros.example.org'] }), run({ aggregateOnly: true }),
    run({ locale: 'es' }), run({ freshness: 'day' }), run({ maxResults: 1 }), run({}, 'cera')];
  const results = await Promise.all(calls);
  assert.equal(requested.length, 9);
  assert.equal(results[0].results[0].title, results[1].results[0].title);
  assert.match(results[2].results[0].title, /^bob\//);
  assert.equal(new Set(results.map(r => r.results[0].title)).size, 9);
  assert.equal(search.getMetrics().counters.sharedCalls, 1);
});

test('anonymous and explicitly injected searches execute separately; failures leave no cached answer', async t => {
  let attempts = 0;
  const fail = async () => { attempts++; throw new Error('service unavailable'); };
  fakeProvider(t, fail);
  const run = opts => search.fastSearch('test offline ' + fixture, opts);
  const opts = { userId: 'alice' };
  const custom = { ...opts, ladder: [{ id: 'offline', enabled: () => true, run: fail }] };
  const answers = await Promise.all([run(opts), run(opts), run({}), run({}), run(custom), run(custom)]);
  assert.equal(attempts, 5);
  assert.ok(answers.every(r => !r.results.length && r.attempts[0]?.ok === false));
  assert.equal((await run(opts)).cached, false);
  assert.equal(attempts, 6);
});

test('bounded flight slots are released on failure, detach and completion without leaking listeners', async () => {
  const pool = createSearchFlights({ maxKeys: 1, maxReaders: 2 });
  const a = new AbortController(), b = new AbortController(), gate = Promise.withResolvers();
  let starts = 0;
  function perform() { starts++; return gate.promise; }
  assert.throws(() => pool.join('a', AbortSignal.abort(), perform), { name: 'AbortError' });
  const first = pool.join('a', a.signal, perform);
  const second = pool.join('a', b.signal, perform);
  assert.equal(pool.size, 1);
  assert.equal(first.joined, false);
  assert.equal(second.joined, true);
  assert.equal(pool.join('a', undefined, perform), null);
  assert.equal(pool.join('b', undefined, perform), null);
  const waiting = Promise.allSettled([first.answer, second.answer]);
  a.abort();
  gate.reject(new Error('broken adapter'));
  const outcomes = await waiting;
  assert.equal(outcomes[0].reason.name, 'AbortError');
  assert.equal(outcomes[1].reason.message, 'broken adapter');
  assert.equal(starts, 1);
  assert.equal(pool.size, 0);
  for (const ctrl of [a, b]) assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
  assert.equal(await pool.join('b', b.signal, () => 13).answer, 13);
  assert.equal(pool.size, 0);
});

test('an early cancellation before the initial microtask skips provider startup', async () => {
  const pool = createSearchFlights();
  const a = new AbortController();
  let calls = 0;
  const result = pool.join('a', a.signal, () => calls++);
  a.abort();
  await assert.rejects(result.answer, { name: 'AbortError' });
  assert.equal(calls, 0);
  assert.equal(pool.size, 0);
});
