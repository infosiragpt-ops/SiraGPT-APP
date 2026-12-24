'use strict';

/**
 * One model step, one FIFO of read tools. A partial-result timeout is for
 * presentation only. A slot belongs to a dispatch promise until it settles.
 * No background worker, retry or shared state between conversations.
 */
function createReadWindow({ limit, signal, deadline = Infinity }) {
  const waiting = [];
  const active = new Set();
  const control = new AbortController();
  let timer, listening = false, stopped = null;
  const cancel = () => close('aborted');
  function disarm() {
    if (listening) signal.removeEventListener('abort', cancel);
    listening = false;
    clearTimeout(timer);
    timer = undefined;
  }
  function close(reason = 'aborted') {
    if (stopped) return;
    stopped = { error: reason, readStopped: true };
    disarm();
    control.abort();
    for (const item of active) item.resolve(stopped);
    for (const item of waiting) item.resolve(stopped);
    waiting.length = 0;
    active.clear();
  }
  function check() {
    if (stopped) return false;
    if (signal?.aborted) close();
    else if (Date.now() >= deadline) close('runtime_budget_exhausted');
    return !stopped;
  }
  function arm() {
    if (signal?.addEventListener && !listening) {
      signal.addEventListener('abort', cancel, { once: true });
      listening = true;
    }
    if (!timer && Number.isFinite(deadline)) {
      timer = setTimeout(() => {
        timer = undefined;
        if (check()) arm();
      }, Math.min(2147483647, Math.max(1, deadline - Date.now())));
    }
  }
  function complete(item, result) {
    if (!active.delete(item)) return;
    item.resolve(check() ? result : stopped);
    drain();
  }
  function drain() {
    while (waiting.length && active.size < limit && check()) {
      const item = waiting.shift();
      active.add(item);
      // Start on a microtask so an immediate cancellation can stop the batch
      // before authorization. A failure belongs to this call only.
      Promise.resolve().then(() => check() ? item.run(control.signal) : stopped)
        .then(result => complete(item, result), () => complete(item, { error: 'read_dispatch_failed' }));
    }
    if (!active.size && !waiting.length) disarm();
  }
  function submit(run) {
    if (!check()) return Promise.resolve(stopped);
    arm();
    const { promise, resolve } = Promise.withResolvers();
    waiting.push({ run, resolve });
    drain();
    return promise;
  }
  return { submit, close };
}

module.exports = { createReadWindow };
