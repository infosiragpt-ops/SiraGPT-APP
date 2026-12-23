'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const queue = require('../src/services/agent-runner/queue');

const owner = { userId: 'u-a', chatId: 'c-a' };
const result = { ok: true, summary: 'Documento QA', artifacts: [{ filename: 'ejemplo.docx' }] };

function redis() {
  const retained = new Map(), subs = new Set();
  return {
    retained, subs,
    async set(k,v) { retained.set(k,v); },
    async get(k) { return retained.get(k); },
    async publish(channel, value) {
      for (const sub of subs) sub.emit('message', channel, value);
    },
    duplicate() {
      const sub = new EventEmitter();
      subs.add(sub);
      sub.subscribe = (ch, cb) => { sub.channel = ch; cb(null); };
      sub.disconnect = () => { subs.delete(sub); };
      return sub;
    },
  };
}

test('the wait ignores another job and late events, including an out-of-order success', async () => {
  const connection = redis();
  const frames = [];
  const waiting = queue.waitForAgentRunnerJob({ jobId: 'job-qa', connection, timeoutMs: 300, onEvent: e => frames.push(e) });
  const sub = [...connection.subs][0];
  sub.emit('message', queue.eventChannel('job-b'), { type: 'job_done', result: { ok: false } });
  sub.emit('message', queue.eventChannel('job-qa'), { type: 'job_done', result });
  sub.emit('message', queue.eventChannel('job-qa'), { type: 'stage', label: 'stale' });
  assert.deepEqual(await waiting, result);
  assert.equal(frames.length, 1);
  assert.equal(connection.subs.size, 0);
});

test('a failure after queuing is recovered by checking the job, including a missing final publish', async () => {
  const connection = redis();
  const job = { id: 'job-qa', data: owner, getState: async () => 'completed', returnvalue: result };
  const recovered = await queue.waitForAgentRunnerJob({ jobId: job.id, connection,
    expected: owner, getJob: async id => id === job.id ? job : null, pollMs: 5, timeoutMs: 300 });
  assert.deepEqual(recovered, result);
  assert.equal(connection.subs.size, 0);
});


test('job owner, conversation and id must all match before progress or results are accepted', async () => {
  for (const mismatch of [{ data: { ...owner, userId: 'u-b' } }, { data: { ...owner, chatId: 'c-b' } }, { id: 'job-b' }, { data: {} }]) {
    const connection = redis(), frames = [];
    const job = { id: 'job-qa', data: owner, getState: async () => 'completed',
      returnvalue: { ...result, steps: [{ callId: 'private', tool: 'office_edit', ok: true }] }, ...mismatch };
    const wait = queue.waitForAgentRunnerJob({ jobId: 'job-qa', connection, expected: owner,
      getJob: async () => job, pollMs: 5, timeoutMs: 300, onEvent: event => frames.push(event) });
    void connection.publish(queue.eventChannel('job-qa'), { type: 'stage', label: 'foreign' });
    await assert.rejects(wait, { code: 'queue_scope_mismatch' });
    assert.deepEqual(frames, []);
  }
});

function fakeWorker(opts) {
  let handler, config;
  class Worker {
    constructor(name, run, options) { handler = run; config = options; }
  }
  queue.startAgentRunnerWorker({ WorkerImpl: Worker, ...opts });
  return { handler, config };
}

test('cancel before the worker subscribes suppresses the action, even after the pub/sub packet is lost', async () => {
  const connection = redis();
  let actions = 0;
  await queue.requestAgentRunnerJobCancel({ connection, jobId: 'before' });
  const { handler, config } = fakeWorker({ connection, run: async () => { actions++; return result; } });
  await assert.rejects(() => handler({ id: 'before', data: owner }), { name: 'AbortError' });
  assert.equal(actions, 0);
  assert.equal(connection.subs.size, 0);
  assert.equal(config.maxStalledCount, 0);
  assert.deepEqual(await handler({ id: 'after', data: owner }), result);
  assert.equal(actions, 1);
});

test('a failed result cannot turn into a successful final event and a publish failure never replays work', async () => {
  const frames = [];
  const connection = redis();
  let actions = 0;
  const { handler } = fakeWorker({
    connection, run: async () => { actions++; return { ok: false, stoppedReason: 'verification_failed', artifacts: [] }; },
    publish: async (_, event) => { frames.push(event); if (event.type === 'job_done') throw new Error('disconnected'); },
  });
  const out = await handler({ id: 'worker1', data: owner });
  assert.equal(out.ok, false);
  assert.equal(actions, 1);
  assert.ok(frames.every(f => f.label !== 'Listo'));
  assert.equal(connection.subs.size, 0);
});


function transport(mode) {
  const counts = { enqueued: 0, ran: 0, local: 0, closed: 0 };
  const connection = redis();
  class QueueImpl {
    constructor() { if (mode === 'before') throw new Error('queue unavailable'); }
    async add(name, data, opts) {
      counts.enqueued++;
      if (mode !== 'unconfirmed') {
        counts.ran++;
        this.job = { data, id: opts.jobId, returnvalue: result, getState: async () => 'completed' };
      }
      if (['lost', 'unconfirmed'].includes(mode)) throw new Error('lost add acknowledgement');
      return { id: opts.jobId };
    }
    async getJob(id) { return id && this.job?.id === id ? this.job : null; }
    async close() { counts.closed++; }
  }
  const start = () => queue.runQueuedDocument({ ...owner, instruction: 'Ejemplo', tokenBudget: 400 },
    { QueueImpl, connection, pollMs: 5, timeoutMs: 500, runLocal: async () => { counts.local++; return result; } });
  return { counts, start, connection };
}

for (const mode of ['normal', 'lost', 'before', 'unconfirmed']) {
  test('submission ' + mode + ' uses local execution only before any dispatch attempt', async () => {
    const { start, counts, connection } = transport(mode);
    const outcome = await start();
    if (mode === 'unconfirmed') {
      assert.equal(outcome.ok, false);
      assert.equal(outcome.stoppedReason, 'queue_outcome_unknown');
      assert.equal(outcome.retryable, false);
      assert.equal(counts.ran + counts.local, 0);
    } else {
      assert.deepEqual(outcome, result);
      assert.equal(counts.ran + counts.local, 1);
    }
    assert.equal(counts.enqueued, mode === 'before' ? 0 : 1);
    assert.equal(counts.local, mode === 'before' ? 1 : 0);
    assert.equal(counts.closed, mode === 'before' ? 0 : 1);
    assert.equal(connection.subs.size, 0);
  });
}

test('Stop during admission closes the producer and signals the one issued id', async () => {
  const controller = new AbortController(), connection = redis();
  let sent = 0, closed = 0, issued = '';
  class QueueImpl {
    async add(_name, _data, options) {
      sent++;
      issued = options.jobId;
      controller.abort();
      throw new Error('ack dropped');
    }
    async close() { closed++; }
  }
  await assert.rejects(() => queue.runQueuedDocument({ ...owner, instruction: 'Demo' },
    { connection, QueueImpl, signal: controller.signal, runLocal: () => assert.fail('second execution') }), { name: 'AbortError' });
  assert.equal(sent, 1);
  assert.equal(closed, 1);
  assert.ok(issued);
  assert.equal(connection.retained.size, 1);
  assert.ok([...connection.retained.keys()][0].includes(issued));
});

test('Stop interrupts an unresponsive producer before admission, with no local replay', { timeout: 1_000 }, async () => {
  const connection = redis(), controller = new AbortController();
  let sent = 0, closed = 0;
  class QueueImpl {
    waitUntilReady() { return new Promise(() => {}); }
    async add() { sent++; }
    async close() { closed++; }
  }
  const pending = queue.runQueuedDocument(owner, { connection, QueueImpl,
    runLocal: () => assert.fail('must not dispatch'), signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(sent, 0);
  assert.equal(closed, 1);
});

test('timeout signals only the accepted job and frees the subscriber', async () => {
  const connection = redis();
  await assert.rejects(queue.waitForAgentRunnerJob({
    jobId: 'only-this-job', connection, timeoutMs: 30, expected: owner,
    getJob: async id => ({ id, data: owner, getState: async () => 'active' }),
  }), { code: 'agent_runner_job_timeout' });
  assert.equal(connection.subs.size, 0);
  assert.equal(connection.retained.size, 1);
  assert.ok([...connection.retained.keys()][0].includes('only-this-job'));
});

test('the isolated input selection survives queue serialization without changing the queue owner', async () => {
  const seen = [];
  class QueueImpl {
    async add(name, data, opts) { seen.push(data); return { id: opts.jobId }; }
    async close() {}
  }
  await queue.enqueueAgentRunnerJob({ ...owner, instruction: 'Una hoja independiente', standaloneDocument: true,
    conversationContext: { content: 'stale' } }, { QueueImpl, connection: redis() });
  assert.equal(seen[0].userId, owner.userId);
  assert.equal(seen[0].chatId, owner.chatId);
  assert.equal(seen[0].standaloneDocument, true);
  assert.equal(seen[0].conversationContext, null);
});

test('a web veto survives delivery retries without carrying over to the next job', async () => {
  const received = [];
  class QueueImpl {
    async add(_name, data, opts) { received.push(JSON.parse(JSON.stringify(data))); return { id: opts.jobId }; }
    async close() {}
  }
  const connection = redis();
  const job = { ...owner, instruction: 'Resume este archivo', fileIds: ['atlas'] };
  for (const body of [{ ...job, disableWebSearch: true }, { ...job, disableWebSearch: true }, job]) {
    await queue.enqueueAgentRunnerJob(body, { QueueImpl, connection });
  }
  assert.deepEqual(received.map(row => row.disableWebSearch), [true, true, undefined]);
  assert.deepEqual(received.map(row => row.fileIds), [['atlas'], ['atlas'], ['atlas']]);
});

test('one synthetic queue round trip preserves bounded execution options and drops untrusted metadata', async () => {
  let sent;
  class Producer {
    async add(name, data, options) {
      sent = JSON.parse(JSON.stringify(data));
      assert.equal(options.attempts, 1);
      return { id: options.jobId };
    }
    async close() {}
  }
  await queue.enqueueAgentRunnerJob({ ...owner, instruction: 'Haz una copia',
    turnDeadlineMs: 60_000, startedAtMs: 1234, creditCeiling: 1200, tokenBudget: 1100,
    errorBudgetMax: 4, toolCircuitThreshold: 2, toolTimeoutOverrides: { write_file: 50, bad: -5, 'bad key': 4 },
    executionLimits: { hidden: true }, extra: 'private-test-value',
  }, { connection: redis(), QueueImpl: Producer });
  assert.equal(sent.turnDeadlineMs, 60_000);
  assert.equal(sent.startedAtMs, 1234);
  assert.equal(sent.creditCeiling, 1200);
  assert.equal(sent.tokenBudget, 1100);
  assert.equal(sent.errorBudgetMax, 4);
  assert.equal(sent.toolCircuitThreshold, 2);
  assert.deepEqual(sent.toolTimeoutOverrides, { write_file: 50 });
  assert.equal(Object.hasOwn(sent, 'executionLimits'), false);
  assert.equal(Object.hasOwn(sent, 'extra'), false);
});

// A hung command differs from a rejected one. Advance only virtual timers;
// flush the promise queue between advances, with no Redis or real sleeps.
const flush = () => new Promise(resolve => setImmediate(resolve));

test('a progress socket that never resolves cannot hold dispatch or the durable job result', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let calls = 0, settled, late;
  const connection = redis(), frames = [];
  const hung = new Promise((_, reject) => { late = reject; });
  const { handler } = fakeWorker({ connection, publish(_channel, frame) {
    frames.push(frame.type);
    return hung;
  }, run: async params => { calls++; params.onEvent({ type: 'step' }); return result; } });
  const work = handler({ id: 'blocked-progress', data: owner }).then(out => { settled = out; });
  await flush();
  for (let n = 0; n < 4; n++) { t.mock.timers.tick(500); await flush(); }
  assert.equal(calls, 1);
  assert.equal(settled, result);
  assert.equal(connection.subs.size, 0);
  assert.equal(frames.filter(type => type === 'job_done').length, 1);
  late(new Error('late publish failure'));
  await work;
  await flush();
  assert.equal(calls, 1);
});

test('a stuck retained cancellation cannot prevent a live worker notification', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const connection = redis(), sent = [];
  connection.set = () => new Promise(() => {});
  let acknowledged;
  const request = queue.requestAgentRunnerJobCancel({ jobId: 'blocked-cancel', connection,
    publish(channel, value) { sent.push([channel, JSON.parse(value).jobId]); },
  }).then(ok => { acknowledged = ok; });
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(acknowledged, true);
  assert.deepEqual(sent, [[queue.cancelChannel('blocked-cancel'), 'blocked-cancel']]);
  await request;
});

test('a live turn sees a retained Stop after the packet is lost, then ceases polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const connection = redis(), events = [];
  let signal, reads = 0, writes = 0;
  const get = connection.get;
  connection.get = async key => { reads++; return get(key); };
  const { handler } = fakeWorker({ connection,
    publish(_channel, frame) { events.push(frame.type); },
    async run(params) {
      signal = params.signal;
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      if (!signal.aborted) writes++;
      return result;
    },
  });
  const stopped = assert.rejects(() => handler({ id: 'live', data: owner }), { name: 'AbortError' });
  await flush();
  assert.equal(signal.aborted, false);
  const drop = () => { throw new Error('message dropped'); };
  assert.equal(await queue.requestAgentRunnerJobCancel({ connection, jobId: 'other', publish: drop }), true);
  t.mock.timers.tick(2500);
  await flush();
  assert.equal(signal.aborted, false);
  assert.equal(await queue.requestAgentRunnerJobCancel({ connection, jobId: 'live', publish: drop }), true);
  t.mock.timers.tick(2500);
  await flush();
  assert.equal(signal.aborted, true);
  await stopped;
  assert.equal(events.filter(type => type === 'job_cancelled').length, 1);
  assert.equal(events.some(type => type === 'final' || type === 'job_done'), false);
  assert.equal(connection.subs.size, 0);
  assert.equal(writes, 0);
  const count = reads;
  t.mock.timers.tick(60000);
  assert.equal(count, reads);
});

test('a late retained cancel check cannot abort a settled result or overlap the pending read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const connection = redis();
  let releaseRead, complete, signal, reads = 0;
  connection.get = async () => {
    reads++;
    if (reads === 1) return null;
    return new Promise(resolve => { releaseRead = resolve; });
  };
  const { handler } = fakeWorker({ connection, run(params) {
    signal = params.signal;
    return new Promise(resolve => { complete = resolve; });
  } });
  const job = handler({ id: 'late', data: owner });
  await flush();
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(reads, 2);
  complete(result);
  assert.equal(await job, result);
  releaseRead('1');
  await flush();
  assert.equal(signal.aborted, false);
  assert.equal(connection.subs.size, 0);
});

test('a lost write and zero live listeners cannot acknowledge a Stop', async () => {
  const connection = redis();
  connection.set = async () => { throw new Error('retention unavailable'); };
  connection.publish = async () => 0;
  assert.equal(await queue.requestAgentRunnerJobCancel({ jobId: 'lost', connection }), false);
  connection.publish = async () => 1;
  assert.equal(await queue.requestAgentRunnerJobCancel({ jobId: 'live', connection }), true);
  connection.set = async () => 'OK';
  connection.publish = async () => 0;
  assert.equal(await queue.requestAgentRunnerJobCancel({ jobId: 'retained', connection }), true);
});

test('the worker emits one terminal confirmation from the settled result even if a runner finishes twice', async () => {
  for (const ok of [true, false]) {
    const frames = [];
    const { handler } = fakeWorker({
      connection: redis(),
      run: async ({ onEvent }) => {
        onEvent({ type: 'final', text: 'pending confirmation', label: 'Listo' });
        onEvent({ type: 'stage', label: 'Verificando' });
        onEvent({ type: 'final', text: 'another attempt', label: 'Listo' });
        return { ok, summary: 'settled', artifacts: [] };
      },
      publish: async (_, event) => { frames.push(event); },
    });
    await handler({ id: 'confirm', data: owner });
    assert.deepEqual(frames.filter(f => f.type === 'final').map(f => f.summary), ok ? ['settled'] : []);
    assert.equal(frames.some(f => f.label === 'Verificando'), true);
    assert.equal(frames.at(-1).type, 'job_done');
  }
});

test('only missing settled tool steps are recovered, with no arguments or duplicate rows', async () => {
  const connection = redis(), events = [];
  let completed = false;
  const ready = Promise.withResolvers();
  const steps = [
    { tool: 'execute_python', iteration: 1, callId: 'step-a', ok: true, args: { code: 'private-body' } },
    { tool: 'inspect_document', iteration: 2, callId: 'step-b', ok: false, resultPreview: 'private-output' },
    { tool: 'inspect_document', iteration: 2, callId: 'step-b', ok: false },
    { tool: 'unexpected', iteration: 3, callId: 'not-a-tool', ok: true },
    { tool: 'office_edit', iteration: 4, callId: 'pending' },
  ];
  const job = { id: 'qa', data: owner, getState: async () => {
    ready.resolve();
    return completed ? 'completed' : 'active';
  }, returnvalue: { ...result, steps } };
  const waiting = queue.waitForAgentRunnerJob({
    connection, jobId: 'qa', getJob: async () => job, expected: owner, pollMs: 15, timeoutMs: 2_000,
    onEvent: e => events.push(e),
  });
  await ready.promise;
  const live = { type: 'tool_result', tool: 'execute_python', callId: 'step-a', ok: true };
  await connection.publish(queue.eventChannel('qa'), live);
  await connection.publish(queue.eventChannel('qa'), { type: 'tool_call', tool: 'inspect_document', callId: 'step-b' });
  completed = true;
  await waiting;
  assert.deepEqual(events.filter(e => e.type === 'tool_result').map(e => [e.callId, e.ok]),
    [['step-a', true], ['step-b', false]]);
  assert.equal(events.length, 3);
  assert.doesNotMatch(JSON.stringify(events), /private-|pending|not-a-tool/);
});

function waitAcrossTerminalTransition(state, final) {
  let reads = 0;
  return queue.waitForAgentRunnerJob({
    jobId: 'job-qa', connection: redis(), expected: owner, pollMs: 5, timeoutMs: 500,
    getJob: async id => {
      const snapshot = { id, data: owner, getState: async () => state };
      return ++reads === 1 ? snapshot : final && { ...snapshot, ...final };
    },
  });
}

test('a stall or cancellation between getJob and getState keeps its terminal reason', async () => {
  await assert.rejects(waitAcrossTerminalTransition('failed', { failedReason: 'job stalled more than allowable limit' }),
    { code: 'queue_worker_failed', reason: 'queue_outcome_unknown' });
  await assert.rejects(waitAcrossTerminalTransition('failed', { failedReason: 'agent_runner_job_cancelled' }),
    { name: 'AbortError' });
  await assert.rejects(waitAcrossTerminalTransition('failed', { failedReason: 'sandbox_timeout' }),
    { code: 'queue_worker_failed', reason: 'sandbox_timeout' });
});

test('a terminal job without a recoverable outcome stays unconfirmed', async () => {
  await assert.rejects(waitAcrossTerminalTransition('failed', {}),
    { code: 'queue_worker_failed', reason: 'queue_outcome_unknown' });
  await assert.rejects(waitAcrossTerminalTransition('completed', null), { code: 'queue_result_missing' });
  assert.deepEqual(await waitAcrossTerminalTransition('completed', { returnvalue: result }), result);
});

test('a terminal reread checks the job, actor and conversation again', async () => {
  for (const mismatch of [{ id: 'job-b' }, { data: { ...owner, userId: 'u-b' } }, { data: { ...owner, chatId: 'c-b' } }]) {
    for (const state of ['completed', 'failed']) {
      await assert.rejects(waitAcrossTerminalTransition(state, { ...mismatch, returnvalue: result, failedReason: 'agent_runner_job_cancelled' }),
        { code: 'queue_scope_mismatch' });
    }
  }
});
