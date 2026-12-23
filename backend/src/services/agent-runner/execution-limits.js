'use strict';

const { composeAbortSignals, throwIfAborted } = require('../../utils/abort-signals');
const { createErrorBudget, createToolCircuit } = require('./engine-parity');

const { LIMIT_MESSAGES: MESSAGES } = require('./terminal-outcome');

class ExecutionLimit extends Error {
  constructor(code) {
    super(MESSAGES[code]);
    this.code = code;
  }
}

function stopAtLimit(code, onEvent, iteration = 0, steps = [], verificationAttempts = 0) {
  const message = MESSAGES[code];
  onEvent?.({ type: 'error', code, message, iteration, retryable: false });
  return { finalText: '', iterations: iteration, steps, stoppedReason: code, verificationAttempts,
    errorCode: code, errorMessage: message };
}

function positive(n) {
  return Number.isSafeInteger(n) && n > 0;
}

function createExecutionLimits({
  startedAtMs, turnDeadlineMs, turnWallMs, toolTimeoutOverrides, errorBudgetMax, toolCircuitThreshold, sharedToolLimits,
} = {}) {
  const now = Date.now();
  const start = positive(startedAtMs) ? Math.min(startedAtMs, now) : now;
  const wallMs = positive(turnWallMs) ? turnWallMs : 120_000;
  const explicit = positive(turnDeadlineMs) && turnDeadlineMs <= wallMs;
  const end = start + (explicit ? turnDeadlineMs : wallMs);
  const code = explicit ? 'turn_deadline' : 'turn_wall';
  const errors = !sharedToolLimits && positive(errorBudgetMax) ? createErrorBudget({ max: errorBudgetMax }) : null;
  const circuit = !sharedToolLimits && positive(toolCircuitThreshold) ? createToolCircuit({ threshold: toolCircuitThreshold }) : null;
  const overrides = new Map(Object.entries(toolTimeoutOverrides || {}).filter(([, ms]) => positive(ms)));

  // A provider may ignore AbortSignal. Race the waiter as well as signalling
  // the operation and keep the losing promise observed. No late completion
  // can re-enter the caller's loop, dispatch a sibling or emit a second result.
  async function run(parent, invoke, tool) {
    throwIfAborted(parent);
    const before = Date.now();
    const toolEnd = overrides.has(tool) ? before + overrides.get(tool) : Infinity;
    const until = Math.min(end, toolEnd);
    const timeout = new ExecutionLimit(toolEnd < end ? 'tool_timeout' : code);
    if (before >= until) throw timeout;

    const { controller, signal, cleanup } = composeAbortSignals([parent]);
    let timer;
    const check = () => {
      if (!signal.aborted && Date.now() >= until) controller.abort(timeout);
      if (signal.aborted && signal.reason === timeout) throw timeout;
      throwIfAborted(signal);
    };
    const expire = () => {
      const left = until - Date.now();
      if (left <= 0) controller.abort(timeout);
      else timer = setTimeout(expire, Math.min(left, 2_147_483_647));
    };
    let abort;
    try {
      const stopped = new Promise((_, reject) => {
        abort = () => reject(signal.reason === timeout ? timeout : new Error('operation_aborted'));
        signal.addEventListener('abort', abort, { once: true });
      });
      expire();
      const operation = Promise.resolve().then(() => {
        check();
        return invoke(signal, check);
      });
      const result = await Promise.race([stopped, operation]);
      check();
      return result;
    } catch (error) {
      check();
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      cleanup();
    }
  }

  return {
    run,
    expired: () => Date.now() >= end ? code : null,
    // Specialists keep their own execution timer. Tool failures and open
    // circuits belong to the whole turn, including any final critic.
    isOpen: tool => Boolean((sharedToolLimits || circuit)?.isOpen(tool)),
    record(tool, ok, attempted) {
      if (sharedToolLimits) return sharedToolLimits.record(tool, ok, attempted);
      if (attempted) circuit?.record(tool, ok);
      return errors?.record(ok).stop ? 'error_budget' : null;
    },
  };
}

// Explicit server options survive a queue boundary without persisting
// controllers, callbacks, scope objects or arbitrary request properties.
function serializableOptions(params) {
  const options = {};
  for (const key of ['creditCeiling', 'startedAtMs', 'turnDeadlineMs', 'errorBudgetMax', 'toolCircuitThreshold']) {
    if (positive(params[key])) options[key] = params[key];
  }
  if (options.turnDeadlineMs) {
    const now = Date.now();
    options.startedAtMs = Math.min(options.startedAtMs || now, now);
  }
  const overrides = Object.entries(params.toolTimeoutOverrides || {}).filter(([name, ms]) =>
    /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(name) && !Object.hasOwn(Object.prototype, name) && positive(ms));
  if (overrides.length) options.toolTimeoutOverrides = Object.fromEntries(overrides);
  return options;
}

function deadlineRemaining({ startedAtMs, turnDeadlineMs }, now = Date.now()) {
  if (!positive(turnDeadlineMs)) return Infinity;
  const start = positive(startedAtMs) ? Math.min(startedAtMs, now) : now;
  return turnDeadlineMs - (now - start);
}

module.exports = { createExecutionLimits, ExecutionLimit, stopAtLimit, serializableOptions, deadlineRemaining, MESSAGES };
