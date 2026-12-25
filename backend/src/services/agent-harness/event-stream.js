'use strict';

/**
 * event-stream — typed SSE events + durable step records for an agent turn.
 *
 * Emits the Phase-1 agent protocol over the SAME SSE stream the chat already
 * uses (alongside the legacy `{replace}` sentinel and `{content}` chunks,
 * which stay untouched for backward compatibility):
 *
 *   tool_call_start    { id, name, humanDescription, args, permissionTier }
 *   tool_executing     { id, name }
 *   tool_result        { id, name, preview, isError, durationMs }
 *   permission_request { id (=== tool call id), permissionId, name,
 *                        humanDescription, args, expiresInMs }
 *   permission_resolved{ id, permissionId, decision }
 *   agent_done         { steps, toolCalls, durationMs, tokensEstimate,
 *                        costUsdEstimate, stoppedReason, interrupted }
 *
 * Every event carries `blockIndex` (one block per tool call / reasoning
 * burst) and a globally monotonic `seq`, so the client can render
 * deterministically regardless of frame interleaving or reconnects.
 *
 * The same object records every step into `run.steps` (args + result JSON,
 * result capped at 30k chars with an explicit truncation marker) so the
 * route can persist the full trace into `agent_steps` + `messages.
 * agent_metadata` after the assistant message row exists.
 */

const { createHash, randomUUID } = require('node:crypto');
const { BEFORE_DISPATCH } = require('../agents/unconfirmed-action');
const { terminalStatus, stopCode } = require('./trace-values');
const { redactString } = require('../../utils/secret-redactor');
const { redactPayloadDeep } = require('../../utils/log-redaction');
const { needsProjectReview } = require('../codex/project-action-review');
const { toolCallSignature } = require('./call-identity');
const { authorizeComposerTool } = require('../composer-permission');
const { privateLabel, requiresReview, prepareMemoryReview } = require('./interactive-controls');
const { publicBrowserAddress, sanitizeNavigateUrl } = require('../computer/navigate-url');

// The client mirrors an authorized navigation by opening the current desktop.
// An origin is sufficient for that hint. Never retain the query/path in a
// receipt or make the UI load the target a second time.
function displayNavigation(name, args, fallback) {
  if (name !== 'computer_navigate' && name !== 'browser_navigate') return fallback;
  const value = args?.url || args?.href;
  if (typeof value !== 'string') return fallback;
  try {
    const address = publicBrowserAddress(sanitizeNavigateUrl(value));
    return address ? { url: new URL(address).origin } : fallback;
  } catch { return fallback; }
}
const { checkActive, executionSignal, runBoundedTool } = require('./tool-lifetime');

function failedResult(result) {
  return Boolean(result && typeof result === 'object'
    && (result.error || result.isError === true || result.ok === false));
}

const RESULT_PERSIST_MAX_CHARS = Math.max(1_000, Number(process.env.SIRAGPT_AGENT_RESULT_MAX_CHARS) || 30_000);
const RESULT_PREVIEW_MAX_CHARS = 2_000;
const ARGS_PERSIST_MAX_CHARS = 8_000;
// Global default per-tool timeout when a tool declares no timeoutMs. A hung
// tool must never consume the whole run budget. Env-tunable; 0/negative
// disables (unbounded), matching the previous behaviour for opt-out.
const DEFAULT_TOOL_TIMEOUT_MS = (() => {
  const raw = Number(process.env.SIRAGPT_TOOL_TIMEOUT_MS);
  if (Number.isFinite(raw)) return raw > 0 ? raw : Infinity;
  return 120_000; // 2 min — generous for web_fetch / sandbox, still bounded
})();
// Hard cap on the size of a single tool RESULT that flows back into the model
// loop. A tool returning a huge string (a 50MB fetch, a runaway sandbox dump)
// would spike memory and blow the token budget; we truncate only oversized
// STRING payloads (and string fields), never restructure objects the loop
// needs. Marker is explicit — never a silent cut.
const TOOL_RESULT_MAX_CHARS = Math.max(4_000, Number(process.env.SIRAGPT_TOOL_RESULT_MAX_CHARS) || 200_000);

function capString(str) {
  if (typeof str !== 'string' || str.length <= TOOL_RESULT_MAX_CHARS) return str;
  const marker = `…[truncado ${TOOL_RESULT_MAX_CHARS} de ${str.length} chars]`;
  return str.slice(0, Math.max(0, TOOL_RESULT_MAX_CHARS - marker.length)) + marker;
}

// Cap oversized string payloads before the result re-enters the loop. Objects
// keep their shape; only their top-level string fields are clamped.
function capToolResult(result) {
  if (typeof result === 'string') return capString(result);
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    let mutated = null;
    for (const [k, v] of Object.entries(result)) {
      if (typeof v === 'string' && v.length > TOOL_RESULT_MAX_CHARS) {
        if (!mutated) mutated = { ...result };
        mutated[k] = capString(v);
      }
    }
    return mutated || result;
  }
  return result;
}

function safeStringify(value) {
  try {
    const str = JSON.stringify(value);
    return typeof str === 'string' ? str : String(value);
  } catch (_) {
    try { return String(value); } catch (_e) { return '[unserializable]'; }
  }
}

/** Cap a JSON-ish payload at `max` chars, with an EXPLICIT marker (never a silent cut). */
function truncateForRecord(value, max) {
  const str = safeStringify(value);
  if (str.length <= max) return { json: str, truncated: false };
  const marker = `…[truncated ${max} of ${str.length} chars]`;
  return { json: str.slice(0, Math.max(0, max - marker.length)) + marker, truncated: true };
}

function previewOf(value, max = RESULT_PREVIEW_MAX_CHARS) {
  const { json } = truncateForRecord(value, max);
  return json;
}

const { liveErrorCategory } = require('./tool-error-label');

function errorPreviewOf(result) {
  let raw = result;
  if (raw instanceof Error) raw = raw.message || String(raw);
  if (raw && typeof raw === 'object') {
    raw = raw.error != null ? raw.error : raw.message;
    if (raw instanceof Error) raw = raw.message || String(raw);
    if (raw && typeof raw === 'object') {
      raw = raw.message || raw.error || raw.detail || raw.reason || null;
    }
  }
  const code = typeof raw === 'string' ? raw.split(/[:\s]/, 1)[0] : '';
  if (['permission_denied', 'duplicate_tool_call', 'approval_unavailable', 'composer_read_only',
    'private_operation_failed', 'interrupted', 'not_executed'].includes(code)) return code;
  return liveErrorCategory(typeof raw === 'string' ? raw : '');
}

// Web search results travel as a compact, structured summary on tool_result
// so the chat can render «Buscando en la web · N fuentes · 180 ms» with source
// chips instead of a raw JSON preview. Never includes snippets or the query.
function searchSummaryOf(name, result) {
  if (!/(^|_)search$/.test(String(name || ''))) return null;
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch (_) { return null; }
  }
  if (!result || typeof result !== 'object') return null;
  const list = Array.isArray(result.results) ? result.results : null;
  if (!list) return null;
  const sources = [];
  for (const r of list) {
    if (!r || typeof r.url !== 'string' || !/^https?:\/\//i.test(r.url)) continue;
    sources.push({ title: String(r.title || '').slice(0, 160), url: r.url.slice(0, 500) });
    if (sources.length >= 8) break;
  }
  return {
    count: Number.isFinite(result.count) ? result.count : list.length,
    ...(Number.isFinite(result.latencyMs) ? { latencyMs: Math.round(result.latencyMs) } : {}),
    ...(typeof result.provider === 'string' ? { provider: result.provider.slice(0, 40) } : {}),
    cached: Boolean(result.cached),
    sources,
  };
}

function parseArgs(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw) || '{}'); } catch (_) { return {}; }
}

/**
 * Blended USD cost estimate for an agent turn. Provider list prices come
 * from the litellm-gateway manifests ({input, output} per 1M tokens); agent
 * turns are input-heavy (history + tool schemas + observations re-read every
 * step), so the blend weighs input 75/25. Null when the provider has no
 * published rate (Cerebras free tier, unknown providers) — an estimate is
 * only shown when it means something.
 */
function estimateCostUsd(provider, tokensEstimate) {
  const tokens = Number(tokensEstimate);
  if (!Number.isFinite(tokens) || tokens <= 0) return null;
  let manifests;
  try {
    ({ PROVIDER_MANIFESTS: manifests } = require('../ai-product-os/litellm-gateway'));
  } catch (_) { return null; }
  const key = String(provider || '').trim().toLowerCase()
    .replace(/^google gemini$|^gemini$/, 'google')
    .replace(/^x-ai$|^grok$/, 'xai');
  const pricing = manifests && manifests[key] && manifests[key].cost_per_1m_tokens_usd;
  if (!pricing || !Number.isFinite(pricing.input) || !Number.isFinite(pricing.output)) return null;
  const blendedPerM = pricing.input * 0.75 + pricing.output * 0.25;
  return Number(((tokens / 1_000_000) * blendedPerM).toFixed(6));
}

/**
 * @param {object} opts
 * @param {function} opts.write     — async (payload) => void; writes one SSE frame.
 * @param {object}   opts.registry  — harness tool registry (metaFor / tiers).
 * @param {object}   [opts.permission] — permission-manager module (injectable for tests).
 * @param {object}   [opts.ctxInfo] — { chatId, userId } echoed into permission requests.
 *   Pass `composerPermission: 'protected'` to route write-side tools through
 *   the interactive reviewer (see wrapTools).
 * @param {string}   [opts.provider] — provider label for the cost estimate.
 * @param {AbortSignal} [opts.signal]
 */
function createAgentEventStream(opts = {}) {
  const {
    write = async () => {},
    registry,
    permission = null,
    ctxInfo = {},
    provider = null,
    signal = null,
  } = opts;

  let seq = 0;
  let blockIndex = 0;
  let callCounter = 0;
  const startedAt = Date.now();

  /** call id → live state for correlation across start/executing/result. */
  const calls = new Map();
  // A step may mix real executions and locally denied/cache-hit actions.
  // Retain slots until onStepDone so an earlier finished action cannot steal
  // a later action's observation just because they use the same tool name.
  const planned = new Map();
  const lifetime = new AbortController();
  const turnSignal = executionSignal(signal, lifetime.signal);
  // The derived per-tool signal also covers timeouts and stream closure.
  // Keep the original explicit Stop channel for persisted approvals.
  const stopSignal = require('../ai/turn-stop').explicitStopSignal(signal);
  let closed = false;

  const run = {
    traceId: randomUUID(),
    steps: [], // ordered persistence records
    toolCallCount: 0,
    errorCount: 0,
    charCount: 0,
    stoppedReason: null,
    interrupted: false,
  };

  function emit(type, payload) {
    if (closed) return null;
    seq += 1;
    const frame = { type, seq, ...payload };
    try {
      const maybe = write(frame);
      if (maybe && typeof maybe.catch === 'function') maybe.catch(() => {});
    } catch (_) { /* a dead socket must never break the loop */ }
    return frame;
  }

  function startCall(name, argsRaw) {
    callCounter += 1;
    blockIndex += 1;
    const id = `tc_${callCounter}`;
    // Capture a copy before the first asynchronous decision. Keeping a
    // reference would allow a later change to the submitted draft to change
    // the operation the user already saw and approved.
    const args = structuredClone(parseArgs(argsRaw));
    const meta = registry ? registry.metaFor(name, args) : { permissionTier: 'auto', humanDescription: `Usando ${name}` };
    // Only the executor and the approval identity need the complete inputs.
    const privateAction = privateLabel(name);
    const displayArgs = privateAction ? { private: true } : redactPayloadDeep(args);
    const argsRecord = truncateForRecord(displayArgs, ARGS_PERSIST_MAX_CHARS);
    const call = {
      id,
      name,
      blockIndex,
      args,
      argsJson: argsRecord.json,
      humanDescription: privateAction || redactString(meta.humanDescription || `Usando ${name}`),
      permissionTier: requiresReview(name, args) || authorizeComposerTool(ctxInfo.composerPermission, name, { toolArgs: args }).needsPermission
        ? 'confirm' : meta.permissionTier,
      source: meta.source,
      startedAt: Date.now(),
      state: 'planned',
      stepIndex: run.steps.length,
    };
    calls.set(id, call);
    run.steps.push({
      stepIndex: call.stepIndex,
      type: 'tool_call',
      toolName: name,
      blockIndex,
      humanDescription: call.humanDescription,
      args: call.argsJson,
      result: null,
      status: 'running',
      durationMs: null,
      isError: false,
    });
    run.charCount += call.argsJson.length;
    emit('tool_call_start', {
      blockIndex,
      id,
      name,
      humanDescription: call.humanDescription,
      args: previewOf(displayNavigation(name, args, displayArgs), 1_500),
      permissionTier: call.permissionTier,
    });
    return call;
  }

  function recordReasoning() {
    // The marker preserves order and duration accounting without copying a
    // model draft into the durable trace.
    blockIndex += 1;
    run.steps.push({
      stepIndex: run.steps.length,
      type: 'reasoning',
      toolName: null,
      blockIndex,
      humanDescription: null,
      args: null,
      result: null,
      status: 'completed',
      durationMs: null,
      isError: false,
    });
  }

  function auditCall(call, { isError, status, durationMs }) {
    if (!ctxInfo?.prisma?.agentAuditLog || !ctxInfo?.userId || !call?.name) return;
    try {
      const { appendAudit } = require('../cowork/control-plane');
      Promise.resolve(appendAudit(ctxInfo.prisma, {
        userId: ctxInfo.userId,
        workspaceId: ctxInfo.workspaceId || null,
        runId: ctxInfo.coworkRunId || null,
        action: status === 'interrupted' ? 'agent.tool.interrupted' : isError ? 'agent.tool.failed' : 'agent.tool.completed',
        targetType: 'agent_tool',
        targetId: call.name,
        resultSummary: status === 'interrupted' ? 'Tool interrupted' : isError ? 'Tool execution failed' : 'Tool execution completed',
        metadata: {
          status: status || (isError ? 'error' : 'completed'),
          durationMs,
          permissionTier: call.permissionTier || 'auto',
          source: call.source || null,
        },
      })).catch(() => {});
    } catch (_) {
      // Audit is best effort and must never alter tool execution.
    }
  }

  function finishCall(call, { result, isError, status }) {
    if (!call || call.state === 'done') return;
    call.state = 'done';
    call.args = null; // Only the bounded, serialized record survives execution.
    const durationMs = Date.now() - call.startedAt;
    const record = run.steps[call.stepIndex];
    const displayResult = privateLabel(call.name)
      ? (isError ? { error: status === 'denied' ? 'permission_denied' : 'private_operation_failed' }
        : { ok: status !== 'interrupted', private: true })
      : redactPayloadDeep(result);
    const persisted = truncateForRecord(displayResult, RESULT_PERSIST_MAX_CHARS);
    if (record) {
      record.result = persisted.json;
      record.resultTruncated = persisted.truncated;
      record.status = status || (isError ? 'error' : 'completed');
      record.durationMs = durationMs;
      record.isError = Boolean(isError);
    }
    const search = isError || status === 'interrupted' ? null : searchSummaryOf(call.name, displayResult);
    if (record && search) record.search = search;
    run.toolCallCount += 1;
    if (isError) run.errorCount += 1;
    run.charCount += persisted.json.length;
    emit('tool_result', {
      blockIndex: call.blockIndex,
      id: call.id,
      name: call.name,
      preview: isError ? errorPreviewOf(displayResult) : previewOf(displayResult),
      isError: Boolean(isError),
      durationMs,
      ...(status && status !== 'completed' && status !== 'error' ? { status } : {}),
      ...(search ? { search } : {}),
    });
    auditCall(call, { isError: Boolean(isError), status, durationMs });
  }

  /**
   * Adapter for react-agent's onStepStart: registers every planned tool call
   * of the step (emitting tool_call_start with the full args + human text)
   * and records a reasoning marker without the private text.
   */
  function onStepStart(stepRec) {
    if (closed || turnSignal.aborted) return;
    try {
      const actions = Array.isArray(stepRec && stepRec.actions) ? stepRec.actions : [];
      if (stepRec?.thought?.trim?.() && !actions.some(a => privateLabel(a?.tool))) recordReasoning();
      for (const action of actions) {
        const name = action && action.tool;
        if (!name || name === 'finalize') continue;
        const call = startCall(name, action.args);
        const key = toolCallSignature(name, action.args);
        if (!planned.has(key)) planned.set(key, []);
        planned.get(key).push(call);
      }
    } catch (err) {
      try { console.warn('[agent-harness] onStepStart record failed:', err && err.message); } catch (_) {}
      /* observability must never break the loop */
    }
  }

  function claimPlanned(name, args) {
    const queue = planned.get(toolCallSignature(name, args));
    const call = queue?.find(entry => entry.state === 'planned') || startCall(name, args);
    // Reserve before the first async risk or permission check.
    call.state = 'authorizing';
    return call;
  }

  /**
   * Adapter for react-agent's onStepDone: tool calls that never reached
   * execute() (duplicate-cache hits, exhausted tools, invalid args, budget
   * denials) still get their tool_result event + persisted record here, from
   * the observation react-agent fed back to the model.
   */
  function onStepDone(stepRec) {
    if (closed) return;
    try {
      const actions = Array.isArray(stepRec && stepRec.actions) ? stepRec.actions : [];
      for (const action of actions) {
        const name = action && action.tool;
        if (!name || name === 'finalize') continue;
        const key = toolCallSignature(name, action.args);
        const queue = planned.get(key);
        const call = queue?.shift();
        if (!queue?.length) planned.delete(key);
        if (call?.state !== 'planned') continue;
        const denied = ['composer_read_only', 'composer_approval_required', 'composer_workspace_scope',
          'host_tools_disabled', 'insufficient_clearance', 'approval_unavailable'].includes(action.observation?.error);
        finishCall(call, { result: action.observation, isError: failedResult(action.observation),
          ...(denied ? { status: 'denied' } : {}) });
      }
    } catch (err) {
      try { console.warn('[agent-harness] onStepDone record failed:', err && err.message); } catch (_) {}
      /* observability must never break the loop */
    }
  }

  async function authorizeCall(tool, call, meta, ctx, signal) {
    const args = call.args;
    const verdict = authorizeComposerTool(ctxInfo.composerPermission, tool.name, { toolArgs: args });
    if (verdict.denied) throw new Error('permission_denied: ' + verdict.reason);
    const protectedWrite = verdict.needsPermission || requiresReview(tool.name, args);
    let runCtx = ctx;
    // RLCD × Jev tool guard (fase 2b): a call that is not already gated
    // is assessed for irreversible / external effects; above threshold
    // it goes through the same permission gate with a stated reason.
    let jevGuard = null;
    if (meta.permissionTier !== 'confirm' && !protectedWrite && permission) {
      try {
        const guard = require('../rlcd/jev-tool-guard');
        if (guard.shouldAssess(tool.name) && guard.isGuardEnabled()) {
          jevGuard = await guard.assessToolCall({
            toolName: tool.name,
            args,
            userMessage: ctxInfo.userQuery || '',
            toolDescription: tool.description || '',
            chatId: ctxInfo.chatId || null,
            ledger: require('../rlcd').ledger,
          });
          if (jevGuard) emit('tool_risk_assessed', { blockIndex: call.blockIndex, id: call.id, name: tool.name, risk: jevGuard.risk, calibrated: jevGuard.calibrated, confirm: jevGuard.confirm });
        }
      } catch (_) { jevGuard = null; /* fail-open */ }
    }
    const jevConfirm = Boolean(jevGuard && jevGuard.confirm);
    if (meta.permissionTier === 'confirm' || protectedWrite || jevConfirm) {
      checkActive(signal);
      if (typeof permission?.requestPermission !== 'function') {
        throw new Error('permission_denied: la aprobación no está disponible.');
      }
      let permissionId;
      const memory = ['memory_write', 'memory_forget'].includes(tool.name)
        || (tool.name === 'workspace_memory' && args?.action === 'remember');
      if (memory && (!ctxInfo.userId || (ctx?.userId && ctx.userId !== ctxInfo.userId))) {
        throw new Error('permission_denied: cuenta de memoria incorrecta.');
      }
      const review = memory ? await prepareMemoryReview(tool.name, args, ctxInfo.userId) : null;
      if (typeof tool.prepareBrowserReview === 'function' &&
          ['computer_click', 'computer_keypress', 'computer_type'].includes(tool.name)) {
        if (!ctxInfo.userId || !ctxInfo.chatId || (ctx?.userId && ctx.userId !== ctxInfo.userId)
            || (ctx?.chatId && ctx.chatId !== ctxInfo.chatId)) {
          throw new Error('permission_denied: sesión del navegador incorrecta.');
        }
        call.browserReview = await tool.prepareBrowserReview(args, {
          userId: ctxInfo.userId, chatId: ctxInfo.chatId, signal,
        });
      }
      let project = null;
      if (needsProjectReview(tool.name)) {
        if (!ctxInfo.userId || !ctxInfo.chatId || ctx?.userId !== ctxInfo.userId || ctx?.chatId !== ctxInfo.chatId) {
          throw new Error('permission_denied: el proyecto no corresponde a este chat.');
        }
        project = await require('../agents/project-workspace-tools').prepareProjectReview(args, ctx, signal, tool.name);
        if (!project.ok) {
          call.preflightFailure = project;
          return null;
        }
      }
      const browser = call.browserReview;
      const preview = project?.display || redactPayloadDeep(browser?.display || review?.display || args);
      if (browser && JSON.stringify(preview) !== JSON.stringify(browser.display)) {
        throw new Error('permission_denied: los datos privados deben completarse en el navegador.');
      }
      checkActive(signal);
      const outcome = await permission.requestPermission({
        chatId: ctxInfo.chatId || null,
        userId: ctxInfo.userId || null,
        toolName: tool.name,
        requireFreshApproval: Boolean(project) || protectedWrite || jevConfirm,
        humanDescription: jevConfirm && !(meta.permissionTier === 'confirm' || protectedWrite)
          ? `${call.humanDescription} — Jev: ${jevGuard.reasonLabel} (riesgo ${Math.round(jevGuard.calibrated * 100)} %)`
          : call.humanDescription,
        args: previewOf(preview, browser ? 12_500 : project ? 3_200 : 1_500),
        ...(project ? { projectReview: project.load, ttlMs: Math.min(permission.PERMISSION_TTL_MS || 300_000, 300_000) } : {}),
        ...(browser ? { ttlMs: Math.min(permission.PERMISSION_TTL_MS || browser.ttlMs, browser.ttlMs) } : {}),
        argsDigest: createHash('sha256').update(toolCallSignature(tool.name, args)).digest('hex'),
        signal, stopSignal,
        // Private proposals are live-only. A disconnect requires a new
        // review and cannot leave the proposed text in the approvals table.
        prisma: privateLabel(tool.name) ? null : ctxInfo.prisma || null,
        runId: ctxInfo.coworkRunId || null,
        workspaceId: ctxInfo.workspaceId || null,
        onRequest: (req) => {
          permissionId = req.permissionId;
          emit('permission_request', {
            blockIndex: call.blockIndex,
            id: call.id,
            permissionId,
            allowChatScope: req.allowChatScope === true,
            name: tool.name,
            humanDescription: req.humanDescription,
            args: req.args,
            expiresInMs: req.expiresInMs,
          });
        },
      });
      checkActive(signal);
      emit('permission_resolved', {
        blockIndex: call.blockIndex,
        id: call.id,
        ...(permissionId ? { permissionId } : {}),
        decision: outcome.decision,
        ...(outcome.scope ? { scope: outcome.scope } : {}),
        ...(outcome.cached ? { cached: true } : {}),
      });
      if (jevGuard && !outcome.cached) {
        try { require('../rlcd/jev-tool-guard').recordGuardOutcome(jevGuard, outcome.decision, require('../rlcd').ledger); } catch (_) { /* advisory */ }
      }
      if (outcome.decision !== 'allow') {
        const reason = outcome.reason === 'timeout'
          ? 'permission_denied: the user did not answer the permission request in time'
          : 'permission_denied: the user denied permission for this tool call';
        throw new Error(`${reason}. Do not retry this exact call; adapt the plan or ask the user in your final answer.`);
      }
      // The user approved this call: propagate into the inner execute
      // so composer-aware tools (computer_write_file, …) don't re-deny
      // it on their own gate. Scoped to this call only — never mutate
      // the shared turn ctx.
      if (project?.arguments) call.args = project.arguments();
      runCtx = { ...ctx, approved: true, approvalGranted: true,
        ...(browser ? { browserReviewToken: browser.token } : {}),
        ...(project ? { codingWorkspace: { ...ctx.codingWorkspace, projectId: project.display.projectId } } : {}),
        ...(project && !project.arguments ? { reviewedProjectEdit: project.display } : {}),
        ...(review?.reviewedRemoval ? { reviewedRemoval: review.reviewedRemoval } : {}) };
    }
    return runCtx;
  }

  function wrapTools(tools) {
    return (tools || []).map((tool) => {
      if (!tool || typeof tool.execute !== 'function' || tool.name === 'finalize') return tool;
      return {
        ...tool,
        ...(registry?.tierFor?.(tool.name) === 'confirm' ? { permissionTier: 'confirm' } : {}),
        execute: async (args, ctx, readSignal) => {
          const active = executionSignal(turnSignal, ctx?.signal, readSignal);
          checkActive(active);
          const call = claimPlanned(tool.name, args);
          try {
            const meta = registry ? registry.metaFor(tool.name, args) : { permissionTier: 'auto' };
            // A normal read starts synchronously. A gated write checks
            // cancellation again after the asynchronous permission decision.
            const guarded = call.permissionTier === 'confirm' || ctxInfo.composerPermission || permission;
            const runCtx = guarded ? await authorizeCall(tool, call, meta, ctx, active) : ctx;
            checkActive(active);
            if (call.preflightFailure) {
              finishCall(call, { result: call.preflightFailure, isError: true, status: 'error' });
              return { ...call.preflightFailure, [BEFORE_DISPATCH]: true };
            }
            call.state = 'executing';
            emit('tool_executing', { blockIndex: call.blockIndex, id: call.id, name: tool.name });
            const result = await runBoundedTool({
              tool, args: call.args, ctx: runCtx, signal: active,
              timeoutMs: Number(tool.timeoutMs) > 0 ? Number(tool.timeoutMs) : DEFAULT_TOOL_TIMEOUT_MS,
            });
            const capped = capToolResult(result);
            finishCall(call, active.aborted
              ? { result: { error: 'interrupted' }, isError: false, status: 'interrupted' }
              : { result: capped, isError: failedResult(capped) });
            return capped;
          } catch (err) {
            const interrupted = active.aborted;
            const status = interrupted ? 'interrupted' : call.state === 'authorizing' ? 'denied' : 'error';
            finishCall(call, {
              result: { error: interrupted ? 'interrupted' : err?.message || String(err) },
              isError: !interrupted, status,
            });
            if (status === 'denied') {
              // A refused call cannot trigger a substitute
              // tool, regardless of the localized reason returned by policy.
              const refusal = new Error(err?.message || 'permission_denied', { cause: err });
              if (err?.name) refusal.name = err.name;
              refusal.allowFallback = false;
              refusal[BEFORE_DISPATCH] = true;
              if (err?.code) refusal.code = err.code;
              throw refusal;
            }
            throw err;
          } finally {
            if (call.browserReview) {
              await call.browserReview.dispose();
              delete call.browserReview;
            }
          }
        },
      };
    });
  }

  /**
   * Stop the run: settle dangling calls, emit agent_done, return the
   * persistence-ready record. With `announce: false` close() emits agent_done
   * later: this answer was discarded and another one is being written.
   */
  function finish({ stoppedReason = null, interrupted = false, finalAnswer = '', announce = true } = {}) {
    if (closed || lifetime.signal.aborted) return run;
    lifetime.abort();
    planned.clear();
    for (const call of calls.values()) {
      if (call.state !== 'done') {
        finishCall(call, {
          result: { error: interrupted ? 'interrupted' : 'not_executed' },
          isError: !interrupted,
          status: 'interrupted',
        });
      }
    }
    run.stoppedReason = stoppedReason;
    run.interrupted = Boolean(interrupted);
    run.durationMs = Date.now() - startedAt;
    run.charCount += String(finalAnswer || '').length;
    // chars/4 is the repo-standard dependency-free token over-estimate.
    run.tokensEstimate = Math.ceil(run.charCount / 4);
    run.costUsdEstimate = estimateCostUsd(provider, run.tokensEstimate);
    calls.clear();
    if (announce) close();
    return run;
  }

  /** The last word about the run, once. `answered`: another answer replaced its own. */
  function close({ answered = false } = {}) {
    if (closed) return;
    if (answered) run.stoppedReason = 'completed';
    emit('agent_done', {
      blockIndex,
      steps: run.steps.length,
      toolCalls: run.toolCallCount,
      errors: run.errorCount,
      durationMs: run.durationMs,
      tokensEstimate: run.tokensEstimate,
      costUsdEstimate: run.costUsdEstimate,
      stoppedReason: stopCode(run.stoppedReason),
      status: terminalStatus(run),
      interrupted: run.interrupted,
    });
    closed = true;
  }

  return {
    emit,
    onStepStart,
    onStepDone,
    wrapTools,
    finish,
    close,
    get run() { return run; },
  };
}

module.exports = {
  searchSummaryOf,
  createAgentEventStream,
  truncateForRecord,
  estimateCostUsd,
  RESULT_PERSIST_MAX_CHARS,
};
