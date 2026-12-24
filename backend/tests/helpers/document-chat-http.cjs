'use strict';

// Real Express /doc/generate and /search/agentic handlers, validators, turn
// store and SSE serialization. The database, identity, quota middleware and
// model are local doubles. No database engine or credentials are used.
const path = require('node:path');
const src = path.join(__dirname, '../../src');
const { researchApp } = require('./academic-http-app.cjs');

function stub(rel, exports) {
  const file = require.resolve(path.join(src, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

function documentApp(report = () => {}, { useEditor = false } = {}) {
  const setup = researchApp(report);
  const { app, control, db } = setup;
  const quota = [], executions = [], pipeline = [];
  db.file = { findMany: async () => [] };
  stub('middleware/enforce-plan-quota', { enforcePlanQuota: () => (req, res, next) => {
    quota.push(req.body.chatId);
    if (control.limited) return res.status(429).json({ error: 'quota' });
    next();
  } });
  stub('services/observability/turn-failures', { beginTurn() {}, finishTurn() {} });
  stub('services/agent-runner/telemetry', { logDocumentRouting() {} });
  stub('services/chat-skills', { normalizeSelectedSkillNames: value => value || [] });
  stub('services/agents/agentic-trigger', { isDocumentEditRequest: () => false });
  stub('services/project-context', { buildProjectPromptHeader: () => '', buildProjectRuntimeDocuments: () => [] });
  stub('services/previous-turn-document-context', {
    collectPreviousTurnContext: async ({ fileIds }) =>
      ({ applied: false, fileIds, conversationContext: control.prior || null }),
  });
  if (!useEditor) stub('services/source-preserving-document-edit', {
    tryGenerateSourcePreservingDocumentEdit: async () => null,
    isSourcePreservingEditRequest: () => false,
  });
  stub('services/document-pipeline/advanced-document-pipeline', {
    async *streamAdvancedDocumentPipeline(args) {
      pipeline.push(args);
      if (control.render) return yield* control.render(args);
      yield { type: 'final', ...await createFile(args) };
    },
  });

  async function createFile(args) {
    if (control.produce) return control.produce(args);
    const format = args.format || (/\bpptx\b/i.test(args.routingPrompt) ? 'pptx' : 'docx');
    const file = { id: 'local-test-file', filename: 'Energía.' + format, type: 'doc', format };
    if (control.durable) file.url = '/api/agent/artifact/local-test-file';
    else file.dataUrl = 'data:application/octet-stream;base64,Y29udGVuaWRv';
    return { content: 'Resultado local sobre energía solar.', file, format };
  }
  stub('services/agent-runner', {
    runnerModelSpec: () => null,
    async runAgentRunnerForDocRoute(args) {
      executions.push(args);
      report({ docStarted: args.chatId });
      args.signal.addEventListener('abort', () => report({ docStopped: args.chatId }), { once: true });
      if (control.runDocument) return control.runDocument(args);
      args.onStage({ label: 'Analizando las fuentes de prueba', pct: 28 });
      if (control.block) await control.block(args);
      if (control.decline) return null;
      if (control.failRunner) return { agentRunnerClaimed: true, reason: 'no_output' };
      return createFile(args);
    },
  });
  app.use('/api/doc', require('../../src/routes/doc'));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(503).json({ code: 'UNAVAILABLE' });
  });
  return { ...setup, quota, executions, pipeline };
}

module.exports = { documentApp };
