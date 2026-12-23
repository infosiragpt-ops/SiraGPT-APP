'use strict';

/**
 * Write a completed trace and its compact chat projection together, after the
 * assistant row exists. Errors here must never cause another model/tool run.
 */
const { createHash } = require('node:crypto');
const { stableSchemaKey } = require('./call-identity');
const { redactString } = require('../../utils/secret-redactor');
const { redactPayloadDeep } = require('../../utils/log-redaction');
const { MAX_TRACE_STEPS, TRACE_ID_RE, terminalStatus, stopCode, safeStep } = require('./trace-values');

const MAX_METADATA_STEPS = 80;
const digest = value => createHash('sha256').update(value).digest('hex');

function previewString(value, max) {
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  return str.length > max ? str.slice(0, max) + '…' : str;
}

function buildAgentMetadata(run, { model = null } = {}) {
  if (!run || !Array.isArray(run.steps)) return null;
  return {
    version: 1,
    status: terminalStatus(run),
    stoppedReason: stopCode(run.stoppedReason),
    durationMs: run.durationMs || 0,
    toolCalls: run.toolCallCount || 0,
    errors: run.errorCount || 0,
    tokensEstimate: run.tokensEstimate || 0,
    costUsdEstimate: run.costUsdEstimate ?? null,
    ...(model ? { model } : {}),
    steps: run.steps.slice(0, MAX_METADATA_STEPS).map(step => {
      const clean = safeStep(step);
      return {
        stepIndex: clean.stepIndex,
        type: clean.type,
        ...(clean.toolName ? { toolName: clean.toolName } : {}),
        ...(clean.toolName && step.humanDescription ? { humanDescription: redactString(String(step.humanDescription)).slice(0, 400) } : {}),
        ...(clean.args != null ? { argsPreview: previewString(clean.args, 400) } : {}),
        ...(clean.result != null ? { resultPreview: previewString(clean.result, 600) } : {}),
        status: clean.status,
        ...(clean.durationMs != null ? { durationMs: clean.durationMs } : {}),
        isError: clean.isError,
        ...(clean.toolName && step.search ? { search: redactPayloadDeep(step.search) } : {}),
      };
    }),
    ...(run.steps.length > MAX_METADATA_STEPS ? { stepsOmitted: run.steps.length - MAX_METADATA_STEPS } : {}),
  };
}

// This copy is committed WITH the reply. It stays usable if the process
// stops before the trace transaction, or that transaction rolls back. Keep
// the display projection free of tool inputs, outputs, free-form labels,
// search data and internal plans. Do not advertise a readable trace yet.
function compact(metadata, steps, userId, chatId) {
  const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
  const preview = metadata.steps.map(step => {
    const name = step.toolName;
    return {
      stepIndex: step.stepIndex, type: step.type,
      ...(typeof name === 'string' && /^(?!mcp__)[a-z][a-z0-9_]{0,63}$/.test(name) ? { toolName: name } : {}),
      status: ['completed', 'denied', 'error', 'interrupted', 'failed'].includes(step.status)
        ? step.status : 'interrupted',
      isError: step.isError,
      ...(nonnegative(step.durationMs) ? { durationMs: step.durationMs } : {}),
    };
  });
  // A private consistency check binds even omitted steps to the pending
  // reply. It never substitutes for the message/actor check inside the tx.
  const hash = createHash('sha256').update(stableSchemaKey([userId, chatId, metadata]));
  for (const step of steps) hash.update('\n').update(stableSchemaKey(step));
  return {
    version: 1, status: metadata.status, steps: preview,
    toolCalls: steps.filter(s => s.type === 'tool_call').length,
    errors: steps.filter(s => s.isError).length,
    ...(nonnegative(metadata.durationMs) ? { durationMs: metadata.durationMs } : {}),
    ...(metadata.stepsOmitted ? { stepsOmitted: metadata.stepsOmitted } : {}),
    pendingTrace: hash.digest('hex'),
  };
}

function replyActivity({ run, model = null, userId, chatId }) {
  try {
    if (!userId || !chatId || !Array.isArray(run?.steps) || !run.steps.length || run.steps.length > MAX_TRACE_STEPS ||
        typeof run.traceId !== 'string' || !TRACE_ID_RE.test(run.traceId) ||
        run.steps.some((s, i) => s?.stepIndex !== i || !['tool_call', 'reasoning'].includes(s.type))) return null;
    const metadata = { ...buildAgentMetadata(run, { model }), traceId: run.traceId };
    return compact(metadata, run.steps.map(safeStep), userId, chatId);
  } catch {
    // A malformed optional trace cannot prevent the assistant message.
    return null;
  }
}

function matchesRows(existing, expected) {
  if (existing.length !== expected.length) return false;
  const byId = new Map(existing.map(row => [row.id, row]));
  return expected.every(row => {
    const stored = byId.get(row.id);
    return stored?.messageId === row.messageId && stored.traceId === row.traceId &&
      Object.entries(row).every(([key, value]) => stableSchemaKey(value) === stableSchemaKey(stored[key] ?? null));
  });
}

async function persistAgentRun({ prisma, messageId, userId, chatId, run, model = null, traceId = null }) {
  const skipped = { ok: false, stepsPersisted: 0, skipped: true, traceId: null };
  if (!prisma?.agentStep?.createMany || !messageId || !Array.isArray(run?.steps) ||
      !run.steps.length || run.steps.length > MAX_TRACE_STEPS) return skipped;
  let id = null;
  try {
    const message = String(messageId);
    const steps = run.steps.map(safeStep);
    const supplied = traceId || run.traceId;
    // New live runs carry one random id from creation to commit. For legacy
    // producers a retry of the same message and snapshot must also be stable.
    id = supplied ? String(supplied).trim().slice(0, 64)
      : digest(stableSchemaKey([message, steps]));
    if (!TRACE_ID_RE.test(id)) return skipped;
    const rows = steps.map((step, position) => ({
      id: 'as_' + digest(id + '/' + position),
      messageId: message,
      traceId: id,
      ...step,
    }));
    const metadata = { ...buildAgentMetadata(run, { model }), traceId: id };
    const conflict = { ...skipped, traceId: id, conflict: true };
    const store = async (tx) => {
      if (tx.message?.findFirst) {
        const target = await tx.message.findFirst({
          where: {
            id: message, role: 'ASSISTANT', deletedAt: null,
            ...(chatId ? { chatId: String(chatId) } : {}),
            chat: { deletedAt: null, ...(userId ? { userId: String(userId) } : {}) },
          },
          select: { agentMetadata: true },
        });
        if (!target) return conflict;
        const previous = target.agentMetadata;
        const pending = Boolean(previous?.pendingTrace);
        if (pending) {
          if (!userId || !chatId || stableSchemaKey(previous) !== stableSchemaKey(compact(metadata, steps, userId, chatId))) return conflict;
        } else if (previous && (previous.traceId !== id || stableSchemaKey(previous) !== stableSchemaKey(metadata))) return conflict;
        // Don't merge another message, a partial write, or a changed snapshot
        // under a caller-supplied correlation id.
        const existing = await tx.agentStep.findMany({ where: { traceId: id }, take: rows.length + 1 });
        if (pending && existing.length) return conflict;
        if (existing.length || (previous && !pending)) {
          if (!previous || !matchesRows(existing, rows)) return conflict;
          return { ok: true, stepsPersisted: 0, traceId: id, duplicate: true };
        }
      }
      const created = await tx.agentStep.createMany({
        data: rows.map(row => ({ ...row, args: row.args ?? undefined, result: row.result ?? undefined })),
        skipDuplicates: true,
      });
      if (!created?.count) return conflict;
      if (created.count !== rows.length) throw new Error('partial_agent_trace');
      if (tx.message?.update) {
        await tx.message.update({ where: { id: message }, data: { agentMetadata: metadata } });
      }
      return { ok: true, stepsPersisted: created.count, traceId: id };
    };
    // The step-only telemetry sink also accepts an in-memory table adapter.
    if (typeof prisma.$transaction !== 'function') return await store(prisma);
    // A serialization conflict retries only the local database work. No
    // provider, external action, approval or chat write is replayed here.
    for (let attempt = 0; ; attempt++) {
      try {
        return await prisma.$transaction(store, { isolationLevel: 'Serializable' });
      } catch (error) {
        if (error?.code !== 'P2034' || attempt >= 2) throw error;
      }
    }
  } catch {
    console.warn('[agent-steps-store] trace persistence failed');
    return { ok: false, stepsPersisted: 0, traceId: id };
  }
}

module.exports = { persistAgentRun, buildAgentMetadata, replyActivity };
