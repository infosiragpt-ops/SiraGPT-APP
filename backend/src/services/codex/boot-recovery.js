'use strict';

/**
 * codex/boot-recovery — crash recovery sweep for runs interrupted by a process
 * restart (feature 05, mirrors goal-boot-recovery). Runs once at boot when the
 * flag is on. Two failure modes:
 *
 *   a) Interrupted running job. Leave live workers alone, including other
 *      replicas. Resume a lost claim only within its snapshot and retry policy.
 *   b) Orphaned queued job. Persist the delivery id before enqueueing so that
 *      an old worker, cancellation and a second boot agree on current ownership.
 *
 * Never throws out of either entry point — a DB/Redis blip logs and returns
 * zero counts. prisma/queue/eventStore are injectable for offline tests.
 */

const { createHash } = require('node:crypto');
const { isCodexV2Enabled } = require('./flags');
const { createSessionService, snapshotForRun } = require('./session-service');

const defaultPrisma = (() => {
  try { return require('../../config/database'); } catch { return null; }
})();
const runQueueDefault = (() => {
  try { return require('./run-queue'); } catch { return null; }
})();
const eventStoreDefault = (() => {
  try { return require('./event-store'); } catch { return null; }
})();

const INTERRUPTED_MSG = 'Corrida interrumpida por reinicio del backend';
const RESUME_MARKER = 'Reanudando tras reinicio del servidor';
const MAX_BOOT_RESUMES = 2;
const queuedRecoveryTails = new Map();

// Compare the observed receipt as well as state. A run may enter 'queued'
// many times through tool approvals, stalls or a second restart.
function previousClaim(run, status) {
  return {
    id: run.id, status, jobId: run.jobId ?? null,
    ...(run.updatedAt instanceof Date ? { updatedAt: run.updatedAt } : {}),
  };
}

function restoredJobId(run) {
  // Raw colons in custom job ids are rejected by BullMQ. The suffix only
  // depends on the old delivery, never wall-clock skew between replicas.
  const suffix = createHash('sha256').update(JSON.stringify([run.id, run.jobId || run.id]))
    .digest('hex').slice(0, 20);
  const resume = /-boot-r(\d+)(?:-|$)/.exec(run.jobId || '');
  return run.id + '-boot-' + (resume ? 'r' + resume[1] : 'q') + '-' + suffix;
}

function resumeData(snapshot) {
  return snapshot ? {
    resumeSnapshot: {
      sessionId: snapshot.sessionId,
      cursorSeq: snapshot.cursorSeq,
      checkpointSha: snapshot.checkpointSha || null,
    },
  } : {};
}

async function hasLiveDelivery(queue, run) {
  const peek = queue && (queue.peekLiveCodexJob || queue.peekCodexJob);
  return Boolean(peek && await peek.call(queue, run.jobId || run.id));
}

async function conditionalRunUpdate(prisma, where, data) {
  if (typeof prisma.codexRun.updateMany === 'function') {
    return prisma.codexRun.updateMany({ where, data });
  }
  // Small test doubles and older embedders may only expose update. Production
  // Prisma always takes the atomic updateMany path above.
  await prisma.codexRun.update({ where: { id: where.id }, data });
  return { count: 1 };
}

async function endInterruptedRun(prisma, run, status, clock, eventStore) {
  const change = await conditionalRunUpdate(prisma, previousClaim(run, status), {
    status: 'error', error: INTERRUPTED_MSG, finishedAt: clock(),
  });
  if (change?.count && eventStore) {
    await eventStore.appendEvent(run.id, 'run_status', { status: 'error' }, { prisma }).catch(() => {});
  }
  return change?.count === 1;
}

async function withQueuedRecoveryLock(runId, work) {
  const key = String(runId);
  const previous = queuedRecoveryTails.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  queuedRecoveryTails.set(key, current);
  await previous.catch(() => {});
  try {
    return await work();
  } finally {
    release();
    if (queuedRecoveryTails.get(key) === current) queuedRecoveryTails.delete(key);
  }
}

async function recoverCodexRunsAfterBoot({
  prisma = defaultPrisma,
  queue = runQueueDefault,
  eventStore = eventStoreDefault,
  sessionService = null,
  stalledJob = null,
  env = process.env,
  clock = () => new Date(),
} = {}) {
  const result = { erroredRunning: 0, resumedRunning: 0, reenqueuedQueued: 0, scanned: 0 };
  if (!isCodexV2Enabled(env)) return result;
  if (!prisma || !prisma.codexRun) return result;

  try {
    const sessionsEnabled = !/^(0|false|off|no)$/i.test(String(
      env.CODEX_SESSION_ARTIFACTS ?? (env.NODE_ENV === 'production' ? '1' : '0'),
    ));
    const durableSessionService = sessionService
      || (sessionsEnabled && prisma.codexSessionState ? createSessionService({ db: prisma, clock }) : null);
    // Snapshot both sets before moving any interrupted row to 'queued'.
    // The sweep does not need stored prompts, transcripts or user profiles.
    const select = { id: true, projectId: true, jobId: true, updatedAt: true };
    const running = await prisma.codexRun.findMany({
      where: { status: 'running', ...(stalledJob ? { id: stalledJob.runId } : {}) }, select,
    });
    const queuedSnapshot = stalledJob ? [] : await prisma.codexRun.findMany({ where: { status: 'queued' }, select });
    for (const run of running) {
      result.scanned += 1;
      try {
        if (stalledJob) {
          if (run.id !== stalledJob.runId || (run.jobId || run.id) !== stalledJob.jobId) continue;
        } else if (await hasLiveDelivery(queue, run)) {
          continue;
        }
        let resumeSnapshot = null;
        let snapshotReady = true;
        if (durableSessionService) {
          try {
            resumeSnapshot = typeof durableSessionService.readSnapshot === 'function'
              ? await durableSessionService.readSnapshot({ projectId: run.projectId, sessionId: run.id })
              : null;
            snapshotReady = snapshotForRun(resumeSnapshot, run);
          } catch {
            resumeSnapshot = null;
            snapshotReady = false;
          }
        }
        let resumes = 0;
        if (prisma.codexEvent?.count) {
          resumes = await prisma.codexEvent.count({
            where: { runId: run.id, type: 'narrative_delta',
              payload: { path: ['text'], string_starts_with: RESUME_MARKER } },
          });
        } else if (eventStore && eventStore.listEvents) {
          const events = await eventStore.listEvents(run.id, { afterSeq: 0, prisma });
          resumes = (events || []).filter(
            (e) => e && e.type === 'narrative_delta' && String(e.data?.text || '').includes(RESUME_MARKER),
          ).length;
        }
        // The persisted id also records the attempt if the process went
        // down between reserving it and publishing the narrative.
        const attempt = /-boot-r(\d+)(?:-|$)/.exec(run.jobId || '');
        if (attempt) resumes = Math.max(resumes, Number(attempt[1]));
        if (!snapshotReady || resumes >= MAX_BOOT_RESUMES || !queue || !queue.enqueueCodexRun) {
          if (await endInterruptedRun(prisma, run, 'running', clock, eventStore)) result.erroredRunning += 1;
        } else {
          const jobId = run.id + '-boot-r' + (resumes + 1);
          const claimed = await conditionalRunUpdate(prisma, previousClaim(run, 'running'), {
            status: 'queued', jobId,
            error: null,
          });
          if (!claimed?.count) continue;
          if (eventStore) {
            await eventStore.appendEvent(run.id, 'narrative_delta', { text: `${RESUME_MARKER} — continúo el build donde quedó.` }, { prisma }).catch(() => {});
            await eventStore.appendEvent(run.id, 'run_status', { status: 'queued' }, { prisma }).catch(() => {});
          }
          // Unique jobId per resume: BullMQ silently ignores q.add when a
          // job with the same id already exists (the dead original lingers
          // in Redis), so re-using runId left resumed runs queued forever.
          await queue.enqueueCodexRun({ runId: run.id, jobId, ...resumeData(resumeSnapshot) });
          result.resumedRunning += 1;
        }
      } catch (err) {
        if (env.NODE_ENV !== 'test') console.warn('[codex boot-recovery] running recovery failed:', err?.message || err);
      }
    }

    // b) stuck queued with no live job → re-enqueue (pre-resume snapshot).
    for (const run of queuedSnapshot) {
      result.scanned += 1;
      try {
        await withQueuedRecoveryLock(run.id, async () => {
          if (!queue?.enqueueCodexRun || await hasLiveDelivery(queue, run)) return;
          const previous = run.jobId || run.id;
          const retained = await queue.peekCodexJob?.(previous);
          // Reuse an absent, already reserved id. BullMQ coalesces a peer
          // adding that same delivery between this lookup and the write.
          // A retained terminal record instead requires a fresh id.
          const resume = previous.startsWith(run.id + '-boot-r');
          const reserved = resume || previous.startsWith(run.id + '-boot-q-') ||
            previous.startsWith(run.id + '-permission-');
          const jobId = reserved && !retained ? previous : restoredJobId(run);
          let snapshot;
          if (resume && durableSessionService) {
            snapshot = await durableSessionService.readSnapshot({ projectId: run.projectId, sessionId: run.id });
            if (!snapshotForRun(snapshot, run)) {
              if (await endInterruptedRun(prisma, run, 'queued', clock, eventStore)) {
                result.erroredQueued = (result.erroredQueued || 0) + 1;
              }
              return;
            }
          }
          const claimed = await conditionalRunUpdate(prisma, previousClaim(run, 'queued'), { jobId });
          if (!claimed?.count) return;
          await queue.enqueueCodexRun({ runId: run.id, jobId, ...resumeData(snapshot) });
          result.reenqueuedQueued += 1;
        });
      } catch (err) {
        if (env.NODE_ENV !== 'test') console.warn('[codex boot-recovery] re-enqueue failed:', err?.message || err);
      }
    }
  } catch (err) {
    if (env.NODE_ENV !== 'test') console.warn('[codex boot-recovery] sweep failed:', err?.message || err);
  }
  return result;
}

module.exports = { recoverCodexRunsAfterBoot, INTERRUPTED_MSG, RESUME_MARKER, MAX_BOOT_RESUMES };
