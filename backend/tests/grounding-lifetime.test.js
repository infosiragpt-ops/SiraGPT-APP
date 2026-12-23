'use strict';

const { test } = require('node:test');
const { getEventListeners } = require('node:events');
const { setImmediate: drain } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { enrichWithWebSearch, enrichUserContext, resetOrchestrationCache } = require('../src/orchestration/gateway-adapter');
const { createMemoryAdapter } = require('../src/orchestration/memory-adapter');
const store = require('../src/services/user-memory-store');
const latency = require('../src/services/chat-latency-policy');

const passage = 'Lee https://example.org/lectura';
const question = 'Busca el repositorio de GitHub de Tesis20';
const owner = 'test-owner';
const fact = { text: 'Color de prueba violeta', importance: 0.9, score: 0.9 };
const active = signal => getEventListeners(signal, 'abort').length;

function fakeTime(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
}

function control(t) {
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const accesses = [];
  const db = {
    recall: t.mock.fn(async (user, query, k, options) => {
      entered.resolve({ user, query });
      const hits = await gate.promise;
      // The store captures a particular revision and offers a deferred
      // access update. A recall must never insert the text as a new fact.
      if (hits.length) options?.deferAccess?.(async () => {
        accesses.push({ user, reinforce: options.reinforce, revision: 'fixture-7' });
      });
      return hits;
    }),
    upsertFacts: t.mock.fn(async () => {}),
  };
  t.mock.method(store, 'getStore', () => db);
  return { ...db, entered, gate, accesses };
}

test('the semantic budget keeps the configured fallback, handles a late error and detaches Stop', async t => {
  fakeTime(t);
  const ctrl = new AbortController();
  const gate = Promise.withResolvers();
  const fallback = [fact];
  const warn = t.mock.fn();
  const call = latency.resolveWithinBudget(gate.promise, { signal: ctrl.signal, fallback, logger: { warn } });
  ctrl.abort();
  assert.equal(await call, fallback);
  assert.equal(active(ctrl.signal), 0);
  gate.reject(new Error('late'));
  await drain();
  t.mock.timers.tick(5000);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(await latency.resolveWithinBudget(Promise.resolve('stale'), { signal: ctrl.signal, fallback }), fallback);
  assert.equal(active(ctrl.signal), 0);
});

for (const reason of ['stop', 'deadline']) {
  test('a detached ' + reason + ' recall cannot inject a fact or start late consolidation', async t => {
    fakeTime(t);
    const { entered, gate, accesses, recall, upsertFacts } = control(t);
    const ctrl = new AbortController();
    const memory = createMemoryAdapter();
    let resolved = false;
    const task = memory.buildMemoryPrompt(owner, 'color', { signal: ctrl.signal }).then(value => {
      resolved = true;
      return value;
    });
    assert.deepEqual(await entered.promise, { user: owner, query: 'color' });
    t.mock.timers.tick(latency.enrichmentBudgetMs() - 1);
    await drain();
    assert.equal(resolved, false);
    if (reason === 'stop') ctrl.abort();
    else t.mock.timers.tick(1);
    assert.equal(await task, null);
    assert.equal(active(ctrl.signal), 0);
    assert.equal(ctrl.signal.aborted, reason === 'stop');
    gate.resolve([fact]);
    await drain();
    await drain();
    assert.deepEqual(accesses, []);
    assert.equal(upsertFacts.mock.callCount(), 0);
    assert.equal(recall.mock.callCount(), 1);
  });
}

for (const reinforce of [true, false]) {
  test('in-budget recall uses only its owner’s deferred access, reinforce=' + reinforce, async t => {
    fakeTime(t);
    const { entered, gate, accesses, upsertFacts } = control(t);
    const ctrl = new AbortController();
    const memory = createMemoryAdapter(reinforce ? {} : { consolidateOnRecall: false });
    const task = memory.buildMemoryPrompt(owner, 'color', { signal: ctrl.signal });
    await entered.promise;
    gate.resolve([fact]);
    assert.match(await task, /Color de prueba violeta/);
    await drain();
    assert.deepEqual(accesses, [{ user: owner, reinforce, revision: 'fixture-7' }]);
    assert.equal(upsertFacts.mock.callCount(), 0);
    assert.equal(active(ctrl.signal), 0);
  });
}

test('a stopped turn cannot cascade from a pending memory lookup into discovery', async t => {
  fakeTime(t);
  resetOrchestrationCache();
  t.after(() => resetOrchestrationCache());
  const ctrl = new AbortController();
  const { entered, gate, recall } = control(t);
  const searchRepositories = t.mock.fn();
  const search = t.mock.fn();
  const opts = { env: {}, signal: ctrl.signal, directUrlGrounding: true, mode: 'dedicated', githubSearch: { searchRepositories }, freeSearch: { search } };
  const args = { userId: owner, prompt: question, opts };
  const task = enrichUserContext(args);
  await entered.promise;
  ctrl.abort();
  assert.deepEqual(await task, {});
  assert.deepEqual(await enrichUserContext(args), {});
  gate.resolve([fact]);
  await drain();
  assert.equal(recall.mock.callCount(), 1);
  assert.equal(searchRepositories.mock.callCount() + search.mock.callCount(), 0);
  assert.equal(active(ctrl.signal), 0);
});

for (const kind of ['repository', 'reader']) {
  test(kind + ' releases a turn on Stop even when the source ignores it, with no fallback', async t => {
    fakeTime(t);
    const ctrl = new AbortController();
    const entered = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const search = t.mock.fn();
    const outcomes = [];
    const lookup = t.mock.fn((_, { signal }) => {
      entered.resolve(signal);
      return gate.promise;
    });
    const options = {
      env: {}, signal: ctrl.signal, directUrlGrounding: true, mode: 'dedicated', webFetch: lookup,
      githubSearch: { searchRepositories: lookup }, freeSearch: { search }, onOutcome: x => outcomes.push(x),
    };
    const q = kind === 'repository' ? question : passage;
    const task = enrichWithWebSearch(q, options);
    const invoked = await entered.promise;
    const reason = new Error('Test Stop');
    ctrl.abort(reason);
    assert.equal(await task, null);
    assert.equal(invoked.reason, reason);
    assert.equal(active(ctrl.signal), 0);
    assert.deepEqual(outcomes, ['failed']);
    assert.equal(await enrichWithWebSearch(q, options), null);
    gate.reject(new Error('ignored after Stop'));
    await drain();
    assert.equal(lookup.mock.callCount(), 1);
    assert.equal(search.mock.callCount(), 0);
    assert.deepEqual(outcomes, ['failed', 'failed']);
  });
}

test('a stalled selected reader times out without asking a search service about the draft', async t => {
  fakeTime(t);
  const entered = Promise.withResolvers();
  const search = t.mock.fn();
  const read = enrichWithWebSearch(passage, {
    env: {}, directUrlGrounding: true, readerOnly: true, freeSearch: { search },
    webFetch: (_, { timeoutMs, signal }) => {
      entered.resolve({ timeoutMs, signal });
      return new Promise(() => {});
    },
  });
  const request = await entered.promise;
  assert.equal(request.timeoutMs, 15_000);
  t.mock.timers.tick(request.timeoutMs);
  assert.equal(await read, null);
  assert.equal(request.signal.aborted, true);
  assert.equal(search.mock.callCount(), 0);
});
