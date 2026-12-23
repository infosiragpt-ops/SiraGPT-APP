'use strict';

const { test, before, after, beforeEach } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { documentApp } = require('./helpers/document-chat-http.cjs');
const { app, db } = documentApp();

// Real Express document and discovery routes, AgentRunner, F4 and F8.
// Per-file doubles provide the account, storage, model, sandbox and queue.
// No command, file write, external provider or Redis connection is needed.
function stub(name, exports) {
  const file = require.resolve(name);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const seen = [];
const effects = [];
let enabled = false;
let revokeDuringRead = false;
let unavailable = false;
let server;
let sequence = 0;
const scope = { userId: 'owner', chatId: 'alpha' };
const prompt = 'Crea un documento Word sobre energía solar';
const memory = 'Documento Word con Nimbo';
const account = () => ({ settings: { capabilities: { memories: enabled } } });
const env = { SIRAGPT_AGENT_MEMORY: '1', SIRAGPT_AGENT_MCP: '0', SIRAGPT_AGENT_SKILLS: '0' };
const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
Object.assign(process.env, env);

db.user = { findUnique: async ({ where }) => {
  effects.push('settings');
  if (unavailable) throw new Error('offline');
  return where.id === scope.userId ? account() : null;
} };
db.generatedArtifact = { findFirst: async () => null, findMany: async () => [] };
stub('../src/services/doc-agent/sandbox', {
  createSandbox: async () => ({
    driver: 'remote', runtime: 'fake', listFiles: async () => [], collectOutputs: async () => [], destroy: async () => {},
  }),
});
stub('../src/services/long-term-memory', {
  recallFacts: async userId => {
    effects.push('facts');
    if (revokeDuringRead) enabled = false;
    return [{ userId, text: memory, score: 0.97 }];
  },
});
stub('../src/services/rag-service', {
  retrieve: async userId => { effects.push('episodes'); return [{ userId, text: memory, score: 0.92 }]; },
  ingest: async () => { effects.push('write'); },
});
stub('../src/services/memory/vault', {
  list: async () => {
    effects.push('catalog');
    if (revokeDuringRead) enabled = false;
    return [{ text: memory }];
  },
});
const client = { chat: { completions: { create: async payload => {
  seen.push(JSON.stringify(payload.messages));
  // Deliberately stop at model input. No file is created or claimed.
  return { choices: [{ message: { content: 'Prueba sin artefacto.' } }] };
} } } };

// Replace the HTTP helper's dummy runner with the real implementation.
delete require.cache[require.resolve('../src/services/agent-runner')];
const runner = require('../src/services/agent-runner');
const runDocument = runner.runAgentRunnerForDocRoute;
require('../src/services/chat-skills').selectedSkillsSuffix = () => '';
runner.runAgentRunnerForDocRoute = options => runDocument({
  ...options, client, model: 'test', driver: 'remote', pickedModel: null, maxIterations: 1,
});
const { documentMemoryOptions } = require('../src/services/memory/automatic');
const { createChatSkillsRouter } = require('../src/routes/chat-skills');
app.use('/api/skills', createChatSkillsRouter({
  skills: { discoverSkills: ({ memoryText }) => ({ personalized: memoryText.includes('Nimbo') }) },
}));
const url = path => 'http://127.0.0.1:' + server.address().port + '/api/' + path;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(async () => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});
beforeEach(() => {
  enabled = true;
  revokeDuringRead = unavailable = false;
  seen.length = effects.length = 0;
});

for (const [condition, flags, recalled, consulted] of [
  ['disabled account', { enabled: false }, false, false],
  ['pending local opt-out', { disableMemory: true }, false, false],
  ['user lookup unavailable', { unavailable: true }, false, false],
  ['opt-out during recall', { revoke: true }, false, true],
  ['standalone', { standalone: true }, false, false],
  ['enabled account', {}, true, true],
]) {
  test('document HTTP /generate and F8, ' + condition, async () => {
    enabled = flags.enabled !== false;
    unavailable = Boolean(flags.unavailable);
    revokeDuringRead = Boolean(flags.revoke);
    const response = await fetch(url('doc/generate'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt, format: 'docx', chatId: scope.chatId, idempotencyKey: 'qa-doc-memory-00' + (++sequence),
        disableMemory: flags.disableMemory === true,
        ...(flags.standalone ? { inputScope: 'standalone' } : {}),
      }),
    });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.doesNotMatch(stream, /Nimbo/);
    assert.ok(seen.length > 0);
    assert.equal(seen.some(body => body.includes('Nimbo')), recalled);
    assert.equal(effects.includes('facts'), consulted);
    assert.equal(effects.includes('episodes'), consulted);
    assert.equal(effects.includes('write'), false);
    if (flags.standalone || flags.disableMemory) assert.deepEqual(effects, []);
  });
}

for (const active of [false, true]) {
  test('F4 specialists preserve the parent memory policy, enabled=' + active, async () => {
    enabled = active;
    const { runOrchestratorForChat } = require('../src/services/agent-runner/orchestrator');
    const policy = await documentMemoryOptions(db, scope);
    const result = await runOrchestratorForChat({
      ...scope, ...policy, prisma: db, client, driver: 'remote', model: 'test',
      instruction: 'Analiza la energía solar y crea un documento Word',
      plannerFn: async () => ({ nodes: [{
        id: 'solo', role: 'researcher', goal: 'Analiza la energía solar para el documento Word',
        dependsOn: [], budget: { maxIterations: 3, maxTokens: 20000 },
      }] }),
      persist: async () => [],
    });
    assert.equal(result.stoppedReason, 'no_output');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].includes('Nimbo'), active);
    assert.equal(effects.includes('facts'), active);
    assert.equal(effects.includes('write'), false);
  });
}

test('queued document admission carries a veto, not a grant or a serialized store', async () => {
  const { enqueueAgentRunnerJob, startAgentRunnerWorker } = require('../src/services/agent-runner/queue');
  const { persistEpisode } = require('../src/services/agent-runner/memory');
  let job;
  let processJob;
  let revokeBeforeDelivery = false;
  class QueueImpl {
    async add(_, data, { jobId }) { job = { id: jobId, data: structuredClone(data) }; return job; }
  }
  class WorkerImpl {
    constructor(_, fn) { processJob = fn; }
    async close() {}
  }
  startAgentRunnerWorker({
    WorkerImpl, subscribeCancel: () => () => {}, publish: async () => {},
    run: async ({ memoryStore, persistMemory }) => {
      const items = await memoryStore.recall({ ...scope, query: prompt });
      if (revokeBeforeDelivery) enabled = false;
      const { stored } = await persistEpisode({
        ...scope, store: memoryStore, instruction: prompt, persist: persistMemory,
      });
      return { ok: true, items: items.length, stored, artifacts: [] };
    },
  });
  const submit = async () => {
    const policy = await documentMemoryOptions(db, scope);
    await enqueueAgentRunnerJob({ ...scope, ...policy, instruction: prompt }, { QueueImpl });
    assert.ok(!Object.hasOwn(job.data, 'memoryStore'));
    assert.ok(!Object.hasOwn(job.data, 'settings'));
  };
  const execute = async (items, stored) => {
    const answer = await processJob(job);
    assert.deepEqual([answer.items, answer.stored], [items, stored]);
  };
  enabled = false;
  await submit();
  assert.equal(job.data.disableMemory, true);
  enabled = true;
  await execute(0, 0);
  await submit();
  enabled = false;
  await execute(0, 0);
  enabled = true;
  await submit();
  revokeBeforeDelivery = true;
  await execute(2, 0);
  assert.equal(effects.includes('write'), false);
  enabled = true;
  revokeBeforeDelivery = false;
  await submit();
  await execute(2, 1);
  assert.equal(effects.filter(e => e === 'write').length, 1);
});

test('skill recommendations honor account consent, local restriction, outage and revocation during ranking', async () => {
  for (const [active, local, down, revoke, used] of [
    [false, false, false, false, false],
    [true, true, false, false, false],
    [true, false, true, false, false],
    [true, false, false, true, false],
    [true, false, false, false, true],
  ]) {
    effects.length = 0;
    enabled = active;
    unavailable = down;
    revokeDuringRead = revoke;
    const response = await fetch(url('skills/discover' + (local ? '?disableMemory=1' : '')));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const data = await response.json();
    assert.equal(data.memoryUsed, used);
    assert.equal(data.personalized, used);
    assert.equal(effects.includes('catalog'), revoke || used);
    if (local) assert.deepEqual(effects, []);
  }
});

test('F8 rechecks the account under the RAG lock after embedding, without restricting manual ingestion', async t => {
  const { persistEpisode, episodeCollectionFor } = require('../src/services/agent-runner/memory');
  const { runWithLock } = require('../src/services/agents/mutex');
  const collection = episodeCollectionFor(scope.userId);
  const modules = ['rag-service', 'rag-store', 'embedding-provider'].map(file => require.resolve('../src/services/' + file));
  const originals = modules.map(key => require.cache[key]);
  t.after(() => modules.forEach((key, i) => {
    if (originals[i]) require.cache[key] = originals[i];
    else delete require.cache[key];
  }));
  const writes = [];
  const embeddings = [];
  stub('../src/services/rag-store', {
    appendChunks: async (userId, collection) => { writes.push({ userId, collection }); },
    trim: async () => ({ removedSources: [] }),
    stats: async () => ({ chunks: writes.length }),
  });
  stub('../src/services/embedding-provider', {
    isAvailable: () => true,
    expectedSpace: () => 'fixture',
    embed: async texts => { embeddings.push(...texts); return texts.map(() => [0.4]); },
  });
  delete require.cache[modules[0]];
  const rag = require('../src/services/rag-service');
  const { memoryStore } = await documentMemoryOptions(db, scope);
  const save = instruction => persistEpisode({ ...scope, store: memoryStore, instruction });
  let waiting;
  await runWithLock('rag:' + scope.userId + ':' + collection, async () => {
    waiting = save('Caso con revocación');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(embeddings.length, 1);
    assert.deepEqual(writes, []);
    enabled = false;
  });
  assert.deepEqual(await waiting, { stored: 0 });
  assert.deepEqual(writes, []);
  assert.equal((await rag.ingest(scope.userId, 'manual', [{ text: 'Consulta manual' }])).chunksAdded, 1);
  enabled = true;
  assert.deepEqual(await save('Caso permitido'), { stored: 1 });
  assert.deepEqual(writes, [{ userId: scope.userId, collection: 'manual' }, { userId: scope.userId, collection }]);
});

test('optional gateway checks automatic recall and indexing without blocking manual notes', async t => {
  const { recallForTurn } = require('../src/services/agent-runner/memory');
  const writes = [];
  stub('../src/services/memory-search-persist', {
    persistEpisode: row => { writes.push(row); return { indexed: 1 }; },
  });
  const gateway = require('../src/routes/gateway');
  app.use('/api/gateway', require('../src/middleware/auth').authenticateToken, gateway);
  const post = (path, data) => fetch(url('gateway/' + path), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  let activeAfterRecall;
  t.mock.method(runner, 'executeAgentRunnerTurn', async args => {
    const rows = await recallForTurn({
      userId: args.userId, chatId: args.chatId, query: prompt, store: args.memoryStore,
    });
    seen.push(rows.some(row => row.text.includes('Nimbo')));
    enabled = activeAfterRecall;
    return { ok: true, summary: 'Resumen solar' };
  });
  for (const [active, local, down, next, recall, write] of [
    [false, false, false, true, false, false],
    [true, true, false, true, false, false],
    [true, false, true, true, false, false],
    [true, false, false, false, true, false],
    [true, false, false, true, true, true],
  ]) {
    enabled = active;
    unavailable = down;
    activeAfterRecall = next;
    writes.length = seen.length = 0;
    const body = { sessionKey: 'solar', surface: 'chat', message: prompt, disableMemory: local };
    const response = await post('agent', body);
    assert.equal(response.status, 202);
    const { runId } = await response.json();
    const result = await gateway.gateway.waitForRun(runId, 2000, scope.userId);
    assert.equal(result.ok, true);
    assert.deepEqual(seen, [recall]);
    assert.deepEqual(writes.map(row => row.userId), write ? [scope.userId] : []);
  }
  enabled = activeAfterRecall = true;
  writes.length = seen.length = 0;
  const veto = {
    sessionKey: 'solar-2', surface: 'chat', message: prompt, disableMemory: true,
    idempotencyKey: 'same-turn',
  };
  const first = await (await post('agent', veto)).json();
  const replay = await (await post('agent', veto)).json();
  assert.ok(first.runId);
  assert.equal(replay.runId, first.runId);
  assert.equal((await post('agent', { ...veto, disableMemory: false })).status, 409);
  await gateway.gateway.waitForRun(first.runId, 2000, scope.userId);
  assert.deepEqual(seen, [false]);
  assert.deepEqual(writes, []);
  const rpc = await gateway.gateway.handleFrame(
    { userId: scope.userId, handshakeDone: true },
    { type: 'req', id: 'fixture-rpc', method: 'agent', params: { ...veto, idempotencyKey: 'rpc-turn' } },
  );
  assert.equal(rpc.ok, true);
  await gateway.gateway.waitForRun(rpc.payload.runId, 2000, scope.userId);
  assert.deepEqual(seen, [false, false]);
  assert.deepEqual(writes, []);
  enabled = false;
  writes.length = 0;
  const manual = await post('memory', { text: 'Nota explícita', chatId: 'alpha' });
  assert.equal(manual.status, 201);
  assert.deepEqual(writes, [{ ...scope, text: 'Nota explícita' }]);
});
