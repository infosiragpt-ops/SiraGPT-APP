'use strict';

// Cooperating producers share the task volume. Only this account's small
// list and its snapshots are consulted; never walk other users' directories.
// A revision is immutable. Moving the *previous* unique pointer to a fresh
// name is compare-and-swap: a paused writer cannot publish after another
// writer has advanced, even if its old reservation has since expired.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { ATTEMPT_TTL_SECONDS } = require('./agent-task-retry');
const { MIN_RETENTION_MS } = require('./task-launch');

const PREPARE_MS = 2 * 60 * 1000;
const RETRY_MS = ATTEMPT_TTL_SECONDS * 1000;
const HEAD = /^([a-f0-9-]{36})\.head$/;
const TASK = /^[a-zA-Z0-9._-]{1,120}$/;
const ACTIVE = new Set(['running', 'queued']);
const TERMINAL = new Set(['completed', 'failed', 'error', 'cancelled']);

function accountDirectory(store, owner) {
  if (!owner) throw Error('missing_capacity_owner');
  const key = createHash('sha256').update(String(owner)).digest('hex');
  return path.join(store.getTaskStoreDir(), '.capacity', key);
}

function remove(file) {
  try { fs.unlinkSync(file); } catch { /* never remove another revision */ }
}

function writeState(dir, id, entries) {
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(entries),
    { flag: 'wx', mode: 0o600, flush: true });
}

function initialise(dir) {
  if (fs.existsSync(dir)) return;
  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { mode: 0o700, recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.init-'));
  const id = randomUUID();
  try {
    writeState(stage, id, []);
    fs.writeFileSync(path.join(stage, id + '.head'), '', { flag: 'wx', mode: 0o600 });
    fs.renameSync(stage, dir); // cannot replace another nonempty directory
  } catch (err) {
    remove(path.join(stage, id + '.json'));
    remove(path.join(stage, id + '.head'));
    try { fs.rmdirSync(stage); } catch { /* only our own empty stage */ }
    if (!['EEXIST', 'ENOTEMPTY'].includes(err.code)) throw err;
  }
}

function update(dir, change) {
  initialise(dir);
  for (let i = 0; i < 32; i++) {
    const heads = fs.readdirSync(dir).filter(name => HEAD.test(name));
    if (heads.length !== 1) continue; // directory changed during enumeration
    const head = path.join(dir, heads[0]);
    const file = path.join(dir, HEAD.exec(heads[0])[1] + '.json');
    let rows;
    try { rows = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
      if (err.code === 'ENOENT' && !fs.existsSync(head)) continue;
      throw err;
    }
    if (!Array.isArray(rows) || !rows.every(row => row && TASK.test(row.taskId) &&
        typeof row.nonce === 'string' && Number.isSafeInteger(row.createdAt) &&
        Number.isSafeInteger(row.windowMs) && (row.sentAt == null || Number.isSafeInteger(row.sentAt)))) {
      throw Error('invalid_capacity_record');
    }
    const { next, result } = change(rows, Date.now());
    if (!next || JSON.stringify(next) === JSON.stringify(rows)) {
      if (fs.existsSync(head)) return result;
      continue;
    }
    const id = randomUUID();
    writeState(dir, id, next);
    try {
      fs.renameSync(head, path.join(dir, id + '.head'));
    } catch (err) {
      remove(path.join(dir, id + '.json'));
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    remove(file);
    return result;
  }
  throw Error('capacity_busy');
}

function keep(row, snapshot, now) {
  // The sender must still own the same nonce to switch from preparing to
  // dispatched. Unconfirmed handoffs outlive the preliminary lease.
  if (row.sentAt == null) return now - row.createdAt < PREPARE_MS;
  if (snapshot && ACTIVE.has(snapshot.status)) return true;
  if (snapshot && !snapshot.retryPending && TERMINAL.has(snapshot.status)
      && (!row.jobId || snapshot.jobId === row.jobId)) return false;
  // A terminal snapshot from BEFORE a retry is not evidence of completion.
  // Expiry only frees capacity. It never resubmits or clears retryPending.
  return now - row.sentAt < row.windowMs;
}

function reserve(store, owner, cap, {
  taskId = randomUUID(), jobId, scope, requestHash, workflowWindow,
} = {}) {
  if (!TASK.test(taskId)) throw Error('invalid_capacity_task');
  const dir = accountDirectory(store, owner);
  const nonce = randomUUID();
  const windowMs = jobId ? RETRY_MS
    : Number.isSafeInteger(workflowWindow) && workflowWindow > 0 ? workflowWindow : MIN_RETENTION_MS;
  const admission = update(dir, (rows, now) => {
    const snapshots = new Map();
    const next = rows.filter(row => {
      const snapshot = store.getTaskSnapshotForUser(row.taskId, owner);
      if (snapshot) snapshots.set(row.taskId, snapshot);
      return keep(row, snapshot, now);
    });
    // Adopt already-running tasks from older producers. Once observed, they
    // remain accounted for even if two subsequent writes race in _index.json.
    const tracked = new Set(next.map(row => row.taskId));
    for (const task of store.getRunningTasksForUser(owner, { limit: cap + 1, includePendingRetries: true })) {
      if (!task || tracked.has(task.taskId) || String(task.userId) !== String(owner)) continue;
      const pending = task.retryPending && !ACTIVE.has(task.status);
      const sentAt = pending ? Date.parse(task.updatedAt) : now;
      if (pending && now - sentAt >= RETRY_MS) continue;
      if (!pending && !ACTIVE.has(task.status)) continue;
      tracked.add(task.taskId);
      snapshots.set(task.taskId, task);
      next.push({ taskId: task.taskId, nonce: randomUUID(), createdAt: now,
        sentAt: Number.isFinite(sentAt) ? sentAt : now, windowMs: pending ? RETRY_MS : MIN_RETENTION_MS });
    }
    const duplicate = next.find(row => row.taskId === taskId || (scope && row.scope === scope));
    if (duplicate) {
      let outcome = 'busy';
      if (jobId && duplicate.jobId !== jobId) outcome = 'changed';
      if (scope) outcome = duplicate.requestHash !== requestHash ? 'conflict' : 'replay';
      return { next, result: { outcome, taskId: duplicate.taskId, createdAt: duplicate.createdAt } };
    }
    if (next.length >= cap) {
      const active = next.slice(0, cap).map(row => {
        const snapshot = snapshots.get(row.taskId);
        return { taskId: row.taskId, status: ACTIVE.has(snapshot?.status) ? snapshot.status : 'pending',
          displayGoal: String(snapshot?.displayGoal || '').slice(0, 120) };
      });
      return { next, result: { outcome: 'full', active } };
    }
    next.push({ taskId, nonce, scope, requestHash, jobId, createdAt: now, windowMs });
    return { next, result: { outcome: 'reserved', taskId } };
  });
  if (admission.outcome !== 'reserved') return admission;
  return {
    ...admission,
    activate() {
      return update(dir, (rows, now) => {
        const found = rows.find(row => row.nonce === nonce);
        if (!found || found.sentAt != null || now - found.createdAt >= PREPARE_MS) return { result: false };
        return { next: rows.map(row => row === found ? { ...row, sentAt: now } : row), result: true };
      });
    },
    // Only for a definitive failure BEFORE dispatch. Never release merely
    // because the HTTP client disconnected or a queue receipt was lost.
    release() {
      update(dir, rows => ({ next: rows.filter(row => row.nonce !== nonce) }));
    },
  };
}

module.exports = { reserve, PREPARE_MS };
