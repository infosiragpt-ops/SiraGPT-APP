'use strict';

// Owner policy on /agentes agent tasks: a model the user picked (the task
// route sets `modelPinned`) is never switched. When its provider fails, the
// task ends with the exact cause (billing-failover.buildFailureMessage) and
// the «sin saldo» memo is still fed. Internal callers (no modelPinned) and a
// remapped stand-in keep the cross-provider ladder.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { withReadRetry, withTaskEnv, rememberEnv, payload } = require('./helpers/agent-retry-runner.cjs');

const NO_CREDIT = {
  finalAnswer: 'Hubo un problema temporal con el modelo y no pude completar la respuesta.',
  steps: [],
  stoppedReason: 'model_error: 402 Insufficient credits',
  modelError: { status: 402, code: null, message: '402 Insufficient credits', reason: 'billing' },
};

test('a picked model keeps its provider: no ladder, the exact cause in Spanish, memo still fed', async () => {
  const models = [];
  await withTaskEnv('kept', async (_client, args) => {
    models.push(args.model);
    return NO_CREDIT;
  }, async ({ runAgentTaskJob, taskStore, billing }) => {
    await runAgentTaskJob(payload('task-pinned-kept-1', { model: 'gpt-4o', modelPinned: true }));
    const snapshot = taskStore.getTaskSnapshotForUser('task-pinned-kept-1', 'user-task-pinned-kept-1');
    assert.deepEqual(models, ['gpt-4o'], 'never another model');
    const finalText = snapshot.streamState.finalText;
    assert.match(finalText, /no pudo responder: su proveedor no tiene saldo ahora\./);
    assert.match(finalText, /No cambié de modelo/);
    assert.doesNotMatch(finalText, /problema temporal/);
    assert.doesNotMatch(finalText, /gpt-4o/, 'a display name or «El modelo elegido», never the raw id');
    assert.match(String(snapshot.streamState.stoppedReason), /^model_error/);
    assert.equal(billing.isOutOfCredit('OpenAI'), true, 'the «sin saldo» memo is still fed');
  });
});

test('a per-minute window of a picked model says how long to wait', async () => {
  await withTaskEnv('window', async () => ({
    finalAnswer: '',
    steps: [],
    stoppedReason: 'model_error: 429 Rate limit reached for requests',
    modelError: { status: 429, code: 'rate_limit_exceeded', message: '429 Rate limit reached for requests. Please try again in 12s.', reason: null },
  }), async ({ runAgentTaskJob, taskStore }) => {
    await runAgentTaskJob(payload('task-pinned-window-1', { model: 'gpt-4o', modelPinned: true }));
    const snapshot = taskStore.getTaskSnapshotForUser('task-pinned-window-1', 'user-task-pinned-window-1');
    assert.match(snapshot.streamState.finalText, /límite de solicitudes por minuto\. Espera 12 s/);
  });
});

test('internal callers without modelPinned keep the cross-provider ladder', async () => {
  const models = [];
  await withTaskEnv('ladder', async (_client, args) => {
    models.push(args.model);
    if (models.length === 1) return NO_CREDIT;
    return { finalAnswer: 'Respuesta recuperada por un proveedor alternativo.', steps: [], stoppedReason: 'completed' };
  }, async ({ runAgentTaskJob, taskStore }) => {
    const result = await runAgentTaskJob(payload('task-pinned-ladder-1', { model: 'gpt-4o' }));
    const snapshot = taskStore.getTaskSnapshotForUser('task-pinned-ladder-1', 'user-task-pinned-ladder-1');
    assert.equal(result.status, 'completed');
    assert.equal(models.length, 2);
    assert.equal(models[0], 'gpt-4o');
    assert.match(snapshot.streamState.finalText, /proveedor alternativo/);
  });
});

test('a pick the task runtime cannot drive ends with E_PROVIDER: no stand-in model, no ladder', async () => {
  const models = [];
  await withTaskEnv('undrivable', async (_client, args) => {
    models.push(args.model);
    return { finalAnswer: 'Respuesta de otro modelo.', steps: [], stoppedReason: 'completed' };
  }, async ({ runAgentTaskJob, taskStore }) => {
    const result = await runAgentTaskJob(payload('task-pinned-undrivable-1', { model: 'totally-unknown-model-x9', modelPinned: true }));
    const snapshot = taskStore.getTaskSnapshotForUser('task-pinned-undrivable-1', 'user-task-pinned-undrivable-1');
    assert.deepEqual(models, [], 'no model ran: neither a stand-in nor the ladder');
    assert.equal(result.status, 'failed');
    assert.match(snapshot.streamState.finalText, /no pudo responder: su conexión no está configurada\./);
    assert.match(snapshot.streamState.finalText, /No cambié de modelo/);
    assert.doesNotMatch(snapshot.streamState.finalText, /totally-unknown-model-x9/, 'never the raw id');
    assert.match(String(snapshot.streamState.stoppedReason), /^model_error: E_PROVIDER unsupported/);
  });
});

test('a picked provider without its key ends with E_PROVIDER instead of running on another provider', async () => {
  const models = [];
  await withTaskEnv('nokey', async (_client, args) => {
    models.push(args.model);
    return { finalAnswer: 'Respuesta de otro proveedor.', steps: [], stoppedReason: 'completed' };
  }, async ({ runAgentTaskJob, taskStore }) => {
    // No xAI key (withTaskEnv restores it); OpenAI, Gemini and Cerebras keys exist.
    delete process.env.XAI_API_KEY;
    const result = await runAgentTaskJob(payload('task-pinned-nokey-1', { model: 'grok-4.7', modelPinned: true }));
    const snapshot = taskStore.getTaskSnapshotForUser('task-pinned-nokey-1', 'user-task-pinned-nokey-1');
    assert.deepEqual(models, [], 'never gpt-4o-mini or any other stand-in');
    assert.equal(result.status, 'failed');
    assert.match(snapshot.streamState.finalText, /su conexión no está configurada\. No cambié de modelo/);
    assert.match(String(snapshot.streamState.stoppedReason), /^model_error: E_PROVIDER no_key/);
  });
});

test('internal callers (no pick) still get a stand-in for a model the runtime cannot drive', async () => {
  const models = [];
  await withTaskEnv('remapped', async (_client, args) => {
    models.push(args.model);
    return { finalAnswer: 'Respuesta del respaldo.', steps: [], stoppedReason: 'completed' };
  }, async ({ runAgentTaskJob }) => {
    const { normalizeAgentRuntimeModel } = require('../src/services/agents/agent-task-runner');
    assert.equal(normalizeAgentRuntimeModel('totally-unknown-model-x9').remapped, true);
    const result = await runAgentTaskJob(payload('task-pinned-remapped-1', { model: 'totally-unknown-model-x9' }));
    assert.equal(result.status, 'completed');
    assert.deepEqual(models, ['gpt-4o-mini']);
  });
});

test('the picked model resolves the task contract itself (its model and provider, pinned)', async () => {
  await withTaskEnv('contract', async () => ({ finalAnswer: 'Listo.', steps: [], stoppedReason: 'completed' }), async ({ runAgentTaskJob, resolverCalls }) => {
    await runAgentTaskJob(payload('task-pinned-contract-1', { model: 'gpt-4o', modelPinned: true }));
    assert.deepEqual(resolverCalls, [{ model: 'gpt-4o', provider: 'OpenAI', pinned: true }]);
    resolverCalls.length = 0;
    await runAgentTaskJob(payload('task-pinned-contract-2', { model: 'gpt-4o' }));
    assert.deepEqual(resolverCalls, [{ model: undefined, provider: undefined, pinned: undefined }], 'internal callers keep the resolver defaults');
  });
});

async function withAttachmentTaskEnv(label, reactRun, fn) {
  const restoreEnv = rememberEnv(['AGENT_TASK_ATTACHMENT_FASTPATH']);
  const prisma = require('../src/config/database');
  const aiService = require('../src/services/ai-service');
  const documentIntelligence = require('../src/services/document-intelligence');
  const originalFindMany = prisma.file.findMany;
  const originalFindFirst = prisma.file.findFirst;
  const originalAnalyzeFile = documentIntelligence.analyzeFile;
  const originalGetClient = aiService.getClient;
  const recoveryCalls = [];
  const fileRow = {
    id: `file-${label}`,
    userId: `user-task-${label}`,
    filename: 'informe.pdf',
    originalName: 'informe.pdf',
    mimeType: 'application/pdf',
    size: 4096,
    path: '/tmp/informe.pdf',
    extractedText: [
      'Informe trimestral de ventas de la región andina correspondiente al tercer trimestre.',
      'Las ventas totales alcanzaron 283000 dólares frente a una meta contratada de 270000 dólares.',
      'La diferencia positiva fue de 13000 dólares y la retención ponderada de clientes llegó a 92.8 por ciento.',
      'El equipo comercial atribuye el resultado a la renovación de contratos corporativos y a la apertura de dos oficinas nuevas.',
      'Para el próximo trimestre se proyecta un crecimiento moderado condicionado a la estabilidad cambiaria de la región.',
    ].join(' '),
    openaiFileId: null,
    documentAnalysis: null,
  };
  // Every DB read the attachment context makes is stubbed: with a real
  // database behind the un-stubbed retriever (CI's postgres) the fake file
  // id is «not found», the context becomes the «sin evidencia» note and the
  // thin-attachment guard ends the turn before the model is ever called.
  prisma.file.findMany = async () => [fileRow];
  prisma.file.findFirst = async () => fileRow;
  documentIntelligence.analyzeFile = async () => null;
  aiService.getClient = (provider) => ({
    chat: {
      completions: {
        create: async (body) => {
          recoveryCalls.push(`${provider}:${body.model}`);
          return { choices: [{ message: { content: 'Respuesta de OTRO modelo sobre el informe: ventas 283000 frente a 270000.' } }] };
        },
      },
    },
  });
  try {
    await withTaskEnv(label, reactRun, async (ctx) => {
      // Recovery ON (the path that used to answer with another model).
      process.env.AGENT_TASK_LLM_RECOVERY = '1';
      process.env.AGENT_TASK_ATTACHMENT_FASTPATH = '0';
      await fn({ ...ctx, recoveryCalls });
    });
  } finally {
    prisma.file.findMany = originalFindMany;
    prisma.file.findFirst = originalFindFirst;
    documentIntelligence.analyzeFile = originalAnalyzeFile;
    aiService.getClient = originalGetClient;
    restoreEnv();
  }
}

function attachmentPayload(taskId) {
  return payload(taskId, {
    model: 'gpt-4o',
    modelPinned: true,
    goal: '¿Cuáles son las ventas totales y la meta contratada según el informe adjunto?',
    displayGoal: '¿Cuáles son las ventas totales y la meta contratada según el informe adjunto?',
    files: [`file-${taskId.replace(/^task-/, '')}`],
    fileMetadata: [{ id: `file-${taskId.replace(/^task-/, '')}`, name: 'informe.pdf', mimeType: 'application/pdf' }],
  });
}

test('a picked model that fails on a turn WITH an attachment: no recovery pass answers with another model (429 and unknown cause)', async () => {
  const cases = [
    {
      label: 'att-429',
      result: {
        finalAnswer: 'Hubo un problema temporal con el modelo y no pude completar la respuesta. Por favor vuelve a intentarlo.',
        steps: [],
        stoppedReason: 'model_error: 429 Rate limit reached for requests',
        modelError: { status: 429, code: 'rate_limit_exceeded', message: '429 Rate limit reached for requests. Please try again in 12s.', reason: null },
      },
      expect: /no pudo responder: su proveedor alcanzó el límite de solicitudes por minuto\. Espera 12 s/,
    },
    {
      label: 'att-400',
      result: {
        finalAnswer: 'Hubo un problema temporal con el modelo y no pude completar la respuesta. Por favor vuelve a intentarlo; si el problema persiste, reformula la solicitud.',
        steps: [],
        stoppedReason: 'model_error: 400 Invalid schema for function',
        modelError: { status: 400, code: null, message: '400 Invalid schema for function', reason: null },
      },
      expect: /no pudo responder\. No cambié de modelo; elige otro en el selector o inténtalo más tarde\./,
    },
  ];
  for (const { label, result, expect } of cases) {
    const models = [];
    await withAttachmentTaskEnv(label, async (_client, args) => {
      models.push(args.model);
      return result;
    }, async ({ runAgentTaskJob, taskStore, recoveryCalls }) => {
      const taskId = `task-${label}`;
      await runAgentTaskJob(attachmentPayload(taskId));
      const snapshot = taskStore.getTaskSnapshotForUser(taskId, `user-${taskId}`);
      assert.deepEqual(models, ['gpt-4o'], `${label}: the picked model only`);
      assert.deepEqual(recoveryCalls, [], `${label}: no second model is called`);
      const finalText = snapshot.streamState.finalText;
      assert.match(finalText, expect, label);
      assert.doesNotMatch(finalText, /OTRO modelo|problema temporal|gpt-4o/, label);
      assert.notEqual(snapshot.streamState.stoppedReason, 'attachment_empty_response_recovery', label);
      assert.match(String(snapshot.streamState.stoppedReason), /^model_error/, label);
    });
  }
});

test('«Reintentar» on a pinned task that failed keeps the pick: the snapshot remembers modelPinned', async () => {
  const models = [];
  await withTaskEnv('retry', async (_client, args) => {
    models.push(args.model);
    return NO_CREDIT;
  }, async ({ runAgentTaskJob, taskStore }) => {
    const taskId = 'task-pinned-retry-1';
    const userId = `user-${taskId}`;
    await runAgentTaskJob(payload(taskId, { model: 'gpt-4o', modelPinned: true }));
    const failed = taskStore.getTaskSnapshotForUser(taskId, userId);
    assert.equal(failed.modelPinned, true, 'the durable snapshot keeps the pin');
    // The payload POST /task/:id/retry and the boot resume rebuild from it.
    await runAgentTaskJob(payload(taskId, {
      model: failed.model,
      modelPinned: failed.modelPinned === true,
      retryOf: taskId,
    }));
    assert.deepEqual(models, ['gpt-4o', 'gpt-4o'], 'the retry never calls a second model');
    const after = taskStore.getTaskSnapshotForUser(taskId, userId);
    assert.match(after.streamState.finalText, /no pudo responder: su proveedor no tiene saldo ahora\./);
    assert.doesNotMatch(JSON.stringify(after.events || []), /Modelo de respaldo activado/);
  });
});

// These two tests invoke the runner directly, without a queue adapter to
// reserve and claim a shared delivery. Use the local store explicitly even
// on CI hosts with Redis. The worker-delivery fixture covers both adapters.
function useLocalDelivery(t) {
  const restore = rememberEnv(['REDIS_URL']);
  t.after(restore);
  delete process.env.REDIS_URL;
}

test('the native task runner can resume a saved read after a provider failure without repeating it', async t => {
  useLocalDelivery(t);
  const { taskRetry, claimRetry } = require('../src/services/agents/agent-task-retry');
  const userId = 'owner', chatId = 'chat-1', taskId = 'qa-retry-task', prompt = 'Consulta la guía de ejemplo';
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-retry-store-'));
  t.after(() => fs.rmSync(storeDir, { recursive: true, force: true }));
  await withReadRetry({ storeDir, userId, chatId, taskId, prompt }, async ({ run, taskStore, stats }) => {
    assert.equal(taskStore.getTaskStoreDir(), storeDir);
    assert.equal(stats().requests, 2);
    const failed = taskStore.getTaskSnapshotForUser(taskId, userId);
    const cp = failed.runnerCheckpoint;
    // Keep the internal execution plan once on the durable task. Replaying a
    // stream must not multiply it per attempt or expose raw transport IDs.
    const checkMetas = (snapshot, count) => {
      assert.equal(snapshot.model, 'gpt-4o');
      assert.ok(snapshot.agenticOperatingCore?.validation);
      const metas = snapshot.events.filter(evt => evt.type === 'meta');
      assert.equal(metas.length, count);
      assert.equal(metas.at(-1).agenticOperatingCore?.core_id, snapshot.agenticOperatingCore.core_id);
      // A second attempt can get a new plan ID. Its receipt must not
      // rewrite the identity recorded before the interruption.
      assert.deepEqual(metas[0], failed.events.find(evt => evt.type === 'meta'));
      for (const evt of metas) {
        const bytes = Buffer.byteLength(JSON.stringify(evt));
        assert.ok(bytes <= 32768, 'unbounded meta event of ' + bytes + ' bytes');
        assert.equal(evt.taskId, taskId);
        assert.equal(evt.goal, prompt);
        assert.ok(evt.tools.includes('web_search'));
        assert.ok(evt.seq > 0 && evt.id && evt.ts);
        assert.equal(evt.runtimeProvider, undefined);
        assert.equal(evt.runtimeModel, undefined);
        assert.notEqual(evt.model, snapshot.model);
        assert.equal(evt.taskContract, undefined);
        assert.ok(evt.agenticOperatingCore?.core_id);
        assert.equal(evt.executionProfile?.version, snapshot.executionProfile.version);
      }
    };
    checkMetas(failed, 1);
    const searchEvents = failed.events.filter(evt => ['tool_call', 'tool_output'].includes(evt.type));
    const offer = taskRetry(failed);
    // Partial progress, a late step or an unrelated tool must never
    // stand in for the confirmed search receipt.
    const change = (record, patch) => failed.events.map(evt => evt === record ? { ...evt, ...patch } : evt);
    for (const events of [
      failed.events.filter(evt => evt !== searchEvents[0]),
      failed.events.filter(evt => evt !== searchEvents[2]),
      change(searchEvents[2], { stepId: 'unrelated' }),
      change(searchEvents[2], { ok: false }),
      change(searchEvents[0], { tool: 'write_file' }),
      change(searchEvents[2], { ts: new Date(Date.parse(cp.savedAt) + 1).toISOString() }),
    ]) assert.equal(taskRetry({ ...failed, events }).allowed, false);
    assert.equal(taskRetry({ ...failed, runnerCheckpoint: { ...cp, toolUsageMap: { web_search: 0 } } }).allowed, false);
    const retry = claimRetry(failed, offer.attemptId);
    assert.equal(retry.allowed, true);
    try {
      taskStore.updateTaskSnapshot(taskId, userId, { retryPending: true }, { ifCurrent: failed });
      await run({ id: retry.jobId, data: payload(taskId, {
        user: { id: userId }, chatId, goal: prompt, displayGoal: prompt, model: failed.model, modelPinned: failed.modelPinned,
        retryOf: taskId, manualRetry: true, resumeCheckpoint: cp,
      }) });
    } finally {
      retry.release();
    }
    const saved = taskStore.getTaskSnapshotForUser(taskId, userId);
    const { reads, requests, results, rows } = stats();
    assert.equal(saved.status, 'completed', JSON.stringify(results));
    assert.equal(saved.runnerCheckpoint, null);
    checkMetas(saved, 2);
    assert.equal(reads, 1);
    assert.equal(requests, 3);
    assert.deepEqual(rows.map(row => row.role), ['USER', 'ASSISTANT']);
    assert.equal(rows[0].content, prompt);
    assert.match(rows[1].content, /La guía identifica la referencia azul/);
  });
  assert.ok(fs.existsSync(path.join(storeDir, taskId + '.json')), 'the caller still owns the supplied store');
});

test('interleaved step receipts preserve search sources, identity and terminal status', () => {
  const { INTERNAL } = require('../src/routes/agent-task');
  const first = { type: 'step_start', id: 's1', label: 'Preparando respuesta final' };
  const call = stepId => ({ type: 'tool_call', tool: 'web_search', stepId, preview: 'private query' });
  const output = stepId => ({
    type: 'tool_output', tool: 'web_search', stepId, ok: true, resultCount: 1, preview: 'private detail',
    sources: [{ title: stepId, url: 'https://example.org/' + stepId, diagnostic: 'private' }],
  });
  for (const label of ['Sintetizando evidencia', 'Preparando respuesta final']) {
    const second = { type: 'step_start', id: 's2', label };
    for (const merged of [true, false]) {
      let state = INTERNAL.initialAgentState();
      const send = evt => { state = INTERNAL.reduceAgentState(state, evt); };
      send(first);
      if (!merged) send(call('s1'));
      send(second);
      if (merged) send(call('s1'));
      send(call('s2'));
      send(second);
      assert.equal(state.steps.length, merged ? 1 : 2);
      assert.equal(state.steps[0].id, 's1');
      if (merged) assert.equal(state.steps[0].activeStepId, 's2');
      send({ ...output('s2'), partial: true });
      send(output('s1'));
      send({ type: 'step_done', id: 's1', ok: true });
      assert.equal(state.steps.at(-1).status, 'running');
      send(output('s2'));
      send({ type: 'step_done', id: 's2', ok: true });
      send({ type: 'step.updated', id: 's2', label: 'late update' });
      send(second);
      send({ type: 'step_done', id: 's2', ok: false });
      assert.ok(state.steps.every(row => row.status === 'done'));
      const saved = INTERNAL.toSerializableAgentState(state);
      const calls = saved.steps.flatMap(row => row.toolCalls.map(item => [item.stepId || row.id, item.output]));
      assert.equal(calls.length, 2);
      for (const [id, result] of calls) {
        assert.equal(result.resultCount, 1);
        assert.deepEqual(result.sources, [{ title: id, url: 'https://example.org/' + id }]);
      }
      assert.doesNotMatch(JSON.stringify(saved), /private|late update/);
    }
  }
});

test('a manual worker starting before the producer ack resets the old terminal and keeps the attempt identity', async () => {
  await withTaskEnv('early-retry', async () => ({
    finalAnswer: 'Resultado del segundo intento.', steps: [], stoppedReason: 'finalized',
  }), async ({ runAgentTaskJob, taskStore }) => {
    const taskId = 'early-retry-task';
    const input = payload(taskId, { retryOf: taskId, manualRetry: true, model: 'gpt-4o', modelPinned: true });
    taskStore.writeTaskSnapshot({
      taskId, userId: input.user.id, jobId: 'first', status: 'cancelled', retryPending: true,
      streamState: { done: true, errorCode: 'E_CANCELLED', error: 'Stopped' },
      events: [{ type: 'error', code: 'E_CANCELLED', seq: 1 }], lastEventSeq: 1,
    });
    // The Temporal activity supplies an id but no BullMQ progress callback.
    await runAgentTaskJob(input, { id: 'second', attemptsMade: 0, data: input });
    const row = taskStore.getTaskSnapshotForUser(taskId, input.user.id);
    assert.equal(row.jobId, 'second');
    assert.equal(row.status, 'completed');
    assert.equal(row.retryPending, false);
    assert.equal(row.streamState.errorCode, undefined);
    assert.equal(row.streamState.finalText, 'Resultado del segundo intento.');
    assert.equal(row.events.filter(event => event.type === 'repair_attempt' && event.status === 'queued').length, 1);
    const replay = require('../src/services/agents/agent-task-event-resume').buildTaskEventsResumePayload(row, { after: 1 });
    assert.equal(replay.ackedTerminal, false);
    assert.equal(replay.lastError, null);
  });
});

test('boot accepts the native read boundary and the runner consumes it without a second search', async t => {
  useLocalDelivery(t);
  const { interrupt } = require('./helpers/boot-checkpoint.cjs');
  const { resumeCheckpointedTasks } = require('../src/services/agents/agent-task-boot-recovery');
  const userId = 'owner', chatId = 'chat-boot', taskId = 'native-boot', prompt = 'Consulta la guía de ejemplo';
  await withReadRetry({ userId, chatId, taskId, prompt }, async ({ taskStore, stats }) => {
    // Reconstruct a process interruption at the native saved step, before
    // the fixture's scripted provider failure. Keep the real tool receipts,
    // loop trace and message IDs, with a synthetic running history at boot.
    const failed = taskStore.readTaskSnapshot(taskId);
    const boundary = failed.events.findLastIndex(e => e.type === 'checkpoint' && e.status === 'saved');
    assert.ok(boundary > 0);
    const events = failed.events.slice(0, boundary + 1);
    const task = {
      ...failed, events, lastEventSeq: events.at(-1).seq, status: 'running', failedAt: null, stats: null,
      terminalMetricRecorded: false, terminalMetricStatus: null, updatedAt: failed.runnerCheckpoint.savedAt,
      streamState: { done: false, steps: failed.streamState.steps, meta: failed.streamState.meta },
    };
    const jobs = [];
    const result = await resumeCheckpointedTasks({
      taskStore, ...interrupt(taskStore, task),
      enqueue: async (data, { jobId }) => { jobs.push({ data, id: jobId }); return { id: jobId }; },
    });
    assert.equal(result.resumed, 1);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].data.bootResume, true);
    assert.equal(jobs[0].data.manualRetry, undefined);
    assert.equal(jobs[0].data.modelPinned, true);
    const { runAgentTaskJob } = require('../src/services/agents/agent-task-runner');
    await runAgentTaskJob(jobs[0].data, jobs[0]);
    assert.equal(taskStore.readTaskSnapshot(taskId).status, 'completed');
    assert.equal(stats().reads, 1);
    assert.equal(stats().requests, 3);
    assert.deepEqual(stats().rows.map(row => row.role), ['USER', 'ASSISTANT']);
    assert.match(stats().rows[1].content, /referencia azul/);
  });
});

test('a fresh or retry run uses only its explicitly supplied checkpoint, never one from a late disk read', async () => {
  const { interruptedRead } = require('./helpers/boot-checkpoint.cjs');
  const supplied = interruptedRead('confirmed').runnerCheckpoint;
  const unrelated = { ...supplied, savedAt: '2025-01-01T00:00:00.000Z' };
  const received = [];
  await withTaskEnv('resume-binding', async (_client, args) => {
    received.push(args.resumeCheckpoint);
    return { finalAnswer: 'Respuesta ficticia.', steps: [], stoppedReason: 'finalized' };
  }, async ({ runAgentTaskJob, taskStore }) => {
    const get = taskStore.getTaskSnapshotForUser;
    // Another process publishes old progress after the current worker
    // entered its running state. It cannot authorize this run to resume.
    taskStore.getTaskSnapshotForUser = (...args) => {
      const snapshot = get(...args);
      return snapshot?.status === 'running' ? { ...snapshot, runnerCheckpoint: unrelated } : snapshot;
    };
    try {
      for (const retry of [false, true]) {
        for (const explicit of [false, true]) {
          const taskId = 'binding-' + retry + '-' + explicit;
          const input = payload(taskId, {
            model: 'gpt-4o', modelPinned: true,
            ...(retry ? { retryOf: taskId, manualRetry: true } : {}),
            ...(explicit ? { resumeCheckpoint: supplied } : {}),
          });
          await runAgentTaskJob(input, retry ? { id: 'replacement', data: input } : null);
          assert.deepEqual(received.at(-1), explicit ? supplied : null, taskId);
        }
      }
      assert.equal(received.length, 4);
    } finally {
      taskStore.getTaskSnapshotForUser = get;
    }
  });
});

test('boot resume re-enqueues a pinned task with modelPinned (and an unpinned one without)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'siragpt-pinned-boot-'));
  const restoreEnv = rememberEnv(['AGENT_TASK_STORE_DIR']);
  process.env.AGENT_TASK_STORE_DIR = dir;
  delete require.cache[require.resolve('../src/services/agents/task-store')];
  delete require.cache[require.resolve('../src/services/agents/agent-task-boot-recovery')];
  try {
    const taskStore = require('../src/services/agents/task-store');
    const bootRecovery = require('../src/services/agents/agent-task-boot-recovery');
    const { interruptedRead, interrupt } = require('./helpers/boot-checkpoint.cjs');
    const fixture = interrupt(taskStore,
      interruptedRead('boot-pinned', { model: 'grok-4.7', modelPinned: true }),
      interruptedRead('boot-free'));
    assert.equal(taskStore.readTaskSnapshot('boot-pinned').modelPinned, true);
    assert.equal(taskStore.readTaskSnapshot('boot-free').modelPinned, false);
    const enqueued = [];
    await bootRecovery.resumeCheckpointedTasks({
      env: { REDIS_URL: 'redis://x' },
      taskStore,
      ...fixture,
      enqueue: async (job, opts) => { enqueued.push(job); return { id: opts.jobId }; },
    });
    const byId = Object.fromEntries(enqueued.map((job) => [job.taskId, job]));
    assert.equal(byId['boot-pinned'].modelPinned, true);
    assert.equal(byId['boot-free'].modelPinned, false);
  } finally {
    delete require.cache[require.resolve('../src/services/agents/task-store')];
    delete require.cache[require.resolve('../src/services/agents/agent-task-boot-recovery')];
    fs.rmSync(dir, { recursive: true, force: true });
    restoreEnv();
  }
});

test('image vision: a picked vision model is the only runtime; its error is kept for the exact cause', async () => {
  const { answerImageTurnWithVision } = require('../src/services/image-attachment-vision');
  const env = { GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o', XAI_API_KEY: 'x' };
  const tmp = path.join(os.tmpdir(), `pinned-vision-${process.pid}.png`);
  fs.writeFileSync(tmp, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const imageFiles = [{ path: tmp, mimeType: 'image/png', originalName: 'foto.png' }];
  const calls = [];
  const getClient = (provider) => ({
    chat: {
      completions: {
        create: async (req) => {
          calls.push(`${provider}:${req.model}`);
          if (provider === 'xAI') throw Object.assign(new Error('Your team has used all available credits.'), { status: 403 });
          return { choices: [{ message: { content: `respuesta de ${provider}` } }] };
        },
      },
    },
  });
  const prepareImage = async () => ({ type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } });
  try {
    const pinned = await answerImageTurnWithVision({
      prompt: 'qué dice', imageFiles, provider: 'xAI', model: 'grok-4.7', env, getClient, prepareImage, pinned: true, logger: null,
    });
    assert.deepEqual(calls, ['xAI:grok-4.7'], 'never another vision model');
    assert.equal(pinned.text, '');
    assert.equal(pinned.pickedOnly, true);
    assert.equal(pinned.error.status, 403);

    calls.length = 0;
    const free = await answerImageTurnWithVision({
      prompt: 'qué dice', imageFiles, provider: 'xAI', model: 'grok-4.7', env, getClient, prepareImage, logger: null,
    });
    assert.equal(calls[0], 'xAI:grok-4.7');
    assert.ok(calls.length > 1, 'an unpinned turn still walks the vision runtimes');
    assert.equal(free.pickedOnly, false);
    assert.match(free.text, /^respuesta de /);

    // A text-only pick cannot see: the vision runtimes answer even when pinned.
    calls.length = 0;
    const textOnly = await answerImageTurnWithVision({
      prompt: 'qué dice', imageFiles, provider: 'DeepSeek', model: 'deepseek-v4-flash', env, getClient, prepareImage, pinned: true, logger: null,
    });
    assert.equal(textOnly.pickedOnly, false);
    assert.ok(textOnly.text);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
});

test('/agentes image-only turn with a picked vision model: no other model, the exact cause in Spanish', async () => {
  const restore = rememberEnv(['AGENT_TASK_ATTACHMENT_FASTPATH', 'XAI_API_KEY']);
  // The runner really runs Grok (an xAI key), so the pick is not remapped.
  process.env.XAI_API_KEY = 'test-xai-key';
  const prisma = require('../src/config/database');
  const aiService = require('../src/services/ai-service');
  const originalFindMany = prisma.file.findMany;
  const originalVision = aiService.answerImagesWithVision;
  const visionOpts = [];
  prisma.file.findMany = async () => [{
    id: 'file-img-1', userId: 'user-task-pinned-img-1', filename: 'foto.png', originalName: 'foto.png',
    mimeType: 'image/png', size: 2048, path: '/tmp/foto.png', extractedText: '', openaiFileId: null, documentAnalysis: null,
  }];
  aiService.answerImagesWithVision = async (_rows, _goal, opts) => {
    visionOpts.push(opts);
    return {
      text: '', provider: 'xAI', model: 'grok-4.7', attempts: [{ ok: false }], pickedOnly: true,
      error: Object.assign(new Error('402 Payment Required'), { status: 402 }),
    };
  };
  try {
    await withTaskEnv('img', async () => { throw new Error('the loop never runs for an image-only turn'); }, async ({ runAgentTaskJob, taskStore }) => {
      const taskId = 'task-pinned-img-1';
      await runAgentTaskJob(payload(taskId, {
        model: 'grok-4.7',
        modelPinned: true,
        goal: '¿Qué dice esta foto?',
        displayGoal: '¿Qué dice esta foto?',
        files: ['file-img-1'],
        fileMetadata: [{ id: 'file-img-1', name: 'foto.png', mimeType: 'image/png' }],
      }));
      assert.equal(visionOpts.length, 1);
      assert.equal(visionOpts[0].pinned, true, 'the runner asks for the picked model only');
      assert.equal(visionOpts[0].detailed, true);
      const snapshot = taskStore.getTaskSnapshotForUser(taskId, `user-${taskId}`);
      assert.match(snapshot.streamState.finalText, /no pudo responder: su proveedor no tiene saldo ahora\. No cambié de modelo/);
      assert.doesNotMatch(snapshot.streamState.finalText, /grok-4\.7/);
    });
  } finally {
    prisma.file.findMany = originalFindMany;
    aiService.answerImagesWithVision = originalVision;
    restore();
  }
});

test('the /agentes task routes set modelPinned from the composer\'s model', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'agent-task.js'), 'utf8');
  const matches = source.match(/modelPinned: isUserPickedModel\(req\.body\.model\),/g) || [];
  assert.equal(matches.length, 3, 'queued payload, local snapshot and local payload');
  assert.match(source, /modelPinned: payload\.modelPinned === true,/, 'the queued snapshot');
  assert.match(source, /function isUserPickedModel\(value\) \{\s*return typeof value === 'string' && value\.trim\(\)\.length > 0;/);
  // The durable snapshot remembers the pin, and «Reintentar» carries it.
  const retry = source.slice(source.indexOf("router.post('/task/:taskId/retry'"));
  assert.match(retry.slice(0, 3000), /modelPinned: snapshot\.modelPinned === true,/);
  assert.match(source, /modelPinned: existingSnapshot\?\.modelPinned === true \|\| modelPinned === true,/);
  const runner = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'agents', 'agent-task-runner.js'), 'utf8');
  assert.match(runner, /const pickedModelKept = modelPinned === true && runtimeModelProfile\.remapped !== true;/);
  assert.match(runner, /if \(modelFailed && agentModelFailoverEnabled\(\) && !pickedModelKept\)/);
});
