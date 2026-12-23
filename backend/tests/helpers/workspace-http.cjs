'use strict';

// Used only by the isolated workspace tests, with in-memory persistence
// or an explicitly supplied private PostgreSQL fixture. All users, tools,
// model outputs and search providers are doubles.
if (process.env.NODE_ENV !== 'test' || !process.send || !process.env.SIRAGPT_COWORK_STORE_DIR) {
  throw new Error('Only available inside the isolated workspace test');
}

const assert = require('node:assert/strict');
const express = require('express');
const { createFakePrisma } = require('./fake-memory-prisma');

const socket = process.env.SIRA_QA_PG_SOCKET;
const db = socket
  ? require('../../../scripts/workspace-qa/private-store.cjs').memoryClient(socket)
  : createFakePrisma();
const owner = 'workspace-owner';
const authenticateToken = (req, _res, next) => {
  req.user = { id: req.get('x-test-viewer') === 'other' ? 'other' : owner };
  if (upstream && req.originalUrl === '/api/search/reader' && req.body?.kind === 'search') {
    report({ lookup: req.body.value, userId: req.user.id });
    _res.once('close', () => { if (!_res.writableEnded) report({ left: req.body.value }); });
  }
  next();
};
function replaceModule(path, exports) {
  const filename = require.resolve(path);
  require.cache[filename] = { filename, id: filename, loaded: true, exports };
}
replaceModule('../../src/middleware/auth', { authenticateToken });
replaceModule('../../src/config/database', db);
const upstream = process.env.SIRA_QA_READER_HTTP === '1';
const report = value => { if (process.connected) process.send(value); };
if (upstream) require('./reader-upstream.cjs').install({ replaceModule, report });
// Real memory erasure fence. Document and episode stores use the fixture root.

const vault = require('../../src/services/memory/vault');
vault.setDeps({ prisma: db, log: { info() {}, warn() {} } });
const { createReaderHandler } = require('../../src/services/web/browser-reader');
const { attachHarness } = require('../../src/services/agent-harness/run-agent-turn');
const { createAgentHarnessRouter } = require('../../src/routes/agent-harness');

const consolidation = require('../../src/services/memory/consolidation');
consolidation.setDeps({
  prisma: db,
  log: { info() {}, warn() {} },
  llm: { chat: { completions: { create: async body => {
    const rows = body.messages[1].content.split('\n').slice(1).filter(Boolean).map(line => JSON.parse(line));
    report({ consolidate: rows.length });
    const proposal = { drop: [], notes: 'Se agruparon las preferencias de tabla.', entries: [
      { text: 'Prefiero una tabla breve', from: rows.map(row => row.id), topic: 'preference' },
    ] };
    return { choices: [{ message: { content: JSON.stringify(proposal) } }] };
  } } } },
});
const app = express();
app.use(express.json({ limit: '128kb' }));
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.sendStatus(403);
  if (origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, PATCH, OPTIONS');
    res.set('Access-Control-Allow-Headers', req.get('access-control-request-headers') || 'content-type');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  const path = req.path;
  if (!/^\/api\/(?:memory(?:\/[\w-]+|\/consolidation\/(?:run|[\w-]+\/revert))?|agent\/permission|search\/reader|ai\/generate|fixture-history|chats\/work\/summary|agent-runs\/fixture-trace-01\/activity)$/.test(path)) return res.sendStatus(404);
  report({ request: path, method: req.method });
  return next();
});
if (process.env.SIRA_QA_CHAT_WORK === '1') {
  const { writeTaskSnapshot } = require('../../src/services/agents/task-store');
  const { chatWorkRoute } = require('../../src/services/chat-work-summary');
  const rows = ['verifying', 'queued', 'planning', 'shipping', 'executing', 'running'];
  rows.forEach((status, index) => {
    writeTaskSnapshot({
      taskId: 'private-job-' + index, chatId: 'sample-' + index, userId: index === 5 ? 'other' : owner, status,
      updatedAt: new Date(Date.now() - (index === 2 ? 900_000 : index * 1000)).toISOString(),
      displayGoal: 'never display this instruction',
    });
  });
  app.get('/api/chats/work/summary', authenticateToken, chatWorkRoute({
    chat: { findMany: async ({ where }) => where.id.in.map(id => ({
      id, userId: owner, deletedAt: null, isArchived: false, projectId: null, runs: [], messages: [],
    })) },
  }));
}
app.use('/api/memory', require('../../src/routes/memory'));
app.use('/api/agent-runs', require('../../src/routes/agent-runs'));

// A long saved turn exercises the real compact history and private read
// projections. No second model run or real database is required.
app.get('/api/fixture-history', authenticateToken, (_req, res) => {
  const { buildAgentMetadata } = require('../../src/services/agent-harness/agent-steps-store');
  const { publicAgentMetadata } = require('../../src/services/agent-harness/trace-values');
  const traceId = 'fixture-trace-01';
  const message = { id: 'historical-answer', chatId: 'workspace-chat', role: 'ASSISTANT', deletedAt: null, chat: { userId: owner, deletedAt: null } };
  const steps = Array.from({ length: 79 }, (_, stepIndex) => ({
    stepIndex, type: 'reasoning', status: 'completed', result: 'private-history-text',
  }));
  const add = (toolName, status, extra = {}) => steps.push({
    toolName, status, stepIndex: steps.length, type: 'tool_call', durationMs: 430,
    isError: status !== 'completed', args: 'private-input', result: 'private-output', ...extra,
  });
  add('web_search', 'completed', {
    humanDescription: 'Buscar el atlas', search: { count: 1, sources: [{ url: 'https://docs.example.org/atlas', title: 'Atlas' }] },
  });
  add('project_write', 'denied');
  add('ws_read', 'interrupted');
  add('verify_visual', 'error');
  add('create_document', 'completed');
  db.agentStep = { findMany: async ({ where, select }) => {
    assert.equal(where.traceId, traceId);
    assert.ok(select.stepIndex && !select.args && !select.result);
    if (where.message.chat.userId !== owner) return [];
    return steps.map(step => ({ ...step, message }));
  } };
  const meta = buildAgentMetadata({ steps, toolCallCount: 5, errorCount: 3, durationMs: 16_000, stoppedReason: 'finalized' });
  res.json({ id: message.id, chatId: message.chatId, agentMetadata: publicAgentMetadata({ ...meta, traceId }) });
});
app.use('/api/agent', createAgentHarnessRouter({ authenticateToken, prisma: db }));
const url = 'https://docs.example.org/atlas';
const comparisonSources = [
  { url: 'https://atlas.example.org/sol', title: 'Energía solar en la costa', snippet: 'Índice de radiación por zona y mes.' },
  { url: 'https://datos.example.org/costa', title: 'Mediciones de campo', snippet: 'Resultados del equipo local.' },
  { url: 'https://revista.example.org/junio', title: 'Edición de junio', snippet: 'Resumen de actualidad.' },
];
let attempts = 0;
if (upstream) {
  app.use('/api/search', require('../../src/routes/search'));
} else app.post('/api/search/reader', authenticateToken, createReaderHandler({
  async search(value, opts) {
    const { userId } = opts;
    report({ lookup: value, userId });
    if (value === 'mapas solares') {
      const { fastSearch } = require('../../src/services/agents/web-search/fast-search');
      return fastSearch(value, { ...opts, redis: null, ladder: [{
        id: 'fixture', enabled: () => true, async run(query, { domains, freshness }) {
          report({ searched: query, domains, freshness });
          return [
            { ...comparisonSources[1], date: '2026-06-21' },
            { ...comparisonSources[0], age: 'hace 5 días' },
            { url: 'https://fake-atlas.example.org/image', title: 'Dominio parecido' },
            { url: 'https://atlas.example.org/sol#top', title: 'Duplicado' },
            { url: 'https://atlas.example.org/private?token=fixture', title: 'Enlace privado' },
          ];
        },
      }] });
    }
    if (value === 'energía comparada') return { results: comparisonSources };
    return { results: [
      { url: 'http://127.0.0.1/not-public', title: 'No mostrar' },
      { url, title: 'Atlas solar del sur', snippet: 'Investigación simulada.' },
      { url: url + '#duplicate', title: 'Repetida' },
      ...(value === 'contrastar' ? [
        { url: 'https://datos.example.org/serie_(sur)?lang=es', title: 'Datos de campo', snippet: 'Solo en el lector.' },
        { url: 'https://otro.example.org/informe!', title: 'Informe externo', snippet: 'Resumen de otra página.' },
        { url: 'https://cuarto.example.org/', title: 'Otra opción' },
      ] : []),
    ] };
  },
  async read(args) {
    const index = comparisonSources.findIndex(s => s.url === args.url);
    if (index !== -1) {
      report({ read: args.url });
      if (index === 2 && ++attempts === 1) return { status: 503 };
      if (index === 1) return {
        status: 200, finalUrl: 'https://campo.example.org/informe?mes=6&zona=sur', truncated: true,
        title: 'Mediciones del litoral sur',
        text: [
          'En junio la estación del sur recibió 5,6 horas de sol al día.',
          'El registro de energía se tomó a mediodía. El equipo utilizó la misma escala para todas las estaciones.',
          '=SUM(50,2)', 'La serie de la estación del puerto aún está en revisión.',
        ].join('\n'),
      };
      return {
        status: 200, finalUrl: comparisonSources[0].url, title: 'Energía solar en la costa',
        text: [
          'La costa recibió más luz en junio que en mayo. La media de las estaciones fue de 5,4 horas diarias.',
          'La energía aumentó un 12 %.',
          'Los equipos registraron el valor diario durante treinta días, incluso con nubosidad.',
          'La energía aumentó un 12 %.',
          'La comparación excluye las estaciones que cambiaron de ubicación.',
        ].join('\n'),
      };
    }
    assert.equal(args.url, url);
    report({ read: args.url });
    return { status: 200, finalUrl: url, title: 'Atlas solar del sur', text: 'Lectura integrada del atlas.' };
  },
}));

// Two protocols. A deterministic pair of concurrent actions exercises
// approval races. The atlas scenario runs the full agent loop instead.
let agentFixture;
app.post('/api/ai/generate', authenticateToken, async (req, res) => {
  const abort = new AbortController();
  // The test can intentionally break the transport before a text token.
  const cut = cmd => { if (cmd === 'disconnect-stream') res.destroy(); };
  process.on('message', cut);
  res.once('close', () => {
    process.off('message', cut);
    abort.abort();
  });
  res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  res.flushHeaders();
  function write(frame) {
    report({ frame: frame.type, id: frame.id, permit: frame.permissionId, status: frame.status });
    if (!res.destroyed) res.write('data: ' + JSON.stringify(frame) + '\n\n');
  }
  try {
    if (req.body.webSearchMode === 'dedicated' && /\nFuente https:/.test(req.body.prompt)) {
      // Drive the real target parser, fetch budget and evidence sandbox.
      // Network I/O, completion and the response envelope remain local doubles.
      let readerCoverage;
      const result = await require('../../src/orchestration/gateway-adapter').enrichWithWebSearch(req.body.prompt, {
        mode: 'dedicated', env: {}, readerOnly: true, directUrlGrounding: true, signal: abort.signal,
        onReaderCoverage: value => { readerCoverage = value; },
        webFetch: async ({ url: target }) => {
          report({ target });
          if (target.endsWith('/informe!')) throw new Error('unavailable');
          return { url: target, status: 200, title: target === url ? 'Atlas' : 'Datos',
            text: 'Evidencia ficticia.', truncated: target !== url };
        },
        freeSearch: { search: async () => { throw new Error('unexpected discovery'); } },
      });
      const frame = { type: 'web_sources', readerCoverage, sources: result?.sources || [], query: '', provider: 'web_fetch' };
      report({ submitted: req.body.prompt, referenceFrame: frame });
      write(frame);
      write({ content: 'Comparación de prueba.' });
      return res.end('data: [DONE]\n\n');
    }
    if (String(req.body.prompt).includes('caso del atlas')) {
      if (!agentFixture) {
        agentFixture = require('./workspace-agent.cjs');
        agentFixture.install(report);
      }
      return await agentFixture.agentTurn({ req, res, signal: abort.signal, report, vault });
    }
    const index = await vault.buildIndexBlock(req.user.id);
    report({ recallsAtlas: index.includes(url), chat: req.body.chatId });
    const actions = [
      { tool: 'write_file', args: { path: 'prueba/Resumen.docx' } },
      { tool: 'web_fetch', args: { url } },
    ];
    const userId = req.user.id;
    const chatId = req.body.chatId;
    assert.equal(chatId, 'workspace-chat');
    const harness = await attachHarness({
      chatId, userId, mcpEnabled: false, signal: abort.signal, write,
      describeTool: name => name === 'write_file' ? 'Guardar el resumen' : 'Consultar el atlas',
      tools: actions.map(({ tool }) => ({
        name: tool,
        execute(args, ctx) {
          assert.equal(ctx.approved, true);
          assert.equal(ctx.approvalGranted, true);
          report({ executed: tool });
          return { ok: true };
        },
      })),
    });
    for (const { tool } of actions) harness.registry.setToolMeta(tool, { permissionTier: 'confirm' });
    harness.onStepStart({ actions });
    await Promise.all(actions.map(async action => {
      const tool = harness.tools.find(t => t.name === action.tool);
      try { action.observation = await tool.execute(action.args, { chatId, userId }); }
      catch (error) {
        if (!error.message.startsWith('permission_denied:')) throw error;
        action.observation = { error: 'permission_denied' };
      }
    }));
    harness.onStepDone({ actions });
    const text = 'Revisión de prueba terminada.';
    const result = harness.finish({ finalAnswer: text, stoppedReason: 'finalize' });
    report({ steps: result.steps.map(s => s.status), count: result.toolCallCount });
    write({ content: text });
    res.end('data: [DONE]\n\n');
  } catch (error) {
    if (abort.signal.aborted) {
      report({ dropped: true });
      return;
    }
    report({ failure: error.message });
    res.end('data: [DONE]\n\n');
  }
});

const server = app.listen(0, '127.0.0.1', () => report({ port: server.address().port }));
process.once('disconnect', () => {
  server.close(() => { if (socket) void db.$disconnect(); });
  server.closeAllConnections();
});
