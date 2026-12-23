'use strict';

/**
 * Backend twin of lib/run-trace.ts — upsert by step_id and block
 * phase regression so the persisted streamState matches the UI reducer.
 */

const PHASE_RANK = Object.freeze({
  analizando: 0,
  leyendo_documento: 1,
  sintetizando: 2,
  redactando: 3,
});

function inferPhase(input = {}) {
  const hay = [input.tool, input.label, input.reasoning].filter(Boolean).join(' ');
  if (/final|redact|respuesta|ready|listo|entrega final|preparando respuesta/i.test(hay)) return 'redactando';
  if (/sintet|evidenc|self_rag|resum|summar/i.test(hay)) return 'sintetizando';
  if (/docintel|retrieve|rag|leyend|consultand|documento|archivo|pdf|docx|read_file|extract/i.test(hay)) return 'leyendo_documento';
  return 'analizando';
}

function upsertMonotonicStep(steps, incoming) {
  const next = Array.isArray(steps) ? steps.slice() : [];
  const incomingId = String(incoming && incoming.id || '').trim();
  if (!incomingId) return next;

  const existingIdx = next.findIndex((step) => step.id === incomingId || step.activeStepId === incomingId);
  if (existingIdx >= 0) {
    const prev = next[existingIdx];
    if (prev.activeStepId && prev.activeStepId !== incomingId) return next;
    if (incoming.status === 'running' && ['done', 'error', 'failed', 'cancelled'].includes(prev.status)) return next;
    next[existingIdx] = {
      ...prev,
      ...incoming,
      id: prev.id,
      retryCount: Math.max(Number(prev.retryCount) || 1, Number(incoming.retryCount) || 1),
      toolCalls: prev.toolCalls?.length ? prev.toolCalls : incoming.toolCalls || [],
    };
    return next;
  }

  const incomingPhase = incoming.phase || inferPhase(incoming);
  let maxRank = -1;
  let maxIdx = -1;
  for (let i = 0; i < next.length; i += 1) {
    const rank = PHASE_RANK[next[i].phase || inferPhase(next[i])] ?? 0;
    if (rank >= maxRank) {
      maxRank = rank;
      maxIdx = i;
    }
  }

  const incomingRank = PHASE_RANK[incomingPhase] ?? 0;
  if (maxIdx >= 0 && incomingRank < maxRank) {
    const current = next[maxIdx];
    // A completed row or one with its own calls is no longer a disposable
    // progress label. Keep its receipt and correlate the new step separately.
    if (current.status !== 'running' || current.activeStepId || current.toolCalls?.length) {
      next.push({
        ...incoming, id: incomingId, phase: current.phase || inferPhase(current),
        retryCount: Number(incoming.retryCount) || 1, toolCalls: incoming.toolCalls || [],
      });
      return next;
    }
    next[maxIdx] = {
      ...current,
      activeStepId: incomingId,
      retryCount: (Number(current.retryCount) || 1) + 1,
      status: incoming.status || current.status,
      reasoning: incoming.reasoning || current.reasoning,
    };
    return next;
  }

  const last = next[next.length - 1];
  if (last && (last.phase || inferPhase(last)) === incomingPhase && last.status === 'running'
      && !last.activeStepId && !last.toolCalls?.length) {
    next[next.length - 1] = {
      ...last,
      activeStepId: incomingId,
      label: incoming.label || last.label,
      reasoning: incoming.reasoning || last.reasoning,
      retryCount: (Number(last.retryCount) || 1) + 1,
      toolCalls: incoming.toolCalls || last.toolCalls || [],
    };
    return next;
  }

  next.push({
    ...incoming,
    id: incomingId,
    phase: incomingPhase,
    retryCount: Number(incoming.retryCount) || 1,
    toolCalls: incoming.toolCalls || [],
  });
  return next;
}

module.exports = {
  inferPhase,
  upsertMonotonicStep,
  PHASE_RANK,
};
