'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/services/agents/task-store');
const mirror = require('../src/services/agents/task-store-prisma-sync');
const metrics = require('../src/services/agents/metrics');

function fixture(t) {
  const previous = process.env.AGENT_TASK_STORE_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-active-pairs-'));
  process.env.AGENT_TASK_STORE_DIR = dir;
  t.after(() => {
    store.__setTerminalNotifier(null);
    if (previous === undefined) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 1, 2) });
  const mirrors = [];
  const notices = [];
  const counters = [];
  t.mock.method(mirror, 'schedulePrismaSync', (snapshot, event) => mirrors.push({ snapshot, event }));
  t.mock.method(metrics, 'counter', (name, labels) => counters.push({ name, labels }));
  store.__setTerminalNotifier(({ status }) => notices.push(status));
  const task = store.writeTaskSnapshot({
    taskId: 'task', userId: 'owner', chatId: 'chat', jobId: 'job', status: 'running',
    lastEventSeq: 31, events: [{ type: 'meta', seq: 31 }], checkpoints: [{ type: 'meta' }],
    runnerCheckpoint: { step: 2, trace: '🌞'.repeat(1024) },
    artifacts: [{ id: 'file', filename: 'café.docx' }], disableMemory: true,
  });
  mirrors.length = 0;
  return { task, dir, mirrors, notices, counters };
}

function pair(first = 'step_done', second = 'checkpoint') {
  return [
    {
      event: { type: first, status: 'running', label: 'Página uno', id: 'first' },
      streamState: { steps: [{ id: 1 }], artifacts: [], done: false },
    },
    {
      event: { type: second, label: 'Página dos' },
      streamState: { steps: [{ id: 1 }, { id: 2 }], artifacts: [{ id: 'file' }], done: false },
    },
  ];
}

// Count actual reads, flushed bytes and publications, not elapsed time on a shared runner.
function observe(t, task) {
  const file = store.snapshotPathFor(task.taskId);
  const index = store.indexPath();
  const read = t.mock.method(fs, 'readFileSync').mock;
  const write = t.mock.method(fs, 'writeSync').mock;
  const sync = t.mock.method(fs, 'fsyncSync').mock;
  const rename = t.mock.method(fs, 'renameSync').mock;
  return () => {
    const reads = read.calls.filter(call => call.arguments[0] === file || call.arguments[0] === index);
    const counts = {
      taskReads: reads.filter(call => call.arguments[0] === file).length,
      indexReads: reads.filter(call => call.arguments[0] === index).length,
      readBytes: reads.reduce((size, call) => size + Buffer.byteLength(call.result), 0),
      writtenBytes: write.calls.reduce((size, call) => size + call.result, 0),
      fsyncs: sync.callCount(),
      publications: rename.calls.map(call => path.basename(call.arguments[1])),
    };
    for (const observer of [read, write, sync, rename]) observer.resetCalls();
    return counts;
  };
}

for (const transition of ['markTaskStatus', 'touchTaskHeartbeat']) {
  test(`${transition} reads the latest checkpoint once and still flushes snapshot and index`, t => {
    const { task, mirrors, notices } = fixture(t);
    const checkpoint = { ...task.runnerCheckpoint, step: 3 };
    store.saveRunnerCheckpoint(task.taskId, task.userId, checkpoint);
    const take = observe(t, task);
    const result = transition === 'markTaskStatus'
      ? store.markTaskStatus(task, 'error')
      : store.touchTaskHeartbeat(task.taskId, task.userId);
    const io = take();
    t.diagnostic(JSON.stringify(io));
    assert.equal(io.taskReads, 1);
    assert.equal(io.indexReads, 1);
    assert.equal(io.fsyncs, 2);
    assert.deepEqual(io.publications, ['task.json', '_index.json']);
    assert.deepEqual(result.runnerCheckpoint, checkpoint);
    assert.deepEqual(store.readTaskSnapshot(task.taskId), result);
    assert.equal(store.readIndex()[task.taskId].status, result.status);
    assert.deepEqual(notices, transition === 'markTaskStatus' ? ['error'] : []);
    assert.equal(mirrors.length, transition === 'markTaskStatus' ? 1 : 0);
  });
}

for (const [first, second, eventLimit] of [
  ['queue_status', 'document_policy', 600],
  ['step_done', 'step_start', 2],
  ['step_done', 'checkpoint', 1],
]) {
  test(`${first} + ${second} preserves individual replay and mirrors with a single publication`, t => {
    const { task, mirrors, counters, notices } = fixture(t);
    const entries = pair(first, second);
    const options = { eventLimit };
    const take = observe(t, task);
    let expected;
    for (const { event, streamState } of entries) {
      expected = store.appendTaskEvent(task, event, streamState, options);
    }
    const separate = take();
    const stamped = mirrors.map(row => row.event).filter(Boolean);
    assert.equal(stamped.length, 2);
    store.writeTaskSnapshot(task);
    mirrors.length = 0;
    take();
    const result = store.appendTaskEvents(task, entries, options);
    const together = take();
    t.diagnostic(JSON.stringify({ separate, together }));
    assert.deepEqual(result, { snapshot: expected, events: stamped });
    assert.deepEqual(store.readTaskSnapshot(task.taskId), expected);
    assert.deepEqual(stamped.map(event => event.seq), [32, 33]);
    assert.deepEqual(mirrors.map(row => row.event).filter(Boolean), stamped);
    assert.ok(mirrors.every(row => row.snapshot === result.snapshot));
    assert.equal(store.readIndex()[task.taskId].updatedAt, expected.updatedAt);
    assert.deepEqual(counters, []);
    assert.deepEqual(notices, []);
    assert.equal(together.taskReads, 1);
    assert.equal(together.indexReads, 1);
    assert.equal(together.fsyncs, 2);
    assert.deepEqual(together.publications, ['task.json', '_index.json']);
    assert.ok(together.readBytes < separate.readBytes);
    assert.ok(together.writtenBytes < separate.writtenBytes);
  });
}

test('unsupported groups cannot publish a prefix or steal a terminal notification', t => {
  const { task, mirrors, notices, counters } = fixture(t);
  const completed = pair();
  completed[1].streamState.done = true;
  for (const entries of [pair('step_done', 'done'), pair('error', 'step_start'), completed, pair().slice(1)]) {
    assert.throws(() => store.appendTaskEvents(task, entries), /active event pair/);
  }
  assert.deepEqual(store.readTaskSnapshot(task.taskId), task);
  assert.deepEqual(mirrors, []);
  assert.deepEqual(notices, []);
  assert.deepEqual(counters, []);
  const done = store.appendTaskEvent(task, { type: 'done', stoppedReason: 'finalized' }, { done: true });
  assert.equal(done.lastEventSeq, 32);
  assert.equal(done.status, 'completed');
  assert.equal(store.appendTaskEvents(task, pair()).reason, 'stale');
  assert.deepEqual(notices, ['completed']);
  assert.deepEqual(counters, [{ name: 'agent_task_terminal_total', labels: { status: 'success' } }]);
  assert.deepEqual(mirrors.filter(row => row.event).map(row => row.event.type), ['done']);
});

test('wrong account, attempt, chat, pending retry and cancellation yield no active pair', t => {
  const { task, mirrors } = fixture(t);
  const stale = { snapshot: null, events: [], reason: 'stale' };
  for (const change of [{ userId: 'peer' }, { jobId: 'old' }, { taskId: 'missing' }, { chatId: 'other' }]) {
    assert.deepEqual(store.appendTaskEvents({ ...task, ...change }, pair()), stale);
  }
  const mixed = pair();
  mixed[1].event.jobId = 'old';
  assert.deepEqual(store.appendTaskEvents(task, mixed), stale);
  assert.equal(store.markTaskStatus({ ...task, userId: 'peer' }, 'completed'), null);
  assert.equal(store.markTaskStatus({ ...task, jobId: 'old' }, 'error'), null);
  assert.deepEqual(store.readTaskSnapshot(task.taskId), task);
  for (const [patch, reason] of [
    [{ retryPending: true }, 'stale'],
    [{ status: 'error' }, 'stale'],
    [{ streamState: { done: true } }, 'stale'],
    [{ cancelRequestedAt: task.createdAt }, 'cancelled'],
    [{ status: 'cancelled' }, 'cancelled'],
  ]) {
    const current = store.writeTaskSnapshot({ ...task, ...patch });
    mirrors.length = 0;
    assert.deepEqual(store.appendTaskEvents(task, pair()), {
      snapshot: reason === 'cancelled' ? current : null, events: [], reason,
    });
    assert.deepEqual(store.readTaskSnapshot(task.taskId), current);
    assert.deepEqual(mirrors, []);
  }
});

// Interleave another complete writer deterministically while the old temp
// file is already flushed. No sleeps or fake in-memory filesystem.
function onFirstFlush(t, replace) {
  const { fsyncSync } = fs;
  let pending = true;
  t.mock.method(fs, 'fsyncSync', fd => {
    fsyncSync(fd);
    if (pending) {
      pending = false;
      replace();
    }
  });
}

test('a concurrent checkpoint and event are retained when recomputing the pair', t => {
  const { task, mirrors, dir } = fixture(t);
  onFirstFlush(t, () => {
    store.saveRunnerCheckpoint(task.taskId, task.userId, { step: 5 });
    store.appendTaskEvent(task, { type: 'meta', seq: 40 });
  });
  const { snapshot, events } = store.appendTaskEvents(task, pair());
  assert.deepEqual(events.map(event => event.seq), [41, 42]);
  assert.deepEqual(snapshot.runnerCheckpoint, { step: 5 });
  assert.deepEqual(snapshot.events.map(event => event.seq), [31, 40, 41, 42]);
  assert.deepEqual(mirrors.filter(row => row.event).map(row => row.event.seq), [40, 41, 42]);
  assert.deepEqual(store.readTaskSnapshot(task.taskId), snapshot);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['_index.json', 'task.json']);
});

for (const operation of ['pair', 'running', 'error', 'heartbeat']) {
  test(`another writer cancelling during ${operation} wins, with one terminal notification`, t => {
    const { task, mirrors, notices, counters, dir } = fixture(t);
    let cancelled;
    onFirstFlush(t, () => {
      cancelled = store.markTaskStatus(task, 'cancelled', { streamState: { done: true } });
    });
    if (operation === 'pair') {
      const result = store.appendTaskEvents(task, pair());
      assert.deepEqual(result, { snapshot: cancelled, events: [], reason: 'cancelled' });
    } else if (operation === 'heartbeat') {
      assert.deepEqual(store.touchTaskHeartbeat(task.taskId, task.userId), cancelled);
    } else {
      assert.deepEqual(store.markTaskStatus(task, operation), cancelled);
    }
    assert.deepEqual(store.readTaskSnapshot(task.taskId), cancelled);
    assert.equal(store.readIndex()[task.taskId].status, 'cancelled');
    assert.deepEqual(notices, ['cancelled']);
    assert.deepEqual(counters, [{ name: 'agent_task_terminal_total', labels: { status: 'cancelled' } }]);
    assert.equal(mirrors.length, 1);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['_index.json', 'task.json']);
  });
}

test('a replacement attempt during flush cannot inherit the previous attempt’s events', t => {
  const { task, mirrors, dir } = fixture(t);
  let replacement;
  onFirstFlush(t, () => {
    replacement = store.writeTaskSnapshot({ ...task, jobId: 'next-job', status: 'queued' });
  });
  assert.deepEqual(store.appendTaskEvents(task, pair()), { snapshot: null, events: [], reason: 'stale' });
  assert.deepEqual(store.readTaskSnapshot(task.taskId), replacement);
  assert.equal(store.readIndex()[task.taskId].jobId, 'next-job');
  assert.equal(mirrors.length, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['_index.json', 'task.json']);
});

test('an fsync error leaves the prior snapshot, checkpoint and index untouched, with no mirrors', t => {
  const { task, dir, mirrors, notices, counters } = fixture(t);
  const index = store.readIndex();
  t.mock.method(fs, 'fsyncSync', () => { throw Object.assign(new Error('disk error'), { code: 'EIO' }); });
  assert.throws(() => store.appendTaskEvents(task, pair()), { code: 'EIO' });
  assert.deepEqual(store.readTaskSnapshot(task.taskId), task);
  assert.deepEqual(store.readIndex(), index);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['_index.json', 'task.json']);
  assert.deepEqual(mirrors, []);
  assert.deepEqual(notices, []);
  assert.deepEqual(counters, []);
});
