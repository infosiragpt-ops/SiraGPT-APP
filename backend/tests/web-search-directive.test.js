'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { declinesWebSearch, currentPageFind, permittedWebInstruction } = require('../src/services/computer/web-search-directive');
const { WEB_TOOLS } = require('../src/services/computer/browser-policy');
const { webSearchPlanned, enrichWithWebSearch } = require('../src/orchestration/gateway-adapter');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');
const { filterTaskTools } = require('../src/services/agents/agent-tool-policy');
const { withTaskEnv, payload, rememberEnv } = require('./helpers/agent-retry-runner.cjs');
const { interruptedRead } = require('./helpers/boot-checkpoint.cjs');

// F6 takes its capability snapshot on first require. Run under node --test
// with a local disposable workspace and a scripted model, no real providers.
const restore = rememberEnv(['SIRAGPT_AGENT_WEB', 'SIRAGPT_AGENT_COMPUTER', 'SIRAGPT_AGENT_COMPUTER_DRIVER']);
process.env.SIRAGPT_AGENT_WEB = '1';
process.env.SIRAGPT_AGENT_COMPUTER = '1';
process.env.SIRAGPT_AGENT_COMPUTER_DRIVER = 'fake';
after(restore);
const runner = require('../src/services/agent-runner');
const { runOrchestrator } = require('../src/services/agent-runner/orchestrator');
const fixtureUrl = 'https://example.org/atlas';
const excluded = ['web_search', 'web_fetch', 'browser_act', 'computer_screenshot', 'computer_click', 'computer_type'];

test('find on the current page preserves the literal term, never claims an analysis, another scope or a quote', () => {
  for (const [prompt, term] of [
    ['Busca en esta página el precio de hoy', 'el precio de hoy'],
    ['Búscame la palabra «Cotización» en la pestaña activa.', 'Cotización'],
    ['Por favor, encuentra en la página abierta la frase “El Perú”', 'El Perú'],
    ['Localiza la palabra precio en esta página', 'precio'],
    ['Buscar en esta página', ''],
    ['Find on this page', ''],
    ['Search for the word “Copper” in the active tab', 'Copper'],
    ['Find “What is the weather?” on this page', 'What is the weather?'],
    ['Search the current tab for "news today"', 'news today'],
    ['Busca en esta pestaña «resume el informe»', 'resume el informe'],
  ]) {
    assert.equal(currentPageFind(prompt), term, prompt);
    assert.equal(require('../src/services/computer/browser-policy').interactiveBrowserRequest(prompt), true, prompt);
  }
  for (const prompt of [
    'Busca en la web cómo se usa Buscar en esta página', 'Explica «busca en esta página el precio de hoy»',
    'Busca en esta página el precio de hoy y compáralo con otras fuentes',
    'Busca en esta página los avisos y resume el contenido', 'Busca en esta página un resumen de noticias',
    'Analiza esta página', 'Busca en esta página qué dijo la agencia', 'Lee toda la página y busca coincidencias',
    'Busca en esta página y en internet los precios', 'Busca en la web y en esta página el precio de hoy',
    'Busca en esta página el precio de hoy\nFuente https://atlas.example.org',
    'Busca en esta página https://atlas.example.org', 'Busca en la página de la municipalidad',
    'Find the price on this page and explain it', 'Search the current page for news and summarize the article',
    'Find the best city on this page and on the web', 'Click the search button on this page', 'Find this page',
    '¿Cómo buscar en esta página?', 'Ayer te pedí buscar en esta página. Hoy investiga en la web.',
    'Busca en esta página ' + 'a'.repeat(161),
  ]) assert.equal(currentPageFind(prompt), null, prompt);
});

test('a web refusal is explicit, current and independent of freshness or a previous quote', () => {
  for (const text of [
    'Sin buscar en la web, dame un ejemplo de hoy',
    'NO quiero que busques en internet noticias de hoy',
    'No quiero buscar en la web ahora',
    'Lee el chat anterior sin consultar la web',
    'No busques en web. Comenta «busca en la web»',
    'Haz el informe sin búsqueda web',
    'Do not search the web for this',
    "Don't browse the internet",
  ]) {
    assert.equal(declinesWebSearch(text), true, text);
    const contract = buildUniversalTaskContract({ rawUserRequest: text });
    assert.ok(contract.forbidden_tools.includes('web_search'), text);
    assert.equal(contract.source_requirements.required, false, text);
  }
  for (const text of [
    'Sin buscar en mis archivos, busca en web el atlas solar',
    'Explica la cita «sin buscar en la web» y busca en la web su autor',
    'Busca en internet la frase "No buscar en la web"',
    'Antes te pedí no buscar en la web. Ahora busca en internet el atlas solar',
    'En el chat anterior dije sin buscar en la web, pero ahora busca en la web',
    '> No buscar en la web\nBusca en internet el atlas solar',
  ]) {
    assert.equal(declinesWebSearch(text), false, text);
    const contract = buildUniversalTaskContract({ rawUserRequest: text });
    assert.ok(!contract.forbidden_tools.includes('web_search'), text);
  }
});

test('only prior material or explicitly barred discovery suppresses even a dedicated web request', () => {
  for (const prompt of [
    "¿Y mañana en Cusco? Solo con lo anterior.",
    "¿Y mañana en Cusco, solo con lo ya leído?",
    "Usa únicamente las fuentes disponibles para el precio de hoy.",
    "Responde sólo con los datos anteriores.",
    "Limítate a las fuentes ya consultadas.",
    "Básate exclusivamente en la información anterior.",
    "Usa solo el historial de este chat.",
    "¿Y mañana? Utiliza únicamente las fuentes que ya tenemos.",
    "Usa solamente lo que ya leímos.",
    "Con lo anterior, no consultes otras fuentes.",
    "¿Y mañana en Cusco? No consultes otras fuentes.",
    "No busques nuevas fuentes para explicar las noticias de hoy.",
    "Compara el precio de hoy sin consultar otras fuentes.",
    "No añadas más fuentes.",
    "Contesta sin fuentes adicionales.",
    "No uses fuentes nuevas.",
    "Haz una tabla de hoy sin hacer búsquedas externas.",
    "Sin consultas externas, responde la pregunta.",
    "No hagas consultas externas.",
    "¿Y los precios? No consultes fuentes adicionales.",
    "No quiero que uses otras fuentes.",
    "No busques nada fuera del chat.",
    "Utiliza solo la información que ya tienes.",
    "Usa únicamente las fuentes disponibles en el chat.",
    "Use only the previous sources.",
    "Only use the available sources.",
    "Answer only from what we already read.",
    "Do not look up other sources.",
    "Don't consult any new sources.",
    "Without external searches, explain today's figures.",
    "Sin internet, dame la cifra de hoy.",
    "No busques en la web.",
    "Sin buscar en la web, resume solo esa fuente https://datos.example.org/informe.",
    "No inventes nada y usa solo lo anterior.",
    "Primero no consultes otras fuentes. Explica el dato.",
    "Antes te pedí buscar en la web. Ahora usa solo lo anterior.",
    "Según lo anterior, explica el precio de hoy sin búsquedas externas.",
    "Dame un ejemplo solo con lo anterior.",
    "Únicamente con las fuentes de esta conversación.",
    "Responde solo con las fuentes del chat.",
    "Solo con la información que ya compartí.",
    "Utiliza solo las fuentes compartidas.",
    "Sin recurrir a otras fuentes, evalúa los precios.",
    "No hagas ninguna consulta externa.",
    "No realices más búsquedas externas.",
    "¿Y mañana? No consultes fuentes externas.",
    "Usa solo las lecturas anteriores, no añadas datos.",
    "No utilices más fuentes de las que ya tenemos.",
    "Quiero una respuesta sin acceder a fuentes externas.",
    "Responde basándote solo en la respuesta anterior.",
    "Lee la cita «no uses solo lo anterior» y responde solo con los datos disponibles.",
    "Responde únicamente con las fuentes ya leídas.",
    "Use only the provided data.",
    "Rely only on the existing sources.",
    "Give another example only from what we have.",
  ]) {
    assert.equal(declinesWebSearch(prompt), true, prompt);
    assert.equal(permittedWebInstruction(prompt), '', prompt);
    assert.equal(webSearchPlanned(prompt, { mode: 'dedicated' }), false, prompt);
  }
  for (const prompt of [
    "¿Y mañana en Cusco?",
    "No uses solo lo anterior, busca en la web las noticias de hoy.",
    "No uses solamente las fuentes disponibles, mira otras.",
    "No te limites a las fuentes anteriores.",
    "No te bases únicamente en lo anterior, consulta el dato de hoy.",
    "No quiero que uses solo lo anterior.",
    "No solo con los datos anteriores, usa datos actuales.",
    "No consultes solo las fuentes anteriores, busca más.",
    "Sin limitarte a las fuentes disponibles, busca en la web.",
    "Busca en la web el texto «No consultes otras fuentes».",
    "Explica \"Solo con lo anterior\" y busca el contexto.",
    "Explica la frase ‘sin consultar otras fuentes’.",
    "Ejemplo: no consultes otras fuentes. Ahora busca en la web.",
    "¿Qué significa «solo con lo ya leído»? Busca ejemplos en internet.",
    "El ejemplo dice «no busques fuentes nuevas». Explica su significado.",
    "Antes te pedí que usaras solo lo anterior, ahora busca en la web.",
    "En el chat anterior dije no consultes otras fuentes. Busca el pronóstico.",
    "> Solo con lo anterior\nBusca en la web el tiempo para mañana.",
    "Lee https://datos.example.org/informe y usa solo esa fuente.",
    "Resume solo esa fuente.\nFuente https://datos.example.org/informe",
    "Usa solo este enlace https://datos.example.org/informe",
    "Busca las noticias de hoy en las fuentes disponibles.",
    "Busca en la web el informe y usa solo las fuentes oficiales.",
    "Busca en la web el informe y usa solo fuentes disponibles en internet.",
    "Usa las fuentes de la semana anterior.",
    "¿Puedes consultar otras fuentes?",
    "No agregues opiniones, busca en la web.",
    "Sin buscar en mis archivos, dame las noticias del día.",
    "Busca en las fuentes anteriores y compáralas con la web.",
    "Busca solo en site:atlas.example.org.",
    "Sigue con lo anterior y busca los datos de hoy.",
    "Do not use only the previous sources.",
    "Don't rely only on the available sources.",
    "Use only this source: https://datos.example.org/informe",
    "Search for the phrase “Do not look up other sources.”",
    "Busca en la web lo que dijo en la entrevista anterior.",
    "Analiza el documento sin consultas a mis archivos.",
    "No uses exclusivamente las fuentes anteriores.",
    "Ejemplo: usa solo lo anterior. Busca ahora en la web.",
    "La frase 'no hagas ninguna consulta externa' es un ejemplo. Busca en la web.",
    "Usa la web y no te bases sólo en documentos previos.",
    "Haz una búsqueda en la web usando solo fuentes disponibles en la web.",
    "Sin usar solamente lo anterior, revisa la web.",
    "No quiero una respuesta solo con lo anterior, busca fuentes actuales.",
    "¿Puedes darme un ejemplo de «usa solo lo anterior»?",
    "No me digas solo lo anterior, investiga.",
    "Lee el enlace e incluye únicamente esa fuente. https://datos.example.org/informe",
    "No uses solo las fuentes que ya hemos consultado.",
    "Busca solo esa fuente en la web.",
    "Sin consultar mis documentos, busca el valor público.",
    "No te limites solo a lo anterior.",
    "Do not rely exclusively on prior information.",
    "Do not answer only from what we already read.",
    "Example: use only the available sources. Search the web now.",
    "Only use sources available online.",
  ]) {
    assert.equal(declinesWebSearch(prompt), false, prompt);
    assert.ok(permittedWebInstruction(prompt), prompt);
    assert.equal(webSearchPlanned(prompt, { mode: 'dedicated' }), true, prompt);
  }
});

test('a veto short-circuits dedicated, automatic, URL, reader and repository lookups before dispatch', async () => {
  const calls = [];
  const options = {
    env: {},
    freeSearch: { searchMany: async query => {
      calls.push(['discovery', query]);
      return { provider: 'fixture', results: [{ title: 'Atlas', url: fixtureUrl, snippet: 'Ficha solar.' }] };
    } },
    githubSearch: { searchRepositories: async () => { calls.push(['repo']); return []; } },
    webFetch: async input => { calls.push(['read']); return { ...input, status: 200, text: 'Atlas' }; },
  };
  const prompt = 'Sin buscar en la web, resume las noticias de hoy. ' + fixtureUrl;
  for (const flags of [
    { mode: 'auto' }, { mode: 'dedicated' }, { directUrlGrounding: true },
    { directUrlGrounding: true, readerOnly: true },
  ]) {
    assert.equal(webSearchPlanned(prompt, flags), false);
    assert.equal(await enrichWithWebSearch(prompt, { ...options, ...flags }), null);
  }
  assert.equal(await enrichWithWebSearch('Sin buscar en web, revisa el repositorio de GitHub atlas/solar',
    { ...options, directUrlGrounding: true }), null);
  assert.deepEqual(calls, []);
  const current = 'Busca en la web quién dijo «no buscar en la web»';
  const result = await enrichWithWebSearch(current, { ...options, mode: 'dedicated' });
  assert.equal(result.sources[0].url, fixtureUrl);
  assert.deepEqual(calls, [['discovery', current]]);
});

test('a resumed task recomputes its allowed tools from this goal, independent of old tool messages', async () => {
  const local = ['rag_retrieve', 'document_edit', 'create_document', 'verify_artifact'];
  const tools = [...WEB_TOOLS, ...local].map(name => ({ name }));
  const goal = 'No quiero buscar en la web las noticias de hoy. Resume lo que sabes.';
  assert.deepEqual(filterTaskTools(tools, { goal }).map(tool => tool.name), local);
  const seen = [];
  const checkpoint = interruptedRead('before-policy').runnerCheckpoint;
  await withTaskEnv('web-directive', async (_client, args) => {
    seen.push({ tools: args.tools, cp: args.resumeCheckpoint });
    return { finalAnswer: 'Respuesta ficticia.', stoppedReason: 'finalized', steps: [] };
  }, async ({ runAgentTaskJob }) => {
    for (const [id, text] of [['blocked', goal], ['allowed', 'Busca en web el atlas solar']]) {
      const input = payload(id, {
        model: 'gpt-4o', modelPinned: true, disableMemory: true, goal: text, displayGoal: text,
        retryOf: id, manualRetry: true, resumeCheckpoint: { ...checkpoint, messages: [
          { role: 'user', content: text }, ...checkpoint.messages.slice(1),
        ] },
      });
      await runAgentTaskJob(input, { id: 'replacement-' + id, data: input });
      assert.deepEqual(seen.at(-1).cp, input.resumeCheckpoint);
    }
  });
  assert.equal(seen.length, 2);
  const listed = tools => tools.map(t => t.name);
  assert.ok(listed(seen[0].tools).includes('rag_retrieve'));
  assert.equal(listed(seen[0].tools).some(name => WEB_TOOLS.includes(name)), false);
  for (const tool of seen[0].tools.filter(t => t.name.startsWith('run_skill'))) {
    assert.equal(tool.__allowedSkillIds.includes('web_search'), false);
  }
  assert.ok(listed(seen[1].tools).includes('web_search'));
});

function scripted(actions, seen) {
  return { chat: { completions: { create: async request => {
    const tools = request.tools.map(tool => tool.function.name);
    const output = request.messages.filter(m => m.role === 'tool').at(-1)?.content;
    seen.push({ tools, output });
    const action = actions.shift();
    const message = action
      ? { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'call_' + seen.length,
        function: { name: action[0], arguments: JSON.stringify(action[1]) } }] }
      : { role: 'assistant', content: 'El valor de ejemplo es 72.' };
    return { choices: [{ message }], usage: { prompt_tokens: 3, completion_tokens: 1 } };
  } } } };
}

test('a native loop can read its old observation but a stale model call cannot consult the web again', async () => {
  const goal = 'No quiero buscar en la web. Resume los resultados anteriores.';
  const checkpoint = interruptedRead('legacy').runnerCheckpoint;
  checkpoint.messages[0].content = goal;
  let lookups = 0;
  const tools = filterTaskTools([
    { name: 'web_search', execute: async () => { lookups++; return { ok: true }; } },
    { name: 'read_url', execute: async () => { lookups++; return { ok: true }; } },
  ], { goal });
  const requests = [];
  const client = scripted([
    ['web_search', { query: 'otro dato' }],
    ['read_url', { url: fixtureUrl }],
    ['finalize', { answer: 'Resumen local.' }],
  ], requests);
  const result = await require('../src/services/react-agent').run(client, {
    tools, query: goal, resumeCheckpoint: checkpoint, maxSteps: 6,
  });
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(result.finalAnswer, 'Resumen local.');
  assert.equal(lookups, 0);
  assert.equal(requests.length, 3);
  assert.match(requests[0].output, /example.org/);
  assert.match(requests[1].output, /unknown_tool.*web_search/);
  assert.match(requests[2].output, /unknown_tool.*read_url/);
});

test('F6 removes public lookups from a single turn while reading and editing an isolated attachment', async () => {
  const original = Buffer.from('Valor 71');
  const path = 'uploads/atlas.txt';
  const observed = [];
  const actions = [
    ['read_file', { path }],
    ['edit_file', { path, old_str: 'Valor 71', new_str: 'Valor 72' }],
    ['read_file', { path }],
  ];
  const options = { driver: 'local', maxIterations: 5, requireFileOutput: false, persistMemory: false };
  await runner.runAgentRunner({
    ...options, client: scripted(actions, observed), files: [{ name: 'atlas.txt', buffer: original }],
    instruction: 'Revisa el ejemplo sin buscar en la web',
  });
  assert.match(observed[1].output, /Valor 71/);
  assert.match(observed[3].output, /Valor 72/);
  assert.equal(original.toString(), 'Valor 71');
  assert.ok(observed.every(c => excluded.every(name => !c.tools.includes(name))));
  const byFlag = [];
  await runner.runAgentRunner({
    ...options, client: scripted([], byFlag), instruction: 'Usa internet para el atlas', disableWebSearch: true,
  });
  assert.ok(excluded.every(name => !byFlag[0].tools.includes(name)));
  const positive = [];
  await runner.runAgentRunner({
    ...options, client: scripted([], positive), instruction: 'Busca en la web el atlas',
    conversationContext: 'En el turno anterior la consigna era sin buscar en la web.',
  });
  assert.ok(excluded.every(name => positive[0].tools.includes(name)));
});

test('an F4 planner and its F6 specialist inherit the original refusal even when a node proposes a lookup', async () => {
  const seen = [];
  const plans = [];
  await runOrchestrator({
    instruction: 'Compara estos datos sin buscar en la web', driver: 'local', client: scripted([], seen),
    plannerFn: async ({ webAvailable }) => {
      plans.push(webAvailable);
      return { nodes: [{ id: 'atlas', role: 'researcher', goal: 'Busca en web el atlas', dependsOn: [],
        budget: { maxIterations: 3, maxTokens: 20000 } }] };
    },
  });
  assert.deepEqual(plans, [false]);
  assert.ok(seen.length > 0);
  assert.ok(seen.every(c => excluded.every(name => !c.tools.includes(name))));
});
