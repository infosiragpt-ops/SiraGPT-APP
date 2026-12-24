'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// Execute the inline route's actual persistence closures with local adapters.
// This is a consumer regression test, not an authenticated HTTP/E2E test. The
// extraction avoids initializing providers, Prisma, queues or paid AI calls.
function harness({ update = async () => ({}) } = {}) {
  const filename = path.join(__dirname, '../src/routes/agent-task.js');
  const source = fs.readFileSync(filename, 'utf8');
  const start = source.indexOf('    const { ensureTaskMessages, saveTaskAnswer, contextChanged } = require(');
  const end = source.indexOf('    const applyEvent = (obj) =>', start);
  assert.ok(start >= 0 && end > start, 'inline persistence block remains identifiable');
  const task = { taskId: 'fixture-inline', status: 'running', userId: 'owner', chatId: 'chat',
    userMessageId: 'fixture-user', assistantMessageId: 'fixture-message' };
  const writes = [];
  const state = { done: false, steps: [] };
  let now = 10_000;
  class Clock extends Date { static now() { return now; } }
  const context = {
    Date: Clock, setTimeout, clearTimeout,
    task, streamState: state, taskId: task.taskId,
    taskStore: { markTaskStatus: (_task, status) => writes.push(status) },
    require: createRequire(filename), chatId: task.chatId, req: { user: { id: task.userId } }, fileIds: [],
    prisma: { message: { update: async input => { await update(input); return { id: input.where.id }; } } },
    serializeAgentState: JSON.stringify,
    artifacts: [], displayGoal: 'Synthetic fixture', maxSteps: 1, maxRuntimeMs: 1000,
    ...require('../src/services/agents/agent-task-honest-progress'),
  };
  for (const key of [
    'executionProfile', 'intentAlignmentProfile', 'taskPlan', 'openclawRuntimeProfile',
    'universalTaskContract', 'enterpriseExecutionGraph', 'enterpriseRuntimeProfile',
    'enterpriseToolRuntimePlan', 'enterpriseQaBoardReview', 'agenticOperatingCore',
    'documentPolicy', 'frameworkStatus',
  ]) context[key] = {};
  vm.runInNewContext(`${source.slice(start, end)}
    messagePair = { user: { id: task.userMessageId }, assistant: { id: task.assistantMessageId, status: 'running' } };
    globalThis.api = {
      schedule: schedulePersistTaskState,
      persist: persistTaskState,
      finish: finishProgressPersistence,
    };
  `, context, { filename });
  return { ...context.api, task, state, writes, advance: ms => { now += ms; } };
}

test('inline completion cancels scheduled progress and ignores final_text progress after a long model turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const metadata = [];
  const flow = harness({ update: async ({ data }) => { metadata.push(data.metadata.status); return {}; } });
  flow.schedule();
  flow.advance(10);
  flow.schedule(); // throttled progress timer is now outstanding
  flow.state.done = true;
  flow.state.stoppedReason = 'verification_failed';
  await flow.finish('failed');
  flow.advance(2000); // a model call lasting longer than the throttle interval
  t.mock.timers.tick(2000);
  flow.schedule(); // emit(final_text) schedules progress in the real consumer
  await flow.persist(); // direct stale progress must also be harmless
  assert.equal(flow.task.status, 'running', 'terminal status waits for the final response write');
  assert.deepEqual(flow.writes, ['running']);
  assert.deepEqual(metadata, ['running']);
  await flow.persist('failed');
  assert.deepEqual(flow.writes, ['running', 'failed']);
  assert.deepEqual(metadata, ['running', 'failed']);
});

test('inline completion drains a slow progress DB update before the terminal metadata write', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const committed = [];
  const flow = harness({ update: async ({ data }) => {
    if (data.metadata.status === 'running') await waiting;
    committed.push(data.metadata.status);
    return {};
  } });
  flow.schedule();
  flow.state.done = true;
  flow.state.stoppedReason = 'verification_failed';
  let finished = false;
  const finishing = flow.finish('failed').then(() => { finished = true; });
  flow.advance(2000);
  flow.schedule();
  await Promise.resolve();
  assert.equal(finished, false, 'terminal persistence must not race an older running write');
  assert.equal(flow.task.status, 'running', 'terminal status waits for the final response write');
  assert.deepEqual(flow.writes, ['running']);
  release();
  await finishing;
  await flow.persist('failed');
  assert.deepEqual(committed, ['running', 'failed']);
  assert.equal(flow.task.status, 'failed');
});

test('inline completion survives a rejected progress DB update without reopening the task', async () => {
  let reject;
  const waiting = new Promise((_resolve, rejectPromise) => { reject = rejectPromise; });
  const committed = [];
  const flow = harness({ update: async ({ data }) => {
    if (data.metadata.status === 'running') await waiting;
    committed.push(data.metadata.status);
    return {};
  } });
  flow.schedule();
  const finishing = flow.finish('cancelled');
  reject(new Error('Synthetic slow DB rejection'));
  await finishing;
  await flow.persist('cancelled');
  flow.advance(2000);
  flow.schedule();
  assert.equal(flow.task.status, 'cancelled');
  assert.deepEqual(committed, ['cancelled']);
  assert.deepEqual(flow.writes, ['running', 'cancelled']);
});

async function inlineDeliveryConsumer(deliver, events, { save = async () => ({ id: 'saved-message' }), snapshot = {} } = {}) {
  const filename = path.join(__dirname, '../src/routes/agent-task.js');
  const source = fs.readFileSync(filename, 'utf8');
  const start = source.indexOf("      const delivery = await require('../services/agents/agent-task-workspace-delivery')");
  const end = source.indexOf('      if (task.durableExecution?.graphId)', start);
  assert.ok(start >= 0 && end > start, 'inline finalization must include the awaited workspace delivery');
  const signal = new AbortController().signal;
  const context = {
    require: name => { assert.match(name, /agent-task-workspace-delivery$/); return { finalizeWorkspaceDelivery: deliver }; },
    prisma: { message: { update: save, create: save } }, req: { user: { id: 'owner' } }, chatId: 'chat', artifacts: [{ id: 'artifact' }],
    task: { taskId: 'inline-fixture', status: 'running' }, taskId: 'inline-fixture', taskStartedAt: Date.now(),
    messagePair: { user: { id: 'source' }, assistant: { id: 'saved-message', status: 'running' } },
    conversation: { taskId: 'inline-fixture', userId: 'owner', chatId: 'chat', displayGoal: 'Synthetic',
      userMessageId: 'source', assistantMessageId: 'saved-message', fileIds: [] },
    saveTaskAnswer: require('../src/services/agents/task-message-store').saveTaskAnswer,
    terminalStatus: null, streamState: { done: false, steps: [] },
    serializeAgentState: JSON.stringify, displayGoal: 'Synthetic', maxSteps: 1, maxRuntimeMs: 1000,
    reduceAgentState: (state, event) => event.type === 'done'
      ? { ...state, done: true, stoppedReason: event.stoppedReason, progress: event.progress }
      : event.type === 'final_text' ? { ...state, finalText: event.markdown } : state,
    taskStore: { markTaskStatus: (task, status) => { task.status = status; } },
    controller: { signal }, result: { steps: [] },
    emit: event => { events.push(event); if (event.type === 'final_text') context.streamState.finalText = event.markdown; },
    applyEvent: event => { events.push(event); context.streamState = context.reduceAgentState(context.streamState, event); return event; },
    finishProgressPersistence: async status => { context.terminalStatus = status; events.push({ type: 'persist', status }); },
    ...require('../src/services/agents/react-run-outcome'),
    ...require('../src/services/agents/agent-task-honest-progress'),
  };
  for (const key of ['executionProfile', 'intentAlignmentProfile', 'taskPlan', 'universalTaskContract', 'enterpriseExecutionGraph', 'enterpriseRuntimeProfile', 'enterpriseToolRuntimePlan', 'enterpriseQaBoardReview', 'agenticOperatingCore']) context[key] = {};
  Object.defineProperties(snapshot, { task: { get: () => context.task }, state: { get: () => context.streamState } });
  return vm.runInNewContext(`(async () => { let finalMarkdown = 'Archivo listo'; let stoppedReason = 'final_answer'; ${source.slice(start, end)} })()`, context, { filename });
}

test('inline delivery awaits workspace import before publishing final text or done', async () => {
  const events = [];
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const pending = inlineDeliveryConsumer(async input => {
    assert.equal(input.chatId, 'chat');
    assert.equal(input.userId, 'owner');
    await waiting;
    return { finalMarkdown: 'Guardado', stoppedReason: 'final_answer' };
  }, events);
  await Promise.resolve();
  assert.equal(events.length, 0);
  release();
  await pending;
  assert.deepEqual(events.map(event => event.type), ['persist', 'final_text', 'done']);
  assert.equal(events[1].markdown, 'Guardado');
});

test('inline delivery records workspace failure instead of a completed task', async () => {
  const events = [];
  await inlineDeliveryConsumer(async () => ({
    finalMarkdown: 'Descarga disponible; no se pudo guardar.', stoppedReason: 'control_plane_error:workspace_delivery_failed',
  }), events);
  assert.equal(events[0].status, 'failed');
  assert.equal(events[2].stoppedReason, 'control_plane_error:workspace_delivery_failed');
});

test('inline completion remains non-terminal until the final message is available to the next turn', async () => {
  const events = [], snapshot = {}, messages = [];
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const persisting = new Promise(resolve => { entered = resolve; });
  const pending = inlineDeliveryConsumer(async () => ({ finalMarkdown: 'Respuesta anterior completa', stoppedReason: 'final_answer' }), events, {
    snapshot,
    save: async ({ data }) => { entered(); await waiting; messages.push(data); return { id: 'saved-message' }; },
  });
  try {
    await persisting;
    assert.equal(snapshot.task.status, 'running');
    assert.equal(snapshot.state.done, false);
    assert.equal(events.some(event => event.type === 'final_text'), false);
    assert.equal(events.some(event => event.type === 'done'), false);
    assert.equal(messages.length, 0);
  } finally {
    release();
    await pending;
  }
  assert.equal(snapshot.task.status, 'completed');
  assert.equal(snapshot.state.done, true);
  assert.equal(JSON.parse(messages[0].content).finalText, 'Respuesta anterior completa');
  assert.equal(JSON.parse(messages[0].content).done, true);
  assert.equal(JSON.parse(messages[0].content).progress.percent, 100);
  assert.equal(events.find(event => event.type === 'done').dbMessageId, 'saved-message');
});

test('inline persistence failure never advertises successful completion', async () => {
  const events = [], snapshot = {};
  await assert.rejects(inlineDeliveryConsumer(async () => ({ finalMarkdown: 'Respuesta anterior', stoppedReason: 'final_answer' }), events, {
    snapshot,
    save: async () => { throw new Error('Bearer private-persistence-token'); },
  }), error => error.code === 'E_MESSAGE_PERSISTENCE' && /guardar la respuesta/.test(error.message));
  assert.equal(events.some(event => event.type === 'final_text'), false);
  assert.equal(events.some(event => event.type === 'done'), false);
  assert.equal(snapshot.state.done, false);
  assert.equal(snapshot.task.status, 'running', 'outer error handler owns the terminal failure');
  assert.doesNotMatch(JSON.stringify(events), /private-persistence-token/);
});

// Run the inline consumer from its persistence closures through its terminal
// catch, with the production history/message helpers and no model or database.
// These adapters deliberately support a commit that succeeds then throws.
async function inlineTurn({ chatId = 'chat', fileIds = [], fault, change, existing = [], progress = false, artifact = false, reserved } = {}) {
  const filename = path.join(__dirname, '../src/routes/agent-task.js');
  const source = fs.readFileSync(filename, 'utf8');
  const start = source.indexOf('    const { ensureTaskMessages, saveTaskAnswer, contextChanged } = require(');
  const end = source.indexOf('\n  }\n);', start);
  assert.ok(start >= 0 && end > start);
  const rows = structuredClone(existing), events = [], writes = [], snapshot = {};
  const task = { taskId: 'qa-task', userId: 'owner', chatId, displayGoal: 'Una pregunta', fileIds,
    createdAt: new Date().toISOString(), status: 'running', ...reserved };
  const chat = { id: chatId, userId: task.userId, deletedAt: null };
  let calls = 0, deliveries = 0, reservation = null;
  function matches(row, where) {
    if (!row || !where) return false;
    for (const [field, expected] of Object.entries(where)) {
      if (field === 'AND') { if (!expected.every(part => matches(row, part))) return false; }
      else if (field === 'chat') { if (!matches(chat, expected)) return false; }
      else if (field === 'messages') { if (!rows.some(item => matches(item, expected.some))) return false; }
      else if (field === 'metadata') {
        const value = expected.path ? row.metadata?.[expected.path[0]] : row.metadata;
        if (JSON.stringify(value) !== JSON.stringify(expected.equals)) return false;
      } else if (expected?.in) { if (!expected.in.includes(row[field])) return false; }
      else if (row[field] !== expected) return false;
    }
    return true;
  }
  const prisma = {
    chat: { findFirst: async ({ where }) => matches(chat, where) ? chat : null },
    message: {
      findFirst: async ({ where }) => rows.find(row => matches(row, where)) || null,
      findMany: async ({ where }) => where.metadata ? rows.filter(row => matches(row, where)) : [],
      async create({ data }) {
        if (fault === 'reject-' + data.role) throw Error('private database error');
        const row = { id: 'row-' + rows.length, deletedAt: null, ...data };
        rows.push(row);
        writes.push('insert-' + row.role);
        if (fault === 'lost-' + data.role) throw Error('lost insert receipt');
        return { id: row.id };
      },
      async update({ where, data }) {
        const row = rows.find(item => matches(item, where));
        if (!row) throw Object.assign(Error('record no longer matches'), { code: 'P2025' });
        if (fault === 'reject-update') throw Error('private database error');
        Object.assign(row, data);
        writes.push(data.metadata.status);
        if (fault === 'lost-update' && data.metadata.status === 'completed') throw Error('lost update receipt');
        return { id: row.id };
      },
    },
  };
  const context = {
    ...require('../src/services/agents/react-run-outcome'),
    ...require('../src/services/agents/agent-task-honest-progress'),
    require(name) {
      if (name === '../services/agents/agent-task-workspace-delivery') return {
        finalizeWorkspaceDelivery: async ({ finalMarkdown, stoppedReason }) => { deliveries++; return { finalMarkdown, stoppedReason }; },
      };
      if (name === '../services/chat-skills') return { selectedSkillsSuffix: () => '' };
      assert.match(name, /^\.\.\/services\/agents\/task-(conversation-history|message-store)$/);
      return require('../src/' + name.slice(3));
    },
    task, taskId: task.taskId, displayGoal: task.displayGoal, agentGoal: task.displayGoal, taskStartedAt: Date.now(),
    chatId, fileIds, prisma, req: { user: { id: task.userId }, body: {} }, controller: new AbortController(),
    streamState: { steps: [], done: false }, serializeAgentState: JSON.stringify,
    reduceAgentState(state, event) {
      if (event.type === 'final_text') return { ...state, finalText: event.markdown };
      if (event.type === 'done') return { ...state, done: true, stoppedReason: event.stoppedReason };
      return state;
    },
    taskStore: {
      markTaskStatus(record, status) { Object.assign(snapshot, record, { status }); },
      updateTaskSnapshot(id, owner, patch) { assert.equal(id, task.taskId); assert.equal(owner, task.userId); reservation = patch; return Object.assign(snapshot, patch); },
    },
    reactAgent: { async run(_client, args) {
      calls++;
      if (artifact) args.ctx.onEvent({ type: 'file_artifact', artifact: { id: 'qa-file' } });
      change?.({ rows, chat });
      if (progress) args.onStepStart({ thought: 'Comprobación' });
      return { finalAnswer: 'Respuesta de prueba', stoppedReason: 'final_answer', steps: [] };
    } },
    setTimeout, clearTimeout, runtimeTimer: null, console: { error() {}, warn() {} },
    metrics: { counter() {}, observe() {} }, auditLog: { audit() {} }, appendTaskEvent() {},
    openclawCapabilityKernel: { buildOpenClawRuntimeEvents: () => [] },
    send: event => events.push(event), safeCloseConnection() {}, taskProgressMetadata: event => event,
    publicStepLabel: require('../src/services/agents/task-presentation').publicStepLabel,
    shortLabel: text => text, inferIconFor: () => 'text', looksLikeAttachmentRecoveryNeeded: () => false,
    userClearance: 'authenticated', openai: {}, model: 'synthetic', maxSteps: 2, maxRuntimeMs: 3000,
    taskContractSource: 'fixture', tools: [], systemContract: '', buildAgentSystemPrompt: () => 'Policy',
    clientFileMetadata: [], buildUploadedFileContext: async () => '',
    serializeMessageAttachments: async () => fileIds.map(id => ({ id })),
  };
  for (const name of ['executionProfile', 'intentAlignmentProfile', 'taskPlan', 'openclawRuntimeProfile',
    'universalTaskContract', 'enterpriseExecutionGraph', 'enterpriseRuntimeProfile', 'enterpriseToolRuntimePlan',
    'enterpriseQaBoardReview', 'agenticOperatingCore', 'documentPolicy', 'frameworkStatus', 'taskContract',
    'langGraphLayer', 'finalizeProfile']) context[name] = {};
  await vm.runInNewContext(`(async () => { ${source.slice(start, end)} })()`, context, { filename });
  return { rows, events, writes, snapshot, calls, task, deliveries, reservation };
}

for (const fault of ['lost-USER', 'lost-ASSISTANT', 'lost-update']) {
  test('inline recovers ' + fault + ' with exactly one message pair and one agent call', async () => {
    const flow = await inlineTurn({ fault, fileIds: ['document-qa'] });
    const [user, assistant] = flow.rows;
    assert.equal(flow.calls, 1);
    assert.deepEqual(flow.writes, ['insert-USER', 'insert-ASSISTANT', 'completed']);
    assert.equal(flow.rows.length, 2);
    assert.notEqual(user.id, assistant.id);
    assert.equal(user.metadata.fileIds[0], 'document-qa');
    assert.equal(user.files[0].id, 'document-qa');
    assert.equal(flow.reservation.userMessageId, user.id);
    assert.equal(flow.reservation.assistantMessageId, assistant.id);
    assert.equal(JSON.parse(assistant.content).finalText, 'Respuesta de prueba');
    assert.equal(flow.snapshot.status, 'completed');
    assert.deepEqual(flow.events.slice(-2).map(e => e.type), ['final_text', 'done']);
    assert.equal(flow.events.at(-1).dbMessageId, assistant.id);
  });
}

for (const role of ['USER', 'ASSISTANT']) {
  test('inline fails before the agent if it cannot prepare ' + role, async () => {
    const flow = await inlineTurn({ fault: 'reject-' + role });
    assert.equal(flow.calls, 0);
    assert.equal(flow.deliveries, 0);
    assert.equal(flow.events.at(-1).code, 'E_HISTORY_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(flow.events), /private database error/);
    assert.equal(flow.rows.some(row => row.role === 'ASSISTANT'), false);
  });
}

test('inline preserves existing ids and rejects a changed, missing, or completed pair before starting', async () => {
  const user = { id: 'legacy-user', role: 'USER', content: 'Una pregunta', chatId: 'chat', deletedAt: null,
    timestamp: new Date(), metadata: { taskId: 'qa-task', source: 'agent-task-user', fileIds: [] } };
  const assistant = { id: 'legacy-assistant', role: 'ASSISTANT', content: '', chatId: 'chat', deletedAt: null,
    timestamp: new Date(), metadata: { taskId: 'qa-task', source: 'agent-task', status: 'running' } };
  const reserved = { userMessageId: user.id, assistantMessageId: assistant.id };
  const partial = await inlineTurn({ existing: [user] });
  assert.deepEqual(partial.writes, ['insert-ASSISTANT', 'completed']);
  assert.equal(partial.task.userMessageId, user.id);
  const resumed = await inlineTurn({ existing: [user, assistant], reserved });
  assert.deepEqual(resumed.writes, ['completed']);
  assert.equal(resumed.events.at(-1).dbMessageId, assistant.id);
  for (const existing of [
    [], [user], [assistant], [user, { ...user, id: 'duplicate' }, assistant],
    [{ ...user, content: 'Otra pregunta' }, assistant], [{ ...user, deletedAt: new Date() }, assistant],
    [{ ...user, id: 'other-user-row' }, assistant], [user, { ...assistant, id: 'other-response' }],
    [user, { ...assistant, metadata: { ...assistant.metadata, status: 'completed' } }],
  ]) {
    const flow = await inlineTurn({ existing, reserved });
    assert.equal(flow.calls, 0);
    assert.equal(flow.deliveries, 0);
    assert.deepEqual(flow.writes, []);
    assert.equal(flow.events.at(-1).code, 'E_TASK_CONTEXT_CHANGED');
  }
});

test('inline rejects edits or ownership changes during generation for progress and terminal writes', async () => {
  for (const change of [
    ({ rows }) => { rows[0].content = 'Otra pregunta'; },
    ({ rows }) => { rows[0].metadata.fileIds = ['new-file']; },
    ({ rows }) => { rows[0].deletedAt = new Date(); },
    ({ rows }) => { rows[1].deletedAt = new Date(); },
    ({ rows }) => { rows[1].metadata.status = 'completed'; },
    ({ chat }) => { chat.deletedAt = new Date(); },
    ({ chat }) => { chat.userId = 'another-owner'; },
  ]) {
    const flow = await inlineTurn({ change, progress: true });
    assert.equal(flow.calls, 1);
    assert.deepEqual(flow.writes, ['insert-USER', 'insert-ASSISTANT']);
    assert.equal(flow.snapshot.status, 'error');
    assert.equal(flow.events.at(-1).code, 'E_MESSAGE_PERSISTENCE');
    assert.equal(flow.events.some(event => ['final_text', 'done'].includes(event.type)), false);
    assert.doesNotMatch(JSON.stringify(flow.events), /Respuesta de prueba/);
  }
});

test('inline storage failure neither emits the answer nor creates another row or agent invocation', async () => {
  const flow = await inlineTurn({ fault: 'reject-update' });
  assert.equal(flow.calls, 1);
  assert.deepEqual(flow.writes, ['insert-USER', 'insert-ASSISTANT']);
  assert.equal(flow.events.at(-1).code, 'E_MESSAGE_PERSISTENCE');
  assert.doesNotMatch(JSON.stringify(flow.events), /Respuesta de prueba|private database error/);
});

test('inline revalidates the source before importing artifacts from a long-running task', async () => {
  const accepted = await inlineTurn({ artifact: true });
  assert.equal(accepted.calls, 1);
  assert.equal(accepted.deliveries, 1);
  assert.equal(accepted.events.at(-1).type, 'done');
  const changed = await inlineTurn({ artifact: true, change: ({ rows }) => { rows[0].content = 'Otra pregunta'; } });
  assert.equal(changed.calls, 1);
  assert.equal(changed.deliveries, 0);
  assert.equal(changed.events.at(-1).code, 'E_TASK_CONTEXT_CHANGED');
  assert.equal(changed.events.some(event => ['final_text', 'done'].includes(event.type)), false);
});

test('inline with no chat remains a standalone run without message writes', async () => {
  const flow = await inlineTurn({ chatId: null });
  assert.equal(flow.calls, 1);
  assert.deepEqual(flow.writes, []);
  assert.equal(flow.reservation, null);
  assert.equal(flow.events.at(-1).type, 'done');
  assert.equal(flow.events.at(-1).dbMessageId, null);
});
