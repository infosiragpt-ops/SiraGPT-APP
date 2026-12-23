'use strict';

/**
 * BullMQ wrapper so AgentRunner tasks can run in the background and stream
 * steps over Redis pub/sub (SSE on the chat side).
 *
 * Default chat path still runs in-process with live SSE. Set
 * AGENT_RUNNER_ASYNC=1 to enqueue instead (long tasks, no blocked request).
 */

const { randomUUID } = require('node:crypto');
const { deadlineRemaining, serializableOptions } = require('./execution-limits');
const { redactString } = require('../../utils/secret-redactor');
const QUEUE_NAME = process.env.AGENT_RUNNER_QUEUE_NAME || 'siragpt-agent-runner';
const CHANNEL_PREFIX = 'agent-runner:events:';
const CANCEL_CHANNEL_PREFIX = 'agent-runner:cancel:';

function isLikelyTestProcess(env = process.env) {
  if (env.SIRAGPT_AGENT_RUNNER_IN_TESTS === '1') return false;
  if (env.NODE_ENV === 'test') return true;
  if (typeof env.NODE_TEST_CONTEXT !== 'undefined') return true;
  return false;
}

function isAsyncEnabled(env = process.env) {
  const raw = String(env.AGENT_RUNNER_ASYNC || '').trim();
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  if (/^(1|true|yes|on)$/i.test(raw)) return true;
  // Default OFF so chat SSE stays in-process. Redis being present used to
  // enqueue a BullMQ job; if the worker was down, the chat fell through to
  // the dark document pipeline. Set AGENT_RUNNER_ASYNC=1 for long jobs.
  return false;
}

function eventChannel(jobId) {
  return `${CHANNEL_PREFIX}${jobId}`;
}

function cancelChannel(jobId) {
  return `${CANCEL_CHANNEL_PREFIX}${jobId}`;
}

/**
 * F3 — cancel a running AgentRunner BullMQ job from any process.
 *
 * Publishes on the job's cancel channel; the worker holds a per-job
 * AbortController and aborts the in-flight loop + sandbox when the message
 * arrives. Best-effort by contract (a dead Redis just means the job runs to
 * its own timeout); never throws.
 */
function cancelKey(jobId) {
  return cancelChannel(jobId) + ':requested';
}

async function requestAgentRunnerJobCancel({ jobId, connection, publish } = {}) {
  if (!jobId) return false;
  const payload = JSON.stringify({ type: 'cancel', jobId: String(jobId), at: Date.now() });
  // Pub/sub has no replay. Remember Stop during the queueing window too.
  let retained = false;
  if (typeof connection?.set === 'function') {
    try {
      // The caller keeps the connection alive for two seconds. Reserve
      // time for the live packet even if the retained write never settles.
      const reply = await withDeadline(connection.set(cancelKey(jobId), '1', 'EX', 86_400), null, 700);
      retained = reply !== null && reply !== false;
    } catch { /* still notify a live worker */ }
  }
  try {
    const send = typeof publish === 'function' ? publish : connection?.publish?.bind(connection);
    if (send) {
      const listeners = await withDeadline(send(cancelChannel(jobId), payload), null, 700);
      // Redis PUBLISH returns the number of listeners. A zero is not a
      // delivery receipt. Injected transports may acknowledge with void.
      return retained || (listeners !== false && listeners !== null &&
        (typeof listeners !== 'number' || listeners > 0));
    }
  } catch (_) { /* best-effort */ }
  return retained;
}

/** Default worker-side cancel listener: one duplicated Redis sub per job. */
async function defaultSubscribeCancel(connection, jobId, onCancel) {
  if (!connection || typeof connection.duplicate !== 'function') return () => {};
  const sub = connection.duplicate({ enableOfflineQueue: true, lazyConnect: false });
  let timer, closed = false, cancelled = false, checking = false;
  const notify = () => {
    if (closed || cancelled) return;
    cancelled = true;
    clearInterval(timer);
    onCancel();
  };
  const receive = ch => { if (ch === cancelChannel(jobId)) notify(); };
  const close = () => {
    closed = true;
    clearInterval(timer);
    sub.off?.('message', receive);
    try { sub.disconnect(); } catch { /* closed */ }
  };
  // A reconnect loses pub/sub packets sent in the gap. Poll only this
  // job's retained bit and never overlap a pending Redis command.
  const check = async () => {
    if (checking || closed || cancelled) return;
    checking = true;
    try {
      if (await connection.get(cancelKey(jobId))) notify();
    } catch { /* the live listener and next check remain available */ }
    finally { checking = false; }
  };
  try {
    sub.on('message', receive);
    sub.on('error', () => { /* reread the retained bit during reconnects */ });
    await withDeadline(new Promise((resolve, reject) => {
      sub.subscribe(cancelChannel(jobId), err => err ? reject(err) : resolve());
    }));
    // Subscribe first, then check the retained signal so there is no race
    // between checking for earlier cancellation and receiving a live one.
    if (typeof connection.get === 'function') {
      if (await withDeadline(connection.get(cancelKey(jobId)))) notify();
      if (!cancelled) {
        timer = setInterval(check, 2000);
        timer.unref?.();
      }
    }
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * Stable reason for a failed job, so the waiting side keeps the cause
 * (provider, credit, sandbox) instead of a bare message.
 */
function jobFailureReason(err) {
  const code = String((err && err.code) || '');
  const message = String((err && err.message) || err || '');
  if (code === 'E_PROVIDER') return 'E_PROVIDER';
  if (code === 'E_QUOTA') return 'E_QUOTA';
  // BullMQ marks an abandoned lock failed when maxStalledCount is zero.
  // The worker may already have stored the document before it died.
  if (code === 'queue_outcome_unknown' || /^job stalled more than allowable limit$/i.test(message.trim())) {
    return 'queue_outcome_unknown';
  }
  if (/at_capacity|sandbox_capacity/i.test(message)) return 'sandbox_capacity';
  if (code === 'OPERATION_TIMEOUT' || /remote_sandbox_timeout|sandbox_timeout/i.test(message)) return 'sandbox_timeout';
  // Credit wording only: a bare «402» in a message can be a row or a line.
  const status = Number((err && (err.status || err.statusCode)) || 0);
  if (status === 402 || /402 Payment Required|can only afford|insufficient (?:credits?|balance)/i.test(message)) return 'llm_402';
  return 'exception';
}

// BullMQ emits 'error' on the worker for Redis faults; without a listener
// Node treats it as unhandled. Transient Redis hiccups log once a minute.
function attachWorkerErrorListener(worker) {
  if (!worker || typeof worker.on !== 'function') return;
  let isTransient = () => false;
  try { ({ isTransientRedisError: isTransient } = require('../agents/redis-resilience')); } catch (_) { /* classify nothing as transient */ }
  let lastTransientWarnAt = 0;
  worker.on('error', (err) => {
    try {
      if (isTransient(err)) {
        const now = Date.now();
        if (now - lastTransientWarnAt < 60_000) return;
        lastTransientWarnAt = now;
        console.warn('[agent-runner] worker transient Redis error:', String((err && err.message) || err).slice(0, 200));
        return;
      }
      console.error('[agent-runner] worker error:', String((err && err.message) || err).slice(0, 300));
    } catch (_) { /* logging never throws */ }
  });
}

// Close the worker in the graceful shutdown (named in PRODUCTION_SHUTDOWN_ORDER).
function registerWorkerShutdown(worker) {
  if (!worker || typeof worker.close !== 'function' || isLikelyTestProcess()) return;
  try {
    require('../../utils/shutdown').register('agent_runner_worker_close', () => worker.close(), 5000);
  } catch (_) { /* already shutting down or registry unavailable */ }
}

// Bound producer operations too, including readiness on an unreachable Redis.
// Promise.race attaches rejection observers to late results.
async function withDeadline(work, signal, timeoutMs = 5_000) {
  let timer, stop;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(queueError('queue_unavailable')), timeoutMs);
      stop = () => reject(cancelled());
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    });
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

function producer(QueueImpl, connection, queueName) {
  const Queue = QueueImpl || require('bullmq').Queue;
  const queue = new Queue(queueName, { connection, skipVersionCheck: true });
  queue.on?.('error', () => { /* queue methods below report the failed operation */ });
  return queue;
}

async function closeProducer(queue) {
  try { await withDeadline(queue?.close?.(), null, 1_000); } catch { /* never replay a finished job on disconnect */ }
}

function sendJob(queue, data, jobId) {
  // Preserve folder structure, never the rest of the client's metadata.
  const fileMetadata = data.fileIds?.length && data.fileMetadata?.length
    ? require('../message-attachments').normalizeClientMetadata(data.fileMetadata, data.fileIds)
      .filter(file => file.relativePath).map(({ id, relativePath }) => ({ id, relativePath }))
    : [];
  return queue.add('run', {
    ...(fileMetadata.length ? { fileMetadata } : {}),
    instruction: data.instruction,
    ...(typeof data.routingPrompt === 'string' && data.routingPrompt ? { routingPrompt: data.routingPrompt } : {}),
    userId: data.userId || null,
    chatId: data.chatId || null,
    fileIds: data.fileIds || [],
    model: data.model || null,
    pickedModel: data.pickedModel || null,
    tokenBudget: data.tokenBudget ?? null,
    repairMaxAttempts: data.repairMaxAttempts,
    ...serializableOptions(data),
    skills: Array.isArray(data.skills) ? data.skills.slice(0, 3) : [],
    ...(data.disableMemory === true ? { disableMemory: true } : {}),
    ...(data.disableWebSearch === true ? { disableWebSearch: true } : {}),
    ...(data.standaloneDocument === true ? { standaloneDocument: true } : {}),
    conversationContext: data.standaloneDocument === true ? null : data.conversationContext || null,
  }, {
    jobId,
    attempts: 1,
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 100 },
  });
}

async function enqueueAgentRunnerJob(data, { QueueImpl, connection, queueName = QUEUE_NAME } = {}) {
  const queue = producer(QueueImpl, connection, queueName);
  try {
    const job = await sendJob(queue, data, randomUUID());
    return { jobId: String(job.id), queue: queueName };
  } finally { await closeProducer(queue); }
}

// A completed queue job doubles as a receipt if pub/sub was late or absent.
// Keep only confirmed, named steps. Neither model arguments nor result text
// are needed to settle a row in the timeline. Read older job shapes through
// the same projection before passing them to document consumers.
function withStepReceipts(result) {
  if (!Array.isArray(result?.steps)) return result;
  const { KIND_BY_TOOL } = require('./tools.office');
  const steps = [];
  for (const entry of result.steps.slice(-128)) {
    if (typeof entry?.ok !== 'boolean' || typeof entry.tool !== 'string' || !Object.hasOwn(KIND_BY_TOOL, entry.tool)) continue;
    if (typeof entry.callId !== 'string' || !/^[a-zA-Z0-9_:.~-]{1,120}$/.test(entry.callId)) continue;
    steps.push({
      callId: entry.callId, tool: entry.tool, ok: entry.ok,
      ...(Number.isSafeInteger(entry.iteration) ? { iteration: entry.iteration } : {}),
    });
  }
  return { ...result, steps };
}

function queueFailure(reason) {
  return {
    ok: false, skipped: false, retryable: false, artifacts: [], steps: [], summary: '',
    stoppedReason: reason || 'queue_outcome_unknown',
    errorMessage: reason && reason !== 'queue_outcome_unknown' ? 'El trabajo en cola terminó sin completar el documento.'
      : 'Se perdió la confirmación del trabajo. Comprueba el chat antes de volver a enviarlo.',
  };
}

// Allocate the id before the first dispatch. An add rejection may be a lost
// acknowledgement, not proof the worker never received the operation.
async function runQueuedDocument(data, {
  QueueImpl, connection, queueConnection = connection, queueName = QUEUE_NAME, runLocal,
  onEvent, signal, timeoutMs = 10 * 60 * 1000, pollMs,
} = {}) {
  if (signal?.aborted) throw cancelled();
  data = { ...data, ...serializableOptions(data) };
  const left = () => deadlineRemaining(data);
  const expired = () => ({
    ...queueFailure('turn_deadline'),
    errorMessage: 'Se agotó el tiempo del turno. Comprueba el chat antes de repetir la solicitud.',
  });
  if (left() <= 0) return expired();
  if (!data.userId || !connection) return runLocal();
  let queue, deadlineFirst = false;
  const jobId = randomUUID();
  // A producer knows the ID it allocated, even when Stop precedes the
  // first durable read. An observer must establish the scope independently.
  const requestCancel = () => requestAgentRunnerJobCancel({ jobId, connection });
  try {
    queue = producer(QueueImpl, queueConnection, queueName);
    await withDeadline(queue.waitUntilReady?.(), signal, Math.min(5000, left()));
  } catch {
    await closeProducer(queue);
    if (signal?.aborted) throw cancelled();
    return left() <= 0 ? expired() : runLocal();
  }
  try {
    if (signal?.aborted) throw cancelled();
    if (left() <= 0) return expired();
    try {
      const job = await withDeadline(sendJob(queue, data, jobId), signal, Math.min(5000, left()));
      if (String(job.id) !== jobId) return queueFailure();
    } catch { /* read the issued id below, including on a lost acknowledgement */ }
    if (!signal?.aborted) {
      try { onEvent?.({ type: 'stage', label: 'Agente trabajando', tool: 'agent_runner', jobId }); }
      catch { /* the producer is independent from the event listener */ }
    }
    const remaining = left();
    if (remaining <= 0 && !signal?.aborted) {
      await requestCancel();
      return expired();
    }
    deadlineFirst = remaining <= timeoutMs;
    return await waitForAgentRunnerJob({
      jobId, connection, onEvent, signal, timeoutMs: Math.min(remaining, timeoutMs), pollMs, requestCancel,
      getJob: id => queue.getJob(id), expected: { userId: data.userId, chatId: data.chatId },
    });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw cancelled();
    if (deadlineFirst && err?.code === 'agent_runner_job_timeout') return expired();
    return queueFailure(err?.code === 'queue_worker_failed' ? err.reason || 'queue_worker_failed' : null);
  } finally { await closeProducer(queue); }
}

function startAgentRunnerWorker({
  WorkerImpl,
  connection,
  queueName = QUEUE_NAME,
  run = null,
  publish = null,
  subscribeCancel = null,
} = {}) {
  if (!WorkerImpl) {
    const { Worker } = require('bullmq');
    WorkerImpl = Worker;
  }
  const runner = run || require('./index').runAgentRunnerForChat;
  const worker = new WorkerImpl(queueName, async (job) => {
    const jobId = String(job.id);
    const publishEvent = async (ev) => {
      if (typeof publish === 'function') {
        await publish(eventChannel(jobId), ev);
        return;
      }
      if (connection && typeof connection.publish === 'function') {
        await connection.publish(eventChannel(jobId), JSON.stringify(ev));
      }
    };
    // Delivery through pub/sub is best-effort. The durable queue result
    // remains authoritative if the connection disappears after executing.
    // A hung publication must not hold a worker lock indefinitely. The
    // job result, verified by owner and chat on the producer, is durable.
    const emit = ev => withDeadline(publishEvent(ev), null, 250).catch(() => {});
    // F3: per-job AbortController. The chat side publishes on the cancel
    // channel when the user hits Stop; aborting here stops the LLM loop and
    // the in-flight sandbox command, and the runner destroys the sandbox in
    // its own finally — no leaked process.
    const controller = new AbortController();
    const unsubscribeCancel = typeof subscribeCancel === 'function'
      ? subscribeCancel(jobId, () => controller.abort())
      : await defaultSubscribeCancel(connection, jobId, () => controller.abort());
    try {
      if (controller.signal.aborted) throw new Error('cancelled_before_start');
      await emit({ type: 'stage', label: 'Agente trabajando', tool: 'agent_runner' });
      if (controller.signal.aborted) throw new Error('cancelled_before_start');
      let prisma = null;
      try { prisma = require('../../config/database'); } catch (_) { prisma = null; }
      const policy = await require('../memory/automatic').documentMemoryOptions(prisma, job.data);
      if (controller.signal.aborted) throw new Error('cancelled_before_start');
      const result = withStepReceipts(await runner({
        ...job.data,
        prisma,
        ...policy,
        signal: controller.signal,
        onEvent: (ev) => {
          // Model completion is provisional. One worker-level confirmation
          // follows the settled result below, including after runner retries.
          if (ev?.type !== 'final' && !controller.signal.aborted) emit(ev).catch(() => {});
        },
      }));
      if (controller.signal.aborted) {
        // The runner settled with a result AFTER the cancel arrived — do not
        // claim success for a partially-done turn.
        await emit({ type: 'job_cancelled', label: 'Cancelado', message: 'cancelled_by_user' });
        throw Object.assign(new Error('agent_runner_job_cancelled'), { name: 'AbortError' });
      }
      const label = result.ok === false ? 'Sin completar' : 'Listo';
      if (result.ok !== false) await emit({ type: 'final', label, summary: result.summary, artifacts: result.artifacts });
      await emit({ type: 'job_done', result, label });
      return result;
    } catch (err) {
      if (err?.name === 'AbortError' && err?.message === 'agent_runner_job_cancelled') throw err;
      if (controller.signal.aborted) {
        await emit({ type: 'job_cancelled', label: 'Cancelado', message: 'cancelled_by_user' });
        throw Object.assign(new Error('agent_runner_job_cancelled'), { name: 'AbortError' });
      }
      await emit({
        type: 'job_error',
        message: redactString(err?.message || String(err)).slice(0, 400),
        code: err?.code ? String(err.code) : null,
        reason: jobFailureReason(err),
        label: 'Error',
      });
      throw err;
    } finally {
      try { unsubscribeCancel(); } catch (_) { /* ignore */ }
    }
  }, {
    connection,
    concurrency: Math.max(1, Number(process.env.AGENT_RUNNER_CONCURRENCY) || 2),
    // Losing the worker lock must not re-run a non-idempotent document turn.
    maxStalledCount: 0,
    skipVersionCheck: true,
  });
  attachWorkerErrorListener(worker);
  registerWorkerShutdown(worker);
  return worker;
}

function cancelled() {
  return Object.assign(new Error('agent_runner_job_cancelled'), { name: 'AbortError' });
}

function queueError(code) {
  return Object.assign(new Error(code), { code });
}

/**
 * Events are a low-latency hint. Read the actual BullMQ job as well so a
 * worker that finishes before subscription (or during a disconnect) is not
 * launched a second time. Legacy event-only callers still use one channel.
 */
async function waitForAgentRunnerJob({
  jobId, connection, onEvent = () => {}, signal,
  timeoutMs = 10 * 60 * 1000, requestCancel = null,
  getJob = null, expected = null, pollMs = 1_500,
} = {}) {
  if (getJob && !expected?.userId) throw queueError('queue_scope_mismatch');
  if (!getJob && !connection?.duplicate) throw queueError('queue_unavailable');
  const channel = eventChannel(jobId);
  return new Promise((resolve, reject) => {
    let settled = false, checking = false, trusted = !getJob, misses = 0;
    let sub, poll, hint;
    const receivedResults = new Set();
    const timer = setTimeout(() => stop(queueError('agent_runner_job_timeout')), timeoutMs);
    const onAbort = () => stop(cancelled());

    function close() {
      settled = true;
      clearTimeout(timer);
      clearTimeout(hint);
      clearInterval(poll);
      signal?.removeEventListener?.('abort', onAbort);
      if (sub) {
        sub.off?.('message', receive);
        try { sub.disconnect(); } catch { /* closed */ }
      }
    }
    function deliver(ev) {
      if (ev.type === 'tool_result' && ev.callId) receivedResults.add(String(ev.callId));
      try { Promise.resolve(onEvent(ev)).catch(() => {}); } catch { /* observers never control the job */ }
    }
    function finish(err, result) {
      if (settled) return;
      close();
      if (!err && getJob && trusted && Array.isArray(result?.steps)) {
        // The owner/chat check and the completed BullMQ state are both
        // required. A pub/sub packet is never enough to recover a result.
        for (const entry of result.steps) {
          if (receivedResults.has(entry.callId)) continue;
          deliver({ type: 'tool_result', ...entry, label: require('./trace').labelForToolCall(entry.tool) });
        }
      }
      if (err) reject(err);
      else resolve(result);
    }
    function stop(error) {
      if (settled) return;
      close();
      if (!trusted && !requestCancel) { reject(error); return; }
      // Keep the publishing connection alive until the cancel is on its way.
      const send = requestCancel || (() => requestAgentRunnerJobCancel({ jobId, connection }));
      const limit = setTimeout(() => reject(error), 2_000);
      Promise.resolve().then(send).catch(() => {}).finally(() => { clearTimeout(limit); reject(error); });
    }
    function matchesOwner(job) {
      return String(job.id) === String(jobId) &&
        String(job.data?.userId ?? '') === String(expected.userId) &&
        String(job.data?.chatId ?? '') === String(expected.chatId ?? '');
    }
    async function probe() {
      if (settled || checking || !getJob) return;
      checking = true;
      try {
        let job = await withDeadline(getJob(jobId));
        if (settled) return;
        if (!job) {
          if (++misses >= 3) finish(queueError('queue_result_missing'));
          return;
        }
        if (!matchesOwner(job)) return finish(queueError('queue_scope_mismatch'));
        trusted = true;
        const state = await withDeadline(job.getState());
        if (settled) return;
        // BullMQ reads the state separately from the job hash. A worker can
        // finish in between, leaving the first snapshot without its outcome.
        if ((state === 'failed' && !job.failedReason) || (state === 'completed' && job.returnvalue == null)) {
          job = await withDeadline(getJob(jobId));
          if (settled) return;
          if (!job) return finish(queueError('queue_result_missing'));
          if (!matchesOwner(job)) return finish(queueError('queue_scope_mismatch'));
        }
        misses = 0;
        if (state === 'completed') {
          if (job.returnvalue == null) return finish(queueError('queue_result_missing'));
          finish(null, withStepReceipts(job.returnvalue));
        }
        if (state === 'failed') {
          if (job.failedReason === 'agent_runner_job_cancelled') finish(cancelled());
          else finish(Object.assign(queueError('queue_worker_failed'), { reason: job.failedReason ? jobFailureReason(new Error(job.failedReason)) : 'queue_outcome_unknown' }));
        }
      } catch {
        // A transient read error cannot prove that the job was not accepted.
        if (++misses >= 5) finish(queueError('queue_unavailable'));
      } finally { checking = false; }
    }
    function receive(ch, raw) {
      if (settled || ch !== channel) return;
      let ev;
      try { ev = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return; }
      if (!ev || typeof ev.type !== 'string') return;
      if (getJob && ['job_done', 'job_error', 'job_cancelled', 'final'].includes(ev.type)) {
        clearTimeout(hint);
        hint = setTimeout(probe, 30);
        return;
      }
      if (!trusted) return;
      deliver(ev);
      if (ev.type === 'job_done') finish(null, ev.result);
      if (ev.type === 'job_cancelled') finish(cancelled());
      if (ev.type === 'job_error') finish(queueError('queue_worker_failed'));
    }

    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    if (getJob) {
      poll = setInterval(probe, Math.max(5, pollMs));
      void probe();
    }
    try {
      // Producers fail fast with enableOfflineQueue:false. A new socket
      // needs to queue its first SUBSCRIBE until it has actually connected.
      sub = connection.duplicate({ enableOfflineQueue: true, lazyConnect: false });
      sub.on('message', receive);
      sub.on('error', err => { if (!getJob) finish(err); });
      sub.subscribe(channel, err => { if (err && !getJob) finish(err); });
    } catch (err) { if (!getJob) finish(err); }
  });
}

module.exports = {
  QUEUE_NAME,
  CHANNEL_PREFIX,
  CANCEL_CHANNEL_PREFIX,
  isAsyncEnabled,
  isLikelyTestProcess,
  eventChannel,
  cancelChannel,
  requestAgentRunnerJobCancel,
  enqueueAgentRunnerJob,
  runQueuedDocument,
  startAgentRunnerWorker,
  waitForAgentRunnerJob,
  jobFailureReason,
};
