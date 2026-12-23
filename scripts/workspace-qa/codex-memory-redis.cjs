'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { load, redis } = require('./private-store.cjs');
const { Queue, Worker } = load('bullmq');

// Real job transport, worker, processor and independent admission reader.
// The native planner is paused before it would call a model. A small Prisma
// double supplies the current owner, run status and profile preference.
test('Apps checks memory consent on an active plan, a separate approver and a restored worker', { timeout: 30_000 }, async t => {
  const connect = await redis(t);
  const owner = 'qa-owner';
  const project = { id: 'qa-project', userId: owner, name: 'Solar' };
  const runs = new Map();
  let enabled = true;
  let tick = 1_750_000_000_000;
  const prisma = {
    user: { findUnique: async ({ where }) => where.id === owner
      ? { settings: { capabilities: { memories: enabled } } } : null },
    codexProject: { findUnique: async ({ where }) =>
      where.id === project.id && where.userId === owner ? project : null },
    codexRun: {
      findUnique: async ({ where }) => runs.has(where.id) ? { ...runs.get(where.id) } : null,
      updateMany: async ({ where, data }) => {
        const row = runs.get(where.id);
        if (!row || row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
  const db = load.resolve('./src/config/database');
  require.cache[db] = { id: db, filename: db, loaded: true, exports: prisma };
  const queue = load('./src/services/codex/run-queue');
  const { processCodexRunJob } = load('./src/services/codex/run-processor');
  const { admissionVeto } = load('./src/services/codex/user-memory');
  const env = { NODE_ENV: 'test', CODEX_IMPLEMENTER_ADAPTER: 'native' };
  const name = 'apps-memory-qa';
  const connections = [connect(), connect(), connect()];
  const producer = new Queue(name, { connection: connections[0] });
  const approval = new Queue(name, { connection: connections[1] });
  queue.__setQueueForTests(producer);
  const veto = planRun => admissionVeto({
    userId: owner, prisma, env, planRun, queue: { peekCodexJob: key => approval.getJob(key) },
  });
  let gate;
  let starts = 0;
  const handler = queue.createDefaultCodexJobHandler({
    env,
    processRun: args => processCodexRunJob({
      ...args, prisma, runner: {}, clock: () => new Date(tick += 100),
      eventStore: { appendEvent: async () => {}, listEvents: async () => [] },
      runAgentLoop: async ({ run, deps }) => {
        starts++;
        gate.started = { id: run.id, veto: deps.disableMemory };
        await gate.blocked;
        return { status: 'waiting_approval' };
      },
    }),
  });
  const worker = new Worker(name, handler, { connection: connections[2], concurrency: 1 });
  const failures = [];
  worker.on('failed', (_job, error) => failures.push(error));
  worker.on('error', error => failures.push(error));
  async function waitFor(check) {
    for (let i = 0; i < 300; i++) {
      if (failures.length) throw failures[0];
      if (await check()) return;
      await delay(15);
    }
    throw Error('Apps worker did not reach its expected state');
  }

  async function exercise(id, disableMemory, active, expected, restored = false) {
    enabled = active;
    gate = {};
    gate.blocked = new Promise(resolve => { gate.release = resolve; });
    // Boot recovery can leave the previous attempt retained under id.
    const jobId = restored ? id + '-restored' : id;
    const row = { id, projectId: project.id, userId: owner, mode: 'plan', status: 'queued', jobId, prompt: 'Panel solar' };
    runs.set(id, row);
    const job = await queue.enqueueCodexRun({
      runId: id, jobId, disableMemory,
    });
    await waitFor(() => gate.started);
    assert.deepEqual(gate.started, { id, veto: expected });
    const read = await approval.getJob(job.id);
    assert.equal(await read.getState(), 'active');
    assert.deepEqual(read.data, {
      runId: id, disableMemory: disableMemory !== false,
      ...(!expected ? { planCheckedAt: row.startedAt.getTime() } : {}),
    });
    enabled = true;
    assert.equal(await veto(row), expected, 'check while the worker is active');
    gate.release();
    await waitFor(async () => await read.getState() === 'completed');
    assert.equal(row.status, 'waiting_approval');
    assert.equal(await veto(row), expected, 'check after completion from another connection');
    enabled = false;
    assert.equal(await veto(row), true, 'the current profile can always veto admission');
    return row;
  }

  try {
    await worker.waitUntilReady();
    await exercise('plan-local', true, true, true);
    await exercise('plan-profile', false, false, true);
    const allowed = await exercise('plan-resume', false, true, false);
    const restored = await exercise('plan-resume', undefined, true, true, true);
    assert.notEqual(restored.startedAt.getTime(), allowed.startedAt.getTime());
    assert.equal(await veto({ ...restored, jobId: allowed.id }), true, 'a stale worker receipt cannot restore consent');
    assert.equal(starts, 4);
    assert.deepEqual(failures, []);
  } finally {
    gate?.release();
    queue.__setQueueForTests(null);
    await worker.close(true);
    await Promise.all([producer.close(), approval.close()]);
    for (const connection of connections) connection.disconnect();
  }
});
