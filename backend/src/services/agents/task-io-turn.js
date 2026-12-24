'use strict';

const { throwIfAborted } = require('../../utils/abort-signals');

// A burst of ready jobs (or provider replies) would otherwise run all
// synchronous snapshot writes in a single microtask drain. setImmediate
// per job has the same problem: Node runs the whole list in one phase.
// Wake one caller per poll. Never take a slot for the lifetime of a model,
// a tool, an approval or a database transaction.
function createTaskTurn(defer = setImmediate) {
  const pending = new Set();
  let scheduled = false;
  function schedule() {
    if (scheduled || !pending.size) return;
    scheduled = true;
    defer(() => {
      scheduled = false;
      const next = pending.values().next().value;
      if (!next) return;
      pending.delete(next);
      next();
      schedule();
    });
  }

  return function taskTurn(signal, run) {
    throwIfAborted(signal);
    return new Promise((resolve, reject) => {
      const resume = () => {
        signal?.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = () => {
        pending.delete(resume);
        try { throwIfAborted(signal); } catch (error) { reject(error); }
      };
      signal?.addEventListener('abort', cancel, { once: true });
      pending.add(resume);
      schedule();
    }).then(() => {
      // Execute in this caller's async context, not the first waiter's.
      throwIfAborted(signal);
      return run();
    });
  };
}

module.exports = { createTaskTurn };
