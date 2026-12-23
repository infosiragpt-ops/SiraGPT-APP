const { Queue } = require('bullmq');
const IORedis = require('ioredis');
const { attachRedisListeners, isTransientRedisError, markRedisFailure, reconnectDelay } = require('./redis-resilience');

let queue;
let queueConnection;

function getQueueName() {
  return process.env.AGENT_QUEUE_NAME || 'siragpt-agent-tasks';
}

function requireRedisUrl() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    throw new Error('REDIS_URL is required for durable agentic tasks');
  }
  return redisUrl;
}

function isTruthyEnv(value) {
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

function shouldSkipBullMQVersionCheck({ redisUrl = process.env.REDIS_URL, env = process.env } = {}) {
  if (isTruthyEnv(env.BULLMQ_SKIP_VERSION_CHECK)) return true;
  if (!redisUrl) return false;

  // Upstash serverless plans can report managed maxmemory policies such as
  // `optimistic-volatile`. BullMQ's generic Redis warning recommends
  // `noeviction`, but this deployment keeps bounded jobs via removeOn* counts
  // and cannot change the provider policy. Skipping BullMQ's startup INFO check
  // prevents noisy recurring production warnings without hiding Redis runtime
  // errors, which still flow through attachRedisListeners().
  try {
    const { hostname } = new URL(redisUrl);
    return /(^|\.)upstash\.io$/i.test(hostname);
  } catch (_) {
    return /upstash\.io/i.test(String(redisUrl));
  }
}

function getBullMQRuntimeOptions({ redisUrl = process.env.REDIS_URL, env = process.env } = {}) {
  return shouldSkipBullMQVersionCheck({ redisUrl, env }) ? { skipVersionCheck: true } : {};
}

function readPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getQueueCommandTimeoutMs(env = process.env) {
  return readPositiveInt(env.AGENT_TASK_QUEUE_COMMAND_TIMEOUT_MS, 10_000);
}

function getQueueEnqueueTimeoutMs(env = process.env) {
  return readPositiveInt(env.AGENT_TASK_QUEUE_ENQUEUE_TIMEOUT_MS, 5_000);
}

function makeEnqueueTimeoutError(timeoutMs, taskId) {
  const err = new Error(`agent task enqueue timed out after ${timeoutMs}ms${taskId ? ` for task ${taskId}` : ''}`);
  err.code = 'agent_task_enqueue_timeout';
  err.taskId = taskId;
  return err;
}

function withEnqueueTimeout(promise, timeoutMs, taskId) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = makeEnqueueTimeoutError(timeoutMs, taskId);
      markRedisFailure(err);
      Promise.resolve(closeAgentTaskQueue({ force: true }))
        .catch(() => null)
        .finally(() => reject(err));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function createRedisConnection({
  label = 'redis',
  maxRetriesPerRequest = null,
  enableOfflineQueue = true,
  connectTimeout,
  commandTimeout,
} = {}) {
  const redisUrl = requireRedisUrl();
  const conn = new IORedis(redisUrl, {
    maxRetriesPerRequest,
    enableReadyCheck: false,
    retryStrategy: reconnectDelay,
    // Worker connections can keep commands queued during a reconnect window,
    // but request-path producers must fail fast. `getAgentTaskQueue()` passes
    // enableOfflineQueue:false so POST /api/agent/task can fall back to the
    // local runtime instead of leaving the browser idle until its 90s watchdog.
    enableOfflineQueue,
    ...(connectTimeout ? { connectTimeout } : {}),
    ...(commandTimeout ? { commandTimeout } : {}),
  });
  attachRedisListeners(conn, { label });
  return conn;
}

function getAgentTaskQueue() {
  if (queue) return queue;
  const producerTimeoutMs = getQueueCommandTimeoutMs();
  queueConnection = createRedisConnection({
    label: 'agent-task-queue',
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: producerTimeoutMs,
    commandTimeout: producerTimeoutMs,
  });
  queue = new Queue(getQueueName(), {
    ...getBullMQRuntimeOptions(),
    connection: queueConnection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { age: 60 * 60 * 24, count: 500 },
      removeOnFail: { age: 60 * 60 * 24 * 7, count: 1000 },
    },
  });
  // Consume Queue-level 'error' events so a Redis blip cannot surface as an
  // unhandled EventEmitter 'error' (Node turns those into a full-stack-trace
  // unhandledRejection). The connection already logs transient errors via
  // attachRedisListeners; this only forwards genuine queue errors.
  queue.on('error', (err) => {
    if (isTransientRedisError(err)) return;
    console.error('[agent-task-queue] queue error:', err?.message || err);
  });
  return queue;
}

async function reserveAttempt(adapter, payload, opts) {
  const q = getAgentTaskQueue();
  if (payload.bootResume) {
    // A stale local snapshot cannot overrule a live worker or an existing
    // completion. Check ownership of the previous delivery before dispatch.
    const prior = await q.getJob(payload.previousJobId);
    if (prior && await prior.getState() !== 'failed') throw new Error('retry_attempt_changed');
    if (adapter === 'temporal') {
      const client = await require('./temporal/temporal-client').getTemporalClient();
      const previous = await client.workflow.getHandle(payload.previousJobId).describe();
      if (previous?.status?.name !== 'FAILED') throw new Error('retry_attempt_changed');
    }
  }
  await require('./agent-task-admission').reserveAttempt(await q.client, getQueueName(), adapter, payload, opts.jobId);
}

function closeUnconfirmedDelivery(payload, jobId) {
  const store = require('./task-store');
  const current = store.readTaskSnapshot(payload.taskId);
  if (!current || current.userId !== String(payload.user?.id) || current.chatId !== payload.chatId ||
      current.jobId !== jobId || current.retryPending || current.cancelRequestedAt || current.cancelledAt ||
      current.streamState?.done || !['running', 'queued'].includes(current.status)) return false;
  const event = {
    type: 'error', code: 'E_ATTEMPT_UNCONFIRMED', reason: 'queue_outcome_unknown', retryable: false,
    message: 'La tarea se detuvo porque no pude confirmar el último paso. Revisa el resultado antes de repetir el pedido.',
  };
  return Boolean(store.appendTaskEvent({ ...current, status: 'error' }, event, {
    ...current.streamState, done: true, error: event.message, errorCode: event.code, retryable: false,
  }));
}

async function claimAgentTaskDelivery(adapter, payload, jobId, redelivered = false) {
  const snapshot = require('./task-store').readTaskSnapshot(payload.taskId);
  const guarded = payload.manualRetry || payload.bootResume;
  if (snapshot && (snapshot.userId !== String(payload.user?.id) || snapshot.chatId !== payload.chatId)) return false;
  if (!guarded && snapshot?.jobId && snapshot.jobId !== jobId) return false;
  // A worker's disk may still describe an older attempt. For this specific
  // attempt a known terminal state or Stop is a veto, never an authorization.
  if (snapshot?.jobId === jobId && (snapshot.cancelRequestedAt || snapshot.cancelledAt ||
      snapshot.streamState?.done || !['running', 'queued'].includes(snapshot.status))) return false;
  const admission = require('./agent-task-admission');
  const redis = guarded || process.env.REDIS_URL ? await getAgentTaskQueue().client : null;
  if (redelivered || !guarded) {
    if (redis && !await admission.currentDelivery(redis, getQueueName(), payload.taskId, jobId)) return false;
    // A stalled worker might have finished a write after the last local
    // checkpoint. Only an explicitly admitted retry can run again.
    if (redelivered) {
      throw Object.assign(new Error('Unconfirmed delivery'), { code: 'queue_outcome_unknown' });
    }
    return true;
  }
  return admission.claimDelivery(redis, getQueueName(), adapter, payload, jobId);
}

async function enqueueAgentTask(payload, opts = {}) {
  if (!payload?.taskId) throw new Error('taskId is required');
  if (payload.manualRetry && (!opts.jobId || !opts.requireConfirmation)) throw new Error('manual_retry_identity_required');
  if (payload.bootResume && (!payload.previousJobId || !opts.jobId || !opts.requireConfirmation)) {
    throw new Error('boot_retry_identity_required');
  }
  const retry = payload.manualRetry || payload.bootResume;
  const reserve = async adapter => {
    if (retry && (payload.user?.id || payload.bootResume)) {
      await withEnqueueTimeout(reserveAttempt(adapter, payload, opts),
        readPositiveInt(opts.timeoutMs, getQueueEnqueueTimeoutMs()), payload.taskId);
    }
  };

  // Per-task-type Temporal opt-in. When `USE_TEMPORAL_FOR_<TYPE>=1` is
  // set AND `TEMPORAL_ADDRESS` is configured, dispatch to a Temporal
  // workflow instead of BullMQ. Any failure here silently falls back
  // to BullMQ so a misbehaving Temporal Cloud namespace can never
  // strand a user's task. See `infra/temporal/README.md`.
  // Existing producers (routes/agent-task.js, workspace orchestrator)
  // don't yet attach a `taskType` discriminator — the worker just runs
  // `runAgentTaskJob` on whatever payload. Default to a stable bucket
  // ('agent_task') so the rollout flags are actually usable today
  // (USE_TEMPORAL_FOR_AGENT_TASK=1 or USE_TEMPORAL_FOR_ALL=1). Once the
  // first migrated route starts tagging payloads with a finer-grained
  // type (e.g. 'research', 'deep_research'), this default will just be
  // the catch-all for the rest.
  const resolvedTaskType = String(payload.taskType || 'agent_task');
  try {
    // eslint-disable-next-line global-require
    const { shouldUseTemporalForTaskType, startAgentTaskWorkflow } = require('./temporal/temporal-client');
    if (shouldUseTemporalForTaskType(resolvedTaskType)) {
      await reserve('temporal');
      const handle = await startAgentTaskWorkflow({
        taskType: resolvedTaskType,
        jobData: { ...payload, taskType: resolvedTaskType },
        // The original workflow rejects a second start with its id. Manual
        // retries use one new id per failed attempt, shared by all producers.
        idempotencyKey: retry ? opts.jobId : payload.taskId,
      });
      if (handle) {
        console.log(`[agent-task-queue] dispatched via temporal taskId=${payload.taskId} taskType=${resolvedTaskType} workflowId=${handle.workflowId} runId=${handle.runId}`);
        return { id: handle.workflowId, _temporal: true };
      }
      if (retry) throw new Error('retry_outcome_unknown');
    }
  } catch (err) {
    // The workflow start may have reached Temporal. For a guarded browser
    // launch do not concurrently dispatch the same effect through BullMQ.
    if (opts.requireConfirmation) throw err;
    console.warn(`[agent-task-queue] temporal dispatch failed taskId=${payload.taskId}, falling back to bullmq: ${err && err.message || err}`);
  }

  await reserve('bullmq');
  const q = getAgentTaskQueue();
  const addPromise = q.add('agent-task', payload, {
    jobId: opts.jobId || payload.taskId,
    priority: opts.priority,
  });
  return withEnqueueTimeout(addPromise, readPositiveInt(opts.timeoutMs, getQueueEnqueueTimeoutMs()), payload.taskId);
}

/**
 * Liveness del productor: tras crear (lazy) la cola, espera a que la
 * conexión ioredis esté 'ready'. Hoy se observaron procesos con la
 * conexión zombi (status nunca ready, sin errores logueados): add()
 * aparenta éxito pero el job jamás llega a Redis y la tarea queda
 * "queued" para siempre. Con esto el caller decide caer al runtime
 * local en vez de varar al usuario.
 */
async function waitForQueueReady(timeoutMs = 1500) {
  getAgentTaskQueue();
  const conn = queueConnection;
  if (!conn) return false;
  if (conn.status === 'ready') return true;
  if (conn.status === 'end') return false;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.removeListener('ready', onReady);
      conn.removeListener('end', onEnd);
      resolve(ok);
    };
    const onReady = () => finish(true);
    const onEnd = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    conn.once('ready', onReady);
    conn.once('end', onEnd);
  });
}

async function cancelQueuedTask(taskId) {
  if (!taskId) return { cancelled: false };
  const q = getAgentTaskQueue();
  // Removing a job frees its BullMQ id. Fence it first, including when a
  // different replica or Temporal owns the delivery.
  await require('./agent-task-admission').recordStop(await q.client, getQueueName(), taskId);
  const job = await q.getJob(String(taskId));
  if (!job) return { cancelled: false, reason: 'not_found' };
  const state = await job.getState();
  if (['waiting', 'delayed', 'prioritized', 'paused'].includes(state)) {
    await job.remove();
    return { cancelled: true, state };
  }
  return { cancelled: false, state };
}

async function getQueueHealth() {
  const q = getAgentTaskQueue();
  const counts = await q.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed', 'paused');
  return {
    queue: getQueueName(),
    redisUrlConfigured: Boolean(process.env.REDIS_URL),
    counts,
  };
}

async function closeAgentTaskQueue({ force = false } = {}) {
  const activeQueue = queue;
  const activeConnection = queueConnection;
  queue = null;
  queueConnection = null;

  if (force) {
    if (activeQueue && typeof activeQueue.disconnect === 'function') {
      try { activeQueue.disconnect(); } catch (_) { /* ignore */ }
    }
    if (activeConnection && typeof activeConnection.disconnect === 'function') {
      try { activeConnection.disconnect(); } catch (_) { /* ignore */ }
    }
    return;
  }

  const closing = [];
  if (activeQueue) closing.push(activeQueue.close());
  if (activeConnection) {
    closing.push(activeConnection.quit().catch(() => activeConnection.disconnect()));
  }
  await Promise.allSettled(closing);
}

module.exports = {
  claimAgentTaskDelivery,
  closeUnconfirmedDelivery,
  cancelQueuedTask,
  waitForQueueReady,
  closeAgentTaskQueue,
  createRedisConnection,
  enqueueAgentTask,
  getAgentTaskQueue,
  getBullMQRuntimeOptions,
  getQueueHealth,
  getQueueName,
  requireRedisUrl,
  shouldSkipBullMQVersionCheck,
};
