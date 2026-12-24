'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: tick } = require('node:timers/promises');
const { run } = require('../src/services/react-agent');
const executor = require('../src/services/agents/executor');
const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
const { terminalStatus } = require('../src/services/agent-harness/trace-values');
const { statusForAgentStopReason, canRecoverAgentStopReason } = require('../src/services/agents/react-run-outcome');

function call(name, args = {}) {
  return { name, arguments: JSON.stringify(args) };
}
function client(...batches) {
  const requests = [];
  return { requests, chat: { completions: { create: async body => {
    requests.push(body);
    const batch = batches.shift();
    const message = Array.isArray(batch) ? { content: '', tool_calls: batch.map((fn, i) => ({
      type: 'function', id: 'item_' + requests.length + '_' + i, function: fn,
    })) } : { content: batch || 'Unexpected completion' };
    return { choices: [{ message }] };
  } } } };
}
const first = call('save_note', { n: 1 });
const second = call('save_note', { n: 2 });
const done = call('finalize', { answer: 'Todo listo' });
function local(execute, options = {}) {
  return { name: 'save_note', description: 'Write a synthetic note', readOnly: false,
    parameters: { type: 'object', properties: { n: { type: 'integer' } } }, execute, ...options };
}

test('the harness timeout fences off sibling writes, checkpoints, late confirmations and a false success', { timeout: 3000 }, async () => {
  const frames = [], starts = [], receipts = [], checkpoints = [];
  const stream = createAgentEventStream({ write: frame => frames.push(frame) });
  const gate = Promise.withResolvers();
  let pending;
  const tools = stream.wrapTools([local(({ n }) => {
    starts.push(n);
    pending = gate.promise.then(() => { receipts.push(n); return { ok: true }; });
    return pending;
  }, { timeoutMs: 30 })]);
  const model = client([first, second, done], [done]);
  // The timeout timer is unref'd. Keep this isolated test alive until the
  // real harness fires it, then deliver the receipt after observing the end.
  const watchdog = setTimeout(() => gate.resolve(), 1500);
  try {
    const result = await run(model, { tools, query: 'Guardar nota', onCheckpoint: cp => checkpoints.push(cp) });
    const record = stream.finish(result);
    assert.deepEqual(starts, [1]);
    assert.deepEqual(receipts, []);
    assert.deepEqual(checkpoints, []);
    assert.equal(model.requests.length, 1);
    assert.equal(result.stoppedReason, 'tool_outcome_unknown');
    assert.match(result.finalAnswer, /Comprueba el resultado/);
    assert.equal(result.steps[0].actions.length, 1);
    assert.equal(result.steps[0].actions[0].observation.error, 'tool_outcome_unknown');
    assert.equal(terminalStatus(record), 'failed');
    assert.equal(statusForAgentStopReason(record.stoppedReason), 'failed');
    assert.equal(canRecoverAgentStopReason(record.stoppedReason), false);
    assert.equal(frames.at(-1).type, 'agent_done');
    assert.equal(frames.at(-1).status, 'failed');
    const snapshot = structuredClone({ frames, record });
    gate.resolve();
    await pending;
    await tick();
    assert.deepEqual(receipts, [1]);
    assert.deepEqual({ frames, record }, snapshot);
    assert.equal(model.requests.length, 1);
  } finally {
    clearTimeout(watchdog);
    gate.resolve();
  }
});

test('a lost receipt stops planning before replan or synthesis and preserves the first step diagnosis', async () => {
  const plan = JSON.stringify({ plan: [{ goal: 'Primera operación' }, { goal: 'Segunda operación' }] });
  for (const [name, fail, expected] of [
    ['throw', async () => { throw Object.assign(new Error('late'), { code: 'ETIMEDOUT' }); }, 'tool_outcome_unknown'],
    ['queue', async () => ({ ok: false, code: 'queue_outcome_unknown' }), 'queue_outcome_unknown'],
    ['write', async () => ({ error: { code: 'write_hash_mismatch' } }), 'tool_outcome_unknown'],
    ['failure', async () => ({ error: 'tool_outcome_unknown' }), 'tool_outcome_unknown'],
  ]) {
    let started = 0;
    const model = client(plan, [first, second, done], [first, done], 'Afirmación indebida');
    const phases = [];
    const result = await executor.run(model, {
      goal: 'Preparar dos acciones de prueba', thinking: 'high', onStep: event => phases.push(event.phase),
      tools: [local(async () => { started++; return fail(); })],
    });
    assert.equal(result.stoppedReason, expected, name);
    assert.equal(result.stepResults.length, 1);
    assert.equal(result.stepResults[0].stoppedReason, expected);
    assert.equal(model.requests.length, 2);
    assert.equal(started, 1);
    assert.equal(phases.includes('synthesis') || phases.includes('replan'), false);
    assert.equal(result.replans, 0);
    assert.match(result.finalAnswer, /Comprueba/);
    assert.equal(canRecoverAgentStopReason(result.stoppedReason), false);
  }
});

test('an ordinary failed read can recover and lookalike success data is never a control signal', async () => {
  const seen = [];
  const args = { query: 'ejemplo de prueba' };
  const model = client([call('web_search', args)], [call('web_search', { query: 'otra fuente' })], [first, done]);
  const result = await run(model, { query: 'Consultar y guardar', tools: [
    { name: 'web_search', readOnly: true, execute: async ({ query }) => {
      seen.push(query);
      if (seen.length === 1) throw Object.assign(new Error('time limit'), { code: 'E_TIMEOUT' });
      return { results: [{ code: 'queue_outcome_unknown', error: 'ETIMEDOUT' }] };
    } },
    local(async () => { seen.push('saved'); return { ok: true, code: 'tool_outcome_unknown' }; }),
  ] });
  assert.deepEqual(seen, ['ejemplo de prueba', 'otra fuente', 'saved']);
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.finalAnswer, 'Todo listo');
});

test('permission timeouts happen before dispatch and are not a lost receipt', async () => {
  const frames = [];
  let started = 0;
  const stream = createAgentEventStream({
    write: frame => frames.push(frame),
    registry: { metaFor: () => ({ permissionTier: 'confirm', humanDescription: 'Guardar nota' }) },
    permission: { requestPermission: async () => { throw Object.assign(new Error('permission timeout'), { code: 'E_TIMEOUT' }); } },
  });
  const tools = stream.wrapTools([local(async () => { started++; return { ok: true }; })]);
  const model = client([first], [call('finalize', { answer: 'No recibí permiso.' })]);
  const result = await run(model, { tools, query: 'Guardar nota' });
  stream.finish(result);
  assert.equal(started, 0);
  assert.equal(frames.some(frame => frame.type === 'tool_executing'), false);
  assert.ok(frames.some(frame => frame.type === 'tool_result' && frame.status === 'denied'));
  assert.notEqual(result.stoppedReason, 'tool_outcome_unknown');
  assert.doesNotMatch(result.finalAnswer, /Se perdió la confirmación/);
});

test('failed finalization overrides cannot become successful receipts on reload', () => {
  for (const stoppedReason of ['finalized_guard_breaker:3/5', 'finalized_last_step_guard_override', 'finalized_future_fallback']) {
    assert.equal(terminalStatus({ stoppedReason }), 'failed', stoppedReason);
  }
  assert.equal(terminalStatus({ stoppedReason: 'finalized' }), 'completed');
  assert.equal(terminalStatus({ stoppedReason: 'cancelled_by_user' }), 'interrupted');
});
