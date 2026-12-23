'use strict';

/**
 * F4 — Per-call output reservations and cumulative stop conditions.
 *
 * Two scopes:
 *   - node: each DAG node carries { maxIterations, maxTokens };
 *   - run:  the whole orchestration has global caps (env-tunable).
 *
 * The planner and specialists share a wrapped client. Check limits before
 * requesting tokens and again before dispatching any proposed action. Input
 * tokens can overrun a reservation. If usage is absent, plan tracking uses
 * an estimate and explicit caller limits stop the turn.
 */

const { reportedTokens } = require('../token-usage');
const { throwIfAborted } = require('../../../utils/abort-signals');

const NODE_BUDGET_DEFAULTS = Object.freeze({ maxIterations: 8, maxTokens: 24_000 });
const NODE_BUDGET_LIMITS = Object.freeze({
  minIterations: 1,
  maxIterations: 15,
  minTokens: 1_000,
  maxTokens: 80_000,
});

const RUN_BUDGET_DEFAULTS = Object.freeze({ maxIterations: 40, maxTokens: 150_000 });

class BudgetExceededError extends Error {
  constructor(scope, kind, { used, max, nodeId = null } = {}) {
    super(`budget exceeded (${scope} ${kind}): ${used}/${max}`);
    this.name = 'BudgetExceededError';
    this.code = 'BUDGET_EXCEEDED';
    this.scope = scope; // 'node' | 'run'
    this.kind = kind; // 'iterations' | 'tokens'
    this.used = used;
    this.max = max;
    this.nodeId = nodeId;
  }
}

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Normalize a node budget from the plan; budgets are REQUIRED by the plan validator. */
function normalizeNodeBudget(raw = {}) {
  return {
    maxIterations: clampInt(
      raw.maxIterations,
      NODE_BUDGET_LIMITS.minIterations,
      NODE_BUDGET_LIMITS.maxIterations,
      NODE_BUDGET_DEFAULTS.maxIterations,
    ),
    maxTokens: clampInt(
      raw.maxTokens,
      NODE_BUDGET_LIMITS.minTokens,
      NODE_BUDGET_LIMITS.maxTokens,
      NODE_BUDGET_DEFAULTS.maxTokens,
    ),
  };
}

function resolveRunBudget({ env = process.env, overrides = {} } = {}) {
  return {
    maxIterations: clampInt(
      overrides.maxIterations ?? env.SIRAGPT_ORCHESTRATOR_MAX_TOTAL_ITERATIONS,
      1,
      200,
      RUN_BUDGET_DEFAULTS.maxIterations,
    ),
    maxTokens: clampInt(
      overrides.maxTokens ?? env.SIRAGPT_ORCHESTRATOR_MAX_TOTAL_TOKENS,
      1_000,
      2_000_000,
      RUN_BUDGET_DEFAULTS.maxTokens,
    ),
  };
}

function createBudgetTracker({ scope, maxIterations, maxTokens, nodeId = null }) {
  let pending = 0;
  const state = {
    scope,
    nodeId,
    maxIterations,
    maxTokens,
    iterationsUsed: 0,
    tokensUsed: 0,
    estimatedResponses: 0,
  };
  return {
    get state() { return { ...state }; },
    get pending() { return pending; },
    get remaining() { return Math.max(0, maxTokens - state.tokensUsed - pending); },
    reserve(tokens) {
      pending += tokens;
      return () => { pending -= tokens; };
    },
    assertWithinTokens(reserved = 0) {
      if (state.tokensUsed + reserved >= state.maxTokens) {
        throw new BudgetExceededError(scope, 'tokens', {
          used: state.tokensUsed + reserved, max: state.maxTokens, nodeId,
        });
      }
    },
    assertCanCall() {
      if (state.iterationsUsed >= state.maxIterations) {
        throw new BudgetExceededError(scope, 'iterations', {
          used: state.iterationsUsed, max: state.maxIterations, nodeId,
        });
      }
      this.assertWithinTokens(pending);
    },
    recordCall() { state.iterationsUsed += 1; },
    recordTokens(n, estimated = false) {
      if (estimated) state.estimatedResponses++;
      const tokens = Number(n);
      if (Number.isFinite(tokens) && tokens > 0) state.tokensUsed += Math.floor(tokens);
    },
  };
}

/** Prefer the provider-reported usage; fall back to a chars/4 estimate. */
function estimateResponseTokens(response) {
  const total = reportedTokens(response?.usage);
  if (total > 0) return total;
  try {
    const msg = response?.choices?.[0]?.message;
    const chars = JSON.stringify(msg || '').length;
    return Math.max(1, Math.ceil(chars / 4));
  } catch (_) {
    return 50;
  }
}

/**
 * Wrap an OpenAI-style client so every chat.completions.create call is
 * charged against ALL the given trackers, and refused (BudgetExceededError)
 * once any of them is exhausted. `onExceeded` fires once per unique
 * scope/kind so the run can trace "Presupuesto agotado".
 */
function wrapClientWithBudgets(client, trackers = [], { onExceeded = () => {}, turnMeter = null } = {}) {
  const notified = new Set();
  const run = trackers.find(t => t.state.scope === 'run') || trackers[0];
  const report = err => {
    if (err?.code !== 'BUDGET_EXCEEDED') return;
    const key = [err.scope, err.kind, err.nodeId || ''].join(':');
    if (notified.has(key)) return;
    notified.add(key);
    try { onExceeded(err); } catch (_) { /* trace only */ }
  };
  async function create(request, options) {
    const releases = [];
    try {
      throwIfAborted(options?.signal);
      for (const tracker of trackers) tracker.assertCanCall();
      // Reserve only output tokens. Input usage is unknown until the
      // provider returns, so check again before a proposed tool can run.
      const key = Object.hasOwn(request, 'max_completion_tokens') ? 'max_completion_tokens' : 'max_tokens';
      let cap = Infinity;
      for (const value of [request.max_tokens, request.max_completion_tokens]) {
        const n = Number(value);
        if (Number.isSafeInteger(n) && n > 0) cap = Math.min(cap, n);
      }
      for (const tracker of trackers) cap = Math.min(cap, tracker.remaining);
      if (turnMeter) cap = turnMeter.limit(cap, run?.pending);
      const payload = Number.isFinite(cap) ? { ...request, [key]: cap } : request;
      if (payload !== request && key === 'max_completion_tokens') delete payload.max_tokens;
      for (const tracker of trackers) {
        releases.push(tracker.reserve(cap));
        tracker.recordCall();
      }
      const response = await client.chat.completions.create(payload, options);
      const actual = reportedTokens(response?.usage);
      const tokens = actual || estimateResponseTokens(response);
      for (const tracker of trackers) tracker.recordTokens(tokens, !actual);
      turnMeter?.charge(response?.usage);
      for (const tracker of trackers) tracker.assertWithinTokens();
      return response;
    } catch (err) {
      report(err);
      throw err;
    } finally {
      for (const release of releases) release();
    }
  }
  return {
    ...(typeof client?.describe === 'function' ? { describe: () => client.describe() } : {}),
    chat: { completions: { create } },
  };
}

module.exports = {
  BudgetExceededError,
  NODE_BUDGET_DEFAULTS,
  NODE_BUDGET_LIMITS,
  RUN_BUDGET_DEFAULTS,
  normalizeNodeBudget,
  resolveRunBudget,
  createBudgetTracker,
  estimateResponseTokens,
  wrapClientWithBudgets,
};
