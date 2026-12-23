'use strict';

/**
 * permission-manager — interactive permission gate for 'confirm'-tier tools.
 *
 * Flow:
 *   1. The wrapped tool execute calls `requestPermission(...)` BEFORE running.
 *   2. The event stream emits `permission_request` (id + tool + human text).
 *   3. The agent loop is naturally paused: it is awaiting the tool's promise.
 *   4. The user answers via POST /api/agent/permission → `resolvePermission`.
 *      - allow                 → the tool runs.
 *      - always_allow_in_chat  → the tool runs AND the (userId, chatId, tool) tuple is
 *                                allowlisted for the rest of the chat.
 *      - deny                  → the tool does NOT run; the caller feeds a
 *                                permission-denied error back to the model as
 *                                an is_error tool result and the loop
 *                                continues (the model adapts its plan).
 *   5. No answer within the TTL (default 24 h) or an explicitly aborted run
 *      denies the action. Closing the browser does not abort detached chat
 *      execution, so approvals remain actionable from the global inbox.
 *
 * Runtime resolvers remain in memory because they pause a live Promise, while
 * the request and decision are mirrored to AgentApproval. After a restart the
 * durable row remains visible and an approval moves the run to `paused`, ready
 * for an explicit resume from its checkpoint.
 */

const crypto = require('node:crypto');
const { needsProjectReview } = require('../codex/project-action-review');

const PERMISSION_TTL_MS = Math.max(
  10_000,
  Number(process.env.SIRAGPT_AGENT_PERMISSION_TTL_MS) || 24 * 60 * 60 * 1000,
);
const MAX_PENDING = 500; // hard cap: runaway loops must not leak memory
const MAX_CHAT_ALLOWLISTS = 2_000;

const DECISIONS = Object.freeze(['allow', 'always_allow_in_chat', 'deny']);

/** permissionId → { resolve, chatId, userId, toolName, humanDescription, timer, createdAt } */
const pending = new Map();
// Never put project source or a load callback on the enumerable permission
// record passed to auditors, durable storage or pending-list endpoints.
const projectReviews = new WeakMap();
/** [userId,chatId] → Set<toolName> ("always allow in this chat") */
const chatAllowlists = new Map();

// ── Permission decision audit (forensic trail) ──────────────────────
// Injectable sink, default OFF so unit tests stay DB-free. The app
// enables the durable audit at boot via enablePermissionAudit(); every
// decision (allow / deny / always-allow / timeout / abort) then lands in
// the audit log, so "who approved which tool, when" is answerable after
// an incident. Fail-open: a sink error never affects the permission flow.
let auditor = null;

function setPermissionAuditor(fn) {
  auditor = typeof fn === 'function' ? fn : null;
}

function defaultPermissionAuditor(entry, outcome) {
  try {
    // eslint-disable-next-line global-require
    const prisma = require('../../config/database');
    // eslint-disable-next-line global-require
    const { writeAuditLog } = require('../../utils/audit-log');
    const userDriven = outcome && outcome.decision === 'allow' && !outcome.reason;
    Promise.resolve(
      writeAuditLog(prisma, {
        action: 'agent.permission_decision',
        actorType: userDriven ? 'user' : 'system',
        userId: entry.userId || null,
        resource: 'agent_tool',
        resourceId: entry.toolName,
        tags: ['permission', outcome.decision, outcome.scope || outcome.reason || 'once'],
        metadata: {
          chatId: entry.chatId || null,
          tool: entry.toolName,
          decision: outcome.decision,
          scope: outcome.scope || null,
          reason: outcome.reason || null,
          humanDescription: entry.humanDescription || null,
          elapsedMs: entry.createdAt ? Date.now() - entry.createdAt : null,
        },
      }),
    ).catch(() => {});
  } catch (_) {
    // never throw from the audit path
  }
}

function enablePermissionAudit() {
  setPermissionAuditor(defaultPermissionAuditor);
}

/**
 * Tools that ACQUIRE capability — run or install third-party code or
 * playbooks on the user's behalf — never get a chat-wide grant: «Permitir
 * siempre en este chat» on one of them behaves like a single «Permitir», so
 * every later install still shows its own card with its own arguments.
 */
const ACQUISITION_TOOLS = Object.freeze(new Set([
  'host_bash', 'clone_project', 'install_skill', 'save_skill', 'install_sandbox_package',
]));

function isAcquisitionTool(toolName) {
  return ACQUISITION_TOOLS.has(String(toolName || ''));
}

// Only audited read operations can outlive one card. Unknown capabilities,
// MCP calls, execution, writes, account changes and external side effects
// must be authorized individually, even when a legacy client sends "always".
const CHAT_SCOPED_TOOLS = new Set(['web_search', 'web_fetch']);

function canRememberTool(toolName) {
  return CHAT_SCOPED_TOOLS.has(String(toolName || ''));
}

function scopeKey(chatId, userId) {
  return JSON.stringify([userId ? String(userId) : null, String(chatId)]);
}

function isAlwaysAllowed(chatId, toolName, userId = null) {
  if (!chatId) return false;
  if (!canRememberTool(toolName)) return false;
  const set = chatAllowlists.get(scopeKey(chatId, userId));
  return Boolean(set && set.has(String(toolName)));
}

function allowAlwaysInChat(chatId, toolName, userId = null) {
  if (!chatId || !toolName) return;
  if (!canRememberTool(toolName)) return;
  const key = scopeKey(chatId, userId);
  let set = chatAllowlists.get(key);
  if (!set) {
    // FIFO eviction keeps the map bounded across very long uptimes.
    if (chatAllowlists.size >= MAX_CHAT_ALLOWLISTS) {
      const oldest = chatAllowlists.keys().next().value;
      if (oldest !== undefined) chatAllowlists.delete(oldest);
    }
    set = new Set();
    chatAllowlists.set(key, set);
  }
  set.add(String(toolName));
}

// A live approval has already released its one execution when the response
// reaches the caller. Only approvals made while detached can be 'approved'
// awaiting consumption by a resumed checkpoint. The conditional update also
// arbitrates concurrent replies from different worker processes.
async function claimDecision(entry, outcome, live) {
  const { prisma, permissionId, userId, runId } = entry;
  const status = outcome.decision === 'allow' ? 'consumed'
    : outcome.reason === 'timeout' ? 'expired' : 'denied';
  return prisma.$transaction(async tx => {
    const updated = await tx.agentApproval.updateMany({
      where: {
        id: permissionId, userId, status: 'pending',
        ...(live ? { expiresAt: { gt: new Date() } } : {}),
      },
      data: { status, decision: outcome.scope || outcome.reason || outcome.decision, resolvedAt: new Date() },
    });
    if (updated.count !== 1) return false;
    if (runId && tx.coworkRun && outcome.reason !== 'run_cancelled') {
      const run = await tx.coworkRun.updateMany({
        where: { id: runId, userId, status: 'waiting_approval' },
        data: { status: 'running', lastEvent: `Approval ${status} for ${entry.toolName}` },
      });
      if (live && run.count !== 1) throw new Error('run_not_waiting');
    }
    return true;
  });
}

// A Stop is a decision on this one waiting run. Lock its own approval
// first, in the same order as a live allow/deny. Close and roll up the
// run in the same transaction. A socket disconnect never takes this path.
async function persistStoppedApproval(entry) {
  const { permissionId, userId, runId, chatId, prisma } = entry;
  const { finishRun } = require('../cowork/control-plane');
  await prisma.$transaction(async tx => {
    await tx.agentApproval.updateMany({
      where: { id: permissionId, userId, runId, chatId, status: { in: ['pending', 'approved'] } },
      data: { status: 'denied', decision: 'run_cancelled', resolvedAt: new Date() },
    });
    await finishRun(tx, { runId, userId, status: 'cancelled', lastEvent: 'Task cancelled by user' });
  });
}

function settle(permissionId, outcome, claimed = false) {
  const entry = pending.get(permissionId);
  if (!entry) return false;
  pending.delete(permissionId);
  projectReviews.delete(entry);
  clearTimeout(entry.timer);
  if (entry.signal && entry.onAbort) {
    try { entry.signal.removeEventListener('abort', entry.onAbort); } catch (_) { /* noop */ }
  }
  if (auditor) {
    try { auditor(entry, outcome); } catch (_) { /* audit must never break the flow */ }
  }
  if (entry.persisted && !claimed && entry.runId && entry.signal?.aborted && outcome.reason === 'run_cancelled') {
    // The caller must not advance to a tool while the decision is pending.
    // Both updates are conditional on nonterminal state. If the server lost
    // the database reply after COMMIT, retrying once cannot roll up twice.
    void persistStoppedApproval(entry)
      .catch(() => persistStoppedApproval(entry))
      .then(() => entry.resolve(outcome), () => {
        // Deny locally even on rollback. The outer run guard retries closing.
        entry.resolve({ decision: 'deny', reason: 'approval_unavailable' });
      });
    return true;
  }
  if (entry.persisted && !claimed) {
    void claimDecision(entry, outcome, false).catch(() => {});
  }
  try { entry.resolve(outcome); } catch (_) { /* resolver must never throw */ }
  return true;
}

/**
 * Ask the user for permission to run `toolName`. Resolves (never rejects)
 * with `{ decision, reason?, cached? }`.
 *
 * @param {object} opts
 * @param {string|null} opts.chatId
 * @param {string|null} opts.userId   — owner of the stream; the resolve
 *                                      endpoint enforces the same user.
 * @param {string}  opts.toolName
 * @param {string}  opts.humanDescription
 * @param {object}  [opts.args]       — echoed to the UI card (preview).
 * @param {function} opts.onRequest   — emit permission_request to the stream.
 * @param {AbortSignal} [opts.signal] — stream abort → deny immediately.
 * @param {number}  [opts.ttlMs]
 */
async function requestPermission(opts = {}) {
  const {
    chatId = null,
    userId = null,
    toolName,
    humanDescription = '',
    args = undefined,
    onRequest,
    signal = null,
    ttlMs = PERMISSION_TTL_MS,
    prisma = null,
    runId = null,
    workspaceId = null,
  } = opts;
  const durableApproval = Boolean(prisma?.agentApproval && userId && runId);
  const watch = durableApproval ? opts.stopSignal || require('../ai/turn-stop').explicitStopSignal(signal) : signal;
  const stopped = { decision: 'deny', reason: durableApproval ? 'run_cancelled' : 'aborted' };

  if (!toolName) return { decision: 'deny', reason: 'missing_tool_name' };
  if (opts.projectReview && (!needsProjectReview(toolName) || typeof opts.projectReview !== 'function'
    || !userId || !chatId || prisma || !opts.requireFreshApproval)) {
    return { decision: 'deny', reason: 'invalid_project_review' };
  }
  if (watch?.aborted) return stopped;
  const activeOwner = durableApproval ? {
    id: String(runId), userId: String(userId), chatId: chatId ? String(chatId) : null, status: 'running',
  } : null;
  const allowChatScope = Boolean(userId && chatId && canRememberTool(toolName) && !opts.requireFreshApproval);
  if (allowChatScope && isAlwaysAllowed(chatId, toolName, userId)) {
    if (activeOwner) {
      try {
        const active = await prisma.coworkRun.findFirst({ where: activeOwner, select: { id: true } });
        if (!active || watch?.aborted) return { decision: 'deny', reason: 'run_not_active' };
      } catch { return { decision: 'deny', reason: 'approval_unavailable' }; }
    }
    return { decision: 'allow', cached: true };
  }
  if (pending.size >= MAX_PENDING) {
    return { decision: 'deny', reason: 'too_many_pending_permissions' };
  }

  // For harness calls the card only contains a short, redacted preview.
  // Never authorize a different payload sharing the same visible prefix.
  const storedArgs = opts.argsDigest
    ? { preview: args ?? null, digest: opts.argsDigest }
    : args ?? null;
  // After a process restart, a checkpointed run may call the same approved
  // tool again while reconstructing the interrupted step. Consume exactly one
  // matching durable grant; a different argument payload requires a new card.
  if (
    durableApproval
    && typeof prisma.agentApproval.findFirst === 'function'
    && typeof prisma.agentApproval.updateMany === 'function'
  ) {
    try {
      const grant = await prisma.agentApproval.findFirst({
        where: {
          userId: String(userId),
          runId: String(runId),
          chatId: chatId ? String(chatId) : null,
          tool: String(toolName),
          run: { is: activeOwner },
          status: 'approved',
          expiresAt: { gt: new Date() },
        },
        orderBy: { resolvedAt: 'desc' },
      });
      const sameArgs = grant
        && (!grant.expiresAt || grant.expiresAt > new Date())
        && (grant.chatId ?? null) === (chatId ? String(chatId) : null)
        && (opts.argsDigest
          ? grant.args?.digest === opts.argsDigest
          : JSON.stringify(grant.args ?? null) === JSON.stringify(storedArgs));
      if (watch?.aborted) return stopped;
      if (sameArgs) {
        const consumed = await prisma.agentApproval.updateMany({
          where: {
            id: grant.id, status: 'approved', userId: String(userId),
            runId: String(runId), tool: String(toolName), expiresAt: { gt: new Date() },
            chatId: chatId ? String(chatId) : null, run: { is: activeOwner },
          },
          data: { status: 'consumed' },
        });
        if (watch?.aborted) return stopped;
        if (consumed.count === 1) {
          return { decision: 'allow', cached: true, durableGrant: true };
        }
      }
    } catch (_) {
      // A grant lookup failure falls back to a new explicit approval request.
    }
  }

  const permissionId = crypto.randomUUID();
  let persisted = false;
  const boundedTtlMs = Math.min(Math.max(Number(ttlMs) || PERMISSION_TTL_MS, 10), 24 * 60 * 60 * 1000);
  if (prisma?.agentApproval && userId) {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.agentApproval.create({
          data: {
            id: permissionId,
            userId: String(userId),
            chatId: chatId ? String(chatId) : null,
            runId: runId ? String(runId) : null,
            tool: String(toolName),
            args: storedArgs,
            humanDescription: String(humanDescription || '').slice(0, 4000),
            expiresAt: new Date(Date.now() + boundedTtlMs),
          },
        });
        if (runId && tx.coworkRun) {
          const moved = await tx.coworkRun.updateMany({
            where: { id: String(runId), userId: String(userId), ...(chatId ? { chatId: String(chatId) } : {}),
              status: { in: ['queued', 'running'] } },
            data: {
              status: 'waiting_approval',
              lastEvent: `Waiting for approval: ${String(humanDescription || toolName).slice(0, 500)}`,
            },
          });
          if (moved?.count === 0) throw new Error('run_not_active');
        }
      });
      persisted = true;
      try {
        const { notifyRunState } = require('../cowork/notify');
        const run = runId && prisma.coworkRun
          ? await prisma.coworkRun.findUnique({ where: { id: String(runId) } })
          : null;
        if (run && !watch?.aborted) {
          Promise.resolve(notifyRunState(
            prisma,
            run,
            'waiting_approval',
            String(humanDescription || `Approval required for ${toolName}`),
            {
              approvalId: permissionId,
              tool: String(toolName),
            },
          )).catch(() => {});
        }
      } catch (_) { /* notifications are best effort */ }
    } catch {
      return { decision: 'deny', reason: 'approval_unavailable' };
    }
  }
  return new Promise((resolve) => {
    const entry = {
      permissionId,
      allowChatScope,
      persisted,
      resolve,
      chatId: chatId ? String(chatId) : null,
      userId: userId ? String(userId) : null,
      toolName: String(toolName),
      humanDescription: String(humanDescription || ''),
      createdAt: Date.now(),
      prisma,
      runId: runId ? String(runId) : null,
      workspaceId: workspaceId ? String(workspaceId) : null,
      signal: watch,
      onAbort: null,
      timer: setTimeout(() => {
        settle(permissionId, { decision: 'deny', reason: 'timeout' });
      }, boundedTtlMs),
    };
    if (watch) {
      entry.onAbort = () => settle(permissionId, stopped);
      try { watch.addEventListener('abort', entry.onAbort, { once: true }); } catch (_) { /* noop */ }
    }
    if (opts.projectReview) {
      projectReviews.set(entry, { load: opts.projectReview, ready: false, expires: entry.createdAt + boundedTtlMs });
    }
    pending.set(permissionId, entry);
    if (entry.signal?.aborted) {
      settle(permissionId, stopped);
      return;
    }
    if (typeof onRequest === 'function') {
      try {
        onRequest({
          permissionId,
          allowChatScope,
          toolName: entry.toolName,
          humanDescription: entry.humanDescription,
          args,
          expiresInMs: boundedTtlMs,
        });
      } catch (_) { /* the request event must never break the gate */ }
    }
  });
}

function cancelRun(runId, reason = 'run_cancelled') {
  const target = String(runId || '').trim();
  if (!target) return 0;
  let cancelled = 0;
  for (const [permissionId, entry] of pending) {
    if (entry.runId !== target) continue;
    if (settle(permissionId, { decision: 'deny', reason })) cancelled += 1;
  }
  return cancelled;
}

/**
 * Resolve a pending permission (called by POST /api/agent/permission).
 * Enforces that the resolver is the same user who owns the stream.
 */
async function resolveDurablePermission({
  id,
  verdict,
  userId,
  prisma,
}) {
  if (!prisma?.agentApproval || !userId) {
    return { ok: false, status: 404, error: 'permission request not found (answered, expired, or unknown)' };
  }
  const durable = await prisma.agentApproval.findFirst({
    where: { id, userId: String(userId) },
    include: { run: true },
  });
  if (!durable) return { ok: false, status: 404, error: 'permission request not found' };
  if (durable.status !== 'pending') {
    return { ok: false, status: 409, error: `permission is already ${durable.status}` };
  }
  if (durable.expiresAt <= new Date()) {
    await prisma.agentApproval.updateMany({
      where: { id, userId: String(userId), status: 'pending' },
      data: { status: 'expired', decision: 'timeout', resolvedAt: new Date() },
    });
    return { ok: false, status: 410, error: 'permission request expired' };
  }
  const normalized = verdict === 'deny' ? 'denied' : 'approved';
  // A detached approval is consumed by the exact approved call. It cannot
  // create a live chat grant in another process.
  const effective = verdict === 'always_allow_in_chat' ? 'allow' : verdict;
  const stale = new Error('run_not_waiting');
  const claimed = await prisma.$transaction(async (tx) => {
    const updated = await tx.agentApproval.updateMany({
      where: {
        id,
        userId: String(userId),
        status: 'pending',
        expiresAt: { gt: new Date() },
      },
      data: {
        status: normalized,
        decision: effective,
        resolvedAt: new Date(),
      },
    });
    if (updated.count !== 1) return false;
    if (durable.runId) {
      const moved = await tx.coworkRun.updateMany({
        where: {
          id: durable.runId,
          userId: String(userId),
          chatId: durable.chatId ?? null,
          status: 'waiting_approval',
        },
        data: {
          status: verdict === 'deny' ? 'cancelled' : 'paused',
          lastEvent: verdict === 'deny'
            ? `Approval denied for ${durable.tool}`
            : `Approval granted for ${durable.tool}; resume to continue`,
          ...(verdict === 'deny' ? { finishedAt: new Date() } : {}),
        },
      });
      // The run could close after lookup. Roll back the approval in the
      // same transaction rather than leaving an authorisation for replay.
      if (moved.count !== 1) throw stale;
    }
    return true;
  }).catch(error => {
    if (error === stale) return false;
    throw error;
  });
  if (!claimed) {
    return { ok: false, status: 409, error: 'permission is already resolved' };
  }
  return {
    ok: true,
    decision: effective,
    durable: true,
    requiresResume: verdict !== 'deny' && Boolean(durable.runId),
    runId: durable.runId || null,
  };
}

async function readProjectReview({ permissionId, userId, chatId }) {
  const entry = pending.get(permissionId);
  if (!entry || !userId || !chatId || entry.userId !== String(userId) || entry.chatId !== String(chatId)) return null;
  const review = projectReviews.get(entry);
  if (!review || Date.now() >= review.expires || entry.signal?.aborted) return null;
  // Coalesce concurrent mounts but always recheck authorization on a fresh
  // visit. A reply, timeout or Stop while reading invalidates the result.
  review.reading ??= Promise.resolve().then(review.load).catch(() => null).finally(() => { review.reading = null; });
  const edit = await review.reading;
  if (pending.get(permissionId) !== entry || entry.signal?.aborted || Date.now() >= review.expires) return null;
  review.ready = Boolean(edit);
  return edit || null;
}

function resolvePermission({
  permissionId,
  decision,
  userId = null,
  prisma = null,
} = {}) {
  const id = String(permissionId || '').trim();
  const verdict = String(decision || '').trim();
  if (!id) return { ok: false, status: 400, error: 'permissionId is required' };
  if (!DECISIONS.includes(verdict)) {
    return { ok: false, status: 400, error: `decision must be one of: ${DECISIONS.join(', ')}` };
  }
  const entry = pending.get(id);
  if (!entry) {
    if (!prisma?.agentApproval || !userId) {
      return { ok: false, status: 404, error: 'permission request not found (answered, expired, or unknown)' };
    }
    return resolveDurablePermission({
      id,
      verdict,
      userId,
      prisma,
    });
  }
  if (entry.userId && (!userId || String(userId) !== entry.userId)) {
    return { ok: false, status: 403, error: 'permission belongs to another user' };
  }
  const review = projectReviews.get(entry);
  if (verdict !== 'deny' && review && (!review.ready || Date.now() >= review.expires || entry.signal?.aborted)) {
    return { ok: false, status: 409, error: 'project_review_required' };
  }
  const scope = verdict === 'always_allow_in_chat' && entry.allowChatScope ? 'chat' : 'once';
  const outcome = verdict === 'deny'
    ? { decision: 'deny', scope, reason: 'user_denied' } : { decision: 'allow', scope };
  const conflict = { ok: false, status: 409, error: 'permission is no longer pending' };
  const complete = () => {
    if (pending.get(id) !== entry) return conflict;
    if (scope === 'chat') allowAlwaysInChat(entry.chatId, entry.toolName, entry.userId);
    settle(id, outcome, true);
    return { ok: true, decision: scope === 'chat' ? verdict : outcome.decision, scope };
  };
  if (!entry.persisted) return complete();
  if (entry.claiming) return conflict;
  entry.claiming = true;
  return claimDecision(entry, outcome, true).then(claimed => {
    if (claimed) return complete();
    settle(id, { decision: 'deny', reason: 'already_resolved' }, true);
    return conflict;
  }).catch(() => {
    entry.claiming = false;
    return { ok: false, status: 503, error: 'approval unavailable' };
  });
}

async function listPendingDurable(prisma, userId, { limit = 100 } = {}) {
  if (!prisma?.agentApproval || !userId) return [];
  await prisma.agentApproval.updateMany({
    where: { userId: String(userId), status: 'pending', expiresAt: { lte: new Date() } },
    data: { status: 'expired', decision: 'timeout', resolvedAt: new Date() },
  }).catch(() => {});
  const rows = await prisma.agentApproval.findMany({
    where: {
      userId: String(userId), status: 'pending', expiresAt: { gt: new Date() },
      OR: [{ runId: null }, { run: { is: { userId: String(userId), status: 'waiting_approval' } } }],
    },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(Number(limit) || 100, 1), 250),
    select: {
      id: true,
      chatId: true,
      runId: true,
      tool: true,
      args: true,
      humanDescription: true,
      status: true,
      expiresAt: true,
      createdAt: true,
    },
  });
  return rows.map(row => row.args?.digest && Object.hasOwn(row.args, 'preview')
    ? { ...row, args: row.args.preview } : row);
}

function listPending(chatId = null) {
  const out = [];
  for (const [permissionId, entry] of pending) {
    if (chatId && entry.chatId !== String(chatId)) continue;
    out.push({
      permissionId,
      chatId: entry.chatId,
      toolName: entry.toolName,
      humanDescription: entry.humanDescription,
      createdAt: entry.createdAt,
    });
  }
  return out;
}

/** Tests only: wipe all state. */
function resetForTests() {
  for (const id of Array.from(pending.keys())) {
    settle(id, { decision: 'deny', reason: 'reset' });
  }
  pending.clear();
  chatAllowlists.clear();
}

module.exports = {
  DECISIONS,
  PERMISSION_TTL_MS,
  requestPermission,
  resolvePermission,
  readProjectReview,
  listPending,
  listPendingDurable,
  cancelRun,
  isAlwaysAllowed,
  allowAlwaysInChat,
  isAcquisitionTool,
  canRememberTool,
  ACQUISITION_TOOLS,
  resetForTests,
  setPermissionAuditor,
  enablePermissionAudit,
};
