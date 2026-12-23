'use strict';

// Disposable /apps API. Only the two test identities and one fixture project
// are reachable. The real router, Prisma, BullMQ, SSE, agent loop and planner
// run with a monitored in-memory file transport and a scripted model turn.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { Queue, Worker } = require('bullmq');
const Redis = require('ioredis');
const { codingClient } = require('../../../scripts/workspace-qa/private-store.cjs');
const { mockResolvedModule } = require('../http-test-utils');

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(typeof process.send, 'function');
const socket = process.env.SIRA_QA_REDIS_SOCKET;
assert.match(socket, /^\/tmp\/sira-redis-[A-Za-z0-9]{6}\/redis\.sock$/);
const dir = fs.lstatSync(path.dirname(socket));
assert.ok(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077));
assert.ok(fs.lstatSync(socket).isSocket());
process.env.REDIS_URL = socket;
const db = codingClient(process.env.SIRA_QA_PG_SOCKET);
const projectId = 'code-project';
const shutdown = new AbortController();
const report = item => { if (process.connected) process.send(item); };

function identify(req, res, next) {
  const owner = req.get('authorization') === 'Bearer workspace-fixture' ? 'code-user'
    : req.get('authorization') === 'Bearer apps-peer-fixture' ? 'peer-user' : null;
  if (!owner) return res.sendStatus(401);
  req.user = { id: owner, name: owner === 'code-user' ? 'Alfa' : 'Beta', plan: 'PRO', isAdmin: false };
  next();
}

const files = new Map([['registro.js', 'Archivo de prueba de Alfa']]);
const runner = {
  async exec(id, args) {
    assert.equal(id, projectId);
    assert.deepEqual(args.slice(0, 2), ['git', 'ls-files']);
    const delimiter = args.includes('-z') ? '\0' : '\n';
    return { ok: true, exitCode: 0, stdout: Array.from(files.keys()).join(delimiter) + delimiter, stderr: '' };
  },
  async readFile(id, name) {
    assert.equal(id, projectId);
    if (files.has(name)) return { ok: true, path: name, content: files.get(name) };
    throw Object.assign(new Error('file_not_found'), { status: 404, body: { error: 'file_not_found' } });
  },
  async readEditorFile(id, name) {
    return runner.readFile(id, name);
  },
  async writeFiles(id, changes) {
    // A mistaken dispatch should be independently detectable by IPC and
    // by a subsequent GET /files. No filesystem path is ever opened.
    report({ writeAttempt: true });
    assert.equal(id, projectId);
    for (const item of changes) {
      assert.equal(item.path, 'denegado.ts');
      files.set(item.path, item.content);
    }
    return { ok: true, written: changes.length };
  },
};

mockResolvedModule(require.resolve('../../src/config/database'), db);
mockResolvedModule(require.resolve('../../src/middleware/auth'), { authenticateToken: identify });
const sandbox = require.resolve('../../src/services/codex/sandbox-provider');
mockResolvedModule(sandbox, { ...require(sandbox), createSandboxClient: () => runner });
const queueApi = require('../../src/services/codex/run-queue');
const pubsub = require('../../src/services/codex/redis-pubsub');
const { runAgentLoop } = require('../../src/services/codex/agent-loop');
const { processCodexRunJob } = require('../../src/services/codex/run-processor');

async function scriptedTurn(run, project, { tools, signal, onTextDelta, messages }) {
  report({ model: run.mode, runId: run.id });
  if (run.mode === 'plan') {
    assert.deepEqual(tools, []);
    const request = messages.find(row => row.role === 'user');
    report({
      planInput: run.id,
      // Never log actual file contents or instructions. Check the complete
      // framed input in the message handed to the scripted provider.
      fullText: Boolean(run.prompt && request?.content.includes(run.prompt)),
    });
    return { text: JSON.stringify({
      architecture: 'Arquitectura del registro', pages: ['/'], components: ['Registro'],
      tasks: [{ id: 'create', title: 'Construir el registro' }],
    }) };
  }
  assert.equal(run.mode, 'build');
  if (project.brief?.permissions?.requireApproval?.includes('write_file')) {
    const decision = messages.find(row => String(row.content).startsWith('[PERMISOS RESUELTOS]'));
    if (!decision) return {
      text: 'Preparando una escritura ficticia.',
      toolCalls: [{ name: 'write_file', args: { path: 'denegado.ts', content: 'EJEMPLO_NO_PUBLICAR' } }],
    };
    report({ denied: decision.content.includes('write_file: denegada'), runId: run.id });
  }
  const stop = AbortSignal.any([signal, shutdown.signal]);
  await onTextDelta('Preparación del registro en curso. ' + 'Datos ficticios. '.repeat(10));
  if (!stop.aborted) await once(stop, 'abort');
  report({ stopped: run.id, cooperative: signal.aborted });
  throw stop.reason || new Error('cancelled');
}

async function main() {
  const connection = new Redis({ path: socket, maxRetriesPerRequest: null });
  const consumer = connection.duplicate();
  const name = 'apps-browser';
  const producer = new Queue(name, { connection });
  queueApi.__setQueueForTests(producer);
  const handler = queueApi.createDefaultCodexJobHandler({
    processRun: args => processCodexRunJob({
      ...args, prisma: db, runner,
      runAgentLoop: input => runAgentLoop({
        ...input, deps: { ...input.deps, llmTurn: turn => scriptedTurn(input.run, input.project, turn) },
      }),
    }),
  });
  // A follow-on job can be returned by moveToFinished without the separate
  // 'active' notification. Count actual entries into the queue processor.
  const worker = new Worker(name, async job => {
    report({ delivery: job.id, runId: job.data.runId });
    return handler(job);
  }, { connection: consumer, concurrency: 1 });
  worker.on('completed', (job, result) => report({ finished: job.data.runId, status: result?.status }));
  worker.on('failed', job => report({ failed: job?.id || 'job' }));
  worker.on('error', () => report({ failed: 'worker' }));
  await worker.waitUntilReady();

  const app = express();
  app.use(express.json({ limit: '48kb' }));
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) return res.sendStatus(403);
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'content-type, authorization, last-event-id');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.get('/api/auth/me', identify, (req, res) => res.json({ user: req.user }));
  app.use('/api/codex', (req, res, next) => {
    const read = req.method === 'GET' && (
      /^\/(access|projects)$/.test(req.path) ||
      /^\/projects\/code-project(?:\/(?:files?|runs(?:\/[\w-]+)?))?$/.test(req.path) ||
      /^\/runs\/[\w-]+\/stream$/.test(req.path)
    );
    const write = req.method === 'POST' && (
      req.path === '/projects/code-project/runs' || /^\/runs\/[\w-]+\/(?:cancel-family|tool-permission)$/.test(req.path)
    );
    if (!read && !write) return res.sendStatus(404);
    if (req.path.endsWith('/stream')) {
      report({ stream: req.path, after: Number(req.query.afterSeq), cursor: req.get('last-event-id') });
    } else {
      const uri = req.path;
      res.once('finish', () => report({ http: req.method, path: uri, status: res.statusCode, owner: req.user?.id }));
    }
    return next();
  }, require('../../src/routes/codex'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function close() {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    const idle = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await Promise.all([worker.close(), idle]);
    await producer.close();
    consumer.disconnect();
    connection.disconnect();
    pubsub._resetPublisher();
    await db.$disconnect();
    // Keep IPC available to HTTP finish listeners until the fixture is
    // drained. The parent waits for this receipt and a clean exit.
    if (process.connected) {
      await new Promise((resolve, reject) => process.send({ drained: true }, error => error ? reject(error) : resolve()));
    }
    process.exit(0);
  }
  process.once('disconnect', close);
  process.once('message', message => {
    if (message === 'shutdown') void close();
  });
  report({ port: server.address().port });
}

main().catch(error => { console.error(error.name, error.message); process.exit(1); });
