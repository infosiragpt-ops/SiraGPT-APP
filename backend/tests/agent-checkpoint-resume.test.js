'use strict';

/**
 * Durable checkpoint/resume for the react-agent loop (brain-infra roadmap:
 * "checkpointing a BD para reanudar runs interrumpidos"). Covers:
 *  - onCheckpoint fires at step boundaries with a serializable snapshot
 *  - resumeCheckpoint re-enters the loop (trace restored, budget offset)
 *  - task-store saveRunnerCheckpoint persistence + size cap + whitelist
 *  - boot-recovery re-enqueues checkpointed tasks
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const reactAgent = require('../src/services/react-agent');
const { interrupt, interruptedRead, fakeHistory } = require('./helpers/boot-checkpoint.cjs');

function recoveredFixture(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-read-'));
  const original = process.env.AGENT_TASK_STORE_DIR;
  process.env.AGENT_TASK_STORE_DIR = dir;
  t.after(() => {
    if (original == null) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = original;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const taskStore = require('../src/services/agents/task-store');
  const fixture = interrupt(taskStore, interruptedRead(name));
  assert.equal(fixture.recoveredRows.length, 1);
  const task = taskStore.readTaskSnapshot(name);
  const { resumeCheckpointedTasks } = require('../src/services/agents/agent-task-boot-recovery');
  const resume = opts => resumeCheckpointedTasks({ ...fixture, taskStore, ...opts });
  return { ...fixture, taskStore, task, resume };
}

test('boot resume refuses incomplete reads, side effects, stale receipts and changed participants', async t => {
  const { resume, task, taskStore, recoveredRows } = recoveredFixture(t, 'guarded');
  const row = recoveredRows[0];
  const attempts = [];
  const enqueue = async (payload, opts) => { attempts.push(payload); return { id: opts.jobId }; };
  for (const mutate of [
    s => { s.events.shift(); }, // a write may no longer be in the event ring
    s => { s.events[2].tool = 'write_file'; },
    s => { s.events[4].partial = true; },
    s => { s.events[5].ok = false; },
    s => { s.events[5].ts = new Date(Date.parse(s.runnerCheckpoint.savedAt) + 1).toISOString(); },
    s => { s.events[6].type = 'human_approval_resolved'; },
    s => { s.events.at(-1).code = 'E_CANCELLED'; },
    s => { s.events.at(-1).message = 'Other failure'; },
    s => { s.streamState.steps[0].status = 'running'; },
    s => { s.streamState.steps[0].toolCalls[0].output.ok = false; },
    s => { s.streamState.error = 'aborted'; },
    s => { s.runnerCheckpoint.truncated = true; },
    s => { s.runnerCheckpoint.stepsCompleted++; },
    s => { s.runnerCheckpoint.steps[0].actions[0].tool = 'write_file'; },
    s => { s.runnerCheckpoint.steps[0].actions[0].observation.ok = false; },
    s => { s.runnerCheckpoint.toolUsageMap.web_search++; },
    s => { s.runnerCheckpoint.messages.pop(); },
    s => { s.runnerCheckpoint.messages[0].content = 'different prompt'; },
    s => { s.runnerCheckpoint.messages[1].tool_calls[0].function.name = 'write_file'; },
    s => { s.runnerCheckpoint.messages[2].content = '{"ok":true'; },
    s => { s.runnerCheckpoint.messages[2].tool_call_id = 'unpaired'; },
    s => { s.assistantMessageId = 'unrelated'; },
    s => { s.userMessageId = 'unrelated'; },
    s => { s.chatId = 'different-chat'; },
    s => { s.status = 'cancelled'; },
    s => { s.cancelRequestedAt = s.failedAt; },
    s => { s.retryPending = true; },
    s => { s.jobId = 'newer'; },
    s => { s.createdAt = new Date(Date.now() - 8 * 86400000).toISOString(); },
  ]) {
    const copy = structuredClone(task);
    mutate(copy);
    taskStore.writeTaskSnapshot(copy);
    assert.equal((await resume({ enqueue })).resumed, 0, String(mutate));
    assert.equal(attempts.length, 0, String(mutate));
  }
  taskStore.writeTaskSnapshot(task);
  for (const change of [{ previousStatus: 'queued' }, { userId: 'other' }, { jobId: 'other' }]) {
    assert.equal((await resume({ enqueue, recoveredRows: [{ ...row, ...change }] })).resumed, 0);
  }
  const prisma = fakeHistory(task);
  const messages = prisma.message.findMany;
  for (const status of ['completed', 'cancelled', 'failed', undefined]) {
    prisma.message.findMany = async query => {
      const rows = await messages(query);
      rows[1].metadata.status = status;
      return rows;
    };
    assert.equal((await resume({ enqueue, prisma })).resumed, 0);
  }
  prisma.message.findMany = async () => { throw Error('offline'); };
  assert.equal((await resume({ enqueue, prisma })).resumed, 0);
  assert.equal(attempts.length, 0);
  assert.equal((await resume({ enqueue })).resumed, 1, 'positive control after all refused admissions');
  assert.equal(attempts.length, 1);
});

test('boot rechecks state after the history await and never overwrites the worker on a late ack', async t => {
  const { taskStore, task, resume, prisma } = recoveredFixture(t, 'advancing');
  const calls = [];
  const find = prisma.message.findMany;
  prisma.message.findMany = async query => {
    taskStore.updateTaskSnapshot(task.taskId, task.userId, { cancelRequestedAt: task.failedAt });
    return find(query);
  };
  assert.equal((await resume({ enqueue: async () => { calls.push('stale'); } })).resumed, 0);
  assert.deepEqual(calls, []);
  prisma.message.findMany = find;
  taskStore.writeTaskSnapshot(task);
  const enqueue = async (_data, { jobId }) => {
    calls.push(jobId);
    taskStore.updateTaskSnapshot(task.taskId, task.userId, {
      status: 'completed', retryPending: false, jobId, streamState: { done: true, finalText: 'Resultado' },
    });
    return { id: jobId };
  };
  const raced = await Promise.all([resume({ enqueue }), resume({ enqueue })]);
  assert.equal(raced.reduce((n, result) => n + result.resumed, 0), 1);
  assert.equal(calls.length, 1);
  const latest = taskStore.readTaskSnapshot(task.taskId);
  assert.equal(latest.status, 'completed');
  assert.equal(latest.streamState.finalText, 'Resultado');
});

test('unconfirmed enqueue retains the boot reservation and cannot dispatch a second job', async t => {
  const { resume, taskStore, task } = recoveredFixture(t, 'uncertain');
  for (const lost of [true, false]) {
    taskStore.writeTaskSnapshot(task);
    let calls = 0;
    const enqueue = async () => {
      calls++;
      if (lost) throw Error('lost response');
      return { id: 'another-job' };
    };
    assert.equal((await resume({ enqueue })).resumed, 0);
    assert.equal((await resume({ enqueue })).resumed, 0);
    assert.equal(calls, 1);
    const latest = taskStore.readTaskSnapshot(task.taskId);
    assert.equal(latest.status, 'error');
    assert.equal(latest.retryPending, true);
    assert.equal(latest.jobId, task.jobId);
  }
});

test('manual retries refuse a trimmed event ring and report expiry only for dated old attempts', () => {
  const { taskRetry } = require('../src/services/agents/agent-task-retry');
  const snapshot = {
    taskId: 'manual', userId: 'u1', chatId: 'chat', jobId: 'original', status: 'failed',
    events: [{ type: 'done', stoppedReason: 'model_error', seq: 1 }], lastEventSeq: 1,
    streamState: { done: true, stoppedReason: 'model_error' },
  };
  for (const createdAt of [undefined, null, 'invalid', Date.now(), new Date().toISOString()]) {
    assert.equal(taskRetry({ ...snapshot, createdAt }).allowed, true);
  }
  const old = Date.now() - 8 * 86400000;
  for (const createdAt of [old, new Date(old).toISOString()]) {
    assert.equal(taskRetry({ ...snapshot, createdAt }).reason, 'retry_attempt_expired');
  }
  snapshot.lastEventSeq = snapshot.events[0].seq = 401;
  assert.equal(taskRetry(snapshot).allowed, false);
});

function nativeToolCall(name, args) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: 'thinking',
        tool_calls: [{ id: `call_${name}_${Math.floor(Math.random() * 1e6)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      },
    }],
  };
}

function makeFakeOpenAI(scripted, captured = []) {
  let i = 0;
  return {
    chat: {
      completions: {
        create: async (params) => {
          captured.push(params);
          return scripted[Math.min(i++, scripted.length - 1)];
        },
      },
    },
  };
}

const PING_TOOL = {
  name: 'ping',
  description: 'Returns pong.',
  parameters: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false },
  execute: async ({ n }) => ({ pong: n }),
};

test('onCheckpoint fires per step with serializable loop state', async () => {
  const checkpoints = [];
  const openai = makeFakeOpenAI([
    nativeToolCall('ping', { n: 1 }),
    nativeToolCall('ping', { n: 2 }),
    nativeToolCall('finalize', { answer: 'done' }),
  ]);
  const result = await reactAgent.run(openai, {
    query: 'ping twice then finish',
    tools: [PING_TOOL],
    maxSteps: 6,
    onCheckpoint: (cp) => checkpoints.push(cp),
  });
  assert.equal(result.stoppedReason, 'finalized');
  assert.equal(checkpoints.length, 2, 'one checkpoint per non-final step');
  const last = checkpoints[1];
  assert.equal(last.stepsCompleted, 2);
  assert.ok(Array.isArray(last.messages) && last.messages.length >= 4);
  assert.ok(last.messages.every((m) => m.role !== 'system'), 'system head excluded');
  // must round-trip through JSON (durable persistence contract)
  const revived = JSON.parse(JSON.stringify(last));
  assert.equal(revived.stepsCompleted, 2);
});

test('resumeCheckpoint re-enters mid-run: trace restored, no repeated work', async () => {
  // First run: 2 steps then crash (simulated by capturing checkpoint + stopping)
  const checkpoints = [];
  const openai1 = makeFakeOpenAI([
    nativeToolCall('ping', { n: 1 }),
    nativeToolCall('ping', { n: 2 }),
    nativeToolCall('ping', { n: 3 }),
  ]);
  await reactAgent.run(openai1, {
    query: 'count pings',
    tools: [PING_TOOL],
    maxSteps: 3, // exhausts budget without finalize → we still got checkpoints
    onCheckpoint: (cp) => checkpoints.push(cp),
  });
  assert.ok(checkpoints.length >= 2);
  const cp = JSON.parse(JSON.stringify(checkpoints[1])); // durable copy at step 2

  // Resume: model immediately finalizes; capture the request payload
  const captured = [];
  const openai2 = makeFakeOpenAI([nativeToolCall('finalize', { answer: 'resumed fine' })], captured);
  const result = await reactAgent.run(openai2, {
    query: 'count pings',
    tools: [PING_TOOL],
    maxSteps: 6,
    resumeCheckpoint: cp,
  });
  assert.equal(result.finalAnswer, 'resumed fine');
  assert.equal(result.stoppedReason, 'finalized');
  // The restored trace must include the prior tool observations
  const sent = captured[0].messages;
  const toolMsgs = sent.filter((m) => m.role === 'tool');
  assert.ok(toolMsgs.length >= 2, `prior observations restored (got ${toolMsgs.length})`);
  assert.ok(sent.some((m) => m.role === 'user' && /REANUDACIÓN/i.test(String(m.content))), 'resume marker injected');
  // steps from the checkpoint are carried into the result
  assert.ok(result.steps.length >= 3, 'prior steps + the finalize step');
});

for (const scenario of [
  {
    name: 'exhausted', reason: 'resume_budget_exhausted',
    checkpoint: {
      v: 1, stepsCompleted: 99, messages: [{ role: 'user', content: 'original intent' }],
      steps: [{ step: 98, actions: [{ tool: 'ping', args: { n: 99 }, observation: { pong: 99 } }] }],
    },
  },
  {
    name: 'invalid', reason: 'invalid_resume_checkpoint',
    checkpoint: { v: 1, stepsCompleted: 1, messages: [] },
  },
]) {
  test(`${scenario.name} resumeCheckpoint stops without fresh SDK calls or repeated effects`, async () => {
    const captured = [];
    let effects = 0;
    const checkpointBefore = JSON.stringify(scenario.checkpoint);
    const emittedCheckpoints = [];
    const openai = makeFakeOpenAI([
      nativeToolCall('ping', { n: 100 }),
      nativeToolCall('finalize', { answer: 'fresh work must not execute' }),
    ], captured);
    const result = await reactAgent.run(openai, {
      query: 'continue original intent',
      tools: [{ ...PING_TOOL, execute: async (args) => { effects += 1; return PING_TOOL.execute(args); } }],
      maxSteps: 4,
      resumeCheckpoint: scenario.checkpoint,
      onCheckpoint: (checkpoint) => emittedCheckpoints.push(checkpoint),
    });
    assert.equal(result.stoppedReason, scenario.reason);
    assert.equal(captured.length, 0, 'never restart the model with a fresh budget');
    assert.equal(effects, 0, 'previous tool work must not be repeated');
    assert.equal(emittedCheckpoints.length, 0, 'do not replace the saved checkpoint with fresh state');
    assert.equal(JSON.stringify(scenario.checkpoint), checkpointBefore, 'caller-owned checkpoint remains intact');
    assert.deepEqual(result.steps, scenario.checkpoint.steps || [], 'completed work remains visible when the checkpoint is valid but exhausted');
    assert.notEqual(result.finalAnswer, 'fresh work must not execute');
  });
}

test('task-store persists runnerCheckpoint, caps size, clears on completed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-store-cp-'));
  process.env.AGENT_TASK_STORE_DIR = dir;
  delete require.cache[require.resolve('../src/services/agents/task-store')];
  const taskStore = require('../src/services/agents/task-store');
  try {
    const base = { taskId: 'cp-task-1', userId: 'u1', status: 'running', agentGoal: 'g', displayGoal: 'g' };
    taskStore.writeTaskSnapshot(base);
    const cp = { v: 1, stepsCompleted: 3, messages: [{ role: 'user', content: 'hola' }] };
    const written = taskStore.saveRunnerCheckpoint('cp-task-1', 'u1', cp);
    assert.equal(written.runnerCheckpoint.stepsCompleted, 3);
    // survives an unrelated event append (whitelist regression guard)
    taskStore.appendTaskEvent({ taskId: 'cp-task-1', userId: 'u1' }, { type: 'step_start', label: 'x' });
    assert.equal(taskStore.readTaskSnapshot('cp-task-1').runnerCheckpoint.stepsCompleted, 3);
    // oversized checkpoint rejected, previous kept
    const huge = { v: 1, stepsCompleted: 4, messages: [{ role: 'user', content: 'y'.repeat(800_000) }] };
    assert.equal(taskStore.saveRunnerCheckpoint('cp-task-1', 'u1', huge), null);
    assert.equal(taskStore.readTaskSnapshot('cp-task-1').runnerCheckpoint.stepsCompleted, 3);
    // completed clears it; error keeps it
    taskStore.markTaskStatus({ taskId: 'cp-task-1', userId: 'u1' }, 'completed');
    assert.equal(taskStore.readTaskSnapshot('cp-task-1').runnerCheckpoint, null);
  } finally {
    delete process.env.AGENT_TASK_STORE_DIR;
    delete require.cache[require.resolve('../src/services/agents/task-store')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('boot recovery re-enqueues checkpointed tasks with resume payload', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-resume-'));
  process.env.AGENT_TASK_STORE_DIR = dir;
  delete require.cache[require.resolve('../src/services/agents/task-store')];
  const taskStore = require('../src/services/agents/task-store');
  delete require.cache[require.resolve('../src/services/agents/agent-task-boot-recovery')];
  const bootRecovery = require('../src/services/agents/agent-task-boot-recovery');
  try {
    const task = interruptedRead('boot-a', {
      userClearance: 'paid', disableMemory: true,
      userMessageId: 'question-id', assistantMessageId: 'answer-id',
    });
    const fixture = interrupt(taskStore, task, interruptedRead('boot-b', { runnerCheckpoint: null }));
    assert.equal(fixture.recoveredRows.length, 2);

    const enqueued = [];
    const result = await bootRecovery.resumeCheckpointedTasks({
      env: { REDIS_URL: 'redis://x' },
      taskStore,
      ...fixture,
      enqueue: async (payload, opts) => { enqueued.push({ payload, opts }); return { id: opts.jobId }; },
    });
    assert.equal(result.resumed, 1, 'only the checkpointed task is re-enqueued');
    assert.equal(enqueued.length, 1);
    assert.equal(enqueued[0].payload.taskId, 'boot-a');
    assert.equal(enqueued[0].payload.user.clearance, 'paid');
    assert.equal(enqueued[0].payload.disableMemory, true);
    assert.equal(enqueued[0].payload.userMessageId, 'question-id');
    assert.equal(enqueued[0].payload.assistantMessageId, 'answer-id');
    assert.deepEqual(enqueued[0].payload.resumeCheckpoint, task.runnerCheckpoint);
    assert.equal(enqueued[0].payload.manualRetry, undefined);
    assert.equal(enqueued[0].payload.bootResume, true);
    assert.equal(enqueued[0].opts.requireConfirmation, true);
    assert.equal(enqueued[0].opts.jobId, 'retry-' + require('../src/services/agents/agent-task-retry').attemptId(task));
    const after = taskStore.readTaskSnapshot('boot-a');
    assert.equal(after.status, 'queued');
    assert.equal(after.retryPending, false);
    assert.equal(after.events.at(-1).bootResume, true);
    assert.equal(after.streamState.done, false);
  } finally {
    delete process.env.AGENT_TASK_STORE_DIR;
    delete require.cache[require.resolve('../src/services/agents/task-store')];
    delete require.cache[require.resolve('../src/services/agents/agent-task-boot-recovery')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('boot resume respects the per-boot limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-limit-'));
  process.env.AGENT_TASK_STORE_DIR = dir;
  delete require.cache[require.resolve('../src/services/agents/task-store')];
  const taskStore = require('../src/services/agents/task-store');
  delete require.cache[require.resolve('../src/services/agents/agent-task-boot-recovery')];
  const bootRecovery = require('../src/services/agents/agent-task-boot-recovery');
  try {
    const tasks = Array.from({ length: 4 }, (_, i) => interruptedRead('lim-' + i));
    const enqueued = [];
    const result = await bootRecovery.resumeCheckpointedTasks({
      env: { REDIS_URL: 'redis://x', AGENT_TASK_BOOT_RESUME_LIMIT: '2' },
      taskStore,
      ...interrupt(taskStore, ...tasks),
      enqueue: async (payload, opts) => { enqueued.push(payload.taskId); return { id: opts.jobId }; },
    });
    assert.equal(result.resumed, 2);
    assert.equal(enqueued.length, 2);
  } finally {
    delete process.env.AGENT_TASK_STORE_DIR;
    delete require.cache[require.resolve('../src/services/agents/task-store')];
    delete require.cache[require.resolve('../src/services/agents/agent-task-boot-recovery')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
