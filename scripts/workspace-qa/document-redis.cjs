'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { load, redis } = require('./private-store.cjs');
const { Queue, Worker } = load('bullmq');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { isolatedWorker, officeApi } = require('./office-process.cjs');
const runner = load('./src/services/agent-runner/queue');

const owner = { userId: 'owner-qa', chatId: 'chat-shared' };
const input = { ...owner, instruction: 'Crea una tabla ficticia',
  fileIds: ['a', 'b'], fileMetadata: [
    { id: 'a', relativePath: 'Norte/datos.csv' }, { id: 'b', relativePath: 'Sur/datos.csv' },
  ],
};
const result = { ok: true, summary: 'Guardado', artifacts: [{ id: 'demo-file', filename: 'ejemplo.csv' }] };
const outcome = p => p.then(value => value, error => error);

async function until(predicate, label) {
  for (let i = 0; i < 250; i++) {
    const found = await predicate();
    if (found) return found;
    await delay(20);
  }
  assert.fail(label);
}

async function exercise(connect, queueName, testCase) {
  const connection = connect();
  const queue = new Queue(queueName, { connection });
  const workers = [];
  const events = [];
  const calls = { local: 0, worker: 0 };
  const effects = 'effects-' + queueName;
  const dispatch = (params = {}, options = {}) => runner.runQueuedDocument({ ...input, ...params }, {
    connection, queueName, timeoutMs: 8_000, pollMs: 30, onEvent: event => events.push(event),
    runLocal: async () => { calls.local++; return result; }, ...options,
  });
  const start = async (action, options = {}) => {
    const worker = runner.startAgentRunnerWorker({
      connection, queueName, run: async params => {
        calls.worker++;
        if (action) return action(params);
        // A non-idempotent synthetic effect in the actual datastore.
        await connection.rpush(effects, params.instruction);
        return result;
      }, ...options,
    });
    workers.push(worker);
    await worker.waitUntilReady();
    return worker;
  };
  try {
    await testCase({ start, dispatch, connection, queue, calls, events, effects });
    assert.equal(calls.local, 0, 'never also run locally after a possible admission');
  } finally {
    await Promise.all(workers.map(worker => worker.close(true)));
    await queue.close();
    connection.disconnect();
  }
}

test('document dispatch over real Redis and BullMQ', { timeout: 240_000 }, async t => {
  const connect = await redis(t);
  const scenario = (label, run) => t.test(label, () => exercise(connect, label.split(' ')[0], run));

  await scenario('acknowledgement lost after add and all progress packets dropped', async ({
    start, dispatch, queue, calls, connection, effects, events,
  }) => {
    let accepted;
    class LostAck extends Queue {
      async add(...args) {
        accepted = await super.add(...args);
        throw Error('synthetic lost acknowledgement');
      }
    }
    await start(null, { publish: async () => {} });
    const received = await dispatch({}, { QueueImpl: LostAck });
    assert.deepEqual(received, result);
    assert.equal(calls.worker, 1);
    assert.equal(accepted.opts.attempts, 1);
    assert.deepEqual(accepted.data.fileMetadata, input.fileMetadata);
    assert.equal((await queue.getJob(accepted.id)).attemptsMade, 1);
    assert.equal(await queue.getCompletedCount(), 1);
    assert.deepEqual(await connection.lrange(effects, 0, -1), [input.instruction]);
    assert.equal(events[0].jobId, accepted.id);
  });

  await scenario('waiting cancellation survives until worker startup', async ({
    start, dispatch, queue, calls, connection, effects, events,
  }) => {
    const stop = new AbortController();
    const turn = outcome(dispatch({}, { signal: stop.signal }));
    const id = await until(() => events[0]?.jobId, 'missing admission');
    assert.equal((await queue.getJob(id)).id, id);
    stop.abort();
    assert.equal((await turn).name, 'AbortError');
    assert.equal(await connection.get(runner.cancelChannel(id) + ':requested'), '1');
    await start();
    await until(async () => await queue.getFailedCount() === 1, 'missing cancelled job');
    assert.equal(calls.worker, 0);
    assert.equal((await queue.getJob(id)).failedReason, 'agent_runner_job_cancelled');
    assert.equal(await connection.llen(effects), 0);
  });

  await scenario('live cancellation never publishes a success returned after Stop', async ({
    start, dispatch, queue, events, connection, calls,
  }) => {
    const controller = new AbortController();
    const began = Promise.withResolvers(), release = Promise.withResolvers();
    const frames = [];
    await start(async params => {
      began.resolve(params.signal);
      await release.promise;
      params.onEvent({ type: 'final', summary: 'late' });
      return result;
    }, { publish: async (channel, event) => { frames.push(event); await connection.publish(channel, JSON.stringify(event)); } });
    try {
      const turn = outcome(dispatch({}, { signal: controller.signal }));
      const signal = await began.promise;
      controller.abort();
      assert.equal((await turn).name, 'AbortError');
      await until(() => signal.aborted, 'Stop never reached the worker');
    } finally { release.resolve(); }
    await until(async () => await queue.getFailedCount() === 1, 'expected a cancelled job');
    assert.equal(calls.worker, 1);
    assert.equal(frames.filter(e => e.type === 'job_cancelled').length, 1);
    assert.equal([...frames, ...events].some(e => e.type === 'final' || e.type === 'job_done'), false);
  });

  await scenario('ownership checked against durable job before returning any saved result', async ({
    dispatch, start, queue, connection, calls, effects,
  }) => {
    await start(async params => {
      await connection.rpush(effects, params.userId + '/' + params.chatId);
      return { ...result, summary: params.userId + '/' + params.chatId };
    });
    const owners = [owner, { ...owner, chatId: 'another' }, { ...owner, userId: 'peer' }];
    const ids = [];
    const received = await Promise.all(owners.map((scope, i) => dispatch(scope, {
      onEvent: e => { if (e.jobId) ids[i] = e.jobId; },
    })));
    assert.equal(calls.worker, 3);
    assert.equal(new Set(ids).size, 3);
    assert.deepEqual(received.map(r => r.summary), owners.map(s => s.userId + '/' + s.chatId));
    assert.equal(await connection.llen(effects), 3);
    for (const expected of owners.slice(1)) {
      const events = [];
      await assert.rejects(runner.waitForAgentRunnerJob({ jobId: ids[0], connection,
        expected, onEvent: event => events.push(event), timeoutMs: 1_000, pollMs: 30,
        getJob: id => queue.getJob(id) }), { code: 'queue_scope_mismatch' });
      assert.deepEqual(events, []);
    }
  });

  await scenario('negative-control counts two explicitly distinct jobs with identical prompts', async ({
    dispatch, start, queue, calls, effects, connection,
  }) => {
    await start();
    await Promise.all([dispatch(), dispatch()]);
    assert.equal(await queue.getCompletedCount(), 2);
    assert.equal(calls.worker, 2);
    assert.equal(await connection.llen(effects), 2);
  });

  await scenario('expired time budget while waiting blocks the worker on later startup', async ({
    start, dispatch, queue, calls, effects, connection,
  }) => {
    const received = await dispatch({ turnDeadlineMs: 150 }, { timeoutMs: 1_100 });
    assert.equal(received.ok, false);
    assert.equal(received.retryable, false);
    assert.equal(received.stoppedReason, 'turn_deadline');
    await start();
    await until(async () => await queue.getFailedCount() === 1, 'expired job must not remain pending');
    assert.equal(calls.worker, 0);
    assert.equal(await connection.llen(effects), 0);
  });

  await scenario('aborting an unverified observer does not cancel another account’s job', async ({
    dispatch, start, events, queue, connection, calls, effects,
  }) => {
    await start();
    await dispatch();
    const jobId = events[0].jobId;
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(runner.waitForAgentRunnerJob({
      jobId, signal: controller.signal, connection, expected: { ...owner, userId: 'other' },
      getJob: id => queue.getJob(id),
    }), { name: 'AbortError' });
    assert.equal(await connection.exists(runner.cancelChannel(jobId) + ':requested'), 0);
    assert.equal(calls.worker, 1);
    assert.equal(await connection.llen(effects), 1);
  });

  await scenario('stall after a committed effect must not be executed again by a replacement process', async ({
    start, dispatch, queue, connection, effects, calls, events,
  }) => {
    class FrequentCheck extends Worker {
      constructor(name, fn, options) {
        super(name, fn, { ...options, stalledInterval: 250 });
      }
    }
    await isolatedWorker('stall', connection, async ({ exit }) => {
      const turn = dispatch();
      const [code] = await exit;
      assert.equal(code, 72);
      assert.equal(await connection.llen(effects), 1);
      // Hold a real active BullMQ snapshot across the stall. Its getState()
      // reads Redis again but does not refresh failedReason in memory.
      const jobId = events[0].jobId;
      const snapshot = await queue.getJob(jobId);
      assert.equal(await snapshot.getState(), 'active');
      const replacement = await start(null, { WorkerImpl: FrequentCheck });
      assert.equal(replacement.opts.maxStalledCount, 0);
      const out = await turn;
      assert.equal(out.ok, false);
      assert.equal(out.retryable, false);
      assert.equal(out.stoppedReason, 'queue_outcome_unknown');
      assert.match(out.errorMessage, /Comprueba el chat/);
      assert.equal(await queue.getFailedCount(), 1);
      assert.equal(await snapshot.getState(), 'failed');
      assert.ok(!snapshot.failedReason);
      let reads = 0;
      await assert.rejects(runner.waitForAgentRunnerJob({
        jobId, connection, expected: owner, pollMs: 20, timeoutMs: 2_000,
        getJob: id => ++reads === 1 ? snapshot : queue.getJob(id),
      }), { code: 'queue_worker_failed', reason: 'queue_outcome_unknown' });
      assert.equal(reads, 2);
      assert.equal(calls.worker, 0, 'no execution in replacement');
      assert.deepEqual(await connection.lrange(effects, 0, -1), [input.instruction]);
    });
  });

  await scenario('office document is generated by a separate process and recovered without pubsub', async ({
    dispatch, queue, connection, effects, events,
  }) => {
    await isolatedWorker('office', connection, async ({ artifacts }) => {
      const instruction = 'Genera un documento Word llamado vivero.docx. Usa el título Registro del vivero y Total de plantas 418.';
      const out = await dispatch({ instruction, fileIds: [], fileMetadata: [], standaloneDocument: true },
        { timeoutMs: 95_000, pollMs: 100 });
      assert.equal(out.ok, true, out.stoppedReason + ': ' + (out.errorMessage || ''));
      assert.equal(out.artifacts.length, 1);
      assert.equal(await queue.getCompletedCount(), 1);
      assert.deepEqual(await connection.lrange(effects, 0, -1), [instruction]);
      const durable = await queue.getJob(events[0].jobId);
      assert.equal(durable.attemptsMade, 1);
      assert.deepEqual(durable.returnvalue, out);
      const recoveredSteps = events.filter(e => e.type === 'tool_result');
      assert.deepEqual(recoveredSteps.map(e => e.tool), ['execute_python', 'inspect_document', 'verify_visual']);
      assert.equal(new Set(recoveredSteps.map(e => e.callId)).size, 3);
      assert.ok(recoveredSteps.every(e => e.ok));
      assert.doesNotMatch(JSON.stringify([recoveredSteps, out.steps]), /Total de plantas|import Document|\.docx|python-docx/);
      const [receipt] = out.artifacts;
      assert.equal(receipt.filename, 'vivero.docx');
      assert.match(receipt.id, /^[a-z0-9_-]+$/i);
      const metadata = JSON.parse(await fs.readFile(path.join(artifacts, receipt.id + '.json'), 'utf8'));
      assert.equal(metadata.ownerUserId, owner.userId);
      assert.equal(metadata.chatId, owner.chatId);
      const all = await fs.readdir(artifacts);
      assert.equal(all.filter(file => file.endsWith('.docx')).length, 1);
      const file = path.join(artifacts, all.find(file => file.endsWith('.docx')));
      execFileSync('python3', ['-I', '-B', '-c', [
        'import sys, zipfile, docx',
        'with zipfile.ZipFile(sys.argv[1]) as package: assert package.testzip() is None',
        'doc=docx.Document(sys.argv[1])',
        'assert doc.paragraphs[0].text=="Registro del vivero"',
        'assert doc.paragraphs[-1].text=="Total de plantas 418"',
      ].join('\n'), file], { timeout: 15_000 });
    });
  });

  await scenario('officehttp real HTTP dispatch, duplicate submission and saved Word receipt', async ({
    connection, queue, effects,
  }) => {
    await isolatedWorker('officehttp', connection, async ({ artifacts }) => {
      await isolatedWorker('http', connection, async ({ child, port }) => {
        const { prompt, post, receipt: getReceipt } = officeApi(port);
        const batch = await Promise.all([post(), post()]);
        const initial = batch.find(reply => reply.status === 200)?.frame;
        assert.deepEqual(batch.map(r => r.status).sort(), [200, 409], JSON.stringify(batch));
        assert.equal(initial.type, 'final', JSON.stringify(initial));
        const recovered = await getReceipt();
        assert.equal(recovered.status, 200);
        const repeated = await post();
        assert.equal(repeated.frame.replayed, true);
        for (const frame of [initial, await recovered.json(), repeated.frame]) {
          assert.equal(frame.type, 'final');
          assert.equal(frame.file.filename, 'vivero.docx');
          assert.equal(frame.file.url, initial.file.url);
          assert.equal(frame.assistantMessage.id, initial.assistantMessage.id);
        }
        child.send('counts');
        const [{ counts, healthy }] = await once(child, 'message', { signal: AbortSignal.timeout(2_000) });
        assert.deepEqual(counts, [1, 0, 2, 1]);
        assert.equal(healthy, true, 'releasing a document producer must not block unrelated long-running tasks');
        assert.equal(await queue.getCompletedCount(), 1);
        assert.deepEqual(await connection.lrange(effects, 0, -1), [prompt]);
        const [job] = await queue.getCompleted();
        assert.equal(job.attemptsMade, 1);
        const [receipt] = job.returnvalue.artifacts;
        assert.equal(receipt.downloadUrl, initial.file.url);
        const metadata = JSON.parse(await fs.readFile(path.join(artifacts, receipt.id + '.json'), 'utf8'));
        assert.equal(metadata.ownerUserId, 'owner');
        assert.equal(metadata.chatId, 'alpha');
        assert.equal((await fs.readdir(artifacts)).filter(file => file.endsWith('.docx')).length, 1);
      });
    });
  });
});
