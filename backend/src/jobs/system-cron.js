/**
 * system-cron — internal cron registry for GDPR / housekeeping jobs.
 *
 * Wires the otherwise-orphan jobs from cycles 14 and 29 into the
 * Express process so the operator does not have to provision an
 * external cron runner. Two recurring jobs are scheduled in UTC:
 *
 *   02:30 UTC  scrub-deleted-user-content   (cycle 29)
 *   03:00 UTC  hard-delete-deleted-users    (cycle 14, runs after scrub)
 *   04:30 UTC  sweep-expired-verification-tokens (30d retention)
 *
 * The 30-minute gap gives scrub time to finish before hard-delete
 * starts, so the audit logs and PII redaction are persisted before
 * the user row is removed.
 *
 * Disable with SYSTEM_CRON_ENABLED=false. Tests should keep that flag
 * unset (default off in test env) — see `start()` below.
 *
 * Concurrency: each job tracks its own in-flight flag to skip overlap
 * if a previous run is still going (very unlikely but defended).
 *
 * Failure isolation: handler errors are caught and logged — they
 * cannot crash the Express process.
 */

'use strict';

const { wrapWithRetry } = require('./job-utils');
const { compactLogJson } = require('../utils/compact-log-json');

const SCRUB_SCHEDULE = process.env.SYSTEM_CRON_SCRUB_SCHEDULE || '30 2 * * *';
const HARD_DELETE_SCHEDULE = process.env.SYSTEM_CRON_HARD_DELETE_SCHEDULE || '0 3 * * *';
// ApiUsage 90-day retention (docs/data-retention.md). Default 03:30 UTC so
// it runs after the hard-delete pass (the cascade can drop apiUsage rows
// owned by deleted users; the prune handles everything else).
const APIUSAGE_PRUNE_SCHEDULE = process.env.SYSTEM_CRON_APIUSAGE_PRUNE_SCHEDULE || '30 3 * * *';
// Session sweep — runs hourly (top of the hour) because `expiresAt` is
// a hard boundary and we don't want expired tokens lingering for a full
// day. See docs/data-retention.md (Session section).
const SESSION_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_SESSION_SWEEP_SCHEDULE || '0 * * * *';
// AuditLog 1-year online retention (docs/data-retention.md). Default
// 04:00 UTC so it runs after scrub (02:30) / hard-delete (03:00) /
// prune-api-usage (03:30) — the archive picks up any cascade-emitted
// audit events from the same nightly window.
const AUDIT_ARCHIVE_SCHEDULE = process.env.SYSTEM_CRON_AUDIT_ARCHIVE_SCHEDULE || '0 4 * * *';
// EmailVerificationToken 30-day retention. Default 04:30 UTC so it runs
// after the audit archive (04:00) — the cascade from any user deletions
// has already been picked up by then.
const EVT_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_EVT_SWEEP_SCHEDULE || '30 4 * * *';
// Ratchet 45 — OrgAnnouncement expiry sweep. Default 04:15 UTC, sitting
// between the audit archive (04:00) and the EVT sweep (04:30). Cheap
// deleteMany — hard-deletes announcements whose `expiresAt` is in the
// past (pinned rows with expiresAt = null are left untouched).
const ANNOUNCEMENT_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_ANNOUNCEMENT_SWEEP_SCHEDULE || '15 4 * * *';
// Ratchet 45 — ApiKey expiry sweep. Default 04:45 UTC, right after the
// EVT sweep (04:30). Hard-deletes rows whose `expiresAt` is in the past
// (auth middleware already rejects them; no need to keep the rows).
const API_KEY_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_API_KEY_SWEEP_SCHEDULE || '45 4 * * *';
// Memory consolidation ("dreaming"): reorganise each changed user memory once a night.
const MEMORY_CONSOLIDATION_SCHEDULE = process.env.SIRAGPT_MEMORY_CONSOLIDATION_CRON || '17 3 * * *';
// Ratchet 45 — flush in-process cost-tracker into the CostUsageDaily
// table. Default 05:00 UTC so it runs after every other retention job;
// reports older than 24h are served from this table.
const COST_FLUSH_SCHEDULE = process.env.SYSTEM_CRON_COST_FLUSH_SCHEDULE || '0 5 * * *';
// Ratchet 45 — archive CostUsageDaily rows older than 13 months into
// SystemSettings `cost_archive:YYYY-MM-<userId>` blobs and delete the
// daily rows. Default 05:30 UTC so it runs right after the daily flush.
const COST_ARCHIVE_SCHEDULE = process.env.SYSTEM_CRON_COST_ARCHIVE_SCHEDULE || '30 5 * * *';
// Ratchet 45 (Task 1) — clear elapsed rotate-secret grace windows on
// WebhookEndpoint rows. Default 05:15 UTC, after the audit archive
// (04:00) and cost flush (05:00) so we don't contend with the heavier
// passes. Cheap one-statement updateMany.
const WEBHOOK_SECRET_GRACE_SCHEDULE = process.env.SYSTEM_CRON_WEBHOOK_SECRET_GRACE_SCHEDULE || '15 5 * * *';
// Ratchet 45 (Task 2) — hard-delete ApiKey rows whose lastUsedAt is
// older than the inactivity threshold (default 180d). Default 05:45
// UTC, right after the cost-archive (05:30).
const INACTIVE_API_KEY_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_INACTIVE_API_KEY_SWEEP_SCHEDULE || '45 5 * * *';
// Ratchet 45 — drain the failed-email retry queue (critical emails:
// org-invitation welcome + verification magic link). Default 06:00
// UTC so it runs after every retention/cleanup pass; each pass walks
// SystemSettings `failed_email_retry:*` rows and re-attempts delivery
// up to MAX_ATTEMPTS times before dropping.
const FAILED_EMAIL_RETRY_SCHEDULE = process.env.SYSTEM_CRON_FAILED_EMAIL_RETRY_SCHEDULE || '0 6 * * *';
// Generated-artifact lifecycle sweep (Plataforma Artefactos Storage):
// prunes task snapshots past retention, purges DB-orphaned
// GeneratedArtifact rows, and removes unreferenced artifact binaries —
// purging their Cloudflare R2 mirrors before dropping the local
// metadata that points at them. Default 05:20 UTC, in the free slot
// between webhook-secret-grace (05:15) / cost-archive (05:30) and the
// failed-email drain (06:00).
const ARTIFACT_LIFECYCLE_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_ARTIFACT_LIFECYCLE_SWEEP_SCHEDULE || '20 5 * * *';
// Ratchet 45 — Notification inbox retention sweep. Default 04:45 UTC,
// piggy-backing on the ApiKey expiry slot (independent tables, cheap
// deleteMany — they can co-fire). Hard-deletes rows that are
// (read AND readAt < now-30d) OR (unread AND createdAt < now-90d).
const NOTIFICATION_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_NOTIFICATION_SWEEP_SCHEDULE || '45 4 * * *';
// Turn failure tracker retention (Admin → Logs → «Fallos de respuesta»).
// Rows carry prompt excerpts, so they live SIRAGPT_TURN_FAILURE_RETENTION_DAYS
// (default 30) instead of the 1-year audit window. Default 04:50 UTC.
const TURN_FAILURE_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_TURN_FAILURE_SWEEP_SCHEDULE || '50 4 * * *';
// Ratchet 45 — PartialSession (TOTP/SMS handoff) retention sweep.
// PartialSession rows have a 5-minute TTL and are single-use; this
// sweep hard-deletes expired rows plus consumed rows older than 1h.
// Default `5 * * * *` (every hour at :05) — sits 5 minutes after the
// session sweep at :00 so the two hourly passes don't co-fire.
const PARTIAL_SESSION_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_PARTIAL_SESSION_SWEEP_SCHEDULE || '5 * * * *';
// Ratchet 45 — daily org idleness detector. Default 06:00 UTC; co-fires
// with the failed-email retry queue (different tables, no contention).
// Walks every Organization, flags those with no member activity in the
// last 60d into SystemSettings `org_idle:<orgId>`.
const DETECT_IDLE_ORGS_SCHEDULE = process.env.SYSTEM_CRON_DETECT_IDLE_ORGS_SCHEDULE || '0 6 * * *';
// Ratchet 45 — daily user idleness detector. Default 06:30 UTC; sits 30
// minutes after the org idleness pass so they don't co-fire on the
// SystemSettings table. Flags users whose User.lastActiveAt is older
// than 90d (or null) into SystemSettings `user_idle:<userId>`.
const DETECT_IDLE_USERS_SCHEDULE = process.env.SYSTEM_CRON_DETECT_IDLE_USERS_SCHEDULE || '30 6 * * *';
// Growth gauges («1.000 clientes» KPI family). Default 07:30 UTC — runs
// after the idle-user detector (06:30) so both passes read the same
// nightly User-table state, and before the audit-archive sweep (07:15's
// SystemSettings sibling already ran at 07:00; this job only reads).
const GROWTH_GAUGES_SCHEDULE = process.env.SYSTEM_CRON_GROWTH_GAUGES_SCHEDULE || '30 7 * * *';
// RLHF phase 3 — backfill Message.feedback into preference_events, then
// maybe retrain the in-process reward model. Default 08:00 UTC, after the
// 07:xx SystemSettings sweeps so we don't contend on that table.
const RLHF_PHASE3_SCHEDULE = process.env.SYSTEM_CRON_RLHF_SCHEDULE || '0 8 * * *';
// Ratchet 45 — daily SystemSettings drift cleanup. Default 07:00 UTC, runs
// after the idle-org (06:00) and idle-user (06:30) detectors so the same
// pass that *writes* fresh flag rows precedes the orphan sweep — we only
// ever delete rows whose owner has been hard-deleted AND whose embedded
// timestamp is past retention (180d for *_idle, 730d for apiusage:summary).
const STALE_SYSTEM_SETTINGS_SCHEDULE = process.env.SYSTEM_CRON_STALE_SYSTEM_SETTINGS_SCHEDULE || '0 7 * * *';
// Ratchet 45 — sweep audit_archive:YYYY-MM rows older than 3 years.
// Default 07:15 UTC, sitting right after the SystemSettings drift sweep
// (07:00) so both SystemSettings retention passes run back-to-back.
// Cheap single-statement deleteMany; the archive itself is enforced at
// the 3-year compliance boundary declared in docs/data-retention.md.
const AUDIT_ARCHIVE_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_AUDIT_ARCHIVE_SWEEP_SCHEDULE || '15 7 * * *';
// Ratchet 44 (cycle 164) — OrgPendingTransfer expiry sweep. Default
// 07:30 UTC, right after the audit-archive sweep (07:15) so the daily
// retention block finishes back-to-back. Hard-deletes pending-transfer
// rows whose `expiresAt < now` AND `acceptedAt IS NULL` (accepted rows
// are immutable history and stay around).
const PENDING_TRANSFER_SWEEP_SCHEDULE = process.env.SYSTEM_CRON_PENDING_TRANSFER_SWEEP_SCHEDULE || '30 7 * * *';
// Scientific saved-search alerts. The lightweight dispatcher wakes hourly,
// but each search carries its own daily/weekly nextRunAt so provider traffic
// remains bounded and manual searches are never executed in the background.
const RESEARCH_ALERT_SCHEDULE = process.env.SYSTEM_CRON_RESEARCH_ALERT_SCHEDULE || '30 * * * *';
// Proactive stale-run watchdog (Plataforma Alertas Proactivas). Scans every
// minute for AgentTask/CodexRun rows stuck non-terminal past the stall
// threshold; per-run cooldown inside the job keeps channel noise bounded.
const STALE_RUN_WATCHDOG_SCHEDULE = process.env.SYSTEM_CRON_STALE_RUN_WATCHDOG_SCHEDULE || '* * * * *';

let _state = null;

function isEnabled() {
  if (process.env.NODE_ENV === 'test') return false;
  const v = process.env.SYSTEM_CRON_ENABLED;
  if (v == null) return true;
  return String(v).toLowerCase() !== 'false';
}

function start(opts = {}) {
  if (_state) return _state;
  if (!isEnabled()) {
    return { enabled: false, tasks: [] };
  }
  const logger = opts.logger || console;
  let cron;
  try {
    // eslint-disable-next-line global-require
    cron = require('node-cron');
  } catch (err) {
    logger.warn?.(`[system-cron] node-cron not installed — system jobs disabled: ${err && err.message}`);
    return { enabled: false, tasks: [] };
  }

  const tasks = [];
  let scrubRunning = false;
  let hardDeleteRunning = false;
  let apiUsagePruneRunning = false;

  // Lazy-loaded metrics handle — instrumentation must never break cron
  // execution, so we swallow load errors and degrade to a no-op.
  let _metrics = null;
  function _getMetrics() {
    if (_metrics !== null) return _metrics || null;
    try {
      // eslint-disable-next-line global-require
      _metrics = require('../utils/metrics');
    } catch (_) {
      _metrics = false; // sentinel: tried + failed
    }
    return _metrics || null;
  }

  // Per-job telemetry (lastRun / lastDuration). Each entry pushed into
  // `tasks` carries its own `meta` object; the handler stamps timings
  // around every invocation so `/api/admin/health/services` can surface
  // them without coupling to cron internals.
  //
  // Ratchet 45 also emits Prometheus-shape metrics on each successful
  // run:
  //   siragpt_cron_last_success_timestamp{job}  — epoch seconds gauge
  //   siragpt_cron_last_duration_seconds{job}   — duration histogram
  // Failures intentionally skip the success-timestamp gauge so stale
  // alerts continue to fire when a job is broken; duration is still
  // observed (the histogram is useful even for failed runs).
  // Ratchet 44 — lazy prisma handle for the active-api-keys gauge refresh.
  // Best-effort; failure to load prisma simply skips the refresh.
  let _prismaForGauge = null;
  function _getPrismaForGauge() {
    if (_prismaForGauge !== null) return _prismaForGauge || null;
    try {
      // eslint-disable-next-line global-require
      _prismaForGauge = require('../config/database');
    } catch (_) {
      _prismaForGauge = false;
    }
    return _prismaForGauge || null;
  }

  function recordRun(meta, jobName) {
    const startedAt = Date.now();
    return (err) => {
      const endedAt = Date.now();
      const durationMs = endedAt - startedAt;
      meta.lastRun = new Date(startedAt).toISOString();
      meta.lastDuration = durationMs;
      meta.lastStatus = err ? 'error' : 'ok';
      if (err) meta.lastError = err && err.message ? err.message : String(err);
      else delete meta.lastError;
      const metrics = _getMetrics();
      if (metrics && jobName) {
        const durationSec = durationMs / 1000;
        try {
          if (!err && typeof metrics.gauge === 'function') {
            metrics.gauge('siragpt_cron_last_success_timestamp', { job: jobName }, Math.round(endedAt / 1000));
          }
          if (typeof metrics.observe === 'function' && Number.isFinite(durationSec) && durationSec >= 0) {
            metrics.observe('siragpt_cron_last_duration_seconds', { job: jobName }, durationSec);
          }
        } catch (_) {
          // never throw from instrumentation
        }
        // Ratchet 44 — refresh the active-api-keys gauge on every tick.
        // Fire-and-forget; helper is internally try/catch and resolves to
        // `null` on any failure so cron execution is never disturbed.
        if (typeof metrics.refreshActiveApiKeysGauge === 'function') {
          const prisma = _getPrismaForGauge();
          if (prisma) {
            try {
              Promise.resolve(metrics.refreshActiveApiKeysGauge(prisma)).catch(() => {});
            } catch (_) { /* never throw */ }
          }
        }
      }
    };
  }

  const scrubMeta = {};
  const scrubTask = cron.schedule(
    SCRUB_SCHEDULE,
    async () => {
      if (scrubRunning) {
        logger.warn?.('[system-cron] skip scrub-deleted-user-content — previous run still active');
        return;
      }
      scrubRunning = true;
      const finish = recordRun(scrubMeta, 'scrub-deleted-user-content');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./scrub-deleted-user-content');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] scrub-deleted-user-content retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] scrub-deleted-user-content done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] scrub-deleted-user-content failed: ${err && err.message}`);
      } finally {
        scrubRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'scrub-deleted-user-content', schedule: SCRUB_SCHEDULE, task: scrubTask, meta: scrubMeta });

  const hardDeleteMeta = {};
  const hardDeleteTask = cron.schedule(
    HARD_DELETE_SCHEDULE,
    async () => {
      if (hardDeleteRunning) {
        logger.warn?.('[system-cron] skip hard-delete-deleted-users — previous run still active');
        return;
      }
      hardDeleteRunning = true;
      const finish = recordRun(hardDeleteMeta, 'hard-delete-deleted-users');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./hard-delete-deleted-users');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] hard-delete-deleted-users retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] hard-delete-deleted-users done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] hard-delete-deleted-users failed: ${err && err.message}`);
      } finally {
        hardDeleteRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'hard-delete-deleted-users', schedule: HARD_DELETE_SCHEDULE, task: hardDeleteTask, meta: hardDeleteMeta });

  const apiUsagePruneMeta = {};
  const apiUsagePruneTask = cron.schedule(
    APIUSAGE_PRUNE_SCHEDULE,
    async () => {
      if (apiUsagePruneRunning) {
        logger.warn?.('[system-cron] skip prune-api-usage — previous run still active');
        return;
      }
      apiUsagePruneRunning = true;
      const finish = recordRun(apiUsagePruneMeta, 'prune-api-usage');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./prune-api-usage');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] prune-api-usage retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] prune-api-usage done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] prune-api-usage failed: ${err && err.message}`);
      } finally {
        apiUsagePruneRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'prune-api-usage', schedule: APIUSAGE_PRUNE_SCHEDULE, task: apiUsagePruneTask, meta: apiUsagePruneMeta });

  let auditArchiveRunning = false;
  const auditArchiveMeta = {};
  const auditArchiveTask = cron.schedule(
    AUDIT_ARCHIVE_SCHEDULE,
    async () => {
      if (auditArchiveRunning) {
        logger.warn?.('[system-cron] skip archive-audit-logs — previous run still active');
        return;
      }
      auditArchiveRunning = true;
      const finish = recordRun(auditArchiveMeta, 'archive-audit-logs');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./archive-audit-logs');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] archive-audit-logs retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] archive-audit-logs done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] archive-audit-logs failed: ${err && err.message}`);
      } finally {
        auditArchiveRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'archive-audit-logs', schedule: AUDIT_ARCHIVE_SCHEDULE, task: auditArchiveTask, meta: auditArchiveMeta });

  let sessionSweepRunning = false;
  const sessionSweepMeta = {};
  const sessionSweepTask = cron.schedule(
    SESSION_SWEEP_SCHEDULE,
    async () => {
      if (sessionSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-expired-sessions — previous run still active');
        return;
      }
      sessionSweepRunning = true;
      const finish = recordRun(sessionSweepMeta, 'sweep-expired-sessions');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-expired-sessions');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-expired-sessions retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-expired-sessions done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-expired-sessions failed: ${err && err.message}`);
      } finally {
        sessionSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'sweep-expired-sessions', schedule: SESSION_SWEEP_SCHEDULE, task: sessionSweepTask, meta: sessionSweepMeta });

  let evtSweepRunning = false;
  const evtSweepMeta = {};
  const evtSweepTask = cron.schedule(
    EVT_SWEEP_SCHEDULE,
    async () => {
      if (evtSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-expired-verification-tokens — previous run still active');
        return;
      }
      evtSweepRunning = true;
      const finish = recordRun(evtSweepMeta, 'sweep-expired-verification-tokens');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-expired-verification-tokens');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-expired-verification-tokens retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-expired-verification-tokens done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-expired-verification-tokens failed: ${err && err.message}`);
      } finally {
        evtSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'sweep-expired-verification-tokens', schedule: EVT_SWEEP_SCHEDULE, task: evtSweepTask, meta: evtSweepMeta });

  // Ratchet 45 — OrgAnnouncement expiry sweep.
  let announcementSweepRunning = false;
  const announcementSweepMeta = {};
  const announcementSweepTask = cron.schedule(
    ANNOUNCEMENT_SWEEP_SCHEDULE,
    async () => {
      if (announcementSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-expired-announcements — previous run still active');
        return;
      }
      announcementSweepRunning = true;
      const finish = recordRun(announcementSweepMeta, 'sweep-expired-announcements');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-expired-announcements');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-expired-announcements retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-expired-announcements done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-expired-announcements failed: ${err && err.message}`);
      } finally {
        announcementSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'sweep-expired-announcements', schedule: ANNOUNCEMENT_SWEEP_SCHEDULE, task: announcementSweepTask, meta: announcementSweepMeta });

  // Ratchet 45 — ApiKey expiry sweep.
  let apiKeySweepRunning = false;
  const apiKeySweepMeta = {};
  const apiKeySweepTask = cron.schedule(
    API_KEY_SWEEP_SCHEDULE,
    async () => {
      if (apiKeySweepRunning) {
        logger.warn?.('[system-cron] skip sweep-expired-api-keys — previous run still active');
        return;
      }
      apiKeySweepRunning = true;
      const finish = recordRun(apiKeySweepMeta, 'sweep-expired-api-keys');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-expired-api-keys');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-expired-api-keys retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-expired-api-keys done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-expired-api-keys failed: ${err && err.message}`);
      } finally {
        apiKeySweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'sweep-expired-api-keys', schedule: API_KEY_SWEEP_SCHEDULE, task: apiKeySweepTask, meta: apiKeySweepMeta });

  // Ratchet 45 — persist AI cost-tracker into CostUsageDaily.
  let costFlushRunning = false;
  const costFlushMeta = {};
  const costFlushTask = cron.schedule(
    COST_FLUSH_SCHEDULE,
    async () => {
      if (costFlushRunning) {
        logger.warn?.('[system-cron] skip cost-tracker-flush — previous run still active');
        return;
      }
      costFlushRunning = true;
      const finish = recordRun(costFlushMeta, 'cost-tracker-flush');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const costTracker = require('../services/ai/cost-tracker');
        const runWithRetry = wrapWithRetry(() => costTracker.flushDaily(), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] cost-tracker-flush retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] cost-tracker-flush done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] cost-tracker-flush failed: ${err && err.message}`);
      } finally {
        costFlushRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'cost-tracker-flush', schedule: COST_FLUSH_SCHEDULE, task: costFlushTask, meta: costFlushMeta });

  // Ratchet 45 — 13-month archive of CostUsageDaily into SystemSettings.
  let costArchiveRunning = false;
  const costArchiveMeta = {};
  const costArchiveTask = cron.schedule(
    COST_ARCHIVE_SCHEDULE,
    async () => {
      if (costArchiveRunning) {
        logger.warn?.('[system-cron] skip cost-tracker-archive — previous run still active');
        return;
      }
      costArchiveRunning = true;
      const finish = recordRun(costArchiveMeta, 'cost-tracker-archive');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const costTracker = require('../services/ai/cost-tracker');
        const runWithRetry = wrapWithRetry(() => costTracker.archiveOldDaily(), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] cost-tracker-archive retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] cost-tracker-archive done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] cost-tracker-archive failed: ${err && err.message}`);
      } finally {
        costArchiveRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'cost-tracker-archive', schedule: COST_ARCHIVE_SCHEDULE, task: costArchiveTask, meta: costArchiveMeta });

  // Ratchet 45 (Task 1) — WebhookEndpoint grace-secret cleanup.
  let webhookSecretGraceRunning = false;
  const webhookSecretGraceMeta = {};
  const webhookSecretGraceTask = cron.schedule(
    WEBHOOK_SECRET_GRACE_SCHEDULE,
    async () => {
      if (webhookSecretGraceRunning) {
        logger.warn?.('[system-cron] skip sweep-webhook-secret-grace — previous run still active');
        return;
      }
      webhookSecretGraceRunning = true;
      const finish = recordRun(webhookSecretGraceMeta, 'sweep-webhook-secret-grace');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-webhook-secret-grace');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-webhook-secret-grace retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-webhook-secret-grace done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-webhook-secret-grace failed: ${err && err.message}`);
      } finally {
        webhookSecretGraceRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'sweep-webhook-secret-grace', schedule: WEBHOOK_SECRET_GRACE_SCHEDULE, task: webhookSecretGraceTask, meta: webhookSecretGraceMeta });

  // Ratchet 45 (Task 2) — inactive ApiKey cleanup.
  let inactiveApiKeySweepRunning = false;
  const inactiveApiKeySweepMeta = {};
  const inactiveApiKeySweepTask = cron.schedule(
    INACTIVE_API_KEY_SWEEP_SCHEDULE,
    async () => {
      if (inactiveApiKeySweepRunning) {
        logger.warn?.('[system-cron] skip sweep-inactive-api-keys — previous run still active');
        return;
      }
      inactiveApiKeySweepRunning = true;
      const finish = recordRun(inactiveApiKeySweepMeta, 'sweep-inactive-api-keys');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-inactive-api-keys');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-inactive-api-keys retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-inactive-api-keys done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-inactive-api-keys failed: ${err && err.message}`);
      } finally {
        inactiveApiKeySweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'sweep-inactive-api-keys', schedule: INACTIVE_API_KEY_SWEEP_SCHEDULE, task: inactiveApiKeySweepTask, meta: inactiveApiKeySweepMeta });

  // Ratchet 45 — Notification inbox retention sweep.
  let notificationSweepRunning = false;
  const notificationSweepMeta = {};
  const notificationSweepTask = cron.schedule(
    NOTIFICATION_SWEEP_SCHEDULE,
    async () => {
      if (notificationSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-old-notifications — previous run still active');
        return;
      }
      notificationSweepRunning = true;
      const finish = recordRun(notificationSweepMeta, 'sweep-old-notifications');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-old-notifications');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-old-notifications retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-old-notifications done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-old-notifications failed: ${err && err.message}`);
      } finally {
        notificationSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-old-notifications',
    schedule: NOTIFICATION_SWEEP_SCHEDULE,
    task: notificationSweepTask,
    meta: notificationSweepMeta,
  });

  let turnFailureSweepRunning = false;
  const turnFailureSweepMeta = {};
  const turnFailureSweepTask = cron.schedule(
    TURN_FAILURE_SWEEP_SCHEDULE,
    async () => {
      if (turnFailureSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-turn-failures — previous run still active');
        return;
      }
      turnFailureSweepRunning = true;
      const finish = recordRun(turnFailureSweepMeta, 'sweep-turn-failures');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const store = require('../services/observability/turn-failures').getStore();
        const res = await store.sweepExpired();
        // Same retention pass for «Errores del sistema» (issues silent for
        // SIRAGPT_SYSTEM_ISSUE_RETENTION_DAYS, alert rows after 7 days).
        // eslint-disable-next-line global-require
        const issues = await require('../services/observability/system-errors').getStore().sweepExpired({
          retentionDays: Number(process.env.SIRAGPT_SYSTEM_ISSUE_RETENTION_DAYS) || 30,
        }).catch((err) => ({ error: err && err.message }));
        logger.info?.(`[system-cron] sweep-turn-failures done: ${compactLogJson({ ...res, systemIssues: issues })}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-turn-failures failed: ${err && err.message}`);
      } finally {
        turnFailureSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-turn-failures',
    schedule: TURN_FAILURE_SWEEP_SCHEDULE,
    task: turnFailureSweepTask,
    meta: turnFailureSweepMeta,
  });

  // Ratchet 45 — failed-email retry queue drain (06:00 UTC).
  let failedEmailRetryRunning = false;
  const failedEmailRetryMeta = {};
  const failedEmailRetryTask = cron.schedule(
    FAILED_EMAIL_RETRY_SCHEDULE,
    async () => {
      if (failedEmailRetryRunning) {
        logger.warn?.('[system-cron] skip failed-email-retry — previous run still active');
        return;
      }
      failedEmailRetryRunning = true;
      const finish = recordRun(failedEmailRetryMeta, 'failed-email-retry');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('../services/failed-email-retry');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] failed-email-retry retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] failed-email-retry done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] failed-email-retry failed: ${err && err.message}`);
      } finally {
        failedEmailRetryRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'failed-email-retry',
    schedule: FAILED_EMAIL_RETRY_SCHEDULE,
    task: failedEmailRetryTask,
    meta: failedEmailRetryMeta,
  });

  // Generated-artifact lifecycle sweep (05:20 UTC) — see the schedule
  // constant comment above for what the pass covers.
  let artifactLifecycleSweepRunning = false;
  const artifactLifecycleSweepMeta = {};
  const artifactLifecycleSweepTask = cron.schedule(
    ARTIFACT_LIFECYCLE_SWEEP_SCHEDULE,
    async () => {
      if (artifactLifecycleSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-artifact-lifecycle — previous run still active');
        return;
      }
      artifactLifecycleSweepRunning = true;
      const finish = recordRun(artifactLifecycleSweepMeta, 'sweep-artifact-lifecycle');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-artifact-lifecycle');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-artifact-lifecycle retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-artifact-lifecycle done: ${JSON.stringify(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-artifact-lifecycle failed: ${err && err.message}`);
      } finally {
        artifactLifecycleSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-artifact-lifecycle',
    schedule: ARTIFACT_LIFECYCLE_SWEEP_SCHEDULE,
    task: artifactLifecycleSweepTask,
    meta: artifactLifecycleSweepMeta,
  });

  // Ratchet 45 — PartialSession expiry sweep (hourly).
  let partialSessionSweepRunning = false;
  const partialSessionSweepMeta = {};
  const partialSessionSweepTask = cron.schedule(
    PARTIAL_SESSION_SWEEP_SCHEDULE,
    async () => {
      if (partialSessionSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-expired-partial-sessions — previous run still active');
        return;
      }
      partialSessionSweepRunning = true;
      const finish = recordRun(partialSessionSweepMeta, 'sweep-expired-partial-sessions');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-expired-partial-sessions');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-expired-partial-sessions retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-expired-partial-sessions done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-expired-partial-sessions failed: ${err && err.message}`);
      } finally {
        partialSessionSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-expired-partial-sessions',
    schedule: PARTIAL_SESSION_SWEEP_SCHEDULE,
    task: partialSessionSweepTask,
    meta: partialSessionSweepMeta,
  });

  // Ratchet 45 — daily idle-org detector (06:00 UTC).
  let detectIdleOrgsRunning = false;
  const detectIdleOrgsMeta = {};
  const detectIdleOrgsTask = cron.schedule(
    DETECT_IDLE_ORGS_SCHEDULE,
    async () => {
      if (detectIdleOrgsRunning) {
        logger.warn?.('[system-cron] skip detect-idle-orgs — previous run still active');
        return;
      }
      detectIdleOrgsRunning = true;
      const finish = recordRun(detectIdleOrgsMeta, 'detect-idle-orgs');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./detect-idle-orgs');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] detect-idle-orgs retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] detect-idle-orgs done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] detect-idle-orgs failed: ${err && err.message}`);
      } finally {
        detectIdleOrgsRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'detect-idle-orgs',
    schedule: DETECT_IDLE_ORGS_SCHEDULE,
    task: detectIdleOrgsTask,
    meta: detectIdleOrgsMeta,
  });

  // Ratchet 45 — daily idle-user detector (06:30 UTC).
  let detectIdleUsersRunning = false;
  const detectIdleUsersMeta = {};
  const detectIdleUsersTask = cron.schedule(
    DETECT_IDLE_USERS_SCHEDULE,
    async () => {
      if (detectIdleUsersRunning) {
        logger.warn?.('[system-cron] skip detect-idle-users — previous run still active');
        return;
      }
      detectIdleUsersRunning = true;
      const finish = recordRun(detectIdleUsersMeta, 'detect-idle-users');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./detect-idle-users');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] detect-idle-users retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] detect-idle-users done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] detect-idle-users failed: ${err && err.message}`);
      } finally {
        detectIdleUsersRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'detect-idle-users',
    schedule: DETECT_IDLE_USERS_SCHEDULE,
    task: detectIdleUsersTask,
    meta: detectIdleUsersMeta,
  });

  // Growth gauges — daily «1.000 clientes» KPI refresh (07:30 UTC).
  let growthGaugesRunning = false;
  const growthGaugesMeta = {};
  const growthGaugesTask = cron.schedule(
    GROWTH_GAUGES_SCHEDULE,
    async () => {
      if (growthGaugesRunning) {
        logger.warn?.('[system-cron] skip growth-gauges — previous run still active');
        return;
      }
      growthGaugesRunning = true;
      const finish = recordRun(growthGaugesMeta, 'growth-gauges');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./growth-gauges');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] growth-gauges retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] growth-gauges done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] growth-gauges failed: ${err && err.message}`);
      } finally {
        growthGaugesRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'growth-gauges',
    schedule: GROWTH_GAUGES_SCHEDULE,
    task: growthGaugesTask,
    meta: growthGaugesMeta,
  });

  // Ratchet 45 — SystemSettings drift cleanup (07:00 UTC).
  let staleSystemSettingsRunning = false;
  const staleSystemSettingsMeta = {};
  const staleSystemSettingsTask = cron.schedule(
    STALE_SYSTEM_SETTINGS_SCHEDULE,
    async () => {
      if (staleSystemSettingsRunning) {
        logger.warn?.('[system-cron] skip sweep-stale-system-settings — previous run still active');
        return;
      }
      staleSystemSettingsRunning = true;
      const finish = recordRun(staleSystemSettingsMeta, 'sweep-stale-system-settings');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-stale-system-settings');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-stale-system-settings retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-stale-system-settings done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-stale-system-settings failed: ${err && err.message}`);
      } finally {
        staleSystemSettingsRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-stale-system-settings',
    schedule: STALE_SYSTEM_SETTINGS_SCHEDULE,
    task: staleSystemSettingsTask,
    meta: staleSystemSettingsMeta,
  });

  // Ratchet 45 — sweep audit_archive:YYYY-MM rows past 3-year retention.
  let auditArchiveSweepRunning = false;
  const auditArchiveSweepMeta = {};
  const auditArchiveSweepTask = cron.schedule(
    AUDIT_ARCHIVE_SWEEP_SCHEDULE,
    async () => {
      if (auditArchiveSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-old-audit-archives — previous run still active');
        return;
      }
      auditArchiveSweepRunning = true;
      const finish = recordRun(auditArchiveSweepMeta, 'sweep-old-audit-archives');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-old-audit-archives');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-old-audit-archives retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-old-audit-archives done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-old-audit-archives failed: ${err && err.message}`);
      } finally {
        auditArchiveSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-old-audit-archives',
    schedule: AUDIT_ARCHIVE_SWEEP_SCHEDULE,
    task: auditArchiveSweepTask,
    meta: auditArchiveSweepMeta,
  });

  // Ratchet 44 (cycle 164) — OrgPendingTransfer expiry sweep (07:30 UTC).
  let pendingTransferSweepRunning = false;
  const pendingTransferSweepMeta = {};
  const pendingTransferSweepTask = cron.schedule(
    PENDING_TRANSFER_SWEEP_SCHEDULE,
    async () => {
      if (pendingTransferSweepRunning) {
        logger.warn?.('[system-cron] skip sweep-expired-pending-transfers — previous run still active');
        return;
      }
      pendingTransferSweepRunning = true;
      const finish = recordRun(pendingTransferSweepMeta, 'sweep-expired-pending-transfers');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./sweep-expired-pending-transfers');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] sweep-expired-pending-transfers retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] sweep-expired-pending-transfers done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] sweep-expired-pending-transfers failed: ${err && err.message}`);
      } finally {
        pendingTransferSweepRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'sweep-expired-pending-transfers',
    schedule: PENDING_TRANSFER_SWEEP_SCHEDULE,
    task: pendingTransferSweepTask,
    meta: pendingTransferSweepMeta,
  });

  let researchAlertsRunning = false;
  const researchAlertsMeta = {};
  const researchAlertsTask = cron.schedule(
    RESEARCH_ALERT_SCHEDULE,
    async () => {
      if (researchAlertsRunning) {
        logger.warn?.('[system-cron] skip research-saved-search-alerts — previous run still active');
        return;
      }
      researchAlertsRunning = true;
      const finish = recordRun(researchAlertsMeta, 'research-saved-search-alerts');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./run-research-alerts');
        const result = await job.run({ limit: 10 });
        logger.info?.(`[system-cron] research-saved-search-alerts done: ${compactLogJson(result)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] research-saved-search-alerts failed: ${err && err.message}`);
      } finally {
        researchAlertsRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'research-saved-search-alerts',
    schedule: RESEARCH_ALERT_SCHEDULE,
    task: researchAlertsTask,
    meta: researchAlertsMeta,
  });

  let staleRunWatchdogRunning = false;
  const staleRunWatchdogMeta = {};
  const staleRunWatchdogTask = cron.schedule(
    STALE_RUN_WATCHDOG_SCHEDULE,
    async () => {
      if (staleRunWatchdogRunning) return;
      staleRunWatchdogRunning = true;
      const finish = recordRun(staleRunWatchdogMeta, 'stale-run-watchdog');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./stale-run-watchdog');
        const res = await job.scanStaleRuns({ env: process.env });
        if (res.skipped) logger.info?.(`[system-cron] stale-run-watchdog skipped: ${res.skipped}`);
        else if (res.alerted > 0 || res.notifiedUsers > 0) logger.warn?.(`[system-cron] stale-run-watchdog: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] stale-run-watchdog failed: ${err && err.message}`);
      } finally {
        staleRunWatchdogRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'stale-run-watchdog',
    schedule: STALE_RUN_WATCHDOG_SCHEDULE,
    task: staleRunWatchdogTask,
    meta: staleRunWatchdogMeta,
  });

  let rlhfPhase3Running = false;
  const rlhfPhase3Meta = {};
  const rlhfPhase3Task = cron.schedule(
    RLHF_PHASE3_SCHEDULE,
    async () => {
      if (rlhfPhase3Running) {
        logger.warn?.('[system-cron] skip rlhf-phase3 — previous run still active');
        return;
      }
      rlhfPhase3Running = true;
      const finish = recordRun(rlhfPhase3Meta, 'rlhf-phase3');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./rlhf-phase3');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] rlhf-phase3 retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        // rlhf-phase3 already returns a training summary (summarizeTrainResult);
        // this guard keeps raw weights out even if a result still carries them.
        const logRes = res && res.train && res.train.model && res.train.model.weights && typeof res.train.model.weights === 'object'
          ? {
            ...res,
            train: {
              ...res.train,
              model: {
                ...res.train.model,
                weights: undefined,
                weightsCount: Object.keys(res.train.model.weights).length,
              },
            },
          }
          : res;
        logger.info?.(`[system-cron] rlhf-phase3 done: ${compactLogJson(logRes)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] rlhf-phase3 failed: ${err && err.message}`);
      } finally {
        rlhfPhase3Running = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({
    name: 'rlhf-phase3',
    schedule: RLHF_PHASE3_SCHEDULE,
    task: rlhfPhase3Task,
    meta: rlhfPhase3Meta,
  });

  // Nightly memory consolidation ("dreaming"): merge duplicates, resolve
  // contradictions, re-file topics, leave a reviewable report per user.
  // SIRAGPT_MEMORY_CONSOLIDATION=0 disables; the job itself re-checks the flag.
  let memoryConsolidationRunning = false;
  const memoryConsolidationMeta = {};
  const memoryConsolidationTask = cron.schedule(
    MEMORY_CONSOLIDATION_SCHEDULE,
    async () => {
      if (memoryConsolidationRunning) {
        logger.warn?.('[system-cron] skip memory-consolidation — previous run still active');
        return;
      }
      memoryConsolidationRunning = true;
      const finish = recordRun(memoryConsolidationMeta, 'memory-consolidation');
      let runErr = null;
      try {
        // eslint-disable-next-line global-require
        const job = require('./memory-consolidation');
        const runWithRetry = wrapWithRetry(() => job.run({ logger }), {
          onRetry: ({ attempt, delayMs, reason }) =>
            logger.warn?.(`[system-cron] memory-consolidation retry ${attempt} in ${delayMs}ms (${reason})`),
        });
        const res = await runWithRetry();
        logger.info?.(`[system-cron] memory-consolidation done: ${compactLogJson(res)}`);
      } catch (err) {
        runErr = err;
        logger.error?.(`[system-cron] memory-consolidation failed: ${err && err.message}`);
      } finally {
        memoryConsolidationRunning = false;
        finish(runErr);
      }
    },
    { scheduled: false, timezone: 'UTC' },
  );
  tasks.push({ name: 'memory-consolidation', schedule: MEMORY_CONSOLIDATION_SCHEDULE, task: memoryConsolidationTask, meta: memoryConsolidationMeta });

  for (const t of tasks) {
    try { t.task.start(); } catch (err) {
      logger.error?.(`[system-cron] failed to start ${t.name}: ${err && err.message}`);
    }
  }

  logger.info?.(`[system-cron] started ${tasks.length} job(s)`);
  _state = { enabled: true, tasks };
  return _state;
}

function stop() {
  if (!_state) return;
  for (const t of _state.tasks) {
    try { t.task.stop(); } catch (_) {}
  }
  _state = null;
}

// Track titles we've already alerted on this status() pass so a single
// snapshot doesn't double-fire (the cycle 32 alerting layer also dedups
// by title, but that's a 5-minute window — this avoids duplicate POSTs
// when status() is hit by multiple health probes in the same tick).
const _staleAlertSent = new Map(); // name → lastAlertAt (ms)
const STALE_ALERT_COOLDOWN_MS = 10 * 60 * 1000; // 10 min between re-alerts per job

function _stalenessMultiplier() {
  const v = Number.parseInt(process.env.SYSTEM_CRON_STALE_MULTIPLIER || '3', 10);
  return Number.isFinite(v) && v > 0 ? v : 3;
}

/**
 * Compute the schedule interval in ms from a parsed cron expression by
 * sampling the gap between two consecutive runs starting at `from`.
 * Returns `null` when the gap can't be determined (e.g. malformed expr).
 */
function _scheduleIntervalMs(cronExpr, schedule, from) {
  try {
    const parsed = cronExpr.parseCron(schedule);
    const a = cronExpr.nextRun(parsed, from);
    const b = cronExpr.nextRun(parsed, a);
    if (a instanceof Date && b instanceof Date) {
      const delta = b.getTime() - a.getTime();
      return delta > 0 ? delta : null;
    }
  } catch (_) { /* malformed — caller handles null */ }
  return null;
}

function status() {
  if (!_state) return { enabled: false, tasks: [] };
  // Lazy-require cron-expression so the health probe can compute the
  // next deadline from each task's schedule. Parse failures are swallowed
  // (nextRun = null) so the probe never blocks the health endpoint.
  let cronExpr = null;
  try { cronExpr = require('../utils/cron-expression'); } catch (_) { /* optional */ }
  // Lazy-require alerting (cycle 32) so test envs without the alerting
  // module wired up don't blow up the probe.
  let alerting = null;
  try { alerting = require('../services/alerting'); } catch (_) { /* optional */ }

  const now = new Date();
  const multiplier = _stalenessMultiplier();
  return {
    enabled: true,
    tasks: _state.tasks.map((t) => {
      const meta = t.meta || {};
      let nextRun = null;
      let intervalMs = null;
      if (cronExpr && typeof cronExpr.parseCron === 'function') {
        try {
          const parsed = cronExpr.parseCron(t.schedule);
          const next = cronExpr.nextRun(parsed, now);
          if (next instanceof Date) nextRun = next.toISOString();
        } catch (_) { /* malformed schedule — leave nextRun null */ }
        intervalMs = _scheduleIntervalMs(cronExpr, t.schedule, now);
      }

      // Staleness check — only when we know lastRun *and* can compute
      // the schedule interval. A job that's never run is not "stale",
      // it's just freshly registered.
      let stale = false;
      let staleBy = null;
      if (meta.lastRun && intervalMs) {
        const lastMs = Date.parse(meta.lastRun);
        if (Number.isFinite(lastMs)) {
          const ageMs = now.getTime() - lastMs;
          const threshold = intervalMs * multiplier;
          if (ageMs > threshold) {
            stale = true;
            staleBy = ageMs - threshold;
            // Fire-and-forget alert via cycle 32 alerting. Cooldown
            // suppresses repeats within STALE_ALERT_COOLDOWN_MS.
            if (alerting && typeof alerting.sendAlert === 'function') {
              const last = _staleAlertSent.get(t.name) || 0;
              if (now.getTime() - last >= STALE_ALERT_COOLDOWN_MS) {
                _staleAlertSent.set(t.name, now.getTime());
                try {
                  Promise.resolve(alerting.sendAlert({
                    title: `system_cron_stale:${t.name}`,
                    message: `Cron "${t.name}" lastRun is ${Math.round(ageMs / 60000)}m old `
                      + `(threshold ${Math.round(threshold / 60000)}m = interval × ${multiplier})`,
                    severity: 'error',
                    context: {
                      job: t.name,
                      schedule: t.schedule,
                      lastRun: meta.lastRun,
                      ageMs,
                      intervalMs,
                      thresholdMs: threshold,
                      multiplier,
                    },
                  })).catch(() => { /* never throw from probe */ });
                } catch (_) { /* never throw */ }
              }
            }
          }
        }
      }

      return {
        name: t.name,
        schedule: t.schedule,
        lastRun: meta.lastRun || null,
        lastDuration: typeof meta.lastDuration === 'number' ? meta.lastDuration : null,
        lastStatus: meta.lastStatus || null,
        lastError: meta.lastError || null,
        nextRun,
        intervalMs,
        stale,
        staleBy,
      };
    }),
  };
}

function _resetStaleAlertsForTests() {
  _staleAlertSent.clear();
}

module.exports = { start, stop, status, isEnabled, _resetStaleAlertsForTests };
