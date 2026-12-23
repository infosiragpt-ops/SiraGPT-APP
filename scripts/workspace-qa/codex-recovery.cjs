'use strict';

// Two separate Node processes, one private PostgreSQL cluster, one socket-
// only Redis, a BullMQ worker and the production run processor. No model,
// build, project command, account or public listener participates.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { load, postgres, redis, recoveryClient } = require('./private-store.cjs');
const { installTables } = require('./coding-tables.cjs');
const { Queue, Worker } = load('bullmq');

const name = 'codex-restart-fixture';
const env = { NODE_ENV: 'test', CODEX_AGENT_V2: '1', CODEX_IMPLEMENTER_ADAPTER: 'native' };

function services(db, transport) {
  const config = load.resolve('./src/config/database');
  require.cache[config] = { id: config, filename: config, loaded: true, exports: db };
  const queue = load('./src/services/codex/run-queue');
  queue.__setQueueForTests(transport);
  const events = load('./src/services/codex/event-store');
  const eventStore = {
    appendEvent: (id, type, data) => events.appendEvent(id, type, data, { prisma: db, publish: async () => {} }),
    listEvents: id => events.listEvents(id, { prisma: db }),
  };
  const { recoverCodexRunsAfterBoot } = load('./src/services/codex/boot-recovery');
  const sweep = (overrides = {}) => recoverCodexRunsAfterBoot({ prisma: db, queue, env, eventStore, ...overrides });
  return { queue, eventStore, sweep };
}

async function peer({ pgSocket, redisSocket }) {
  const db = recoveryClient(pgSocket);
  assert.match(redisSocket, /^\/tmp\/sira-redis-[a-zA-Z0-9]{6}\/redis\.sock$/);
  const dir = fs.lstatSync(path.dirname(redisSocket));
  assert.ok(dir.isDirectory() && dir.uid === process.getuid() && !(dir.mode & 0o077));
  assert.ok(fs.lstatSync(redisSocket).isSocket());
  const Redis = load('ioredis');
  const connection = new Redis({ path: redisSocket, maxRetriesPerRequest: null });
  const producer = new Queue(name, { connection });
  try {
    const { sweep } = services(db, producer);
    // Hold both replicas AFTER reading their snapshots. Both must see the
    // same orphaned jobs and contend for the same physical rows.
    const observed = {
      codexEvent: db.codexEvent,
      codexRun: {
        async findMany(options) {
          const rows = await db.codexRun.findMany(options);
          if (options.where.status === 'queued') {
            const release = new Promise(resolve => process.once('message', resolve));
            process.send({ ready: process.pid });
            await release;
          }
          return rows;
        },
        updateMany: options => db.codexRun.updateMany(options),
      },
    };
    return await sweep({ prisma: observed });
  } finally {
    await producer.close();
    connection.disconnect();
    await db.$disconnect();
  }
}

async function raceBoot(pgSocket, redisSocket) {
  const children = [];
  function replica() {
    const child = fork(__filename, ['--peer'], {
      execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
      env: { ...process.env, NODE_ENV: 'test' },
    });
    children.push(child);
    const ready = Promise.withResolvers();
    const completed = Promise.withResolvers();
    const fail = error => { ready.reject(error); completed.reject(error); };
    completed.promise.catch(() => {});
    let result;
    child.on('error', fail);
    child.on('exit', code => {
      if (code || !result) fail(new Error('Recovery peer exited without a receipt'));
      else completed.resolve(result);
    });
    child.on('message', value => {
      if (value.ready) ready.resolve(value.ready);
      if (value.result) result = value.result;
    });
    child.send({ pgSocket, redisSocket });
    return { ready: ready.promise, done: completed.promise };
  }
  const timer = setTimeout(() => { for (const child of children) child.kill(); }, 30_000);
  try {
    const peers = [replica(), replica()];
    const pids = await Promise.all(peers.map(handle => handle.ready));
    assert.equal(new Set(pids).size, 2);
    for (const child of children) child.send('go');
    return await Promise.all(peers.map(handle => handle.done));
  } finally {
    clearTimeout(timer);
    for (const child of children) if (child.exitCode === null && !child.killed) child.kill();
  }
}

async function until(predicate, message) {
  for (let i = 0; i < 500; i++) {
    if (await predicate()) return;
    await delay(15);
  }
  assert.fail(message);
}

if (process.argv[2] === '--peer' && typeof process.send === 'function') {
  process.once('message', options => peer(options).then(
    result => { process.send({ result }, () => process.disconnect()); },
    error => { console.error(error); process.exitCode = 1; process.disconnect(); },
  ));
} else {
  const { test } = require('node:test');
  test('Coding recovery reserves one delivery across two simultaneous boots', { timeout: 90_000 }, async t => {
    const pg = await postgres(t);
    const { db, sql, pgSocket } = await pg(t, 'codex_recovery');
    await installTables(sql);
    const connect = await redis(t);
    const connection = connect();
    const consumer = connect();
    const producer = new Queue(name, { connection });
    const { queue, eventStore, sweep } = services(db, producer);
    const { processCodexRunJob } = load('./src/services/codex/run-processor');
    const get = id => db.codexRun.findUnique({ where: { id } });
    const add = (id, status, jobId = id) => db.codexRun.create({ data: {
      id, status, jobId, mode: 'plan', projectId: 'code-project', userId: 'code-user', prompt: 'Cuaderno de ejemplo',
    } });
    const release = Promise.withResolvers();
    const starts = [];
    const failures = [];
    const handler = queue.createDefaultCodexJobHandler({
      env,
      processRun: args => processCodexRunJob({
        ...args, prisma: db, eventStore, runner: {},
        runAgentLoop: async ({ run, deps }) => {
          starts.push({ id: run.id, jobId: run.jobId, veto: deps.disableMemory });
          if (run.id === 'live') await release.promise;
          return { status: 'waiting_approval' };
        },
      }),
    });
    const worker = new Worker(name, handler, { connection: consumer, concurrency: 1, stalledInterval: 400 });
    worker.on('failed', (job, error) => failures.push([job?.id, error.message]));
    try {
      await worker.waitUntilReady();
      // A retained dead job under the original id would make add(id) a no-op.
      const retained = await queue.enqueueCodexRun({ runId: 'lost' });
      await until(async () => await retained.getState() === 'completed', 'retained receipt');
      await add('live', 'queued');
      await queue.enqueueCodexRun({ runId: 'live' });
      await until(() => starts.length, 'live worker must start');
      const original = await get('live');
      assert.equal(original.status, 'running');
      await add('interrupted', 'running');
      await add('lost', 'queued');
      await add('pending', 'queued', 'pending-permission-3');
      await queue.enqueueCodexRun({ runId: 'pending', jobId: 'pending-permission-3' });
      await add('done', 'done');
      await add('cancelled', 'cancelled');

      const peers = await raceBoot(pgSocket, connection.options.path);
      assert.equal(peers[0].resumedRunning + peers[1].resumedRunning, 1);
      assert.equal(peers[0].reenqueuedQueued + peers[1].reenqueuedQueued, 1);
      assert.deepEqual(await get('live'), original);
      assert.equal((await get('done')).status, 'done');
      assert.equal((await get('cancelled')).status, 'cancelled');
      assert.equal(await producer.getActiveCount(), 1);
      assert.equal(await producer.getWaitingCount(), 3);
      const expected = new Map();
      for (const id of ['pending', 'lost', 'interrupted']) {
        const { jobId } = await get(id);
        assert.ok(jobId && jobId !== id && !jobId.includes(':'));
        const job = await producer.getJob(jobId);
        assert.equal(await job.getState(), 'waiting');
        assert.deepEqual(job.data, { runId: id, disableMemory: true });
        expected.set(id, jobId);
      }
      assert.equal(expected.get('pending'), 'pending-permission-3');
      assert.equal((await eventStore.listEvents('interrupted')).filter(e => e.type === 'run_status').length, 1);
      const again = await sweep();
      assert.equal(again.resumedRunning + again.reenqueuedQueued, 0);
      assert.equal(await producer.getWaitingCount(), 3);
      const stale = await handler({ id: 'lost', data: { runId: 'lost', disableMemory: false } });
      assert.ok(stale.claimLost && stale.skipped);
      assert.equal((await get('lost')).status, 'queued');
      assert.equal(starts.length, 1);
      release.resolve();
      await until(async () => (await producer.getCompletedCount()) === 5 || failures.length, 'four workers must finish');
      assert.deepEqual(failures, []);
      assert.deepEqual(starts.map(s => s.id).sort(), ['interrupted', 'live', 'lost', 'pending']);
      for (const start of starts) {
        assert.equal(start.jobId, expected.get(start.id) || start.id);
        assert.equal(start.veto, true);
        assert.equal((await get(start.id)).status, 'waiting_approval');
        const events = await eventStore.listEvents(start.id);
        assert.equal(events.filter(e => e.type === 'run_status' && e.data.status === 'running').length, 1);
      }
      t.diagnostic('2 boot processes · 1 active protected · 1 pending retained · 2 recovered · 1 stale rejected · 4 distinct starts');

      // Acquire a real lock and abandon it without acknowledging the job.
      // The restarting peer must respect the lock, then the redelivery
      // must reserve one new attempt after BullMQ detects the stall.
      await worker.close();
      await add('dropped', 'running');
      const dropped = await queue.enqueueCodexRun({ runId: 'dropped' });
      const abandoned = new Worker(name, null, {
        connection: consumer, autorun: false, skipLockRenewal: true, lockDuration: 650,
      });
      try {
        const locked = await abandoned.getNextJob('abandoned-claim', { block: false });
        assert.equal(locked.id, dropped.id);
      } finally { await abandoned.close(true); }
      assert.equal(await dropped.getState(), 'active');
      assert.equal((await sweep()).resumedRunning, 0);
      assert.equal((await get('dropped')).status, 'running');
      const resume = new Worker(name, handler, {
        connection: consumer, concurrency: 1, stalledInterval: 400, lockDuration: 10_000,
      });
      resume.on('failed', (job, error) => failures.push([job?.id, error.message]));
      resume.on('stalled', id => t.diagnostic('BullMQ stall detected for ' + id));
      resume.on('completed', (job, result) => t.diagnostic('Completed ' + job.id + ' as ' + result?.status));
      try {
        await until(async () => (await get('dropped')).status === 'waiting_approval' || failures.length,
          'the stalled delivery must resume the interrupted run');
        assert.deepEqual(failures, []);
        assert.equal((await get('dropped')).jobId, 'dropped-boot-r1');
        assert.equal((await queue.peekCodexJob('dropped')).stalledCounter, 1);
        assert.deepEqual(starts.filter(start => start.id === 'dropped'), [
          { id: 'dropped', jobId: 'dropped-boot-r1', veto: true },
        ]);
        t.diagnostic('1 abandoned BullMQ lock · 1 stall redelivery · 1 resumed attempt');
      } finally { await resume.close(); }
    } finally {
      release.resolve();
      await worker.close(true);
      await producer.close();
      connection.disconnect();
      consumer.disconnect();
    }
  });
}
