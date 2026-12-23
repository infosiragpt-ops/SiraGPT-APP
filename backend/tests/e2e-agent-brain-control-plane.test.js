const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');

const {
  buildRouteTestApp,
  installAuthSessionMock,
  mockResolvedModule,
  reloadModule,
} = require('./http-test-utils');

function rememberEnv(keys) {
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function parseSseEvents(text) {
  return String(text || '')
    .split(/\n\n+/)
    .map((chunk) => chunk.split(/\n/).find((line) => line.startsWith('data: ')))
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line.slice(6)); } catch { return null; }
    })
    .filter(Boolean);
}

function readControlPlane(res, userId, goal) {
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  const events = parseSseEvents(res.text);
  const meta = events.find((event) => event.type === 'meta');
  const done = events.find((event) => event.type === 'done');
  assert.ok(meta, 'expected meta SSE event');
  assert.ok(done, 'expected done SSE event');
  assert.ok(Number.isSafeInteger(meta.seq) && meta.seq < done.seq);
  assert.ok(events.indexOf(meta) < events.indexOf(done));
  assert.ok(meta.taskId);
  assert.equal(meta.goal, goal);

  // Public progress deliberately omits the internal profiles. Follow the
  // task id from the actual SSE response back to the owner's durable record.
  for (const field of ['agenticOperatingCore', 'executionProfile', 'enterpriseRuntimeProfile', 'runtimeProvider', 'runtimeModel']) {
    assert.ok(!Object.hasOwn(meta, field), `unexpected private field in public meta: ${field}`);
  }
  const { getTaskSnapshotForUser } = require('../src/services/agents/task-store');
  assert.equal(getTaskSnapshotForUser(meta.taskId, 'another-fixture-user'), null);
  const snapshot = getTaskSnapshotForUser(meta.taskId, userId);
  assert.ok(snapshot, 'expected the task for the authenticated owner');
  assert.equal(snapshot.taskId, meta.taskId);
  assert.equal(snapshot.displayGoal, goal);
  const progress = snapshot.events.find((event) => event.type === 'meta' && event.seq === meta.seq);
  assert.equal(progress?.taskId, meta.taskId);
  assert.ok(snapshot.events.some((event) => event.type === 'done' && event.seq === done.seq));

  // Both scenarios must actually run the scripted check before stopping.
  const check = events.find((event) => event.type === 'tool_output' && event.tool === 'run_tests');
  assert.ok(check && meta.seq < check.seq && check.seq < done.seq);
  assert.equal(check.ok, true);
  return { snapshot, progress, done };
}

function installOpenAIMock() {
  const moduleId = require.resolve('openai');
  const previous = require.cache[moduleId];

  class FakeOpenAI {
    constructor() {
      let agentCallCount = 0;
      this.chat = {
        completions: {
          create: async (payload = {}) => {
            if (payload.response_format?.type === 'json_schema') {
              return { choices: [{ message: { content: '{"not":"a task contract"}' } }] };
            }

            agentCallCount += 1;
            if (agentCallCount === 1) {
              return {
                choices: [{
                  message: {
                    content: 'Verifico el cambio cognitivo con una prueba determinística.',
                    tool_calls: [{
                      id: 'call_run_tests_brain',
                      type: 'function',
                      function: {
                        name: 'run_tests',
                        arguments: JSON.stringify({
                          language: 'javascript',
                          // run_tests inlines the test after the submitted source.
                          source: 'const activeControls = rows => rows.filter(row => row.active).length;',
                          testSource: [
                            'const controls = Array.from({ length: 101 }, (_, i) => ({ active: i < 100 }));',
                            "_check('100 cognitive controls available', activeControls(controls) === 100, 'expected 100 controls');",
                          ].join('\n'),
                          timeoutMs: 5000,
                        }),
                      },
                    }],
                  },
                }],
              };
            }

            return {
              choices: [{
                message: {
                  content: 'Finalizo con evidencia del control plane cognitivo.',
                  tool_calls: [{
                    id: `call_finalize_brain_${agentCallCount}`,
                    type: 'function',
                    function: {
                      name: 'finalize',
                      arguments: JSON.stringify({
                        answer: 'Control plane cognitivo verificado con catálogo de 100 controles y gate run_tests ejecutado.',
                        confidence: 'high',
                      }),
                    },
                  }],
                },
              }],
            };
          },
        },
      };
    }
  }

  require.cache[moduleId] = {
    id: moduleId,
    filename: moduleId,
    loaded: true,
    exports: FakeOpenAI,
  };

  return () => {
    if (previous) require.cache[moduleId] = previous;
    else delete require.cache[moduleId];
  };
}

function installAgentTaskPersistenceMock() {
  const resolvedPath = require.resolve('../src/services/agents/agent-task-persistence');
  const noop = async () => null;
  return mockResolvedModule(resolvedPath, {
    appendAgentTaskEvent: noop,
    archiveCompletedAgentTasks: async () => ({ archived: 0, scanned: 0 }),
    purgeOrphanedArtifacts: async () => ({ purged: 0, candidates: [] }),
    persistGeneratedArtifact: noop,
    recoverOrphanedAgentTasks: async () => ({ recovered: 0, scanned: 0 }),
    upsertAgentTask: noop,
  });
}

function clearAgentTaskModules() {
  for (const modulePath of [
    '../src/routes/agent-task',
    '../src/services/agents/agent-task-runner',
    '../src/services/agents/task-contract-resolver',
    '../src/services/agents/agent-task-persistence',
  ]) {
    try { delete require.cache[require.resolve(modulePath)]; } catch (_) { /* ignore */ }
  }
}

describe('E2E agent brain cognitive control plane', () => {
  let auth;
  let restoreEnv;
  let restoreOpenAI;
  let restorePersistence;
  let taskStoreDir;

  beforeEach(() => {
    auth = installAuthSessionMock();
    restoreOpenAI = installOpenAIMock();
    restoreEnv = rememberEnv([
      'OPENAI_API_KEY', 'REDIS_URL', 'AGENT_TASK_INLINE', 'AGENT_TASK_STORE_DIR',
      'ENTERPRISE_EXECUTION_STORE_DIR', 'WRITE_BEHIND_DISABLED',
    ]);
    taskStoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siragpt-agent-brain-e2e-'));
    process.env.OPENAI_API_KEY = 'test';
    // No background lastActiveAt write for this synthetic session.
    process.env.WRITE_BEHIND_DISABLED = 'true';
    delete process.env.REDIS_URL;
    delete process.env.AGENT_TASK_INLINE;
    process.env.AGENT_TASK_STORE_DIR = taskStoreDir;
    process.env.ENTERPRISE_EXECUTION_STORE_DIR = path.join(taskStoreDir, 'graphs');
    clearAgentTaskModules();
    restorePersistence = installAgentTaskPersistenceMock();
  });

  afterEach(() => {
    if (restorePersistence) restorePersistence();
    clearAgentTaskModules();
    if (restoreOpenAI) restoreOpenAI();
    fs.rmSync(taskStoreDir, { recursive: true, force: true });
    restoreEnv();
    auth.restore();
  });

  test('POST /api/agent/task preserves the 100 controls without accepting an unverified implementation', async () => {
    const app = buildRouteTestApp('/api/agent', reloadModule('../src/routes/agent-task'));
    const goal = 'Implementa 100 mejoras en el backend, mejora el cerebro del software y aplica pruebas e2e';
    const res = await request(app)
      .post('/api/agent/task')
      .set('Authorization', auth.authHeader)
      .send({
        goal,
        disableMemory: true,
        scopeMode: 'global',
        maxSteps: 4,
        maxRuntimeMs: 60000,
      });

    const { snapshot, progress, done } = readControlPlane(res, auth.user.id, goal);
    // A passing synthetic micro-test cannot prove actual backend changes.
    assert.equal(done.stoppedReason, 'verification_failed');
    assert.equal(snapshot.status, 'failed');
    assert.match(snapshot.stats.stoppedReason, /^verification_failed(?:$|:)/);
    assert.equal(snapshot.agenticOperatingCore.cognitive_improvements.active_controls.length, 100);
    for (const { agenticOperatingCore, enterpriseRuntimeProfile } of [snapshot, progress]) {
      assert.equal(agenticOperatingCore.cognitive_improvements.summary.totalControlCount, 100);
      assert.equal(agenticOperatingCore.cognitive_improvements.summary.activeControlCount, 100);
      assert.equal(enterpriseRuntimeProfile.agenticOperatingCore.cognitiveImprovementCount, 100);
      assert.ok(agenticOperatingCore.validation.deterministic_checks.includes('cognitive.e2e-user-journey-probe'));
    }
  });

  test('POST /api/agent/task persists the universal 1000-agent fabric for broad autonomous requests', async () => {
    const app = buildRouteTestApp('/api/agent', reloadModule('../src/routes/agent-task'));
    const goal = 'Ciclo agentico para todo con 1000 agentes para entender contexto, programar, validar y no terminar hasta lograrlo';
    const res = await request(app)
      .post('/api/agent/task')
      .set('Authorization', auth.authHeader)
      .send({
        goal,
        disableMemory: true,
        scopeMode: 'global',
        maxSteps: 4,
        maxRuntimeMs: 60000,
      });

    const { snapshot, progress, done } = readControlPlane(res, auth.user.id, goal);
    assert.equal(done.stoppedReason, 'finalized');
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.stats.stoppedReason, 'finalized');
    for (const { executionProfile, agenticOperatingCore, enterpriseRuntimeProfile } of [snapshot, progress]) {
      assert.equal(executionProfile.universalAgents.summary.totalAgentCount, 1000);
      assert.equal(executionProfile.universalAgents.summary.universalAgentRequest, true);
      assert.equal(agenticOperatingCore.universal_agents.summary.totalAgentCount, 1000);
      assert.equal(agenticOperatingCore.universal_agents.summary.allCyclePhasesCovered, true);
      assert.equal(enterpriseRuntimeProfile.agenticOperatingCore.universalAgentCatalogCount, 1000);
      assert.ok(agenticOperatingCore.validation.deterministic_checks.includes('universal_agents.catalog_1000'));
    }
  });
});
