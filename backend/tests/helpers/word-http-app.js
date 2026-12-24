'use strict';

// Real routers, authentication middleware, multipart parser, original-file
// reader, editor, SSE, artifact persistence and download. The account,
// sessions, Prisma transactions and usage meter are in-memory test doubles.
// Only use from an isolated test process. No API keys or external services.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { turnStore } = require('./document-turn-store');
const { installInMemoryPrisma } = require('./word-upload-store');

async function wordHttpApp({ admission, sharedArtifacts, renderUploadPreview } = {}) {
  if (process.env.NODE_ENV === 'production') throw new Error('Offline test only');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-word-flow-'));
  const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'NODE_PATH', 'SystemRoot', 'SOFFICE_PATH', 'NODE_TEST_CONTEXT']);
  const previous = { ...process.env };
  for (const key of Object.keys(process.env)) if (!allowed.has(key)) delete process.env[key];
  Object.assign(process.env, {
    NODE_ENV: 'test', WRITE_BEHIND_DISABLED: 'true',
    SIRAGPT_LATENCY_DIR: path.join(root, 'latency'),
    UPLOAD_DIR: path.join(root, 'uploads'), AGENT_ARTIFACT_DIR: sharedArtifacts || path.join(root, 'artifacts'),
    AGENT_TASK_STORE_DIR: path.join(root, 'tasks'), ENTERPRISE_EXECUTION_STORE_DIR: path.join(root, 'enterprise'),
  });
  const express = require('express');
  const { installAuthSessionMock } = require('../http-test-utils');
  const prisma = require('../../src/config/database');
  const filesDb = installInMemoryPrisma(prisma);
  const db = turnStore();
  const restore = [];
  const patch = (obj, key, value) => {
    const original = obj[key];
    restore.unshift(() => { obj[key] = original; });
    obj[key] = value;
  };
  for (const group of ['message', 'chat']) {
    for (const fn of Object.keys(db[group])) patch(prisma[group], fn, (...args) => db[group][fn](...args));
  }
  // Prevent offline localWord=false turns (e.g. provider_unavailable negative controls)
  // from leaking queries to an unconfigured real PrismaClient when DATABASE_URL is stripped.
  if (prisma.aiModel) {
    patch(prisma.aiModel, 'findUnique', async () => null);
    patch(prisma.aiModel, 'findFirst', async () => null);
  }
  if (prisma.adminConnection) {
    patch(prisma.adminConnection, 'findMany', async () => []);
  }
  patch(prisma, '$transaction', fn => typeof fn === 'function' ? db.$transaction(fn) : Promise.all(fn));
  patch(require('../../src/services/rag/operational-runtime'), 'normaliseDocs', () => []);
  const auth = installAuthSessionMock({ id: 'owner', plan: 'ENTERPRISE' });
  const counts = { engine: 0, usage: 0, quota: 0 };
  patch(require('../../src/services/usage-service'), 'recordUsage', async () => { counts.usage++; });
  const quota = require('../../src/services/plan-quota');
  const consume = quota.tryConsumePlanQuota;
  patch(quota, 'tryConsumePlanQuota', (...args) => { counts.quota++; return consume(...args); });
  const editor = require('../../src/services/document-editor/chat-document-editor');
  const run = editor.runChatDocumentEdit;
  const control = { beforeEdit: null };
  patch(editor, 'runChatDocumentEdit', async options => {
    counts.engine++;
    if (control.beforeEdit) await control.beforeEdit(options);
    return run(options);
  });
  // Timing-sensitive tests can control the optional upload preview while
  // exercising the actual queue and drain. This does not replace the Word
  // editor's rendering or its DOCX verification (docx-rendered-preservation).
  if (renderUploadPreview) patch(require('../../src/services/documentRenderer'), 'renderToPdf', renderUploadPreview);
  const filesRouter = require('../../src/routes/files');
  const app = express();
  let closing = false;
  app.use((req, res, next) => {
    if (closing) return res.status(503).json({ error: 'test_app_closing' });
    return next();
  });
  if (admission) require('./limiter-app').mountLimits(app, admission);
  app.use(require('../../src/middleware/response-compression').responseCompression());
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/files', filesRouter);
  app.use('/api/ai', require('../../src/routes/ai'));
  for (const kind of ['viz', 'math', 'plan', 'artifact']) app.use(`/api/${kind}`, require(`../../src/routes/${kind}`));
  app.use('/api/search', require('../../src/routes/search-agentic'));
  app.use('/api/agent', require('../../src/routes/agent-task'));
  app.use('/api/chats', require('../../src/routes/chats'));
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = (url, init = {}) => {
    if (!url.startsWith('/api/')) throw new Error('Local requests only');
    return fetch(origin + url, { ...init, redirect: 'error', headers: { authorization: auth.authHeader, ...init.headers } });
  };
  const post = (url, data) => api(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const upload = async (buffer, filename, mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') => {
    const form = new FormData();
    form.append('files', new Blob([buffer], { type: mime }), filename);
    const res = await api('/api/files/upload', { method: 'POST', body: form });
    const data = await res.json();
    if (res.status !== 200 || !data.files[0].success) throw new Error('Upload ' + res.status + ' ' + JSON.stringify(data).slice(0, 200));
    return data.files[0].id;
  };
  const edit = (prompt, fileIds, key, extra = {}) => post('/api/ai/document-edit',
    { prompt, fileIds, chatId: 'chat-1', idempotencyKey: key, streamId: 'stream-' + key,
      model: 'gpt-6-luna', provider: 'OpenAI', ...extra });
  let serverClosePromise = null;
  const stopServer = () => {
    closing = true;
    if (!serverClosePromise) {
      serverClosePromise = new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
    return serverClosePromise;
  };
  let finalized = false;
  let rootRemoved = false;
  const finalizeResources = ({ removeRoot = true } = {}) => {
    if (!finalized) {
      finalized = true;
      // ai.js binds tryConsumePlanQuota, middleware/upload binds UPLOAD_DIR, and
      // services/agents/task-tools (shared with routes/agent-task) binds ARTIFACT_DIR at import.
      // Clear them ONLY after async work has settled so active tasks never touch restored real
      // Prisma delegates or deleted temp files underneath themselves.
      for (const moduleName of ['routes/ai', 'routes/files', 'routes/agent-task', 'middleware/upload', 'services/documentRenderer', 'services/agents/task-tools']) {
        delete require.cache[require.resolve('../../src/' + moduleName)];
      }
      auth.restore();
      restore.forEach(fn => fn());
      filesDb.restore();
      for (const k of Object.keys(process.env)) if (!(k in previous)) delete process.env[k];
      Object.assign(process.env, previous);
    }
    if (removeRoot && !rootRemoved) {
      rootRemoved = true;
      fs.rmSync(root, { force: true, recursive: true });
    }
  };
  const enrichDrainTimeoutError = (err) => {
    // Do NOT restore stubs or delete `root` while async work is still active:
    // doing so causes late tasks to hit real unmocked Prisma / ENOENT and
    // destroys evidence. Mark worker tainted and expose explicit post-idle finalizer.
    err.drainIncomplete = true;
    err.cleanupDeferred = true;
    err.retainedRoot = root;
    err.cleanupState = {
      stubsRestored: finalized,
      rootRemoved,
      workerTainted: true,
    };
    err.finalizeAfterDrain = finalizeDeferredCleanup;
    return err;
  };
  const finalizeDeferredCleanup = async ({ timeoutMs = 5_000, removeRoot = false } = {}) => {
    await stopServer();
    let drain = { drained: true };
    try {
      if (typeof filesRouter.waitForAsyncFileProcessing === 'function') {
        drain = await filesRouter.waitForAsyncFileProcessing({ timeoutMs, sealOnIdle: true });
      }
    } catch (err) {
      throw enrichDrainTimeoutError(err);
    }
    finalizeResources({ removeRoot });
    return {
      cleaned: true,
      stubsRestored: finalized,
      rootRemoved,
      retainedRoot: rootRemoved ? null : root,
      drain,
    };
  };
  const close = async ({ asyncFileDrainTimeoutMs = 5_000 } = {}) => {
    await stopServer();
    let drain = { drained: true };
    try {
      if (typeof filesRouter.waitForAsyncFileProcessing === 'function') {
        drain = await filesRouter.waitForAsyncFileProcessing({
          timeoutMs: asyncFileDrainTimeoutMs,
          sealOnIdle: true,
        });
      }
    } catch (err) {
      throw enrichDrainTimeoutError(err);
    }
    finalizeResources({ removeRoot: true });
    return {
      closed: true,
      drain,
      cleanupState: {
        stubsRestored: finalized,
        rootRemoved,
        workerTainted: false,
      },
    };
  };
  return {
    app, origin, api, post, upload, edit, close, finalizeDeferredCleanup,
    auth, db, filesDb, counts, control, root, filesRouter,
  };
}

async function frames(response) {
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + (await response.text()).slice(0, 180));
  return (await response.text()).split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)));
}

module.exports = { wordHttpApp, frames };
