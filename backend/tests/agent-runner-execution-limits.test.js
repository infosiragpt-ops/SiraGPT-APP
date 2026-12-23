'use strict';

const { test } = require('node:test');
const { getEventListeners } = require('node:events');
const { setTimeout: wait, setImmediate: nextTurn } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { runAgentLoop } = require('../src/services/agent-runner/loop');

const call = (name, path) => ({ id: 'tool_' + path, type: 'function',
  function: { name, arguments: JSON.stringify({ path, content: 'Prueba' }) } });
const write = (path = 'uno.txt') => call('write_file', path);
const read = (path = 'uno.txt') => call('read_file', path);
const def = name => ({ type: 'function', function: { name, parameters: {
  type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path'],
} } });

// Model and effects are deterministic doubles. Observe invocations separately
// from the labels a tool or the loop claims in its response.
function play(script, params = {}) {
  const events = [], calls = [], effects = [], messages = [{ role: 'user', content: 'Comprueba el ejemplo' }];
  const client = { chat: { completions: { create: async (payload, options) => {
    const index = calls.push({ payload, signal: options?.signal }) - 1;
    const step = script[index] || {};
    if (step.before) await step.before(options?.signal);
    const message = step.calls
      ? { role: 'assistant', tool_calls: step.calls, content: '' }
      : { role: 'assistant', content: 'Texto simulado' };
    return { choices: [{ message }], usage: step.usage || { prompt_tokens: 3, completion_tokens: 7 } };
  } } } };
  const execute = async (args, ctx) => {
    effects.push({ args, signal: ctx.signal });
    return params.execute ? params.execute(args, ctx) : 'OK';
  };
  const promise = runAgentLoop({ model: 'synthetic-test', messages, client, maxIterations: 5,
    tools: [def('write_file'), def('read_file')], onEvent: event => events.push(event),
    executors: { write_file: execute, read_file: execute, ...params.extra },
    ...params });
  return { events, calls, effects, messages, promise };
}

test('an exhausted deadline stops before model dispatch and memory retrieval', async () => {
  let recalls = 0;
  const log = play([{}], { userId: 'synthetic', startedAtMs: Date.now() - 1000, turnDeadlineMs: 5,
    recall: async () => { recalls++; return []; } });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'turn_deadline');
  assert.equal(log.calls.length, 0);
  assert.equal(recalls, 0);
  assert.equal(log.events.filter(e => e.code === 'turn_deadline').length, 1);
});

test('a queued turn at the exact deadline stops before dispatch', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const startedAtMs = Date.now();
  t.mock.timers.tick(45);
  const log = play([{ calls: [write()] }], { startedAtMs, turnDeadlineMs: 45 });
  const out = await log.promise;
  assert.equal(out.stoppedReason, 'turn_deadline');
  assert.equal(log.calls.length, 0);
  assert.equal(log.effects.length, 0);
  assert.equal(log.events.filter(e => e.code === 'turn_deadline').length, 1);
});

test('a slow provider receives cancellation and late tool requests have no effect', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let replied = false;
  const log = play([{
    async before() {
      started.resolve();
      await reply.promise; // Deliberately ignore cancellation and answer late.
      replied = true;
    },
    calls: [write()],
  }], { turnDeadlineMs: 45 });
  try {
    // Keep virtual time frozen through setup, even on a loaded runner.
    await Promise.race([started.promise, log.promise]);
    assert.equal(log.calls.length, 1, 'deadline test must reach the provider');
    const { signal } = log.calls[0];
    t.mock.timers.tick(44);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    const out = await log.promise;
    assert.equal(out.stoppedReason, 'turn_deadline');
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason.code, 'turn_deadline');
    assert.equal(replied, false, 'the waiter stopped independently of the provider');
  } finally {
    reply.resolve();
  }
  await nextTurn(); // Drain the late provider completion and its continuations.
  assert.equal(replied, true);
  assert.equal(log.effects.length, 0);
  assert.equal(log.calls.length, 1);
  assert.equal(log.events.filter(e => e.code === 'turn_deadline').length, 1);
  assert.equal(log.events.filter(e => e.type === 'final' || e.type === 'cancelled').length, 0);
});

// Freeze the tool clock until the exact operation under test is in flight.
// The response stays withheld even after the caller has stopped waiting.
function heldResponse(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  return {
    hold() { started.resolve(true); return reply.promise; },
    async expire(log, elapsed = 0) {
      assert.equal(await Promise.race([started.promise, log.promise]), true, 'the selected operation must start');
      t.mock.timers.tick(34 - elapsed);
      if (log.effects.length) assert.equal(log.effects[0].signal.aborted, false);
      t.mock.timers.tick(1);
      return log.promise;
    },
    async release() { reply.resolve(); await nextTurn(); },
  };
}

for (const readMs of [0, 34]) {
  const title = readMs ? 'a checkpoint read leaves only the remaining write allowance'
    : 'a lost tool response cannot cause a replay, a restore, or a sibling execution';
  test(title, { timeout: 5000 }, async t => {
    const response = heldResponse(t);
    let restores = 0, completed = 0, reads = 0;
    const log = play([{ calls: [write(), write('dos.txt')] }, { calls: [write()] }], {
      toolTimeoutOverrides: { write_file: 35 },
      extra: {
        __rawRead: async () => { reads++; t.mock.timers.tick(readMs); return Buffer.from('old'); },
        __rawWrite: async () => restores++,
      },
      execute: async () => { await response.hold(); completed++; return 'WROTE'; },
    });
    try {
      const out = await response.expire(log, readMs);
      assert.equal(out.stoppedReason, 'tool_outcome_unknown');
      assert.equal(reads, 1);
      assert.equal(log.effects.length, 1);
      assert.equal(log.effects[0].signal.aborted, true);
      assert.equal(log.effects[0].signal.reason.code, 'tool_timeout');
      assert.equal(log.calls.length, 1);
      assert.equal(out.steps[0].ok, false);
      assert.match(out.steps[0].resultPreview, /tool_timeout/);
      assert.equal(completed, 0);
    } finally {
      await response.release();
    }
    assert.equal(completed, 1);
    assert.equal(restores, 0);
    assert.equal(log.effects.length, 1);
    assert.equal(log.calls.length, 1);
    assert.equal(log.events.filter(e => e.type === 'tool_result').length, 1);
    assert.equal(log.events.filter(e => e.type === 'error' && e.retryable === false).length, 1);
    assert.equal(log.events.some(e => e.type === 'final'), false);
  });
}

test('a deadline that expires inside a checkpoint never starts its write after the late read', { timeout: 5000 }, async t => {
  const response = heldResponse(t);
  let reads = 0, completed = 0;
  const log = play([{ calls: [write()] }], {
    toolTimeoutOverrides: { write_file: 35 },
    extra: { __rawRead: async () => { reads++; await response.hold(); completed++; return Buffer.from('old'); } },
  });
  try {
    const out = await response.expire(log);
    assert.equal(out.stoppedReason, 'tool_timeout');
    assert.equal(completed, 0);
  } finally {
    await response.release();
  }
  assert.equal(reads, 1);
  assert.equal(completed, 1);
  assert.deepEqual(log.effects, []);
});

test('read timeout is reported to the model and another tool can still be used', { timeout: 5000 }, async t => {
  const response = heldResponse(t);
  const log = play([{ calls: [read()] }, { calls: [read('dos.txt')] }], {
    toolTimeoutOverrides: { read_file: 35 },
    execute: async (args) => { if (args.path === 'uno.txt') await response.hold(); return 'OK'; },
  });
  try {
    const out = await response.expire(log);
    assert.equal(out.stoppedReason, 'final');
    assert.deepEqual(out.steps.map(s => s.ok), [false, true]);
    assert.equal(log.effects[0].signal.aborted, true);
    assert.equal(log.effects[1].signal.aborted, false);
  } finally {
    await response.release();
  }
  assert.deepEqual(log.effects.map(e => e.args.path), ['uno.txt', 'dos.txt']);
});

// Exercise the real timer too, independently of model and checkpoint startup.
test('the real tool timer aborts a pending operation without waiting for its response', { timeout: 10000 }, async () => {
  const { createExecutionLimits } = require('../src/services/agent-runner/execution-limits');
  const limits = createExecutionLimits({ toolTimeoutOverrides: { read_file: 500 } });
  const reply = Promise.withResolvers();
  const start = Date.now();
  let signal, completed = false;
  try {
    await assert.rejects(limits.run(undefined, async current => {
      signal = current;
      await reply.promise;
      completed = true;
    }, 'read_file'), { code: 'tool_timeout' });
    assert.ok(Date.now() - start >= 500);
    assert.equal(signal.aborted, true);
    assert.equal(signal.reason.code, 'tool_timeout');
    assert.equal(completed, false);
  } finally {
    reply.resolve();
  }
  await nextTurn();
  assert.equal(completed, true);
});

test('Stop interrupts an uncooperative model without a false timeout or extra listeners', async () => {
  const parent = new AbortController();
  const start = Promise.withResolvers();
  const end = Promise.withResolvers();
  const log = play([{ before: () => { start.resolve(); return end.promise; }, calls: [write()] }], {
    signal: parent.signal, turnDeadlineMs: 4000,
  });
  await start.promise;
  parent.abort();
  const safety = setTimeout(end.resolve, 500);
  const startMs = Date.now();
  try {
    await assert.rejects(log.promise, { name: 'AbortError' });
    assert.ok(Date.now() - startMs < 400, 'cancel did not wait for the provider');
  } finally { clearTimeout(safety); end.resolve(); }
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
  assert.equal(log.events.filter(e => e.type === 'cancelled').length, 1);
  assert.equal(log.events.some(e => e.type === 'error' || e.type === 'final'), false);
  assert.deepEqual(log.effects, []);
});

test('failed calls consume a shared error budget before another sibling can launch', async () => {
  const log = play([{ calls: [write(), write('otro.txt'), read('tres.txt'), read('cuatro.txt')] }, { calls: [write('dos.txt')] }], {
    errorBudgetMax: 2, execute: async args => args.path === 'otro.txt' ? 'OK' : 'ERROR: simulado',
  });
  const result = await log.promise;
  assert.equal(log.calls.length, 1);
  assert.equal(log.effects.length, 3);
  assert.equal(result.stoppedReason, 'error_budget');
  assert.equal(log.events.filter(e => e.code === 'error_budget').length, 1);
});

test('the circuit applies only to the failing tool and is reset on another turn', async () => {
  const options = { toolCircuitThreshold: 1, execute: async args => args.path === 'uno.txt' ? 'ERROR: simulado' : 'OK' };
  const log = play([{ calls: [write()] }, { calls: [write('dos.txt'), read('tres.txt')] }], options);
  const result = await log.promise;
  assert.deepEqual(log.effects.map(e => e.args.path), ['uno.txt', 'tres.txt']);
  assert.match(result.steps[1].resultPreview, /circuit_open/);
  assert.equal(result.steps[2].ok, true);
  const next = play([{ calls: [write('dos.txt')] }], options);
  await next.promise;
  assert.equal(next.effects.length, 1);
});

test('a caller-supplied credit ceiling counts provider usage cumulatively, alongside a tighter token allowance', async () => {
  const script = [{ calls: [read()] }, { calls: [write('dos.txt')] }];
  for (const [tokenBudget, reason] of [[22, 'credit_ceiling'], [14, 'token_budget']]) {
    const log = play(script, { creditCeiling: 16, tokenBudget });
    const result = await log.promise;
    assert.equal(result.stoppedReason, reason);
    assert.equal(log.effects.length, 1);
    assert.equal(log.calls.length, 2);
    assert.equal(result.tokensUsed, 20);
    assert.equal(log.events.filter(e => e.code === reason).length, 1);
    assert.ok(log.calls[1].payload.max_tokens <= 6);
  }
});

test('the parent document runner rejects expired queue work before any model request', async () => {
  const { runAgentRunner } = require('../src/services/agent-runner');
  let count = 0;
  const client = { chat: { completions: { create: async () => { count++; throw new Error('unexpected call'); } } } };
  const result = await runAgentRunner({ files: [], instruction: 'Crea un documento de prueba',
    client, driver: 'local', persistMemory: false, turnDeadlineMs: 5, startedAtMs: Date.now() - 1000 });
  assert.equal(result.stoppedReason, 'turn_deadline');
  assert.deepEqual(result.outputs, []);
  assert.equal(count, 0);
});

test('a late provider cannot re-enter the document runner via its no-output retry loop', async () => {
  const { runAgentRunner } = require('../src/services/agent-runner');
  let requests = 0;
  const events = [];
  const delayed = Promise.withResolvers();
  let providerSignal;
  const client = { chat: { completions: { create: async (_body, options) => {
    requests++;
    providerSignal = options?.signal;
    await delayed.promise;
    return { choices: [{ message: { role: 'assistant', content: 'Resultado tardío' } }] };
  } } } };
  const safety = setTimeout(delayed.resolve, 8000);
  const result = await runAgentRunner({
    files: [], instruction: 'Crea un documento de prueba', client, driver: 'local',
    persistMemory: false, turnDeadlineMs: 3000, onEvent: event => events.push(event),
  }).finally(() => { clearTimeout(safety); delayed.resolve(); });
  assert.equal(result.stoppedReason, 'turn_deadline');
  assert.deepEqual(result.outputs, []);
  await wait(25);
  assert.equal(requests, 1);
  assert.equal(providerSignal?.aborted, true);
  assert.equal(events.some(e => e.type === 'final' || e.reason === 'no_valid_output'), false);
});

test('Stop during a tool interrupts the waiter and forbids late sibling work', async () => {
  const parent = new AbortController();
  const start = Promise.withResolvers();
  const end = Promise.withResolvers();
  const log = play([{ calls: [write(), read('otro.txt')] }], {
    signal: parent.signal,
    execute: async (_args, ctx) => { start.resolve(ctx.signal); return end.promise; },
  });
  const safety = setTimeout(() => end.resolve('TOO LATE'), 1000);
  try {
    const child = await start.promise;
    parent.abort();
    await assert.rejects(log.promise, { name: 'AbortError' });
    assert.equal(child.aborted, true);
  } finally { clearTimeout(safety); end.resolve('WROTE'); }
  await wait(15);
  assert.equal(log.effects.length, 1);
  assert.equal(log.calls.length, 1);
  assert.equal(log.events.filter(e => e.type === 'cancelled').length, 1);
  assert.equal(log.events.filter(e => e.type === 'tool_result' || e.type === 'final').length, 0);
  assert.equal(getEventListeners(parent.signal, 'abort').length, 0);
});

test('Stop reports completed model responses exactly once without mutating a shared abort reason', async () => {
  const controller = new AbortController();
  const reason = Object.freeze(Object.assign(new Error('stop'), { name: 'AbortError' }));
  const started = [Promise.withResolvers(), Promise.withResolvers()];
  const closed = [];
  const runs = started.map((ready, i) => play([
    { calls: [read()], usage: { prompt_tokens: 7 + i, completion_tokens: 2, total_tokens: 9 + i, hidden: 'do not capture' } },
    { calls: [read('dos.txt')], usage: { input_tokens: 3, output_tokens: 4 } },
  ], {
    signal: controller.signal,
    execute: async ({ path }) => {
      if (path === 'uno.txt') return 'una lectura';
      ready.resolve();
      return new Promise(() => {});
    },
    onCleanup: async () => { await wait(10); closed.push(i); if (i === 1) throw new Error('cleanup'); },
  }));
  await Promise.all(started.map(r => r.promise));
  controller.abort(reason);
  const results = await Promise.allSettled(runs.map(r => r.promise));
  assert.deepEqual(closed.sort(), [0, 1]);
  for (const [i, log] of runs.entries()) {
    const err = results[i].reason;
    assert.equal(err.name, 'AbortError');
    assert.notEqual(err, reason);
    const cancelled = log.events.filter(e => e.type === 'cancelled');
    assert.equal(cancelled.length, 1);
    assert.deepEqual(err.usage, {
      attempts: 2, responses: 2, reports: 2, splits: 2,
      promptTokens: 10 + i, completionTokens: 6, totalTokens: 16 + i,
    });
    assert.ok(Object.isFrozen(err.usage));
    assert.deepEqual(cancelled[0].reportedUsage, err.usage);
    assert.equal(log.effects.length, 2);
    assert.equal(log.events.some(e => e.type === 'final' || e.type === 'error'), false);
  }
});

test('a pending reply is left unknown on cancellation and cannot revise the report later', async () => {
  const controller = new AbortController();
  const start = Promise.withResolvers(), pending = Promise.withResolvers();
  const log = play([
    { calls: [read()], usage: { total_tokens: 18, prompt_tokens: -50, completion_tokens: '2' } },
    { calls: [read('segunda')], usage: {} },
    { before: () => { start.resolve(); return pending.promise; }, calls: [write()] },
  ], { signal: controller.signal });
  await start.promise;
  controller.abort();
  const [result] = await Promise.allSettled([log.promise]);
  pending.resolve();
  await wait(15);
  assert.deepEqual(result.reason.usage, {
    attempts: 3, responses: 2, reports: 1, splits: 0, promptTokens: 0, completionTokens: 0, totalTokens: 18,
  });
  assert.equal(log.effects.length, 2);
  assert.equal(log.events.filter(e => e.type === 'cancelled').length, 1);
  assert.equal(log.events.some(e => e.type === 'final' || e.type === 'error'), false);
});

test('an early Stop cleans only explicitly registered temporary entries via the caller adapter once', async () => {
  const controller = new AbortController();
  const paths = [];
  controller.abort();
  const log = play([{}], {
    signal: controller.signal,
    onCleanup() { throw new Error('ignored'); },
    tmpfsPaths: ['/tmp/sira-one', '/tmp/sira-one', '/tmp/sira-two', '/tmp/sira-x/../dir',
      '/etc/test', 'sira-x', '/tmp', '/tmp/sira-', '/tmp/other', '/tmp/sira-\0x', '/tmp/sira-x/f'],
    tmpfsUnlink: async path => { paths.push(path); throw new Error('ignored'); },
  });
  await assert.rejects(log.promise, err => err.name === 'AbortError' && err.usage.attempts === 0);
  assert.deepEqual(paths, ['/tmp/sira-one', '/tmp/sira-two']);
  assert.equal(log.events.filter(e => e.type === 'cancelled').length, 1);
  assert.equal(log.calls.length, 0);
});

test('optional cancel callbacks have a bounded wait and are skipped after success', { timeout: 2500 }, async () => {
  const controller = new AbortController();
  let closed = 0;
  const hooks = { onCleanup: () => { closed++; return new Promise(() => {}); },
    tmpfsPaths: ['/tmp/sira-one'], tmpfsUnlink: () => { closed++; } };
  await play([{}], hooks).promise;
  assert.equal(closed, 0);
  const log = play([{ before: () => controller.abort() }], { ...hooks, signal: controller.signal });
  await assert.rejects(log.promise, { name: 'AbortError' });
  assert.equal(closed, 2);
});

test('document Stop retains usage from the first pass when the output retry is in flight', async () => {
  const { runAgentRunner } = require('../src/services/agent-runner');
  const controller = new AbortController();
  const events = [];
  let calls = 0;
  const client = { chat: { completions: { create: async () => {
    calls++;
    if (events.some(e => e.reason === 'no_valid_output')) {
      controller.abort();
      return new Promise(() => {});
    }
    return { choices: [{ message: { role: 'assistant', content: 'Una explicación sin archivo' } }],
      usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 } };
  } } } };
  const task = runAgentRunner({
    files: [], instruction: 'Crea un documento de prueba', client, model: 'synthetic-test',
    driver: 'local', persistMemory: false, requireFileOutput: true,
    signal: controller.signal, onEvent: e => events.push(e),
  });
  await assert.rejects(task, err => {
    assert.equal(err.name, 'AbortError');
    assert.deepEqual(err.usage, { attempts: 2, responses: 1, reports: 1, splits: 1,
      promptTokens: 7, completionTokens: 2, totalTokens: 9 });
    return true;
  });
  assert.equal(calls, 2);
  assert.equal(events.filter(e => e.reason === 'no_valid_output').length, 1);
  const cancelled = events.filter(e => e.type === 'cancelled');
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].reportedUsage.totalTokens, 9);
});

test('the normal loop returns a frozen record of the same reported counters as Stop', async () => {
  const log = play([
    { calls: [read()], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 3 } },
    { calls: [read('dos.txt')], usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } },
    { usage: { total_tokens: 9 } },
  ]);
  const result = await log.promise;
  assert.equal(result.stoppedReason, 'final');
  assert.equal(log.effects.length, 2);
  assert.deepEqual(result.usage, { attempts: 3, responses: 3, reports: 3, splits: 2,
    promptTokens: 6, completionTokens: 5, totalTokens: 20 });
  assert.equal(Object.isFrozen(result.usage), true);
  assert.equal(result.canResume, false);
  assert.ok(Number.isFinite(result.firstContentMs) && result.firstContentMs >= 0);
  assert.equal(result.firstTokenMs, result.firstContentMs);
  assert.ok(result.turnEndMs >= result.firstContentMs);
  assert.equal(log.events.some(e => e.type === 'cancelled' || e.reportedUsage), false);
});

test('absent usage, no dispatch and token limits never fabricate a complete usage report', async () => {
  const expired = await play([], { startedAtMs: Date.now() - 100, turnDeadlineMs: 1 }).promise;
  assert.equal(expired.firstContentMs, null);
  assert.equal(expired.usage.attempts, 0);
  assert.ok(Number.isFinite(expired.turnEndMs));
  const missing = await play([{ usage: { other: 'unreported' } }]).promise;
  assert.deepEqual(missing.usage, { attempts: 1, responses: 1, reports: 0, splits: 0,
    promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  const limit = play([{ calls: [write()] }], { tokenBudget: 7 });
  const exhausted = await limit.promise;
  assert.equal(exhausted.stoppedReason, 'token_budget');
  assert.equal(limit.effects.length, 0);
  assert.equal(exhausted.usage.totalTokens, 10);
  assert.equal(exhausted.usage.responses, 1);
});

test('retries share counters only within one turn and earlier snapshots stay immutable', async () => {
  const { createTurnCancellation } = require('../src/services/agent-runner/turn-cancellation');
  const state = createTurnCancellation();
  const params = () => ({
    model: 'synthetic-test', tools: [], executors: {}, maxIterations: 1,
    messages: [{ role: 'user', content: 'Datos de ejemplo' }],
    client: { chat: { completions: { create: async () => ({
      choices: [{ message: { role: 'assistant', content: 'Listo' } }],
      usage: { total_tokens: 12 },
    }) } } },
  });
  const first = await runAgentLoop(params(), state);
  const [next, unrelated] = await Promise.all([runAgentLoop(params(), state), runAgentLoop(params())]);
  assert.equal(first.usage.totalTokens, 12);
  assert.equal(next.usage.totalTokens, 24);
  assert.equal(unrelated.usage.totalTokens, 12);
  assert.equal(next.usage.attempts, 2);
  assert.equal(next.firstContentMs, first.firstContentMs);
  assert.ok(next.turnEndMs >= first.turnEndMs);
  assert.deepEqual(state.stop().usage, next.usage);
});
