'use strict';

// Real Express router, file-backed snapshots and synthetic queue. The first
// producer waits before it can write a queued snapshot, so merely checking
// the index cannot make these races pass.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createLaunchFixture } = require('./helpers/agent-launch.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capacity-test-'));
const previous = {
  WORKFLOW_IDEMPOTENCY_DIR: process.env.WORKFLOW_IDEMPOTENCY_DIR,
  SIRAGPT_MAX_INFLIGHT_TASKS: process.env.SIRAGPT_MAX_INFLIGHT_TASKS,
};
process.env.WORKFLOW_IDEMPOTENCY_DIR = path.join(tmp, 'workflow');
process.env.SIRAGPT_MAX_INFLIGHT_TASKS = '3';
const { app, store, control, executions, close } = createLaunchFixture({ tmp });
const queue = require('../src/services/agents/agent-task-queue');
const db = require('../src/config/database');
const { taskRetry } = require('../src/services/agents/agent-task-retry');
const client = require('supertest')(app);
assert.equal(typeof db.$connect, 'undefined', 'synthetic database only');
db.message = { findMany: async () => [] };
after(() => {
  close();
  for (const name of ['WORKFLOW_IDEMPOTENCY_DIR', 'SIRAGPT_MAX_INFLIGHT_TASKS']) {
    if (previous[name] == null) delete process.env[name];
    else process.env[name] = previous[name];
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function seed(owner, i, status = 'running') {
  return store.writeTaskSnapshot({
    taskId: 'task-' + owner + '-' + i, userId: owner, chatId: owner + '-' + i, jobId: 'job-' + owner + '-' + i,
    displayGoal: 'Analiza una lista ficticia', model: 'test-model', modelPinned: true, status,
    ...(status === 'cancelled' && {
      cancelledAt: new Date().toISOString(), cancelRequestedAt: new Date().toISOString(),
      streamState: { done: true, error: 'Stopped', errorCode: 'E_CANCELLED' },
      events: [{ type: 'error', code: 'E_CANCELLED', removedBeforeDispatch: true, seq: 1 }], lastEventSeq: 1,
    }),
  });
}
function post(owner, route, body) {
  return client.post('/api/agent/' + route).set('x-test-actor', owner)
    .send({ permission: 'default', ...body }).timeout({ deadline: 8000 });
}
function retry(row, owner = row.userId) {
  const offer = taskRetry(row);
  assert.equal(offer.allowed, true);
  return post(owner, 'task/' + row.taskId + '/retry', { chatId: row.chatId, attemptId: offer.attemptId });
}
function launch(owner, i, type = 'fresh') {
  if (type === 'retry') return retry(seed(owner, i, 'cancelled'));
  return post(owner, type === 'workflow' ? 'workspace-workflow' : 'task', {
    goal: 'Revisa las tablas de ejemplo ' + i, chatId: owner + '-' + i, files: ['file-demo'],
    ...(type === 'fresh' && { idempotencyKey: 'chat-send-cap-' + i }),
  });
}
async function until(check) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for synthetic producer');
    await delay(5);
  }
}
function complete(owner, taskId) {
  const row = store.getTaskSnapshotForUser(taskId, owner);
  store.appendTaskEvent(row, { type: 'done', taskId, stoppedReason: 'final' },
    { done: true, finalText: 'Tarea ficticia completada.' });
}

test('a manual retry cannot become the fourth active task or consume another account’s slot', async () => {
  const owner = 'cap-retry';
  const cancelled = seed(owner, 4, 'cancelled');
  for (let i = 1; i <= 3; i++) seed(owner, i, i === 2 ? 'queued' : 'running');
  const jobs = [];
  control.enqueue = async (payload, opts) => { jobs.push(payload.taskId); return { id: opts.jobId }; };
  assert.equal((await retry(cancelled, 'other')).status, 404);
  const rejected = await retry(cancelled);
  assert.equal(rejected.status, 429);
  assert.equal(rejected.body.code, 'inflight_cap');
  assert.equal(rejected.body.activeTasks.length, 3);
  assert.equal(store.getTaskSnapshotForUser(cancelled.taskId, owner).retryPending, false);
  assert.equal(jobs.length, 0);
  assert.equal((await launch('other', 4, 'retry')).status, 200);
  complete(owner, 'task-' + owner + '-1');
  assert.equal((await retry(cancelled)).status, 200);
  assert.equal(jobs.length, 2);
});

for (const [index, [firstKind, secondKind]] of [
  ['fresh', 'fresh'], ['fresh', 'retry'], ['retry', 'fresh'], ['retry', 'retry'],
  ['workflow', 'fresh'], ['fresh', 'workflow'], ['legacy', 'retry'],
].entries()) {
  test(firstKind + ' and ' + secondKind + ' compete for the last slot before a queue receipt', async () => {
    const owner = 'cap-race-' + index;
    seed(owner, 1);
    seed(owner, 2, 'queued');
    const jobs = [];
    const gate = Promise.withResolvers();
    let blocked = false;
    const wait = async () => { blocked = true; await gate.promise; };
    queue.waitForQueueReady = async () => {
      if (!blocked && ['fresh', 'legacy'].includes(firstKind)) await wait();
      return true;
    };
    control.enqueue = async (payload, opts = {}) => {
      jobs.push(payload.taskId);
      if (!blocked) await wait();
      return { id: opts.jobId || 'job-' + payload.taskId };
    };
    const first = launch(owner, 3, firstKind).then(response => response);
    let second, result;
    try {
      await until(() => blocked);
      const enqueued = jobs.length;
      second = launch(owner, 4, secondKind).then(response => (result = response));
      await until(() => result || jobs.length > enqueued);
    } finally {
      gate.resolve();
    }
    const expected = result?.status >= 400 ? 1 : 2;
    await until(() => jobs.length >= expected && jobs.every(id => store.getTaskSnapshotForUser(id, owner)?.status === 'queued'));
    const concurrent = store.getRunningTasksForUser(owner).length;
    for (const id of jobs) complete(owner, id);
    const responses = await Promise.all([first, second]);
    assert.deepEqual(responses.map(r => r.status), [firstKind === 'workflow' ? 202 : 200, 429]);
    assert.equal(responses[1].body.code, 'inflight_cap');
    assert.equal(jobs.length, 1);
    assert.equal(concurrent, 3);
  });
}

test('retry_outcome_unknown still occupies exactly one slot until its worker finishes', async () => {
  const owner = 'cap-unknown';
  seed(owner, 1);
  const original = seed(owner, 2, 'cancelled');
  const jobs = [];
  control.enqueue = async (payload, { jobId }) => {
    jobs.push(jobId);
    if (jobs.length === 1) throw new Error('synthetic missing receipt');
    return { id: jobId };
  };
  const uncertain = await retry(original);
  assert.equal(uncertain.status, 503);
  assert.equal(uncertain.body.error, 'retry_outcome_unknown');
  assert.equal(store.getTaskSnapshotForUser(original.taskId, owner).retryPending, true);
  assert.equal((await retry(original)).status, 409);
  assert.equal((await launch(owner, 3, 'retry')).status, 200);
  const next = seed(owner, 4, 'cancelled');
  assert.equal((await retry(next)).status, 429);
  assert.equal(jobs.length, 2);
  store.updateTaskSnapshot(original.taskId, owner, { retryPending: false, jobId: jobs[0], status: 'running' });
  assert.equal((await retry(next)).status, 429);
  complete(owner, original.taskId);
  assert.equal((await retry(next)).status, 200);
  assert.equal(jobs.length, 3);
});

test('a producer suspended immediately before publishing cannot overwrite a newer admission', t => {
  const { reserve } = require('../src/services/agents/task-capacity');
  const owner = 'cas-interleaving';
  const old = reserve(store, owner, 1, { taskId: 'former' });
  const original = fs.renameSync;
  let winner;
  let interrupted = false;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (!interrupted && source.endsWith('.head')) {
      interrupted = true;
      // While this release is paused, another producer takes and activates
      // the very same slot. The stale release must re-read the new revision.
      old.release();
      winner = reserve(store, owner, 1, { taskId: 'winner' });
      assert.equal(winner.activate(), true);
    }
    return original(source, destination);
  });
  old.release();
  assert.equal(interrupted, true);
  assert.equal(old.activate(), false);
  const full = reserve(store, owner, 1);
  assert.equal(full.outcome, 'full');
  assert.deepEqual(full.active.map(row => row.taskId), ['winner']);
});

test('changed retry snapshot before enqueue releases the slot for another valid attempt', async t => {
  const owner = 'stale-before-dispatch';
  seed(owner, 1);
  seed(owner, 2);
  const original = store.updateTaskSnapshot;
  let claimed = false;
  t.mock.method(store, 'updateTaskSnapshot', (id, actor, patch, options) => {
    if (!claimed && actor === owner && patch.retryPending && options.ifCurrent) {
      claimed = true;
      return null;
    }
    return original(id, actor, patch, options);
  });
  const jobs = [];
  control.enqueue = async (payload, opts) => {
    jobs.push(payload.taskId);
    return { id: opts.jobId };
  };
  const first = await launch(owner, 3, 'retry');
  assert.equal(first.status, 409);
  assert.equal(first.body.error, 'retry_attempt_changed');
  assert.equal(claimed, true);
  assert.deepEqual(jobs, []);
  const second = await launch(owner, 4, 'retry');
  assert.equal(second.status, 200);
  assert.deepEqual(jobs, [second.body.taskId]);
  assert.equal((await launch(owner, 5, 'retry')).status, 429);
});


for (const failedLink of [false, true]) {
  test('worker wins exclusive initial snapshot publication, link failure=' + failedLink, async t => {
    const owner = 'exclusive-' + failedLink;
    const before = executions.length;
    let worker, jobs = 0, links = 0;
    queue.waitForQueueReady = async () => true;
    control.enqueue = async payload => {
      jobs++;
      worker = { taskId: payload.taskId, status: 'running', userId: owner,
        chatId: payload.chatId, displayGoal: payload.displayGoal, jobId: payload.taskId };
      return { id: payload.taskId };
    };
    const original = fs.linkSync;
    t.mock.method(fs, 'linkSync', (source, target) => {
      if (target === store.snapshotPathFor(worker.taskId)) {
        links++;
        const finish = () => {
          store.writeTaskSnapshot(worker);
          complete(owner, worker.taskId);
        };
        if (failedLink) {
          setImmediate(finish);
          throw Object.assign(new Error('no hard links'), { code: 'EOPNOTSUPP' });
        }
        finish(); // after the producer's read and before its first publication
      }
      return original(source, target);
    });
    const result = await launch(owner, 1);
    assert.equal(result.status, 200);
    assert.equal(jobs, 1);
    assert.equal(links, 1);
    assert.equal(executions.length, before);
    assert.match(result.text, /"type":"done"/);
    const latest = store.getTaskSnapshotForUser(worker.taskId, owner);
    assert.equal(latest.status, 'completed');
    assert.deepEqual(latest.events.map(e => e.type), ['done']);
    assert.equal(fs.readdirSync(store.getTaskStoreDir()).some(f => f.startsWith(worker.taskId) && f.endsWith('.tmp')), false);
    assert.equal((await launch(owner, 1)).headers['x-task-replayed'], '1');
    assert.equal(jobs, 1);
  });
}

test('queued event prefix is atomic and a slow mirror cannot overwrite completion', async t => {
  const owner = 'fast-completion';
  const persistence = require('../src/services/agents/agent-task-persistence');
  const calls = [];
  let taskId;
  queue.waitForQueueReady = async () => true;
  control.enqueue = async payload => {
    taskId = payload.taskId;
    return { id: taskId };
  };
  t.mock.method(persistence, 'appendAgentTaskEvent', async (_row, event) => {
    calls.push(event.type);
    complete(owner, taskId);
  });
  t.mock.method(persistence, 'upsertAgentTask', async () => { calls.push('late-upsert'); });
  const response = await launch(owner, 1);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ['queue_status']);
  const task = store.getTaskSnapshotForUser(taskId, owner);
  assert.equal(task.status, 'completed');
  assert.equal(task.streamState.done, true);
  assert.deepEqual(task.events.slice(0, 2).map(event => event.type), ['queue_status', 'document_policy']);
  assert.equal(task.events.at(-1).type, 'done');
  assert.deepEqual(task.events.map(event => event.seq), task.events.map((_, i) => i + 1));
  assert.equal((response.text.match(/"type":"done"/g) || []).length, 1);
});

test('failed workflow publication cannot start a second job on the same goal', async t => {
  const owner = 'workflow-no-link';
  let jobs = 0;
  control.enqueue = async ({ taskId }) => {
    jobs++;
    return { id: taskId };
  };
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('unsupported'), { code: 'EOPNOTSUPP' }); });
  const result = await launch(owner, 1, 'workflow');
  assert.equal(result.status, 503);
  assert.equal(result.body.error, 'workflow_outcome_unknown');
  assert.equal(store.getTaskSnapshotForUser(result.body.taskId, owner), null);
  const duplicate = await launch(owner, 1, 'workflow');
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.taskId, result.body.taskId);
  assert.equal(jobs, 1);
});

for (const kind of ['fresh', 'legacy']) {
  test(kind + ' no snapshot and no receipt gives an explicit SSE error while keeping the slot', async t => {
    const owner = 'unknown-' + kind;
    const before = executions.length;
    let jobs = 0;
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    seed(owner, 1);
    seed(owner, 2);
    queue.waitForQueueReady = async () => true;
    control.enqueue = async () => {
      jobs++;
      setImmediate(() => { clock += 31000; });
      throw new Error('lost acknowledgement');
    };
    const result = await launch(owner, 3, kind);
    assert.equal(result.status, 200);
    assert.match(result.text, /"type":"error"/);
    assert.match(result.text, /No se confirmó/);
    assert.match(result.text, /"code":"queue_outcome_unknown"/);
    assert.match(result.text, /"retryable":false/);
    assert.doesNotMatch(result.text, /"type":"done"/);
    assert.equal((await launch(owner, 4, 'retry')).status, 429);
    if (kind === 'fresh') assert.equal((await launch(owner, 3)).status, 410);
    assert.equal(jobs, 1);
    assert.equal(executions.length, before);
  });
}

test('corrupt account state fails closed without affecting another account', async () => {
  const { reserve } = require('../src/services/agents/task-capacity');
  const owner = 'account-specific';
  const first = reserve(store, owner, 1);
  const digest = require('node:crypto').createHash('sha256').update(owner).digest('hex');
  const dir = path.join(store.getTaskStoreDir(), '.capacity', digest);
  const file = path.join(dir, fs.readdirSync(dir).find(name => name.endsWith('.json')));
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /account-specific|chat-send|file-demo/);
  assert.equal(first.outcome, 'reserved');
  fs.writeFileSync(file, '{"invalid');
  let jobs = 0;
  control.enqueue = async (_, opts) => { jobs++; return { id: opts.jobId }; };
  const denied = await launch(owner, 2, 'retry');
  assert.equal(denied.status, 503);
  assert.equal(denied.body.error, 'task_capacity_unavailable');
  assert.equal(jobs, 0);
  assert.equal((await launch('account-specific-other', 2, 'retry')).status, 200);
  assert.equal(jobs, 1);
});


test('workflow deduplication precedes capacity and does not rewind a completed worker', async () => {
  const owner = 'workflow-fast';
  seed(owner, 1);
  seed(owner, 2);
  let jobs = 0;
  control.enqueue = async (payload, opts) => {
    jobs++;
    assert.equal(opts.requireConfirmation, true);
    store.writeTaskSnapshot({ taskId: payload.taskId, userId: owner, chatId: payload.chatId,
      displayGoal: payload.displayGoal, jobId: payload.taskId, status: 'running' });
    complete(owner, payload.taskId);
    return { id: payload.taskId };
  };
  const first = await launch(owner, 3, 'workflow');
  assert.equal(first.status, 202);
  assert.equal(store.getTaskSnapshotForUser(first.body.taskId, owner).status, 'completed');
  const second = await launch(owner, 4, 'workflow');
  assert.equal(second.status, 202);
  seed(owner, 5);
  const replay = await launch(owner, 3, 'workflow');
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  assert.equal(replay.body.taskId, first.body.taskId);
  assert.equal(jobs, 2);
});

test('workflow with unknown delivery keeps its slot and rejects duplicate dispatch', async () => {
  const owner = 'workflow-uncertain';
  seed(owner, 1);
  seed(owner, 2);
  let jobs = 0;
  control.enqueue = async () => { jobs++; throw new Error('lost receipt'); };
  const first = await launch(owner, 3, 'workflow');
  assert.equal(first.status, 503);
  assert.equal(first.body.error, 'workflow_outcome_unknown');
  const duplicate = await launch(owner, 3, 'workflow');
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, 'workflow_in_progress');
  assert.equal(duplicate.body.taskId, first.body.taskId);
  const blocked = await launch(owner, 4, 'retry');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.activeTasks.find(t => t.taskId === first.body.taskId).status, 'pending');
  assert.equal(jobs, 1);
});

test('expired pre-dispatch holder can neither send nor release the replacement', t => {
  const { reserve, PREPARE_MS } = require('../src/services/agents/task-capacity');
  const owner = 'ttl-preflight';
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const stale = reserve(store, owner, 1, { taskId: 'stale-holder' });
  now += PREPARE_MS - 1;
  assert.equal(reserve(store, owner, 1).outcome, 'full');
  now++;
  const fresh = reserve(store, owner, 1, { taskId: 'renewed-holder' });
  assert.equal(fresh.outcome, 'reserved');
  assert.equal(stale.activate(), false);
  stale.release();
  assert.equal(fresh.activate(), true);
  assert.equal(fresh.activate(), false);
  stale.release();
  assert.equal(reserve(store, owner, 1).active[0].taskId, 'renewed-holder');
});

test('unconfirmed admission follows the actual retention windows and never dispatches on expiry', t => {
  const { reserve } = require('../src/services/agents/task-capacity');
  const { ATTEMPT_TTL_SECONDS } = require('../src/services/agents/agent-task-retry');
  const { MIN_RETENTION_MS } = require('../src/services/agents/task-launch');
  const { WINDOW_MS } = require('../src/services/agents/workspace-idempotency');
  const before = executions.length;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const [owner, ttl, options] of [
    ['ttl-task', MIN_RETENTION_MS, {}],
    ['ttl-workflow', WINDOW_MS, { workflowWindow: WINDOW_MS }],
    ['ttl-retry', ATTEMPT_TTL_SECONDS * 1000, { jobId: 'retry-synthetic' }],
  ]) {
    const prior = reserve(store, owner, 1, options);
    assert.equal(prior.activate(), true);
    now += ttl - 1;
    assert.equal(reserve(store, owner, 1).outcome, 'full');
    now++;
    const next = reserve(store, owner, 1);
    assert.equal(next.outcome, 'reserved');
    prior.release();
    assert.equal(reserve(store, owner, 1).active[0].taskId, next.taskId);
  }
  assert.equal(executions.length, before);
});

test('a long running task outlives a lost index, expiry and another account’s activity', t => {
  const { reserve } = require('../src/services/agents/task-capacity');
  const owner = 'long-running';
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = reserve(store, owner, 2);
  assert.equal(first.activate(), true);
  store.writeTaskSnapshot({ userId: owner, taskId: first.taskId, status: 'queued' });
  const old = seed(owner, 2);
  assert.equal(reserve(store, owner, 2).outcome, 'full');
  const index = store.readIndex();
  delete index[first.taskId];
  delete index[old.taskId];
  store.writeIndex(index);
  assert.equal(store.getRunningTasksForUser(owner).length, 0);
  now += 8 * 24 * 60 * 60 * 1000;
  const other = reserve(store, 'long-running-other', 1);
  assert.equal(other.outcome, 'reserved');
  const denied = reserve(store, owner, 2);
  assert.equal(denied.outcome, 'full');
  assert.deepEqual(denied.active.map(t => t.taskId).sort(), [old.taskId, first.taskId].sort());
  complete(owner, first.taskId);
  assert.equal(reserve(store, owner, 2).outcome, 'reserved');
});


function parallelProducer(owner, taskId) {
  const { fork } = require('node:child_process');
  const child = fork(path.join(__dirname, 'helpers/agent-capacity-producer.cjs'),
    [store.getTaskStoreDir(), owner, taskId], {
      env: { HOME: tmp, TMPDIR: tmp, NODE_ENV: 'test', SIRAGPT_MAX_INFLIGHT_TASKS: '3',
        WORKFLOW_IDEMPOTENCY_DIR: path.join(tmp, 'worker-idempotency'),
        ENTERPRISE_EXECUTION_STORE_DIR: path.join(tmp, 'worker-graphs') },
      execArgv: ['--require', path.resolve(__dirname, '../../scripts/workspace-qa/loopback.cjs')],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], timeout: 18000,
    });
  const ready = Promise.withResolvers();
  let outcome;
  const done = new Promise(resolve => {
    child.on('message', msg => {
      if (msg.ready) ready.resolve(true);
      else outcome = msg;
    });
    child.on('error', err => { outcome = { failed: err.name }; });
    child.on('close', code => {
      ready.resolve(false);
      resolve({ ...outcome, code });
    });
  });
  return { ready: ready.promise, done, child };
}

for (const same of [false, true]) {
  test('two OS processes sharing one task store: ' + (same ? 'same attempt' : 'last slot'), async () => {
    const owner = same ? 'mp-identical' : 'mp-different';
    seed(owner, 1);
    if (!same) seed(owner, 2, 'queued');
    const a = seed(owner, 3, 'cancelled');
    const b = same ? a : seed(owner, 4, 'cancelled');
    const workers = [parallelProducer(owner, a.taskId), parallelProducer(owner, b.taskId)];
    let responses;
    try {
      const paused = await Promise.all(workers.map(w => w.ready));
      assert.deepEqual(paused, [true, true], 'both producers read the original snapshot');
      for (const { child } of workers) child.send('go');
      responses = await Promise.all(workers.map(w => w.done));
    } finally {
      for (const { child } of workers) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
      await Promise.all(workers.map(w => w.done));
    }
    assert.deepEqual(responses.map(r => r.code), [0, 0]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, same ? 409 : 429]);
    assert.equal(responses.reduce((sum, r) => sum + r.jobs, 0), 1);
    assert.equal(store.getRunningTasksForUser(owner).length, same ? 2 : 3);
    if (same) {
      // No second slot leaked for a replay of the same task.
      control.enqueue = async (_, opts) => ({ id: opts.jobId });
      assert.equal((await launch(owner, 5, 'retry')).status, 200);
      assert.equal((await launch(owner, 6, 'retry')).status, 429);
    }
  });
}


for (const kind of ['fresh', 'legacy']) {
  test(kind + ' uses the local runner only when the queue is unavailable before dispatch', async () => {
    const before = executions.length;
    queue.waitForQueueReady = async () => false;
    control.enqueue = async () => assert.fail('queue was offline');
    const response = await launch('offline-' + kind, 1, kind);
    assert.equal(response.status, 200);
    assert.match(response.text, /Tarea ficticia completada/);
    assert.equal(executions.length - before, 1);
  });

  test(kind + ' lost receipt follows the same worker and never executes locally', async () => {
    const owner = 'ack-' + kind;
    const before = executions.length;
    const jobs = [];
    queue.waitForQueueReady = async () => true;
    control.enqueue = async (payload, opts) => {
      jobs.push({ id: payload.taskId, opts });
      store.writeTaskSnapshot({ taskId: payload.taskId, userId: owner, chatId: payload.chatId,
        displayGoal: payload.displayGoal, jobId: payload.taskId, status: 'running' });
      complete(owner, payload.taskId);
      throw new Error('lost acknowledgement');
    };
    const response = await launch(owner, 1, kind);
    assert.equal(response.status, 200);
    assert.match(response.text, /"type":"done"/);
    assert.equal(executions.length, before);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].opts.requireConfirmation, true);
    assert.equal(store.getTaskSnapshotForUser(jobs[0].id, owner).jobId, jobs[0].id);
  });
}
