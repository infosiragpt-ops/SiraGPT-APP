'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');

// Keep the registry, permission adapter and real read window. Hold the first
// dependency call open past the deadline without accessing a file, DB or model.
function replaceModule(name, exports) {
  const id = require.resolve('../src/' + name);
  const previous = require.cache[id];
  require.cache[id] = { id, filename: id, loaded: true, exports };
  after(() => { if (previous) require.cache[id] = previous; else delete require.cache[id]; });
}
const files = ['a', 'b', 'c'];
const userId = 'user-fiction';
const doc = {}, rag = {}, deep = {}, memory = {};
replaceModule('config/database', {});
replaceModule('services/document-intelligence', doc);
replaceModule('services/active-memory', memory);
replaceModule('services/rag-service', rag);
replaceModule('services/deep-document-analyzer', deep);
const { run } = require('../src/services/react-agent');
const { taskMemoryPolicy } = require('../src/services/agents/task-memory');
const { guardMemoryTools } = require('../src/services/memory/automatic');
const registry = require('../src/services/agents/task-tools')
  .buildTaskTools({ includeComputer: false, includeSkills: false });
const tool = name => registry.find(t => t.name === name);
const stopped = { ok: false, error: 'aborted' };

function fixture() {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = [], events = [];
  const wait = async (what, out) => {
    calls.push(what);
    started.resolve();
    await release.promise;
    return out;
  };
  doc.analyzeFile = (_, { fileId }) => wait('analyze:' + fileId, { id: fileId, fileId, status: 'ok' });
  doc.retrieveEvidence = (_, { fileId }) => wait('retrieve:' + fileId, { evidence: [{ fileId }] });
  doc.getTablesForFile = (_, { fileId }) => wait('table:' + fileId, [{ fileId }]);
  doc.compareDocuments = () => wait('compare', { documents: [] });
  memory.recall = () => { calls.push('recall'); return [{ fact: 'synthetic' }]; };
  rag.retrieve = () => wait('retrieve', []);
  rag.getOpenAI = () => ({});
  deep.analyzeDeep = () => wait('deep', {
    domain: { primary: 'test' }, quality: { grade: 'A', overall: 95 }, risks: { severity: 'none' },
    piiSummary: { total: 0 }, keyPhrases: [],
  });
  const prefs = { settings: { capabilities: { memories: true } } };
  let checks = 0;
  const prisma = { user: { findUnique: async () => ++checks === 1 ? prefs : wait('preferences', prefs) } };
  const ctx = { userId, chatId: 'chat-fiction', fileIds: files, prisma, onEvent: evt => events.push(evt) };
  return { ctx, started, release, calls, events };
}

const readCases = [
  ['memory_recall', 'preferences', { query: 'synthetic' }],
  ['docintel_retrieve', 'analyze:a', { query: 'synthetic' }],
  ['docintel_analyze', 'analyze:a', {}],
  ['docintel_extract_tables', 'analyze:a', {}],
  ['docintel_compare', 'compare', {}],
  ['rag_retrieve', 'retrieve', { query: 'synthetic' }],
  ['deep_analyze', 'deep', { text: 'synthetic notes' }],
];
for (const [name, first, args] of readCases) {
  test(name + ' leaves no follow-on work or notifications past the read deadline', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 9, 1) });
    const { ctx, started, release, calls, events } = fixture();
    const { tools } = await taskMemoryPolicy(ctx.prisma, { userId }, [tool(name)]);
    const turn = new AbortController();
    const call = { id: 'read', type: 'function', function: { name, arguments: JSON.stringify(args) } };
    let generations = 0;
    const model = { chat: { completions: { create: async () => {
      generations++;
      return { choices: [{ message: { role: 'assistant', content: '', tool_calls: [call] } }] };
    } } } };
    const running = run(model, {
      query: 'Read selected files', tools, maxSteps: 2, maxRuntimeMs: 20_000, model: 'gpt-4o',
      ctx: { ...ctx, signal: turn.signal },
    });
    assert.equal(await Promise.race([started.promise.then(() => true), running.then(() => false)]), true);
    assert.deepEqual(calls, [first]);
    const before = events.slice();
    t.mock.timers.tick(20_001);
    const result = await running;
    release.resolve();
    await nextTurn();
    assert.equal(result.stoppedReason, 'runtime_budget_exhausted');
    assert.equal(generations, 1);
    assert.equal(turn.signal.aborted, false);
    assert.equal(getEventListeners(turn.signal, 'abort').length, 0);
    assert.deepEqual(calls, [first]);
    assert.deepEqual(events, before);
  });
}

test('partial analysis is retained if its consumer interrupts before the final status', async () => {
  const { ctx, release, events, calls } = fixture();
  const turn = new AbortController();
  release.resolve();
  const receipt = await tool('docintel_retrieve').execute({ query: 'synthetic' }, {
    ...ctx, signal: turn.signal, onEvent: event => {
      ctx.onEvent(event);
      if (event.type === 'document_analysis') turn.abort();
    },
  });
  assert.deepEqual(calls, files.flatMap(id => ['analyze:' + id, 'retrieve:' + id]));
  assert.deepEqual(events.map(e => e.type), ['tool_call', 'document_analysis']);
  assert.deepEqual(events[1].analysisIds, files);
  assert.deepEqual(receipt, stopped);
});

test('a blocked read settles on per-call cancellation even if the dependency later rejects', async () => {
  const { ctx, started, release, events, calls } = fixture();
  const call = new AbortController(), turn = new AbortController();
  const pending = tool('docintel_extract_tables').execute({}, {
    ...ctx, signal: turn.signal, callSignal: call.signal,
  });
  await started.promise;
  call.abort();
  const receipt = await Promise.race([pending, nextTurn('still pending')]);
  release.reject(new Error('synthetic failure'));
  await pending;
  await nextTurn();
  assert.equal(turn.signal.aborted, false);
  assert.deepEqual(receipt, stopped);
  assert.deepEqual(calls, ['analyze:a']);
  assert.deepEqual(events.map(e => e.type), ['tool_call']);
});

test('a genuine per-file error still produces partial results for the other files', async () => {
  const { ctx, release, events } = fixture();
  release.resolve();
  const analyze = doc.analyzeFile;
  doc.analyzeFile = (db, args) => args.fileId === 'b' ? Promise.reject(Error('unreadable')) : analyze(db, args);
  const result = await tool('docintel_analyze').execute({}, ctx, new AbortController().signal);
  assert.equal(result.ok, false);
  assert.deepEqual(result.analyses.map(item => item.fileId), ['a', 'c']);
  assert.deepEqual(result.errors, [{ fileId: 'b', error: 'unreadable' }]);
  assert.deepEqual(events[1].analysisIds, ['a', 'c']);
  assert.equal(events.at(-1).ok, false);
});

test('an interrupted memory read cannot start a permission check or confirm a pending one', async () => {
  const { ctx, calls, events } = fixture();
  const read = new AbortController(), started = Promise.withResolvers(), release = Promise.withResolvers();
  let checks = 0, used = 0;
  const [recall] = guardMemoryTools([tool('memory_recall')], userId, async () => {
    if (++checks === 1) return true;
    started.resolve();
    return release.promise;
  }, () => used++);
  const args = { query: 'synthetic' };
  const [cold] = guardMemoryTools([tool('memory_recall')], userId, async () => { checks++; return true; });
  assert.deepEqual(await cold.execute(args, ctx, AbortSignal.abort()), stopped);
  assert.equal(checks, 0);
  const pending = recall.execute(args, ctx, read.signal);
  await started.promise;
  const emitted = events.slice();
  read.abort();
  release.resolve(true);
  assert.deepEqual(await pending, stopped);
  assert.equal(checks, 2);
  assert.deepEqual(calls, ['recall']);
  assert.deepEqual(events, emitted);
  assert.equal(used, 0);
});

test('legacy recall keeps its owner checks and writes retain their acknowledgement', async () => {
  const { ctx, calls } = fixture();
  let turn, used = 0, checks = 0;
  const [recall, write, forget] = guardMemoryTools([
    tool('memory_recall'),
    ...['memory_write', 'memory_forget'].map(name => ({ name, execute: async () => {
      turn.abort();
      return { ok: true, name };
    } })),
  ], userId, async () => { checks++; return true; }, () => used++);
  const args = { query: 'synthetic' };
  assert.deepEqual(await recall.execute(args, { ...ctx, userId: 'other' }), { ok: false, error: 'memory_disabled' });
  assert.equal(checks, 0);
  assert.equal((await recall.execute(args, ctx)).facts[0].fact, 'synthetic');
  assert.equal((await recall.execute(args, ctx, new AbortController().signal)).facts[0].fact, 'synthetic');
  assert.deepEqual(calls, ['recall', 'recall']);
  assert.equal(checks, 4);
  assert.equal(used, 2);
  for (const action of [write, forget]) {
    turn = new AbortController();
    const result = await action.execute({}, { ...ctx, signal: turn.signal });
    assert.deepEqual(result, { ok: true, name: action.name });
  }
  assert.equal(checks, 6);
  assert.equal(used, 2);
});

test('Stop before dispatch or in the tool_call handler never starts an underlying read', async () => {
  for (const [name, , args] of readCases) {
    const { ctx, calls, events, release } = fixture();
    release.resolve();
    const turn = new AbortController();
    const reader = tool(name);
    assert.deepEqual(await reader.execute(args, ctx, AbortSignal.abort()), stopped, name);
    assert.deepEqual(events, [], name);
    const result = await reader.execute(args, {
      ...ctx, signal: turn.signal,
      onEvent: event => { ctx.onEvent(event); turn.abort(); },
    });
    assert.deepEqual(result, stopped, name);
    assert.deepEqual(events.map(e => e.type), ['tool_call'], name);
    assert.deepEqual(calls, [], name);
  }
});

test('cancelling one recall leaves another wait on the same account check intact', async () => {
  const { ctx, started, release, events, calls } = fixture();
  const { tools: [recall] } = await taskMemoryPolicy(ctx.prisma, { userId }, [tool('memory_recall')]);
  const read = new AbortController(), other = new AbortController();
  const first = recall.execute({ query: 'discard' }, ctx, read.signal);
  const second = recall.execute({ query: 'kept' }, ctx, other.signal);
  await started.promise;
  read.abort();
  const beforeRelease = await Promise.race([first, nextTurn('still pending')]);
  release.resolve();
  const [, answer] = await Promise.all([first, second]);
  assert.deepEqual(beforeRelease, stopped);
  assert.equal(answer.facts[0].fact, 'synthetic');
  assert.deepEqual(calls, ['preferences', 'recall', 'preferences']);
  assert.deepEqual(events.filter(e => e.type === 'tool_call').map(e => e.preview), ['kept']);
  assert.equal(events.filter(e => e.ok).length, 1);
  assert.equal(getEventListeners(other.signal, 'abort').length, 0);
});
