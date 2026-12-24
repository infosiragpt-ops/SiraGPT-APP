'use strict';

const { isConfirmedAgentStopReason, isHandedOffAgentStopReason } = require('../agents/react-run-outcome');
const { privateLabel } = require('./interactive-controls');
const { redactPayloadDeep } = require('../../utils/log-redaction');
const { redactString } = require('../../utils/secret-redactor');

const MAX_TRACE_STEPS = 512;
const TRACE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// A failed tool may have been repaired. Use the terminal reason of the whole
// run, not the count of errors, for both the SSE receipt and chat hydration.
function terminalStatus(run) {
  if (run.interrupted || /^(?:aborted|cancelled|cancelled_by_user|canceled|interrupted)$/.test(run.stoppedReason)) return 'interrupted';
  if (run.stoppedReason && !isConfirmedAgentStopReason(run.stoppedReason) && !isHandedOffAgentStopReason(run.stoppedReason)) return 'failed';
  return 'completed';
}

// Errors often append a provider response or exception to the stop code.
// Keep just the code at user-visible boundaries.
function stopCode(reason) {
  if (!reason) return null;
  return String(reason).match(/^([a-z][a-z0-9_]{0,63})(?:$|[:\s])/)?.[1] || 'unknown';
}

function traceValue(input, max) {
  if (input == null) return null;
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { /* plain text or a capped receipt */ }
  }
  const clean = redactPayloadDeep(value);
  const str = typeof clean === 'string' ? clean : JSON.stringify(clean);
  if (str == null) return null;
  if (str.length <= max) return clean;
  return str.slice(0, max - 16) + '…[truncated]';
}

function safeStep(step) {
  const action = step.type === 'tool_call';
  const disclose = action && !privateLabel(step.toolName);
  // No internal planning text or arbitrary fields are part of a public trace.
  return {
    stepIndex: step.stepIndex,
    type: step.type,
    toolName: action && step.toolName ? redactString(String(step.toolName)).slice(0, 160) : null,
    args: disclose ? traceValue(step.args, 8_000) : null,
    result: disclose ? traceValue(step.result, 30_000) : null,
    status: step.status || 'completed',
    durationMs: step.durationMs == null ? null : Math.round(step.durationMs),
    isError: Boolean(step.isError),
  };
}

// The document pipeline stores a different projection in the same column.
// Only sanitize the versioned tool trace. Preserve other metadata unchanged.
function publicAgentMetadata(input) {
  let meta = input;
  if (typeof input === 'string') {
    try { meta = JSON.parse(input); } catch { return null; }
  }
  if (!meta || meta.version !== 1 || !Array.isArray(meta.steps) ||
      !(meta.traceId || meta.steps.some(s => s?.type === 'tool_call' || s?.type === 'reasoning'))) return input;
  const result = {
    version: 1,
    status: meta.status,
    stoppedReason: stopCode(meta.stoppedReason),
    steps: meta.steps.slice(0, 80).filter(s => s && ['tool_call', 'reasoning'].includes(s.type)).map(step => {
      const next = { stepIndex: step.stepIndex, type: step.type, status: step.status, isError: Boolean(step.isError) };
      if (Number.isFinite(step.durationMs)) next.durationMs = step.durationMs;
      if (step.type === 'tool_call') {
        if (step.toolName) next.toolName = redactString(String(step.toolName)).slice(0, 160);
        const label = privateLabel(step.toolName);
        if (label) next.humanDescription = label;
        else if (step.humanDescription) next.humanDescription = redactString(String(step.humanDescription)).slice(0, 400);
        // Legacy args/results may be truncated halfway through a sensitive
        // JSON value. They are deliberately absent from the chat list.
        if (!label && step.search && Array.isArray(step.search.sources)) {
          const links = step.search.sources.slice(0, 8).filter(item =>
            typeof item?.url === 'string' && /^https?:\/\//i.test(item.url));
          next.search = {
            count: Number.isSafeInteger(step.search.count) ? step.search.count : links.length,
            cached: Boolean(step.search.cached),
            ...(Number.isFinite(step.search.latencyMs) ? { latencyMs: step.search.latencyMs } : {}),
            sources: links.map(item => ({
              title: redactString(String(item.title || '')).slice(0, 160),
              url: redactString(item.url).slice(0, 500),
            })),
          };
        }
      }
      return next;
    }),
  };
  if (TRACE_ID_RE.test(meta.traceId || '')) result.traceId = meta.traceId;
  for (const key of ['durationMs', 'toolCalls', 'errors', 'tokensEstimate', 'costUsdEstimate', 'stepsOmitted']) {
    if (Number.isFinite(meta[key])) result[key] = meta[key];
  }
  return result;
}

module.exports = { MAX_TRACE_STEPS, TRACE_ID_RE, terminalStatus, stopCode, safeStep, publicAgentMetadata };
