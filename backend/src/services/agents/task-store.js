/**
 * Durable task store for long-running agent tasks.
 *
 * The in-memory ACTIVE_AGENT_TASKS map is necessary for live cancellation,
 * but it is not enough for 2-5 hour work: browser reloads, SSE disconnects
 * and process restarts must still leave an inspectable task trace. This
 * store writes compact task snapshots atomically to disk. It deliberately
 * has no database dependency so it works in local/dev and CI without a
 * migration, while keeping a stable interface that can be backed by Postgres
 * later.
 */

const fs = require('fs');
const path = require('path');
const taskStorePrismaSync = require('./task-store-prisma-sync');
const { createTaskIndex, project: projectTaskIndex } = require('./task-index');
const agentMetrics = require('./metrics');
const { statusForAgentStopReason } = require('./react-run-outcome');
const {
  MAX_SIMULTANEOUS_DOCUMENTS,
} = require('../../config/document-batch-limits');

const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EVENT_LIMIT = 1000;
const MAX_SNAPSHOT_BYTES = 1024 * 1024; // 1 MB — compress beyond this
const DEFAULT_MAX_FILES = 5000;
const DEFAULT_STALE_RUNNING_MS = 6 * 60 * 60 * 1000;

function getTaskStoreDir() {
  return process.env.AGENT_TASK_STORE_DIR
    || path.join(process.cwd(), 'uploads', 'agent-tasks');
}

function ensureDir() {
  const dir = getTaskStoreDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeTaskId(value) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 120);
}

function snapshotPathFor(taskId) {
  const clean = safeTaskId(taskId);
  if (!clean) throw new Error('task-store: taskId is required');
  return path.join(ensureDir(), `${clean}.json`);
}

function nowIso() {
  return new Date().toISOString();
}

function trimEvents(events, limit = DEFAULT_EVENT_LIMIT) {
  const list = Array.isArray(events) ? events : [];
  if (list.length <= limit) return list;
  return list.slice(list.length - limit);
}

function sanitizeTaskRecord(record = {}) {
  const now = nowIso();
  return {
    taskId: String(record.taskId || ''),
    userId: String(record.userId || ''),
    userClearance: ['enterprise', 'paid', 'authenticated', 'public', 'sandbox'].includes(String(record.userClearance || '').toLowerCase())
      ? String(record.userClearance).toLowerCase()
      : 'authenticated',
    chatId: record.chatId || null,
    disableMemory: record.disableMemory === true,
    userMessageId: record.userMessageId || null,
    assistantMessageId: record.assistantMessageId || null,
    jobId: record.jobId || null,
    // Persisted before enqueue. A lost acknowledgement must never turn an
    // old terminal snapshot back into an offer to run another attempt.
    retryPending: record.retryPending === true,
    queueName: record.queueName || record.queue || null,
    traceId: record.traceId || null,
    documentPolicy: record.documentPolicy || null,
    agentGoal: String(record.agentGoal || '').slice(0, 4000),
    systemContract: String(record.systemContract || '').slice(0, 4000),
    fileIds: Array.isArray(record.fileIds) ? record.fileIds.map(String).slice(0, MAX_SIMULTANEOUS_DOCUMENTS) : [],
    displayGoal: String(record.displayGoal || '').slice(0, 4000),
    model: record.model || null,
    // The user picked `model` in the composer: a retry or a boot resume keeps
    // it (owner policy: a picked model is never switched).
    modelPinned: record.modelPinned === true,
    status: record.status || 'running',
    createdAt: record.createdAt || now,
    updatedAt: record.updatedAt || now,
    // Liveness stamp for still-alive UI after SSE drop. Heartbeats pulse
    // this without appending events (OpenClaw lastEventAt idea, native rewrite).
    lastEventAt: record.lastEventAt || record.updatedAt || now,
    cancelledAt: record.cancelledAt || null,
    // Latch for idempotent Stop after SSE reconnect (#588). A second
    // POST /cancel must not append another E_CANCELLED. Native rewrite
    // of OpenClaw's already-aborted / idempotent run-handle clear.
    cancelRequestedAt: record.cancelRequestedAt || null,
    completedAt: record.completedAt || null,
    failedAt: record.failedAt || null,
    terminalMetricRecorded: record.terminalMetricRecorded === true,
    terminalMetricStatus: ['success', 'error', 'cancelled'].includes(record.terminalMetricStatus)
      ? record.terminalMetricStatus
      : null,
    maxSteps: record.maxSteps || null,
    maxRuntimeMs: record.maxRuntimeMs || null,
    streamState: record.streamState || { steps: [], artifacts: [], finalText: '', done: false },
    executionProfile: record.executionProfile || null,
    intentAlignmentProfile: record.intentAlignmentProfile || null,
    taskPlan: record.taskPlan || null,
    openclawRuntimeProfile: record.openclawRuntimeProfile || null,
    universalTaskContract: record.universalTaskContract || null,
    enterpriseExecutionGraph: record.enterpriseExecutionGraph || null,
    enterpriseRuntimeProfile: record.enterpriseRuntimeProfile || null,
    enterpriseToolRuntimePlan: record.enterpriseToolRuntimePlan || null,
    enterpriseQaBoardReview: record.enterpriseQaBoardReview || null,
    agenticOperatingCore: record.agenticOperatingCore || null,
    durableExecution: record.durableExecution || null,
    events: trimEvents(record.events, record.eventLimit || DEFAULT_EVENT_LIMIT),
    lastEventSeq: Number.isFinite(Number(record.lastEventSeq)) ? Number(record.lastEventSeq) : 0,
    stats: record.stats || null,
    artifacts: record.artifacts || [],
    checkpoints: trimEvents(record.checkpoints, 200),
    // Opaque react-agent loop checkpoint (messages trace + breaker state)
    // written at every step boundary; lets an interrupted run resume from
    // its last completed step instead of restarting from 0. Whitelisted
    // here or every snapshot write would silently drop it.
    runnerCheckpoint: record.runnerCheckpoint || null,
  };
}

const SNAPSHOT_CHANGED = new Error('task-store: snapshot changed during write');
const REVISION_OPTIONS = { bigint: true, throwIfNoEntry: false };

function sameRevision(left, right) {
  return left && right && left.dev === right.dev && left.ino === right.ino
    && left.ctimeNs === right.ctimeNs && left.size === right.size;
}

function atomicWriteJson(filePath, payload, { ifAbsent = false, revision, temporary: tmp }) {
  // Write compact JSON. Short writes report bytes, which can split a UTF-8
  // code point, so retry from the byte offset in the same encoded buffer.
  const bytes = Buffer.from(JSON.stringify(payload));
  const fd = fs.openSync(tmp, 'wx');
  try {
    try {
      let offset = 0;
      while (offset < bytes.length) {
        const remaining = bytes.length - offset;
        const written = fs.writeSync(fd, bytes, offset, remaining);
        if (!Number.isSafeInteger(written) || written <= 0 || written > remaining) {
          throw Object.assign(new Error('task-store: incomplete JSON write'), { code: 'EIO' });
        }
        offset += written;
      }
      try { fs.fsyncSync(fd); } catch (err) {
        // Some filesystems do not support fsync. A real I/O or disk-space
        // failure must never publish a potentially incomplete replacement.
        if (!['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(err?.code)) throw err;
      }
    } finally {
      fs.closeSync(fd);
    }
    if (ifAbsent) {
      // Publish only a complete, flushed file and never replace a worker's
      // snapshot. A read followed by rename would still race another process.
      try { fs.linkSync(tmp, filePath); } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        return false;
      } finally {
        try { fs.unlinkSync(tmp); } catch { /* never remove the destination */ }
      }
    } else {
      if (revision) {
        // Catch replacements while preparing/flushing the bytes. This is not
        // a filesystem CAS: another process may still race the final rename.
        const latest = fs.statSync(filePath, REVISION_OPTIONS);
        if (!sameRevision(latest, revision)) throw SNAPSHOT_CHANGED;
      }
      fs.renameSync(tmp, filePath);
    }
    return true;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* Preserve the original failure. */ }
    throw err;
  }
}

function persistSnapshot(snapshot, options) {
  let committed = false;
  try {
    indexSnapshot(snapshot, temporary => {
      committed = atomicWriteJson(snapshotPathFor(snapshot.taskId), snapshot, { ...options, temporary });
      return committed;
    });
  } catch (err) {
    if (!committed) throw err;
    // The snapshot was already durably published. Never replay its mutation.
    console.warn('[task-store] index update failed for', snapshot.taskId, '-', err?.message || err);
  }
  return committed;
}

function writeTaskSnapshot(record, { ifAbsent = false, revision } = {}) {
  const snapshot = sanitizeTaskRecord(record);
  if (!snapshot.taskId) throw new Error('task-store: taskId is required');
  if (!snapshot.userId) throw new Error('task-store: userId is required');
  snapshot.updatedAt = snapshot.updatedAt || nowIso();
  if (!persistSnapshot(snapshot, { ifAbsent, revision })) return null;
  taskStorePrismaSync.schedulePrismaSync(snapshot);
  return snapshot;
}

function readTaskSnapshot(taskId) {
  try {
    const file = snapshotPathFor(taskId);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function getTaskSnapshotForUser(taskId, userId) {
  const snapshot = readTaskSnapshot(taskId);
  if (!snapshot || String(snapshot.userId) !== String(userId || '')) return null;
  return snapshot;
}

// One fresh parse per synchronous mutation. If a replica replaced the file
// while we worked, discard the temporary bytes and recompute from disk.
// No cache, no waiting, no replay of an already published mutation.
function mutateCurrentSnapshot(taskId, userId, mutate) {
  const file = snapshotPathFor(taskId);
  let jobId;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const revision = fs.statSync(file, REVISION_OPTIONS);
    if (!revision) return attempt ? null : mutate(null);
    const current = getTaskSnapshotForUser(taskId, userId);
    if (!current || current.taskId !== String(taskId)) return null;
    if (attempt && current.jobId !== jobId) return null;
    jobId = current.jobId;
    try {
      return mutate(current, revision, attempt > 0);
    } catch (error) {
      if (error !== SNAPSHOT_CHANGED) throw error;
    }
  }
  throw Object.assign(new Error('task-store: snapshot kept changing'), { code: 'EAGAIN' });
}

function updateTaskSnapshot(taskId, userId, patch = {}, { ifCurrent } = {}) {
  const existing = getTaskSnapshotForUser(taskId, userId);
  if (!existing) return null;
  // Compare inside the synchronous read/modify/write, before touching the
  // reservation. A worker can advance while a route checks chat ownership.
  // This is a local guard; independent producers use the same queue job id.
  if (ifCurrent && JSON.stringify(existing) !== JSON.stringify(ifCurrent)) return null;
  return commitTaskPatch(taskId, existing, patch);
}

function commitTaskPatch(taskId, existing, patch, revision) {
  const next = sanitizeTaskRecord({
    ...existing,
    ...patch,
    updatedAt: patch.updatedAt || nowIso(),
    events: patch.events || existing.events,
    checkpoints: patch.checkpoints || existing.checkpoints,
  });
  persistSnapshot(next, { revision });
  return next;
}

// Max serialized size of a runner checkpoint. The react-agent trace is
// already bounded by compaction (~60k chars) so a normal checkpoint is far
// below this; the cap only guards against pathological observations.
const RUNNER_CHECKPOINT_MAX_CHARS = (() => {
  const v = Number(process.env.SIRAGPT_RUNNER_CHECKPOINT_MAX_CHARS);
  return Number.isFinite(v) && v > 0 ? v : 700_000;
})();

/**
 * Persist the react-agent loop checkpoint for a running task. Read-modify-
 * write of the snapshot's `runnerCheckpoint` field; best-effort by contract
 * (a failed checkpoint write must never break the live run — callers wrap
 * in try/catch). Oversized checkpoints are dropped, keeping the previous one.
 */
function saveRunnerCheckpoint(taskId, userId, checkpoint) {
  if (!taskId || !userId || !checkpoint || typeof checkpoint !== 'object') return null;
  try {
    const serialized = JSON.stringify(checkpoint);
    if (serialized.length > RUNNER_CHECKPOINT_MAX_CHARS) {
      console.warn(`[task-store] runner checkpoint too large (${serialized.length} chars) for ${taskId} — keeping previous`);
      return null;
    }
  } catch {
    return null;
  }
  return updateTaskSnapshot(taskId, userId, { runnerCheckpoint: checkpoint });
}

function checkRunningTask(task, current) {
  if (!current || current.taskId !== task.taskId || current.userId !== String(task.userId)
      || current.chatId !== (task.chatId || null) || current.jobId !== task.jobId || current.retryPending) return 'stale';
  if (current.cancelRequestedAt || current.cancelledAt || current.status === 'cancelled') return 'cancelled';
  return current.status === 'running' && !current.streamState?.done ? null : 'stale';
}

// A synchronous receipt check for the gap between a database read and
// the first insert. No Redis or database call inside the transaction. A
// replacement or in-place change invalidates the previous check.
function watchRunningTask(task) {
  const file = snapshotPathFor(task.taskId);
  let previous;
  return () => {
    const revision = fs.statSync(file, REVISION_OPTIONS);
    if (!revision) return 'stale';
    if (previous && revision.dev === previous.dev && revision.ino === previous.ino
        && revision.ctimeNs === previous.ctimeNs && revision.size === previous.size) return null;
    const blocked = checkRunningTask(task, readTaskSnapshot(task.taskId));
    previous = blocked ? null : revision;
    return blocked;
  };
}

function appendTaskEvent(snapshotLike, event, streamState, options = {}) {
  if (!snapshotLike?.taskId || !snapshotLike?.userId || !event) return null;
  if (options.ifRunning) {
    return mutateCurrentSnapshot(snapshotLike.taskId, snapshotLike.userId, (current, revision) =>
      checkRunningTask(snapshotLike, current) ? null :
        persistTaskEvent(current, snapshotLike, event, streamState, options, revision));
  }
  const existing = getTaskSnapshotForUser(snapshotLike.taskId, snapshotLike.userId)
    || sanitizeTaskRecord(snapshotLike);
  return persistTaskEvent(existing, snapshotLike, event, streamState, options);
}

function persistTaskEvent(existing, snapshotLike, event, streamState, options, revision) {
  const next = applyTaskEvent(existing, snapshotLike, event, streamState, options);
  if (next === existing) return existing;
  const written = persistTerminalMetricObservation({
    current: existing,
    observedStatus: next.status,
    persist: (markerPatch) => writeTaskSnapshot({ ...next, ...markerPatch }, { revision }),
  });
  taskStorePrismaSync.schedulePrismaSync(written, next.events.at(-1));
  return written;
}

// Only contiguous, already reduced pairs with no intermediate side effects.
// Starts, retries, terminal transitions and standalone events keep their
// individual persistence boundary and terminal notification path.
function appendTaskEvents(task, entries, options = {}) {
  const stale = { snapshot: null, events: [], reason: 'stale' };
  if (!task?.taskId || !task.userId || task.status !== 'running') return stale;
  const first = entries?.[0]?.event;
  const second = entries?.[1]?.event;
  const valid = (first?.type === 'queue_status' && first.status === 'running' && second?.type === 'document_policy')
    || (first?.type === 'step_done' && ['step_start', 'checkpoint'].includes(second?.type));
  if (!Array.isArray(entries) || entries.length !== 2 || !valid
      || entries.some(entry => !entry.streamState || entry.streamState.done)) {
    throw new Error('task-store: expected an active event pair');
  }
  return mutateCurrentSnapshot(task.taskId, task.userId, (existing, revision) => {
    if (!existing || String(existing.jobId || '') !== String(task.jobId || '')
        || entries.some(({ event }) => (event.jobId && String(event.jobId) !== String(existing.jobId || ''))
          || (event.taskId && String(event.taskId) !== existing.taskId))
        || (task.chatId && String(task.chatId) !== String(existing.chatId || ''))
        || existing.retryPending) return stale;
    if (existing.cancelRequestedAt || existing.status === 'cancelled') {
      return { snapshot: existing, events: [], reason: 'cancelled' };
    }
    if (!['queued', 'running'].includes(existing.status) || existing.streamState?.done) return stale;
    let next = existing;
    const events = [];
    for (const { event, streamState } of entries) {
      next = sanitizeTaskRecord(applyTaskEvent(next, task, event, streamState, options));
      // Keep both stamped events even when the replay window is only one.
      events.push(next.events.at(-1));
    }
    const snapshot = writeTaskSnapshot(next, { revision });
    for (const event of events) taskStorePrismaSync.schedulePrismaSync(snapshot, event);
    return { snapshot, events };
  }) || stale;
}

// Build the producer's initial event log in memory. After publishing, only
// the worker may advance it. A late queue/policy event must never rewind a
// running or terminal task while the producer is awaiting its SQL mirror.
function createQueuedSnapshot(record, entries = [], options = {}) {
  let next = sanitizeTaskRecord(record);
  if (next.status !== 'queued' || !next.jobId) throw Error('invalid_queue_snapshot');
  for (const { event, streamState } of entries) {
    next = applyTaskEvent(next, next, event, streamState, options);
    if (next.status !== 'queued') throw Error('invalid_queue_event');
  }
  return writeTaskSnapshot(next, { ifAbsent: true });
}

// Publish a worker only after checking the exact receipt we're replacing.
// There may be no file yet (the worker won the enqueue race). Never replace
// a producer's competing first write, or append diagnostics to a stale job.
function startWorkerTask({ taskId, userId, jobId }, admission, build, options = {}) {
  const commit = (existing, revision) => {
    const skip = admission.check(existing);
    if (skip) return { skip };
    const record = build(existing);
    const replacement = existing && existing.jobId !== jobId;
    if (!existing && admission.confirm) {
      record.runnerCheckpoint = admission.resumeCheckpoint || null;
      record.userClearance = admission.clearance;
    }
    if (existing && !replacement) {
      record.runnerCheckpoint = existing.runnerCheckpoint;
      record.artifacts = existing.artifacts;
      record.streamState = existing.streamState || record.streamState;
    }
    const events = [];
    let next = record;
    if (replacement) {
      record.runnerCheckpoint = admission.resumeCheckpoint || null;
      record.userClearance = admission.clearance;
      // The admitted retry beat its producer's ACK. Publish the boundary
      // and the new job together, preserving the prior replay log.
      const event = { type: 'repair_attempt', status: 'queued', message: 'Nuevo intento en cola.',
        ...(admission.bootResume ? { bootResume: true } : {}) };
      const queued = applyTaskEvent(existing, { ...record, status: 'queued' }, event, record.streamState, options);
      events.push(queued.events.at(-1));
      next = { ...record, events: queued.events, lastEventSeq: queued.lastEventSeq, checkpoints: queued.checkpoints };
    }
    if (admission.attribution) {
      next = applyTaskEvent(next, next, admission.attribution, next.streamState, options);
      events.push(next.events.at(-1));
    }
    const written = writeTaskSnapshot(next, { revision, ifAbsent: !existing });
    if (!written) return null;
    for (const event of events) taskStorePrismaSync.schedulePrismaSync(written, event);
    record.events = written.events;
    record.checkpoints = written.checkpoints;
    record.lastEventSeq = written.lastEventSeq;
    return { record };
  };
  // The producer can also win the retry ACK race by replacing the prior
  // job id. Re-read only the expected job and recheck Stop in either case.
  return mutateCurrentSnapshot(taskId, userId, commit)
    || mutateCurrentSnapshot(taskId, userId, (current, revision) =>
      current?.jobId === jobId ? commit(current, revision) : null)
    || { skip: { taskId, skipped: true } };
}

function applyTaskEvent(existing, snapshotLike, event, streamState, options) {
  const lastSeq = Number.isFinite(Number(existing.lastEventSeq))
    ? Number(existing.lastEventSeq)
    : Math.max(0, ...(existing.events || []).map((evt) => Number(evt.seq) || 0));
  const seq = Number.isFinite(Number(event.seq)) && Number(event.seq) > 0
    ? Number(event.seq)
    : lastSeq + 1;
  const stamped = {
    ...event,
    id: event.id || `${snapshotLike.taskId}:${seq}`,
    seq,
    ts: event.ts || nowIso(),
  };
  const explicitRetry = snapshotLike.status === 'queued'
    && snapshotLike.jobId && String(snapshotLike.jobId) !== String(existing.jobId || '')
    && ['repair_attempt', 'queue_status'].includes(stamped.type) && stamped.status === 'queued';
  const alreadyFinished = TERMINAL_STATUSES.has(existing.status) && existing.streamState?.done && !explicitRetry;
  // The replay log is public execution state too: keeping the failed status
  // while appending a late successful done/text/artifact would still publish
  // contradictory results on reconnect. No write, sequence or dual-write for
  // an already closed attempt. Final metadata is persisted via markTaskStatus.
  if (alreadyFinished) return existing;
  const observedStatus = terminalStatusObservedByEvent(stamped, snapshotLike.status);
  // Done must already be terminal when persisted, before the producer awaits
  // message persistence. Later progress can carry its stale running snapshot;
  // only an explicit retry starts a new attempt, never a late step or done.
  const status = observedStatus || (stamped.type === 'checkpoint' && TERMINAL_STATUSES.has(existing.status)
    ? existing.status
    : snapshotLike.status || existing.status);
  const nextState = explicitRetry
    ? { ...(streamState || existing.streamState), done: false, error: undefined, errorCode: undefined, stoppedReason: undefined }
    : streamState || existing.streamState;
  const events = trimEvents([...(existing.events || []), stamped], options.eventLimit || DEFAULT_EVENT_LIMIT);
  const checkpoints = [...(existing.checkpoints || [])];
  if (shouldCheckpoint(stamped)) {
    checkpoints.push({
      ts: stamped.ts,
      type: stamped.type,
      status,
      eventCount: events.length,
      stepCount: streamState?.steps?.length || existing.streamState?.steps?.length || 0,
      artifactCount: streamState?.artifacts?.length || existing.streamState?.artifacts?.length || 0,
    });
  }
  const next = {
    ...existing,
    status,
    ...(explicitRetry ? {
      jobId: String(snapshotLike.jobId),
      queueName: snapshotLike.queueName || existing.queueName,
      retryPending: false,
      failedAt: null,
      completedAt: null,
      stats: null,
      cancelledAt: null,
      cancelRequestedAt: null,
    } : {}),
    disableMemory: snapshotLike.disableMemory === true || existing.disableMemory === true,
    userMessageId: snapshotLike.userMessageId || existing.userMessageId || null,
    assistantMessageId: snapshotLike.assistantMessageId || existing.assistantMessageId || null,
    streamState: nextState,
    events,
    lastEventSeq: seq,
    lastEventAt: stamped.ts || nowIso(),
    checkpoints: trimEvents(checkpoints, 200),
    updatedAt: nowIso(),
  };
  if (status === 'failed' || status === 'error') next.failedAt = existing.failedAt || stamped.ts;
  if (status === 'cancelled') next.cancelledAt = existing.cancelledAt || stamped.ts;
  if (status === 'completed') next.completedAt = existing.completedAt || stamped.ts;
  if (stamped.type === 'file_artifact' && stamped.artifact) {
    const current = Array.isArray(next.artifacts) ? [...next.artifacts] : [];
    const filename = String(stamped.artifact.filename || '').trim().toLowerCase();
    const format = String(stamped.artifact.format || stamped.artifact.mime || '').trim().toLowerCase();
    const existingIndex = current.findIndex((artifact) => (
      artifact.id === stamped.artifact.id
      || (
        filename
        && String(artifact.filename || '').trim().toLowerCase() === filename
        && String(artifact.format || artifact.mime || '').trim().toLowerCase() === format
      )
    ));
    if (existingIndex >= 0) current.splice(existingIndex, 1, stamped.artifact);
    else current.push(stamped.artifact);
    next.artifacts = current;
  }
  return next;
}

function shouldCheckpoint(event) {
  return ['meta', 'queue_status', 'document_policy', 'framework_status', 'human_approval_required', 'human_approval_resolved', 'checkpoint', 'quality_gate', 'repair_attempt', 'step_start', 'step_done', 'file_artifact', 'final_text', 'done', 'error'].includes(event.type);
}

const TERMINAL_STATUS_TO_METRIC_STATUS = Object.freeze({
  completed: 'success',
  error: 'error',
  failed: 'error',
  cancelled: 'cancelled',
});
const TERMINAL_STATUSES = new Set(Object.keys(TERMINAL_STATUS_TO_METRIC_STATUS));
const AUTO_COMPACT_EVENT_THRESHOLD = 400;
const AUTO_COMPACT_KEEP_RECENT = 150;

// ── Terminal notification (inbox + webhooks) ────────────────────────
// The trigger `agent.task.completed` was declared in trigger-registry but no
// producer ever published it, so a long /agentes task finishing while the
// user was away left no trace in the notification inbox. The first terminal
// observation of a task (the same latch that increments the terminal metric
// exactly once) now publishes agent.task.{completed|failed|cancelled}; the
// registry persists the inbox row and fans out to the user's webhooks.
// Best-effort by contract: it can never alter or delay the status write.
const TERMINAL_STATUS_TO_EVENT = Object.freeze({
  completed: 'agent.task.completed',
  error: 'agent.task.failed',
  failed: 'agent.task.failed',
  cancelled: 'agent.task.cancelled',
});
const TERMINAL_NOTIFY_IDEMPOTENCY_MS = 24 * 60 * 60 * 1000;
const TERMINAL_GOAL_EXCERPT_CHARS = 300;

function terminalNotifyEnabled(env = process.env) {
  const flag = String(env.SIRAGPT_AGENT_TASK_NOTIFY ?? '').trim();
  if (flag === '0') return false;
  if (flag === '1') return true;
  // Unit tests drive the store with fake users; never write inbox rows for
  // them (tests that need the hook inject a notifier explicitly).
  if (env.NODE_ENV === 'test') return false;
  // Same gate as codex/run-completion: without a database there is no inbox
  // and no webhook table to fan out to (local dev).
  return Boolean(env.DATABASE_URL) || env.NODE_ENV === 'production';
}

function buildTerminalNotification(task, status) {
  const event = TERMINAL_STATUS_TO_EVENT[status];
  if (!event || !task?.taskId || !task?.userId) return null;
  const startedAt = Date.parse(task.createdAt || '') || null;
  const finishedAt = Date.parse(task.completedAt || task.failedAt || task.cancelledAt || task.updatedAt || '') || Date.now();
  const goal = String(task.displayGoal || task.agentGoal || '').trim().slice(0, TERMINAL_GOAL_EXCERPT_CHARS);
  return {
    event,
    userId: task.userId,
    payload: {
      taskId: task.taskId,
      chatId: task.chatId || null,
      status,
      goal,
      model: task.model || null,
      createdAt: task.createdAt || null,
      finishedAt: new Date(finishedAt).toISOString(),
      durationMs: startedAt ? Math.max(0, finishedAt - startedAt) : null,
    },
  };
}

// Turns that ended by handing their work to a durable delivery (a 5-hour
// transcription) notify when the RESULT is posted, not when the turn ends:
// «Tarea terminada» would arrive hours before anything is ready.
// A follow-up folded into that pending delivery («y tradúcelo») is the same:
// its result arrives with the delivery.
const DEFERRED_NOTIFICATION_STOP_REASONS = new Set(['media_delivery_handoff', 'media_delivery_amended']);

function deferredNotification(task) {
  const reason = String(task?.stats?.stoppedReason || task?.streamState?.stoppedReason || '').split(':', 1)[0].trim();
  return DEFERRED_NOTIFICATION_STOP_REASONS.has(reason);
}

function defaultTerminalNotifier({ task, status, env = process.env }) {
  if (!terminalNotifyEnabled(env)) return;
  if (status === 'completed' && deferredNotification(task)) return;
  const built = buildTerminalNotification(task, status);
  if (!built) return;
  // Lazy require: the registry pulls Prisma/webhook modules the store must
  // not depend on at load time (local dev, CI without a database).
  // eslint-disable-next-line global-require
  const registry = require('../trigger-registry');
  Promise.resolve()
    .then(() => registry.publish(built.event, built.payload, built.userId, { idempotencyTtlMs: TERMINAL_NOTIFY_IDEMPOTENCY_MS }))
    .catch((err) => {
      if (env.NODE_ENV !== 'test') console.warn('[task-store] terminal notification failed:', err?.message || err);
    });
}

let terminalNotifier = defaultTerminalNotifier;

/** Test hook: replace (or restore with null) the terminal notifier. */
function __setTerminalNotifier(fn) {
  terminalNotifier = typeof fn === 'function' ? fn : defaultTerminalNotifier;
}

function notifyTerminalObservation(task, status) {
  // Turn failure tracker: a failed agent task (or a transcription batch with
  // failed files) is a failed user turn for Admin → Logs. Fire-and-forget,
  // off in tests unless SIRAGPT_TURN_FAILURES=1.
  try {
    // eslint-disable-next-line global-require
    const turnFailures = require('../observability/turn-failures');
    if (turnFailures.enabled()) {
      Promise.resolve().then(() => turnFailures.recordAgentTaskFailure(task, status)).catch(() => {});
    }
  } catch (_) { /* advisory */ }
  try {
    terminalNotifier({ task, status, env: process.env });
  } catch (err) {
    // A notification bug must never turn a finished task into an error.
    if (process.env.NODE_ENV !== 'test') console.warn('[task-store] terminal notifier threw:', err?.message || err);
  }
}

function terminalStatusObservedByEvent(event, snapshotStatus) {
  if (event?.type === 'done') {
    if (snapshotStatus === 'cancelled') return 'cancelled';
    const status = statusForAgentStopReason(event.stoppedReason);
    if (status === 'completed' && ['failed', 'error'].includes(snapshotStatus)) return snapshotStatus;
    return status;
  }
  if (TERMINAL_STATUSES.has(snapshotStatus)) return snapshotStatus;
  return null;
}

/**
 * Persist a local terminal-observation marker and then increment the process
 * counter once for this snapshot. This is deliberately not a durable/CAS
 * guarantee: concurrent replicas and a crash between the local write and the
 * counter update still require the U0 transactional outbox.
 */
function persistTerminalMetricObservation({
  current,
  observedStatus,
  persist,
}) {
  const metricStatus = TERMINAL_STATUS_TO_METRIC_STATUS[observedStatus] || null;
  const alreadyRecorded = current?.terminalMetricRecorded === true;
  const markerPatch = metricStatus
    ? {
      terminalMetricRecorded: true,
      terminalMetricStatus: current?.terminalMetricStatus || metricStatus,
    }
    : {};
  const written = persist(markerPatch);

  if (written && metricStatus && !alreadyRecorded) {
    try {
      agentMetrics.counter('agent_task_terminal_total', { status: metricStatus });
    } catch {
      // Best-effort process telemetry must never alter the task transition.
    }
    // Exactly-once per task by the same latch as the metric: the inbox row and
    // the user's webhooks see one terminal event, not one per status rewrite.
    notifyTerminalObservation(written, observedStatus);
  }
  return written;
}

function markTaskStatus(taskLike, status, patch = {}, { ifRunning = false } = {}) {
  if (!taskLike?.taskId || !taskLike?.userId) return null;
  return mutateCurrentSnapshot(taskLike.taskId, taskLike.userId, (existing, revision, changed) => {
    if (ifRunning && checkRunningTask(taskLike, existing)) return null;
    if (existing?.jobId && taskLike.jobId && String(existing.jobId) !== String(taskLike.jobId)) return null;
    if (changed && ((existing.cancelRequestedAt && status !== 'cancelled')
        || (TERMINAL_STATUSES.has(existing.status) && status !== existing.status))) return existing;
    return markCurrentStatus(taskLike, status, patch, existing, revision);
  });
}

function markCurrentStatus(taskLike, status, patch, existing, revision) {
  // Defend against legacy producers treating every closed stream as success.
  // Explicit queued/running transitions remain available for a user retry.
  if (status === 'completed' && ['failed', 'error', 'cancelled'].includes(existing?.status) && existing.streamState?.done) {
    status = existing.status;
    patch = {
      ...patch,
      streamState: existing.streamState,
      completedAt: existing.completedAt || null,
      stats: { ...(patch.stats || {}), ...(existing.stats || {}), stoppedReason: existing.streamState.stoppedReason },
    };
  }
  const state = patch.streamState || existing?.streamState || taskLike.streamState;
  if (status === 'completed' && state?.done) status = statusForAgentStopReason(state.stoppedReason);
  const stamp = nowIso();
  const statusPatch = { status, updatedAt: stamp, ...patch };
  // A completed run's loop checkpoint is dead weight (and a spurious-resume
  // hazard); error/cancelled KEEP theirs so /retry can resume mid-run.
  if (status === 'completed' && statusPatch.runnerCheckpoint === undefined) statusPatch.runnerCheckpoint = null;
  if (status === 'completed') statusPatch.completedAt = patch.completedAt || stamp;
  if (status === 'cancelled') statusPatch.cancelledAt = patch.cancelledAt || stamp;
  if (status === 'error' || status === 'failed') statusPatch.failedAt = patch.failedAt || stamp;
  const current = existing || sanitizeTaskRecord(taskLike);
  const result = persistTerminalMetricObservation({
    current,
    observedStatus: status,
    persist: (markerPatch) => {
      const nextPatch = { ...statusPatch, ...markerPatch };
      if (!existing) return writeTaskSnapshot({ ...taskLike, ...nextPatch }, { ifAbsent: true });
      return commitTaskPatch(taskLike.taskId, existing, nextPatch, revision);
    },
  });

  // Auto-compact long traces when the task reaches a terminal state.
  // The compaction runs after the status write so a crash mid-compact
  // can't lose the terminal status itself; the compaction is best-effort.
  if (result) {
    taskStorePrismaSync.schedulePrismaSync(result);
  }
  if (result && TERMINAL_STATUSES.has(status)) {
    const eventCount = Array.isArray(result.events) ? result.events.length : 0;
    if (eventCount > AUTO_COMPACT_EVENT_THRESHOLD) {
      try {
        compactSnapshotEvents(result.taskId, result.userId, { keepRecent: AUTO_COMPACT_KEEP_RECENT });
      } catch (err) {
        // Terminal status already persisted; a failed compaction just leaves the
        // snapshot growing toward MAX_SNAPSHOT_BYTES — surface why it didn't shrink.
        console.warn('[task-store] auto-compaction failed for', result.taskId, '-', err?.message || err);
      }
    }
  }
  return result;
}

// ── Fast user-index ─────────────────────────────────────────────
// Maintains _index.json so listTaskSnapshotsForUser avoids scanning
// and parsing every snapshot file. The index is a map of { taskId -> { userId, status, updatedAt, createdAt } }
// and is rebuilt on write/update to stay consistent.

const INDEX_FILE = '_index.json';

function indexPath() {
  return path.join(ensureDir(), INDEX_FILE);
}

const { readIndex, inspectIndex, indexSnapshot, removeFromIndex, removeDeleted, maintainIndex } = createTaskIndex({
  indexPath, snapshotPathFor, safeTaskId, atomicWriteJson,
});

function updateIndexForSnapshot(snapshot) {
  if (!snapshot?.taskId || !snapshot.userId) return;
  indexSnapshot(snapshot.createdAt || snapshot.updatedAt ? snapshot : { ...snapshot, updatedAt: nowIso() });
}

function writeIndex(index) {
  maintainIndex(() => ({ ...index }));
}

function rebuildIndex() {
  return maintainIndex(scanIndex);
}

function scanIndex() {
  const dir = ensureDir();
  const index = {};
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    try {
      const snapshot = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (!snapshot?.userId || snapshot.taskId + '.json' !== entry) throw new SyntaxError('Invalid task snapshot');
      projectTaskIndex(index, snapshot);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // no partial replacement on an incomplete scan
    }
  }
  return index;
}

// ── List & prune ────────────────────────────────────────────────

function listTaskSnapshotsForUser(userId, { limit = 50, useIndex = true } = {}) {
  const dir = ensureDir();
  const rows = [];

  if (useIndex) {
    // Fast path: read the index, then load only matching snapshots
    const index = readIndex(userId);
    const matching = Object.entries(index)
      .filter(([, meta]) => String(meta.userId) === String(userId || ''))
      .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0))
      .slice(0, limit);
    for (const [taskId] of matching) {
      const snapshot = readTaskSnapshot(taskId);
      // Re-validate ownership after loading. The index is a cache that can drift
      // out of sync with the snapshot files; trusting its userId blindly would
      // leak another user's task if the index ever mapped a taskId to the wrong
      // owner. The slow path already does this check.
      if (snapshot && String(snapshot.userId) === String(userId || '')) rows.push(snapshot);
    }
    return rows;
  }

  // Slow path: scan directory (fallback if index is missing/corrupt)
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    try {
      const snapshot = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (String(snapshot.userId) === String(userId || '')) rows.push(snapshot);
    } catch {
      // Ignore corrupt snapshots
    }
  }
  return rows
    .sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0))
    .slice(0, limit);
}

/**
 * Delete a task snapshot if it belongs to `userId`. Refuses to delete
 * a running/queued task unless `force` is set, so a panicked user
 * can't accidentally yank an in-flight job. Returns
 * { ok, reason? } so callers branch on stable codes.
 */
function deleteTaskSnapshot(taskId, userId, { force = false } = {}) {
  const snapshot = getTaskSnapshotForUser(taskId, userId);
  if (!snapshot) return { ok: false, reason: 'not_found_or_forbidden' };
  if (!force && (snapshot.status === 'running' || snapshot.status === 'queued')) {
    return { ok: false, reason: 'task_active' };
  }
  try {
    fs.unlinkSync(snapshotPathFor(taskId));
  } catch (err) {
    if (err.code !== 'ENOENT') return { ok: false, reason: 'unlink_failed' };
  }
  try { removeDeleted(taskId, userId); } catch { /* index is best-effort */ }
  return { ok: true };
}

// The staging directory is private to this cleanup. A live writer can
// invalidate it before publishing a new attempt. Never unlink the public
// name after a check that could have gone stale in another process.
function retireSnapshot({ taskId, userId, full, revision }) {
  let retired = false;
  try {
    removeDeleted(taskId, userId, temporary => {
      if (!sameRevision(fs.statSync(full, REVISION_OPTIONS), revision)) return false;
      fs.renameSync(full, temporary);
      try { fs.unlinkSync(temporary); } catch (error) {
        // Restore only if the original name is still free.
        fs.linkSync(temporary, full);
        try { fs.unlinkSync(temporary); } catch { /* retry orphan cleanup later */ }
        throw error;
      }
      retired = true;
      return true;
    });
  } catch { /* skipped, replaced, or the index needs repair */ }
  return retired;
}

function pruneTaskSnapshots({
  retentionMs = DEFAULT_RETENTION_MS,
  maxFiles = DEFAULT_MAX_FILES,
} = {}) {
  const dir = ensureDir();
  const cutoff = Date.now() - retentionMs;
  let deleted = 0;
  let deletedOverflow = 0;
  const survivors = [];
  const terminal = new Set(['completed', 'error', 'failed', 'cancelled']);

  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    const full = path.join(dir, entry);
    try {
      const revision = fs.statSync(full, REVISION_OPTIONS);
      if (!revision) continue;
      const snapshot = JSON.parse(fs.readFileSync(full, 'utf8'));
      const updatedAt = Date.parse(snapshot?.updatedAt || snapshot?.createdAt || '');
      if (!snapshot?.userId || !snapshot.taskId || snapshot.taskId + '.json' !== entry ||
          safeTaskId(snapshot.taskId) !== snapshot.taskId || !Number.isFinite(updatedAt)) continue;
      const running = !terminal.has(snapshot.status) || snapshot.retryPending === true;
      const row = { full, revision, taskId: snapshot.taskId, userId: snapshot.userId, updatedAt, running };
      if (!running && updatedAt < cutoff) {
        if (retireSnapshot(row)) deleted++;
      } else {
        survivors.push(row);
      }
    } catch { /* unreadable or incomplete is not evidence of completion */ }
  }

  // The cap is best-effort. Only confirmed terminal tasks may be removed.
  if (Number.isFinite(maxFiles) && survivors.length > maxFiles) {
    const overflow = survivors.filter(row => !row.running).sort((a, b) => a.updatedAt - b.updatedAt);
    for (const row of overflow) {
      if (survivors.length - deletedOverflow <= maxFiles) break;
      if (retireSnapshot(row)) {
        deleted++;
        deletedOverflow++;
      }
    }
  }

  try { require('./task-launch').prune(dir); } catch { /* retry on the next regular sweep */ }
  // Keep the historical counter but never infer a safe deletion from a parse failure.
  return { deleted, deletedCorrupt: 0, deletedOverflow };
}

function getTaskStoreStats({ useIndex = true } = {}) {
  const dir = ensureDir();
  const stats = {
    dir,
    totalFiles: 0,
    totalBytes: 0,
    byStatus: {},
    oldestUpdatedAt: null,
    newestUpdatedAt: null,
  };

  // Fast path: pull status + updatedAt from the index, sizes from stat().
  // Avoids parsing every snapshot JSON, which can be large after a long
  // task run. Falls back to the slow path if the index is missing.
  if (useIndex) {
    const index = readIndex();
    const indexedIds = Object.keys(index);
    if (indexedIds.length > 0) {
      for (const taskId of indexedIds) {
        const meta = index[taskId];
        const full = path.join(dir, `${safeTaskId(taskId)}.json`);
        try {
          const stat = fs.statSync(full);
          stats.totalFiles++;
          stats.totalBytes += stat.size;
        } catch {
          // Index references a snapshot that's gone — skip; rebuildIndex fixes this.
          continue;
        }
        const status = meta.status || 'unknown';
        stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
        const updatedAt = Date.parse(meta.updatedAt || meta.createdAt || 0);
        if (Number.isFinite(updatedAt)) {
          if (!stats.oldestUpdatedAt || updatedAt < stats.oldestUpdatedAt) stats.oldestUpdatedAt = updatedAt;
          if (!stats.newestUpdatedAt || updatedAt > stats.newestUpdatedAt) stats.newestUpdatedAt = updatedAt;
        }
      }
      return stats;
    }
  }

  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    const full = path.join(dir, entry);
    try {
      const stat = fs.statSync(full);
      stats.totalFiles++;
      stats.totalBytes += stat.size;
      const snapshot = JSON.parse(fs.readFileSync(full, 'utf8'));
      const status = snapshot.status || 'unknown';
      stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
      const updatedAt = Date.parse(snapshot.updatedAt || snapshot.createdAt || 0);
      if (Number.isFinite(updatedAt)) {
        if (!stats.oldestUpdatedAt || updatedAt < stats.oldestUpdatedAt) stats.oldestUpdatedAt = updatedAt;
        if (!stats.newestUpdatedAt || updatedAt > stats.newestUpdatedAt) stats.newestUpdatedAt = updatedAt;
      }
    } catch {
      stats.byStatus.corrupt = (stats.byStatus.corrupt || 0) + 1;
    }
  }
  return stats;
}

const ACTIVE_CHAT_TASKS = new Set(['running', 'queued', 'planning', 'executing', 'verifying', 'shipping']);

// The index and snapshots are separate atomic writes. A lookup can race
// an update or follow an outdated entry. Only the selected snapshot can
// attest to the current scope, identity and phase.
function readIndexedSnapshot(taskId) {
  try {
    const row = JSON.parse(fs.readFileSync(snapshotPathFor(taskId), 'utf8'));
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new SyntaxError('Invalid task snapshot');
    return row;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err; // a read failure cannot confirm that the chat is idle
  }
}

function readIndexedChatTask(taskId, chatId, userId) {
  if (!userId || !chatId || !taskId || safeTaskId(taskId) !== taskId || taskId === '_index') return null;
  const task = readIndexedSnapshot(taskId);
  return task?.taskId === taskId && task.userId === userId && task.chatId === chatId ? task : null;
}

function listActiveTasksForChat(chatId, userId, { limit = 10 } = {}) {
  if (!chatId || !userId || limit <= 0) return [];
  return listActiveTasksForChats([chatId], userId, { limitPerChat: limit }).get(chatId) || [];
}

/**
 * Active tasks for MANY chats with ONE read of the index. `GET /api/chats`
 * called listActiveTasksForChat per listed row, i.e. N reads + JSON.parse
 * of the all-users index per page. Same status set, sort and snapshot read
 * as the singular helper.
 * @returns {Map<string, object[]>} chatId → snapshots (most recent first)
 */
function listActiveTasksForChats(chatIds, userId, { limitPerChat = 1 } = {}) {
  const wanted = new Set((Array.isArray(chatIds) ? chatIds : []).map((id) => String(id || '')).filter(Boolean));
  const byChat = new Map();
  if (!userId || !wanted.size) return byChat;
  const index = readIndex(userId);
  const grouped = new Map();
  for (const [taskId, meta] of Object.entries(index)) {
    const chatId = String((meta && meta.chatId) || '');
    if (!wanted.has(chatId)) continue;
    if (meta.userId !== userId) continue;
    if (!ACTIVE_CHAT_TASKS.has(meta.status)) continue;
    if (!grouped.has(chatId)) grouped.set(chatId, []);
    grouped.get(chatId).push([taskId, meta]);
  }
  for (const [chatId, entries] of grouped) {
    entries.sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0));
    const rows = [];
    const limit = Math.max(1, Math.trunc(Number(limitPerChat)) || 1);
    // Apply the result limit to verified rows, not stale pointers. Bound
    // the extra I/O on a damaged index to one default account's capacity.
    const end = Math.min(entries.length, limit + 3);
    for (let i = 0; i < end && rows.length < limit; i++) {
      const snapshot = readIndexedChatTask(entries[i][0], chatId, userId);
      if (snapshot && ACTIVE_CHAT_TASKS.has(snapshot.status)) rows.push(snapshot);
    }
    if (rows.length) byChat.set(chatId, rows);
  }
  return byChat;
}

/**
 * task for the chat (a chat can host multiple sequential agent tasks).
 * Indexed lookup — no full directory scan.
 */
function getLatestTaskForChat(chatId, userId) {
  if (!chatId || !userId) return null;
  const index = readIndex(userId);
  const candidates = Object.entries(index)
    .filter(([, meta]) => meta?.chatId === chatId)
    .filter(([, meta]) => meta.userId === userId)
    .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0));
  if (!candidates.length) return null;
  return readIndexedChatTask(candidates[0][0], chatId, userId);
}

/**
 * Find a task snapshot by jobId (BullMQ / queue worker handle).
 * Used by queue retry logic to locate the durable trace after the
 * in-memory ACTIVE_AGENT_TASKS map is gone.
 */
function getTaskByJobId(jobId, userId) {
  if (!jobId) return null;
  const index = readIndex(userId);
  const matches = Object.entries(index)
    .filter(([, meta]) => String(meta.jobId || '') === String(jobId)
      && (!userId || String(meta.userId) === String(userId)))
    .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0));
  if (!matches.length) return null;
  // The queue may already have published a retry between the index read
  // and this snapshot. Never resolve the prior handle to its replacement.
  const [taskId, meta] = matches[0];
  const row = readIndexedSnapshot(taskId);
  if (!row || row.taskId !== taskId || row.userId !== meta.userId ||
      (row.chatId || null) !== (meta.chatId || null) || String(row.jobId || '') !== String(jobId)) return null;
  return row;
}

/**
 * Return only the running/queued tasks for a user, sorted newest-first.
 * Uses the index for an O(N_user) scan instead of reading every snapshot.
 */
function getRunningTasksForUser(userId, { limit = 50, includePendingRetries = false } = {}) {
  const index = readIndex(userId);
  const matches = Object.entries(index)
    .filter(([, meta]) => String(meta.userId) === String(userId || ''))
    .filter(([, meta]) => meta.status === 'running' || meta.status === 'queued'
      || (includePendingRetries && meta.retryPending))
    .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0))
    .slice(0, limit);
  const rows = [];
  for (const [taskId] of matches) {
    const snapshot = getTaskSnapshotForUser(taskId, userId);
    if (snapshot && snapshot.taskId === taskId &&
        (snapshot.status === 'running' || snapshot.status === 'queued' ||
         (includePendingRetries && snapshot.retryPending))) rows.push(snapshot);
  }
  return rows;
}

/**
 * Per-user metrics: counts by status, total artifacts, recent activity.
 * Reads only the user's snapshots via the index so a single user's
 * dashboard call doesn't walk the entire store.
 */
function getUserTaskMetrics(userId, { lookbackMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const index = readIndex(userId);
  const userTaskIds = Object.entries(index)
    .filter(([, meta]) => String(meta.userId) === String(userId || ''))
    .map(([taskId]) => taskId);

  const since = Date.now() - lookbackMs;
  const metrics = {
    userId: String(userId || ''),
    totalTasks: 0,
    byStatus: {},
    artifactCount: 0,
    recent: { running: 0, queued: 0, completed: 0, failed: 0, cancelled: 0, error: 0 },
    avgDurationMs: null,
    lastTaskAt: null,
  };

  let totalDuration = 0;
  let durationSamples = 0;

  for (const taskId of userTaskIds) {
    const snapshot = getTaskSnapshotForUser(taskId, userId);
    if (!snapshot) continue;
    metrics.totalTasks++;
    const status = snapshot.status || 'unknown';
    metrics.byStatus[status] = (metrics.byStatus[status] || 0) + 1;
    metrics.artifactCount += Array.isArray(snapshot.artifacts) ? snapshot.artifacts.length : 0;

    const updated = Date.parse(snapshot.updatedAt || snapshot.createdAt || 0);
    if (Number.isFinite(updated)) {
      if (!metrics.lastTaskAt || updated > metrics.lastTaskAt) metrics.lastTaskAt = updated;
      if (updated >= since && Object.prototype.hasOwnProperty.call(metrics.recent, status)) {
        metrics.recent[status]++;
      }
    }

    const created = Date.parse(snapshot.createdAt || 0);
    const ended = Date.parse(snapshot.completedAt || snapshot.failedAt || snapshot.cancelledAt || 0);
    if (Number.isFinite(created) && Number.isFinite(ended) && ended >= created) {
      totalDuration += (ended - created);
      durationSamples++;
    }
  }

  if (durationSamples > 0) metrics.avgDurationMs = Math.round(totalDuration / durationSamples);
  return metrics;
}

function findStaleRunningTasks({ staleAfterMs = DEFAULT_STALE_RUNNING_MS } = {}) {
  const dir = ensureDir();
  const cutoff = Date.now() - staleAfterMs;
  const stale = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    try {
      const snapshot = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (snapshot.status !== 'running' && snapshot.status !== 'queued') continue;
      const updatedAt = Date.parse(snapshot.updatedAt || snapshot.createdAt || 0);
      if (!Number.isFinite(updatedAt) || updatedAt < cutoff) {
        stale.push({
          taskId: snapshot.taskId,
          userId: snapshot.userId,
          status: snapshot.status,
          updatedAt: snapshot.updatedAt || snapshot.createdAt,
          jobId: snapshot.jobId || null,
        });
      }
    } catch {
      // Corrupt snapshots are reaped by pruneTaskSnapshots, not here.
    }
  }
  return stale;
}

/**
 * Cheap liveness pulse for an in-flight task. Bumps `updatedAt` +
 * `lastEventAt` so the runtime watchdog and the still-alive UI can tell a
 * live worker from a dead one without appending events (which would grow
 * the replay log). Also refreshes streamState.lastEventAt / heartbeatAt so
 * GET /events after an SSE drop can keep "Pensando…" from going stale.
 * No-ops on missing, foreign, or already-terminal snapshots. Never throws
 * — a heartbeat must not break the live run.
 */
function touchTaskHeartbeat(taskId, userId) {
  if (!taskId || !userId) return null;
  try {
    return mutateCurrentSnapshot(taskId, userId, (existing, revision) => {
      if (!existing || (existing.status !== 'running' && existing.status !== 'queued')) return existing;
      const stamp = nowIso();
      const streamState = existing.streamState && typeof existing.streamState === 'object'
        ? existing.streamState
        : {};
      return commitTaskPatch(taskId, existing, {
        updatedAt: stamp,
        lastEventAt: stamp,
        streamState: { ...streamState, lastEventAt: stamp, heartbeatAt: stamp },
      }, revision);
    });
  } catch {
    return null;
  }
}

function recoverStaleRunningTasks({
  staleAfterMs = DEFAULT_STALE_RUNNING_MS,
  markAs = 'error',
  reason = 'recovered_after_restart',
  skipJobBacked = false,
  // Hard ceiling for job-backed tasks: with Redis configured, rows that
  // carry a jobId are normally left to the BullMQ worker — but a job that
  // has been "running" for this long is a zombie (no legitimate job lives
  // for a day; queue timeouts are minutes). Without a ceiling those rows
  // were skipped FOREVER: rescanned and logged on every boot while their
  // chats showed an eternal in-progress state.
  jobBackedStaleAfterMs = 24 * 60 * 60 * 1000,
  errorMessage = null,
} = {}) {
  const stale = findStaleRunningTasks({ staleAfterMs });
  const recovered = [];
  const skipped = [];
  const jobCutoff = Date.now() - Math.max(staleAfterMs, jobBackedStaleAfterMs);
  for (const row of stale) {
    if (skipJobBacked && row.jobId) {
      const rowUpdatedAt = Date.parse(row.updatedAt || 0);
      const withinJobGrace = Number.isFinite(rowUpdatedAt) && rowUpdatedAt >= jobCutoff;
      if (withinJobGrace) {
        skipped.push({ taskId: row.taskId, userId: row.userId, reason: 'job_backed' });
        continue;
      }
      // Beyond the hard ceiling: zombie job-backed task → recover below.
    }
    const snapshot = readTaskSnapshot(row.taskId);
    if (!snapshot) continue;
    const stamp = nowIso();
    const seq = (Number(snapshot.lastEventSeq) || 0) + 1;
    const recoveryEvent = {
      type: 'error',
      message: (typeof errorMessage === 'string' && errorMessage.trim())
        ? errorMessage.trim()
        : `Task ${reason}; was stuck in ${snapshot.status}`,
      ts: stamp,
      seq,
      id: `${snapshot.taskId}:${seq}`,
    };
    const events = trimEvents([...(snapshot.events || []), recoveryEvent]);
    const next = markTaskStatus(snapshot, markAs, {
      ...(markAs === 'error' || markAs === 'failed' ? { failedAt: stamp } : {}),
      ...(markAs === 'cancelled' ? { cancelledAt: stamp } : {}),
      events,
      lastEventSeq: seq,
      streamState: { ...(snapshot.streamState || {}), done: true, error: reason },
    });
    if (!next) continue;
    recovered.push({ taskId: snapshot.taskId, userId: snapshot.userId, previousStatus: snapshot.status });
  }
  return { recovered, skipped, count: recovered.length, skippedCount: skipped.length };
}

/**
 * compactSnapshotEvents — drop the verbose body from old `tool_call`
 * and `tool_output` events while keeping checkpoints + the most recent
 * `keepRecent` events intact. Used post-completion to shrink long
 * traces (≥500 events of `python_exec` stdout dumps) without losing
 * the structural step timeline.
 *
 * Returns the new event count, or null if the task is missing.
 */
function compactSnapshotEvents(taskId, userId, { keepRecent = 200 } = {}) {
  const snapshot = userId
    ? getTaskSnapshotForUser(taskId, userId)
    : readTaskSnapshot(taskId);
  if (!snapshot) return null;
  if (snapshot.status === 'running' || snapshot.status === 'queued') {
    // Don't compact an active task — its event log is still being written.
    return { skipped: 'task_active', eventCount: (snapshot.events || []).length };
  }
  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  if (events.length <= keepRecent) {
    return { compacted: 0, eventCount: events.length };
  }
  const cutoff = events.length - keepRecent;
  const head = events.slice(0, cutoff).map((evt) => {
    if (evt.type === 'tool_call' || evt.type === 'tool_output') {
      const { id, seq, ts, type, tool, ok } = evt;
      return { id, seq, ts, type, tool: tool || null, ok: ok ?? null, _compacted: true };
    }
    return evt;
  });
  const next = sanitizeTaskRecord({
    ...snapshot,
    events: [...head, ...events.slice(cutoff)],
    updatedAt: nowIso(),
  });
  persistSnapshot(next);
  return { compacted: cutoff, eventCount: next.events.length };
}

/**
 * Bulk-compact every terminal task whose event log has grown beyond
 * `eventThreshold`. Returns counts so a nightly cron job can log how
 * much it shrunk. Active (running/queued) tasks are skipped.
 */
function compactAllTerminalTasks({
  eventThreshold = AUTO_COMPACT_EVENT_THRESHOLD,
  keepRecent = AUTO_COMPACT_KEEP_RECENT,
} = {}) {
  const dir = ensureDir();
  const result = { scanned: 0, compacted: 0, skipped: 0, eventsDropped: 0 };
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    let snapshot;
    try {
      snapshot = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
    } catch {
      continue;
    }
    if (!snapshot?.taskId || !snapshot?.userId) continue;
    if (!TERMINAL_STATUSES.has(snapshot.status)) {
      result.skipped++;
      continue;
    }
    const eventCount = Array.isArray(snapshot.events) ? snapshot.events.length : 0;
    if (eventCount <= eventThreshold) {
      result.skipped++;
      continue;
    }
    result.scanned++;
    try {
      const out = compactSnapshotEvents(snapshot.taskId, snapshot.userId, { keepRecent });
      if (out && Number.isFinite(out.compacted) && out.compacted > 0) {
        result.compacted++;
        result.eventsDropped += out.compacted;
      }
    } catch { /* best effort */ }
  }
  return result;
}

/**
 * Return snapshots for any user matching one of the given statuses,
 * newest-first. Backed by the index so a bulk admin/dashboard query
 * does not parse every snapshot. `statuses` accepts a single string
 * or an array.
 */
function getTasksByStatus(statuses, { limit = 100 } = {}) {
  const set = new Set(Array.isArray(statuses) ? statuses : [statuses]);
  const index = readIndex();
  const matches = Object.entries(index)
    .filter(([, meta]) => set.has(meta.status))
    .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0))
    .slice(0, limit);
  const rows = [];
  for (const [taskId] of matches) {
    const snapshot = readTaskSnapshot(taskId);
    if (snapshot) rows.push(snapshot);
  }
  return rows;
}

// ── Orphan artifact cleanup ─────────────────────────────────────
// Artifacts saved by saveArtifact() (in task-tools.js) live in
// AGENT_ARTIFACT_DIR (uploads/agent-artifacts by default) as
// `{id}-{filename}` plus `{id}.json` metadata. When their owning
// task snapshot is pruned, those files become orphans on disk.
// This helper finds and removes them, but only after a grace
// period so an artifact that was just uploaded — and not yet
// linked into a snapshot — is not yanked from under the agent.

function getDefaultArtifactDir() {
  return process.env.AGENT_ARTIFACT_DIR
    || path.join(process.cwd(), 'uploads', 'agent-artifacts');
}

function collectReferencedArtifactIds({ requireComplete = false } = {}) {
  const dir = ensureDir();
  const referenced = new Set();
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    try {
      const snapshot = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (requireComplete && (!snapshot?.userId || snapshot.taskId + '.json' !== entry ||
          (snapshot.artifacts != null && !Array.isArray(snapshot.artifacts)) ||
          (snapshot.events != null && !Array.isArray(snapshot.events)))) return null;
      const artifacts = Array.isArray(snapshot.artifacts) ? snapshot.artifacts : [];
      for (const artifact of artifacts) {
        if (artifact && typeof artifact.id === 'string') referenced.add(artifact.id);
      }
      // file_artifact events also carry an artifact id; sweep those too.
      const events = Array.isArray(snapshot.events) ? snapshot.events : [];
      for (const evt of events) {
        if (evt?.type === 'file_artifact' && evt?.artifact?.id) referenced.add(evt.artifact.id);
      }
    } catch {
      if (requireComplete) return null;
    }
  }
  return referenced;
}

/**
 * Remove artifact files whose id is not referenced by any snapshot
 * and whose metadata createdAt is older than `graceMs`. Returns
 * { scanned, removed, freedBytes }. Best-effort: filesystem errors
 * on individual entries are swallowed so a bad permission on one
 * artifact does not abort the whole sweep.
 */
function cleanupOrphanedArtifacts({
  artifactDir = getDefaultArtifactDir(),
  graceMs = 60 * 60 * 1000,
} = {}) {
  const result = { scanned: 0, removed: 0, freedBytes: 0, missingDir: false };
  if (!fs.existsSync(artifactDir)) {
    result.missingDir = true;
    return result;
  }
  const referenced = collectReferencedArtifactIds({ requireComplete: true });
  if (!referenced) return result; // no complete proof that any artifact is orphaned
  const cutoff = Date.now() - graceMs;
  const entries = fs.readdirSync(artifactDir);
  // Build id → [files] map so we can remove the metadata + payload together.
  const byId = new Map();
  for (const entry of entries) {
    // Two shapes: `{id}.json` metadata, and `{id}-{originalFilename}` payload.
    let id = null;
    if (entry.endsWith('.json') && /^[a-f0-9]{16}\.json$/.test(entry)) {
      id = entry.slice(0, 16);
    } else if (/^[a-f0-9]{16}-/.test(entry)) {
      id = entry.slice(0, 16);
    }
    if (!id) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(entry);
  }
  for (const [id, files] of byId) {
    result.scanned++;
    if (referenced.has(id)) continue;
    // Read metadata createdAt to honor the grace period.
    const metaName = files.find((f) => f === `${id}.json`);
    let createdAt = 0;
    if (metaName) {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(artifactDir, metaName), 'utf8'));
        createdAt = Date.parse(meta.createdAt || 0) || 0;
      } catch { continue; } // a failed metadata read cannot establish age
    }
    // No metadata: fall back to the payload mtime so we still respect a grace window.
    if (!createdAt) {
      for (const file of files) {
        try {
          const stat = fs.statSync(path.join(artifactDir, file));
          createdAt = Math.max(createdAt, stat.mtimeMs || 0);
        } catch { createdAt = 0; break; }
      }
    }
    if (!createdAt || createdAt > cutoff) continue;
    for (const file of files) {
      const full = path.join(artifactDir, file);
      try {
        const stat = fs.statSync(full);
        fs.unlinkSync(full);
        result.removed++;
        result.freedBytes += stat.size || 0;
      } catch { /* best effort */ }
    }
  }
  return result;
}

/**
 * Verify a snapshot file is parseable and carries the minimum
 * structural fields. Useful for repair/health endpoints. Returns
 * { ok, taskId, problems[] } where problems is an array of stable
 * string codes ('missing_userId', 'invalid_status', ...).
 */
function verifySnapshotIntegrity(taskId, { index } = {}) {
  const problems = [];
  let snapshot = null;
  try {
    const p = snapshotPathFor(taskId);
    if (!fs.existsSync(p)) return { ok: false, taskId, problems: ['file_missing'] };
    const raw = fs.readFileSync(p, 'utf8');
    snapshot = JSON.parse(raw);
  } catch (err) {
    return { ok: false, taskId, problems: ['unreadable_or_corrupt'] };
  }
  if (!snapshot.taskId) problems.push('missing_taskId');
  if (!snapshot.userId) problems.push('missing_userId');
  if (snapshot.taskId && snapshot.taskId !== taskId) problems.push('taskId_mismatch');
  const validStatuses = new Set(['running', 'queued', 'completed', 'cancelled', 'error', 'failed']);
  if (!validStatuses.has(snapshot.status)) problems.push('invalid_status');
  if (snapshot.events && !Array.isArray(snapshot.events)) problems.push('events_not_array');
  if (snapshot.artifacts && !Array.isArray(snapshot.artifacts)) problems.push('artifacts_not_array');
  // Cross-check the index agrees on userId/status, when an index entry exists.
  try {
    const idx = index || readIndex();
    const idxEntry = idx[taskId];
    if (idxEntry) {
      if (String(idxEntry.userId) !== String(snapshot.userId)) problems.push('index_user_mismatch');
      if (String(idxEntry.status) !== String(snapshot.status)) problems.push('index_status_mismatch');
    }
  } catch { /* index missing/corrupt is its own concern */ }
  return { ok: problems.length === 0, taskId, problems };
}

/**
 * Run verifySnapshotIntegrity over every snapshot file. Returns
 * { total, healthy, broken: [{ taskId, problems[] }...] }. Used by
 * an admin health endpoint to surface drift between snapshots and
 * the index without reading every JSON twice from the caller side.
 */
function verifyAllSnapshots() {
  const dir = ensureDir();
  const broken = [];
  let total = 0;
  // Read the index once for the whole scan (it's stable for the duration) and
  // pass it down, instead of re-reading + re-parsing _index.json per snapshot.
  let index = {};
  try { index = readIndex(); } catch { index = {}; }
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry === INDEX_FILE) continue;
    const taskId = entry.slice(0, -5);
    total++;
    const result = verifySnapshotIntegrity(taskId, { index });
    if (!result.ok) broken.push({ taskId, problems: result.problems });
  }
  return { total, healthy: total - broken.length, broken };
}

/**
 * Run prune + orphan-artifact cleanup back-to-back. The two sweeps
 * are normally scheduled together (nightly cron); this wrapper saves
 * callers from having to coordinate the order (prune first, so newly
 * orphaned artifact ids are visible to the cleanup pass).
 */
function pruneAndCleanup({
  retentionMs = DEFAULT_RETENTION_MS,
  maxFiles = DEFAULT_MAX_FILES,
  artifactDir,
  graceMs = 60 * 60 * 1000,
} = {}) {
  const prune = pruneTaskSnapshots({ retentionMs, maxFiles });
  const cleanup = cleanupOrphanedArtifacts({
    ...(artifactDir ? { artifactDir } : {}),
    graceMs,
  });
  return { prune, cleanup };
}

// ── Compression ─────────────────────────────────────────────────
// When a snapshot JSON exceeds MAX_SNAPSHOT_BYTES (1 MB),
// strip large arrays (events, checkpoints, artifacts) after retaining
// summary metadata, then compress with gzip.

function compressSnapshotBytes(rawBytes) {
  if (rawBytes.length <= MAX_SNAPSHOT_BYTES) return rawBytes;
  try {
    const parsed = JSON.parse(rawBytes.toString('utf8'));
    // Keep only essential fields + counts for large arrays
    const compressed = {
      _compressed: true,
      _originalBytes: rawBytes.length,
      taskId: parsed.taskId,
      userId: parsed.userId,
      chatId: parsed.chatId,
      status: parsed.status,
      createdAt: parsed.createdAt,
      updatedAt: parsed.updatedAt,
      completedAt: parsed.completedAt,
      failedAt: parsed.failedAt,
      cancelledAt: parsed.cancelledAt,
      terminalMetricRecorded: parsed.terminalMetricRecorded === true,
      terminalMetricStatus: parsed.terminalMetricStatus || null,
      displayGoal: parsed.displayGoal,
      model: parsed.model,
      eventCount: Array.isArray(parsed.events) ? parsed.events.length : 0,
      checkpointCount: Array.isArray(parsed.checkpoints) ? parsed.checkpoints.length : 0,
      artifactCount: Array.isArray(parsed.artifacts) ? parsed.artifacts.length : 0,
      lastEventSeq: parsed.lastEventSeq,
      stats: parsed.stats,
      // Keep last event as sample
      lastEvent: Array.isArray(parsed.events) && parsed.events.length > 0
        ? parsed.events[parsed.events.length - 1] : null,
      // Keep last checkpoint
      lastCheckpoint: Array.isArray(parsed.checkpoints) && parsed.checkpoints.length > 0
        ? parsed.checkpoints[parsed.checkpoints.length - 1] : null,
    };
    return Buffer.from(JSON.stringify(compressed));
  } catch {
    return rawBytes;
  }
}

module.exports = {
  DEFAULT_EVENT_LIMIT,
  DEFAULT_MAX_FILES,
  TERMINAL_STATUS_TO_EVENT,
  __setTerminalNotifier,
  buildTerminalNotification,
  deferredNotification,
  terminalNotifyEnabled,
  DEFAULT_RETENTION_MS,
  DEFAULT_STALE_RUNNING_MS,
  INDEX_FILE,
  MAX_SNAPSHOT_BYTES,
  appendTaskEvent,
  appendTaskEvents,
  createQueuedSnapshot,
  startWorkerTask,
  saveRunnerCheckpoint,
  cleanupOrphanedArtifacts,
  collectReferencedArtifactIds,
  compactAllTerminalTasks,
  compactSnapshotEvents,
  compressSnapshotBytes,
  deleteTaskSnapshot,
  findStaleRunningTasks,
  getLatestTaskForChat,
  listActiveTasksForChat,
  listActiveTasksForChats,
  getRunningTasksForUser,
  getTaskByJobId,
  getTaskSnapshotForUser,
  getTaskStoreDir,
  getTaskStoreStats,
  getTasksByStatus,
  getUserTaskMetrics,
  indexPath,
  listTaskSnapshotsForUser,
  markTaskStatus,
  pruneAndCleanup,
  pruneTaskSnapshots,
  readIndex: inspectIndex,
  readTaskSnapshot,
  rebuildIndex,
  recoverStaleRunningTasks,
  touchTaskHeartbeat,
  removeFromIndex,
  safeTaskId,
  sanitizeTaskRecord,
  snapshotPathFor,
  updateIndexForSnapshot,
  updateTaskSnapshot,
  verifyAllSnapshots,
  verifySnapshotIntegrity,
  watchRunningTask,
  writeIndex,
  writeTaskSnapshot,
};
