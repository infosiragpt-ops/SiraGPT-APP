'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
// Only advertise the web tools in this disposable test process. No simulated
// model below is allowed to dispatch a web call.
const original = process.env.SIRAGPT_AGENT_WEB;
process.env.SIRAGPT_AGENT_WEB = '1';
after(() => {
  if (original === undefined) delete process.env.SIRAGPT_AGENT_WEB;
  else process.env.SIRAGPT_AGENT_WEB = original;
});
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');
const { runAgentRunner, researcherCanSearch } = require('../src/services/agent-runner');
const { runOrchestrator } = require('../src/services/agent-runner/orchestrator');
const { rolePrompt } = require('../src/services/agent-runner/orchestrator/roles');
const { createVerification } = require('../src/services/agent-runner/orchestrator/verification');
const { defaultPlanner } = require('../src/services/agent-runner/orchestrator/planner');

const call = (name, path, extra = {}) => ({ name, args: { path, ...extra } });
const final = { content: 'DICTAMEN-FICTICIO' };
const file = (name, text) => ({ name, buffer: Buffer.from(text) });
const first = 'uploads/uno.md';
const second = 'uploads/dos.md';
const report = 'outputs/verificacion.md';
const reference = 'uploads/base.md';
const sources = [file('base.md', 'Material'), file('uno.md', 'Uno'), file('dos.md', 'Dos')];

function scripted(turns) {
  const client = createScriptedClient(turns);
  const requests = [];
  const invoke = client.chat.completions.create;
  client.chat.completions.create = async (payload, ...rest) => {
    requests.push(structuredClone(payload));
    return invoke(payload, ...rest);
  };
  return { client, requests };
}

async function review(turns, overrides = {}) {
  const { client, requests } = scripted([...turns, final]);
  const events = [];
  const result = await runAgentRunner({
    client, maxIterations: 5, files: sources, verificationStart: 1,
    instruction: 'Comprueba la entrega', driver: 'local',
    systemAppend: rolePrompt('verifier'), requireFileOutput: false,
    onEvent: ev => events.push(ev), ...overrides,
  });
  return { result, events, requests };
}

test('the default director sees the real web capabilities at planning and replanning', async () => {
  try {
    for (const enabled of [true, false]) {
      process.env.SIRAGPT_AGENT_WEB = enabled ? '1' : '0';
      assert.equal(researcherCanSearch(), enabled);
      const { client, requests } = scripted([{ content: '{"nodes":[]}' }]);
      await defaultPlanner({ client, instruction: 'Busca', webAvailable: researcherCanSearch(), phase: enabled ? 'initial' : 'replan' });
      const prompt = requests[0].messages[0].content;
      assert.equal(prompt.includes('web_search and web_fetch'), enabled);
      assert.equal(prompt.includes('Public search and web reading are unavailable'), !enabled);
      assert.doesNotMatch(prompt, /each runs a full sandboxed agent with code-execution tools/);
    }
  } finally { process.env.SIRAGPT_AGENT_WEB = '1'; }
});

test('read proof counts distinct deliveries, never the reference, report, or a listing', async () => {
  const { result, events, requests } = await review([
    { toolCalls: [call('read_file', first), call('read_file', reference)] },
    { toolCalls: [call('read_file', first)] },
  ]);
  assert.equal(result.stoppedReason, 'final');
  assert.doesNotMatch(JSON.stringify({ events, steps: result.steps }), /Material|uno\.md|dos\.md/);
  assert.deepEqual(result.evidence, { read: 1, required: 2, visualFailure: false });
  assert.match(result.finalText, /pendiente/);
  assert.doesNotMatch(JSON.stringify({ events, summary: result.finalText }), /DICTAMEN-FICTICIO/);
  const tools = requests[0].tools.map(def => def.function.name);
  assert.deepEqual(tools.sort(), ['inspect_document', 'read_file', 'render_preview', 'verify_visual', 'write_file']);
  assert.deepEqual(requests[0].tools.find(t => t.function.name === 'write_file').function.parameters.properties.path.enum, [report]);
  assert.match(requests[0].messages[0].content, /Deliveries to inspect: \["uploads\/uno.md","uploads\/dos.md"\]/);
});

test('successful reads of both staged, independent buffers permit an attributed review', async () => {
  const turns = [{ toolCalls: [call('read_file', '/workspace/' + first), call('read_file', second)] }];
  const { result, requests } = await review(turns);
  assert.deepEqual(result.evidence, { read: 2, required: 2, visualFailure: false });
  assert.match(result.finalText, /Revisión asistida.*DICTAMEN-FICTICIO/);
  assert.deepEqual(result.outputs, []);
  const data = requests.at(-1).messages.filter(message => message.role === 'tool').map(m => m.content);
  assert.deepEqual(data, ['1\tUno', '1\tDos']);
});

test('a PowerPoint verification task cannot take the direct background or slide insertion paths', async () => {
  const Presentation = require('pptxgenjs');
  const deck = new Presentation();
  deck.addSlide().addText('Conservar esta diapositiva');
  const content = await deck.write({ outputType: 'nodebuffer' });
  const original = Buffer.from(content);
  const { requests, result } = await review([{ toolCalls: [call('inspect_document', 'uploads/Informe.pptx')] }], {
    instruction: 'Pon el fondo azul a la presentación y agrega una diapositiva de gracias',
    files: [{ name: 'Informe.pptx', buffer: content }], verificationStart: 0,
  });
  assert.equal(result.evidence?.read, 1);
  assert.deepEqual(result.outputs, []);
  assert.deepEqual(result.steps.map(step => step.tool), ['inspect_document']);
  assert.match(requests.at(-1).messages.find(m => m.role === 'tool').content, /Conservar esta diapositiva/);
  assert.deepEqual(content, original);
});

for (const [label, refused] of [
  ['replace a delivery', call('write_file', first, { content: 'cambio privado' })],
  ['write another report', call('write_file', 'outputs/informe.md', { content: 'cambio privado' })],
  ['request another file', call('read_file', 'uploads/otra.md')],
  ['oversized report', call('write_file', report, { content: 'a'.repeat(8001) })],
  ['run a program', { name: 'execute_python', args: { code: 'print(42)' } }],
  ['search', { name: 'web_search', args: { query: 'dato ficticio' } }],
]) {
  test('verifier refuses the whole proposed batch to ' + label, async () => {
    const { result, requests, events } = await review([{ toolCalls: [call('read_file', second), refused] }]);
    assert.equal(requests.length, 1);
    assert.equal(result.stoppedReason, 'subagent_tool_denied');
    assert.deepEqual([result.steps, result.outputs], [[], []]);
    assert.equal(events.filter(e => e.type === 'tool_call').length, 0);
    assert.equal(events.filter(e => e.code === 'subagent_tool_denied').length, 1);
    assert.doesNotMatch(JSON.stringify(events), /cambio privado|dato ficticio/);
  });
}

test('truncated and failed reads, report previews and visual checks do not fake inspection', async () => {
  const v = createVerification({ uploads: [first, second], targets: [first, second] });
  let calls = 0;
  const handle = (name, output) => v.wrap(name, async () => { calls++; return output; });
  for (const mock of ['1\tHola\n…[3 more lines]', '2\tOtra', '1\tHola\n…[result truncated]', 'ERROR: no data']) {
    await handle('read_file', mock)({ path: first });
  }
  await handle('render_preview', 'OK')({ path: second });
  await handle('inspect_document', '{"ok":true,"a":')({ path: second });
  await handle('write_file', 'OK')({ path: report, content: 'solo una nota' });
  await handle('render_preview', 'OK')({ path: report });
  const verdict = { stoppedReason: 'final', finalText: 'PREMATURO' };
  assert.deepEqual(v.summary(verdict).evidence, { read: 0, required: 2, visualFailure: false });
  const mistaken = await handle('write_file', 'OK')({ path: 'uploads/uno.md', content: 'x' });
  assert.match(mistaken, /^ERROR:/);
  assert.equal(calls, 8);
  await handle('read_file', '1\tHola')({ path: first });
  await handle('read_file', '1\tOtro')({ path: second });
  await handle('verify_visual', 'ERROR: sin credenciales de prueba')({ after: first, before: second });
  assert.doesNotMatch(v.summary(verdict).finalText, /PREMATURO/);
  assert.deepEqual(v.summary(verdict).evidence, { read: 2, required: 2, visualFailure: true });
});

test('orchestrator keeps a real deliverable, withholds an uninspected verdict and excludes the internal note', async () => {
  const author = scripted([
    { toolCalls: [call('write_file', 'outputs/uno.md', { content: '# Documento\\nContenido protegido' })] },
    { toolCalls: [call('render_preview', 'outputs/uno.md')] },
    { content: 'Documento creado.' },
  ]);
  const critic = scripted([final]);
  const client = { chat: { completions: {
    async create(payload, ...rest) {
      const isReview = payload.messages[0].content.includes('SUB-AGENT ROLE: verifier');
      return (isReview ? critic : author).client.chat.completions.create(payload, ...rest);
    },
  } } };
  const events = [];
  const out = await runOrchestrator({
    instruction: 'Redacta y revisa una entrega', client, driver: 'local', onEvent: e => events.push(e),
    plannerFn: async context => {
      assert.equal(context.webAvailable, true);
      return { nodes: [{ id: 'crear', role: 'document_editor', goal: 'Genera el archivo de texto', dependsOn: [],
        budget: { maxIterations: 5, maxTokens: 16000 } }] };
    },
  });
  assert.equal(out.ok, true);
  assert.deepEqual(out.outputs.map(o => o.name), ['uno.md']);
  assert.match(out.outputs[0].buffer.toString(), /Contenido protegido/);
  assert.equal(critic.requests.length, 1);
  assert.match(out.finalText, /Revisión pendiente/);
  assert.equal(events.find(e => e.type === 'node_done' && e.role === 'verifier').label, 'Revisión pendiente');
  assert.deepEqual(out.nodes.find(n => n.role === 'verifier').evidence, { read: 0, required: 1, visualFailure: false });
  assert.doesNotMatch(JSON.stringify([out.nodes, events, out.finalText]), /DICTAMEN-FICTICIO/);
});

test('a final verifier covers parallel deliveries, preserving a true intermediate review without a cycle', () => {
  const { ensureVerifier, topoOrder } = require('../src/services/agent-runner/orchestrator/planner');
  const base = { nodes: [
    { id: 'a', role: 'document_editor', dependsOn: [] },
    { id: 'b', role: 'coder', dependsOn: [] },
    { id: 'check', role: 'verifier', dependsOn: ['a'] },
  ] };
  const complete = ensureVerifier(base);
  assert.deepEqual(complete.nodes[2].dependsOn, ['a', 'b']);
  assert.deepEqual(ensureVerifier(complete), complete);
  assert.deepEqual(base.nodes[2].dependsOn, ['a']);
  const intermediate = { nodes: [...base.nodes, { id: 'c', role: 'document_editor', dependsOn: ['check'] }] };
  const ordered = topoOrder(ensureVerifier(intermediate).nodes);
  assert.ok(ordered.findIndex(n => n.id === 'c') > ordered.findIndex(n => n.id === 'check'));
  assert.equal(ordered.filter(n => n.role === 'verifier').length, 1);
});

test('a revision after a completed critique cannot inherit its verdict', async () => {
  const author = scripted([
    { toolCalls: [call('write_file', 'outputs/cambio.md', { content: 'Entrega posterior' })] },
    { toolCalls: [call('render_preview', 'outputs/cambio.md')] },
    { content: 'Copia creada.' },
  ]);
  const critic = scripted([final]);
  const client = { chat: { completions: {
    create(payload, ...rest) {
      const isReview = payload.messages[0].content.includes('SUB-AGENT ROLE: verifier');
      return (isReview ? critic : author).client.chat.completions.create(payload, ...rest);
    },
  } } };
  const budget = { maxIterations: 5, maxTokens: 16000 };
  const result = await runOrchestrator({
    instruction: 'Revisa y después redacta la entrega', client, driver: 'local',
    plannerFn: async () => ({ nodes: [
      { id: 'primera', role: 'verifier', goal: 'Revisa el pedido', dependsOn: [], budget },
      { id: 'segunda', role: 'document_editor', goal: 'Genera un documento', dependsOn: ['primera'], budget },
    ] }),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.outputs.map(o => o.name), ['cambio.md']);
  assert.match(result.finalText, /cambiaron después de la última revisión/);
  assert.equal(critic.requests.length, 1);
});
