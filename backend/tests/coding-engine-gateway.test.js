'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { collectResponse, createModelGateway } = require('../src/services/codex/engine/model-gateway');

const chunk = (delta, finish = null, more = {}) => ({ choices: [{ index: 0, delta, finish_reason: finish }], ...more });
async function* stream(...chunks) { yield* chunks; }
const callOf = (index, id, name, args) => ({ index, ...(id ? { id, type: 'function' } : {}), function: { ...(name ? { name } : {}), arguments: args } });

/** The model of the turn: each request takes the next answer. */
function gatewayOf(answers, options = {}) {
  const requests = [];
  const create = async (payload, limits) => {
    requests.push({ payload, limits });
    const next = answers[requests.length - 1];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(limits) : next;
  };
  const gateway = createModelGateway({ client: { chat: { completions: { create } } }, model: 'grok-4.7', provider: 'xAI', maxOutput: 8_000, ...options });
  async function ask(messages, { signal = new AbortController().signal, main, tools } = {}) {
    const told = [];
    await gateway.respond({ body: { messages, ...(tools ? { tools } : {}) }, main }, { signal, progress: (value) => told.push(value) });
    const calls = told.flatMap(({ choices }) => choices[0]?.delta.tool_calls ?? []);
    return { told, calls, text: told[0].choices[0].delta.content, finish: told.find(({ choices }) => choices[0]?.finish_reason)?.choices[0].finish_reason };
  }
  return { gateway, requests, ask };
}

test('pieces of one answer become the answer, whatever way the provider cuts them', async () => {
  const usage = { prompt_tokens: 5, completion_tokens: 3 };
  const { message, finish } = await collectResponse(stream(
    chunk({ role: 'assistant', content: 'Ho' }), chunk({ content: 'la', reasoning_content: 'pienso' }),
    chunk({ tool_calls: [callOf(0, 'a', 'read', '{"path":')] }), chunk({ tool_calls: [callOf(0, null, null, '"x"}')] }),
    chunk({ tool_calls: [callOf(0, 'b', 'read', '{}')] }), chunk({}, 'tool_calls'), { choices: [], usage },
  ));
  assert.equal(message.content, 'Hola');
  assert.equal(message.reasoning_content, 'pienso');
  assert.deepEqual(message.tool_calls.map((call) => [call.id, call.function.arguments]), [['a', '{"path":"x"}'], ['b', '{}']], 'two calls under the same index');
  assert.equal(finish, 'tool_calls');
});

test('an answer that was cut never reaches a tool', async () => {
  const { gateway, ask } = gatewayOf([stream(chunk({ tool_calls: [callOf(0, 'a', 'write', '{"path":"a"')] }))]);
  await assert.rejects(ask([{ role: 'user', content: 'hola' }]), { code: 'model_failed', detail: { status: 502, headers: {} } });
  assert.equal(gateway.steps(), 0);
  assert.equal(gateway.lastError().code, 'model_response_incomplete');
});

test('the request is for the chosen model, and its own words come back untouched', async () => {
  const signed = [{ type: 'thinking', thinking: '…', signature: 'FIRMA' }];
  const first = stream(chunk({ content: 'Leo.', reasoning_content: 'plan' }), chunk({ tool_calls: [callOf(0, '0', 'read', '{}')] }), chunk({}, 'tool_calls', { _anthropicContent: signed, _anthropicModel: 'x' }));
  const second = { choices: [{ message: { role: 'assistant', content: 'Listo.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
  const spent = [];
  const answered = [];
  const { gateway, requests, ask } = gatewayOf([first, second], { effort: { reasoning_effort: 'high' }, onUsage: (usage) => spent.push(usage), onAnswered: (messages) => answered.push(messages.length) });
  const system = { role: 'system', content: 'S' };
  const user = { role: 'user', content: 'hola' };
  const { calls, text, finish } = await ask([system, user], { tools: [{ type: 'function', function: { name: 'read' } }] });
  assert.deepEqual([text, finish, calls.length], ['Leo.', 'tool_calls', 1]);
  assert.match(calls[0].id, /^call_/, 'the engine gets an id of its own');
  const { payload, limits } = requests[0];
  assert.deepEqual([payload.model, payload.reasoning_effort, payload.max_tokens, payload.tool_choice, limits.maxRetries], ['grok-4.7', 'high', 8_000, 'auto', 0]);

  // The engine repeats what it kept, with its own ids.
  await ask([system, user, { role: 'assistant', content: 'Leo.', tool_calls: calls }, { role: 'tool', tool_call_id: calls[0].id, content: 'uno' }]);
  const [, , said, result] = requests[1].payload.messages;
  assert.equal(said.reasoning_content, 'plan');
  assert.equal(said._anthropicContent, signed);
  assert.equal(said.tool_calls[0].id, '0');
  assert.equal(result.tool_call_id, '0');
  assert.equal(gateway.steps(), 2);
  assert.equal(spent.length, 1);
  assert.deepEqual(answered, [2, 4]);
});

test('calls written inside the text are calls', async () => {
  const { ask } = gatewayOf([{ choices: [{ message: { role: 'assistant', content: '<tool_call>{"name":"read","arguments":{"path":"a.js"}}</tool_call>' }, finish_reason: 'stop' }] }]);
  const { calls, finish } = await ask([{ role: 'user', content: 'lee' }]);
  assert.equal(calls[0]?.function.name, 'read');
  assert.equal(finish, 'tool_calls');
});

test('no balance is told as such, and a wait keeps its time', async () => {
  const broke = Object.assign(new Error('402 Insufficient Balance'), { status: 402 });
  const busy = Object.assign(new Error('slow down'), { status: 429, headers: { 'retry-after': '7' } });
  const { gateway, ask } = gatewayOf([busy, broke], { provider: `Ejemplo-${process.pid}` });
  await assert.rejects(ask([]), { detail: { status: 429, headers: { 'retry-after': '7' } } });
  await assert.rejects(ask([]), { detail: { status: 402, headers: {} } });
  assert.equal(gateway.lastError(), broke);
});

test('a provider that goes silent is a failure of the model; Detener is not', async () => {
  const stop = new AbortController();
  const never = ({ signal }) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); });
  const stopped = (limits) => { setImmediate(() => stop.abort()); return never(limits); };
  const told = [];
  const { gateway, requests, ask } = gatewayOf([never, stopped], { silenceMs: 40, onResponse: (info) => told.push(info) });
  await assert.rejects(ask([]), { code: 'model_failed', detail: { status: 504, headers: {} } });
  assert.deepEqual([told[0].timedOut, told[0].aborted], [true, false]);

  await assert.rejects(ask([], { signal: stop.signal }));
  assert.equal(told[1].aborted, true);
  await assert.rejects(ask([], { signal: stop.signal }));
  assert.equal(requests.length, 2, 'nothing is asked after Detener');
  assert.equal(gateway.lastError().code, 'model_timeout', 'the last failure is still the one of the model');
});

test('the work of a helper is paid but is not a step of the chat', async () => {
  const said = () => ({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  const seen = [];
  const { gateway, ask } = gatewayOf([said(), said()], { onCall: () => seen.push('call'), onAnswered: () => seen.push('answered'), onUsage: () => seen.push('usage') });
  await ask([], { main: false });
  assert.deepEqual([seen, gateway.steps()], [['usage'], 0]);
  await ask([]);
  assert.deepEqual([seen, gateway.steps()], [['usage', 'call', 'usage', 'answered'], 1]);
});
