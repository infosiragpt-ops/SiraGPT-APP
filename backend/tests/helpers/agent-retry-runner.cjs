'use strict';

// Shared by node:test and standalone browser QA. This module registers no
// tests or listeners. Call it in an isolated process, one fixture at a time.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function rememberEnv(keys) {
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

async function withTaskEnv(label, reactRun, fn, suppliedDir) {
  const restoreEnv = rememberEnv([
    'OPENROUTER_API_KEY', 'CEREBRAS_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY', 'XAI_API_KEY',
    'SIRAGPT_AGENT_TASK_NOTIFY', 'AGENT_TASK_PRISMA_SYNC',
    'AGENT_TASK_STORE_DIR', 'ENTERPRISE_EXECUTION_STORE_DIR', 'AGENT_TASK_MODEL_FAILOVER', 'AGENT_TASK_AGENT_RUNNER', 'AGENT_TASK_LLM_RECOVERY', 'NODE_ENV',
  ]);
  const storeDir = suppliedDir || fs.mkdtempSync(path.join(os.tmpdir(), `siragpt-pinned-${label}-`));
  delete process.env.OPENROUTER_API_KEY;
  process.env.CEREBRAS_API_KEY = 'test-cerebras-key';
  process.env.OPENAI_API_KEY = 'test-openai-key';
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  delete process.env.DEEPSEEK_API_KEY;
  process.env.AGENT_TASK_STORE_DIR = storeDir;
  process.env.ENTERPRISE_EXECUTION_STORE_DIR = path.join(storeDir, 'graphs');
  process.env.AGENT_TASK_PRISMA_SYNC = '0';
  process.env.SIRAGPT_AGENT_TASK_NOTIFY = '0';
  process.env.AGENT_TASK_MODEL_FAILOVER = '1';
  process.env.AGENT_TASK_AGENT_RUNNER = '0';
  process.env.AGENT_TASK_LLM_RECOVERY = '0';
  process.env.NODE_ENV = 'test';
  const restoreRunner = replaceModule('../../src/services/agents/agent-task-runner');
  const restoreStore = replaceModule('../../src/services/agents/task-store');
  try {
    return await withScriptedProviders(reactRun, fn);
  } finally {
    restoreRunner();
    restoreStore();
    restoreEnv();
    if (!suppliedDir) fs.rmSync(storeDir, { recursive: true, force: true });
  }
}

async function withScriptedProviders(reactRun, fn) {
  const billing = require('../../src/services/ai/billing-failover');
  billing.__resetForTests();

  const persistence = require('../../src/services/agents/agent-task-persistence');
  const reactAgent = require('../../src/services/react-agent');
  const taskContractResolver = require('../../src/services/agents/task-contract-resolver');
  const original = {
    upsert: persistence.upsertAgentTask,
    append: persistence.appendAgentTaskEvent,
    artifact: persistence.persistGeneratedArtifact,
    run: reactAgent.run,
    resolve: taskContractResolver.resolveTaskContract,
  };
  persistence.upsertAgentTask = async () => null;
  persistence.appendAgentTaskEvent = async () => null;
  persistence.persistGeneratedArtifact = async () => null;
  const resolverCalls = [];
  taskContractResolver.resolveTaskContract = async (args) => {
    resolverCalls.push({ model: args.model, provider: args.provider, pinned: args.pinned });
    return { contract: args.fallback(), source: 'test-fallback' };
  };
  reactAgent.run = reactRun;
  try {
    const { runAgentTaskJob } = require('../../src/services/agents/agent-task-runner');
    const taskStore = require('../../src/services/agents/task-store');
    return await fn({ runAgentTaskJob, taskStore, billing, resolverCalls });
  } finally {
    persistence.upsertAgentTask = original.upsert;
    persistence.appendAgentTaskEvent = original.append;
    persistence.persistGeneratedArtifact = original.artifact;
    reactAgent.run = original.run;
    taskContractResolver.resolveTaskContract = original.resolve;
    billing.__resetForTests();
  }
}

function payload(taskId, extra = {}) {
  return {
    taskId,
    traceId: `trace-${taskId}`,
    user: { id: `user-${taskId}`, email: 'pinned@example.com' },
    goal: 'Redacta una respuesta breve y responde solo en el chat.',
    displayGoal: 'Redacta una respuesta breve y responde solo en el chat.',
    files: [],
    fileMetadata: [],
    documentPolicy: { mode: 'chat_only', autoGenerate: false },
    maxSteps: 4,
    maxRuntimeMs: 60_000,
    ...extra,
  };
}

// Do not import http-test-utils here. It initializes the real database
// module before the runner can be given a synthetic conversation.
function replaceModule(name, exports) {
  const filename = require.resolve(name);
  const previous = require.cache[filename];
  if (exports === undefined) delete require.cache[filename];
  else require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return () => {
    if (previous) require.cache[filename] = previous;
    else delete require.cache[filename];
  };
}

async function withReadRetry({ storeDir, userId, chatId, taskId, prompt, db = null }, fn) {
  const { taskRetry } = require('../../src/services/agents/agent-task-retry');
  for (const value of [userId, chatId, taskId, prompt]) assert.ok(typeof value === 'string' && value.trim());
  if (storeDir != null) assert.ok(path.isAbsolute(storeDir), 'supply an absolute temporary store path');
  const rows = [];
  const restoreDb = replaceModule('../../src/config/database', db ?? {
    chat: { findFirst: async ({ where }) => where.id === chatId && where.userId === userId ? { id: chatId } : null },
    message: {
      create: async ({ data }) => {
        const row = { deletedAt: null, ...data, id: data.id || 'msg-' + rows.length };
        if (rows.some(m => m.id === row.id)) throw Object.assign(Error('duplicate fixture ID'), { code: 'P2002' });
        rows.push(row);
        return row;
      },
      findFirst: async ({ where } = {}) => rows.find(row =>
        where?.id ? row.id === where.id : row.role === 'USER'),
      findMany: async ({ where, take }) => where?.chatId === chatId && where?.chat?.userId === userId &&
        where?.metadata?.equals === taskId
        ? rows.filter(m => m.metadata?.taskId === taskId && m.chatId === chatId).slice(0, take).map(m => structuredClone(m))
        : [],
      update: async ({ where, data }) => Object.assign(rows.find(row => row.id === where.id), data),
    },
  });
  const requests = [];
  const results = [];
  let reads = 0;
  const restoreTools = replaceModule('../../src/services/agents/task-tools');
  const restoreRoute = replaceModule('../../src/routes/agent-task');
  const restoreSearch = replaceModule('../../src/services/searchBrain/agenticBatch', {
    async *runAgenticBatch() {
      reads++;
      yield { type: 'batch', provider: 'fixture', unique: 1, totalCollected: 1, target: 100 };
      yield { type: 'selected', sources: [{ title: 'referencia azul', url: 'https://example.org/guia' }] };
      yield { type: 'done', stats: { dedupedCount: 1 } };
    },
  });
  const nativeLoop = require('../../src/services/react-agent').run;
  const client = { chat: { completions: { create: async body => {
    requests.push(structuredClone(body.messages));
    if (requests.length === 2) throw Object.assign(new Error('test model unavailable'), { status: 503 });
    const first = requests.length === 1;
    const action = first
      ? { name: 'web_search', arguments: JSON.stringify({ query: 'guía ficticia' }) }
      : { name: 'finalize', arguments: JSON.stringify({ answer: 'La guía identifica la referencia azul.' }) };
    const message = { role: 'assistant', content: '', tool_calls: [{ id: first ? 'read' : 'finish', type: 'function', function: action }] };
    return { choices: [{ message }] };
  } } } };
  // Keep the runner's counters, hooks, finalization guard and persistence.
  // Run the real registered web_search tool with a synthetic search provider.
  async function runScriptedLoop(_client, args) {
    const result = await nativeLoop(client, args);
    results.push(result.stoppedReason);
    return result;
  }
  try {
    return await withTaskEnv('native-read', runScriptedLoop, async ({ runAgentTaskJob, taskStore }) => {
      assert.equal(taskStore.readTaskSnapshot(taskId), null, 'the fixture requires a fresh task identity');
      const input = payload(taskId, {
        user: { id: userId }, chatId, model: 'gpt-4o', modelPinned: true,
        goal: prompt, displayGoal: prompt,
      });
      await runAgentTaskJob(input, { id: 'first' });
      const failed = taskStore.getTaskSnapshotForUser(taskId, userId);
      assert.match(results[0], /^model_error/);
      assert.equal(failed.status, 'failed');
      assert.equal(reads, 1);
      const cp = failed.runnerCheckpoint;
      assert.equal(cp.stepsCompleted, 1);
      assert.equal(cp.toolUsageMap.web_search, 1);
      const searchEvents = failed.events.filter(evt => ['tool_call', 'tool_output'].includes(evt.type));
      assert.deepEqual(searchEvents.map(evt => [evt.type, Boolean(evt.partial)]),
        [['tool_call', false], ['tool_output', true], ['tool_output', false]]);
      const stepId = searchEvents[0].stepId;
      assert.ok(failed.events.some(evt => evt.type === 'step_done' && evt.id === stepId
        && evt.ok && Date.parse(evt.ts) <= Date.parse(cp.savedAt)));
      const step = failed.streamState.steps.find(row => row.id === stepId);
      assert.equal(step.status, 'done');
      assert.equal(step.toolCalls.length, 1);
      assert.deepEqual(step.toolCalls[0].output.sources, [{ title: 'referencia azul', url: 'https://example.org/guia' }]);
      const offer = taskRetry(failed);
      assert.equal(offer.mode, 'resume', offer.reason);
      const stats = () => ({
        reads, requests: requests.length, results: [...results],
        ...(db ? {} : { rows: rows.map(({ role, content }) => ({ role, content })) }),
      });
      async function run(job) {
        assert.equal(job.data.user.id, userId);
        assert.equal(job.data.chatId, chatId);
        assert.equal(job.data.taskId, taskId);
        assert.equal(job.data.retryOf, taskId);
        assert.equal(job.data.manualRetry, true);
        const result = await runAgentTaskJob(job.data, job);
        assert.ok(requests[2]?.some(msg => msg.role === 'tool' && msg.tool_call_id === 'read'
          && msg.content.includes('referencia azul')), 'the resumed model consumed the previous search result');
        return result;
      }
      return await fn({ run, taskStore, stats });
    }, storeDir);
  } finally {
    restoreSearch();
    restoreTools();
    restoreRoute();
    restoreDb();
  }
}

module.exports = { withReadRetry, withTaskEnv, rememberEnv, payload };
