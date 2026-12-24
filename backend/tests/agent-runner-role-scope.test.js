'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAgentLoop } = require('../src/services/agent-runner/loop');
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');

const read = { name: 'list_files', args: {} };
const write = { name: 'write_file', args: { path: '/outputs/sample.txt', content: 'PRIVATE_FIXTURE' } };
const run = { name: 'execute_python', args: { code: 'print("fixture")' } };
const bash = { name: 'execute_bash', args: { command: 'echo fixture' } };
const advertised = [read, write, run, bash].map(({ name }) => ({
  type: 'function', function: { name, parameters: { type: 'object', properties: {} } },
}));

async function agent(role, first, { tools = advertised, maxIterations = 5, extra = {} } = {}) {
  const client = createScriptedClient([first, { content: 'Gracias' }]);
  const create = client.chat.completions.create;
  const requests = [], effects = [], events = [];
  client.chat.completions.create = async (payload, ...args) => {
    requests.push((payload.tools || []).map(tool => tool.function.name));
    return create(payload, ...args);
  };
  const executors = Object.fromEntries(advertised.map(({ function: { name } }) => [
    name, async () => { effects.push(name); return 'OK'; },
  ]));
  Object.assign(executors, extra);
  const messages = [{ role: 'user', content: 'Revisa' }];
  const result = await runAgentLoop({
    client, model: 'deepseek-v4-flash', messages, tools, executors, maxIterations,
    subagentType: role, onEvent: event => events.push(event),
  });
  return { result, requests, effects, events, messages };
}

for (const [label, role, first] of [
  ['write', 'recall', { toolCalls: [write] }],
  ['mixed batch', 'recall', { toolCalls: [read, write] }],
  ['shell alias', 'recall', { toolCalls: [{ ...bash, name: 'bash' }] }],
  ['script', 'review', { toolCalls: [run] }],
  ['text fallback', 'review', { content: 'Action: write_file\nAction Input: ' + JSON.stringify(write.args) }],
  ['undeclared capability', 'implement', { toolCalls: [{ name: 'apply_patch', args: {} }] }],
]) {
  test('role rejects ' + label + ' before dispatch or a successful result', async () => {
    const { effects, events, result, requests, messages } = await agent(role, first);
    assert.deepEqual(effects, []);
    assert.equal(result.stoppedReason, 'subagent_tool_denied');
    assert.equal(result.iterations, 1);
    assert.equal(requests.length, 1);
    assert.equal(events.filter(event => event.type === 'error' && event.code === 'subagent_tool_denied').length, 1);
    assert.ok(!events.some(event => ['final', 'tool_call', 'tool_result'].includes(event.type)));
    assert.doesNotMatch(JSON.stringify([events, result, messages]), /PRIVATE_FIXTURE/);
    assert.equal(messages.length, 1);
  });
}

test('scope filters both schemas and executors, without mutating the next independent turn', async () => {
  for (const role of ['recall', 'review']) {
    const { requests, result, effects } = await agent(role, { toolCalls: [read] });
    assert.equal(result.stoppedReason, 'final');
    assert.deepEqual(effects, ['list_files']);
    assert.deepEqual(requests, [['list_files'], ['list_files']]);
  }
  for (const role of ['implement', undefined]) {
    const { requests, effects } = await agent(role, { toolCalls: [write] });
    assert.deepEqual(effects, ['write_file']);
    assert.ok(requests[0].includes('write_file'));
  }
});

test('explicit roles fail closed before any model call if invalid or out of steps', async () => {
  for (const role of ['admin', ' ', true, 0, { type: 'recall' }]) {
    const { requests, result, effects } = await agent(role, { toolCalls: [write] });
    assert.deepEqual([requests, effects], [[], []]);
    assert.equal(result.stoppedReason, 'subagent_type');
  }
  const { requests, result } = await agent('implement', { toolCalls: [write] }, { maxIterations: 0 });
  assert.deepEqual(requests, []);
  assert.equal(result.stoppedReason, 'subagent_budget');
});

test('even a read requires a matching advertised tool on scoped turns', async () => {
  const { requests, effects, result } = await agent('recall', { toolCalls: [read] }, { tools: [advertised[1]] });
  assert.deepEqual(requests, [[]]);
  assert.deepEqual(effects, []);
  assert.equal(result.stoppedReason, 'subagent_tool_denied');
});
