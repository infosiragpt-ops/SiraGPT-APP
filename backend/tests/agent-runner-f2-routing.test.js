'use strict';

require('./helpers/no-network'); // what has no double here never reaches a real service

/**
 * F2 — complete routing: the AgentRunner is the PRIMARY path on ALL
 * document entry points (chat, /api/doc/generate, /api/ai/generate gate,
 * /api/agent/task). These tests pin the F2 gate:
 *   - every create-ppt / style-follow-up phrase claims the runner;
 *   - a claimed failure NEVER reaches the generic advanced pipeline
 *     (generateAutoDocument) nor fabricates a new create_document stub;
 *   - non-document chat ("hola") never enters the runner;
 *   - the routing telemetry helper normalizes its records.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { PassThrough } = require('node:stream');

const agentRunner = require('../src/services/agent-runner');
const agenticStream = require('../src/services/agentic-chat-stream');
const { logDocumentRouting, DOCUMENT_ROUTING_PATHS } = require('../src/services/agent-runner/telemetry');

// ── Claim coverage: create-doc + style phrases route into the runner ────

const CREATE_DOC_PHRASES = [
  'crea una ppt del embarazo de color rosado la ppt',
  'crea una ppt del embarazo de color celeste',
  'créame una presentación de marketing digital',
  'genera un word del informe trimestral',
  'genera un excel de gastos mensuales',
  'hazme una presentación en powerpoint sobre ventas',
  'diseña una presentación de la empresa',
  'arma un documento word con el plan',
  'create a pptx about climate change',
];

const STYLE_FOLLOWUP_PHRASES = [
  'ponlas todas rosadas',
  'ponlas todas de color celeste',
  'uniformisa el color de la ppts todas de color blanco',
  'píntalas de verde',
  'cámbialas al hex #1E3A8A',
  'cambia el fondo a #FF00AA',
];

test('F2: every create-doc phrase claims the runner AND routes into the agentic chat', () => {
  for (const phrase of CREATE_DOC_PHRASES) {
    assert.equal(
      agentRunner.shouldRunAgentRunner({ text: phrase }),
      true,
      `shouldRunAgentRunner must claim: "${phrase}"`,
    );
    assert.equal(
      agentRunner.isRunnerOnlyDocumentTurn(phrase),
      true,
      `runner-only (honest error on failure): "${phrase}"`,
    );
    assert.equal(
      agenticStream.shouldUseAgenticChat({ prompt: phrase }),
      true,
      `shouldUseAgenticChat must route: "${phrase}"`,
    );
  }
});

test('F2: a direct SPSS document and Excel request claims the document runner', () => {
  const requests = [
    'dame un documentos de spss con una muestra de 20 de 20 preguntas y un excel',
    'dame un documentos de spss con una muestra de 20 de 20 preguntas y un excel. Usa solo datos sintéticos.',
    'dame un documento de SPSS con una muestra de 20 de 20 preguntas y un Excel. Usa solo datos sintéticos.',
    'dame un documentos de spss y un excel. Usa solo datos sintéticos.',
  ];
  for (const prompt of requests) {
    assert.equal(agentRunner.shouldRunAgentRunner({ text: prompt, fileIds: [], hasPriorArtifacts: false }), true, prompt);
    assert.equal(agentRunner.isRunnerOnlyDocumentTurn(prompt), true, prompt);
    assert.equal(agenticStream.shouldUseAgenticChat({ prompt }), true, prompt);
    assert.deepEqual(agentRunner.missingRequestedSavExcel(prompt, [{ format: 'xlsx' }]), ['SAV'], prompt);
    assert.deepEqual(agentRunner.missingRequestedSavExcel(prompt, [{ format: 'sav' }]), ['Excel'], prompt);
  }
  assert.equal(agentRunner.shouldRunAgentRunner({ text: 'dame un resumen del documento de SPSS y el Excel' }), false);
  assert.equal(agentRunner.shouldRunAgentRunner({
    text: 'investiga y prepara un paquete con un SAV y un Excel de una muestra de 20 con 20 preguntas',
    fileIds: [],
    hasPriorArtifacts: false,
  }), false, 'a broader multi-step request keeps its existing route');
});

test('F2: every style/color follow-up claims the runner AND routes into the agentic chat', () => {
  for (const phrase of STYLE_FOLLOWUP_PHRASES) {
    assert.equal(
      agentRunner.shouldRunAgentRunner({ text: phrase }),
      true,
      `shouldRunAgentRunner must claim: "${phrase}"`,
    );
    assert.equal(
      agentRunner.isRunnerOnlyDocumentTurn(phrase),
      true,
      `runner-only (honest error on failure): "${phrase}"`,
    );
    assert.equal(
      agenticStream.shouldUseAgenticChat({ prompt: phrase }),
      true,
      `shouldUseAgenticChat must route: "${phrase}"`,
    );
  }
});

test('F2: non-document chat never enters the runner nor claims the doc route', async () => {
  for (const phrase of ['hola', 'gracias!', '¿cuál es la capital de Francia?', 'escríbeme un poema sobre el mar']) {
    assert.equal(agentRunner.shouldRunAgentRunner({ text: phrase }), false, `must NOT claim: "${phrase}"`);
  }
  assert.equal(agenticStream.shouldUseAgenticChat({ prompt: 'hola' }), false);
  const docRoute = await agentRunner.runAgentRunnerForDocRoute({
    prisma: { generatedArtifact: { findMany: async () => [] } },
    userId: 'u1',
    chatId: 'c1',
    prompt: 'hola, ¿cómo estás?',
    fileIds: [],
  });
  assert.equal(docRoute, null, 'non-claimed prompts leave the pipeline available');
});

// ── Telemetry helper ─────────────────────────────────────────────────────

test('F2: logDocumentRouting normalizes records and never throws', () => {
  assert.deepEqual(
    DOCUMENT_ROUTING_PATHS,
    ['agent_runner', 'agent_runner_failed', 'source_preserving_edit', 'advanced_pipeline', 'skipped'],
  );
  const ok = logDocumentRouting({ entry: 'chat', path: 'agent_runner', chatId: 'c1' });
  assert.equal(ok.entry, 'chat');
  assert.equal(ok.path, 'agent_runner');
  assert.equal(ok.chatId, 'c1');
  const unknown = logDocumentRouting({ entry: 'doc_generate', path: 'something_else', reason: 'x'.repeat(500) });
  assert.equal(unknown.path, 'skipped', 'unknown paths collapse to skipped');
  assert.ok(unknown.reason.length <= 120);
  const bare = logDocumentRouting({});
  assert.equal(bare.entry, 'unknown');
  assert.equal(bare.path, 'skipped');
});

// ── Follow-up design edit of a generated deck (incident 2026-09-28) ────

test('F2: the incident follow-up claims the runner on every entry that knows the chat has a document', () => {
  const incident = 'en la misma ppt ## gestion-administrativa-sostenibilidad.pptx puede agregarle un poco mas de diseño';
  // Chat preloop / ai.js gate / doc route: fileIds [] + prior artifact.
  assert.equal(agentRunner.shouldRunAgentRunner({ fileIds: [], hasPriorArtifacts: true, text: incident }), true);
  // /api/agent/task (agent-task-runner.js) calls the same gate with its own
  // prior-artifact bit, then decides runner-only from the text alone: the
  // named .pptx makes it runner-only, so a failure there is an honest error.
  assert.equal(agentRunner.isRunnerOnlyDocumentTurn(incident), true);
  // Without a document in the chat there is nothing to redesign.
  assert.equal(agentRunner.shouldRunAgentRunner({ fileIds: [], hasPriorArtifacts: false, text: incident }), false);
});

test('F2: the ai.js createDocRequested gate knows about prior artifacts', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/routes/ai.js'), 'utf8');
  const start = source.indexOf('let createDocRequested = false;');
  assert.ok(start > 0);
  const block = source.slice(start, start + 3200);
  assert.match(block, /hasConversationArtifacts\(prisma, \{ userId, chatId \}\)/);
  // The artifact's FORMAT decides: a prior html page is not an Office target.
  assert.match(block, /getConversationArtifactFormat\(prisma, \{ userId, chatId, instruction: prompt \}\)/);
  assert.match(block, /shouldRunAgentRunner\(\{[\s\S]*hasPriorArtifacts,[\s\S]*priorArtifactFormat,[\s\S]*text: prompt,[\s\S]*\}\)/);
});

// ── /api/agent/task entry (durable agent-task runner) ───────────────────

function rememberEnv(keys) {
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function clearAgentModules() {
  for (const modulePath of [
    '../src/services/agents/agent-task-runner',
    '../src/services/agents/task-store',
  ]) {
    try { delete require.cache[require.resolve(modulePath)]; } catch { /* ignore */ }
  }
}

/**
 * Patch the module loader so `require('../agent-runner')` inside
 * agent-task-runner resolves to the real module with the given overrides
 * (same pattern as the F1 agentic-chat-stream tests).
 */
function withStubbedAgentRunner(overrides, fn, { prisma, quickEdit } = {}) {
  const originalLoad = Module._load;
  Module._load = function patched(request, parent) {
    const worker = parent?.filename?.endsWith('/services/agents/agent-task-runner.js');
    if (worker && request === '../../config/database' && prisma) return prisma;
    if (worker && request === '../source-preserving-document-edit' && quickEdit) {
      return { ...originalLoad.apply(this, arguments), tryGenerateSourcePreservingDocumentEdit: quickEdit };
    }
    if (request === '../agent-runner' || request.endsWith('/agent-runner')) {
      return { ...agentRunner, ...overrides };
    }
    return originalLoad.apply(this, arguments);
  };
  const restore = () => { Module._load = originalLoad; };
  return Promise.resolve()
    .then(() => fn())
    .finally(restore);
}

function setupAgentTaskEnv(label) {
  const restoreEnv = rememberEnv([
    'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'AGENT_TASK_STORE_DIR', 'NODE_ENV',
    'AGENT_TASK_AGENT_RUNNER', 'AGENT_TASK_MODEL_FAILOVER', 'AGENT_TASK_LLM_RECOVERY',
  ]);
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), `siragpt-f2-${label}-`));
  process.env.OPENAI_API_KEY = 'test-openai-key';
  delete process.env.OPENROUTER_API_KEY;
  process.env.AGENT_TASK_STORE_DIR = storeDir;
  process.env.NODE_ENV = 'test';
  process.env.AGENT_TASK_AGENT_RUNNER = '1'; // opt in (default-off under test)
  process.env.AGENT_TASK_MODEL_FAILOVER = '0';
  process.env.AGENT_TASK_LLM_RECOVERY = '0';
  clearAgentModules();

  const persistence = require('../src/services/agents/agent-task-persistence');
  const reactAgent = require('../src/services/react-agent');
  const taskContractResolver = require('../src/services/agents/task-contract-resolver');
  const original = {
    upsert: persistence.upsertAgentTask,
    append: persistence.appendAgentTaskEvent,
    artifact: persistence.persistGeneratedArtifact,
    run: reactAgent.run,
    resolve: taskContractResolver.resolveTaskContract,
  };
  const counters = { persistedArtifacts: 0 };
  persistence.upsertAgentTask = async () => null;
  persistence.appendAgentTaskEvent = async () => null;
  persistence.persistGeneratedArtifact = async () => { counters.persistedArtifacts += 1; };
  taskContractResolver.resolveTaskContract = async ({ fallback }) => ({ contract: fallback(), source: 'test-fallback' });

  return {
    counters,
    setReactRun(fn) { reactAgent.run = fn; },
    cleanup() {
      persistence.upsertAgentTask = original.upsert;
      persistence.appendAgentTaskEvent = original.append;
      persistence.persistGeneratedArtifact = original.artifact;
      reactAgent.run = original.run;
      taskContractResolver.resolveTaskContract = original.resolve;
      fs.rmSync(storeDir, { recursive: true, force: true });
      clearAgentModules();
      restoreEnv();
    },
  };
}

test('agentTaskAgentRunnerEnabled: default on, off under NODE_ENV=test unless opted in', () => {
  clearAgentModules();
  const { agentTaskAgentRunnerEnabled } = require('../src/services/agents/agent-task-runner');
  assert.equal(agentTaskAgentRunnerEnabled({}), true);
  assert.equal(agentTaskAgentRunnerEnabled({ NODE_ENV: 'production' }), true);
  assert.equal(agentTaskAgentRunnerEnabled({ NODE_ENV: 'test' }), false);
  assert.equal(agentTaskAgentRunnerEnabled({ NODE_ENV: 'test', AGENT_TASK_AGENT_RUNNER: '1' }), true);
  assert.equal(agentTaskAgentRunnerEnabled({ AGENT_TASK_AGENT_RUNNER: '0' }), false);
});

test('agent-task: claimed create turn served by the AgentRunner — loop and pipeline never run', async () => {
  const env = setupAgentTaskEnv('runner-success');
  let reactInvoked = false;
  env.setReactRun(async () => {
    reactInvoked = true;
    throw new Error('react loop must not run when the runner delivers');
  });
  let runnerCalls = 0;
  try {
    await withStubbedAgentRunner({
      hasConversationArtifacts: async () => false,
      executeAgentRunnerTurn: async ({ onEvent }) => {
        runnerCalls += 1;
        const artifact = {
          id: 'art-f2-1',
          filename: 'embarazo-rosado.pptx',
          format: 'pptx',
          mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          sizeBytes: 12345,
          downloadUrl: '/api/agent/artifact/art-f2-1',
        };
        onEvent({ type: 'tool_call', tool: 'create_presentation', label: 'Ejecutando código', preview: 'rosado' });
        onEvent({ type: 'tool_result', tool: 'create_presentation', ok: true, preview: 'ok' });
        onEvent({ type: 'file_artifact', artifact });
        return {
          ok: true,
          summary: 'Listo. Generé embarazo-rosado.pptx con el color pedido.',
          artifacts: [artifact],
          steps: [],
          stoppedReason: 'agent_runner',
        };
      },
    }, async () => {
      const { runAgentTaskJob } = require('../src/services/agents/agent-task-runner');
      const taskStore = require('../src/services/agents/task-store');
      const result = await runAgentTaskJob({
        taskId: 'task-f2-runner-success-1',
        traceId: 'trace-f2-runner-success-1',
        user: { id: 'user-f2-1', email: 'f2@example.com' },
        goal: 'crea una ppt del embarazo de color rosado la ppt',
        displayGoal: 'crea una ppt del embarazo de color rosado la ppt',
        files: [],
        fileMetadata: [],
        model: 'gpt-4o',
        documentPolicy: { mode: 'doc_required', format: 'pptx', autoGenerate: true },
        maxSteps: 6,
        maxRuntimeMs: 60_000,
      });
      const snapshot = taskStore.getTaskSnapshotForUser('task-f2-runner-success-1', 'user-f2-1');
      assert.equal(result.status, 'completed');
      assert.equal(result.artifacts, 1);
      assert.equal(runnerCalls, 1);
      assert.equal(reactInvoked, false, 'the LLM loop must never run when the runner delivered');
      assert.equal(snapshot.streamState.stoppedReason, 'agent_runner');
      assert.match(snapshot.streamState.finalText, /embarazo-rosado\.pptx/);
      assert.equal(snapshot.streamState.artifacts.length, 1);
      assert.equal(snapshot.streamState.artifacts[0].filename, 'embarazo-rosado.pptx');
    });
  } finally {
    env.cleanup();
  }
});

test('agent-task: claimed create turn + runner failure → honest error, NEVER the generic pipeline', async () => {
  const env = setupAgentTaskEnv('runner-402');
  const autoDocument = require('../src/services/agents/auto-document-delivery');
  const originalGenerate = autoDocument.generateAutoDocument;
  let genericPipelineCalls = 0;
  autoDocument.generateAutoDocument = async () => {
    genericPipelineCalls += 1;
    throw new Error('generic pipeline must not run after a claimed runner failure');
  };
  let reactInvoked = false;
  env.setReactRun(async () => {
    reactInvoked = true;
    throw new Error('react loop must not run for a claimed create-doc failure');
  });
  try {
    await withStubbedAgentRunner({
      hasConversationArtifacts: async () => false,
      executeAgentRunnerTurn: async () => ({
        ok: false,
        skipped: false,
        summary: '',
        artifacts: [],
        steps: [],
        stoppedReason: 'llm_402',
        errorMessage: 'This request requires more credits… can only afford 694.',
      }),
    }, async () => {
      const { runAgentTaskJob } = require('../src/services/agents/agent-task-runner');
      const taskStore = require('../src/services/agents/task-store');
      const result = await runAgentTaskJob({
        taskId: 'task-f2-runner-402-1',
        traceId: 'trace-f2-runner-402-1',
        user: { id: 'user-f2-2', email: 'f2@example.com' },
        goal: 'crea una ppt del embarazo de color celeste la ppt',
        displayGoal: 'crea una ppt del embarazo de color celeste la ppt',
        files: [],
        fileMetadata: [],
        model: 'gpt-4o',
        documentPolicy: { mode: 'doc_required', format: 'pptx', autoGenerate: true },
        maxSteps: 6,
        maxRuntimeMs: 60_000,
      });
      const snapshot = taskStore.getTaskSnapshotForUser('task-f2-runner-402-1', 'user-f2-2');
      assert.equal(result.status, 'failed');
      assert.equal(snapshot.status, 'failed');
      assert.equal(snapshot.terminalMetricStatus, 'error');
      assert.ok(snapshot.failedAt);
      assert.equal(snapshot.completedAt, null);
      assert.equal(result.artifacts, 0, 'no stub deck may be fabricated');
      assert.equal(genericPipelineCalls, 0, 'the generic generator must never be invoked');
      assert.equal(env.counters.persistedArtifacts, 0, 'generateAutoDocument (advanced pipeline) must be unreachable');
      assert.equal(reactInvoked, false, 'the LLM loop (create_document) must be unreachable');
      assert.equal(snapshot.streamState.stoppedReason, 'agent_runner_failed');
      assert.match(snapshot.streamState.finalText, /créditos/);
      assert.match(snapshot.streamState.finalText, /plantilla genérica/);
      assert.equal(snapshot.streamState.artifacts.length, 0);
    });
  } finally {
    autoDocument.generateAutoDocument = originalGenerate;
    env.cleanup();
  }
});

test('agent-task: non-claimed goal never invokes the runner and keeps the normal loop', async () => {
  const env = setupAgentTaskEnv('not-claimed');
  let reactInvoked = false;
  env.setReactRun(async () => {
    reactInvoked = true;
    return { finalAnswer: 'Aquí tienes la respuesta redactada.', steps: [], stoppedReason: 'completed' };
  });
  let runnerCalls = 0;
  try {
    await withStubbedAgentRunner({
      executeAgentRunnerTurn: async () => {
        runnerCalls += 1;
        throw new Error('runner must not be invoked for non-claimed goals');
      },
    }, async () => {
      const { runAgentTaskJob } = require('../src/services/agents/agent-task-runner');
      const result = await runAgentTaskJob({
        taskId: 'task-f2-not-claimed-1',
        traceId: 'trace-f2-not-claimed-1',
        user: { id: 'user-f2-3', email: 'f2@example.com' },
        goal: 'Redacta una respuesta breve y responde solo en el chat.',
        displayGoal: 'Redacta una respuesta breve y responde solo en el chat.',
        files: [],
        fileMetadata: [],
        model: 'gpt-4o',
        documentPolicy: { mode: 'chat_only', autoGenerate: false },
        maxSteps: 4,
        maxRuntimeMs: 60_000,
      });
      assert.equal(result.status, 'completed');
      assert.equal(runnerCalls, 0, 'runner must not claim a plain chat goal');
      assert.equal(reactInvoked, true, 'the normal loop still serves non-claimed goals');
    });
  } finally {
    env.cleanup();
  }
});

function ownedEditHistory(chatId, userId, originalRecords) {
  const messages = [{ id: 'prior-user', chatId, role: 'USER', content: originalRecords,
    timestamp: new Date('2026-01-01T00:00:00Z'), metadata: {} }];
  // This routing contract deliberately reaches the loop after the quick
  // editor reports no base. Supply its DB boundary explicitly, never a live
  // CI database: the new history guard still executes against owned turns.
  const prisma = {
    chat: { findFirst: async ({ where }) => where.id === chatId && where.userId === userId
      ? { id: where.id, userId: where.userId } : null },
    generatedArtifact: { findMany: async () => [] },
    file: { findMany: async () => [] },
    message: {
      create: async ({ data }) => { const row = { id: `current-${messages.length}`, ...data }; messages.push(row); return row; },
      update: async ({ where, data }) => {
        assert.equal(where.chat.userId, userId);
        assert.equal(where.chatId, chatId);
        const answer = messages.find(row => row.id === where.id && row.role === 'ASSISTANT');
        assert.ok(answer);
        return Object.assign(answer, data);
      },
      findFirst: async ({ where }) => {
        assert.equal(where.chat.userId, userId);
        assert.equal(where.chatId, chatId);
        assert.equal(where.role, 'USER');
        return messages.find(row => row.chatId === where.chatId && row.role === where.role
          && row.metadata?.taskId === where.metadata.equals) || null;
      },
      findMany: async ({ where, take }) => {
        assert.equal(where.chat.userId, userId);
        assert.equal(where.chatId, chatId);
        if (where.metadata) {
          // The exact task-pair check includes tombstones so deletion
          // cannot be interpreted as permission to insert a new turn.
          assert.deepEqual(where.metadata.path, ['taskId']);
          assert.deepEqual(where.role.in, ['USER', 'ASSISTANT']);
          assert.equal(where.deletedAt, undefined);
          assert.equal(where.chat.deletedAt, null);
          assert.equal(take, 3);
          return messages.filter(row => row.metadata?.taskId === where.metadata.equals).slice(0, take);
        }
        assert.equal(where.deletedAt, null);
        return [messages[0]];
      },
    },
  };
  return prisma;
}

test('agent-task: claimed EDIT turn + runner failure keeps the loop but bans create_document + auto pipeline', async () => {
  const env = setupAgentTaskEnv('edit-continues');
  let loopToolNames = null;
  let loopHistory = '';
  let quickEditCalls = 0;
  const originalRecords = 'Trimestre,importe\nT1,12\nT2,30';
  const prisma = ownedEditHistory('chat-f2-4', 'user-f2-4', originalRecords);
  env.setReactRun(async (_client, args) => {
    loopToolNames = (args.tools || []).map((tool) => tool && tool.name).filter(Boolean);
    loopHistory = args.conversation.map(({ content }) => content).join('\n');
    return { finalAnswer: 'Apliqué los cambios solicitados en el archivo anterior.', steps: [], stoppedReason: 'completed' };
  });
  try {
    await withStubbedAgentRunner({
      // Prior conversation artifacts + a work verb claim the runner without
      // making the turn runner-only (no create-doc phrase, no style+color).
      hasConversationArtifacts: async () => true,
      executeAgentRunnerTurn: async () => ({
        ok: false,
        skipped: false,
        summary: '',
        artifacts: [],
        steps: [],
        stoppedReason: 'no_output',
        errorMessage: null,
      }),
    }, async () => {
      const { runAgentTaskJob } = require('../src/services/agents/agent-task-runner');
      const taskStore = require('../src/services/agents/task-store');
      const result = await runAgentTaskJob({
        taskId: 'task-f2-edit-continues-1',
        traceId: 'trace-f2-edit-continues-1',
        user: { id: 'user-f2-4', email: 'f2@example.com' },
        goal: 'agrega los totales del trimestre al archivo anterior',
        displayGoal: 'agrega los totales del trimestre al archivo anterior',
        files: [],
        fileMetadata: [],
        chatId: 'chat-f2-4',
        model: 'gpt-4o',
        documentPolicy: { mode: 'doc_required', format: 'xlsx', autoGenerate: true },
        maxSteps: 4,
        maxRuntimeMs: 60_000,
      });
      const snapshot = taskStore.getTaskSnapshotForUser('task-f2-edit-continues-1', 'user-f2-4');
      assert.equal(result.status, 'completed');
      assert.ok(Array.isArray(loopToolNames), 'the loop still runs for claimed EDIT turns');
      assert.equal(loopToolNames.includes('create_document'), false, 'create_document must be banned after a claimed failure');
      assert.equal(snapshot.documentPolicy.autoGenerate, false, 'the auto-document pipeline must stay banned');
      assert.equal(snapshot.documentPolicy.thresholds.agentRunnerFailure, 'no_output');
      assert.equal(result.artifacts, 0);
      assert.equal(quickEditCalls, 1);
      assert.ok(loopHistory.includes(originalRecords), 'the allowed edit loop retains the original user records');
    }, { prisma, quickEdit: async () => { quickEditCalls += 1; return null; } });
  } finally {
    env.cleanup();
  }
});

// ── Chat loop: claimed failure bans create_document for the turn ────────

function makeFakeRes() {
  const stream = new PassThrough();
  const chunks = [];
  stream.on('data', (c) => chunks.push(c.toString('utf-8')));
  stream.flushHeaders = () => {};
  stream.setHeader = () => {};
  return { res: stream };
}

test('chat: claimed EDIT turn + runner failure removes create_document from the loop toolset', async () => {
  const capturedToolNames = [];
  const openai = {
    chat: {
      completions: {
        create: async (opts) => {
          for (const tool of opts.tools || []) {
            const name = tool && tool.function && tool.function.name;
            if (name) capturedToolNames.push(name);
          }
          return {
            choices: [{
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{
                  id: 'call_finalize',
                  type: 'function',
                  function: { name: 'finalize', arguments: JSON.stringify({ answer: 'Listo, edité el documento.' }) },
                }],
              },
            }],
          };
        },
      },
    },
  };
  const { res } = makeFakeRes();
  const originalLoad = Module._load;
  Module._load = function patched(request) {
    if (request === './agent-runner' || request.endsWith('/agent-runner')) {
      return {
        ...agentRunner,
        executeAgentRunnerTurn: async () => ({
          ok: false,
          skipped: false,
          summary: '',
          artifacts: [],
          steps: [],
          stoppedReason: 'llm_402',
          errorMessage: '402',
        }),
        hasConversationArtifacts: async () => false,
      };
    }
    if (request === './source-preserving-document-edit' || request.endsWith('/source-preserving-document-edit')) {
      return {
        isSourcePreservingEditRequest: () => false,
        tryGenerateSourcePreservingDocumentEdit: async () => null,
      };
    }
    return originalLoad.apply(this, arguments);
  };
  delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  const fresh = require('../src/services/agentic-chat-stream');
  try {
    const result = await fresh.runAgenticChat({
      openai,
      model: 'gpt-4o-mini',
      userQuery: 'edita el documento adjunto: cambia el título a Informe Final',
      history: [],
      res,
      toolContext: { userId: 'u1', chatId: 'c1', fileIds: ['f1'], prisma: {} },
      toolsOverride: [
        {
          name: 'create_document',
          description: 'create a NEW generic document',
          parameters: { type: 'object', properties: { filename: { type: 'string' } } },
          execute: async () => { throw new Error('create_document must be unreachable'); },
        },
        {
          name: 'document_edit',
          description: 'edit attached document',
          parameters: { type: 'object', properties: { instruction: { type: 'string' } }, required: ['instruction'] },
          execute: async () => ({ ok: true }),
        },
      ],
    });
    assert.notEqual(result.stoppedReason, 'agent_runner_failed', 'edit turns keep the surgical loop');
    assert.ok(capturedToolNames.length > 0, 'the loop must have offered tools to the model');
    assert.equal(capturedToolNames.includes('create_document'), false, 'create_document must be banned after a claimed failure');
    assert.equal(capturedToolNames.includes('document_edit'), true, 'document_edit (surgical) stays available');
  } finally {
    Module._load = originalLoad;
    delete require.cache[require.resolve('../src/services/agentic-chat-stream')];
  }
});

// ── Image turns never belong to the document runner ─────────────────────

test('F2: an image edit / reference turn with image evidence is never claimed by the document runner', () => {
  const files = [{ id: 'img1', name: 'foto.png', mimeType: 'image/png' }];
  for (const text of [
    'cambia el color del logo a azul',
    'ahora quítale el fondo',
    'ponle un sombrero al gato',
    'edita la imagen y ponle un fondo blanco',
    'genera una imagen como esta pero con fondo azul',
    'cambia el fondo a #FF00AA',
  ]) {
    assert.equal(agentRunner.shouldRunAgentRunner({ files, text }), false, `attached photo: ${text}`);
    assert.equal(agentRunner.shouldRunAgentRunner({ hasPriorArtifacts: true, priorArtifactFormat: 'png', text }), false, `prior png: ${text}`);
    assert.equal(agentRunner.isRunnerOnlyDocumentTurn(text, { priorArtifactFormat: 'png', files }), false, `runner-only: ${text}`);
  }
  // A photo attached to a DOCUMENT request still claims the runner.
  for (const text of ['crea un documento con estas fotos', 'genera un pdf con la foto adjunta', 'crea una ppt con esta imagen de fondo']) {
    assert.equal(agentRunner.shouldRunAgentRunner({ files, text }), true, text);
  }
  for (const text of ['inserta esta imagen en el word', 'ponle el logo a la portada de la ppt']) {
    assert.equal(agentRunner.shouldRunAgentRunner({ files, fileIds: ['img1'], text }), true, text);
  }
  // No image evidence ⇒ no veto (the style follow-up tests above still hold).
  assert.equal(agentRunner.shouldRunAgentRunner({ fileIds: ['f1'], text: 'mejora el diseño' }), true);
});

for (const [reason, pattern] of [
  ['queue_outcome_unknown', /Comprueba el chat/i],
  ['tool_outcome_unknown', /Comprueba el resultado/i],
  ['turn_deadline', /tiempo/i],
  ['exception', /Comprueba el chat/i],
  ['thrown', /Comprueba el chat/i],
  ['E_QUOTA', /pendientes/i],
  ['selected_files_unavailable', /archivos seleccionados/i],
  ['token_usage_unavailable', /consumo/i],
]) {
  test('chat edit stops before any second attempt on ' + reason, async () => {
    let claimed = 0, repeats = 0;
    const openai = { chat: { completions: { create: async () => {
      repeats++;
      return { choices: [{ message: { role: 'assistant', content: 'Control negativo.' } }] };
    } } } };
    const id = require.resolve('../src/services/agentic-chat-stream');
    delete require.cache[id];
    try {
      await withStubbedAgentRunner({
        hasConversationArtifacts: async () => false,
        executeAgentRunnerTurn: async () => {
          claimed++;
          if (reason === 'thrown') throw new Error('synthetic loss of receipt');
          return { ok: false, summary: '', artifacts: [], steps: [], stoppedReason: reason };
        },
      }, async () => {
        const result = await require(id).runAgenticChat({
          openai, model: 'gpt-4o-mini', userQuery: 'edita el documento adjunto: cambia el título a Informe Final',
          history: [], res: makeFakeRes().res,
          toolContext: { userId: 'owner', chatId: 'doc', fileIds: ['original'], prisma: {} },
          toolsOverride: [{ name: 'document_edit', description: 'Only for the selected upload',
            parameters: { type: 'object', properties: {} }, execute: async () => { repeats++; } }],
        });
        assert.equal(claimed, 1);
        assert.equal(repeats, 0);
        assert.equal(result.stoppedReason, 'agent_runner_failed');
        assert.match(result.finalAnswer, pattern);
      });
    } finally { delete require.cache[id]; }
  });
}

for (const kind of ['thrown', 'queue_outcome_unknown']) {
  test('a task never launches the quick editor or model on ' + kind, async () => {
    const env = setupAgentTaskEnv('unknown');
    let claimed = 0, fallback = 0;
    env.setReactRun(async () => { fallback++; return { finalAnswer: 'Control negativo.', steps: [], stoppedReason: 'completed' }; });
    try {
      await withStubbedAgentRunner({
        hasConversationArtifacts: async () => true,
        executeAgentRunnerTurn: async () => {
          claimed++;
          if (kind === 'thrown') throw new Error('synthetic loss of receipt');
          return { ok: false, summary: '', artifacts: [], steps: [], stoppedReason: 'queue_outcome_unknown', retryable: false };
        },
      }, async () => {
        const taskId = 'task-unknown', user = { id: 'owner-unknown', email: 'owner@example.invalid' };
        const result = await require('../src/services/agents/agent-task-runner').runAgentTaskJob({
          taskId, traceId: 'trace-unknown', user, goal: 'agrega los totales del trimestre al archivo anterior',
          files: [], fileMetadata: [], chatId: 'chat-unknown', model: 'gpt-4o',
          documentPolicy: { mode: 'doc_required', format: 'xlsx', autoGenerate: true },
          maxSteps: 4, maxRuntimeMs: 60_000,
        });
        assert.equal(claimed, 1);
        assert.equal(fallback, 0);
        assert.equal(result.status, 'failed');
        const snapshot = require('../src/services/agents/task-store').getTaskSnapshotForUser(taskId, user.id);
        assert.match(snapshot.streamState.finalText, /Comprueba el chat/);
        assert.equal(env.counters.persistedArtifacts, 0);
      }, {
        quickEdit: async () => { fallback++; return null; },
        prisma: ownedEditHistory('chat-unknown', 'owner-unknown', 'Trimestre,importe\nT1,12\nT2,30'),
      });
    } finally { env.cleanup(); }
  });
}

// ── A task reads its message with the conversation (document-judge) ─────

test('agent-task: what the message asks of the documents of its chat reaches the engine, and what is missing is asked', async () => {
  const env = setupAgentTaskEnv('reads-the-chat');
  const deck = { type: 'doc', format: 'pptx', filename: 'Gestion_administrativa.pptx', artifactId: 'abc123abc123', url: '/api/agent/artifact/abc123abc123' };
  const prisma = ownedEditHistory('chat-f2-9', 'user-f2-9', 'dame una PPT de la gestión administrativa');
  const { findMany } = prisma.message;
  prisma.message.findMany = async (args) => (args.where.metadata ? findMany(args)
    : [{ id: 'a1', role: 'ASSISTANT', content: 'Listo.', files: JSON.stringify([deck]), metadata: {}, timestamp: new Date('2026-01-01T00:01:00Z') }, ...await findMany(args)]);
  env.setReactRun(async () => { throw new Error('the loop has nothing to do here'); });
  const ran = [];
  try {
    await withStubbedAgentRunner({
      hasConversationArtifacts: async () => true,
      executeAgentRunnerTurn: async (input) => {
        ran.push(input);
        return { ok: true, summary: 'Listo.', artifacts: [{ id: 'def456def456', filename: 'Gestion_administrativa-v2.pptx', format: 'pptx' }], steps: [], stoppedReason: 'completed' };
      },
    }, async () => {
      const { runAgentTaskJob } = require('../src/services/agents/agent-task-runner');
      const taskStore = require('../src/services/agents/task-store');
      const run = async (taskId, goal) => {
        const result = await runAgentTaskJob({
          taskId, traceId: `trace-${taskId}`, user: { id: 'user-f2-9', email: 'f2@example.com' }, goal, displayGoal: goal,
          files: [], fileMetadata: [], chatId: 'chat-f2-9', model: 'gpt-4o', maxSteps: 4, maxRuntimeMs: 60_000,
        });
        return { result, state: taskStore.getTaskSnapshotForUser(taskId, 'user-f2-9').streamState };
      };
      const pink = await run('task-f2-reads-1', 'cámbialo a color rosado');
      assert.equal(pink.result.status, 'completed');
      assert.deepEqual([ran.length, ran[0].documentTurn.kind, ran[0].documentTurn.documents[0].name], [1, 'change', deck.filename]);

      const asks = await run('task-f2-reads-2', 'cámbiale el color');
      assert.equal(asks.result.status, 'completed');
      assert.match(asks.state.finalText, /^¿De qué color lo quieres\?/);
      assert.equal(asks.state.stoppedReason, 'document_clarification_needed');
      assert.equal(ran.length, 1);
    }, { prisma });
  } finally {
    env.cleanup();
  }
});
