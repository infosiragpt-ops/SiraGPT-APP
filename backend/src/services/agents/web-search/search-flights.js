'use strict';

// Process-local sharing for an exact, account-scoped search key. A subscriber
// owns its wait, never the upstream signal. Remove aborted listeners now,
// including while an uncooperative provider is still draining in the background.
function createSearchFlights({ maxKeys = 500, maxReaders = 32 } = {}) {
  const pending = new Map();

  function start(key, perform) {
    const flight = { ctrl: new AbortController(), readers: new Set(), refreshes: 0 };
    pending.set(key, flight);
    function finish(ok, value) {
      if (pending.get(key) === flight) pending.delete(key);
      for (const reader of flight.readers) reader(ok, value);
      flight.readers.clear();
    }
    Promise.resolve().then(() => {
      flight.ctrl.signal.throwIfAborted();
      // A refresh can join or leave a normal provider call at any time.
      // Its intent is evaluated at publication, not inherited from the lead.
      return perform(flight.ctrl.signal, () => flight.refreshes > 0);
    }).then(answer => finish(true, answer), error => finish(false, error));
    return flight;
  }

  function join(key, signal, perform, refresh = false) {
    signal?.throwIfAborted();
    const existing = pending.get(key);
    if (existing ? existing.readers.size >= maxReaders : pending.size >= maxKeys) return null;
    const flight = existing || start(key, perform);
    const answer = new Promise((resolve, reject) => {
      function settle(ok, value) {
        signal?.removeEventListener('abort', cancel);
        if (ok) resolve(value);
        else reject(value);
      }
      function cancel() {
        if (!flight.readers.delete(settle)) return;
        if (refresh) flight.refreshes--;
        reject(signal.reason);
        if (flight.readers.size) return;
        // A retry issued by an abort listener needs a fresh entry immediately.
        if (pending.get(key) === flight) pending.delete(key);
        flight.ctrl.abort();
      }
      flight.readers.add(settle);
      if (refresh) flight.refreshes++;
      signal?.addEventListener('abort', cancel, { once: true });
    });
    return { answer, joined: Boolean(existing) };
  }
  return { join, get size() { return pending.size; } };
}

module.exports = { createSearchFlights };
