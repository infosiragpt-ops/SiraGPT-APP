'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const express = require('express');
const { body, validationResult } = require('express-validator');
const { tryConsumePlanQuota } = require('../src/services/plan-quota');
const { deliverDocumentEdit } = require('../src/services/document-editor/deliver-edit');

// POST /api/ai/document-edit: wiring contracts plus the isolated real handler
// below. The document-editing engine has its own chat-document-editor suite.
const source = fs.readFileSync(path.join(__dirname, '../src/routes/ai.js'), 'utf8');
const start = source.indexOf("  '/document-edit',");
const end = source.indexOf("router.post('/stop-stream'", start);
const route = source.slice(start, end);

test('generate skips passage search and professional analysis only for one explicit owned Word cover operation', async () => {
  const section = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  const blocks = [
    section('function resolveFileId(', 'function isImageMime('),
    section('const directWordCover =', '// ── Parallel enrichment'),
    section('let operationalRagContext =', '// Attribution-driven RAG'),
    section('let documentEnrichment =', 'let universalTaskContract ='),
  ].join('\n');
  const command = 'quitale la portada la primera pagina y dame el docuemto';
  const word = { id: 'original', originalName: 'Tesis.docx' };
  async function callsFor({ prompt = command, files = [word.id], processedFiles = [word], ...body } = {}) {
    const calls = [];
    await vm.runInNewContext('(async () => {\n' + blocks + '\n})()', {
      req: { body: { files, ...body } }, prisma: {}, isAuth: true, userId: 'owner', canPersist: false,
      verifiedCodingWorkspace: null, __publicWebReadonly: false, customGpt: null, project: null,
      actualModel: 'chosen', actualProvider: 'chosen-provider', isSiraMiniAlias: () => false,
      prompt, processedFiles, langResolution: null, __pr3CorefResult: null, process: { env: {} },
      require: (name) => name === '../services/agentic-chat-stream' ? { isEnabled: () => true }
        : require('../src/services/docx-engine/cover-request'),
      turnProgress: { begin: () => null }, turnProgressLib: { ragProgressSink: () => ({}) },
      rag: { getOpenAI: () => null }, operationalRag: { retrievalQueryFor: () => prompt,
        buildRuntimeContext: async () => { calls.push('retrieval'); } },
      documentAnalysisQuality: { buildPromptBlock: () => '' }, isImageFileRecord: () => false,
      documentProfessionalAnalyzer: { buildEnrichedFileContext: async () => { calls.push('analysis'); } },
      ENRICHMENT_BLOCK_ORDER: [], generateLog: { warnError: (_, err) => { throw err; } },
    });
    return calls;
  }
  assert.deepEqual(await callsFor(), []);
  for (const input of [{ prompt: 'Resume la tesis' }, { prompt: 'Quita la portada y traduce el texto' },
    { files: ['foreign'] }, { files: ['original', 'other'] }, { chip: 'image' }, { disableAgentic: true },
    { processedFiles: [{ ...word, originalName: 'Tesis.pdf' }] }]) {
    assert.deepEqual(await callsFor(input), ['retrieval', 'analysis']);
  }
});

test('document-edit shares the /generate auth, scope and org guards', () => {
  assert.ok(start > 0 && end > start);
  assert.match(route, /authenticateToken,\s*requireScope\('ai:generate'\),\s*rejectInvalidTurn,\s*enforceOrgQuotaSafe,\s*enforceOrgRateLimitSafe,\s*enforceOrgBudgetSafe,/);
  assert.match(route, /prisma\.chat\.findFirst\(\{ where: \{ id: chatId, userId, deletedAt: null \}/);
  assert.match(route, /permission === 'read' \|\| permission === 'protected'/);
});

test('the picked model is resolved exactly like /generate and drives the editor client', () => {
  assert.match(route, /honorPickerModel\(model, \{ provider \}\)/);
  assert.match(route, /resolveGenerateProvider\(provider, model\)/);
  assert.match(route, /resolveCustomConnectionForTurn\(/);
  assert.match(route, /providerConnectionReady\(actualProvider\)/);
  assert.match(route, /modelRouter\.isPlanEligible\(catalogEntry\.plans, userPlan\)/);
  assert.match(route, /tryConsumePlanQuota\(/);
  assert.match(route, /createProviderClientForRequest\(actualProvider, req, \{ customConnection, model: actualModel \}\)/);
  assert.match(route, /llm: \{ client, model: actualModel, provider: actualProvider, toolCallMode \}/);
});

test('only the explicit Stop aborts; edits use the persistence-confirmed delivery path', () => {
  assert.match(route, /streamControllers\.set\(controllerKey, controller\)/);
  assert.doesNotMatch(route, /res\.on\('close'[^)]*abort|req\.on\('aborted'[^)]*abort/);
  assert.match(route, /require\('\.\.\/services\/document-editor\/deliver-edit'\)/);
  assert.match(route, /const delivery = await deliverDocumentEdit\(\{ result, files, persist: persistResult, chatId \}\)/);
  assert.match(route, /send\(\{ \.\.\.\(confirmed \|\| delivery\), userMessageId: documentTurn\.id/);
  assert.match(route, /const assistantMessageId = await persist\(content, \[\], \{ skipUsageMetering: true \}\)/);
  assert.match(route, /streamControllers\.delete\(controllerKey\)/);
});

// Execute the real route rather than duplicating its admission/metering logic.
// Storage and the external editor are boundaries; HTTP, validation, quota and
// delivery are the production implementations.
async function editorHttpFixture(t, mode = 'success', user = {}, request = {}) {
  const saves = [];
  let editorCalls = 0;
  let clientCalls = 0;
  let quotaChecks = 0;
  let expireBudget;
  const controllers = new Map();
  const router = express.Router();
  const pass = (_req, _res, next) => next();
  const context = {
    setSseHeaders: require('../src/utils/sse-headers').setSseHeaders,
    router, body, validationResult, AbortController, Buffer,
    ...require('../src/middleware/turn-identity'),
    ...require('../src/utils/turn-identifier'),
    crypto: require('node:crypto'),
    process: { env: {} },
    console: { warn() {}, error() {} },
    setInterval: () => 1, clearInterval() {},
    setTimeout: (callback) => { expireBudget = callback; return { unref() {} }; },
    clearTimeout() {},
    authenticateToken: (req, _res, next) => {
      req.user = { id: 'owner', plan: 'PRO', monthlyLimit: 10000, apiUsage: 0, ...user };
      next();
    },
    requireScope: () => pass,
    enforceOrgQuotaSafe: (_req, _res, next) => { quotaChecks++; next(); }, enforceOrgRateLimitSafe: pass, enforceOrgBudgetSafe: pass,
    turnFailures: { beginTurn: () => null, noteTurn() {} },
    lookupPickerDisplayName: () => 'Modelo elegido',
    prisma: require('./helpers/document-turn-store').turnStore(),
    honorPickerModel: (model, { provider }) => ({ model, provider }),
    isSiraMiniAlias: () => false,
    resolveGenerateProvider: (provider) => provider,
    resolveCustomConnectionForTurn: async () => ({ isCustom: false }),
    providerConnectionReady: () => mode !== 'offline',
    unconfiguredModelMessage: async () => 'Modelo no disponible.',
    modelRouter: { getModel: () => null },
    tryConsumePlanQuota,
    createProviderClientForRequest: () => { clientCalls++; return { client: {} }; },
    streamControllers: controllers,
    streamControlKey: require('../src/services/ai/stream-control').streamControlKey,
    loadUserFile: async (id, userId) => id === 'foreign' ? null : { id, userId, name: id === 'pdf' ? 'otro.pdf' : 'original.docx' },
    saveChatAndTrackUsage: async (...args) => { saves.push(args); return { assistantMessage: { id: 'saved-assistant' } }; },
    pickedModelLabelForTurn: async () => 'Modelo elegido',
    isAbortError: (error) => error?.name === 'AbortError',
    require: (name) => {
      if (name === '../services/composer-permission' || name === '../services/document-editor/document-turn'
        || name === '../services/document-editor/operation-history'
        || name === '../services/document-editor/formula-fill'
        || name === '../services/document-editing/review-intent'
        || name === '../services/document-editing/slide-text-intent'
        || name === '../services/docx-engine/context-request') return require('../src/' + name.slice(3));
      if (name === '../services/docx-engine/cover-request') return require('../src/services/docx-engine/cover-request');
      if (name === '../services/agentic-chat-stream') return { resolveToolCallMode: () => 'native' };
      if (name === '../services/agent-runner/activity-trace') throw new Error('optional collector unavailable in fixture');
      if (name === '../services/document-editor/deliver-edit') return { deliverDocumentEdit };
      if (name === '../services/ai/billing-failover') return {
        failureCauseFor: () => 'billing', buildFailureMessage: () => 'El servicio no tiene saldo disponible.',
      };
      if (name === '../services/document-editor/chat-document-editor') return {
        resolvePdfHighlightTarget: require('../src/services/document-editor/chat-document-editor').resolvePdfHighlightTarget,
        originalEditSelection: require('../src/services/document-editor/chat-document-editor').originalEditSelection,
        prepareEditVersion: require('../src/services/document-editor/chat-document-editor').prepareEditVersion,
        localWordInstruction: require('../src/services/document-editor/chat-document-editor').localWordInstruction,
        toAssistantFiles: (files) => files,
        runChatDocumentEdit: async () => {
          editorCalls++;
          if (mode === 'provider-error') throw new Error('provider has no credit');
          if (mode === 'cancelled') {
            controllers.values().next().value.abort();
            throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
          }
          if (mode === 'timeout') {
            expireBudget();
            throw Object.assign(new Error('time budget'), { name: 'AbortError' });
          }
          if (mode === 'failed-result') return { ok: false, code: 'FAILED', message: 'No se pudo verificar la edición.', artifacts: [] };
          if (mode === 'unchanged') return { ok: false, code: 'NO_CHANGES_NEEDED', message: 'El documento ya cumple el pedido.', artifacts: [] };
          return { ok: true, summary: 'Edición verificada.', artifacts: [{ id: 'edited', name: 'editado.docx' }] };
        },
      };
      throw new Error(`Unexpected fixture dependency: ${name}`);
    },
  };
  vm.runInNewContext(`router.post(\n${route}`, context, { filename: 'document-edit-route.js' });
  const app = express();
  app.use(express.json());
  app.use('/api/ai', router);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ai/document-edit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Corrige el título.', model: 'chosen', provider: 'chosen-provider', chatId: 'chat-1', fileIds: ['original'], streamId: 'stream-1', ...request }),
  });
  const text = await response.text();
  const frames = text.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
  return { response, text, frames, saves, editorCalls, clientCalls, controllers, quotaChecks };
}

test('unrecoverable document keys are rejected before admission, without reflecting them', async t => {
  for (const request of [{ idempotencyKey: 'key with spaces' }, { streamId: '🔵'.repeat(101) }]) {
    const { response, text, saves, editorCalls, clientCalls, controllers, quotaChecks } = await editorHttpFixture(t, 'success', {}, request);
    assert.equal(response.status, 400);
    assert.ok(!text.includes(Object.values(request)[0]));
    assert.deepEqual([saves.length, editorCalls, clientCalls, controllers.size, quotaChecks], [0, 0, 0, 0, 0]);
  }
});

test('one owned DOCX cover edit needs no chat provider and still enforces permissions, ownership and quota', async (t) => {
  const prompt = 'quitale la portada la primera pagina y dame el docuemto';
  const ok = await editorHttpFixture(t, 'offline', {}, { prompt });
  assert.equal(ok.response.status, 200);
  assert.equal(ok.frames.at(-1).ok, true);
  assert.equal(ok.clientCalls, 0);
  assert.equal(ok.editorCalls, 1);
  assert.equal(ok.saves[0][5], 'chosen');
  assert.equal(ok.saves[0][14].skipUsageMetering, false);
  for (const [overrides, status] of [
    [{ permission: 'protected' }, 403], [{ chatId: 'wrong' }, 404],
    [{ fileIds: ['foreign'] }, 503], [{ fileIds: ['pdf'] }, 503], [{ fileIds: ['original', 'foreign'] }, 503],
    [{ prompt: 'Quítale la portada y cambia el título' }, 503],
  ]) {
    const blocked = await editorHttpFixture(t, 'offline', {}, { prompt, ...overrides });
    assert.equal(blocked.response.status, status);
    assert.equal(blocked.editorCalls, 0);
  }
  const quota = await editorHttpFixture(t, 'offline', { apiUsage: 10000, monthlyLimit: 10000 }, { prompt });
  assert.equal(quota.response.status, 429);
  assert.equal(quota.editorCalls, 0);
});

test('local admission uses the real parser, requires an owned DOCX and rejects a partial instruction', async t => {
  for (const prompt of [
    'Cambia "Faro" por "Meta". Conserva el resto.',
    'Agrega a Mario Sol como segundo autor de este documento.',
  ]) {
    const result = await editorHttpFixture(t, 'offline', {}, { prompt });
    assert.equal(result.response.status, 200);
    assert.equal(result.clientCalls, 0);
    assert.equal(result.editorCalls, 1);
    for (const fileIds of [['foreign'], ['pdf'], ['original', 'foreign']]) {
      const rejected = await editorHttpFixture(t, 'offline', {}, { prompt, fileIds });
      assert.equal(rejected.response.status, 503);
      assert.equal(rejected.editorCalls, 0);
    }
  }
  const mixed = await editorHttpFixture(t, 'offline', {}, { prompt: 'Cambia "Faro" por "Meta" y traduce el documento.' });
  assert.equal(mixed.response.status, 503);
  assert.equal(mixed.editorCalls, 0);
});

for (const mode of ['provider-error', 'cancelled', 'timeout', 'failed-result']) {
  test(`document-edit ${mode} persists the notice without charging successful-use quota`, async (t) => {
    const result = await editorHttpFixture(t, mode);
    assert.equal(result.response.status, 200);
    assert.equal(result.saves.length, 1, 'the result remains visible in the saved conversation');
    assert.equal(result.saves[0][14].skipUsageMetering, true, 'a failed edit must not spend the user\'s quota');
    assert.equal(result.frames.at(-1).ok, false);
    assert.equal(result.frames.at(-1).assistantMessageId, 'saved-assistant');
    assert.equal(result.controllers.size, 0);
  });
}

test('document-edit success retains normal quota accounting and delivers the saved file', async (t) => {
  const result = await editorHttpFixture(t);
  assert.equal(result.saves.length, 1);
  assert.notEqual(result.saves[0][14].skipUsageMetering, true);
  assert.equal(result.frames.at(-1).ok, true);
  assert.equal(result.frames.at(-1).files[0].id, 'edited');
});

test('document-edit verified unchanged answer retains normal quota accounting', async (t) => {
  const result = await editorHttpFixture(t, 'unchanged');
  assert.equal(result.saves.length, 1);
  assert.equal(result.saves[0][14].skipUsageMetering, false);
  assert.equal(result.frames.at(-1).code, 'NO_CHANGES_NEEDED');
  assert.equal(result.frames.at(-1).assistantMessageId, 'saved-assistant');
});

test('document-edit exhausted quota returns an actionable 429 before constructing the editor client', async (t) => {
  const result = await editorHttpFixture(t, 'success', { apiUsage: 10000, monthlyLimit: 10000 });
  assert.equal(result.response.status, 429);
  const error = JSON.parse(result.text);
  assert.equal(error.error, 'Monthly API limit exceeded');
  assert.equal(error.code, 'E_QUOTA');
  assert.equal(error.retryable, false);
  assert.match(error.message, /límite.*plan/i);
  assert.equal(result.clientCalls, 0);
  assert.equal(result.editorCalls, 0);
  assert.equal(result.saves.length, 0);
});
