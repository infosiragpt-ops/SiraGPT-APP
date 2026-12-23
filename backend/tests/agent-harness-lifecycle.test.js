'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
const { createToolRegistry, z } = require('../src/services/agent-harness/tool-registry');

function harness(opts = {}) {
  const frames = [];
  const registry = createToolRegistry();
  const events = createAgentEventStream({ registry, write: frame => frames.push(frame), ...opts });
  return { frames, events, registry };
}

test('replayed finish, late observations and a stale executor cannot reopen a closed turn', async () => {
  const { frames, events } = harness();
  let writes = 0;
  const [tool] = events.wrapTools([{ name: 'write_once', execute: () => ++writes }]);
  await tool.execute({});
  const result = events.finish({ finalAnswer: 'Listo' });
  const snapshot = structuredClone(result);
  const count = frames.length;
  events.onStepStart({ actions: [{ tool: 'write_once', args: {} }] });
  events.onStepDone({ actions: [{ tool: 'write_once', args: {}, observation: { ok: true } }] });
  await assert.rejects(tool.execute({}), { name: 'AbortError' });
  assert.deepEqual(events.finish({ finalAnswer: 'Respuesta tardía' }), snapshot);
  assert.equal(writes, 1);
  assert.equal(frames.length, count);
  assert.equal(frames.at(-1).type, 'agent_done');
});

test('an executed call cannot consume the following denied observation with the same name', async () => {
  const { events } = harness();
  const [tool] = events.wrapTools([{ name: 'read_item', execute: ({ item }) => ({ item }) }]);
  const actions = [{ tool: 'read_item', args: '{"item":1}' }, { tool: 'read_item', args: '{"item":2}' }];
  events.onStepStart({ step: 1, actions });
  await tool.execute({ item: 1 });
  events.onStepDone({ step: 1, actions: [
    { ...actions[0], observation: { item: 1 } },
    { ...actions[1], observation: { error: 'tool_budget_exceeded' } },
  ] });
  const run = events.finish();
  assert.equal(run.steps[1].status, 'error');
  assert.deepEqual(JSON.parse(run.steps[1].result), { error: 'tool_budget_exceeded' });
  assert.equal(run.errorCount, 1);
});

test('reordered JSON keys correlate simultaneous calls by value, including nested values', async () => {
  const { events } = harness();
  const [tool] = events.wrapTools([{ name: 'inspect', execute: args => args.meta.id }]);
  const actions = [1, 2].map(id => ({ tool: 'inspect', args: JSON.stringify({ meta: { id, color: 'blue' }, q: 'q' }) }));
  events.onStepStart({ step: 2, actions });
  await Promise.all([2, 1].map(id => tool.execute({ q: 'q', meta: { color: 'blue', id } })));
  events.onStepDone({ step: 2, actions });
  const run = events.finish();
  assert.deepEqual(run.steps.map(s => JSON.parse(s.result)), [1, 2]);
  assert.equal(run.toolCallCount, 2);
});

test('denies unavailable approval service and records authorization errors', async () => {
  for (const permission of [null, { requestPermission: async () => { throw new Error('offline'); } }]) {
    const { events, registry } = harness({ permission });
    let writes = 0;
    registry.setToolMeta('change', { permissionTier: 'confirm' });
    const [tool] = events.wrapTools([{ name: 'change', execute: () => ++writes }]);
    await assert.rejects(tool.execute({}, {}), /permission_denied|offline/);
    assert.equal(writes, 0);
    const run = events.finish();
    assert.equal(run.errorCount, 1);
    assert.equal(run.steps[0].status, 'denied');
  }
});

test('Stop while approval is outstanding prevents a late allow from committing any effect', async () => {
  const controller = new AbortController();
  const reply = Promise.withResolvers();
  const { events, registry, frames } = harness({
    permission: { requestPermission: () => reply.promise }, signal: controller.signal,
  });
  let writes = 0;
  registry.setToolMeta('change', { permissionTier: 'confirm' });
  const [tool] = events.wrapTools([{ name: 'change', execute: () => ++writes }]);
  const pending = tool.execute({}, {});
  controller.abort();
  reply.resolve({ decision: 'allow' });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(writes, 0);
  assert.ok(!frames.some(f => f.type === 'tool_executing'));
  assert.equal(events.finish({ interrupted: true }).steps[0].status, 'interrupted');
});

test('registered tools keep cancellation support, without changing the caller context', async () => {
  const { events, registry } = harness();
  const ctx = { chatId: 'c', signal: new AbortController().signal };
  let received;
  registry.register({
    name: 'long_read', inputSchema: z.object({}), timeoutMs: 25, abortOnTimeout: true,
    execute: (_, info) => {
      received = info;
      return new Promise(resolve => setTimeout(() => resolve('late'), 100));
    },
  });
  const [tool] = events.wrapTools(registry.toAgentTools());
  await assert.rejects(tool.execute({}, ctx), /tool_timeout/);
  assert.equal(received.signal, ctx.signal);
  assert.equal(received.callSignal.aborted, true);
  assert.equal(ctx.signal.aborted, false);
  assert.equal(ctx.callSignal, undefined);
  assert.equal(events.finish().errorCount, 1);
});

test('a tool reporting a structured failure never appears as completed', async () => {
  const { events, frames } = harness();
  const [tool] = events.wrapTools([{ name: 'extract', execute: () => ({ ok: false, error: 'unsupported_format' }) }]);
  assert.equal((await tool.execute({}, {})).ok, false);
  assert.equal(events.finish().steps[0].status, 'error');
  assert.equal(frames.find(f => f.type === 'tool_result').isError, true);
});

test('tool receipts redact sensitive fields without modifying input or executor results', async () => {
  const { events, frames } = harness();
  const input = { options: { password: 'fictional-input' } };
  const output = { nested: [{ access_token: 'fictional-output' }] };
  const [tool] = events.wrapTools([{ name: 'inspect', execute: args => {
    assert.deepEqual(args, input);
    return output;
  } }]);
  assert.deepEqual(await tool.execute(input, {}), output);
  assert.doesNotMatch(JSON.stringify({ frames, run: events.finish() }), /fictional-(input|output)/);
  assert.equal(input.options.password, 'fictional-input');
  assert.equal(output.nested[0].access_token, 'fictional-output');
});
