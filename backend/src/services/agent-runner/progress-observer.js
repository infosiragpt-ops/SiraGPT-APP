'use strict';

function ignore() {}

// These callbacks only report progress. Cancellation uses the turn signal.
// Observe rejected promises immediately, without retaining the turn or
// awaiting a disconnected stage consumer. Never use for approval, storage,
// quotas, tool execution or any operation whose result affects control flow.
function progressObserver(listener) {
  if (typeof listener !== 'function') return ignore;
  return function observe(event) {
    try {
      const pending = listener(event);
      if (pending && typeof pending.then === 'function') Promise.resolve(pending).catch(ignore);
    } catch (_) { /* a notification cannot change an execution decision */ }
  };
}

module.exports = { progressObserver };
