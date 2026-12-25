'use strict';

/**
 * Sira Voz studio jobs — a small in-process queue for the long-running
 * VoiceStudio work (dubbing a video, rendering an audiobook) with durable
 * state in `voice_studio_jobs` so the UI can poll `/api/voice-studio/jobs/:id`
 * and a reload never loses a result.
 *
 * Concurrency is deliberately low (VOICESTUDIO_JOB_CONCURRENCY, default 1):
 * the engines run on CPU on the production host and two dubs at once would
 * only make both slower. Per-user limit: one active studio job at a time.
 *
 * Jobs that were `queued`/`running` when the process died are marked
 * `failed` on the next boot (`recoverInterruptedJobs`) — VoiceStudio keeps its
 * own job dirs, so the user simply retries. The chat that asked for the work
 * always gets an answer: the file, or that it failed, was cut or was stopped.
 */

const prisma = require('../../config/database');
const chatPersistence = require('./chat-persistence');

const JOB_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

const ACTIVE_STATUSES = Object.freeze([JOB_STATUS.QUEUED, JOB_STATUS.RUNNING]);
const WORKS = Object.freeze({ dub: 'El doblaje', audiobook: 'El audiolibro' });

function concurrencyLimit(env = process.env) {
  const n = Number(env.VOICESTUDIO_JOB_CONCURRENCY);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

function createJobQueue({ client = prisma, env = process.env, logger = console } = {}) {
  const jobs = new Map(); // of this process: { row, runner, controller } by id
  const pending = [];
  let active = 0;

  function publicJob(row) {
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      stage: row.stage || null,
      progress: Number(row.progress) || 0,
      title: row.title || null,
      chatId: row.chatId || null,
      input: row.input && typeof row.input === 'object' ? sanitizeInput(row.input) : null,
      result: row.result && typeof row.result === 'object' ? stripPrivate(row.result) : null,
      error: row.error || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      finishedAt: row.finishedAt || null,
    };
  }

  function stripPrivate(result) {
    const { __private, ...rest } = result;
    return rest;
  }

  function sanitizeInput(input) {
    // Never echo server paths back to the browser.
    const { sourcePath, tmpPath, ...rest } = input;
    return rest;
  }

  // A job that ended never changes again: its first end is the one that stays.
  async function write(jobId, data) {
    try {
      const { count } = await client.voiceStudioJob.updateMany({ where: { id: jobId, status: { in: ACTIVE_STATUSES } }, data });
      return count > 0;
    } catch (err) {
      logger.warn?.(`[voice-studio/jobs] update failed for ${jobId}: ${err?.message || err}`);
      return false;
    }
  }

  /** Ends a job. `said` is what its chat reads when no file came out of it. */
  async function end(row, status, { said, ...data }) {
    if (!await write(row.id, { error: null, ...data, status, finishedAt: new Date() }) || !said || !row.chatId) return;
    const { id, kind, userId, chatId } = row;
    try {
      await chatPersistence.persistAssistantTurn({
        userId, chatId, content: `${WORKS[kind] || 'El trabajo'} ${said}`, metadata: { voiceStudioJobId: id, kind },
      }, client);
    } catch (err) {
      logger.warn?.(`[voice-studio/jobs] chat of ${id} not told: ${err?.message || err}`);
    }
  }

  function pump() {
    while (active < concurrencyLimit(env) && pending.length) {
      const job = jobs.get(pending.shift());
      if (!job) continue;
      active += 1;
      runOne(job).finally(() => {
        active -= 1;
        jobs.delete(job.row.id);
        pump();
      });
    }
  }

  async function runOne({ row, runner, controller }) {
    const jobId = row.id;
    await write(jobId, { status: JOB_STATUS.RUNNING, stage: 'iniciando', progress: 1 });
    let lastWrite = 0;
    const ctx = {
      jobId,
      signal: controller.signal,
      async progress({ stage, progress, result } = {}) {
        const data = {};
        if (stage) data.stage = String(stage).slice(0, 120);
        if (Number.isFinite(Number(progress))) data.progress = Math.max(0, Math.min(99, Math.round(Number(progress))));
        if (result && typeof result === 'object') data.result = result;
        // Throttle DB writes: at most one every 1.5 s unless the stage changed.
        const now = Date.now();
        if (!stage && now - lastWrite < 1500) return;
        lastWrite = now;
        await write(jobId, data);
      },
    };
    try {
      const result = await runner(ctx);
      await end(row, JOB_STATUS.DONE, { stage: 'listo', progress: 100, result: result && typeof result === 'object' ? result : {} });
    } catch (err) {
      const message = String(err?.message || err || 'Error desconocido').slice(0, 500);
      if (!controller.signal.aborted) logger.error?.(`[voice-studio/jobs] ${jobId} failed: ${message}`);
      await end(row, JOB_STATUS.FAILED, { stage: 'error', error: message, said: 'no se pudo terminar. Vuelve a pedirlo desde Voz.' });
    }
  }

  return {
    JOB_STATUS,
    publicJob,

    /** How many jobs of this user are still queued/running. */
    async activeCount(userId) {
      return client.voiceStudioJob.count({ where: { userId, status: { in: ACTIVE_STATUSES } } });
    },

    /**
     * Create the DB row and enqueue `runner(ctx)`. `runner` resolves with the
     * public `result` object (urls, filenames, summary).
     */
    async enqueue({ userId, chatId = null, kind, title = null, input = null, runner }) {
      if (typeof runner !== 'function') throw new Error('runner is required');
      const row = await client.voiceStudioJob.create({
        data: {
          userId,
          chatId: chatId || null,
          kind,
          status: JOB_STATUS.QUEUED,
          stage: 'en cola',
          progress: 0,
          title: title ? String(title).slice(0, 160) : null,
          input: input && typeof input === 'object' ? input : null,
        },
      });
      // Snapshot BEFORE the pump: the runner may already be flipping the row
      // to `running` and the caller wants the state it was created in.
      const snapshot = publicJob(row);
      jobs.set(row.id, { row, runner, controller: new AbortController() });
      pending.push(row.id);
      pump();
      return snapshot;
    },

    async get(userId, jobId) {
      const row = await client.voiceStudioJob.findFirst({ where: { id: jobId, userId } });
      return publicJob(row);
    },

    async list(userId, { limit = 20 } = {}) {
      const rows = await client.voiceStudioJob.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: Math.max(1, Math.min(100, Number(limit) || 20)),
      });
      return rows.map(publicJob);
    },

    /** Raw row (server-side use: download needs result.path). */
    async getRow(userId, jobId) {
      return client.voiceStudioJob.findFirst({ where: { id: jobId, userId } });
    },

    async cancel(userId, jobId) {
      const row = await client.voiceStudioJob.findFirst({ where: { id: jobId, userId } });
      if (!row) return null;
      if (!ACTIVE_STATUSES.includes(row.status)) return publicJob(row);
      jobs.get(jobId)?.controller.abort(new Error('cancelled by user'));
      const waiting = pending.indexOf(jobId);
      if (waiting >= 0) {
        pending.splice(waiting, 1);
        jobs.delete(jobId);
      }
      await end(row, JOB_STATUS.CANCELLED, {
        stage: 'cancelado', error: 'Cancelado por el usuario', said: 'se detuvo. No se entregó ningún archivo.',
      });
      return publicJob(await client.voiceStudioJob.findFirst({ where: { id: jobId, userId } }));
    },

    /** Ends what a previous process left half done. */
    async recoverInterruptedJobs() {
      try {
        const rows = (await client.voiceStudioJob.findMany({ where: { status: { in: ACTIVE_STATUSES } } })).filter((row) => !jobs.has(row.id));
        for (const row of rows) {
          await end(row, JOB_STATUS.FAILED, {
            stage: 'interrumpido', error: 'El servidor se reinició durante el trabajo. Vuelve a intentarlo.',
            said: 'se cortó porque el servidor se reinició. Vuelve a pedirlo desde Voz.',
          });
        }
        return rows.length;
      } catch (err) {
        logger.warn?.(`[voice-studio/jobs] recovery skipped: ${err?.message || err}`);
        return 0;
      }
    },
  };
}

let defaultQueue = null;
function getJobQueue() {
  if (!defaultQueue) defaultQueue = createJobQueue();
  return defaultQueue;
}

module.exports = {
  JOB_STATUS,
  ACTIVE_STATUSES,
  concurrencyLimit,
  createJobQueue,
  getJobQueue,
};
