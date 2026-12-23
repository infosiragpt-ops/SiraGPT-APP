'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');

const db = require.resolve('../src/config/database');
const previous = require.cache[db];
require.cache[db] = { id: db, filename: db, loaded: true, exports: {} };
after(() => { if (previous) require.cache[db] = previous; else delete require.cache[db]; });

const { run } = require('../src/services/react-agent');
const { runBoundedTool } = require('../src/services/agent-harness/tool-lifetime');
const batch = require('../src/services/searchBrain/agenticBatch');
const search = require('../src/services/agents/task-tools')
  .buildTaskTools({ includeComputer: false, includeSkills: false })
  .find(tool => tool.name === 'web_search');

const args = { query: 'synthetic coral reef policy', target: 40, topK: 5 };
const stopped = { ok: false, error: 'aborted', sources: [] };
function clock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 9, 1) });
}

function model(count) {
  const calls = [];
  const create = async () => {
    const tool_calls = calls.length
      ? [{ id: 'done', type: 'function', function: { name: 'finalize', arguments: '{"answer":"Synthetic."}' } }]
      : Array.from({ length: count }, (_, i) => ({
          id: 'search' + i, type: 'function',
          function: { name: 'web_search', arguments: JSON.stringify({ ...args, query: args.query + ' ' + i }) },
        }));
    calls.push(tool_calls);
    return { choices: [{ message: { role: 'assistant', content: '', tool_calls } }] };
  };
  return { calls, chat: { completions: { create } } };
}

// Exercise the real read window, tool registry, provider fan-out, batching and ranking
// stages. Only the providers, ranking transport and inter-round delay are synthetic.
for (const [action, count] of [['deadline', 1], ['deadline', 4], ['stop', 4], ['complete', 4]]) {
  test(`web_search ×${count} under ${action} keeps provider work and events inside the read window`, async t => {
    clock(t);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const turn = new AbortController();
    const events = [], reads = [], completed = [];
    let active = 0, cancellations = 0, rankings = 0;
    const retrieve = async ({ source, query, maxResults, offset, signal }) => {
      reads.push({ source, query, signal });
      active++;
      if (reads.length === count * 2) started.resolve();
      const cancel = Promise.withResolvers();
      const onAbort = () => { cancellations++; cancel.resolve(); };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        await Promise.race([release.promise, cancel.promise]);
        if (signal.aborted) return [];
        return Array.from({ length: maxResults }, (_, i) => ({
          title: query + ' ' + source + ' ' + (offset + i),
          year: 2025, authors: ['A Example'], journal: 'Fiction',
          abstract: 'Synthetic reef policy and regional analysis climate',
          url: 'https://example.invalid/' + source + '/' + (offset + i),
        }));
      } finally {
        signal.removeEventListener('abort', onAbort);
        active--;
      }
    };
    const actual = batch.runAgenticBatch;
    t.mock.method(batch, 'runAgenticBatch', opts => {
      const ended = Promise.withResolvers();
      completed.push(ended.promise);
      return (async function* () {
        try {
          yield* actual({ ...opts, providers: ['openalex', 'crossref'], resolveDois: false, deps: {
            retrieve, sleep: async () => {},
            rerank: async ({ results }) => { rankings++; return { results }; },
            callLLM: () => assert.fail('unexpected external ranking'),
          } });
        } finally { ended.resolve(); }
      })();
    });
    const fake = model(count);
    const running = run(fake, {
      query: 'Investiga los arrecifes', tools: [search], maxSteps: 4, maxRuntimeMs: 20_000, model: 'gpt-4o',
      ctx: { signal: turn.signal, onEvent: event => events.push(event) },
    });
    const launched = await Promise.race([started.promise.then(() => true), running.then(() => false)]);
    assert.equal(launched, true, 'search never started');
    assert.equal(active, count * 2);
    assert.deepEqual(events.map(e => e.type), Array(count).fill('tool_call'));
    if (action === 'deadline') t.mock.timers.tick(20_001);
    else if (action === 'stop') turn.abort();
    else release.resolve();
    const result = await running;
    const atReturn = { events: events.length, reads: reads.length, active, cancellations };
    release.resolve();
    await Promise.all(completed);
    await nextTurn();
    assert.equal(getEventListeners(turn.signal, 'abort').length, 0);
    assert.equal(turn.signal.aborted, action === 'stop');
    if (action === 'complete') {
      assert.equal(result.stoppedReason, 'finalized');
      assert.equal(fake.calls.length, 2);
      assert.equal(reads.length, count * 4);
      assert.equal(rankings, count);
      assert.equal(events.filter(e => e.partial).length, count * 4);
      assert.equal(events.filter(e => e.ok && e.resultCount === 5).length, count);
    } else {
      assert.equal(result.stoppedReason, action === 'stop' ? 'aborted' : 'runtime_budget_exhausted');
      assert.deepEqual(atReturn, { events: count, reads: count * 2, active: 0, cancellations: count * 2 });
      assert.equal(fake.calls.length, 1);
      assert.equal(reads.length, count * 2);
      assert.equal(rankings, 0);
      assert.deepEqual(events.map(e => e.type), Array(count).fill('tool_call'));
    }
  });
}

test('an uncooperative provider cannot hold the caller, remove a partial or publish late results', async t => {
  const partial = Promise.withResolvers(), release = Promise.withResolvers(), ended = Promise.withResolvers();
  const turn = new AbortController(), read = new AbortController();
  const events = [];
  t.mock.method(batch, 'runAgenticBatch', async function* () {
    try {
      yield { type: 'batch', provider: 'first', unique: 1, totalCollected: 1, target: 40 };
      partial.resolve();
      await release.promise; // Deliberately ignores the signal.
      yield { type: 'batch', provider: 'late', unique: 1, totalCollected: 2, target: 40 };
      yield { type: 'selected', sources: [{ title: 'late' }] };
    } finally { ended.resolve(); }
  });
  const pending = search.execute(args, { signal: turn.signal, onEvent: e => events.push(e) }, read.signal);
  await partial.promise;
  read.abort();
  const receipt = await Promise.race([pending, nextTurn('still pending')]);
  release.resolve();
  await ended.promise;
  await pending;
  assert.deepEqual(receipt, stopped);
  assert.equal(turn.signal.aborted, false);
  assert.deepEqual(events.map(e => e.preview), [args.query, 'first: +1 (1/40)']);
});

test('individual timeouts leave a parallel identical search in the same turn intact', async t => {
  clock(t);
  const turn = new AbortController(), release = Promise.withResolvers();
  const signals = [], events = [];
  t.mock.method(batch, 'runAgenticBatch', async function* ({ signal }) {
    signals.push(signal);
    await release.promise;
    yield { type: 'selected', sources: [{ title: 'first' }] };
  });
  const ctx = { signal: turn.signal, onEvent: event => events.push(event) };
  const call = timeoutMs => runBoundedTool({ tool: search, args, ctx, signal: turn.signal, timeoutMs });
  const expired = assert.rejects(call(500), { code: 'E_TIMEOUT' });
  const other = call(1_000);
  assert.equal(signals.length, 2);
  t.mock.timers.tick(500);
  await expired;
  const flags = signals.map(signal => signal.aborted);
  release.resolve();
  const answer = await other;
  await nextTurn();
  assert.deepEqual(flags, [true, false]);
  assert.equal(answer.sources[0].title, 'first');
  assert.equal(events.filter(e => e.ok).length, 1);
  assert.equal(getEventListeners(turn.signal, 'abort').length, 0);
});

test('pre-cancelled calls never dispatch and an aborted batch is distinct from zero matches', async t => {
  const events = [], ctx = { onEvent: event => events.push(event) };
  const generate = t.mock.method(batch, 'runAgenticBatch', async function* () { yield { type: 'aborted' }; });
  assert.deepEqual(await search.execute(args, { ...ctx, signal: AbortSignal.abort() }), stopped);
  assert.deepEqual(await search.execute(args, { ...ctx, callSignal: AbortSignal.abort() }), stopped);
  assert.deepEqual(await search.execute(args, ctx, AbortSignal.abort()), stopped);
  assert.equal(generate.mock.callCount(), 0);
  assert.deepEqual(events, []);
  assert.deepEqual(await search.execute(args, ctx), stopped);
  assert.deepEqual(events.map(e => e.type), ['tool_call']);
  generate.mock.mockImplementation(async function* () { yield { type: 'done', stats: { dedupedCount: 0 } }; });
  const empty = await search.execute(args, ctx);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.sources, []);
  generate.mock.mockImplementation(async function* () { throw new Error('synthetic failure'); });
  assert.deepEqual(await search.execute(args, ctx), { ok: false, error: 'synthetic failure', sources: [] });
});

test('Stop from the event consumer never advances the generator to the next stage', async t => {
  let starts = 0, rankings = 0;
  t.mock.method(batch, 'runAgenticBatch', async function* () {
    starts++;
    yield { type: 'batch', provider: 'first', unique: 1, totalCollected: 1, target: 40 };
    rankings++;
    yield { type: 'selected', sources: [{ title: 'late' }] };
  });
  for (const phase of ['tool_call', 'tool_output']) {
    const turn = new AbortController();
    const events = [];
    const receipt = await search.execute(args, {
      signal: turn.signal, onEvent: event => {
        events.push(event.type);
        if (event.type === phase) turn.abort();
      },
    });
    assert.deepEqual(receipt, stopped);
    assert.deepEqual(events, phase === 'tool_call' ? ['tool_call'] : ['tool_call', 'tool_output']);
  }
  await nextTurn();
  assert.equal(starts, 1);
  assert.equal(rankings, 0);
});
