'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const ROOT = path.resolve(__dirname, '..');
const source = path.join(ROOT, 'src/services/agents/agent-task-runner.js');
const ARTIFACT = { id: 'abcde01234567890', filename: 'qa.csv', format: 'csv', mime: 'text/csv', sizeBytes: 30, downloadUrl: '/api/agent/artifact/abcde01234567890' };
const OLD = { ...ARTIFACT, id: '1111101234567890' };
const QUEUED_AT = '2026-10-03T10:00:00.000Z';

async function workerFixture(t, { deterministic = false, failImport = false, blockImport = false, historyFailure = false, blockMessagePersist = false, failMessagePersist = false, editDuringRun = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-workspace-runner-'));
  const keys = ['NODE_ENV', 'OPENAI_API_KEY', 'AGENT_TASK_STORE_DIR', 'AGENT_TASK_AGENT_RUNNER', 'AGENT_TASK_MODEL_FAILOVER', 'AGENT_TASK_LLM_RECOVERY', 'ENTERPRISE_EXECUTION_STORE_DIR'];
  const oldEnv = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  Object.assign(process.env, { NODE_ENV: 'test', OPENAI_API_KEY: 'test-openai-key', AGENT_TASK_STORE_DIR: dir, ENTERPRISE_EXECUTION_STORE_DIR: path.join(dir, 'graphs'), AGENT_TASK_AGENT_RUNNER: '1', AGENT_TASK_MODEL_FAILOVER: '0', AGENT_TASK_LLM_RECOVERY: '0' });
  const imports = [], events = [], captures = [], savedMessages = [], attemptedMessages = [];
  let messageEntered, releaseMessage;
  const persisting = new Promise(resolve => { messageEntered = resolve; });
  const messageWaiting = new Promise(resolve => { releaseMessage = resolve; });
  const saveMessage = async ({ data, where }) => {
    attemptedMessages.push(data);
    if (['completed', 'failed'].includes(data.metadata?.status)) {
      messageEntered();
      if (blockMessagePersist) await messageWaiting;
      if (failMessagePersist) throw new Error('Bearer private-persistence-token');
    }
    savedMessages.push(data);
    return { id: where?.id || data.id };
  };
  let entered, release;
  const importing = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  const prisma = {
    chat: { findFirst: async () => ({ id: 'chat-a', userId: 'user-a', title: 'Synthetic', coworkWorkspaceId: 'workspace-a' }) },
    message: {
      create: saveMessage, update: saveMessage,
      findMany: async () => savedMessages.filter(message => message.role),
      findFirst: async () => null,
    },
  };
  const persistence = { upsertAgentTask: async () => null, appendAgentTaskEvent: async () => null, persistGeneratedArtifact: async () => null };
  const editPrompt = () => {
    if (editDuringRun) savedMessages.find(m => m.role === 'USER').content = 'Otra pregunta';
  };
  const originalLoad = Module._load;
  const intercept = function(request, parent) {
    if (request === '../../config/database' && parent?.filename === source) return prisma;
    if (request === './task-conversation-history') return { loadTaskConversationHistory: async (_db, args) => { captures.push(args); if (historyFailure) { const error = new Error('No pude recuperar el contexto de esta conversación. Reintenta antes de generar el archivo.'); error.code = 'E_HISTORY_UNAVAILABLE'; throw error; } return { conversation: [{ role: 'user', content: 'id,units\n1,7' }], context: '' }; } };
    if (request === '../cowork/workspace-store') return {
      ensureWorkspaceForChat: async (_db, args) => { assert.equal(args.userId, 'user-a'); assert.equal(args.chatId, 'chat-a'); return { id: 'workspace-a' }; },
      importAgentArtifact: async (_db, args) => {
        imports.push(args); entered(); if (blockImport) await waiting;
        if (failImport) throw new Error('Bearer private-token Cookie private-cookie');
        return { id: 'file-a', path: 'deliverables/qa.csv', currentVersion: 1, mime: 'text/csv', size: 30, artifactId: args.artifactId };
      },
    };
    if (request.endsWith('/agent-task-persistence')) return persistence;
    if (request === './task-contract-resolver' && parent?.filename === source) return { resolveTaskContract: async ({ fallback }) => ({ contract: fallback(), source: 'test-fallback' }) };
    if (request === './auto-document-delivery' && parent?.filename === source) return { generateAutoDocument: async () => { throw new Error('unexpected generic generation'); } };
    if (request === '../source-preserving-document-edit' && parent?.filename === source) return { isSourcePreservingEditRequest: () => false, tryGenerateSourcePreservingDocumentEdit: async () => null };
    if (request === '../agent-runner' && parent?.filename === source) {
      const actual = originalLoad.apply(this, arguments);
      return { ...actual, shouldRunAgentRunner: () => deterministic, hasConversationArtifacts: async () => false,
        executeAgentRunnerTurn: async ({ onEvent }) => { editPrompt(); onEvent({ type: 'file_artifact', artifact: ARTIFACT }); return { ok: true, artifacts: [ARTIFACT], summary: 'Archivo listo.', steps: [], stoppedReason: 'agent_runner' }; } };
    }
    if (request === '../react-agent' && parent?.filename === source) return { run: async (_client, args) => {
      editPrompt();
      captures.push({ extraSystem: args.extraSystem, conversation: args.conversation });
      args.ctx.onEvent({ type: 'file_artifact', artifact: OLD });
      args.ctx.onEvent({ type: 'file_artifact', artifact: ARTIFACT });
      return { finalAnswer: 'Guardado en el workspace.', steps: [], stoppedReason: 'finalized' };
    } };
    return originalLoad.apply(this, arguments);
  };
  Module._load = intercept;
  for (const target of [source, path.join(ROOT, 'src/services/agents/task-store.js'), path.join(ROOT, 'src/services/agents/agent-task-workspace-delivery.js')]) delete require.cache[target];
  t.after(() => {
    Module._load = originalLoad;
    for (const key of keys) oldEnv[key] === undefined ? delete process.env[key] : process.env[key] = oldEnv[key];
    fs.rmSync(dir, { recursive: true, force: true });
    delete require.cache[source];
  });
  const { runAgentTaskJob } = require(source);
  const taskStore = require(path.join(ROOT, 'src/services/agents/task-store.js'));
  const append = taskStore.appendTaskEvent;
  taskStore.appendTaskEvent = (task, event, ...args) => { events.push(event); return append(task, event, ...args); };
  t.after(() => { taskStore.appendTaskEvent = append; });
  const run = (overrides = {}) => runAgentTaskJob({ taskId: deterministic ? 'deterministic-delivery' : 'loop-delivery', createdAt: QUEUED_AT, user: { id: 'user-a' },
    goal: 'Crea un único archivo CSV descargable llamado qa.csv con los registros y guarda el archivo en el workspace.',
    displayGoal: 'Crea un único archivo CSV descargable llamado qa.csv con los registros y guarda el archivo en el workspace.',
    files: [], chatId: 'chat-a', model: 'gpt-4o', documentPolicy: { mode: 'doc_required', format: 'csv', autoGenerate: true }, maxSteps: 4, maxRuntimeMs: 60000, ...overrides });
  return { run, imports, events, importing, release, captures, persisting, releaseMessage, savedMessages, attemptedMessages, snapshot: () => taskStore.getTaskSnapshotForUser(deterministic ? 'deterministic-delivery' : 'loop-delivery', 'user-a') };
}

test('duplicate dispatches respect scope and keep a completed answer, file and terminal receipt intact', async t => {
  const f = await workerFixture(t, { blockImport: true });
  const first = f.run();
  try {
    assert.equal(await Promise.race([f.importing.then(() => 'import'), first.then(() => 'done')]), 'import');
    assert.equal(f.run(), first);
    for (const changes of [{ user: { id: 'other' } }, { chatId: 'other' }, { displayGoal: 'Otro encargo' }, { files: ['new'] }]) {
      await assert.rejects(f.run(changes), { code: 'E_TASK_CONTEXT_CHANGED' });
    }
  } finally {
    f.release();
    await first;
  }
  const before = f.snapshot();
  assert.equal(before.status, 'completed');
  assert.equal((await f.run()).status, 'completed');
  for (const changes of [{ user: { id: 'other' } }, { chatId: 'other' }, { displayGoal: 'Otro encargo' },
    { files: ['new'] }, { userMessageId: 'other' }, { assistantMessageId: 'other' }]) {
    await assert.rejects(f.run(changes), { code: 'E_TASK_CONTEXT_CHANGED' });
  }
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.events.filter(event => event.type === 'done').length, 1);
  assert.equal(f.imports.length, 1);
  assert.equal(f.savedMessages.length, 3);
});

for (const deterministic of [false, true]) test(`the ${deterministic ? 'deterministic' : 'loop'} worker awaits workspace delivery before done`, async t => {
  const f = await workerFixture(t, { deterministic, blockImport: true });
  const running = f.run();
  // If no delivery starts the worker finishes; race proves the missing hook
  // without a longer test timeout or a fake successful import.
  const phase = await Promise.race([f.importing.then(() => 'import'), running.then(() => 'done')]);
  assert.equal(phase, 'import');
  assert.equal(f.events.some(e => e.type === 'done'), false);
  assert.equal(f.events.some(e => e.type === 'error'), false, 'finally must not close a task while delivery is pending');
  f.release();
  assert.equal((await running).status, 'completed');
  assert.equal(f.snapshot().status, 'completed');
  assert.equal(f.snapshot().streamState.error, undefined);
  assert.deepEqual(f.imports.map(item => item.artifactId), [ARTIFACT.id]);
  assert.equal(f.imports[0].workspaceId, 'workspace-a');
  assert.ok(f.events.some(e => e.type === 'cowork_file_changed'));
  if (!deterministic) {
    assert.deepEqual(f.captures[0], { userId: 'user-a', chatId: 'chat-a', taskId: 'loop-delivery', before: QUEUED_AT, model: f.captures[0].model });
    assert.equal(f.snapshot().createdAt, QUEUED_AT);
    assert.deepEqual(f.captures[1].conversation, [{ role: 'user', content: 'id,units\n1,7' }]);
  }
});

test('workspace failure keeps the download but closes the worker as failed with a safe explanation', async t => {
  const f = await workerFixture(t, { failImport: true });
  assert.equal((await f.run()).status, 'failed');
  const done = f.events.find(e => e.type === 'done');
  assert.equal(done.stoppedReason, 'control_plane_error:workspace_delivery_failed');
  const answer = f.events.filter(e => e.type === 'final_text').at(-1).markdown;
  assert.match(answer, /no pude guardarlo/i);
  assert.doesNotMatch(answer, /Guardado en el workspace|private-token|private-cookie/);
  assert.ok(f.events.some(e => e.type === 'file_artifact' && e.artifact.id === ARTIFACT.id));
});


test('missing conversation history fails before the model can substitute invented source records', async t => {
  const f = await workerFixture(t, { historyFailure: true });
  await assert.rejects(f.run(), { code: 'E_HISTORY_UNAVAILABLE' });
  assert.equal(f.captures.some(item => Object.hasOwn(item, 'extraSystem')), false);
  assert.equal(f.imports.length, 0);
  assert.equal(f.events.some(e => e.type === 'done' || e.type === 'file_artifact'), false);
  const error = f.events.find(e => e.type === 'error');
  assert.equal(error.code, 'E_HISTORY_UNAVAILABLE');
  assert.match(error.message, /recuperar el contexto/);
});

for (const deterministic of [false, true]) {
  test(`the ${deterministic ? 'deterministic' : 'loop'} worker refuses to import after the question changes`, async t => {
    const f = await workerFixture(t, { deterministic, editDuringRun: true });
    await assert.rejects(f.run(), { code: 'E_TASK_CONTEXT_CHANGED' });
    assert.equal(f.imports.length, 0);
    assert.equal(f.snapshot().status, 'error');
    assert.equal(f.events.some(event => ['done', 'final_text'].includes(event.type)), false);
    assert.equal(f.events.find(event => event.type === 'error').code, 'E_TASK_CONTEXT_CHANGED');
  });

  test(`the ${deterministic ? 'deterministic' : 'loop'} worker persists conversation history before exposing completion`, async t => {
    const f = await workerFixture(t, { deterministic, blockMessagePersist: true });
    const running = f.run();
    try {
      const phase = await Promise.race([f.persisting.then(() => 'persist'), running.then(() => 'done')]);
      assert.equal(phase, 'persist');
      assert.equal(f.snapshot().status, 'running', 'polling must not unlock a follow-up against stale history');
      assert.equal(f.snapshot().streamState.done, false);
      assert.ok(!f.snapshot().streamState.finalText, 'waiting for a SQL receipt is not a deliverable');
      assert.equal(f.events.some(event => event.type === 'final_text'), false);
      assert.equal(f.events.some(event => event.type === 'done'), false, 'SSE replay must not complete before commit');
      assert.equal(f.savedMessages.some(message => message.metadata?.status === 'completed'), false);
    } finally {
      f.releaseMessage();
      await running;
    }
    assert.equal(f.snapshot().status, 'completed');
    assert.equal(f.snapshot().streamState.done, true);
    const message = f.savedMessages.find(item => item.metadata?.status === 'completed');
    assert.match(message.content, /"done":true/);
    assert.match(message.content, /"percent":100/);
    assert.match(message.content, /qa.csv/);
    const [question, placeholder] = f.savedMessages;
    assert.equal(question.role, 'USER');
    assert.equal(placeholder.role, 'ASSISTANT');
    assert.match(placeholder.id, /^c[a-z0-9]{24}$/);
    assert.equal(f.snapshot().userMessageId, question.id);
    assert.equal(f.snapshot().assistantMessageId, placeholder.id);
    assert.equal(f.events.find(event => event.type === 'done').dbMessageId, placeholder.id);
  });

  test(`the ${deterministic ? 'deterministic' : 'loop'} worker fails visibly if final conversation persistence fails`, async t => {
    const f = await workerFixture(t, { deterministic, failMessagePersist: true });
    await assert.rejects(f.run(), { code: 'E_MESSAGE_PERSISTENCE' });
    assert.equal(f.events.some(event => event.type === 'done'), false);
    assert.equal(f.snapshot().status, 'error');
    assert.ok(!f.snapshot().streamState.finalText);
    assert.equal(f.events.some(event => event.type === 'final_text'), false);
    assert.equal(f.attemptedMessages.filter(message => message.metadata?.status === 'completed').length, 1, 'persistence failure must not rerun the model or delivery');
    if (deterministic) assert.equal(f.captures.some(item => Object.hasOwn(item, 'extraSystem')), false);
    const error = f.events.find(event => event.type === 'error');
    assert.equal(error.code, 'E_MESSAGE_PERSISTENCE');
    assert.match(error.message, /guardar la respuesta/);
    assert.doesNotMatch(JSON.stringify(f.events), /private-persistence-token/);
  });
}
