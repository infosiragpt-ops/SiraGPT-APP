'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { executeAgentRunnerTurn, runAgentRunnerForChat } = require('../src/services/agent-runner');
const { runOrchestratorForChat } = require('../src/services/agent-runner/orchestrator');
const { enqueueAgentRunnerJob } = require('../src/services/agent-runner/queue');

const flush = () => new Promise(resolve => setImmediate(resolve));
const turn = { instruction: 'Crea un Word con esta información e incorpora esta gráfica.',
  userId: 'owner', chatId: 'isolated', forceSync: true, driver: 'local' };
const observe = promise => promise.then(value => value, error => error);
const ids = ['alpha', 'beta'];
const metadata = [
  { id: 'alpha', relativePath: 'Carpeta/Norte/informe.md', privateDetail: 'excluded' },
  { id: 'beta', relativePath: 'Carpeta/Sur/informe.md', extra: 'excluded' },
  { id: 'extra', relativePath: 'Carpeta/Otra/informe.md' },
];

test('a delayed conversation read cannot hold the whole chat or dispatch after the caller deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 8_000_000 });
  const blocked = Promise.withResolvers();
  let reads = 0, modelCalls = 0, result, next;
  const params = { ...turn, turnDeadlineMs: 125, prisma: { chat: {
    findFirst: () => { reads++; return blocked.promise; },
  } }, client: { chat: { completions: { create: () => { modelCalls++; throw new Error('late launch'); } } } } };
  const first = observe(executeAgentRunnerTurn(params)).then(value => { result = value; });
  const follower = observe(executeAgentRunnerTurn({ ...turn, instruction: 'Crea un archivo' })).then(value => { next = value; });
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(next, undefined);
    t.mock.timers.tick(125);
    await flush();
    assert.equal(result?.stoppedReason, 'turn_deadline');
    assert.equal(next?.stoppedReason, 'no_llm');
  } finally {
    blocked.resolve(null);
    await Promise.all([first, follower]);
  }
  assert.equal(modelCalls, 0);
});

for (const run of [runAgentRunnerForChat, runOrchestratorForChat]) {
  test(run.name + ' stops waiting for attachment rows on cancellation without a late planner or model call', async () => {
    const gate = Promise.withResolvers(), stop = new AbortController();
    let result, calls = 0, reads = 0;
    const count = () => { calls++; throw new Error('late launch'); };
    const promise = observe(run({ ...turn, fileIds: ids, signal: stop.signal,
      client: { chat: { completions: { create: count } } }, plannerFn: count,
      prisma: { file: { findMany: () => { reads++; return gate.promise; } } },
    })).then(value => { result = value; });
    try {
      await flush();
      assert.equal(reads, 1);
      stop.abort();
      await flush();
      assert.equal(result?.name, 'AbortError');
      assert.equal(getEventListeners(stop.signal, 'abort').length, 0);
    } finally {
      gate.resolve([]);
      await promise;
    }
    await flush();
    assert.equal(calls, 0);
  });

  test(run.name + ' never substitutes a previous delivery for unavailable selected files', async () => {
    let reads = 0, calls = 0;
    const count = () => { calls++; throw new Error('model should not be reached'); };
    const prisma = { file: { findMany: async ({ where }) => {
      reads++;
      assert.deepEqual(where, { id: { in: ids }, userId: 'owner' });
      return [];
    } } };
    const out = await observe(run({ ...turn, prisma, fileIds: ids, plannerFn: count,
      client: { chat: { completions: { create: count } } } }));
    assert.equal(reads, 1);
    assert.equal(calls, 0);
    assert.equal(out.stoppedReason, 'selected_files_unavailable');
    assert.deepEqual(out.artifacts, []);
    assert.equal(out.ok, false);
  });
}

test('only validated relative paths of selected IDs survive a document job round trip', async () => {
  let sent;
  class Producer {
    async add(name, data, options) {
      sent = JSON.parse(JSON.stringify(data));
      return { id: options.jobId };
    }
  }
  await enqueueAgentRunnerJob({ ...turn, fileIds: ids, fileMetadata: metadata },
    { QueueImpl: Producer, connection: {} });
  assert.deepEqual(sent.fileMetadata, metadata.slice(0, 2).map(({ id, relativePath }) => ({ id, relativePath })));
  assert.ok(!JSON.stringify(sent).includes('excluded'));
});

test('the planner names staged files exactly as specialists will see them in their folders', async () => {
  let names;
  await runOrchestratorForChat({ ...turn, client: {},
    attachedFiles: metadata.slice(0, 2).map(({ id, relativePath }) =>
      ({ fileId: id, relativePath, name: 'informe.md', buffer: Buffer.from(id) })),
    plannerFn: ({ fileNames }) => { names = fileNames; return { nodes: [] }; },
  });
  assert.deepEqual(names, ['Carpeta/Norte/informe.md', 'Carpeta/Sur/informe.md']);
});

test('real local reads preserve both folders alongside an earlier same-named receipt and refuse a partial selection', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { prepareTurnSources } = require('../src/services/agent-runner/turn-sources');
  const { loadFilesByIds } = require('../src/services/agent-runner');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-folders-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const rows = await Promise.all([...ids, 'past'].map(async id => {
    const file = path.join(root, id + '.md');
    await fs.writeFile(file, 'synthetic ' + id);
    return { id, path: file, userId: turn.userId, chatId: turn.chatId, filename: 'informe.md', originalName: 'informe.md' };
  }));
  let previous = 0;
  const prisma = {
    file: { findMany: async ({ where }) => {
      assert.deepEqual(where, { id: { in: ids }, userId: turn.userId });
      return [rows[1], rows[0]];
    } },
    generatedArtifact: { findMany: async ({ where }) => {
      previous++;
      assert.deepEqual(where, { userId: turn.userId, chatId: turn.chatId });
      return [rows[2]];
    } },
  };
  const source = { ...turn, instruction: 'Compara los dos informes por carpeta.', prisma,
    fileIds: [...ids, ids[0]], fileMetadata: metadata };
  const out = await prepareTurnSources(source, loadFilesByIds);
  assert.equal(out.priorArtifactId, 'past');
  assert.deepEqual(out.sourceFiles.map(f => [f.relativePath || f.name, f.buffer.toString()]), [
    ['informe.md', 'synthetic past'], ['Carpeta/Norte/informe.md', 'synthetic alpha'],
    ['Carpeta/Sur/informe.md', 'synthetic beta'],
  ]);
  await fs.unlink(rows[1].path);
  await assert.rejects(prepareTurnSources(source, loadFilesByIds), { code: 'selected_files_unavailable' });
  assert.equal(previous, 1, 'a missing explicit input must stop before consulting old receipts');
  assert.equal(await fs.readFile(rows[0].path, 'utf8'), 'synthetic alpha');
});

test('a folder label cannot change a selected file extension or introduce a dot segment', () => {
  const { sanitizeUploadRelativePath } = require('../src/services/agent-runner/artifacts');
  assert.equal(sanitizeUploadRelativePath('Carpeta/Legal/mal.pdf', 'informe.md', 0), 'Carpeta/Legal/informe.md');
  for (const unsafe of ['Carpeta/../informe.md', '/absolute/informe.md', 'C:/ruta/informe.md']) {
    assert.equal(sanitizeUploadRelativePath(unsafe, 'informe.md', 0), 'informe.md');
  }
});
