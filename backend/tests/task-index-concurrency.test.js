'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const store = require('../src/services/agents/task-store');
const { PUBLISH_MS, FOLD_LIMIT } = require('../src/services/agents/task-index');

const row = (taskId, userId = 'alpha', status = 'running') =>
  ({ taskId, userId, jobId: 'job-' + taskId, chatId: 'chat-' + taskId, status });
const raw = () => JSON.parse(fs.readFileSync(store.indexPath(), 'utf8'));
function fresh(t) {
  const previous = process.env.AGENT_TASK_STORE_DIR;
  const mirror = process.env.AGENT_TASK_PRISMA_SYNC;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-index-'));
  process.env.AGENT_TASK_STORE_DIR = dir;
  // These tests exercise the synchronous filesystem path only. Never
  // schedule an unrelated database mirror while injecting I/O faults.
  process.env.AGENT_TASK_PRISMA_SYNC = '0';
  t.after(() => {
    if (mirror == null) delete process.env.AGENT_TASK_PRISMA_SYNC;
    else process.env.AGENT_TASK_PRISMA_SYNC = mirror;
    if (previous == null) delete process.env.AGENT_TASK_STORE_DIR;
    else process.env.AGENT_TASK_STORE_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// Observe a controlled handover at the last point before the atomic rename.
// Keep assertions outside the writer's best-effort index error handler.
function onPublish(t, callback, file = store.indexPath()) {
  const original = fs.renameSync;
  let observed;
  const hook = t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === file) {
      hook.mock.restore();
      observed = callback();
    }
    return original(source, target);
  });
  return () => observed;
}

function child(dir, now, code) {
  const preloader = path.resolve(__dirname, '../../scripts/workspace-qa/loopback.cjs');
  const modulePath = require.resolve('../src/services/agents/task-store');
  const result = spawnSync(process.execPath, [
    '--require', preloader, '-e',
    'Date.now=()=>'+ now +';const store=require('+ JSON.stringify(modulePath) + ');' + code,
  ], {
    cwd: dir, timeout: 25_000, encoding: 'utf8',
    env: { HOME: dir, TMPDIR: dir, NODE_ENV: 'test', AGENT_TASK_PRISMA_SYNC: '0', AGENT_TASK_STORE_DIR: dir },
  });
  return { status: result.status, signal: result.signal, error: result.error?.message, stderr: result.stderr };
}

test('two real processes publish unreserved active and completed tasks for independent owners', t => {
  const dir = fresh(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  store.writeTaskSnapshot(row('prior', 'beta', 'completed'));
  const input = [row('second', 'alpha', 'queued'), row('third', 'beta'), row('done', 'beta', 'completed')];
  const observed = onPublish(t, () => {
    const worker = child(dir, now, 'for(const r of ' + JSON.stringify(input) + ')store.writeTaskSnapshot(r);');
    return {
      worker,
      prior: Object.keys(raw()),
      current: Object.keys(store.readIndex()).sort(),
      owned: store.listActiveTasksForChat('chat-second', 'alpha').map(x => x.taskId),
      foreign: store.listActiveTasksForChat('chat-second', 'beta'),
      done: store.getTaskByJobId('job-done', 'beta')?.status,
    };
  });
  store.writeTaskSnapshot(row('first'));
  assert.deepEqual(observed(), {
    worker: { status: 0, signal: null, error: undefined, stderr: '' },
    prior: ['prior'], current: ['done', 'first', 'prior', 'second', 'third'],
    owned: ['second'], foreign: [], done: 'completed',
  });
  assert.deepEqual(Object.keys(raw()).sort(), observed().current);
  assert.equal(store.getLatestTaskForChat('chat-second', 'alpha').taskId, 'second');
  assert.equal(store.getTaskByJobId('job-third', 'alpha'), null);
  assert.deepEqual(store.listTaskSnapshotsForUser('beta').map(s => s.taskId).sort(), ['done', 'prior', 'third']);
  assert.deepEqual(fs.readdirSync(dir).sort(), [store.INDEX_FILE, ...observed().current.map(id => id + '.json')].sort());
});

test('a process exiting after publication leaves readable markers until the lease expires and writes resume', t => {
  const dir = fresh(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const seen = child(dir, now, `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to !== store.indexPath()) return rename(from, to);
      fs.renameSync = rename;
      store.writeTaskSnapshot(${JSON.stringify(row('pending', 'beta', 'completed'))});
      rename(from, to);
      process.exit(44);
    };
    store.writeTaskSnapshot(${JSON.stringify(row('base'))});
  `);
  assert.equal(seen.status, 44, seen.stderr);
  assert.deepEqual(Object.keys(raw()), ['base']);
  assert.equal(store.readIndex().pending.status, 'completed');
  assert.equal(store.getTaskByJobId('job-pending', 'beta').taskId, 'pending');
  assert.equal(store.getTaskByJobId('job-pending', 'alpha'), null);
  now += PUBLISH_MS - 1;
  store.writeTaskSnapshot(row('queued', 'alpha', 'queued'));
  assert.deepEqual(Object.keys(raw()), ['base']);
  assert.equal(store.getLatestTaskForChat('chat-queued', 'alpha').status, 'queued');
  assert.equal(store.deleteTaskSnapshot('pending', 'beta').ok, true);
  assert.equal(store.readIndex().pending, undefined);
  now++;
  store.writeTaskSnapshot(row('last'));
  assert.deepEqual(Object.keys(raw()).sort(), ['base', 'last', 'queued']);
  assert.deepEqual(fs.readdirSync(dir).sort(), [store.INDEX_FILE, 'base.json', 'last.json', 'queued.json'].sort());
});

test('an expired writer cannot publish over a successor, even if resumed inside rename', t => {
  const dir = fresh(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const arrived = onPublish(t, () => {
    now += PUBLISH_MS;
    store.writeTaskSnapshot(row('next', 'beta'));
    store.writeTaskSnapshot({ ...row('task', 'alpha', 'cancelled'), jobId: 'replacement' });
    return raw();
  });
  store.writeTaskSnapshot(row('task'));
  assert.deepEqual(Object.keys(arrived()).sort(), ['next', 'task']);
  assert.deepEqual(raw(), arrived());
  assert.equal(raw().task.status, 'cancelled');
  assert.equal(store.getTaskByJobId('job-task', 'alpha'), null);
  assert.equal(store.getTaskByJobId('replacement', 'alpha').status, 'cancelled');
  assert.deepEqual(fs.readdirSync(dir).sort(), [store.INDEX_FILE, 'next.json', 'task.json'].sort());
});

test('a reader observing pending changes never resurrects deleted or replaced jobs', t => {
  fresh(t);
  store.writeTaskSnapshot(row('kept'));
  const state = onPublish(t, () => {
    store.writeTaskSnapshot(row('old', 'beta', 'completed'));
    const before = store.getTaskByJobId('job-old', 'beta')?.status;
    const removed = store.deleteTaskSnapshot('old', 'beta').ok;
    const absent = store.getLatestTaskForChat('chat-old', 'beta');
    store.writeTaskSnapshot({ ...row('old', 'beta'), jobId: 'current' });
    return { before, removed, absent, current: store.getTaskByJobId('current', 'beta')?.status };
  });
  store.writeTaskSnapshot(row('task'));
  assert.deepEqual(state(), { before: 'completed', removed: true, absent: null, current: 'running' });
  assert.equal(raw().old.jobId, 'current');
  assert.equal(store.getTaskByJobId('job-old', 'beta'), null);
  assert.deepEqual(Object.keys(raw()).sort(), ['kept', 'old', 'task']);
});

test('a delayed producer indexes the actual newer snapshot of the same task', t => {
  fresh(t);
  const rename = fs.renameSync;
  let replaced = false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to);
    if (!replaced && to === store.snapshotPathFor('task')) {
      replaced = true;
      store.writeTaskSnapshot({ ...row('task', 'alpha', 'completed'), jobId: 'current' });
    }
  });
  store.writeTaskSnapshot(row('task'));
  assert.ok(replaced);
  assert.equal(raw().task.jobId, 'current');
  assert.equal(raw().task.status, 'completed');
  assert.equal(store.listActiveTasksForChat('chat-task', 'alpha').length, 0);
});

test('maintenance rejects an overlapping replacement with EBUSY and can retry after publication', t => {
  const dir = fresh(t);
  store.writeTaskSnapshot(row('previous'));
  const status = fn => { try { fn(); return 'unexpected'; } catch (error) { return error.code; } };
  const seen = onPublish(t, () => [
    status(() => store.writeIndex({})),
    status(() => store.rebuildIndex()),
  ]);
  store.writeTaskSnapshot(row('newer', 'beta'));
  assert.deepEqual(seen(), ['EBUSY', 'EBUSY']);
  assert.deepEqual(Object.keys(raw()).sort(), ['newer', 'previous']);
  const rebuilt = store.rebuildIndex();
  assert.deepEqual(rebuilt, raw());
  store.writeIndex(rebuilt);
  assert.deepEqual(store.readIndex(), rebuilt);
  assert.deepEqual(fs.readdirSync(dir).sort(), [store.INDEX_FILE, 'newer.json', 'previous.json'].sort());
});

test('a delayed delete cannot erase the index entry of a new snapshot published under that id', t => {
  fresh(t);
  store.writeTaskSnapshot(row('retry', 'alpha', 'completed'));
  const unlink = fs.unlinkSync;
  const hook = t.mock.method(fs, 'unlinkSync', file => {
    unlink(file);
    if (file !== store.snapshotPathFor('retry')) return;
    hook.mock.restore();
    store.writeTaskSnapshot({ ...row('retry'), jobId: 'new' });
  });
  assert.equal(store.deleteTaskSnapshot('retry', 'alpha').ok, true);
  assert.equal(raw().retry.jobId, 'new');
  assert.equal(store.getTaskByJobId('new', 'alpha').status, 'running');
});

test('a lookup confirmed against a prior index cannot return the replacement job or another owner', t => {
  fresh(t);
  for (const patch of [{ jobId: 'retry' }, { userId: 'other' }, { chatId: 'moved' }]) {
    const task = row('task');
    store.writeTaskSnapshot(task);
    const read = fs.readFileSync;
    let replaced = false;
    const hook = t.mock.method(fs, 'readFileSync', (file, ...args) => {
      const bytes = read(file, ...args);
      if (file === store.indexPath()) {
        hook.mock.restore();
        replaced = true;
        store.writeTaskSnapshot({ ...task, ...patch });
      }
      return bytes;
    });
    assert.equal(store.getTaskByJobId(task.jobId, task.userId), null);
    assert.ok(replaced);
    assert.equal(store.getTaskByJobId(patch.jobId || task.jobId, patch.userId || task.userId)?.taskId, task.taskId);
  }
});


test('an abrupt exit immediately after publishing the snapshot still permits a read-only lookup', t => {
  const dir = fresh(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const worker = child(dir, now, `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (to === store.snapshotPathFor('durable')) process.exit(45);
    };
    store.writeTaskSnapshot(${JSON.stringify(row('durable', 'beta', 'completed'))});
  `);
  assert.equal(worker.status, 45, worker.stderr);
  assert.equal(fs.existsSync(store.indexPath()), false);
  assert.equal(store.getTaskByJobId('job-durable', 'beta').status, 'completed');
  assert.equal(store.getLatestTaskForChat('chat-durable', 'alpha'), null);
  assert.equal(fs.existsSync(store.indexPath()), false, 'readers must not repair by writing');
  now += PUBLISH_MS;
  store.writeTaskSnapshot(row('second'));
  assert.deepEqual(Object.keys(raw()).sort(), ['durable', 'second']);
  assert.deepEqual(fs.readdirSync(dir).sort(), [store.INDEX_FILE, 'durable.json', 'second.json'].sort());
});

test('a stale marker never assigns a mismatched snapshot to its original task', t => {
  fresh(t);
  const seen = onPublish(t, () => {
    store.writeTaskSnapshot(row('pending'));
    const file = store.snapshotPathFor('pending');
    fs.writeFileSync(file, JSON.stringify(row('different', 'other-owner')));
    const mismatched = store.readIndex().pending;
    fs.writeFileSync(file, 'null');
    return [mismatched, store.readIndex().pending];
  });
  store.writeTaskSnapshot(row('first'));
  assert.deepEqual(seen(), [undefined, undefined]);
  assert.deepEqual(Object.keys(raw()), ['first']);
});

test('no extra data files, writes or flushes survive an uncontended update', t => {
  const dir = fresh(t);
  const saved = store.writeTaskSnapshot(row('one'));
  const sync = t.mock.method(fs, 'fsyncSync').mock;
  const writes = t.mock.method(fs, 'writeSync').mock;
  const moves = t.mock.method(fs, 'renameSync').mock;
  store.writeTaskSnapshot({ ...saved, status: 'completed' });
  assert.equal(sync.callCount(), 2);
  assert.equal(writes.callCount(), 2);
  assert.deepEqual(moves.calls.map(call => call.arguments[1]), [store.snapshotPathFor('one'), store.indexPath()]);
  assert.deepEqual(fs.readdirSync(dir).sort(), [store.INDEX_FILE, 'one.json'].sort());
  assert.deepEqual(raw(), store.readIndex());
});

for (const exhausted of [false, true]) {
  test('retain a committed snapshot when index replacement fails' + (exhausted ? ' without space for a pending marker' : ''), t => {
    const dir = fresh(t);
    store.writeTaskSnapshot(row('existing'));
    const before = raw();
    const rename = fs.renameSync;
    const mkdir = fs.mkdirSync;
    const warnings = t.mock.method(console, 'warn', () => {});
    let snapshotWrites = 0;
    const move = t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === store.indexPath()) throw Object.assign(new Error('index unavailable'), { code: 'EIO' });
      if (to === store.snapshotPathFor('new')) snapshotWrites++;
      return rename(from, to);
    });
    const space = t.mock.method(fs, 'mkdirSync', (target, ...args) => {
      if (exhausted && path.basename(target).startsWith('pending.')) {
        throw Object.assign(new Error('no room for another marker'), { code: 'ENOSPC' });
      }
      return mkdir(target, ...args);
    });
    store.writeTaskSnapshot(row('new', 'beta'));
    move.mock.restore();
    space.mock.restore();
    assert.equal(snapshotWrites, 1);
    assert.equal(warnings.mock.callCount(), 1);
    assert.deepEqual(raw(), before, 'uncommitted index bytes never replace a valid base');
    assert.deepEqual(Object.keys(store.readIndex()).sort(), ['existing', 'new']);
    assert.equal(store.getTaskByJobId('job-new', 'beta')?.taskId, 'new');
    assert.deepEqual(store.listActiveTasksForChat('chat-new', 'alpha'), []);
    const future = Date.now() + PUBLISH_MS + 1;
    t.mock.method(Date, 'now', () => future);
    store.writeTaskSnapshot(row('next'));
    assert.deepEqual(Object.keys(raw()).sort(), ['existing', 'new', 'next']);
    assert.equal(fs.existsSync(path.join(dir, store.INDEX_FILE + '.writing')), false);
  });
}

function readFailure(t, pathToFail) {
  const read = fs.readFileSync;
  return t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === pathToFail) throw Object.assign(new Error('synthetic unavailable file'), { code: 'EIO' });
    return read(file, ...args);
  });
}

test('an unreadable base stays intact, and a later write consolidates the pending change', t => {
  fresh(t);
  store.writeTaskSnapshot(row('prior'));
  const index = raw();
  const silent = t.mock.method(console, 'warn', () => {});
  const fault = readFailure(t, store.indexPath());
  store.writeTaskSnapshot(row('later', 'beta'));
  assert.throws(() => store.listActiveTasksForChat('chat-prior', 'alpha'), { code: 'EIO' });
  fault.mock.restore();
  assert.equal(silent.mock.callCount(), 1);
  assert.deepEqual(raw(), index);
  assert.deepEqual(Object.keys(store.readIndex()).sort(), ['later', 'prior']);
  store.writeTaskSnapshot(row('third'));
  assert.deepEqual(Object.keys(raw()).sort(), ['later', 'prior', 'third']);
});

test('partial or structurally invalid indexes are never silently replaced, and explicit rebuild recovers', t => {
  t.mock.method(console, 'warn', () => {});
  for (const bytes of ['{incomplete', '[]', 'null', '{"old":null}']) {
    fresh(t);
    store.writeTaskSnapshot(row('old'));
    fs.writeFileSync(store.indexPath(), bytes);
    store.writeTaskSnapshot(row('new'));
    assert.equal(fs.readFileSync(store.indexPath(), 'utf8'), bytes);
    assert.deepEqual(store.readIndex(), {});
    assert.throws(() => store.listActiveTasksForChat('chat-new', 'alpha'), SyntaxError);
    assert.deepEqual(Object.keys(store.rebuildIndex()).sort(), ['new', 'old']);
    assert.deepEqual(raw(), store.readIndex());
  }
});

test('pending reads are isolated by owner, coalesced by task and independent of marker order', t => {
  fresh(t);
  store.writeTaskSnapshot(row('prior'));
  const list = fs.readdirSync;
  const journal = store.indexPath() + '.writing';
  t.mock.method(fs, 'readdirSync', (...args) => list(...args).reverse());
  let io;
  const during = onPublish(t, () => {
    for (let i = 1; i <= 8; i++) store.writeTaskSnapshot({ ...row('second', 'beta'), jobId: 'job-' + i });
    const count = list(journal).length;
    const latest = store.getTaskByJobId('job-8', 'beta')?.taskId;
    io = readFailure(t, store.snapshotPathFor('second'));
    let unavailable;
    try { store.listActiveTasksForChat('chat-second', 'beta'); } catch (err) { unavailable = err.code; }
    return { count, latest, unavailable, prior: store.getTaskByJobId('job-prior', 'alpha')?.taskId };
  });
  store.writeTaskSnapshot(row('unrelated'));
  assert.deepEqual(during(), { count: 2, latest: 'second', unavailable: 'EIO', prior: 'prior' });
  assert.equal(raw().unrelated.userId, 'alpha');
  assert.equal(list(journal).length, 1);
  io.mock.restore();
  assert.equal(store.getLatestTaskForChat('chat-second', 'beta').jobId, 'job-8');
  store.writeTaskSnapshot(row('after'));
  assert.equal(raw().second.jobId, 'job-8');
  assert.equal(fs.existsSync(journal), false);
});

test('an update arriving during consolidation remains visible without an unbounded writer loop', t => {
  fresh(t);
  const rename = fs.renameSync;
  let rounds = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === store.indexPath()) {
      if (++rounds === 1) store.writeTaskSnapshot(row('peer', 'beta'));
      else if (rounds === 2) store.writeTaskSnapshot({ ...row('peer', 'beta', 'completed'), jobId: 'retry' });
    }
    return rename(from, to);
  });
  store.writeTaskSnapshot(row('main'));
  assert.equal(rounds, 2);
  assert.equal(raw().peer.status, 'running');
  assert.equal(store.getTaskByJobId('job-peer', 'beta'), null);
  assert.equal(store.getTaskByJobId('retry', 'beta').status, 'completed');
  store.writeTaskSnapshot(row('more'));
  assert.equal(raw().peer.status, 'completed');
});

test('cleanup retains unreadable, invalid, non-terminal and retry snapshots, including referenced files', t => {
  const dir = fresh(t);
  const artifacts = path.join(dir, 'output');
  fs.mkdirSync(artifacts);
  const id = '0123456789abcdef';
  const old = '2000-01-01T00:00:00.000Z';
  const meta = path.join(artifacts, id + '.json');
  fs.writeFileSync(meta, JSON.stringify({ id, createdAt: old }));
  fs.writeFileSync(path.join(artifacts, id + '-file.txt'), 'synthetic');
  store.writeTaskSnapshot({ ...row('active'), updatedAt: old, artifacts: [{ id }] });
  store.writeTaskSnapshot({ ...row('pending', 'alpha', 'cancelled'), updatedAt: old, retryPending: true });
  store.writeTaskSnapshot({ ...row('phase', 'alpha', 'verifying'), updatedAt: old });
  const fault = readFailure(t, store.snapshotPathFor('active'));
  const result = store.pruneAndCleanup({ artifactDir: artifacts, maxFiles: 0 });
  assert.equal(result.prune.deleted, 0);
  assert.equal(result.cleanup.removed, 0);
  fault.mock.restore();
  assert.equal(store.readTaskSnapshot('active').status, 'running');
  assert.equal(store.readTaskSnapshot('pending').retryPending, true);
  assert.equal(store.readTaskSnapshot('phase').status, 'verifying');
  const broken = store.snapshotPathFor('active');
  fs.writeFileSync(broken, '{incomplete');
  assert.equal(store.pruneTaskSnapshots({ maxFiles: 0 }).deleted, 0);
  assert.equal(fs.readFileSync(broken, 'utf8'), '{incomplete');
  assert.equal(store.cleanupOrphanedArtifacts({ artifactDir: artifacts }).removed, 0);
  assert.equal(fs.readdirSync(artifacts).length, 2);
  store.writeTaskSnapshot(row('active'));
  const metaFault = readFailure(t, meta);
  assert.equal(store.cleanupOrphanedArtifacts({ artifactDir: artifacts }).removed, 0);
  metaFault.mock.restore();
  assert.equal(store.cleanupOrphanedArtifacts({ artifactDir: artifacts }).removed, 2);
});

for (const expiry of [0, PUBLISH_MS]) {
  test('a retry invalidates the final prune rename, elapsed ' + expiry, t => {
    fresh(t);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    store.writeTaskSnapshot({ ...row('task', 'alpha', 'completed'), updatedAt: '2000-01-01T00:00:00Z' });
    const file = store.snapshotPathFor('task');
    const rename = fs.renameSync;
    let crossed = false;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (from === file && !crossed) {
        crossed = true;
        now += expiry;
        store.writeTaskSnapshot({ ...row('task'), jobId: 'retry' });
      }
      return rename(from, to);
    });
    const result = store.pruneTaskSnapshots({ maxFiles: 0 });
    assert.ok(crossed);
    assert.equal(result.deleted, 0);
    assert.equal(store.readTaskSnapshot('task').jobId, 'retry');
    assert.equal(store.getTaskByJobId('retry', 'alpha').status, 'running');
  });
}

test('an incomplete rebuild cannot publish a partial replacement', t => {
  fresh(t);
  store.writeTaskSnapshot(row('kept'));
  store.writeTaskSnapshot(row('other', 'beta'));
  const base = raw();
  const fault = readFailure(t, store.snapshotPathFor('kept'));
  assert.throws(() => store.rebuildIndex(), { code: 'EIO' });
  fault.mock.restore();
  assert.deepEqual(raw(), base);
  assert.deepEqual(store.rebuildIndex(), base);
});

test('each write has at most two bounded folds, even with obsolete markers', t => {
  fresh(t);
  const journal = store.indexPath() + '.writing';
  fs.mkdirSync(journal);
  // Names only, no workers or actual workload.
  for (let i = 0; i <= FOLD_LIMIT * 2; i++) fs.mkdirSync(path.join(journal, 'pending.-.missing-' + i));
  const read = fs.readFileSync;
  let misses = 0;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (path.basename(file).startsWith('missing-')) misses++;
    return read(file, ...args);
  });
  store.writeTaskSnapshot(row('first'));
  assert.equal(misses, FOLD_LIMIT * 2);
  assert.equal(fs.readdirSync(journal).length, 1);
  store.writeTaskSnapshot(row('second'));
  assert.equal(misses, FOLD_LIMIT * 2 + 1);
  assert.equal(fs.existsSync(journal), false);
  assert.deepEqual(Object.keys(raw()).sort(), ['first', 'second']);
});

test('a transient unlink failure restores the terminal snapshot instead of deleting it a second time', t => {
  fresh(t);
  store.writeTaskSnapshot({ ...row('finished', 'alpha', 'completed'), updatedAt: '2000-01-01T00:00:00Z' });
  const original = fs.unlinkSync;
  let injected = false;
  t.mock.method(fs, 'unlinkSync', file => {
    if (!injected && path.basename(file) === 'payload') {
      injected = true;
      throw Object.assign(new Error('synthetic unlink error'), { code: 'EIO' });
    }
    return original(file);
  });
  const result = store.pruneTaskSnapshots({ maxFiles: 0 });
  assert.ok(injected);
  assert.deepEqual(result, { deleted: 0, deletedCorrupt: 0, deletedOverflow: 0 });
  assert.equal(store.getTaskByJobId('job-finished', 'alpha').status, 'completed');
  assert.equal(store.pruneTaskSnapshots().deleted, 1);
  assert.equal(store.readIndex().finished, undefined);
});
