'use strict';

// Isolated Express fixture. Use once per Node process, never against a shared store.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { mockResolvedModule } = require('../http-test-utils');


function createLaunchFixture({ actor, tmp, beforeRoute, onRun } = {}) {
  const root = fs.mkdtempSync(path.join(tmp || os.tmpdir(), 'task-launch-'));
  const overrides = {
    AGENT_TASK_STORE_DIR: root,
    AGENT_RATE_LIMIT_DISABLED: '1',
    SIRAGPT_AGENT_TASK_NOTIFY: '0',
    AGENT_TASK_INLINE: '0',
    AGENT_TASK_QUEUE_HANDOFF: '0',
    AGENT_TASK_QUEUE_ATTACHMENTS: '1',
  };
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  const restore = [];
  function stub(name, exports) {
    restore.push(mockResolvedModule(require.resolve('../../src/' + name), exports));
  }
  const executions = [];
  const control = { blocked: false, deleted: false, unavailable: false, enqueue: null };
  const exists = where => {
    if (control.unavailable) throw Error('Synthetic store unavailable');
    if (control.blocked || (control.deleted && where.deletedAt === null)) return null;
    return where.id.startsWith(where.userId + '-') ? { id: where.id } : null;
  };
  stub('middleware/auth', { authenticateToken(req, _res, next) { req.user = { id: actor || req.get('x-test-actor') || 'alice' }; next(); } });
  stub('middleware/enforce-plan-quota', { enforcePlanQuota: () => (_req, _res, next) => next() });
  stub('config/database', { chat: { findFirst: async ({ where }) => exists(where) } });
  stub('services/agents/agent-task-persistence', { upsertAgentTask: async () => null, appendAgentTaskEvent: async () => null });
  stub('services/agents/task-store-prisma-sync', { schedulePrismaSync() {} });
  stub('services/agents/audit-log', { audit() {}, slimDocumentPolicy: () => ({}) });
  stub('services/agents/agent-task-queue', {
    requireRedisUrl() { if (!control.enqueue) throw new Error('offline'); },
    getQueueName: () => 'fixture', waitForQueueReady: async () => true,
    enqueueAgentTask: (payload, opts) => control.enqueue(payload, opts),
  });
  const store = require('../../src/services/agents/task-store');
  stub('services/agents/agent-task-runner', {
    async runAgentTaskJob(payload) {
      executions.push(payload.taskId);
      onRun?.(payload.taskId);
      const task = store.getTaskSnapshotForUser(payload.taskId, payload.user.id);
      const finalText = 'Tarea ficticia completada.';
      const state = { ...task.streamState, finalText };
      store.appendTaskEvent(task, { type: 'final_text', markdown: finalText, taskId: task.taskId }, state);
      store.appendTaskEvent(task, { type: 'done', taskId: task.taskId, stoppedReason: 'final' }, { ...state, done: true });
    },
  });
  const router = require('../../src/routes/agent-task');
  const app = express();
  app.use(express.json());
  if (beforeRoute) app.use(beforeRoute);
  app.use('/api/agent', router);
  function close() {
    for (const reset of restore.reverse()) reset();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { app, store, close, executions, control, root };
}

module.exports = { createLaunchFixture };
