'use strict';

/**
 * chat-tool-policy — authorization chokepoint for the INTERACTIVE agentic chat.
 *
 * Background: the durable task worker routes every tool through
 * tool-authorization-gate (manifest-based). The interactive chat path
 * (agentic-chat-stream → react-agent) historically passed NO gate, so the
 * high-risk host tools (host_bash, host_file, clone_project) ran fail-open for
 * any user with the ai:generate scope. This module is that missing chokepoint.
 *
 * Design goals:
 *   - Allow-by-default for the ~80 low-risk tools (web_search, RAG, visuals,
 *     sessions…) so we don't need a full manifest for every one.
 *   - High-risk tools are governed by deployment policy:
 *       * SIRAGPT_HOST_TOOLS_DISABLED=1             → always denied (kill switch
 *                                                     for untrusted / multi-tenant
 *                                                     deployments)
 *       * SIRAGPT_HOST_TOOLS_REQUIRE_CLEARANCE=a,b  → only those clearances
 *     Default (no env set): allowed — preserves the local single-user / Builder
 *     workflow that relies on host tools.
 *
 * Shape is compatible with react-agent's `ctx.toolGate`:
 *   gate.authorize(toolName, authCtx) -> { ok: true } | { ok: false, reason }
 */

const {
  authorizeComposerTool,
  resolveComposerPermission,
} = require('../composer-permission');

const { requiresReview } = require('../agent-harness/interactive-controls');

const HIGH_RISK_TOOLS = new Set([
  'host_bash',
  'host_file',
  'clone_project',
]);

function isHighRiskTool(name) {
  return HIGH_RISK_TOOLS.has(name);
}

function parseList(raw) {
  return String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isTruthyFlag(value) {
  const v = String(value || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function resolvePolicy(env = process.env) {
  return {
    disabled: isTruthyFlag(env.SIRAGPT_HOST_TOOLS_DISABLED),
    requiredClearances: parseList(env.SIRAGPT_HOST_TOOLS_REQUIRE_CLEARANCE),
  };
}

/**
 * @param {object} [opts]
 * @param {object} [opts.env]      — env source (default process.env)
 * @param {function} [opts.onAudit] — called when a high-risk tool is authorized
 * @param {string} [opts.permission] — composer level (default|read|protected|workspace|full)
 * @param {boolean} [opts.deferProtectedAsk] — when true, a Protegido write
 *   verdict (`needsPermission`) is allowed THROUGH this gate so the agent
 *   harness can pause on its interactive reviewer (permission_request card).
 *   Pass true only when the harness is actually attached; otherwise the write
 *   would run with no reviewer. Default false preserves the deny behavior.
 * @returns {{ authorize: function, policy: object, isHighRiskTool: function }}
 */
function createChatToolGate(opts = {}) {
  const env = opts.env || process.env;
  const onAudit = typeof opts.onAudit === 'function' ? opts.onAudit : null;
  const policy = resolvePolicy(env);
  const gatePermission = opts.permission != null
    ? opts.permission
    : resolveComposerPermission(opts);
  const deferProtectedAsk = opts.deferProtectedAsk === true;

  function authorize(toolName, authCtx = {}, toolArgs) {
    if (typeof toolName !== 'string' || !toolName) {
      return { ok: false, reason: 'invalid_tool_name' };
    }
    const permission = authCtx.permission != null
      ? authCtx.permission
      : (authCtx.toolPermission != null ? authCtx.toolPermission : gatePermission);
    const composer = authorizeComposerTool(permission, toolName, { ...authCtx, toolArgs });
    if (composer.denied) {
      return { ok: false, reason: composer.reason || 'composer_permission_denied' };
    }
    // No live gate means the interactive chat cannot perform operations
    // requiring explicit approval. This also covers a disabled harness.
    if (opts.reviewerAvailable === false && requiresReview(toolName, toolArgs)) {
      return { ok: false, reason: 'approval_unavailable' };
    }
    if (composer.needsPermission && !deferProtectedAsk) {
      return { ok: false, reason: composer.reason || 'composer_permission_denied' };
    }
    // A deferred review must never skip the deployment restrictions below.
    const permitted = composer.needsPermission ? { ok: true, deferredApproval: true } : { ok: true };
    if (!isHighRiskTool(toolName)) return permitted;
    // High-risk tools: apply deployment policy.
    if (policy.disabled) {
      return { ok: false, reason: 'host_tools_disabled' };
    }
    if (policy.requiredClearances.length) {
      const clearance = String(authCtx.clearance || '').toLowerCase();
      if (!policy.requiredClearances.includes(clearance)) {
        return { ok: false, reason: 'insufficient_clearance' };
      }
    }
    if (onAudit) {
      try {
        onAudit({ tool: toolName, userId: authCtx.userId || null, clearance: authCtx.clearance || null });
      } catch { /* audit must never break dispatch */ }
    }
    return permitted;
  }

  return { authorize, policy, isHighRiskTool };
}

module.exports = {
  createChatToolGate,
  isHighRiskTool,
  resolvePolicy,
  HIGH_RISK_TOOLS,
};
