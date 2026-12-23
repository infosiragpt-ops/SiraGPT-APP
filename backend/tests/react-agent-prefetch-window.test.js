'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Isolated test worker. Force a short partial-result window and two slots.
process.env.SIRAGPT_TOOL_PARALLEL_MAX = '2';
process.env.SIRAGPT_TOOL_PREFETCH_TIMEOUT_MS = '15';
const { run, prefetchParallelDispatch } = require('../src/services/react-agent');
const call = i => ({ id: 'call' + i, type: 'function', function: { name: 'search_docs', arguments: JSON.stringify({ i }) } });
const tool = execute => ({
  name: 'search_docs', description: 'test only', execute,
  parameters: { type: 'object', properties: { i: { type: 'integer' } }, required: ['i'] },
});
const settle = v => v.__pending ?? v;
const gate = () => {
  let release;
  const promise = new Promise(done => { release = done; });
  return { promise, release };
};

test('slow calls hold both slots beyond the partial-result window', { timeout: 3000 }, async () => {
  const holds = [gate(), gate()];
  const seen = [];
  let active = 0, max = 0;
  const registry = [tool(async ({ i }) => {
    seen.push(i);
    max = Math.max(++active, max);
    if (holds[i]) await holds[i].promise;
    active--;
    return { i };
  })];
  const calls = Array.from({ length: 9 }, (_, i) => call(i));
  const results = await prefetchParallelDispatch(registry, calls, {}, new Set());
  const snapshot = seen.slice();
  holds.forEach(hold => hold.release());
  const responses = await Promise.all([...results.values()].map(settle));
  assert.deepEqual({ snapshot, max }, { snapshot: [0, 1], max: 2 });
  assert.deepEqual(seen, calls.map((_, i) => i));
  assert.deepEqual(responses, calls.map((_, i) => ({ result: { i } })));
});

test('cancelled active reads release their consumer and never launch waiting requests', { timeout: 3000 }, async () => {
  const controller = new AbortController();
  const ctx = { signal: controller.signal };
  const hold = gate();
  const seen = [];
  const registry = [tool(async ({ i }) => {
    seen.push(i);
    await hold.promise;
    return { i };
  })];
  const map = await prefetchParallelDispatch(registry, Array.from({length: 6}, (_, i) => call(i)), ctx, new Set());
  const all = Promise.all([...map.values()].map(settle));
  controller.abort();
  try {
    assert.deepEqual(await all, Array.from({ length: 6 }, () => ({ error: 'aborted', readStopped: true })));
  } finally { hold.release(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [0, 1]);
  assert.equal(ctx.toolUsageMap.search_docs, 2);
});

const named = (name, i) => ({ ...call(i), function: { ...call(i).function, name } });
function scripted(calls, next = []) {
  let turn = 0;
  const batches = [calls, ...next];
  return { chat: { completions: { create: async () => ({
    choices: [{ message: {
      role: 'assistant', content: '', tool_calls: batches[turn++] ?? [
        { id: 'finish', type: 'function', function: { name: 'finalize', arguments: '{"answer":"done"}' } },
      ],
    } }],
  }) } } };
}

test('late reads cannot run after a turn deadline or release a dependent write', { timeout: 3500 }, async () => {
  const hold = gate(), seen = [], inputs = [];
  const calls = [call(0), call(1), call(2), named('write_file', 3)];
  const inspect = tool(async ({ i }, _, signal) => {
    seen.push(i);
    inputs.push(signal);
    await hold.promise;
    return { i };
  });
  let writes = 0;
  try {
    const result = await run(scripted(calls), {
      query: 'Sort these sample notes', model: 'test-model', maxSteps: 4, maxRuntimeMs: 450,
      tools: [inspect, { ...tool(async () => { writes++; }), name: 'write_file' }],
    });
    assert.equal(result.stoppedReason, 'runtime_budget_exhausted');
    assert.deepEqual(seen, [0,1]);
    assert.equal(writes, 0);
    assert.ok(inputs.every(signal => signal.aborted));
  } finally { hold.release(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [0,1]);
});

test('partial receipts retain observation order, read-after-write barrier and exact usage', async () => {
  const ctx = {}, seen = [], resolved = [];
  let version = 1;
  const inspect = tool(async ({ i }) => {
    seen.push(i);
    if (i === 0) await new Promise(r => setTimeout(r, 55));
    resolved.push(i);
    return { i, version };
  });
  const write = { ...tool(async ({ i }) => {
    seen.push(i);
    return { i, version: ++version };
  }), name: 'write_file' };
  const result = await run(scripted([call(0), call(1), call(2), named('write_file', 3), call(4)]), {
    query: 'Check versions', model: 'test-model', maxSteps: 4, tools: [inspect, write], ctx,
  });
  assert.deepEqual(seen, [0,1,2,3,4]);
  assert.deepEqual(resolved, [1,2,0,4]);
  assert.deepEqual(result.steps[0].actions.map(a => a.observation.version), [1,1,1,2,2]);
  assert.deepEqual(result.steps[0].actions.map(a => a.observation.i), [0,1,2,3,4]);
  assert.equal(ctx.toolUsageMap.search_docs, 4);
  assert.equal(ctx.toolUsageMap.write_file, 1);
});

for (const reason of ['policy', 'budget', 'validation', 'approval', 'cancel', 'missing']) {
  test(reason + ' decisions cannot be converted into an alternative search', async () => {
    let fallback = 0;
    const ctx = {};
    if (reason === 'policy') ctx.toolGate = { authorize: name => name === 'web_search' ? { ok: false, reason: 'blocked' } : { ok: true } };
    if (reason === 'budget') ctx.checkToolBudget = name => name === 'web_search' ? { ok: false, reason: 'no more' } : { ok: true };
    const primary = {
      ...tool(async () => {
        if (reason === 'approval') throw new Error('permission_denied: declined');
        if (reason === 'cancel') throw Object.assign(new Error('stopped'), { code: 'E_CANCELLED' });
        return { ok: true };
      }), name: 'web_search',
    };
    if (reason === 'validation') primary.parameters.required = ['absent'];
    const alternative = { ...tool(async () => { fallback++; return { ok: true }; }), name: 'deep_search' };
    const result = await run(scripted([named('web_search', 0)]), {
      query: 'Review sample', model: 'test-model', maxSteps: 4, ctx,
      tools: reason === 'missing' ? [alternative] : [primary, alternative],
    });
    assert.equal(fallback, 0);
    assert.ok(result.steps[0].actions[0].observation.error);
    assert.equal(ctx.toolUsageMap?.deep_search, undefined);
  });
}

test('an allowed search fallback shares the same slots with pending peers', { timeout: 3000 }, async () => {
  let active = 0, peak = 0, retries = 0;
  const ctx = {};
  const inspect = tool(async ({ i }) => {
    peak = Math.max(++active, peak);
    await new Promise(resolve => setTimeout(resolve, 65));
    active--;
    return { i };
  });
  const primary = { ...tool(async () => { throw new Error('offline'); }), name: 'web_search' };
  const backup = { ...tool(async ({ i }) => {
    retries++;
    peak = Math.max(++active, peak);
    active--;
    return { i, ok: true };
  }), name: 'deep_search' };
  const result = await run(scripted([named('web_search', 0), call(1), call(2)]), {
    query: 'Read notes', model: 'test-model', ctx, maxSteps: 4, tools: [primary, backup, inspect],
  });
  assert.equal(peak, 2);
  assert.equal(retries, 1);
  assert.equal(result.steps[0].actions[0].observation._recovered_via, 'deep_search');
  assert.deepEqual({ ...ctx.toolUsageMap }, { web_search: 1, search_docs: 2, deep_search: 1 });
});

for (const flip of [false, true]) {
  test('a scheduled search peer keeps ownership of its call' + (flip ? ' when listed first' : ''), async () => {
    const primary = { ...tool(async () => { throw new Error('remote unavailable'); }), name: 'web_search' };
    let calls = 0;
    const peer = { ...tool(async () => ({ count: ++calls })), name: 'deep_search' };
    const plan = [named('web_search', 1), named('deep_search', 1)];
    plan[0].id = 'a';
    plan[1].id = 'b';
    if (flip) plan.reverse();
    const result = await run(scripted(plan), {
      query: 'Read sample', model: 'test-model', tools: [primary, peer], maxSteps: 4,
    });
    assert.equal(calls, 1);
    const actions = result.steps[0].actions;
    assert.equal(actions.find(a => a.tool === 'deep_search').observation.count, 1);
    assert.ok(actions.find(a => a.tool === 'web_search').observation.error);
  });
}

const { createToolRegistry, z } = require('../src/services/agent-harness/tool-registry');
const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
const { isParallelSafeTool } = require('../src/services/react-agent');

test('trusted in-process read and cache policy survive registry projection', () => {
  const registry = createToolRegistry();
  const base = { inputSchema: z.object({}), execute: async () => ({ ready: true }) };
  registry.register({ ...base, name: 'local_status', readOnly: true, cacheable: false });
  registry.register({ ...base, name: 'search_docs', readOnly: false });
  registry.register({ ...base, name: 'deep_search', permissionTier: 'confirm' });
  const tools = registry.toAgentTools();
  assert.equal(isParallelSafeTool('local_status', tools), true);
  assert.equal(tools[0].cacheable, false);
  for (const name of ['search_docs', 'deep_search']) assert.equal(isParallelSafeTool(name, tools), false);
  for (const name of ['mcp__inventory__read', 'host_file', 'memory_write', 'workspace_memory']) {
    assert.equal(isParallelSafeTool(name, [{ name, readOnly: true }]), false);
  }
});

test('a local review override makes even a familiar read tool a barrier', async () => {
  const registry = createToolRegistry();
  registry.setToolMeta('search_docs', { permissionTier: 'confirm' });
  const frames = [];
  let approvals = 0, starts = 0;
  const events = createAgentEventStream({
    registry, write: frame => frames.push(frame),
    permission: { requestPermission: async () => { approvals++; return { decision: 'allow' }; } },
  });
  const tools = events.wrapTools([tool(async () => { starts++; return {}; })]);
  const reads = await prefetchParallelDispatch(tools, [call(0), call(1)], {}, new Set());
  assert.equal(reads.size, 0);
  assert.deepEqual([approvals, starts, frames.length], [0,0,0]);
  events.finish();
});

test('registered public reader keeps the ceiling and aborts real stream tools with fake HTTP', { timeout: 3500 }, async () => {
  const { buildWebFetchTool } = require('../src/services/agent-harness/tools/web-fetch-tool');
  const registry = createToolRegistry();
  const requests = [], stops = [], events = [], started = gate();
  registry.register(buildWebFetchTool({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: (url, options) => new Promise((_, reject) => {
      requests.push(url);
      options.signal.addEventListener('abort', () => {
        stops.push(url);
        reject(options.signal.reason);
      }, { once: true });
      if (requests.length === 2) started.release();
    }),
  }));
  const controller = new AbortController();
  const stream = createAgentEventStream({ registry, write: frame => events.push(frame) });
  const ctx = { signal: controller.signal };
  const urls = [0, 1, 2, 3].map(i => 'https://example.org/report-' + i);
  const calls = urls.map((url,i) => ({ id: 'fetch' + i, type: 'function',
    function: { name: 'web_fetch', arguments: JSON.stringify({ url }) } }));
  const pending = run(scripted(calls), {
    query: 'Read synthetic reports', model: 'test-model', ctx, maxSteps: 4,
    tools: stream.wrapTools(registry.toAgentTools()),
    onStepStart: stream.onStepStart, onStepDone: stream.onStepDone,
  });
  await started.promise;
  controller.abort();
  const result = await pending;
  assert.equal(result.stoppedReason, 'aborted');
  await new Promise(resolve => setImmediate(resolve));
  const receipt = stream.finish({ interrupted: true });
  assert.deepEqual(requests, urls.slice(0, 2));
  assert.deepEqual(stops, requests);
  assert.equal(ctx.toolUsageMap.web_fetch, 2);
  assert.equal(events.filter(frame => frame.type === 'tool_executing').length, 2);
  assert.ok(receipt.steps.every(step => step.status === 'interrupted'));
  assert.equal(receipt.steps.length, 4);
});
