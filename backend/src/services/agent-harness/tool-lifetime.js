'use strict';

const { createAbortError } = require('../../utils/abort-signal');

function checkActive(signal) {
  if (signal.aborted) throw createAbortError('E_CANCELLED: se canceló la acción.');
}

// The run, its caller and an individual invocation have separate lifetimes.
// Keep ctx.signal unchanged because existing tools key per-turn state by it.
function executionSignal(...signals) {
  const sources = [...new Set(signals.filter(Boolean))];
  return sources.length === 1 ? sources[0] : AbortSignal.any(sources);
}

async function runBoundedTool({ tool, args, ctx, signal, timeoutMs }) {
  checkActive(signal);
  const child = tool.abortOnTimeout ? new AbortController() : null;
  const invocation = child ? { ...ctx, callSignal: child.signal } : ctx;
  let timer;
  const stopped = Promise.withResolvers();
  const cancel = () => {
    child?.abort(signal.reason);
    // A cooperative tool may return its own stop receipt synchronously.
    // An uncooperative one must never hold the caller until the timeout.
    queueMicrotask(() => stopped.reject(createAbortError('E_CANCELLED: se canceló la acción.')));
  };
  signal.addEventListener('abort', cancel, { once: true });
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      const error = new Error(
        `tool_timeout: "${tool.name}" no respondió en ${Math.ceil(timeoutMs / 1000)}s. No reintentes la misma llamada. Adapta el plan o informa al usuario.`,
      );
      error.code = 'E_TIMEOUT';
      stopped.reject(error);
      child?.abort(error);
    }, timeoutMs);
    timer.unref?.();
  }
  try {
    // Start synchronously so approval and execution have no intervening tick.
    return await Promise.race([Promise.resolve(tool.execute(args, invocation)), stopped.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

module.exports = { checkActive, executionSignal, runBoundedTool };
