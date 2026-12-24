'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runOrchestrator, runOrchestratorForChat } = require('../src/services/agent-runner/orchestrator');
const { wrapClientWithBudgets, createBudgetTracker } = require('../src/services/agent-runner/orchestrator/budget');

const instruction = 'Analiza los datos y luego investiga los resultados de la encuesta ficticia.';
const plan = { nodes: [{ id: 'analisis', role: 'data_analyst', goal: 'Examina los datos', dependsOn: [],
  budget: { maxTokens: 5000, maxIterations: 5 } }] };
const finish = { role: 'assistant', content: 'Análisis completo.' };
const write = { role: 'assistant', content: null, tool_calls: [{ type: 'function', id: 'file-1',
  function: { name: 'write_file', arguments: JSON.stringify({ path: 'outputs/borrador.md', content: 'Control negativo' }) },
}] };
function scenario(script, options = {}) {
  const events = [], calls = [];
  const client = { chat: { completions: { async create(request) {
    calls.push(request);
    const [message, usage] = script[calls.length - 1] || [finish, { total_tokens: 1 }];
    return { choices: [{ message }], usage };
  } } } };
  const params = { instruction, client, driver: 'local', onEvent: event => events.push(event), plannerFn: async () => plan, ...options };
  return { params, events, calls };
}

for (const [cap, reason] of [[{ tokenBudget: 19 }, 'token_budget'], [{ creditCeiling: 17 }, 'credit_ceiling']]) {
  test('planning and specialists share ' + reason + ' and the last response cannot launch a write', async () => {
    const { params, events, calls } = scenario([
      [finish, { input_tokens: 4, output_tokens: 5 }],
      [write, { prompt_tokens: 8, completion_tokens: 2 }],
    ], {
      ...cap,
      plannerFn: async ({ client }) => {
        await client.chat.completions.create({ max_tokens: 8000 });
        return plan;
      },
    });
    const out = await runOrchestrator(params);
    assert.equal(out.stoppedReason, reason);
    assert.equal(out.ok, false);
    assert.equal(out.tokensUsed, 19);
    assert.equal(calls.length, 2);
    const limit = Object.values(cap)[0];
    assert.deepEqual(calls.map(c => c.max_tokens), [limit, limit - 9]);
    assert.equal(events.some(e => e.type === 'tool_call'), false);
    assert.deepEqual(out.outputs, []);
  });
}

test('an explicit ceiling with missing usage stops without tool execution or saving', async () => {
  const { params, events, calls } = scenario([[write]], { creditCeiling: 17 });
  let wrote = false;
  const out = await runOrchestratorForChat({ ...params, persist: async () => { wrote = true; return []; } });
  assert.equal(out.stoppedReason, 'token_usage_unavailable');
  assert.equal(wrote, false);
  assert.equal(calls.length, 1);
  assert.equal(events.some(e => e.type === 'tool_call' || e.type === 'outputs'), false);
});

test('a provider overrun of the plan token cap is charged, not executed', async () => {
  const { params, events, calls } = scenario([[write, { total_tokens: 2, prompt_tokens: 1200, completion_tokens: 7 }]],
    { runBudget: { maxTokens: 1100 } });
  const out = await runOrchestrator(params);
  assert.equal(out.stoppedReason, 'budget_exceeded');
  assert.equal(out.tokensUsed, 1207);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].max_tokens, 1100);
  assert.equal(events.filter(e => e.type === 'budget_exceeded').length, 1);
  assert.equal(events.some(e => e.type === 'tool_call'), false);
});

test('remaining output allowances are reserved across overlapping requests and released on failure', async () => {
  const tracker = createBudgetTracker({ scope: 'run', maxIterations: 10, maxTokens: 300 });
  const requests = [], wait = Promise.withResolvers();
  const client = { describe: () => ({ provider: 'openai' }), chat: { completions: {
    create: async request => {
      requests.push(request);
      if (requests.length === 1) return wait.promise;
      if (requests.length === 3) throw new Error('synthetic');
      return { usage: { total_tokens: 10 } };
    },
  } } };
  const wrapped = wrapClientWithBudgets(client, [tracker]);
  const original = { max_completion_tokens: 240 };
  const first = wrapped.chat.completions.create(original);
  await wrapped.chat.completions.create(original);
  assert.equal(requests[1].max_completion_tokens, 60);
  assert.equal(requests[1].max_tokens, undefined);
  assert.equal(original.max_completion_tokens, 240);
  wait.resolve({ usage: { total_tokens: 50 } });
  await first;
  await assert.rejects(wrapped.chat.completions.create(original), /synthetic/);
  await wrapped.chat.completions.create({ max_tokens: 700 });
  assert.equal(requests.at(-1).max_tokens, 240);
  assert.equal(wrapped.describe().provider, 'openai');
  assert.equal(tracker.state.tokensUsed, 70);
  assert.equal(tracker.state.iterationsUsed, 4);
});

test('expired queued work ends before planning or invoking a model', async () => {
  let plans = 0;
  const { params, calls, events } = scenario([], {
    startedAtMs: Date.now() - 2000, turnDeadlineMs: 100,
    plannerFn: async () => { plans++; return plan; },
  });
  const out = await runOrchestrator(params);
  assert.equal(out.stoppedReason, 'turn_deadline');
  assert.equal(plans, 0);
  assert.equal(calls.length, 0);
  assert.equal(events.some(e => e.type === 'node_start'), false);
});

for (const stop of ['abort', 'deadline']) {
  test('a non-cooperating planner cannot keep a turn active after ' + stop, async () => {
    const abort = new AbortController();
    const start = Promise.withResolvers(), release = Promise.withResolvers();
    const { params, calls, events } = scenario([], {
      signal: abort.signal, turnDeadlineMs: stop === 'deadline' ? 60 : 12_000,
      plannerFn: ({ signal }) => { start.resolve(signal); return release.promise; },
    });
    const done = runOrchestrator(params).then(result => result.stoppedReason, err => err.name);
    const childSignal = await start.promise;
    const timer = setTimeout(() => release.resolve(plan), 700);
    try {
      const now = Date.now();
      if (stop === 'abort') abort.abort();
      assert.equal(await done, stop === 'abort' ? 'AbortError' : 'turn_deadline');
      assert.ok(Date.now() - now < 550);
      assert.ok(childSignal.aborted);
      assert.equal(events.filter(e => e.type === 'cancelled').length, stop === 'abort' ? 1 : 0);
      assert.equal(events.filter(e => e.code === 'turn_deadline').length, stop === 'deadline' ? 1 : 0);
    } finally {
      clearTimeout(timer);
      release.resolve(plan);
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(events.some(e => e.type === 'node_start' || e.type === 'plan_ready'), false);
    assert.equal(calls.length, 0);
  });
}

test('specialists inherit the caller deadline and narrower tool controls without a fresh turn budget', async t => {
  const controls = { startedAtMs: Date.now() - 150, turnDeadlineMs: 14_000, toolTimeoutOverrides: { read_file: 150 },
    errorBudgetMax: 3, toolCircuitThreshold: 2, repairMaxAttempts: 1 };
  const actual = [];
  t.mock.method(require('../src/services/agent-runner'), 'runAgentRunner', async params => {
    actual.push(Object.fromEntries(Object.keys(controls).map(key => [key, params[key]])));
    return { stoppedReason: 'tool_outcome_unknown', finalText: '', outputs: [] };
  });
  const { params } = scenario([], { ...controls });
  const result = await runOrchestratorForChat(params);
  assert.deepEqual(actual, [controls]);
  assert.equal(result.stoppedReason, 'tool_outcome_unknown');
});

test('using a best-effort estimate is explicitly distinguishable from provider counts', async () => {
  for (const [usage, expected] of [[undefined, 1], [{ input_tokens: 4, output_tokens: 5 }, 0]]) {
    const { params } = scenario([[finish, usage]]);
    const run = await runOrchestrator(params);
    assert.equal(run.ok, true);
    assert.equal(run.estimatedResponses, expected);
    if (!expected) assert.equal(run.tokensUsed, 9);
  }
});

const missing = { role: 'assistant', content: null, tool_calls: [{ type: 'function', id: 'file-2',
  function: { name: 'read_file', arguments: JSON.stringify({ path: 'uploads/absent.txt' }) },
}] };

test('a second specialist cannot reset the remaining failed-tool allowance', async () => {
  const { params, calls } = scenario([[missing], [finish], [missing], [finish]], {
    errorBudgetMax: 2,
    plannerFn: () => ({ nodes: [...plan.nodes, { ...plan.nodes[0], id: 'b', goal: 'Contrasta datos', dependsOn: ['analisis'] }] }),
  });
  const result = await runOrchestrator(params);
  assert.equal(result.stoppedReason, 'error_budget');
  assert.deepEqual(result.steps.map(s => [s.node, s.tool, s.ok]), [['analisis', 'read_file', false], ['b', 'read_file', false]]);
  assert.equal(calls.length, 3);
});

test('explicit turn exhaustion during optional review remains a full stop before saving', async () => {
  let saves = 0;
  const preview = { role: 'assistant', content: null, tool_calls: [{ type: 'function', id: 'file-3',
    function: { name: 'render_preview', arguments: JSON.stringify({ path: 'outputs/borrador.md' }) },
  }] };
  const { params, calls, events } = scenario([
    [write, { total_tokens: 2 }], [preview, { total_tokens: 1 }], [finish, { total_tokens: 4 }], [finish, { total_tokens: 5 }],
  ], {
    tokenBudget: 12, persist: async () => { saves++; return []; },
    plannerFn: () => ({ nodes: [{ ...plan.nodes[0], role: 'document_editor', id: 'doc', goal: 'Crea un borrador Markdown.' }] }),
  });
  const result = await runOrchestratorForChat(params);
  assert.equal(events.filter(e => e.type === 'node_start').at(-1)?.role, 'verifier');
  assert.equal(calls.length, 4);
  assert.equal(result.stoppedReason, 'token_budget');
  assert.equal(saves, 0);
  assert.equal(result.tokensUsed, 12);
  assert.equal(result.estimatedResponses, 0);
});

test('a chat with an expired deadline never queries attachments or conversation context', async () => {
  let reads = 0;
  const prisma = new Proxy({}, { get() { reads++; return undefined; } });
  const { params } = scenario([], { prisma, userId: 'owner', chatId: 'chat', fileIds: ['f'],
    startedAtMs: Date.now() - 1000, turnDeadlineMs: 100 });
  const result = await runOrchestratorForChat(params);
  assert.equal(result.stoppedReason, 'turn_deadline');
  assert.equal(reads, 0);
});

test('a capped request forwards just the stricter completion field and preserves the input', async () => {
  let payload;
  const tracker = createBudgetTracker({ scope: 'run', maxIterations: 2, maxTokens: 300 });
  const wrapped = wrapClientWithBudgets({ chat: { completions: {
    create: async args => { payload = args; return { usage: { total_tokens: 4 } }; },
  } } }, [tracker]);
  const original = { max_completion_tokens: 500, max_tokens: 15 };
  await wrapped.chat.completions.create(original);
  assert.deepEqual(payload, { max_completion_tokens: 15 });
  assert.deepEqual(original, { max_completion_tokens: 500, max_tokens: 15 });
});

const { steer, isOrchestratorRunActive } = require('../src/services/agent-runner/orchestrator');
const { steerAgentOrchestratorRun } = require('../src/services/agent-runner');
const scope = { userId: 'owner', chatId: 'shared' };
function investigation(id, ...dependencies) {
  return { ...plan.nodes[0], id, role: 'researcher', dependsOn: dependencies };
}

test('live notes require the full owner and chat, and a duplicate cannot replace the active run', async () => {
  const runId = 'turn-overlap';
  const entered = Promise.withResolvers(), resume = Promise.withResolvers(), plans = [];
  const first = scenario([], {
    ...scope, runId,
    plannerFn: async ({ phase, steering }) => {
      plans.push({ phase, steering });
      if (phase === 'initial') { entered.resolve(); await resume.promise; }
      return { nodes: [investigation('only')] };
    },
  });
  const running = runOrchestrator(first.params);
  await entered.promise;
  try {
    const duplicate = scenario([], { ...scope, runId });
    const rejected = await runOrchestrator(duplicate.params);
    assert.equal(rejected.stoppedReason, 'orchestration_conflict');
    assert.equal(duplicate.calls.length, 0);
    assert.equal(isOrchestratorRunActive(runId, scope), true);
    for (const foreign of [undefined, {}, { userId: 'owner' }, { ...scope, userId: 'peer' }, { ...scope, chatId: 'other' }]) {
      assert.equal(isOrchestratorRunActive(runId, foreign), false);
      assert.equal(steer(runId, 'invalid private context', foreign), false);
    }
    for (const other of [{ ...scope, userId: 'peer' }, { ...scope, chatId: 'other' }]) {
      const independent = scenario([], { ...other, runId, plannerFn: async () => ({ nodes: [investigation('independent')] }) });
      assert.equal((await runOrchestrator(independent.params)).ok, true);
      assert.equal(isOrchestratorRunActive(runId, scope), true);
    }
    assert.equal(steer(runId, 'x'.repeat(2_001), scope), false);
    assert.equal(steer(runId, { text: 'bad shape' }, scope), false);
    assert.equal(steerAgentOrchestratorRun(runId, 'Solo datos del vivero', scope), true);
    assert.equal(steer(runId, '  Solo datos del vivero  ', scope), true);
  } finally {
    resume.resolve();
    await running;
  }
  assert.deepEqual(plans, [
    { phase: 'initial', steering: [] }, { phase: 'replan', steering: ['Solo datos del vivero'] },
  ]);
  assert.equal(isOrchestratorRunActive(runId, scope), false);
  assert.doesNotMatch(JSON.stringify(first.calls), /invalid private context/);
  assert.equal(first.calls.length, 1);
});

test('a correction while replanning reaches the next unfinished specialist and cannot restart completed work', async () => {
  const runId = 'turn-correction', recorded = [], choices = [];
  const group = scenario([], {
    runId, ...scope, maxNodes: 2,
    plannerFn: async ({ phase, maxNodes, steering }) => {
      if (phase === 'initial') return { nodes: [investigation('a'), investigation('b', 'a')] };
      recorded.push({ maxNodes, steering });
      if (recorded.length === 1) choices.push(steer(runId, 'Corrige a 2026', scope));
      return { nodes: [investigation('b', 'a')] };
    },
    onEvent: ev => {
      if (ev.type === 'node_done') choices.push(steer(runId, ev.node === 'a' ? 'Separa por zona' : 'Tarde', scope));
    },
  });
  const out = await runOrchestrator(group.params);
  assert.equal(out.ok, true);
  assert.deepEqual(choices, [true, true, false]);
  assert.deepEqual(recorded, [
    { maxNodes: 1, steering: ['Separa por zona'] },
    { maxNodes: 1, steering: ['Separa por zona', 'Corrige a 2026'] },
  ]);
  assert.equal(group.calls.length, 2);
  assert.match(JSON.stringify(group.calls[1]), /Corrige a 2026/);
});

test('a replacement plan cannot expand the original task limit', async () => {
  const runId = 'bounded-replan';
  const group = scenario([], {
    runId, maxNodes: 2,
    plannerFn: async ({ phase }) => ({ nodes: phase === 'initial'
      ? [investigation('a'), investigation('b', 'a')]
      : [investigation('b', 'a'), investigation('c', 'b')] }),
    onEvent: ev => { if (ev.type === 'node_done' && ev.node === 'a') steer(runId, 'Compara los datos'); },
  });
  const out = await runOrchestrator(group.params);
  assert.equal(out.stoppedReason, 'plan_failed');
  assert.equal(group.calls.length, 1);
  assert.equal(isOrchestratorRunActive(runId), false);
});

test('live note limits apply to the entire execution, including nested corrections', async () => {
  const runId = 'bounded-corrections', accepted = [];
  const group = scenario([], {
    runId,
    plannerFn: async ({ steering }) => {
      accepted.push(steer(runId, 'Corrección ' + steering.length));
      return { nodes: [investigation('a')] };
    },
  });
  const result = await runOrchestrator(group.params);
  assert.equal(result.ok, true);
  assert.deepEqual(accepted, [...Array(8).fill(true), false]);
  assert.equal(group.calls.length, 1);
  assert.equal(isOrchestratorRunActive(runId), false);
});
