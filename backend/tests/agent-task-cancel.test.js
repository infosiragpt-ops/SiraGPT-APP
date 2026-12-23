'use strict';

/**
 * Idempotent /agentes cancel: reconnect mid-run must not fire Stop twice.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const {
  CANCEL_CODE,
  CANCEL_REASONS,
  decideTaskCancel,
  claimTaskCancel,
  hasCancelEvent,
  isCancelAck,
  buildCancelAck,
} = require('../src/services/agents/agent-task-cancel');

test('missing task is not a cancel ack', () => {
  const decision = decideTaskCancel(null);
  assert.equal(decision.apply, false);
  assert.equal(decision.already, false);
  assert.equal(decision.reason, CANCEL_REASONS.NOT_FOUND);
  assert.equal(isCancelAck(decision), false);
});

test('already-cancelled snapshot is a no-op success after reconnect', () => {
  const decision = decideTaskCancel({
    taskId: 't-1',
    status: 'cancelled',
    cancelledAt: '2026-09-07T22:00:00.000Z',
  });
  assert.equal(decision.apply, false);
  assert.equal(decision.already, true);
  assert.equal(decision.reason, CANCEL_REASONS.ALREADY_CANCELLED);
  assert.equal(decision.status, 'cancelled');
  assert.equal(decision.code, CANCEL_CODE);
  assert.equal(isCancelAck(decision), true);
});

test('cancelledAt without a status flip still counts as already cancelled', () => {
  const decision = decideTaskCancel({
    taskId: 't-2',
    status: 'running',
    cancelledAt: '2026-09-07T22:00:00.000Z',
  });
  assert.equal(decision.apply, false);
  assert.equal(decision.reason, CANCEL_REASONS.ALREADY_CANCELLED);
});

test('completed and failed snapshots are not rewritten as cancelled', () => {
  const done = decideTaskCancel({ taskId: 't-3', status: 'completed' });
  assert.equal(done.apply, false);
  assert.equal(done.reason, CANCEL_REASONS.ALREADY_TERMINAL);
  assert.equal(done.status, 'completed');
  assert.equal(isCancelAck(done), false);

  const failed = decideTaskCancel({ taskId: 't-4', status: 'error' });
  assert.equal(failed.reason, CANCEL_REASONS.ALREADY_TERMINAL);
  assert.equal(failed.status, 'error');
});

test('a prior E_CANCELLED event is enough to skip a reconnect retry', () => {
  const task = {
    taskId: 't-5',
    status: 'running',
    events: [
      { type: 'step_start', seq: 1 },
      { type: 'error', code: CANCEL_CODE, reason: 'aborted', message: 'Tarea detenida por el usuario.', seq: 2 },
    ],
  };
  assert.equal(hasCancelEvent(task), true);
  const decision = decideTaskCancel(task);
  assert.equal(decision.apply, false);
  assert.equal(decision.reason, CANCEL_REASONS.ALREADY_SIGNALLED);
});

test('an aborted controller alone does not skip — timeout is not Stop', () => {
  const controller = new AbortController();
  controller.abort();
  const decision = decideTaskCancel({
    taskId: 't-6',
    status: 'running',
    controller,
  });
  assert.equal(decision.apply, true);
  assert.equal(decision.reason, CANCEL_REASONS.APPLY);
});

test('first claim applies; second claim from a reconnect is already_requested', () => {
  const task = { taskId: 't-7', status: 'running' };
  const now = Date.parse('2026-09-07T22:10:00.000Z');

  const first = claimTaskCancel(task, { now });
  assert.equal(first.apply, true);
  assert.equal(first.already, false);
  assert.equal(task.cancelClaimed, true);
  assert.equal(task.cancelRequestedAt, '2026-09-07T22:10:00.000Z');

  const second = claimTaskCancel(task, { now: now + 250 });
  assert.equal(second.apply, false);
  assert.equal(second.already, true);
  assert.equal(second.reason, CANCEL_REASONS.ALREADY_REQUESTED);
  assert.equal(isCancelAck(second), true);
});

test('queued in-flight tasks can still take the first cancel', () => {
  const decision = decideTaskCancel({ taskId: 't-8', status: 'queued' });
  assert.equal(decision.apply, true);
  assert.equal(decision.status, 'cancelled');
});

test('cancel ack keeps the real status so a completed job is not reported cancelled', () => {
  const task = { taskId: 't-9', status: 'completed' };
  const decision = decideTaskCancel(task);
  const ack = buildCancelAck(task, decision);
  assert.deepEqual(ack, {
    ok: true,
    taskId: 't-9',
    status: 'completed',
    already: true,
    reason: CANCEL_REASONS.ALREADY_TERMINAL,
    code: CANCEL_CODE,
  });
});

test('persisted cancelRequestedAt survives a snapshot reload after SSE drop', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-cancel-latch-'));
  const prev = process.env.AGENT_TASK_STORE_DIR;
  process.env.AGENT_TASK_STORE_DIR = dir;
  try {
    const taskStore = require('../src/services/agents/task-store');
    const written = taskStore.writeTaskSnapshot({
      taskId: 't-persist',
      userId: 'user-a',
      status: 'running',
      displayGoal: 'Informe largo',
    });
    const first = claimTaskCancel(written, { now: Date.parse('2026-09-07T22:20:00.000Z') });
    assert.equal(first.apply, true);
    taskStore.updateTaskSnapshot(written.taskId, written.userId, {
      cancelRequestedAt: written.cancelRequestedAt,
    });
    const reloaded = taskStore.getTaskSnapshotForUser('t-persist', 'user-a');
    assert.equal(reloaded.cancelRequestedAt, '2026-09-07T22:20:00.000Z');
    const second = decideTaskCancel(reloaded);
    assert.equal(second.apply, false);
    assert.equal(second.reason, CANCEL_REASONS.ALREADY_REQUESTED);
  } finally {
    if (prev == null) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = prev;
  }
});

test('cancel route and worker claim before abort so a reconnect cannot double-Stop', () => {
  const routeSrc = fs.readFileSync(path.join(__dirname, '../src/routes/agent-task.js'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(__dirname, '../src/services/agents/agent-task-worker.js'), 'utf8');
  assert.match(routeSrc, /claimTaskCancel/);
  assert.match(routeSrc, /buildCancelAck/);
  assert.match(routeSrc, /persistCancelRequest/);
  assert.match(workerSrc, /claimTaskCancel/);
  assert.match(workerSrc, /isCancelAck/);
});

// Run the actual retry/cancel handlers against the real disk snapshot store.
// Queue, persistence mirrors and worker transport are isolated synthetic ports.
function retryFixture(t, {
  workerStartsBeforeAck = false, failRetryMirror = false, enqueue, initial = {}, prisma, quota,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpt-cancel-retry-'));
  const previousDir = process.env.AGENT_TASK_STORE_DIR;
  process.env.AGENT_TASK_STORE_DIR = dir;
  t.after(() => {
    if (previousDir == null) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = previousDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const taskStore = require('../src/services/agents/task-store');
  const active = new Map();
  const controller = new AbortController();
  controller.abort();
  const oldTask = taskStore.writeTaskSnapshot({
    taskId: 'retry-task', chatId: 'test-chat', userId: 'owner-a', jobId: 'attempt-1',
    displayGoal: 'Consulta la guía ficticia', model: 'test-model', modelPinned: true,
    status: 'cancelled', cancelledAt: '2026-09-07T22:00:00.000Z',
    cancelRequestedAt: '2026-09-07T22:00:00.000Z',
    streamState: { done: true, error: 'Stopped', errorCode: CANCEL_CODE },
    events: [{ type: 'error', code: CANCEL_CODE, removedBeforeDispatch: true, seq: 1 }], lastEventSeq: 1,
    ...initial,
  });
  oldTask.controller = controller;
  oldTask.cancelClaimed = true;
  active.set(oldTask.taskId, oldTask);
  const handlers = new Map();
  const cancelledJobs = [];
  const mirroredTasks = [];
  let retryTask = null;
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/agent-task.js'), 'utf8');
  const context = {
    router: {
      post: (route, ...args) => handlers.set(route, (req, res) => {
        let index = 0;
        const next = () => args[index++](req, res, next);
        return next();
      }),
      get: (route, ...args) => handlers.set(route, args.at(-1)),
    },
    authenticateToken: (_req, _res, next) => next(), requireRedisUrl() {},
    agentRateLimiter: (_req, _res, next) => next(),
    enforcePlanQuota: () => quota || ((_req, _res, next) => next()),
    requireBackgroundPermission: require('../src/services/composer-permission').requireBackgroundPermission,
    chatTaskScope: require('../src/services/agents/chat-task-scope'),
    prisma: {
      chat: { findFirst: async ({ where }) => ({ id: where.id, projectId: null }) },
      message: { findMany: async () => oldTask.runnerCheckpoint ? [{
        id: 'q-1', role: 'USER', chatId: oldTask.chatId, deletedAt: null, content: oldTask.displayGoal,
        metadata: { source: 'agent-task-user', taskId: oldTask.taskId, fileIds: oldTask.fileIds },
      }] : [] },
      ...prisma,
    },
    crypto: require('node:crypto'), ACTIVE_AGENT_TASKS: active,
    getTaskForUser: (id, userId) => {
      const row = active.get(id);
      return row && row.userId === userId ? row : null;
    },
    taskStore: {
      ...taskStore,
      appendTaskEvent: (...args) => {
        const row = taskStore.appendTaskEvent(...args);
        if (workerStartsBeforeAck && !retryTask && args[1].type === 'repair_attempt') {
          retryTask = { ...row, status: 'running', controller: new AbortController() };
          active.set(retryTask.taskId, retryTask);
        }
        return row;
      },
    }, claimTaskCancel, buildCancelAck,
    persistCancelRequest: (row) => taskStore.updateTaskSnapshot(row.taskId, row.userId, { cancelRequestedAt: row.cancelRequestedAt }),
    resolveUserSkillClearance: require('../src/services/agents/custom-gpt-agent-policy').resolveUserSkillClearance,
    enqueueAgentTask: enqueue || (async (_payload, opts) => ({ id: opts.jobId })),
    ...require('../src/services/agents/agent-task-retry'),
    taskCapacity: require('../src/services/agents/task-capacity'),
    process: { env: { SIRAGPT_MAX_INFLIGHT_TASKS: '3' } },
    ...require('../src/services/agents/task-presentation'),
    ...require('../src/services/agents/agent-task-event-resume'),
    getQueueName: () => 'synthetic-queue',
    agentTaskPersistence: {
      appendAgentTaskEvent: async (row, event) => {
        if (failRetryMirror && event.type === 'repair_attempt') throw new Error('synthetic mirror failure');
      },
      upsertAgentTask: async (row) => { mirroredTasks.push(row); },
    },
    cancelQueuedTask: async (id) => { cancelledJobs.push(id); return { cancelled: true }; },
    cancelRunningTask: async () => ({ cancelled: false, reason: 'not_found' }),
    initialAgentState: () => ({}),
    reduceAgentState: (state) => ({ ...state }),
    TASK_EVENT_LIMIT: 1000,
    appendTaskEvent: (row, event, state) => {
      row.events.push(event);
      taskStore.appendTaskEvent(row, event, state);
    },
    durableExecutionStore: {}, metrics: { counter() {} }, console,
    ...require('../src/services/agents/agent-task-honest-progress'),
  };
  vm.runInNewContext(src.slice(src.indexOf('function reviewTask('),
    src.indexOf('// ─── POST /api/agent/task/:taskId/approval')), context);
  vm.runInNewContext(src.slice(src.indexOf('function checkUserInflightCap('),
    src.indexOf('function launchPending(')), context);
  for (const route of ['cancel', 'retry']) {
    const start = src.indexOf(`router.post('/task/:taskId/${route}',`);
    const end = src.indexOf('\n// ───', start);
    assert.ok(start >= 0 && end > start);
    vm.runInNewContext(src.slice(start, end), context);
  }
  return {
    active, oldTask, cancelledJobs, mirroredTasks, taskStore,
    get retryTask() { return retryTask; },
    async request(route, { attemptId, userId = oldTask.userId, permission, plan = 'FREE', chatId, disableMemory, after = 0 } = {}) {
      let body;
      const headers = new Map();
      const res = {
        status() { return res; },
        set(key, value) { headers.set(key, value); return res; },
        json(value) { body = value; return res; },
      };
      await handlers.get(`/task/:taskId/${route}`)({
        params: { taskId: oldTask.taskId }, user: { id: userId, plan }, body: { attemptId, permission, chatId, disableMemory }, query: { after },
      }, res);
      if (route === 'events') assert.equal(headers.get('Cache-Control'), 'private, no-store');
      return body;
    },
  };
}

test('Cancel → Retry → Cancel removes the new queued job once and retains history', async (t) => {
  const f = retryFixture(t);
  const retry = await f.request('retry');
  assert.equal(retry.status, 'queued');
  assert.equal(f.active.has(f.oldTask.taskId), false);
  const queued = f.taskStore.getTaskSnapshotForUser(f.oldTask.taskId, f.oldTask.userId);
  assert.equal(queued.cancelledAt, null);
  assert.equal(queued.cancelRequestedAt, null);
  assert.equal(f.mirroredTasks[0].cancelledAt, null);
  assert.equal(f.mirroredTasks[0].cancelRequestedAt, null);
  assert.equal(queued.events.filter((event) => event.code === CANCEL_CODE).length, 1);
  assert.equal(decideTaskCancel(queued).apply, true);

  const first = await f.request('cancel');
  const second = await f.request('cancel');
  assert.equal(first.status, 'cancelled');
  assert.equal(first.already, false);
  assert.equal(second.already, true);
  assert.deepEqual(f.cancelledJobs, [retry.jobId]);
  const stopped = f.taskStore.getTaskSnapshotForUser(f.oldTask.taskId, f.oldTask.userId);
  assert.equal(stopped.events.filter((event) => event.code === CANCEL_CODE).length, 2);
});

test('Retry preserves a new active worker and Stop aborts that attempt once', async (t) => {
  const f = retryFixture(t, { workerStartsBeforeAck: true });
  await f.request('retry');
  assert.equal(f.active.get(f.oldTask.taskId), f.retryTask);
  assert.equal(f.retryTask.controller.signal.aborted, false);
  const first = await f.request('cancel');
  const second = await f.request('cancel');
  assert.equal(first.already, false);
  assert.equal(second.already, true);
  assert.equal(f.retryTask.controller.signal.aborted, true);
  assert.equal(f.retryTask.events.filter((event) => event.code === CANCEL_CODE).length, 2);
});

test('a Stop event after the retry boundary still deduplicates the same attempt', () => {
  const events = [
    { type: 'error', code: CANCEL_CODE, seq: 1 },
    { type: 'repair_attempt', status: 'queued', seq: 2 },
    { type: 'queue_status', status: 'queued', seq: 3 },
  ];
  assert.equal(hasCancelEvent({ events }), false);
  events.push({ type: 'error', code: CANCEL_CODE, seq: 4 });
  assert.equal(hasCancelEvent({ events }), true);
  assert.equal(decideTaskCancel({ status: 'running', events }).apply, false);
});

test('an accepted queued retry remains stoppable when its persistence mirror fails', async (t) => {
  const f = retryFixture(t, { failRetryMirror: true });
  const response = await f.request('retry');
  assert.equal(response.ok, true);
  assert.equal(response.mirrorPending, true);
  assert.equal(response.error, undefined);
  assert.equal(f.active.has(f.oldTask.taskId), false);
  const cancelled = await f.request('cancel');
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.already, false);
  assert.deepEqual(f.cancelledJobs, [response.jobId]);
});

test('two concurrent retries produce one job, a clean replay boundary and a stoppable new attempt', async (t) => {
  const calls = [];
  let confirm;
  const f = retryFixture(t, {
    enqueue(payload, opts) {
      calls.push({ payload, opts });
      return new Promise(resolve => { confirm = () => resolve({ id: opts.jobId }); });
    },
  });
  const original = await f.request('events');
  assert.equal(original.retry.allowed, true);
  assert.equal(original.retry.mode, 'restart');
  assert.equal(original.chatId, 'test-chat');
  assert.equal(original.jobId, 'attempt-1');
  const { attemptId } = original.retry;
  const first = f.request('retry', { attemptId });
  assert.equal((await f.request('retry', { attemptId })).error, 'retry_in_progress');
  assert.equal((await f.request('events')).retry.allowed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.jobId, 'retry-' + attemptId);
  assert.equal(calls[0].opts.requireConfirmation, true);
  assert.equal(calls[0].payload.resumeCheckpoint, null);
  assert.equal(calls[0].payload.manualRetry, true);
  assert.equal(calls[0].payload.modelPinned, true);
  assert.equal(calls[0].payload.model, 'test-model');
  confirm();
  const receipt = await first;
  assert.equal(receipt.ok, true);
  assert.equal(receipt.after, original.lastEventSeq);
  for (const after of [0, receipt.after]) {
    const live = await f.request('events', { after });
    assert.equal(live.jobId, receipt.jobId);
    assert.equal(live.status, 'queued');
    assert.equal(live.streamState.done, false);
    assert.equal(live.streamState.error, undefined);
    assert.equal(live.streamState.errorCode, undefined);
    assert.equal(live.retry.allowed, false);
    assert.equal(live.ackedTerminal, false);
    assert.equal(live.lastError, null);
    assert.deepEqual(live.events.map(e => e.type), ['repair_attempt', 'queue_status']);
  }
  await f.request('cancel');
  assert.deepEqual(f.cancelledJobs, [receipt.jobId]);
  const stopped = await f.request('events');
  assert.equal(stopped.retry.allowed, true);
  assert.notEqual(stopped.retry.attemptId, attemptId);
  assert.equal((await f.request('retry', { attemptId })).error, 'retry_attempt_changed');
  assert.equal(calls.length, 1);
});

test('lost queue receipt stays blocked on disk, even after the process claim is released', async (t) => {
  let launches = 0;
  const f = retryFixture(t, {
    enqueue: async () => { launches++; throw new Error('synthetic lost receipt'); },
  });
  const first = await f.request('retry');
  assert.equal(first.ok, false);
  assert.equal(first.error, 'retry_outcome_unknown');
  f.active.clear();
  assert.equal((await f.request('events')).retry.reason, 'retry_outcome_unknown');
  assert.equal((await f.request('retry')).error, 'retry_outcome_unknown');
  assert.equal(launches, 1);
});

test('a queue receipt for a different attempt never becomes the target of Stop or another retry', async (t) => {
  const f = retryFixture(t, { enqueue: async () => ({ id: 'unexpected-job' }) });
  assert.equal((await f.request('retry')).error, 'retry_outcome_unknown');
  const current = await f.request('events');
  assert.equal(current.retry.allowed, false);
  assert.equal(current.jobId, 'attempt-1');
  await f.request('cancel');
  assert.deepEqual(f.cancelledJobs, []);
});

test('current plan, permissions, chat, project and every attachment are rechecked before a manual retry', async (t) => {
  const calls = [];
  let chat = null;
  let project = null;
  let files = [];
  let overQuota = true;
  const owned = (where) => {
    assert.equal(where.userId, 'owner-a');
    assert.equal(where.deletedAt, null);
  };
  const f = retryFixture(t, {
    initial: { userClearance: 'enterprise', fileIds: ['one', 'two'] },
    quota: (_req, res, next) => overQuota ? res.status(429).json({ error: 'quota' }) : next(),
    prisma: {
      chat: { findFirst: async ({ where }) => { owned(where); assert.equal(where.id, 'test-chat'); return chat; } },
      project: { findFirst: async ({ where }) => { owned(where); assert.equal(where.id, 'test-project'); return project; } },
      file: { findMany: async ({ where }) => { owned(where); assert.deepEqual(where.id.in, ['one', 'two']); return files; } },
    },
    enqueue: async (payload, opts) => { calls.push(payload); return { id: opts.jobId }; },
  });
  assert.equal((await f.request('retry', { permission: 'read' })).error, 'interactive_review_required');
  assert.equal((await f.request('retry')).error, 'quota');
  overQuota = false;
  assert.equal((await f.request('retry')).error, 'retry_scope_changed', 'missing chat');
  chat = { id: 'test-chat', projectId: 'test-project' };
  assert.equal((await f.request('retry')).error, 'retry_scope_changed', 'missing project');
  project = { id: 'test-project' };
  files = [{ id: 'one', projectId: null }];
  assert.equal((await f.request('retry')).error, 'retry_scope_changed', 'missing file');
  files.push({ id: 'two', projectId: 'other-project' });
  assert.equal((await f.request('retry')).error, 'retry_scope_changed', 'moved file');
  files[1].projectId = project.id;
  assert.equal((await f.request('retry', { chatId: 'different-chat' })).error, 'retry_scope_changed');
  assert.equal(calls.length, 0);
  assert.equal((await f.request('retry', { permission: 'default', plan: 'FREE' })).ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].user.clearance, 'authenticated');
  assert.equal(f.taskStore.getTaskSnapshotForUser(f.oldTask.taskId, f.oldTask.userId).userClearance, 'authenticated');
});

test('the reservation cannot mark a newer snapshot pending after an asynchronous scope check', async (t) => {
  let launches = 0;
  const f = retryFixture(t, {
    prisma: { chat: { findFirst: async ({ where }) => {
      f.taskStore.updateTaskSnapshot(f.oldTask.taskId, f.oldTask.userId, {
        status: 'running', jobId: 'newer-worker', streamState: { done: false },
      });
      return { id: where.id };
    } } },
    enqueue: async () => { launches++; return { id: 'unexpected' }; },
  });
  assert.equal((await f.request('retry')).error, 'retry_attempt_changed');
  const next = f.taskStore.getTaskSnapshotForUser(f.oldTask.taskId, f.oldTask.userId);
  assert.equal(next.retryPending, false);
  assert.equal(next.jobId, 'newer-worker');
  assert.equal(launches, 0);
});

function readCheckpoint() {
  return {
    v: 2, stepsCompleted: 1, elapsedMs: 50, savedAt: '2026-09-07T21:59:00.000Z',
    toolUsageMap: { web_search: 1 }, toolErrorBudget: {},
    steps: [{ step: 0, actions: [{ tool: 'web_search' }] }],
    messages: [
      { role: 'user', content: 'Guía ficticia' },
      { role: 'assistant', tool_calls: [{ id: 'read-1', function: { name: 'web_search' } }] },
      { role: 'tool', tool_call_id: 'read-1', content: 'Un ejemplo' },
    ],
  };
}

function failedAfterRead() {
  return {
    status: 'failed', cancelledAt: null, cancelRequestedAt: null,
    streamState: { done: true, stoppedReason: 'model_error', steps: [{ status: 'completed' }] },
    events: [{ type: 'done', stoppedReason: 'model_error', seq: 1 }],
    runnerCheckpoint: readCheckpoint(),
  };
}

test('a failed model call can resume a paired read checkpoint, including the usage already spent', async (t) => {
  const calls = [];
  const f = retryFixture(t, {
    initial: failedAfterRead(),
    enqueue: async (payload, opts) => { calls.push(payload); return { id: opts.jobId }; },
  });
  const view = await f.request('events');
  assert.equal(view.retry.mode, 'resume');
  assert.equal(JSON.stringify(view).includes('toolUsageMap'), false);
  assert.equal((await f.request('retry', { attemptId: view.retry.attemptId })).ok, true);
  assert.deepEqual(calls[0].resumeCheckpoint, readCheckpoint());
  assert.equal(calls.length, 1);
});

test('a retry respects a stored memory opt-out and a stricter new request', async t => {
  for (const [original, requested] of [[true, false], [false, true], [false, false]]) {
    const calls = [];
    const f = retryFixture(t, {
      initial: { ...failedAfterRead(), disableMemory: original },
      enqueue: async (payload, opts) => { calls.push(payload); return { id: opts.jobId }; },
    });
    const view = await f.request('events');
    const res = await f.request('retry', { attemptId: view.retry.attemptId, disableMemory: requested });
    assert.equal(res.ok, true);
    assert.deepEqual(calls.map(call => call.disableMemory), [original || requested]);
  }
});

test('manual retry is refused without dispatch evidence, after uncertain effects or a bad checkpoint', async (t) => {
  let launches = 0;
  const f = retryFixture(t, { enqueue: async () => { launches++; return { id: 'unexpected' }; } });
  const foreign = await f.request('retry', { userId: 'other' });
  assert.equal(foreign.error, 'task not found');
  for (const patch of [
    { status: 'completed' }, { status: 'running' }, { status: 'queued' },
    { streamState: { done: false } },
    { events: [{ type: 'error', seq: 1, code: 'E_CANCELLED' }] },
    { events: [{ type: 'error', seq: 1, code: 'E_MESSAGE_PERSISTENCE' }] },
    ...['tool_outcome_unknown', 'queue_outcome_unknown', 'write_hash_mismatch', 'verification_failed'].map(
      stoppedReason => ({ ...failedAfterRead(), stats: { stoppedReason } }),
    ),
    { ...failedAfterRead(), artifacts: [{ id: 'existing' }] },
    { ...failedAfterRead(), runnerCheckpoint: null },
    { ...failedAfterRead(), maxSteps: 1 },
    { ...failedAfterRead(), maxRuntimeMs: 1 },
    { ...failedAfterRead(), runnerCheckpoint: { ...readCheckpoint(), messages: readCheckpoint().messages.slice(0, 2) } },
    { ...failedAfterRead(), runnerCheckpoint: { ...readCheckpoint(), toolUsageMap: { write_file: 1 } } },
    { ...failedAfterRead(), runnerCheckpoint: { ...readCheckpoint(), toolUsageMap: undefined } },
    { ...failedAfterRead(), runnerCheckpoint: { ...readCheckpoint(), noProgressEvidence: ['invalid'] } },
    { ...failedAfterRead(), runnerCheckpoint: { ...readCheckpoint(), exhaustedTools: [1] } },
  ]) {
    f.taskStore.writeTaskSnapshot({ ...f.oldTask, ...patch });
    const events = await f.request('events');
    assert.equal(events.retry.allowed, false);
    const result = await f.request('retry');
    assert.equal(result.ok, false);
  }
  assert.equal(launches, 0);
});

test('a worker that finished before the enqueue acknowledgement is never reset to queued', async (t) => {
  const f = retryFixture(t, {
    enqueue: async (_payload, opts) => {
      f.taskStore.writeTaskSnapshot({
        ...f.oldTask, jobId: opts.jobId, status: 'completed', streamState: { done: true, finalText: 'Listo' },
      });
      return { id: opts.jobId };
    },
  });
  const ack = await f.request('retry');
  assert.equal(ack.status, 'completed');
  assert.equal((await f.request('events')).streamState.finalText, 'Listo');
  assert.equal((await f.request('retry')).ok, false);
});

test('a manual BullMQ delivery cannot rerun on a stall or on the worker error callback', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/agents/agent-task-worker.js'), 'utf8');
  const { EventEmitter } = require('node:events');
  let calls = 0;
  let automaticRetries = 0;
  const modules = {
    bullmq: { Worker: class extends EventEmitter {
      constructor(_name, processor) { super(); this.process = processor; }
    } },
    './agent-task-queue': {
      createRedisConnection() {}, getBullMQRuntimeOptions: () => ({}), getQueueName() {}, requireRedisUrl() {},
    },
    './agent-task-runner': { runAgentTaskJob: async () => { calls++; } },
    '../../utils/task-error-classifier': { classifyTaskError: () => ({ retryable: true }) },
    './redis-resilience': { installProcessGuards() {}, isTransientRedisError: () => false },
    './agent-task-cancel': {},
    '../../routes/agent-task': { INTERNAL: { failTaskTerminal() {} } },
  };
  const ctx = {
    module: { exports: {} }, require: name => modules[name], process: { env: {} },
    console: { log() {}, error() {}, warn() {} },
  };
  vm.runInNewContext(src, ctx);
  const worker = ctx.module.exports.startAgentTaskWorker();
  const job = {
    id: 'attempt-2', data: { manualRetry: true, taskId: 'task' }, attemptsStarted: 1,
    retry: async () => { automaticRetries++; },
  };
  await worker.process(job);
  await assert.rejects(worker.process({ ...job, attemptsStarted: 2 }), err => err.code === 'queue_outcome_unknown');
  await assert.rejects(worker.process({ ...job, stalledCounter: 1 }), err => err.code === 'queue_outcome_unknown');
  worker.emit('failed', job, new Error('synthetic'));
  assert.equal(calls, 1);
  assert.equal(automaticRetries, 0);
  worker.emit('failed', { ...job, data: { taskId: 'other' } }, new Error('ordinary failure'));
  assert.equal(automaticRetries, 1, 'control for the ordinary queue policy');
});
