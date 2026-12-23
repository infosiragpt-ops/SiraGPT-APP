'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

// All producers share a volume with coherent listings and atomic rename.
// Moving an expired writer's unique staging directory fences its rename.
const PUBLISH_MS = 30_000;
const FOLD_LIMIT = 32;
const ENTRY = /^(?:(\d{1,16})\.(p?)[a-f0-9-]{36}|pending)\.([a-f0-9]{64}|-)\.([a-zA-Z0-9_.-]{0,120})$/;
const scope = id => id ? createHash('sha256').update(String(id)).digest('hex') : '-';

function project(index, row) {
  if (!row?.taskId || !row.userId) return;
  index[row.taskId] = {
    userId: row.userId,
    status: row.status || 'running',
    ...(row.retryPending && { retryPending: true }),
    chatId: row.chatId || null,
    jobId: row.jobId || null,
    createdAt: row.createdAt || row.updatedAt || '',
    updatedAt: row.updatedAt || row.createdAt || '',
  };
}

function entries(root) {
  try {
    return fs.readdirSync(root).flatMap(name => {
      const match = ENTRY.exec(name);
      return match ? [{ name, started: Number(match[1] || 0), pruning: !!match[2], owner: match[3], taskId: match[4] }] : [];
    });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function release(dir, orphan = false) {
  if (orphan) {
    try { fs.unlinkSync(path.join(dir, 'payload')); } catch { /* no incomplete write */ }
  }
  try { fs.rmdirSync(dir); } catch { /* already taken over */ }
}

// One directory per waiting task even during sustained contention. A
// consolidator claims its own generation *before* reading the snapshot.
function defer(root, owner, taskId) {
  if (!taskId) return;
  try { fs.mkdirSync(path.join(root, 'pending.' + owner + '.' + taskId), { mode: 0o700 }); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
}

function claim(root, changes) {
  const claimed = [];
  for (const entry of changes) {
    // Always fence expired writers, even beyond the payload read budget.
    if (!entry.started && claimed.length >= FOLD_LIMIT) continue;
    if (!entry.name.startsWith('0.')) {
      const target = '0.' + randomUUID() + '.' + entry.owner + '.' + entry.taskId;
      try { fs.renameSync(path.join(root, entry.name), path.join(root, target)); } catch (err) {
        if (err.code === 'ENOENT') continue; // already published or handed off
        throw err;
      }
      entry.name = target;
    }
    if (claimed.length < FOLD_LIMIT) claimed.push(entry);
  }
  return claimed;
}

function createTaskIndex({ indexPath, snapshotPathFor, safeTaskId, atomicWriteJson }) {
  const staging = () => indexPath() + '.writing';

  function readBase() {
    const file = indexPath();
    if (!fs.statSync(file, { throwIfNoEntry: false })) return {};
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError('Invalid task index');
    for (const id in data) {
      if (!data[id] || typeof data[id] !== 'object' || Array.isArray(data[id])) throw new SyntaxError('Invalid task index row');
    }
    return data;
  }

  // A marker names a task, never its state. Only the current snapshot can
  // attest to the owner, chat, job and state, including deletion or retry.
  function reconcile(index, changes, unreadable) {
    for (const id of new Set(changes.map(entry => entry.taskId))) {
      if (!id || id === '_index') continue;
      try {
        const row = JSON.parse(fs.readFileSync(snapshotPathFor(id), 'utf8'));
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new SyntaxError('Invalid task snapshot');
        if (row.taskId === id && row.userId) project(index, row);
        else delete index[id];
      } catch (err) {
        if (err.code === 'ENOENT') delete index[id];
        else if (unreadable) unreadable.add(id);
        else throw err;
      }
    }
    return index;
  }

  function readIndex(userId) {
    // List before reading the base. A consolidated marker may disappear
    // only after the base containing its change has been published.
    const changes = entries(staging());
    const index = readBase();
    if (!changes.length) return index;
    const owner = scope(userId);
    return reconcile(index, userId ? changes.filter(e => e.owner === '-' || e.owner === owner) : changes);
  }

  function publish(taskId, owner, change, writeSnapshot, fold = true, pruning = false) {
    // Publish our presence before listing peers. If both writers see each
    // other, both can safely yield, and readers still see their snapshots.
    const root = staging();
    const started = Math.max(1, Date.now());
    const name = started + (pruning ? '.p' : '.') + randomUUID() + '.' + owner + '.' + taskId;
    const mine = path.join(root, name);
    fs.mkdirSync(mine, { recursive: true, mode: 0o700 });
    const temporary = path.join(mine, 'payload');
    let ready = !writeSnapshot;
    let published = false;
    let retainMarker = false;
    let claimed = [];
    try {
      const others = entries(root).filter(entry => entry.name !== name);
      const live = entry => entry.started && Math.abs(started - entry.started) < PUBLISH_MS;
      // Stage the snapshot here too. A crash after its publication still
      // leaves a hint for readers, even before the index is touched.
      if (writeSnapshot) {
        for (const peer of others) {
          if (!peer.started || peer.taskId !== taskId) continue;
          if (pruning) return; // never retire a task with a live writer
          if (peer.pruning) {
            // Invalidate the destination *before* publishing a retry. A
            // nonempty directory means the old snapshot was already moved.
            try { fs.rmdirSync(path.join(root, peer.name)); } catch (err) {
              if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
            }
          }
        }
        if (!writeSnapshot(temporary)) return;
        ready = true;
      }
      if (others.some(live)) {
        defer(root, owner, taskId);
        return;
      }
      // Fence old writers before consuming the base they could replace.
      claimed = claim(root, others);
      const index = change();
      const unreadable = new Set();
      reconcile(index, claimed, unreadable);
      atomicWriteJson(indexPath(), index, { temporary });
      published = true;
      for (const entry of claimed) {
        if (unreadable.has(entry.taskId)) defer(root, entry.owner, entry.taskId);
        release(path.join(root, entry.name), true);
      }
      return index;
    } catch (err) {
      if (ready && err.code === 'ENOENT' && !fs.existsSync(mine)) return; // already fenced
      // Snapshot and index have separate commit points. A failed index
      // write or rename must leave a readable hint for the committed task.
      // If even a new directory fails, keep this writer's original marker.
      if (ready && !published) {
        try { defer(root, owner, taskId); } catch { retainMarker = true; }
        for (const entry of claimed) {
          defer(root, entry.owner, entry.taskId);
          release(path.join(root, entry.name), true);
        }
      }
      throw err;
    } finally {
      if (!retainMarker) release(mine);
      try { fs.rmdirSync(root); } catch (err) {
        // Fold late arrivals once, even after losing a snapshot revision.
        // Further arrivals stay readable until the next write.
        if (fold && ['ENOTEMPTY', 'EEXIST'].includes(err.code)) {
          try {
            const left = entries(root);
            if (left.length && left.every(entry => !entry.started)) publish('', '-', readBase, null, false);
          } catch { /* base unavailable, keep the pending markers */ }
        }
      }
    }
  }

  function update(taskId, snapshot, writeSnapshot, deleted = false, userId = snapshot?.userId) {
    publish(safeTaskId(taskId), scope(userId), () => {
      const index = readBase();
      if (snapshot) project(index, snapshot);
      else if (deleted && fs.existsSync(snapshotPathFor(taskId))) reconcile(index, [{ taskId }]);
      else delete index[taskId];
      return index;
    }, writeSnapshot, true, deleted);
  }

  return {
    readIndex,
    // The legacy inspection API returns {} on malformed files. Work reads
    // and all mutations instead need to distinguish failure from no tasks.
    inspectIndex() {
      try { return readIndex(); } catch (err) {
        if (err instanceof SyntaxError) return {};
        throw err;
      }
    },
    indexSnapshot: (row, writeSnapshot) => update(row.taskId, row, writeSnapshot),
    removeFromIndex: taskId => update(taskId),
    removeDeleted: (taskId, userId, retire) => update(taskId, null, retire, true, userId),
    // Full replacement has no individual task to defer. Maintenance callers
    // must retry the whole operation on EBUSY, never overwrite a live writer.
    maintainIndex(replace) {
      const index = publish('', '-', replace);
      if (!index) throw Object.assign(new Error('task-store: index publication in progress'), { code: 'EBUSY' });
      return index;
    },
  };
}

module.exports = { createTaskIndex, project, PUBLISH_MS, FOLD_LIMIT };
