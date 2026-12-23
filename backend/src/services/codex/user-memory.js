'use strict';

/**
 * codex/user-memory — the user's Hermes memory (durable facts + curated
 * frozen block) as a system-prompt section for the codex build loop.
 *
 * The chat path has injected this memory for a long time; the coding agent
 * never received it, so a user who told the chat "siempre uso pnpm y
 * TypeScript estricto" got a codex build that ignored it. Best-effort by
 * contract: any failure yields '' and the run continues without memory.
 *
 *   CODEX_USER_MEMORY=0             → disabled
 *   CODEX_USER_MEMORY_MAX_CHARS     → cap of the injected block (default 3000)
 *   CODEX_USER_MEMORY_LIMIT         → facts requested from the store (default 12)
 */

const DEFAULT_MAX_CHARS = 3000;
const DEFAULT_LIMIT = 12;

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function userMemoryEnabled(env = process.env) {
  return String(env.CODEX_USER_MEMORY ?? '1').trim() !== '0';
}

// Bound each optional read so an unavailable memory backend cannot hang
// a plan approval, worker or specialist.
async function optionalMemory(operation) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// A plan can be continued automatically or by a separate approval request.
// Keep the original restriction on both paths. An unverified receipt permits
// the build to continue without any automatic personal context.
async function admissionVeto({ userId, prisma, disableMemory, env, planRun, queue }) {
  if (disableMemory === true || !userMemoryEnabled(env)) return true;
  if (planRun) {
    const jobId = planRun.jobId || planRun.id;
    const job = await optionalMemory(() => queue.peekCodexJob(jobId));
    // The original job can still be retained after a boot recovery.
    // Require the worker's check for this exact claim, even on approval
    // from a different replica before the original plan job has settled.
    if (!planRun.startedAt || job?.id !== jobId || job?.data?.runId !== planRun.id || job.data.disableMemory !== false
        || job.data.planCheckedAt !== new Date(planRun.startedAt).getTime()) return true;
  }
  return !await optionalMemory(() => require('../memory/automatic').readAutomaticMemory(prisma, userId));
}

// Only the native worker has the account and project identity. Pass this
// bounded reader to specialists instead of passing a database handle.
// Once revoked, the same turn cannot regain access on a later tool step.
function personalMemoryReader({ userId, project, prisma, env, disableMemory, sharedMemory }) {
  const { memoryWriteCheck } = require('../memory/automatic');
  const erasure = require('../memory/erasure');
  const allowed = memoryWriteCheck(prisma, userId);
  let denied = !userId || !userMemoryEnabled(env) || disableMemory === true || sharedMemory === false
    || Boolean(project?.userId && project.userId !== userId);
  return async (owner, read) => {
    if (denied || !owner || owner !== userId) return '';
    const lease = erasure.begin(owner);
    const current = async () => {
      if (!lease.current() || !await optionalMemory(() => allowed(owner)) || !lease.current()) denied = true;
      return !denied;
    };
    try {
      if (!await current()) return '';
      const block = await optionalMemory(() => read(owner));
      return block && await current() ? block : '';
    } catch {
      return '';
    } finally {
      lease.close();
    }
  };
}

/**
 * @returns {string} memory block ('' when disabled, no user, empty memory or
 *   any error). Synchronous: the Hermes bridge reads from in-memory stores.
 */
function loadUserMemory({ userId, chatId = null, env = process.env, bridge = null } = {}) {
  if (!userMemoryEnabled(env)) return '';
  const uid = String(userId || '').trim();
  if (!uid) return '';
  try {
    // Lazy require: the bridge pulls the active/curated memory stores, which
    // the codex loop must not depend on at module load.
    // eslint-disable-next-line global-require
    const memory = bridge || require('../agents/hermes-memory-bridge');
    if (typeof memory.buildMemoryPrompt !== 'function') return '';
    const text = memory.buildMemoryPrompt(uid, {
      limit: positiveInt(env.CODEX_USER_MEMORY_LIMIT, DEFAULT_LIMIT),
      chatId: chatId || null,
    });
    const clean = String(text || '').trim();
    if (!clean) return '';
    const max = positiveInt(env.CODEX_USER_MEMORY_MAX_CHARS, DEFAULT_MAX_CHARS);
    return clean.length > max ? `${clean.slice(0, max)}\n…[memoria recortada]` : clean;
  } catch (err) {
    if (env.NODE_ENV !== 'test') console.warn('[codex user-memory] unavailable:', err?.message || err);
    return '';
  }
}

module.exports = {
  loadUserMemory, userMemoryEnabled, admissionVeto, personalMemoryReader, optionalMemory,
  DEFAULT_MAX_CHARS, DEFAULT_LIMIT,
};
