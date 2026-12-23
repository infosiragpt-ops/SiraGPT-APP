'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runAgentLoop } = require('../src/services/agent-runner/loop');
const { runAgentRunner, runAgentRunnerForChat } = require('../src/services/agent-runner');
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');
const { terminalOutcome } = require('../src/services/agent-runner/terminal-outcome');

const list = (path = 'outputs') => ({ toolCalls: [{ name: 'list_files', args: { path } }] });
const done = { content: 'Fin de prueba' };
const action = (name, args) => ({ toolCalls: [{ name, args }] });
// Distinct inputs reach the failure limit before the repeated-call guard.
const missing = Array.from({ length: 5 }, (_, i) => action('read_file', { path: 'uploads/missing-' + i + '.md' }));
function model(turns) {
  let calls = 0;
  const client = createScriptedClient(turns);
  const send = client.chat.completions.create;
  client.chat.completions.create = async (...args) => {
    calls++;
    return send(...args);
  };
  return { client, count: () => calls };
}

test('a repeated call that stops the loop also stops document regeneration', async () => {
  const { client, count } = model([list(), list(), list(), done, done]);
  const events = [];
  const result = await runAgentRunner({
    instruction: 'Crea un informe Word de ejemplo', files: [], client,
    driver: 'local', requireFileOutput: true, persistMemory: false,
    onEvent: event => events.push(event),
  });
  assert.equal(events.filter(e => e.reason === 'no_valid_output').length, 0);
  assert.equal(result.stoppedReason, 'loop_fingerprint_cut');
  assert.equal(count(), 3);
  assert.equal(events.filter(e => e.code === 'loop_fingerprint_cut').length, 1);
  assert.equal(result.outputs.length, 0);
  assert.match(terminalOutcome(result), /repitió/i);
});

test('a progress listener failing on the stop event cannot turn a blocked request into a third action', async () => {
  const { client, count } = model([list(), list(), list(), done]);
  const effects = [];
  const events = [];
  const result = await runAgentLoop({
    messages: [{ role: 'user', content: 'Lista el directorio de prueba' }],
    model: 'synthetic-test', client, tools: [], maxIterations: 5,
    executors: { list_files: async args => { effects.push(args.path); return 'OK'; } },
    onEvent(event) {
      events.push(event);
      if (event.type === 'error') throw Error('simulated progress viewer disconnected');
    },
  });
  assert.equal(effects.length, 2);
  assert.equal(count(), 3);
  assert.equal(result.stoppedReason, 'loop_fingerprint_cut');
  assert.equal(events.filter(e => e.type === 'final').length, 0);
});


const lookup = () => ({ toolCalls: [{ name: 'glob', args: { pattern: 'outputs/*.pptx' } }] });

for (const [reason, turns] of [
  ['max_iterations', [list()]],
  ['tool_dead_letter', missing.slice(0, 4)],
  ['loop_oscillation_cut', [list(), lookup(), list(), lookup()]],
  ['loop_fingerprint_cut', [list(), list(), list()]],
]) {
  test('a document-route stop remains non-retryable through the adapter for ' + reason, async () => {
    const { runAgentRunnerForDocRoute } = require('../src/services/agent-runner');
    const { client, count } = model([...turns, done, done]);
    let writes = 0;
    const result = await runAgentRunnerForDocRoute({
      prisma: { generatedArtifact: { findMany: async () => [], create: async () => { writes++; } } },
      prompt: 'Crea una presentación en PowerPoint sobre bibliotecas en Lima',
      userId: 'example-owner', chatId: 'example-chat', fileIds: [], driver: 'local',
      client, maxIterations: turns.length === 1 ? 1 : 6,
    });
    assert.equal(result?.failed, true);
    assert.equal(result.reason, reason);
    assert.equal(count(), turns.length);
    assert.equal(result.retryable, false);
    assert.equal(writes, 0);
    assert.doesNotMatch(result.message, /dead[-_]letter|_cut|_iterations|\.pptx|plantilla|outputs\//);
  });
}

test('refusing a repeated read does not restart after an asynchronous notification rejects', async () => {
  const { client, count } = model([list(), list(), list(), done]);
  const result = await runAgentLoop({
    messages: [{ role: 'user', content: 'Prueba local' }],
    model: 'synthetic-test', client, tools: [], maxIterations: 5,
    executors: { list_files: async () => 'OK' },
    async onEvent(event) { if (event.type === 'error') throw Error('closed'); },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count(), 3);
  assert.equal(result.stoppedReason, 'loop_fingerprint_cut');
});

test('ordinary final responses without a file may still request a bounded correction', async () => {
  const { client, count } = model([done, done, done]);
  const events = [];
  const result = await runAgentRunner({
    instruction: 'Crea un archivo de ejemplo', files: [], driver: 'local', client,
    requireFileOutput: true, persistMemory: false, onEvent: event => events.push(event),
  });
  assert.equal(result.stoppedReason, 'final');
  assert.equal(count(), 3);
  assert.equal(events.filter(e => e.reason === 'no_valid_output').length, 2);
  assert.equal(result.outputs.length, 0);
  assert.equal(terminalOutcome({ stoppedReason: 'no_output' }), null);
});


test('the parent runner also observes rejected promises behind the document event gate', async () => {
  const { client, count } = model([list(), list(), list(), done]);
  const events = [];
  const result = await runAgentRunner({
    instruction: 'Crea una presentación de ejemplo', files: [], driver: 'local',
    client, requireFileOutput: true, persistMemory: false,
    async onEvent(event) {
      events.push(event);
      if (event.type === 'error' || event.type === 'tool_result') throw Error('simulated disconnect');
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count(), 3);
  assert.equal(result.stoppedReason, 'loop_fingerprint_cut');
  assert.equal(events.filter(e => e.type === 'error').length, 1);
});

test('an async stage listener cannot invalidate a terminal result that reached the route adapter', async () => {
  const { runAgentRunnerForDocRoute } = require('../src/services/agent-runner');
  const { client, count } = model([list(), list(), list(), done]);
  const stages = [];
  const result = await runAgentRunnerForDocRoute({
    prisma: { generatedArtifact: { findMany: async () => [] } },
    userId: 'sample-stage-owner', chatId: 'sample-stage-chat',
    prompt: 'Crea una presentación en PowerPoint de ejemplo', fileIds: [], client, driver: 'local',
    async onStage(event) { stages.push(event); throw Error('stage write failed'); },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(stages.length > 0);
  assert.equal(count(), 3);
  assert.equal(result.reason, 'loop_fingerprint_cut');
  assert.equal(result.retryable, false);
});

for (const phase of ['iteration_start', 'tool_call', 'tool_result']) {
  test('Stop from a failing progress observer remains authoritative at ' + phase, async () => {
    const abort = new AbortController();
    const { client, count } = model([list(), list('uploads'), done]);
    const effects = [];
    const events = [];
    await assert.rejects(runAgentLoop({
      messages: [{ role: 'user', content: 'Prueba' }], signal: abort.signal,
      model: 'synthetic-test', client, tools: [], maxIterations: 5,
      executors: { list_files: async args => { effects.push(args.path); return 'OK'; } },
      onEvent(event) {
        events.push(event);
        if (event.type === phase) abort.abort();
        throw Error('progress disconnected');
      },
    }), error => error.name === 'AbortError');
    assert.equal(count(), phase === 'iteration_start' ? 0 : 1);
    assert.deepEqual(effects, phase === 'tool_result' ? ['outputs'] : []);
    assert.equal(events.filter(e => e.type === 'cancelled').length, 1);
    assert.equal(events.some(e => e.type === 'final'), false);
  });
}

test('a specialist stop preserves its terminal reason through planning and skips successors', async () => {
  const { runOrchestrator } = require('../src/services/agent-runner/orchestrator');
  const { client, count } = model([list(), list(), list(), done, done]);
  const budget = { maxIterations: 6, maxTokens: 50000 };
  const events = [];
  const result = await runOrchestrator({
    instruction: 'Crea un informe de ejemplo y comprueba los datos', driver: 'local', client,
    plannerFn: async () => ({
      nodes: [
        { id: 'prepare', role: 'coder', goal: 'Prepara el código', dependsOn: [], budget },
        { id: 'next', role: 'coder', goal: 'Procesa el resultado', dependsOn: ['prepare'], budget },
      ],
    }),
    async onEvent(event) {
      events.push(event);
      if (event.type === 'node_done') throw Error('viewer disconnected');
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(result.ok, false);
  assert.equal(count(), 3);
  assert.equal(result.stoppedReason, 'loop_fingerprint_cut');
  assert.match(terminalOutcome(result), /repitió/i);
  assert.equal(events.filter(e => e.node === 'next').length, 0);
  assert.equal(events.filter(e => e.type === 'budget_exceeded').length, 0);
});

for (const previous of [[], [done]]) {
  test('tool failure exhaustion stops generation on pass ' + (previous.length + 1), async () => {
    const { client, count } = model([...previous, ...missing, done]);
    const events = [];
    const result = await runAgentRunner({
      instruction: 'Crea un informe Word de ejemplo', files: [], driver: 'local', client,
      requireFileOutput: true, persistMemory: false, onEvent: event => events.push(event),
    });
    assert.equal(result.stoppedReason, 'tool_dead_letter');
    assert.equal(count(), previous.length + 4);
    assert.equal(events.filter(e => e.reason === 'no_valid_output').length, previous.length);
    assert.equal(events.filter(e => e.type === 'tool_call').length, 3);
    assert.equal(events.filter(e => e.code === 'tool_dead_letter').length, 1);
    assert.deepEqual(result.outputs, []);
    assert.match(terminalOutcome(result), /herramienta/i);
    assert.equal(result.errorMessage, terminalOutcome(result));
  });
}

test('a corrected read can deliver, but an exhausted tool cannot publish an earlier valid draft', async () => {
  const path = 'outputs/ejemplo.md';
  const write = action('write_file', { path, content: '# Ejemplo\nContenido de prueba' });
  const verify = [action('read_file', { path }), action('render_preview', { path })];
  for (const failed of [false, true]) {
    const turns = failed ? [write, ...verify, ...missing] : [write, missing[0], ...verify];
    const { client, count } = model([...turns, done]);
    const saves = [], events = [];
    const result = await runAgentRunnerForChat({
      instruction: 'Crea un informe de ejemplo en Markdown', driver: 'local', client,
      userId: 'example-owner', chatId: 'example-chat', standaloneDocument: true, maxIterations: 12,
      onEvent: e => events.push(e),
      saveArtifact: async ({ filename }) => {
        saves.push(filename);
        return { id: filename, filename, downloadUrl: '/fixture/' + filename };
      },
    });
    assert.ok(result.steps.some(s => s.tool === 'render_preview' && s.ok));
    assert.equal(count(), failed ? 7 : 5);
    assert.equal(result.ok, !failed);
    assert.deepEqual(saves, failed ? [] : ['ejemplo.md']);
    assert.equal(result.artifacts.length, saves.length);
    if (failed) {
      assert.equal(result.stoppedReason, 'tool_dead_letter');
      assert.match(result.summary, /herramienta/i);
      assert.equal(events.some(e => e.type === 'file_artifact' || e.label === 'Listo'), false);
    }
  }
});
