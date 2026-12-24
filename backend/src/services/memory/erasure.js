'use strict';

// One in-process boundary per owner. Long-running generation and retrieval
// are cancelled logically. Already admitted writes are drained BEFORE erasing
// the stores. A different account never waits on this owner.
const owners = new Map();
const DRAIN_MS = 10000;

function stateFor(userId) {
  if (!userId) return null;
  let state = owners.get(userId);
  if (!state) {
    state = { pending: new Set(), active: 0, erasing: null };
    owners.set(userId, state);
  }
  return state;
}

function releaseIfIdle(userId, state) {
  if (owners.get(userId) === state && !state.erasing && !state.active && !state.pending.size) {
    owners.delete(userId);
  }
}

function erasing(userId) {
  return !!owners.get(userId)?.erasing;
}

// A lease has to be opened before awaiting the extractor, not just before
// the final write. Never re-open a cancelled lease at write time.
function begin(userId) {
  const state = stateFor(userId);
  let open = !!state && !state.erasing;
  if (open) state.active++;
  const current = () => open && !state.erasing && owners.get(userId) === state;
  return {
    current,
    async commit(operation, skipped) {
      if (!current()) return skipped;
      // Register before invoking: a synchronous cache write must be visible
      // to the very next read, even if its durable write is asynchronous.
      let done;
      const pending = new Promise(resolve => { done = resolve; });
      state.pending.add(pending);
      try { return await operation(); }
      finally {
        done();
        state.pending.delete(pending);
        releaseIfIdle(userId, state);
      }
    },
    close() {
      if (!open) return;
      open = false;
      state.active--;
      releaseIfIdle(userId, state);
    },
  };
}

async function write(userId, operation, skipped) {
  const lease = begin(userId);
  try { return await lease.commit(operation, skipped); }
  finally { lease.close(); }
}

async function erase(userId, operation, nested = null) {
  const state = stateFor(userId);
  if (!state) throw new Error('user_required');
  if (state.erasing) {
    if (nested === state.erasing) return operation(nested);
    throw new Error('memory_clear_in_progress');
  }
  state.erasing = Symbol();
  const drain = Promise.allSettled([...state.pending]);
  let timer;
  let stalled = false;
  try {
    if (state.pending.size) {
      await Promise.race([drain, new Promise((_, reject) => {
        timer = setTimeout(() => {
          stalled = true;
          reject(new Error('memory_write_pending'));
        }, DRAIN_MS);
      })]);
      clearTimeout(timer);
    }
    return await operation(state.erasing);
  } finally {
    // Never acknowledge success, nor let a retry pass the stuck write.
    // The owner can retry once the original operation has settled.
    const unlock = () => { if (owners.get(userId) === state) owners.delete(userId); };
    if (stalled) drain.then(unlock);
    else unlock();
  }
}

// Capture the owner at scheduling time, even when the HTTP turn is over
// before its best-effort work starts. Re-check after every slow operation
// and use lease.commit for asynchronous writes.
function defer(userId, operation) {
  const lease = begin(userId);
  if (!lease.current()) return;
  setImmediate(async () => {
    try { if (lease.current()) await operation(lease); }
    catch { /* optional memory work never rejects into the turn */ }
    finally { lease.close(); }
  });
}

module.exports = { begin, defer, erasing, erase, write };
