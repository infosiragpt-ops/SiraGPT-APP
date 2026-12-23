'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runAgentLoop } = require('../src/services/agent-runner/loop');
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');

const tool = name => ({
  type: 'function', function: { name, parameters: { type: 'object', additionalProperties: false,
    properties: { path: { type: 'string' }, content: { type: 'string' }, token: { type: 'string' } },
    required: ['path', 'content'] } },
});
const call = (args, name = 'write_file') => ({ toolCalls: [{ name, args }] });
const answer = { content: 'Listo' };
const preview = call({ path: 'informe.txt' }, 'render_preview');
const good = { path: 'informe.txt', content: 'Hola' };
const bad = { path: 'otro.txt' };
async function play(turns, params = {}) {
  const calls = [], effects = [], events = [], receipts = [];
  const client = createScriptedClient(turns);
  const send = client.chat.completions.create;
  client.chat.completions.create = async payload => {
    const step = turns[calls.length] || {};
    calls.push(payload.max_tokens || payload.max_completion_tokens);
    const response = await send(payload);
    if (step.usage) response.usage = step.usage;
    if (step.truncated) response.choices[0].finish_reason = 'length';
    return response;
  };
  const execute = async args => { effects.push(args); return { success: true, token: 'synthetic-result' }; };
  const messages = [{ role: 'user', content: 'Haz una copia de prueba' }];
  const result = await runAgentLoop({ client, model: 'local-test', messages,
    tools: [tool('write_file'), tool('create_note'), { type: 'function', function: { name: 'render_preview' } }],
    executors: { write_file: execute, create_note: execute, render_preview: async () => 'Preview' },
    onEvent: e => events.push(e), persistStep: step => receipts.push(step), maxIterations: 6, ...params });
  return { result, calls, effects, events, receipts, messages };
}

test('turn allowance is cumulative and each request can only reserve its remaining allowance', async () => {
  const log = await play([
    { ...call(good), usage: { total_tokens: 35, prompt_tokens: 25, completion_tokens: 10 } },
    { ...call({ ...good, path: 'dos.txt' }), usage: { input_tokens: 60, output_tokens: 5 } }, answer,
  ], { tokenBudget: 100 });
  assert.equal(log.result.stoppedReason, 'token_budget');
  assert.deepEqual(log.calls, [100, 65]);
  assert.equal(log.effects.length, 1);
  assert.equal(log.receipts.length, 1);
  assert.equal(log.events.filter(e => e.code === 'token_budget').length, 1);
});

test('a truncated tool request consumes allowance before a provider retry or execution', async () => {
  const log = await play([{ ...call(good), usage: { total_tokens: 80 }, truncated: true }, call(good), answer], { tokenBudget: 75 });
  assert.equal(log.result.stoppedReason, 'token_budget');
  assert.equal(log.effects.length, 0);
  assert.equal(log.calls.length, 1);
});

test('a write is never completed with a missing argument from a previous successful write', async () => {
  const log = await play([call(good), call(bad), answer], { repairMaxAttempts: 1 });
  assert.deepEqual(log.effects, [good]);
  assert.equal(log.result.stoppedReason, 'tool_repair_exhausted');
  assert.equal(log.calls.length, 2);
});

test('one tool cannot evade its own repair cap through successful sibling actions', async () => {
  const log = await play([call(bad), call(good, 'create_note'), call(bad), answer], { repairMaxAttempts: 2 });
  assert.equal(log.result.stoppedReason, 'tool_repair_exhausted');
  assert.equal(log.effects.length, 1);
  assert.equal(log.calls.length, 3);
});

test('a valid correction resets its own counter and a closed schema drops extra keys before execution', async () => {
  const log = await play([call(bad), call({ ...good, unexpected: 'unused' }), call(bad), preview, answer], { repairMaxAttempts: 2 });
  assert.deepEqual(log.effects, [good]);
  assert.equal(log.result.stoppedReason, 'final');
});

test('the step callback receives redacted data without changing the input or the caller response', async () => {
  const log = await play([call({ ...good, token: 'synthetic-value' }), answer]);
  assert.equal(log.receipts.length, 1);
  assert.equal(log.receipts[0].status, 'completed');
  assert.equal(log.receipts[0].stepIndex, 0);
  assert.equal(log.effects[0].token, 'synthetic-value');
  assert.doesNotMatch(JSON.stringify(log.receipts), /synthetic-value|synthetic-result/);
});

test('failure in the optional recording callback does not re-run an effect', async () => {
  let records = 0;
  const log = await play([call(good), preview, answer], {
    persistStep: async () => { records++; throw new Error('fixture'); },
  });
  assert.equal(records, 2);
  assert.equal(log.result.stoppedReason, 'final');
  assert.equal(log.effects.length, 1);
});


test('an uncertain result after starting a write cannot repeat that write on a transport retry', async () => {
  let mutations = 0;
  const log = await play([call(good), call(good), answer], { executors: { write_file: async () => {
    mutations++;
    throw Object.assign(new Error('lost acknowledgement'), { code: 'ECONNRESET' });
  } } });
  assert.equal(mutations, 1);
  assert.equal(log.result.stoppedReason, 'tool_outcome_unknown');
  assert.equal(log.calls.length, 1);
  assert.equal(log.events.filter(e => e.type === 'error').length, 1);
  assert.equal(log.events.at(-1).retryable, false);
});

test('a requested cap without usage stops before a write and is not an invitation to retry', async () => {
  const log = await play([call(good), answer], { tokenBudget: 400 });
  assert.equal(log.effects.length, 0);
  assert.equal(log.calls.length, 1);
  assert.equal(log.result.stoppedReason, 'token_usage_unavailable');
});

test('a successful mutation without visual readback never reports a verified final result', async () => {
  const log = await play([call(good), answer]);
  assert.equal(log.result.stoppedReason, 'verification_failed');
  assert.equal(log.events.at(-1).verified, false);
});

test('a document output retry shares the same allowance and stops without a third generation', async () => {
  const { runAgentRunner } = require('../src/services/agent-runner');
  const attempts = [], events = [];
  const client = { chat: { completions: { create: async payload => {
    attempts.push(payload.max_tokens ?? payload.max_completion_tokens);
    return { choices: [{ message: { role: 'assistant', content: 'Respuesta sin archivo' } }], usage: { total_tokens: 30 } };
  } } } };
  const result = await runAgentRunner({
    files: [], instruction: 'Crea un documento Word de ejemplo sobre dos rutas',
    client, driver: 'local', tokenBudget: 50, persistMemory: false,
    onEvent: event => events.push(event),
  });
  assert.deepEqual(attempts, [50, 20]);
  assert.equal(result.stoppedReason, 'token_budget');
  assert.deepEqual(result.usage, { attempts: 2, responses: 2, reports: 2, splits: 0,
    promptTokens: 0, completionTokens: 0, totalTokens: 60 });
  assert.equal(result.outputs.length, 0);
  assert.equal(events.filter(e => e.reason === 'no_valid_output').length, 1);
});

test('the parent document loop never starts a second generation on repair exhaustion', async () => {
  const { runAgentRunner } = require('../src/services/agent-runner');
  const client = createScriptedClient([call({ path: 'outputs/item.txt' }), answer]);
  const result = await runAgentRunner({
    files: [], instruction: 'Crea un archivo de texto de ejemplo',
    client, driver: 'local', repairMaxAttempts: 1, persistMemory: false,
  });
  assert.equal(result.stoppedReason, 'tool_repair_exhausted');
  assert.equal(client.calls.length, 1);
  assert.deepEqual(result.outputs, []);
});
