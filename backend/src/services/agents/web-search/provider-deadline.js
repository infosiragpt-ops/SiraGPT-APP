'use strict';

const { composeAbortSignals } = require('../../../utils/abort-signals');

// A provider can ignore its signal, or get stuck reading the response body.
// Reject the caller on Stop/deadline independently, while still observing any
// later rejection. Cancelling an attempt never aborts its parent or siblings.
function runWithTimeout(fn, ms, parentSignal) {
  const timeoutMs = Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : 0;
  const deadline = Date.now() + timeoutMs;
  const timeoutReason = `timeout after ${timeoutMs}ms`;
  const { controller: ctrl, signal, cleanup } = composeAbortSignals(
    [parentSignal], { timeoutMs, timeoutReason },
  );
  const check = () => {
    // A busy event loop can run queued microtasks before an overdue timer.
    if (!signal.aborted && Date.now() >= deadline) {
      ctrl.abort(Object.assign(new Error(timeoutReason), { name: 'TimeoutError', code: 'OPERATION_TIMEOUT' }));
    }
    signal.throwIfAborted();
  };
  let onAbort;
  const stopped = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  const task = Promise.resolve().then(() => {
    check();
    return fn(signal);
  });
  const promise = Promise.race([stopped, task]).then(value => {
    check();
    return value;
  }).finally(() => {
    signal.removeEventListener('abort', onAbort);
    cleanup();
  });
  return { ctrl, promise };
}

module.exports = { runWithTimeout };
