'use strict';

const { load, redis } = require('./private-store.cjs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');

// Each producer loads the full route, admission policy, disk store and queue
// in its own module scope. They share neither the in-process claim Set nor
// a mutable environment. Only explicitly injected dependencies are reachable.
function isolated(source, env, ports) {
  const filename = load.resolve('./src/' + source);
  const mod = { exports: {} };
  const injected = name => Object.hasOwn(ports, name) ? ports[name] : {};
  const run = compileFunction(fs.readFileSync(filename, 'utf8'), ['module', 'require', 'process'], { filename });
  run(mod, injected, { env, pid: process.pid });
  return mod.exports;
}

function producer(socket, queueName, replica, seed, db, seedSnapshot, identity, temporalClient) {
  const express = load('express');
  const env = Object.freeze({
    NODE_ENV: 'test', REDIS_URL: socket, AGENT_QUEUE_NAME: queueName,
    AGENT_TASK_STORE_DIR: path.join(path.dirname(socket), replica),
  });
  const agents = 'services/agents/';
  const index = isolated(agents + 'task-index', env, {
    'node:fs': fs, 'node:path': path, 'node:crypto': crypto,
  });
  const store = isolated(agents + 'task-store', env, {
    './task-index': index,
    fs, path, 'node:crypto': crypto, './task-store-prisma-sync': { schedulePrismaSync() {} },
    './metrics': { counter() {} }, './react-run-outcome': load('./src/services/agents/react-run-outcome'),
    '../../config/document-batch-limits': { MAX_SIMULTANEOUS_DOCUMENTS: 1000 },
    '../observability/turn-failures': { enabled: () => false },
  });
  if (seedSnapshot) store.writeTaskSnapshot(seed);
  const resume = load('./src/services/agents/agent-task-event-resume');
  const policy = isolated(agents + 'agent-task-retry', env, {
    'node:crypto': crypto, './agent-task-event-resume': resume,
    '../react-agent': load('./src/services/react-agent'),
    './task-message-store': load('./src/services/agents/task-message-store'),
  });
  const queue = isolated(agents + 'agent-task-queue', env, {
    bullmq: load('bullmq'), ioredis: load('ioredis'),
    './redis-resilience': load('./src/services/agents/redis-resilience'),
    './agent-task-admission': load('./src/services/agents/agent-task-admission'),
    './task-store': store,
    './temporal/temporal-client': temporalClient || { shouldUseTemporalForTaskType: () => false },
  });
  const unused = () => assert.fail('Unexpected unrelated route');
  const router = isolated('routes/agent-task', env, {
    express, crypto, 'express-validator': load('express-validator'),
    '../middleware/auth': { authenticateToken(req, res, next) {
      const actor = identity ? identity(req) : seed.userId;
      if (!actor) return res.sendStatus(401);
      req.user = { id: actor, plan: 'PRO' };
      next();
    } },
    '../middleware/rate-limit-policy': { makeJwtAwareKeyGenerator: () => req => identity ? identity(req) : seed.userId },
    '../middleware/enforce-plan-quota': { enforcePlanQuota: () => (_req, _res, next) => next() },
    '../services/composer-permission': load('./src/services/composer-permission'),
    '../config/database': db ?? {
      chat: { findFirst: async ({ where }) =>
        where.id === seed.chatId && where.userId === seed.userId ? { id: seed.chatId, projectId: null } : null },
      message: { findMany: async () => [{
        id: 'qa-question', role: 'USER', chatId: seed.chatId, deletedAt: null, content: seed.displayGoal,
        metadata: { source: 'agent-task-user', taskId: seed.taskId, fileIds: seed.fileIds || [] },
      }] },
    },
    '../services/document-pipeline/preview-data-handlers': { createArtifactDataPreviewHandler: () => unused },
    '../services/agents/task-store': store,
    '../services/agents/chat-task-scope': load('./src/services/agents/chat-task-scope'),
    '../services/agents/task-capacity': load('./src/services/agents/task-capacity'),
    '../services/agents/agent-task-retry': policy,
    '../services/agents/task-presentation': load('./src/services/agents/task-presentation'),
    '../services/agents/agent-task-queue': queue,
    '../services/agents/agent-task-event-resume': resume,
    '../services/agents/agent-task-honest-progress': load('./src/services/agents/agent-task-honest-progress'),
    '../services/agents/custom-gpt-agent-policy': load('./src/services/agents/custom-gpt-agent-policy'),
    '../services/agents/agent-task-persistence': { async appendAgentTaskEvent() {}, async upsertAgentTask() {} },
  });
  const app = express();
  app.use(express.json());
  app.use('/api/agent', router);
  const boot = isolated(agents + 'agent-task-boot-recovery', env, {
    './agent-task-retry': policy, './task-store': store, './agent-task-queue': queue,
    '../../config/database': db,
  });
  return { app, queue, store, resume: boot.resumeCheckpointedTasks };
}

function failedTask() {
  const checkpoint = {
    v: 2, stepsCompleted: 1, elapsedMs: 50, savedAt: '2026-09-07T21:59:00.000Z',
    toolUsageMap: { web_search: 1 }, toolErrorBudget: {},
    steps: [{ step: 0, actions: [{ tool: 'web_search' }] }],
    messages: [
      { role: 'user', content: 'Consulta la guía de ejemplo' },
      { role: 'assistant', tool_calls: [{ id: 'read-1', function: { name: 'web_search' } }] },
      { role: 'tool', tool_call_id: 'read-1', content: 'Datos ficticios' },
    ],
  };
  const failed = { done: true, stoppedReason: 'model_error', steps: [{ status: 'completed' }] };
  return {
    taskId: 'qa-task', userId: 'qa-owner', chatId: 'qa-chat', jobId: 'previous-job',
    displayGoal: 'Consulta la guía de ejemplo', status: 'failed', streamState: failed,
    events: [{ type: 'done', stoppedReason: 'model_error', seq: 1 }], lastEventSeq: 1,
    runnerCheckpoint: checkpoint,
  };
}

// All transport endpoints originate in this helper. Neither caller can
// provide a Redis URL. The private service removes the replica directories.
async function withRetryApi(t, { seed, db, count = 1, seedSnapshot = true, identity, temporalClient }, run) {
  const request = load('supertest');
  // An unhandled exception in an asynchronous Express handler can end a
  // node:test case before the HTTP promise settles. Close clients before
  // the private Redis service stops, including that failure path.
  const replicas = [];
  let inspector;
  let closing;
  const close = () => closing ||= (async () => {
    for (const replica of replicas) {
      replica.server?.close();
      replica.server?.closeAllConnections();
    }
    inspector?.disconnect();
    await Promise.all(replicas.map(r => r.queue.closeAgentTaskQueue()));
  })();
  t.after(close);
  const connect = await redis(t);
  inspector = connect();
  const socket = inspector.options.path;
  const queueName = 'retry-qa-' + crypto.randomUUID();
  try {
    assert.match(socket, /^\/tmp\/sira-redis-[a-zA-Z0-9]{6}\/redis\.sock$/);
    assert.ok(fs.lstatSync(socket).isSocket());
    for (let i = 0; i < count; i++) {
      const replica = producer(socket, queueName, 'producer-' + i, seed, db, seedSnapshot, identity, temporalClient);
      replicas.push(replica);
      const q = replica.queue.getAgentTaskQueue();
      assert.equal((await q.client).options.path, socket);
      await q.waitUntilReady();
      replica.server = replica.app.listen(0, '127.0.0.1');
      await once(replica.server, 'listening');
      const http = request(replica.server);
      const timeout = { deadline: 20_000 };
      const task = '/api/agent/task/' + seed.taskId;
      replica.events = () => http.get(task + '/events?after=0').timeout(timeout).expect(200).then(r => r.body);
      replica.retry = (attemptId, code = 200, { permission = 'default', chatId = seed.chatId } = {}) =>
        http.post(task + '/retry').timeout(timeout).send({ attemptId, permission, chatId }).expect(code).then(r => r.body);
    }

    await run({ replicas, queueName, inspector, socket });
  } finally {
    await close();
  }
}

// Mount only when the browser fixture supplies a private database. Test
// handler output through HTTP, independent of the SQL verification connection.
function attachRetryHistory({ app, store }, db, userId) {
  assert.ok(db?.chat && db?.message && userId);
  const env = Object.freeze({ NODE_ENV: 'test' });
  const scope = load('./src/services/chat-scope');
  const documents = load('./src/services/document-editor/document-turn');
  // These runs are in the replica's actual disk queue, not a second SSE stream.
  const stream = { async resume() { return null; }, async activeStreamTimes() { return new Map(); } };
  const work = isolated('services/chat-work-summary', env, {
    './chat-scope': scope, './agents/task-store': store, './stream-cache': stream,
    './document-editor/document-turn': documents,
  });
  const chat = isolated('routes/chats', env, {
    express: load('express'), crypto, 'express-validator': load('express-validator'),
    '../config/database': db,
    '../middleware/auth': { authenticateToken(req, _res, next) {
      req.user = { id: userId, plan: 'PRO' };
      next();
    } },
    '../middleware/require-scope': load('./src/middleware/require-scope'),
    '../services/agents/task-store': store,
    '../services/chat-scope': scope,
    '../services/chat-work-summary': work,
    '../services/chat-turn-idempotency': load('./src/services/chat-turn-idempotency'),
    '../services/message-attachments': load('./src/services/message-attachments'),
    '../services/document-editor/document-turn': documents,
    '../utils/bigint-serializer': load('./src/utils/bigint-serializer'),
    '../utils/turn-identifier': load('./src/utils/turn-identifier'),
    '../schemas/chats': load('./src/schemas/chats'),
    '../services/stream-cache': stream,
    // Only needed to register unrelated routes, never used for these reads.
    '../services/document-editor/office-draft': { createOfficeDraftHandler: () => () => assert.fail('unexpected write') },
    '@prisma/client': { Prisma: { DbNull: null } },
  });
  app.use('/api/chats', (req, res, next) => {
    if (req.method !== 'GET' || !/^\/(?:work\/summary|(?:chat-1|peer-chat|other-chat)(?:\/pending-stream)?)?$/.test(req.path)) {
      return res.sendStatus(404);
    }
    next();
  }, chat);
}

module.exports = { attachRetryHistory, failedTask, withRetryApi };
