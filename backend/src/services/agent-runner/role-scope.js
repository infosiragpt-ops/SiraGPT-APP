'use strict';

const { SUBAGENT_BUDGETS, resolveSubagentType, filterToolsForSubagent } = require('./engine-advance');

const DENIAL = Object.freeze({
  subagent_type: 'El rol indicado no está disponible.',
  subagent_budget: 'El rol se quedó sin pasos disponibles.',
  subagent_tool_denied: 'El rol no tiene permiso para una de las herramientas. Se detuvo el lote antes de ejecutarlo.',
});

function rejectRoleCall(code, emit, iteration = 0, steps = [], verificationAttempts = 0) {
  const message = DENIAL[code];
  try { emit?.({ type: 'error', code, message, retryable: false, iteration }); } catch { /* Reporting is optional. */ }
  return {
    finalText: '', iterations: iteration, steps, verificationAttempts,
    stoppedReason: code, errorCode: code, errorMessage: message,
  };
}

// This is a caller-imposed restriction, never a role selected by model text.
// A delegated step gets the intersection of its role, advertised tools and
// actual executors. Snapshot the functions before the first asynchronous call.
function scopeRole({ subagentType, tools, executors, maxIterations, verification }) {
  if (subagentType == null) return null;
  if (typeof subagentType !== 'string') return { error: 'subagent_type' };
  const { type } = resolveSubagentType(subagentType);
  if (!type) return { error: 'subagent_type' };
  const limit = SUBAGENT_BUDGETS[type];
  const budget = maxIterations === undefined ? limit : Math.min(limit, Math.floor(Number(maxIterations)));
  if (!Number.isSafeInteger(budget) || budget < 1) return { error: 'subagent_budget' };

  // Only the orchestrator's internal verifier may produce a bounded note.
  // Generic reviewers get no write handler, including for report paths.
  const policy = type === 'review' && verification;
  const filtered = policy ? policy.schemas(tools) : filterToolsForSubagent(tools, type).tools;
  const selected = Object.create(null);
  const schemas = [];
  for (const descriptor of filtered) {
    const name = descriptor?.function?.name;
    if (typeof name !== 'string' || !executors || Object.hasOwn(selected, name)) continue;
    const handler = Object.getOwnPropertyDescriptor(executors, name)?.value;
    if (typeof handler !== 'function') continue;
    selected[name] = policy ? policy.wrap(name, handler) : handler;
    schemas.push(descriptor);
  }
  return { tools: schemas, executors: Object.freeze(selected), maxIterations: budget, permits: policy?.permits };
}

function roleAcceptsBatch({ executors, permits }, calls) {
  return calls.every(call => {
    const name = call?.function?.name;
    if (typeof name !== 'string' || !Object.hasOwn(executors, name)) return false;
    if (!permits) return true;
    try { return permits(name, JSON.parse(call.function.arguments)); }
    catch { return false; }
  });
}

module.exports = { scopeRole, roleAcceptsBatch, rejectRoleCall };
