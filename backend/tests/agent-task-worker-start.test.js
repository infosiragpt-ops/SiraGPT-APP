'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withTaskEnv, payload } = require('./helpers/agent-retry-runner.cjs');

// Real queue admission (ordinary jobs), route Stop, task store and runner.
// Only the external queue/DB/provider ports are replaced. Hold the contract
// lookup so cancellation never depends on the event loop beating a timer.
test('worker publication respects the current delivery receipt', async t => {
  const rows = [];
  const db = require.resolve('../src/config/database');
  const old = require.cache[db];
  require.cache[db] = { id: db, filename: db, loaded: true, exports: {
    chat: { findFirst: async ({ where }) => ({ id: where.id }) },
    message: {
      create: async ({ data }) => {
        const row = { ...data, deletedAt: null };
        rows.push(row);
        return row;
      },
      findFirst: async ({ where }) => rows.find(row => where.id ? row.id === where.id :
        row.chatId === where.chatId && row.role === where.role && row.metadata.taskId === where.metadata.equals),
      findMany: async ({ where }) => rows.filter(row =>
        row.chatId === where.chatId && row.metadata.taskId === where.metadata?.equals).map(row => structuredClone(row)),
      update: async ({ where, data }) => Object.assign(rows.find(row => row.id === where.id), data),
    },
  } };
  const redis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  t.after(() => {
    if (old) require.cache[db] = old;
    else delete require.cache[db];
    if (redis !== undefined) process.env.REDIS_URL = redis;
  });
  let runs = 0;
  await withTaskEnv('worker-start', async () => {
    runs++;
    return { finalAnswer: 'Resultado ficticio.', steps: [], stoppedReason: 'finalized' };
  }, async ({ taskStore: store, resolverCalls }) => {
    const queue = require('../src/services/agents/agent-task-queue');
    const worker = require('../src/services/agents/agent-task-worker');
    let waitForRemoval;
    t.mock.method(queue, 'cancelQueuedTask', async () => {
      await waitForRemoval?.promise;
      return { cancelled: false, state: 'active' };
    });
    t.mock.method(worker, 'cancelRunningTask', async () => ({ cancelled: false, state: 'not_found' }));
    const resolver = require('../src/services/agents/task-contract-resolver');
    const fallback = resolver.resolveTaskContract;
    let barrier;
    resolver.resolveTaskContract = async args => {
      const gate = barrier;
      barrier = null;
      gate?.entered.resolve();
      if (gate) await gate.release.promise;
      return fallback(args);
    };
    // The runner captures the resolver at require time.
    const source = require.resolve('../src/services/agents/agent-task-runner');
    delete require.cache[source];
    const { runAgentTaskJob } = require(source);
    const router = require('../src/routes/agent-task');
    const cancel = router.stack.find(layer => layer.route?.path === '/task/:taskId/cancel').route.stack.at(-1).handle;
    const api = router.INTERNAL;
    function task(name, { queueName = 'test-queue', status = 'queued', publish = true } = {}) {
      const taskId = 'worker-' + name;
      const userId = 'qa-owner';
      const chatId = 'qa-chat-' + name;
      const input = payload(taskId, { user: { id: userId }, chatId, model: 'gpt-4o', modelPinned: true });
      const jobId = (queueName === 'local-agent-task' ? 'local-' : 'job-') + taskId;
      const job = { id: jobId, data: input };
      const seed = {
        taskId, userId, chatId, status, queueName, jobId, displayGoal: input.displayGoal,
        agentGoal: input.goal, streamState: api.initialAgentState(), createdAt: new Date().toISOString(),
      };
      const enqueue = () => store.createQueuedSnapshot(seed, [{
        event: { type: 'queue_status', taskId, jobId, status: 'queued' }, streamState: seed.streamState,
      }]);
      if (publish) {
        if (status === 'queued') enqueue();
        else store.writeTaskSnapshot(seed);
      }
      const before = [runs, rows.length];
      const active = () => api.getTaskForUser(taskId, userId);
      const run = () => runAgentTaskJob(input, job);
      const current = () => store.readTaskSnapshot(taskId);
      const untouched = receipt => {
        assert.deepEqual([runs, rows.length], before);
        assert.equal(active(), null);
        assert.deepEqual(current(), receipt);
      };
      const start = async () => {
        const gate = barrier = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
        const result = run();
        await Promise.race([gate.entered.promise, result.then(() => assert.fail('worker never reached the contract'))]);
        return () => { gate.release.resolve(); return result; };
      };
      return {
        seed, job, run, current, active, start, enqueue, untouched,
        claim: redelivered => queue.claimAgentTaskDelivery('bullmq', input, job.id, redelivered),
        stop: (id = userId) => cancel({ params: { taskId }, user: { id } },
          { json: x => x, status: code => ({ json: () => ({ code }) }) }),
      };
    }

    await t.test('Stop before claim vetoes dispatch and a redelivery never starts a second run', async () => {
      const stopped = task('stopped');
      assert.equal((await stopped.stop()).code, 'E_CANCELLED');
      assert.equal(await stopped.claim(), false);
      const receipt = stopped.current();
      assert.equal((await stopped.run()).status, 'cancelled');
      stopped.untouched(receipt);
      const lost = task('redelivered');
      await assert.rejects(lost.claim(true), { code: 'queue_outcome_unknown' });
      assert.equal(runs, 0);
      assert.equal(resolverCalls.length, 0);
    });

    for (const timing of ['admitted', 'preparing', 'pending']) {
      await t.test('Stop survives a worker that was ' + timing, async () => {
        const item = task(timing);
        assert.equal(await item.claim(), true);
        const resume = timing === 'admitted' ? item.run : await item.start();
        if (timing === 'pending') waitForRemoval = Promise.withResolvers();
        const ack = item.stop();
        try {
          if (!waitForRemoval) await ack;
          const receipt = item.current();
          assert.ok(receipt.cancelRequestedAt);
          assert.equal(receipt.status, waitForRemoval ? 'queued' : 'cancelled');
          assert.equal((await resume()).status, 'cancelled');
          item.untouched(receipt);
        } finally {
          waitForRemoval?.resolve();
          waitForRemoval = null;
        }
        assert.equal((await ack).code, 'E_CANCELLED');
        assert.equal(item.current().status, 'cancelled');
        assert.equal(item.current().events.filter(e => e.code === 'E_CANCELLED').length, 1);
        assert.equal((await item.run()).status, 'cancelled');
      });
    }

    for (const change of ['chat', 'owner', 'attempt', 'reservation', 'completed', 'failed', 'running']) {
      await t.test('worker cannot replace a changed ' + change + ' receipt', async () => {
        const item = task(change);
        const resume = await item.start();
        const previous = item.current();
        const next = {
          chat: { chatId: 'later-chat' }, owner: { userId: 'other-owner' },
          attempt: { jobId: 'replacement' }, reservation: { retryPending: true },
          completed: { status: 'completed', streamState: { done: true, finalText: 'Respuesta existente.' } },
          failed: { status: 'failed', streamState: { done: true, error: 'Falló.' } },
          running: { status: 'running' },
        }[change];
        store.writeTaskSnapshot({ ...previous, ...next, runnerCheckpoint: { stepsCompleted: 1 } });
        const receipt = item.current();
        const result = await resume();
        if (change === 'completed') assert.equal(result.status, 'completed');
        else assert.equal(result.skipped, true);
        item.untouched(receipt);
      });
    }
    for (const phase of ['local', 'memory', 'latch', 'replacement', 'before-insert', 'commit', 'history']) {
      await t.test('the worker honors Stop during ' + phase + ' preparation', async sub => {
        const item = task('preparing-' + phase);
        const database = require('../src/config/database');
        const waiting = Promise.withResolvers(), release = Promise.withResolvers();
        const hold = async () => { waiting.resolve(); await release.promise; };
        const { taskId } = item.seed;
        const before = [runs, rows.length];
        if (['before-insert', 'commit', 'history'].includes(phase)) {
          const method = { 'before-insert': 'findMany', commit: 'create', history: 'findFirst' }[phase];
          const original = database.message[method];
          sub.mock.method(database.message, method, async args => {
            if (phase === 'commit') {
              const written = await original(args);
              if (args.data.role === 'USER') await hold();
              return written;
            }
            await hold();
            return original(args);
          });
        } else {
          database.user = { findUnique: async () => { await hold(); return null; } };
          sub.after(() => { delete database.user; });
        }
        let settled = false;
        const running = item.run().finally(() => { settled = true; });
        await Promise.race([waiting.promise, running.then(() => assert.fail('missing held read'))]);
        const active = item.active();
        assert.equal(active.status, 'running');
        const local = phase === 'local';
        // A peer API has no reference to the worker's in-process map.
        let ack;
        try {
          if (phase === 'replacement') {
            store.writeTaskSnapshot({ ...item.current(), jobId: 'next', status: 'queued' });
          } else {
            if (phase === 'latch') waitForRemoval = Promise.withResolvers();
            if (!local) api.ACTIVE_AGENT_TASKS.delete(taskId);
            ack = item.stop();
            if (!waitForRemoval) await ack;
            if (!local) api.ACTIVE_AGENT_TASKS.set(taskId, active);
          }
          const receipt = item.current();
          if (local) {
            // A cancelled settings read cannot keep the worker occupied.
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(settled, true);
          }
          release.resolve();
          const outcome = await running;
          if (phase === 'replacement') assert.equal(outcome.skipped, true);
          else assert.equal(outcome.status, 'cancelled');
          assert.equal(item.active(), null);
          assert.deepEqual(item.current(), receipt);
          assert.equal(runs, before[0]);
          const created = rows.slice(before[1]);
          if (phase === 'commit' || phase === 'history') {
            assert.deepEqual(created.map(row => row.role), ['USER', 'ASSISTANT']);
            assert.equal(created[1].metadata.status, 'cancelled');
          } else assert.equal(created.length, 0);
        } finally {
          release.resolve();
          waitForRemoval?.resolve();
          waitForRemoval = null;
          await ack;
        }
        if (phase !== 'replacement') {
          const receipt = item.current();
          assert.equal(receipt.status, 'cancelled');
          assert.equal(receipt.events.filter(e => e.code === 'E_CANCELLED').length, 1);
          assert.ok(!receipt.events.some(e => e.type === 'done'));
        }
      });
    }

    for (const race of ['stop', 'producer', 'replacement']) {
      await t.test('a concurrent ' + race + ' during fsync cannot be overwritten', async sub => {
        const item = task('flush-' + race, { publish: race !== 'producer' });
        const resume = await item.start();
        const open = fs.openSync, sync = fs.fsyncSync;
        const root = path.dirname(store.snapshotPathFor(item.seed.taskId)) + path.sep;
        let target, receipt;
        sub.mock.method(fs, 'openSync', (file, ...args) => {
          const fd = open(file, ...args);
          if (args[0] === 'wx' && String(file).startsWith(root)) target = { fd, file };
          return fd;
        });
        let injected = false;
        sub.mock.method(fs, 'fsyncSync', fd => {
          sync(fd);
          if (injected || fd !== target?.fd) return;
          // Snapshot and index payloads share a staging path. Identify the
          // actual flushed bytes before publication, independent of its name.
          const candidate = JSON.parse(fs.readFileSync(target.file, 'utf8'));
          if (candidate.taskId !== item.seed.taskId) return;
          assert.equal(candidate.userId, item.seed.userId);
          assert.equal(candidate.jobId, item.job.id);
          assert.equal(candidate.status, 'running');
          assert.ok(candidate.events.some(event => event.type === 'attribution_summary'));
          assert.equal(item.current()?.status, race === 'producer' ? undefined : 'queued');
          injected = true;
          if (race === 'producer') item.enqueue();
          else store.writeTaskSnapshot({ ...item.current(), ...(race === 'stop'
            ? { cancelRequestedAt: new Date().toISOString() } : { jobId: 'replacement' }) });
          receipt = item.current();
        });
        const result = await resume();
        assert.ok(injected);
        if (race === 'producer') {
          const saved = item.current();
          assert.equal(result.status, 'completed');
          assert.equal(saved.events[0].status, 'queued');
          assert.equal(saved.events.filter(e => e.type === 'attribution_summary').length, 1);
          assert.deepEqual(saved.events.map(e => e.seq), saved.events.map((_, i) => i + 1));
        } else {
          item.untouched(receipt);
          if (race === 'stop') assert.equal(result.status, 'cancelled');
          else assert.equal(result.skipped, true);
        }
      });
    }

    await t.test('an inaccessible owner cannot stop work and no receipt is replayed after completion', async () => {
      const item = task('legitimate');
      assert.equal((await item.stop('other-owner')).code, 404);
      const count = runs;
      const first = item.run();
      assert.equal(item.run(), first);
      assert.equal((await first).status, 'completed');
      const saved = item.current();
      assert.equal(await item.claim(), false);
      assert.equal((await item.run()).status, 'completed');
      assert.deepEqual(item.current(), saved);
      assert.equal(runs, count + 1);
    });

    await t.test('local synchronous producer and a fresh worker replica can publish once', async () => {
      const count = runs;
      const local = task('local', { status: 'running', queueName: 'local-agent-task' });
      assert.equal((await local.run()).status, 'completed');
      const replica = task('fresh', { publish: false });
      assert.equal((await replica.run()).status, 'completed');
      assert.equal(replica.enqueue(), null);
      assert.equal(replica.current().status, 'completed');
      assert.equal(runs, count + 2);
    });

    for (const race of ['success', 'locked', 'stopped', 'newer']) {
      await t.test('handoff after job removal respects ' + race, async () => {
        const item = task('handoff-' + race);
        const before = runs;
        const { job } = item;
        let removes = 0;
        let receipt;
        job.remove = async () => {
          removes++;
          if (race === 'locked') throw new Error('active');
          if (race === 'stopped') await item.stop();
          if (race === 'newer') store.writeTaskSnapshot({ ...item.current(), jobId: 'replacement' });
          receipt = item.current();
        };
        const original = item.current();
        await api.reclaimQueuedTask(job.data, job, 3000);
        if (race === 'success') {
          assert.equal(runs, before + 1);
          assert.equal(item.current().status, 'completed');
          assert.equal(item.current().jobId, job.id);
          // Neither the watchdog nor a late copy of the delivery can restart it.
          await api.reclaimQueuedTask(job.data, job, 3000);
          await item.run();
          assert.equal(runs, before + 1);
        } else item.untouched(receipt || original);
        assert.equal(removes, 1);
      });
    }

    await t.test('only the reserved retry can replace the previous cancelled receipt', async () => {
      const { attemptId } = require('../src/services/agents/agent-task-retry');
      const item = task('retry');
      const previous = store.writeTaskSnapshot({ ...item.seed, status: 'cancelled',
        cancelledAt: new Date().toISOString(), cancelRequestedAt: new Date().toISOString(),
        streamState: { done: true, errorCode: 'E_CANCELLED' }, lastEventSeq: 1,
        events: [{ seq: 1, type: 'error', code: 'E_CANCELLED', removedBeforeDispatch: true }],
      });
      const { job } = item;
      const retry = { ...job.data, retryOf: item.seed.taskId, manualRetry: true };
      const id = 'retry-' + attemptId(previous);
      const deliver = (data = retry, jobId = id) => runAgentTaskJob(data, { id: jobId, data });
      assert.equal((await deliver()).skipped, true);
      item.untouched(previous);
      const reserved = store.updateTaskSnapshot(previous.taskId, previous.userId, { retryPending: true });
      for (const result of [await item.run(), await deliver(job.data), await deliver(retry, 'different')]) {
        assert.equal(result.skipped, true);
      }
      item.untouched(reserved);
      const count = runs;
      assert.equal((await deliver()).status, 'completed');
      const saved = item.current();
      assert.equal(saved.jobId, id);
      assert.equal(saved.retryPending, false);
      assert.equal(saved.cancelRequestedAt, null);
      assert.equal(saved.events.filter(event => event.type === 'repair_attempt').length, 1);
      assert.equal((await item.run()).skipped, true);
      assert.equal((await deliver()).status, 'completed');
      assert.deepEqual(item.current(), saved);
      assert.equal(runs, count + 1);
    });
  });
});
