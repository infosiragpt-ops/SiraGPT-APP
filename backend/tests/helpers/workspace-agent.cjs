'use strict';

// This fixture is loaded only in a per-test Express child. The route adapter,
// OpenAI protocol responses and two outbound web providers are doubles.
// runAgenticChat, default tool construction, ReAct, harness, authorization,
// the real memory tools, formatting, step events and the vault all run.
const assert = require('node:assert/strict');

const url = 'https://docs.example.org/atlas';
const text = 'Prefiero las tablas solares de Tacna';
const search = 'atlas solar del sur';
const title = 'Atlas solar del sur';

function install(report) {
  // No outbound sockets, including on unexpected fallback branches.
  const net = require('node:net');
  net.Socket.prototype.connect = function rejectNetwork() {
    report({ failure: 'Unexpected network attempt in local agent' });
    throw new Error('outbound_disabled');
  };
  require('../../src/services/agents/web-search/fast-search').fastSearch = async (query, options) => {
    report({ search: query, user: options.userId });
    assert.equal(query, search);
    assert.ok(options.signal instanceof AbortSignal);
    return { provider: 'fixture', providers: ['fixture'], cached: false, latencyMs: 2, attempts: 1,
      results: [{ url, title, domain: 'docs.example.org', snippet: 'Medición solar de ejemplo.' }] };
  };
  require('../../src/skills/read_url/handler').execute = async (args, context) => {
    assert.ok(context.signal instanceof AbortSignal);
    report({ page: args.url });
    assert.equal(args.url, url);
    const markdown = 'El atlas registra un valor ficticio de 71.';
    return { source_url: url, title, content_markdown: markdown, length: markdown.length };
  };
}

function clientFor(operation, report) {
  let step = 0;
  const plan = operation === 'save' ? [
    ['web_search', { query: search }],
    ['read_url', { url }],
    ['memory_write', { text, topic: 'preference' }],
  ] : operation === 'forget' ? [['memory_forget', { query: 'tablas solares' }]]
    : [['memory_search', { query: 'tablas solares' }]];

  return { chat: { completions: { async create(body) {
    if (!body.tools) {
      // No model transport. Fail if an unexpected secondary pass is used.
      report({ failure: 'Unexpected auxiliary completion' });
      throw new Error('unexpected_auxiliary_completion');
    }
    const previous = body.messages.filter(m => m.role === 'tool').at(-1)?.content || '';
    const seen = phrase => previous.includes(phrase);
    const completed = operation === 'save' ? seen('"created":true')
      : operation === 'forget' ? seen('"removed":1') : seen(text);
    const answer = operation === 'save'
      ? 'El valor ficticio es 71 según el [Atlas solar del sur](' + url + '). ' +
        (completed ? 'Preferencia guardada.' : 'No se guardó la preferencia.')
      : operation === 'forget' ? (completed ? 'Se olvidó la preferencia.' : 'Se conservó la preferencia.')
        : (completed ? 'La consulta encontró la preferencia.' : 'No hay preferencias coincidentes.');
    const [name, args] = plan[step] || ['finalize', { answer }];
    step++;
    const offered = body.tools.some(t => t.function.name === name);
    report({ model: name, offered, operation, step, ...(step === 2 && operation === 'save' ? { sawSource: seen(url) } : {}),
      ...(step === 3 && operation === 'save' ? { sawPage: seen('ficticio de 71') } : {}),
      ...(name === 'finalize' ? { completed } : {}) });
    if (!offered || step > plan.length + 1) throw new Error('unexpected_tool_selection');
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
      { id: 'fixture_' + step, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ] } }] };
  } } } };
}

async function agentTurn({ req, res, signal, report, vault }) {
  const { prompt, chatId, permission } = req.body;
  const userId = req.user.id;
  const operation = prompt.includes('olvida la preferencia') ? 'forget' : prompt.includes('consulta mi memoria') ? 'recall' : 'save';
  assert.equal(chatId, 'workspace-chat');
  assert.ok(!req.body.disableAgentic);
  report({ run: operation, permission, userId, chatId, mode: req.body.webSearchMode || null });
  const { runAgenticChat } = require('../../src/services/agentic-chat-stream');
  const write = res.write.bind(res);
  res.write = (chunk, ...rest) => {
    if (typeof chunk === 'string' && chunk.startsWith('data: {')) {
      const frame = JSON.parse(chunk.slice(5));
      if (frame.type) report({ agent: frame.type, tool: frame.name, id: frame.id, permit: frame.permissionId,
        isError: frame.isError, status: frame.status });
      if (frame.type !== 'permission_request' && chunk.includes(text)) report({ failure: 'Private text outside approval' });
    }
    return write(chunk, ...rest);
  };
  const result = await runAgenticChat({
    openai: clientFor(operation, report), provider: 'openai', model: 'gpt-4o-mini', userQuery: prompt,
    maxSteps: 7, maxRuntimeMs: 55_000, res, signal, toolContext: { userId, chatId, permission },
  });
  const trace = result.agentRun;
  if (!trace || JSON.stringify(trace).includes(text)) throw new Error('missing_or_unsafe_trace');
  report({ turn: operation, reason: result.stoppedReason, total: await vault.countEntries(userId),
    steps: trace.steps.filter(s => s.type === 'tool_call').map(s => [s.toolName, s.status]) });
  if (!signal.aborted) res.end('data: [DONE]\n\n');
}

module.exports = { install, agentTurn };
