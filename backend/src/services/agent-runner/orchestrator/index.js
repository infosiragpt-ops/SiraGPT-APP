'use strict';

/**
 * F4 — Hierarchical orchestrator on top of AgentRunner.
 *
 * A director/planner decomposes a genuinely MULTI-STEP goal into a small DAG
 * of subtasks and delegates each node to a specialized sub-agent. Every
 * sub-agent IS a full AgentRunner loop (`runAgentRunner`) with a role
 * system-prompt suffix and the existing tools — no parallel agent stack.
 *
 * Contract (same as a single runner turn):
 *   - verified artifacts, or an honest Spanish failure reason
 *     (plan_failed / budget_exceeded / llm_402 / no_output / exception);
 *   - a claimed turn NEVER falls through to the generic document pipeline;
 *   - the caller's AbortSignal cancels the planner AND every in-flight
 *     sub-agent (no leaked loops, no success claim for a partial run);
 *   - `steer(runId, message, { userId, chatId })` injects a mid-run user note and replans the
 *     REMAINING nodes only — completed nodes are never restarted.
 *
 * Kill switch: SIRAGPT_AGENT_ORCHESTRATOR (1=on, 0=off; unset = ON in
 * production, OFF under NODE_ENV=test so suites opt in explicitly).
 */

const { randomUUID } = require('node:crypto');
const { declinesWebSearch } = require('../../computer/web-search-directive');
const { composeAbortSignals, throwIfAborted } = require('../../../utils/abort-signals');
const { resolveMaxRuntimeMs } = require('../../doc-agent');
const { isLlmCreditError } = require('../loop');
const { logProviderFailure } = require('../provider-failure-diagnostics');
const { MAX_UPLOAD_NAME, sanitizeUploadRelativePath, persistOutputs } = require('../artifacts');
const { createTurnMeter } = require('../engine-control');
const { turnStop } = require('../token-usage');
const { createExecutionLimits, serializableOptions, ExecutionLimit } = require('../execution-limits');
const { TERMINAL_TOOL_FAILURES } = require('../terminal-outcome');
const { progressObserver } = require('../progress-observer');
const { withholdCompletion, persistenceOutcome, rememberDelivery } = require('../delivery-confirmation');
const { prepareTurnSources, inputFailure } = require('../turn-sources');
const { createBlackboard, MAX_TEXT_CHARS } = require('./blackboard');
const { rolePrompt, roleLabel, HIGH_STAKES_ROLES, CREATION_BUDGET_ROLES } = require('./roles');
const {
  createBudgetTracker,
  wrapClientWithBudgets,
  resolveRunBudget,
} = require('./budget');
const {
  PlanValidationError,
  validatePlan,
  ensureVerifier,
  topoOrder,
  defaultPlanner,
  resolveMaxNodes,
} = require('./planner');

// Lazy: ../index requires this module inside executeAgentRunnerTurn, so a
// top-level require here would create a cycle with half-built exports.
function runnerModule() {
  return require('../index'); // eslint-disable-line global-require
}

/* ── Kill switch ─────────────────────────────────────────────────────────── */

function orchestratorEnabled(env = process.env) {
  const raw = String(env.SIRAGPT_AGENT_ORCHESTRATOR || '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  // Default ON in production paths; OFF under test so suites opt in.
  return env.NODE_ENV !== 'test';
}

/* ── shouldOrchestrate: only genuinely multi-step goals ──────────────────── */

// A role "signal" needs an ACTION for that specialty, not a topic mention —
// "crea una ppt sobre python" is one document task, not document+code.
const RESEARCH_SIGNAL = /\b(investiga(?:r|me|lo)?|research|averigua|indaga|recopila\s+informaci[oó]n|revisa\s+la\s+literatura|estado\s+del\s+arte)\b/i;
const CODER_SIGNAL = /\b(script|c[oó]digo\s+(?:python|en\s+\w+|que)|programa\s+(?:en|un|una)\s|implementa\b|automatiza\b)/i;
const DATA_SIGNAL = /\b(analiza(?:r)?|procesa(?:r)?|calcula(?:r)?|cruza(?:r)?|limpia(?:r)?)\b[\s\S]{0,80}?\b(datos|data|cifras|csv|excel|xlsx|hoja\s+de\s+c[aá]lculo|estad[ií]sticas|m[eé]tricas|ventas|n[uú]meros)\b/i;
const DOC_ALT_SIGNAL = /\b(redacta(?:r)?|documenta(?:r)?|resume|escribe)\b[\s\S]{0,60}?\b(informe|reporte|documento|resumen|word|docx|conclusiones|entregable|presentaci[oó]n|ppt)\b/i;

// Multi-step connectives: an explicit sequence, or a second imperative after
// "y" ("analiza los datos Y GENERA un informe").
const SEQUENCE_SIGNAL = /\b(y\s+(?:luego|despu[eé]s|entonces)\b|luego\b|despu[eé]s\b|a\s+continuaci[oó]n\b|primero\b|then\b|con\s+(?:los|esos|sus)\s+(?:resultados|hallazgos|datos)\b|en\s+base\s+a\s+(?:eso|los\s+resultados)\b|a\s+partir\s+de\s+(?:eso|los\s+resultados|ah[ií])\b)/i;
const SECOND_IMPERATIVE_SIGNAL = /\by\b\s+(?:me\s+)?(?:crea|cr[eé]ame|genera|redacta|documenta|escribe|arma|haz(?:me)?|prepara|produce|elabora|construye|dise[nñ]a|verifica|valida|resume)\b/i;

/**
 * True ONLY for goals that need several distinct specialists in sequence
 * (research then write, code then verify, analyze data then document).
 * Simple "crea una ppt rosada" / style follow-ups stay on the single
 * AgentRunner path.
 */
function shouldOrchestrate(text, _ctx = {}) {
  const t = String(text || '').trim();
  if (!t) return false;
  // A new or revised SAV/XLSX pair must be cross-checked and saved as
  // one unit. Keep its single-turn validation and rollback boundary.
  const { isCreateDocumentRequest, requestsSavExcelDelivery } = runnerModule();
  if (requestsSavExcelDelivery(t)) return false;
  const roles = new Set();
  if (RESEARCH_SIGNAL.test(t)) roles.add('researcher');
  if (CODER_SIGNAL.test(t)) roles.add('coder');
  if (DATA_SIGNAL.test(t)) roles.add('data_analyst');
  if (isCreateDocumentRequest(t) || DOC_ALT_SIGNAL.test(t)) {
    roles.add('document_editor');
  }
  if (roles.size < 2) return false;
  return SEQUENCE_SIGNAL.test(t) || SECOND_IMPERATIVE_SIGNAL.test(t);
}

/** F7.3 hook — CU-loop, not an F4 DAG. Planner wiring stays untouched. */
function shouldRunComputerLoop(text, ctx) {
  try {
    return require('./computer-operator').shouldUseComputerOperator(text, ctx);
  } catch (_) {
    return false;
  }
}

/* ── Steering: live-run registry ─────────────────────────────────────────── */

const ACTIVE_RUNS = new Map();
const MAX_STEERING_NOTES = 8;
const MAX_STEERING_CHARS = 6_000;

// Scope comes from the authenticated caller. Unscoped, in-process runs
// remain usable for local workflows and cannot address an owned run.
function registryKey(runId, scope) {
  if (!runId || typeof runId !== 'string') return null;
  const user = scope?.userId ?? null;
  const chat = scope?.chatId ?? null;
  if ([user, chat].some(value => value !== null && typeof value !== 'string' && !Number.isSafeInteger(value))) return null;
  return JSON.stringify([user, chat, runId]);
}

function activeHandle(runId, scope) {
  const handle = ACTIVE_RUNS.get(registryKey(runId, scope));
  return handle && !handle.signal.aborted && !handle.expired() ? handle : null;
}

/** Only unfinished nodes can be redirected. Duplicate queued notes coalesce. */
function steer(runId, message, scope) {
  const handle = activeHandle(runId, scope);
  if (!handle?.accepting || typeof message !== 'string' || message.length > MAX_TEXT_CHARS) return false;
  const note = message.trim();
  if (!note) return false;
  if (handle.steeringQueue.includes(note)) return true;
  if (handle.count >= MAX_STEERING_NOTES || handle.chars + note.length > MAX_STEERING_CHARS) return false;
  handle.steeringQueue.push(note);
  handle.count++;
  handle.chars += note.length;
  return true;
}

function isOrchestratorRunActive(runId, scope) {
  return Boolean(activeHandle(runId, scope));
}

/* ── Node instruction (blackboard → sub-agent) ───────────────────────────── */

function buildNodeInstruction({ node, blackboard, originalGoal, staged }) {
  const parts = [
    `OBJETIVO GLOBAL DEL USUARIO:\n${originalGoal}`,
    `TU SUBTAREA (rol: ${node.role}):\n${node.goal}`,
  ];
  const upstream = blackboard.upstreamContext(node.dependsOn, staged);
  if (upstream) {
    parts.push(`RESULTADOS DE NODOS PREVIOS (tu materia prima):\n${upstream}`);
  }
  const steering = blackboard.steering;
  if (steering.length) {
    parts.push(`INSTRUCCIONES ADICIONALES DEL USUARIO DURANTE LA EJECUCIÓN (obedécelas):\n${steering.map((s) => `- ${s}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

function stagedName(file, index) {
  return sanitizeUploadRelativePath(file?.relativePath, file?.name, index);
}

// Downstream paths must match the actual uploads after sanitization.
// Original names and bytes stay unchanged. A root file also cannot shadow
// the directory containing another selected document.
function stageDependencies(files, dependsOn, blackboard) {
  const nodeFiles = [...files];
  const staged = new Map();
  const occupied = new Set(files.map(stagedName).map(name => name.split('/')[0].toLowerCase()));
  for (const id of dependsOn) {
    const names = [];
    staged.set(id, names);
    for (const out of blackboard.read(id)?.outputs || []) {
      if (!out || out.valid === false || !Buffer.isBuffer(out.buffer) || !out.buffer.length) continue;
      const base = stagedName({ name: out.name }, nodeFiles.length);
      let name = base;
      for (let n = 2; occupied.has(name.toLowerCase()); n++) {
        const prefix = 'resultado-' + n + '-';
        // Keep the extension when a long name needs a prefix.
        name = prefix + base.slice(-(MAX_UPLOAD_NAME - prefix.length));
      }
      occupied.add(name.toLowerCase());
      names.push(name);
      nodeFiles.push({ name, buffer: out.buffer });
    }
  }
  return { nodeFiles, staged };
}

/* ── Core run ────────────────────────────────────────────────────────────── */

function makeRunId() {
  return 'orc_' + randomUUID();
}

function nodeSummary(node, result) {
  return {
    id: node.id,
    role: node.role,
    goal: node.goal,
    status: result?.status || 'pending',
    stoppedReason: result?.reason || null,
    finalText: result?.finalText || '',
    outputNames: (result?.outputs || []).map((o) => o.name),
    ...(result?.evidence ? { evidence: result.evidence, reviewPending: result.reviewPending } : {}),
    iterations: result?.iterations || 0,
  };
}

/**
 * Run the full orchestration. Throws ONLY on abort; every other failure is
 * returned as `{ stoppedReason, errorMessage, outputs: [] }` so callers can
 * surface the honest Spanish error without a try/catch dance.
 */
async function runOrchestrator({
  files = [],
  instruction,
  disableWebSearch = false,
  conversationContext = null,
  standaloneDocument = false,
  memoryStore = null,
  model,
  pickedModel = null,
  client,
  onEvent = () => {},
  driver,
  signal,
  chatId = null,
  userId = null,
  runId = null,
  plannerFn = null,
  maxNodes = null,
  runBudget: runBudgetOverrides = null,
  tokenBudget = null,
  creditCeiling = null,
  startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold, repairMaxAttempts,
  systemAppend = '',
  env = process.env,
} = {}) {
  const task = String(instruction || '').trim();
  if (!task) throw new Error('runOrchestrator: instruction is required');
  const runner = runnerModule();
  const resolvedModel = model || runner.defaultModel();
  const id = runId ?? makeRunId();
  const key = registryKey(id, { userId, chatId });
  if (!key) throw new TypeError('Invalid orchestration scope');

  const abortScope = composeAbortSignals([signal]);
  const controls = serializableOptions({ startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold });
  const limits = createExecutionLimits({
    ...controls,
    turnWallMs: resolveMaxRuntimeMs(env.SIRAGPT_ORCHESTRATOR_MAX_RUNTIME_MS || env.SIRAGPT_AGENT_RUNNER_MAX_RUNTIME_MS),
  });

  // Exactly ONE 'cancelled' trace per aborted orchestration, no matter which
  // layer (planner, sub-agent loop, sandbox) sees the abort first.
  const notify = progressObserver(onEvent);
  let cancelledSeen = false, closed = false;
  const emit = (ev) => {
    if (closed || !ev || typeof ev !== 'object') return;
    if (ev.type === 'cancelled') {
      if (cancelledSeen || (!signal?.aborted && limits.expired())) return;
      cancelledSeen = true;
    }
    notify(ev);
  };

  const handle = {
    signal: abortScope.signal, expired: () => limits.expired(),
    accepting: true, steeringQueue: [], count: 0, chars: 0,
  };

  const results = new Map(); // nodeId -> node result
  const completedOrder = []; // [{ id, role }]
  const blackboard = createBlackboard();
  const noWeb = disableWebSearch === true || declinesWebSearch(task);
  const webDeclined = () => noWeb || blackboard.steering.some(declinesWebSearch);
  const allSteps = [];
  const turnMeter = createTurnMeter(tokenBudget, creditCeiling);
  const runTracker = createBudgetTracker({ scope: 'run', ...resolveRunBudget({ env, overrides: runBudgetOverrides || {} }) });
  const emitBudgetExceeded = (err) => emit({
    type: 'budget_exceeded',
    runId: id,
    scope: err.scope,
    kind: err.kind,
    node: err.nodeId || undefined,
    preview: `${err.scope === 'run' ? 'presupuesto global' : `presupuesto del nodo ${err.nodeId || ''}`} agotado (${err.kind}: ${err.used}/${err.max})`,
  });

  const failure = (reason, errorMessage) => ({
    ok: false,
    orchestrated: true,
    runId: id,
    finalText: '',
    outputs: [],
    steps: allSteps,
    iterations: runTracker.state.iterationsUsed,
    tokensUsed: runTracker.state.tokensUsed,
    estimatedResponses: runTracker.state.estimatedResponses,
    stoppedReason: reason,
    errorMessage: errorMessage || null,
    driver: driver || null,
    model: resolvedModel,
    nodes: [...results.entries()].map(([nodeId, r]) => ({ id: nodeId, ...r.public })),
  });

  try {
    throwIfAborted(abortScope.signal);
    if (limits.expired()) throw new ExecutionLimit(limits.expired());
    if (ACTIVE_RUNS.has(key)) return failure('orchestration_conflict');
    ACTIVE_RUNS.set(key, handle);
    let llm = client || null;
    if (!llm) {
      // Use the same selected model throughout planning and execution.
      const { createRunnerLlmClient } = require('../index'); // eslint-disable-line global-require
      llm = createRunnerLlmClient({ pickedModel });
    }
    const plannerClient = wrapClientWithBudgets(llm, [runTracker], { onExceeded: emitBudgetExceeded, turnMeter });
    const planner = plannerFn || defaultPlanner;
    const nodeCap = resolveMaxNodes(env, maxNodes);
    const fileNames = files.map(stagedName);

    emit({ type: 'orchestrator_start', runId: id, tool: 'orchestrator' });
    emit({ type: 'plan_start', runId: id, tool: 'orchestrator', preview: task.slice(0, 160) });

    const callPlanner = async (phase, extras = {}) => {
      throwIfAborted(abortScope.signal);
      // A correction changes the remaining work. It cannot reset the
      // original cap or silently send any completed specialist back to work.
      const slots = nodeCap - completedOrder.length;
      if (slots <= 0) throw new PlanValidationError('no quedan tareas disponibles en el plan');
      const raw = await limits.run(abortScope.signal, plannerSignal => planner({
        phase,
        webAvailable: !webDeclined() && runner.researcherCanSearch(),
        instruction: task,
        conversationContext,
        fileNames,
        client: plannerClient,
        model: resolvedModel,
        signal: plannerSignal,
        maxNodes: slots,
        ...extras,
      }));
      throwIfAborted(abortScope.signal);
      const completedIds = blackboard.completedIds();
      let plan = validatePlan(raw, { maxNodes: slots, completedIds });
      const lastReview = completedOrder.findLastIndex(n => n.role === 'verifier');
      const pendingReview = completedOrder.slice(lastReview + 1)
        .filter(n => HIGH_STAKES_ROLES.has(n.role) && blackboard.read(n.id)?.outputs?.length).map(n => n.id);
      plan = ensureVerifier(plan, { completedIds, pendingReview });
      return topoOrder(plan.nodes, { externalIds: completedIds });
    };

    let remaining;
    try {
      remaining = await callPlanner('initial', { completed: [], remaining: [], steering: [] });
    } catch (err) {
      throwIfAborted(abortScope.signal);
      if (err instanceof ExecutionLimit) throw err;
      if (err?.code === 'BUDGET_EXCEEDED') return failure('budget_exceeded', err.message);
      if (turnStop(err?.code)) return failure(err.code, err.message);
      if (err?.code === 'E_PROVIDER') {
        logProviderFailure(err, 0);
        return failure('E_PROVIDER', err.message);
      }
      if (isLlmCreditError(err)) return failure('llm_402', err?.message || String(err));
      return failure('plan_failed', err?.message || String(err));
    }
    emit({
      type: 'plan_ready',
      runId: id,
      tool: 'orchestrator',
      nodes: remaining.map((n) => ({ id: n.id, role: n.role, dependsOn: n.dependsOn })),
      preview: remaining.map((n) => `${n.id}:${n.role}`).join(' → '),
    });

    while (remaining.length) {
      throwIfAborted(abortScope.signal);

      // Steering: replan the REMAINING nodes only; completed nodes stand.
      while (handle.steeringQueue.length) {
        const notes = handle.steeringQueue.splice(0, handle.steeringQueue.length);
        for (const note of notes) blackboard.addSteering(note);
        emit({ type: 'steered', runId: id, tool: 'orchestrator', preview: notes.join(' | ').slice(0, 200) });
        emit({ type: 'replanning', runId: id, tool: 'orchestrator' });
        const completed = completedOrder.map(({ id: nodeId, role }) => {
          const entry = blackboard.read(nodeId);
          return { id: nodeId, role, goal: entry?.goal || '', summary: entry?.finalText || '' };
        });
        try {
          remaining = await callPlanner('replan', {
            completed,
            remaining: remaining.map((n) => ({ id: n.id, role: n.role, goal: n.goal, dependsOn: n.dependsOn })),
            steering: blackboard.steering,
          });
        } catch (err) {
          throwIfAborted(abortScope.signal);
          if (err instanceof ExecutionLimit) throw err;
          if (err?.code === 'BUDGET_EXCEEDED') return failure('budget_exceeded', err.message);
          if (turnStop(err?.code)) return failure(err.code, err.message);
          if (err?.code === 'E_PROVIDER') {
            logProviderFailure(err, completedOrder.length);
            return failure('E_PROVIDER', err.message);
          }
          if (isLlmCreditError(err)) return failure('llm_402', err?.message || String(err));
          return failure('plan_failed', `replan inválido: ${err?.message || String(err)}`);
        }
        emit({
          type: 'plan_ready',
          runId: id,
          tool: 'orchestrator',
          replanned: true,
          nodes: remaining.map((n) => ({ id: n.id, role: n.role, dependsOn: n.dependsOn })),
          preview: remaining.map((n) => `${n.id}:${n.role}`).join(' → '),
        });
        if (!remaining.length) break;
      }

      if (!remaining.length) break;
      const node = remaining.shift();
      handle.accepting = remaining.length > 0 && completedOrder.length + 1 < nodeCap;
      emit({
        type: 'node_start',
        runId: id,
        tool: node.role,
        node: node.id,
        role: node.role,
        preview: `${roleLabel(node.role)}: ${node.goal.slice(0, 140)}`,
      });

      const nodeTracker = createBudgetTracker({ scope: 'node', nodeId: node.id, ...node.budget });
      const nodeClient = wrapClientWithBudgets(llm, [runTracker, nodeTracker], { onExceeded: emitBudgetExceeded, turnMeter });
      const { nodeFiles, staged } = stageDependencies(files, node.dependsOn, blackboard);

      let nodeResult;
      try {
        const run = await limits.run(abortScope.signal, childSignal => runner.runAgentRunner({
          ...controls,
          sharedToolLimits: limits,
          repairMaxAttempts,
          files: nodeFiles,
          instruction: buildNodeInstruction({ node, blackboard, originalGoal: task, staged }),
          webDeclinedByOrchestrator: webDeclined(),
          conversationContext,
          standaloneDocument,
          model: resolvedModel,
          client: nodeClient,
          onEvent: (ev) => emit(ev && typeof ev === 'object' ? { ...ev, node: node.id, role: node.role } : ev),
          driver,
          maxIterations: node.budget.maxIterations,
          signal: childSignal,
          // Distinct sandbox per node: never reuse the chat-persistent
          // workspace, or one node would re-collect another node's outputs.
          chatId: chatId ? `${chatId}:f4:${node.id}` : null,
          userId,
          // Each specialist has an independent F8 recall path. It must
          // inherit the parent turn's restricted store, even for reads.
          memoryStore,
          persistMemory: false,
          systemAppend: [rolePrompt(node.role), systemAppend].filter(Boolean).join('\n\n'),
          // Only buffers added from this node's dependencies are deliveries.
          // Files in the original request are reference material.
          verificationStart: node.role === 'verifier' ? files.length : null,
          // Text-producing specialists may finish without a file; only the
          // deliverable roles keep the runner's no-output retry pressure.
          requireFileOutput: HIGH_STAKES_ROLES.has(node.role),
          creationBudgetEligible: CREATION_BUDGET_ROLES.has(node.role),
        }));
        const validOutputs = (run.outputs || []).filter((o) => o && o.valid !== false && o.buffer && o.buffer.length);
        for (const step of (run.steps || [])) allSteps.push({ node: node.id, role: node.role, ...step });
        if (run.stoppedReason === 'E_PROVIDER') {
          nodeResult = { status: 'failed', reason: 'E_PROVIDER', error: run.errorMessage || null };
        } else if (run.stoppedReason === 'llm_402') {
          nodeResult = { status: 'failed', reason: 'llm_402', error: run.errorMessage || null };
        } else if (run.stoppedReason === 'max_iterations') {
          // The node stopped at its own cap. Report the boundary here,
          // without attempting a new model request just to trip its budget.
          const { iterationsUsed, maxIterations } = nodeTracker.state;
          emitBudgetExceeded({ scope: 'node', nodeId: node.id, kind: 'iterations',
            used: iterationsUsed, max: maxIterations });
          nodeResult = { status: 'failed', reason: 'budget_exceeded', error: null };
        } else if (turnStop(run.stoppedReason) || Object.hasOwn(TERMINAL_TOOL_FAILURES, run.stoppedReason)) {
          nodeResult = { status: 'failed', reason: run.stoppedReason, error: run.errorMessage || null };
        } else if (run.stoppedReason === 'verification_failed') {
          nodeResult = { status: 'failed', reason: 'verification_failed', error: run.errorMessage || null };
        } else if (validOutputs.length || (!HIGH_STAKES_ROLES.has(node.role)
            && ['final', 'fast_path'].includes(run.stoppedReason) && String(run.finalText || '').trim())) {
          // A text-only specialist may finish with notes. A document or
          // coding node must actually produce a confirmed output of its own.
          nodeResult = {
            status: 'completed',
            finalText: String(run.finalText || '').trim(),
            outputs: validOutputs,
            ...(run.evidence ? { evidence: run.evidence, reviewPending: run.reviewPending } : {}),
            iterations: run.iterations || 0,
            reason: null,
          };
        } else {
          nodeResult = {
            status: 'failed',
            reason: run.stoppedReason === 'subagent_tool_denied' ? 'subagent_tool_denied' : 'no_output',
            error: run.errorMessage || null,
          };
        }
      } catch (err) {
        if (abortScope.signal.aborted || err instanceof ExecutionLimit) throw err;
        const reason = turnStop(err?.code) ? err.code : err?.code === 'BUDGET_EXCEEDED'
          ? 'budget_exceeded'
          : (err?.code === 'E_PROVIDER' ? 'E_PROVIDER' : isLlmCreditError(err) ? 'llm_402' : 'exception');
        nodeResult = { status: 'failed', reason, error: err?.message || String(err),
          runExhausted: err?.code === 'BUDGET_EXCEEDED' && err.scope === 'run' };
      }

      results.set(node.id, { ...nodeResult, public: nodeSummary(node, nodeResult) });
      emit({
        type: 'node_done',
        runId: id,
        tool: node.role,
        node: node.id,
        role: node.role,
        ok: nodeResult.status === 'completed',
        ...(node.role === 'verifier' ? { label: nodeResult.status === 'completed' && !nodeResult.reviewPending
          ? 'Revisión asistida' : 'Revisión pendiente' } : {}),
        preview: nodeResult.status === 'completed'
          ? (nodeResult.outputs.map((o) => o.name).join(', ') || nodeResult.finalText.slice(0, 120))
          : `falló: ${nodeResult.reason}`,
      });

      if (nodeResult.status === 'completed') {
        completedOrder.push({ id: node.id, role: node.role });
        blackboard.write(node.id, {
          role: node.role,
          goal: node.goal,
          finalText: nodeResult.finalText,
          outputs: nodeResult.outputs,
        });
        continue;
      }

      // A critic's own failure can leave a review pending. A turn-wide
      // stop must be honored even on the last pass, before persisting.
      if (nodeResult.runExhausted || turnStop(nodeResult.reason)
          || ['turn_deadline', 'turn_wall', 'error_budget'].includes(nodeResult.reason)) {
        return failure(nodeResult.reason, nodeResult.error);
      }
      if (node.role === 'verifier') {
        blackboard.write(node.id, {
          role: node.role,
          goal: node.goal,
          finalText: nodeResult.reason === 'subagent_tool_denied'
            ? 'La revisión quedó pendiente. El verificador pidió una acción fuera de su alcance.'
            : 'La revisión no pudo completarse.',
          outputs: [],
        });
        completedOrder.push({ id: node.id, role: node.role });
        continue;
      }

      // A failed working node makes every dependent node impossible: stop the
      // whole orchestration honestly. Never declare success on a partial run.
      return failure(nodeResult.reason, nodeResult.error);
    }

    // Deliverables: outputs of completed non-verifier nodes, last version of
    // a filename wins (verifier reports are internal critique, not delivery).
    const byName = new Map();
    for (const { id: nodeId, role } of completedOrder) {
      if (role === 'verifier') continue;
      const entry = blackboard.read(nodeId);
      for (const out of (entry?.outputs || [])) byName.set(out.name, out);
    }
    const outputs = [...byName.values()];

    const deliverNodes = completedOrder.filter(({ role }) => role !== 'verifier');
    const lastDeliver = deliverNodes.length ? blackboard.read(deliverNodes[deliverNodes.length - 1].id) : null;
    const verifierNode = completedOrder.findLast(({ role }) => role === 'verifier');
    const reviewOutdated = verifierNode && completedOrder.slice(completedOrder.indexOf(verifierNode) + 1)
      .some(n => HIGH_STAKES_ROLES.has(n.role) && blackboard.read(n.id)?.outputs?.length);
    const verifierEntry = verifierNode ? blackboard.read(verifierNode.id) : null;
    const critic = verifierNode && results.get(verifierNode.id);
    const reviewPending = Boolean(reviewOutdated || (verifierNode &&
      (!critic || critic.status !== 'completed' || critic.reviewPending !== false)));
    let finalText = String(lastDeliver?.finalText || '').trim();
    if (!finalText && outputs.length) finalText = `Listo. Generé ${outputs.map((o) => o.name).join(', ')}.`;
    if (reviewOutdated) {
      finalText += '\n\nRevisión pendiente. Hay archivos que cambiaron después de la última revisión.';
    } else if (verifierEntry && String(verifierEntry.finalText || '').trim()) {
      finalText = `${finalText}\n\nVerificación: ${String(verifierEntry.finalText).trim().slice(0, 400)}`.trim();
    }

    emit({
      type: 'outputs',
      runId: id,
      count: outputs.length,
      names: outputs.map((o) => o.name),
      label: reviewPending ? 'Revisión pendiente' : 'Listo',
    });

    return {
      ok: true,
      orchestrated: true,
      reviewPending,
      runId: id,
      finalText,
      outputs,
      steps: allSteps,
      iterations: runTracker.state.iterationsUsed,
      tokensUsed: runTracker.state.tokensUsed,
      estimatedResponses: runTracker.state.estimatedResponses,
      stoppedReason: 'final',
      errorMessage: null,
      driver: driver || null,
      model: resolvedModel,
      nodes: [...results.values()].map((r) => r.public),
    };
  } catch (err) {
    if (abortScope.signal.aborted) {
      emit({ type: 'cancelled', runId: id, label: 'Cancelado' });
    } else if (err instanceof ExecutionLimit) {
      emit({ type: 'error', runId: id, code: err.code, message: err.message, retryable: false });
      return failure(err.code, err.message);
    }
    throw err;
  } finally {
    closed = true;
    if (ACTIVE_RUNS.get(key) === handle) ACTIVE_RUNS.delete(key);
    abortScope.cleanup();
  }
}

/* ── Chat-contract wrapper (same shape as runAgentRunnerForChat) ─────────── */

async function runOrchestratorForChat(params = {}) {
  if (params.onEvent) params = { ...params, onEvent: progressObserver(params.onEvent) };
  throwIfAborted(params.signal);
  if (runnerModule().requestsSavExcelDelivery(params.instruction)) {
    return runnerModule().runAgentRunnerForChat(params);
  }
  const lease = require('../../memory/erasure').begin(params.userId);
  try {
    let prepared;
    try { prepared = await prepareTurnSources(params, runnerModule().loadFilesByIds); }
    catch (error) { return inputFailure(error, params.onEvent, true); }
    return await deliverRun(prepared, lease);
  } finally { lease.close(); }
}

async function deliverRun({
  prisma,
  userId,
  chatId,
  sourceFiles,
  priorArtifactId,
  standaloneDocument = false,
  instruction,
  routingPrompt,
  disableWebSearch,
  conversationContext,
  model,
  pickedModel = null,
  client,
  signal,
  onEvent = () => {},
  driver,
  runId = null,
  plannerFn = null,
  maxNodes = null,
  runBudget = null,
  tokenBudget = null,
  creditCeiling = null,
  startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold, repairMaxAttempts,
  persist = persistOutputs,
  memoryStore = null,
  persistMemory = true,
  // Agent Skills picked in the composer («+ → Skills»): names only.
  skills = [],
}, lease) {
  const completion = withholdCompletion(onEvent);
  const run = await runOrchestrator({
    files: sourceFiles,
    instruction,
    disableWebSearch,
    standaloneDocument,
    memoryStore,
    conversationContext,
    model,
    pickedModel,
    client,
    onEvent: completion.observe,
    driver,
    signal,
    chatId,
    userId,
    runId,
    plannerFn,
    maxNodes,
    runBudget,
    tokenBudget,
    creditCeiling,
    startedAtMs, turnDeadlineMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold, repairMaxAttempts,
    systemAppend: [
      require('../../chat-skills').selectedSkillsSuffix({ userId, names: skills }),
      require('../../style-notes').everyStyle(userId),
    ].filter(Boolean).join('\n\n'),
  });
  if (!run.ok) {
    // Honest failure — no partial-run persistence, no success claim, and the
    // caller's F1/F2 hard stop keeps the generic pipeline unreachable.
    return {
      ok: false,
      skipped: false,
      orchestrated: true,
      runId: run.runId,
      summary: '',
      artifacts: [],
      steps: run.steps || [],
      iterations: run.iterations,
      tokensUsed: run.tokensUsed,
      estimatedResponses: run.estimatedResponses,
      driver: run.driver,
      stoppedReason: run.stoppedReason || 'no_output',
      errorMessage: run.errorMessage || null,
      nodes: run.nodes || [],
    };
  }
  throwIfAborted(signal);
  const selection = runnerModule().prepareDelivery({ instruction: routingPrompt || instruction, sourceFiles, conversationContext, run, completion, onEvent });
  if (selection.failure) return selection.failure;
  const valid = selection.outputs;
  const artifacts = await persist({
    outputs: valid,
    userId,
    chatId,
    prisma,
    signal,
    onEvent,
  });
  throwIfAborted(signal);
  const saved = persistenceOutcome(valid.length, artifacts);
  const complete = artifacts.length > 0 && !saved.partial;
  const summary = saved.summary
    ? saved.summary + (saved.partial && run.reviewPending ? ' Revisión pendiente.' : '')
    : !artifacts.length ? 'No pude generar el archivo. Intenta de nuevo con más detalle.'
      : selection.filtered ? 'Generé ' + artifacts.map(a => a.filename).join(', ') + '.' + (run.reviewPending ? ' Revisión pendiente.' : '')
      : String(run.finalText || '').trim() || 'Generé ' + artifacts.map(a => a.filename).join(', ') + '.';
  await rememberDelivery(lease, {
    userId, chatId, instruction, summary, memoryStore, persistMemory, standaloneDocument, artifacts,
  });
  throwIfAborted(signal);
  completion.settle({ complete, artifacts, summary });
  return {
    ok: complete,
    ...(saved.partial ? { partial: true } : {}),
    ...(run.reviewPending ? { reviewPending: true } : {}),
    orchestrated: true,
    runId: run.runId,
    summary,
    artifacts,
    steps: run.steps || [],
    iterations: run.iterations,
    tokensUsed: run.tokensUsed,
    estimatedResponses: run.estimatedResponses,
    driver: run.driver,
    stoppedReason: saved.failed ? 'artifact_persistence_failed'
      : saved.partial ? 'artifact_persistence_partial' : complete ? 'agent_runner' : 'no_output',
    errorMessage: complete ? null : (saved.summary || run.errorMessage || null),
    priorArtifactId,
    nodes: run.nodes || [],
  };
}

module.exports = {
  orchestratorEnabled,
  shouldOrchestrate,
  shouldRunComputerLoop,
  runOrchestrator,
  runOrchestratorForChat,
  steer,
  isOrchestratorRunActive,
  buildNodeInstruction,
  PlanValidationError,
};
