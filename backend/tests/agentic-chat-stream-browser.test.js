'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const stream = require('../src/services/agentic-chat-stream');
const { buildDefaultTools, applyCustomGptCapabilityGates } = stream._internal;
const { capToolsForPrompted } = require('../src/services/agents/prompted-tool-calling');
const live = ['computer_click', 'computer_keypress', 'computer_navigate', 'computer_screenshot', 'computer_scroll', 'computer_type'];
const legacy = ['browser_click', 'browser_navigate', 'browser_scroll', 'browser_type'];
const query = 'Busca en el navegador integrado el atlas solar de Perú';
const names = tools => tools.map(t => t.name);
const browserNames = tools => names(tools).filter(n => live.includes(n) || legacy.includes(n)).sort();

function desktop(t, value = '1') {
  const previous = process.env.SIRAGPT_AGENT_COMPUTER;
  process.env.SIRAGPT_AGENT_COMPUTER = value;
  t.after(() => {
    if (previous == null) delete process.env.SIRAGPT_AGENT_COMPUTER;
    else process.env.SIRAGPT_AGENT_COMPUTER = previous;
  });
}

function select(userQuery, intent, extra) {
  return buildDefaultTools({
    userQuery, chatId: 'atlas', userId: 'reader',
    selection: intent ? { intent } : null, ...extra,
  });
}

test('both short and full interactive toolsets keep all six live controls and remove unbound selectors', t => {
  desktop(t);
  for (const [prompt, intent] of [
    [query, 'web_search'],
    ['En el navegador abre https://atlas.example.org/solar y haz clic en el mapa', 'research_question'],
    ['En esa página escribe Arequipa y pulsa Enter', 'text'],
    ['Click the search button on this page', 'text'],
    ['Usa el navegador de este chat', 'agent_task'],
    ['Desplázate en la pestaña actual', null],
  ]) {
    const tools = select(prompt, intent);
    assert.deepEqual(browserNames(tools), live, prompt);
    assert.ok(names(tools).includes('web_search'));
    assert.equal(names(tools).length, new Set(names(tools)).size);
    assert.equal(stream.shouldUseAgenticChat({ prompt }), true, prompt);
  }
});

test('normal web questions retain public search and reading without legacy selectors or forced live actions', t => {
  desktop(t);
  for (const prompt of ['Busca en la web el informe de Lima', '¿Cómo funciona un navegador web?', 'Busca los precios hoy']) {
    const tools = select(prompt, 'web_search');
    assert.deepEqual(browserNames(tools), []);
    assert.ok(['web_search', 'read_url', 'web_extract'].every(n => names(tools).includes(n)));
  }
  for (const prompt of ['Hola', 'ok', 'Gracias']) assert.equal(stream.shouldUseAgenticChat({ prompt }), false);
});

test('no driver or desktop means no browser controls, a bound compatibility adapter can still run once', async t => {
  desktop(t, '0');
  assert.deepEqual(browserNames(select(query)), []);
  let calls = 0;
  const toolContext = { browserAgent: { run: async (action, args) => {
    calls++;
    assert.equal(action, 'navigate');
    assert.equal(args.url, 'https://atlas.example.org/solar');
    return { result: { fixture: true } };
  } } };
  const tools = select(query, null, { toolContext });
  assert.deepEqual(browserNames(tools), legacy);
  const navigation = tools.find(tool => tool.name === 'browser_navigate');
  assert.equal((await navigation.execute({ url: 'https://atlas.example.org/solar' }, toolContext)).ok, true);
  assert.equal(calls, 1);
});

test('explicit GPT web denial applies before selection and again to merged tools, leaving local files intact', t => {
  desktop(t);
  const capabilities = { webBrowsing: false };
  const covered = [...live, ...legacy, 'web_fetch', 'web_search', 'read_url', 'web_extract', 'deep_search', 'browse_page', 'scientific_search', 'x_search', 'transcribe_url'];
  const merged = [...covered, 'computer_list_files', 'computer_read_file', 'memory_recall', 'finalize'].map(name => ({ name }));
  assert.deepEqual(names(applyCustomGptCapabilityGates(merged, capabilities)), merged.slice(-4).map(t => t.name));
  for (const intent of [null, 'research_question', 'web_search']) {
    const offered = names(select(query, intent, { capabilities }));
    assert.deepEqual(offered.filter(name => covered.includes(name)), []);
  }
  assert.deepEqual(browserNames(select(query, 'text', { capabilities: { documents: false } })), live);
  assert.deepEqual(browserNames(select(query, 'text', { capabilities: { webBrowsing: true } })), live);
});

test('the prompted cap pins live controls only when requested, without creating missing tools', t => {
  desktop(t);
  const { browserPins } = require('../src/services/computer/browser-policy');
  const capped = (prompt, tools) => capToolsForPrompted(tools, { max: 8, pinned: browserPins(prompt) });
  const tools = select(query);
  assert.deepEqual(browserNames(capped(query, tools)), live);
  assert.deepEqual(browserNames(capped('Busca en la web el atlas', tools)), []);
  assert.deepEqual(browserNames(capped(query, select(query, null, { capabilities: { webBrowsing: false } }))), []);
});

test('the prompt that reaches the model describes the actual browser capability for this turn', async t => {
  desktop(t);
  const { PassThrough } = require('node:stream');
  for (const enabled of [true, false]) {
    const seen = [];
    const res = new PassThrough();
    res.resume();
    const openai = { chat: { completions: { create: async body => {
      const policy = body.messages.filter(m => ['system', 'developer'].includes(m.role)).map(m => m.content).join('\n');
      seen.push({ policy, offered: body.tools.map(t => t.function.name) });
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'final', type: 'function', function: { name: 'finalize', arguments: '{"answer":"Revisión de controles."}' } },
      ] } }] };
    } } } };
    await stream.runAgenticChat({
      openai, model: 'gpt-4o-mini', provider: 'openai', userQuery: query, res,
      toolContext: { userId: 'sample', chatId: 'sample', permission: 'protected' },
      selection: { intent: 'web_search' }, customGptCapabilities: { webBrowsing: enabled },
      maxSteps: 2, maxRuntimeMs: 6500, signal: AbortSignal.timeout(8000),
    });
    assert.ok(seen.length, 'recorded the model request');
    for (const { offered, policy } of seen) {
      assert.equal(offered.includes('computer_navigate'), enabled);
      assert.equal(policy.includes('Cada chat TIENE una computadora en vivo'), enabled);
      assert.equal(policy.includes('Este turno no ofrece control de la computadora en vivo'), !enabled);
      assert.equal(policy.includes('Usa computer_screenshot para observar'), enabled);
    }
  }
});

test('find in page cannot be replaced by forced public search with or without an authorized live tab', async t => {
  const { PassThrough } = require('node:stream');
  const context = { userId: 'sample', chatId: 'sample', permission: 'protected' };
  desktop(t);
  for (const [prompt, enabled, permission, local] of [
    ['Encuentra en esta página la cotización de hoy', true, true, true],
    ['Localiza la palabra precio en esta página', false, true, true],
    ['Search this page for news today', true, false, true],
    ['Busca en la web el precio de hoy', true, true, false],
  ]) {
    process.env.SIRAGPT_AGENT_COMPUTER = enabled ? '1' : '0';
    const requests = [];
    const res = new PassThrough();
    res.resume();
    const openai = { chat: { completions: { create: async body => {
      requests.push(body);
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'final', type: 'function', function: { name: 'finalize', arguments: '{"answer":"Acción local."}' } },
      ] } }] };
    } } } };
    await stream.runAgenticChat({
      openai, model: 'gpt-4o-mini', provider: 'openai', res, userQuery: prompt, toolContext: context,
      selection: { intent: 'web_search' }, customGptCapabilities: { webBrowsing: permission },
      webSearchIntent: { tool: 'web_search', force: true, suggest: true }, collectSearchSources: true,
      maxSteps: 2, maxRuntimeMs: 6500, signal: AbortSignal.timeout(8000),
    });
    assert.ok(requests.length, prompt);
    for (const body of requests) {
      const tools = body.tools.map(tool => tool.function);
      const available = names(tools);
      assert.equal(available.includes('web_search'), !local, prompt);
      if (!local) continue;
      assert.equal(available.includes('computer_screenshot'), enabled && permission, prompt);
      assert.equal(['read_url', 'web_extract', 'deep_search', 'scientific_search', 'x_search'].some(name => available.includes(name)), false);
      assert.notEqual(body.tool_choice?.function?.name, 'web_search');
      const skill = tools.find(tool => tool.name === 'run_skill');
      if (skill) assert.equal(skill.parameters.properties.skillId.enum.includes('web_search'), false);
    }
    assert.equal(context.disableWebSearch, undefined);
  }
});

test('web refusals override forced searches even on retry and never affect a later turn', async t => {
  desktop(t);
  const { PassThrough } = require('node:stream');
  const { WEB_TOOLS } = require('../src/services/computer/browser-policy');
  const context = { userId: 'sample', chatId: 'sample', permission: 'protected', clearance: 'enterprise' };
  const refused = 'Explica los datos de hoy sin buscar en la web';
  for (const [userQuery, declined] of [
    [refused, true], [refused, true],
    ['¿Y mañana en Cusco? Solo con lo anterior.', true],
    ['¿Y mañana en Cusco? No consultes otras fuentes.', true],
    ['No uses solo lo anterior, busca en la web las noticias de hoy.', false],
    ['Busca en la web la frase «sin buscar en la web»', false],
  ]) {
    const requests = [];
    const res = new PassThrough();
    res.resume();
    const openai = { chat: { completions: { create: async body => {
      requests.push(body);
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'final', type: 'function', function: { name: 'finalize', arguments: '{"answer":"Respuesta local."}' } },
      ] } }] };
    } } } };
    await stream.runAgenticChat({
      openai, model: 'gpt-4o-mini', provider: 'openai', res, toolContext: context,
      userQuery,
      history: [{ role: 'user', content: 'Antes pedí responder sin buscar en la web.' }],
      selection: { intent: 'web_search' }, webSearchIntent: { tool: 'web_search', force: true, suggest: true },
      maxSteps: 2, maxRuntimeMs: 6500, signal: AbortSignal.timeout(8000),
    });
    assert.ok(requests.length);
    for (const body of requests) {
      const tools = body.tools.map(def => def.function);
      assert.equal(tools.some(tool => tool.name === 'web_search'), !declined);
      if (declined) {
        assert.equal(tools.some(tool => WEB_TOOLS.includes(tool.name)), false);
        assert.notEqual(body.tool_choice?.function?.name, 'web_search');
        const skill = tools.find(tool => tool.name === 'run_skill');
        if (skill) assert.equal(skill.parameters.properties.skillId.enum.includes('read_url'), false);
      }
    }
    assert.equal(context.disableWebSearch, undefined);
  }
});

test('a blocked recording link cannot be downloaded, but saved transcripts remain readable', async () => {
  const { PassThrough } = require('node:stream');
  const url = 'https://recordings.example/atlas.mp4';
  const history = [{ role: 'user', content: url }];
  for (const { prompt, disabled, permitted } of [
    { prompt: 'Transcribe este enlace', disabled: true, permitted: false },
    { prompt: 'Transcribe este enlace sin buscar en la web', permitted: false },
    { prompt: 'Transcribe este enlace', permitted: true },
  ]) {
    const res = new PassThrough();
    res.resume();
    const executed = [];
    const requests = [];
    // A stale model can request a tool even when it is no longer advertised.
    const calls = [
      { name: 'transcribe_url', arguments: JSON.stringify({ url }) },
      { name: 'transcript_lookup', arguments: '{}' },
      { name: 'finalize', arguments: '{"answer":"Consulta completada."}' },
    ];
    const openai = { chat: { completions: { create: async body => {
      const fn = calls[requests.length] || calls[2];
      requests.push(body);
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'call-' + requests.length, type: 'function', function: fn },
      ] } }] };
    } } } };
    await stream.runAgenticChat({
      openai, model: 'gpt-4o-mini', provider: 'openai', res, history, userQuery: prompt,
      toolContext: { userId: 'sample', chatId: 'sample', disableWebSearch: disabled },
      toolsOverride: ['transcribe_url', 'transcript_lookup', 'retranscribe_range'].map(name => ({
        name, description: 'Synthetic tool', parameters: { type: 'object', properties: {} },
        execute: async () => { executed.push(name); return { ok: true }; },
      })),
      maxSteps: 4, maxRuntimeMs: 6500, signal: AbortSignal.timeout(8000),
    });
    assert.deepEqual(executed, permitted ? ['transcribe_url', 'transcript_lookup'] : ['transcript_lookup']);
    const offered = requests[0].tools.map(t => t.function.name);
    assert.equal(offered.includes('transcribe_url'), permitted);
    assert.ok(offered.includes('transcript_lookup') && offered.includes('retranscribe_range'));
    const policy = requests[0].messages.filter(m => ['system', 'developer'].includes(m.role)).map(m => m.content).join('\n');
    assert.equal(policy.includes('usa `transcribe_url`'), permitted);
    assert.equal(policy.includes('URL aportada por el usuario en su mensaje anterior'), permitted);
  }
});
