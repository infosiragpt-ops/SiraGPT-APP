'use strict';

const { once } = require('node:events');
const runAccess = require('./run-access');
const eventStore = require('./event-store');
const pubsub = require('./redis-pubsub');

const PAGE = 1000;
const HEARTBEAT_MS = 25_000;
const REPLAY_ONLY_MS = 2_000;
const DRAIN_MS = 5_000;
const GAP_MS = 250;

// Redis is a low-latency notification path. Only a contiguous prefix advances
// the cursor. During replay or on a gap, retain the high-water mark only:
// publication follows commit and the durable page can recover the whole tail.
async function streamRunEvents({ req, res, run, runId, userId, afterSeq, write }) {
  const lifetime = new AbortController();
  const session = req.userSession;
  const expiry = session?.expiresAt == null ? Infinity : new Date(session.expiresAt).getTime();
  let cursor = afterSeq;
  let high = cursor;
  let checked = cursor;
  let lastWrite = Date.now();
  let lastCheck = lastWrite;
  let subscriber, draining;
  let timer, due;
  let replaying = true;
  let misses = 0, idle = 0, fullPages = 0;

  function release(handle) {
    try { Promise.resolve(handle?.close()).catch(() => {}); } catch { /* already gone */ }
  }
  function cleanup() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    clearTimeout(timer);
    release(subscriber);
  }
  function finish() {
    cleanup();
    if (!res.writableEnded && !res.destroyed) {
      try {
        if (draining && typeof res.destroy === 'function') res.destroy();
        else res.end();
      } catch { /* The peer is already gone. */ }
    }
  }
  req.once('close', cleanup);
  req.once('error', cleanup);
  res.once('close', cleanup);
  res.once('error', cleanup);

  function active() {
    if (lifetime.signal.aborted) return false;
    if (res.writableEnded || res.destroyed || req.aborted) cleanup();
    else if (String(req.user?.id || '') !== userId || req.userSession !== session || !(Date.now() < expiry)) finish();
    return !lifetime.signal.aborted;
  }

  // Exactly one timer: a wakeup when idle or a watchdog during a read. A
  // delayed read cannot overlap the next one or deliver after a disconnect.
  function schedule(delay) {
    if (!active()) return;
    const target = Math.min(expiry, Date.now() + delay);
    if (timer && due <= target) return;
    clearTimeout(timer);
    due = target;
    timer = setTimeout(() => {
      timer = null;
      if (!active()) return;
      if (replaying || draining) return finish();
      // Skip the DB while live data is flowing. Periodically renew ownership
      // even on a busy stream, and reconcile a missed final notification.
      if (subscriber && cursor === high && cursor !== checked && Date.now() - lastCheck < 3 * HEARTBEAT_MS) {
        checked = cursor;
        send({ type: 'heartbeat', ts: new Date().toISOString() });
        schedule(HEARTBEAT_MS);
        return;
      }
      void replay();
    }, Math.max(0, target - Date.now()));
    timer.unref?.();
  }

  function send(event) {
    try {
      const ready = write(event);
      lastWrite = Date.now();
      if (ready !== false || !active()) return;
      // Node accepted this frame. Pause the current page, never enqueue a
      // second frame, and reuse the watchdog to bound a missing drain.
      clearTimeout(timer);
      timer = null;
      draining = once(res, 'drain', { signal: lifetime.signal }).then(() => {
        draining = null;
        if (!active()) return;
        clearTimeout(timer);
        timer = null;
        if (!replaying && (high > cursor || Date.now() - lastCheck >= 3 * HEARTBEAT_MS)) schedule(0);
        else schedule(replaying || subscriber ? HEARTBEAT_MS : REPLAY_ONLY_MS);
      }, () => { if (!lifetime.signal.aborted) finish(); });
      schedule(DRAIN_MS);
    } catch {
      finish();
    }
  }

  function accept(event, live) {
    if (!active() || event?.runId !== runId || !Number.isSafeInteger(event.seq) || event.seq <= cursor) return;
    high = Math.max(high, event.seq);
    if (live && (replaying || draining)) return;
    if (event.seq !== cursor + 1) {
      if (live) schedule(GAP_MS);
      return;
    }
    send(event);
    cursor = event.seq;
    if (event.type === 'run_status' && runAccess.isTerminalStatus(event.data?.status)) {
      if (draining) void draining.then(() => { if (active()) finish(); });
      else finish();
    }
  }

  async function replay(initial) {
    if (!active()) return;
    replaying = true;
    schedule(HEARTBEAT_MS);
    const before = cursor;
    let next = subscriber ? HEARTBEAT_MS : REPLAY_ONLY_MS;
    try {
      const owned = initial || await runAccess.findOwnedRun({ runId, userId });
      if (!active()) return;
      if (!owned || owned.id !== runId || owned.userId !== userId) return finish();
      lastCheck = Date.now();
      const page = await eventStore.listEvents(runId, { ownerId: userId, afterSeq: cursor, limit: PAGE });
      if (!active()) return;
      for (const event of page) {
        accept(event, false);
        if (draining) {
          await draining;
          // Do not hold an old page across repeated slow drains. Revalidate
          // ownership from the accepted cursor before sending any more.
          if (Date.now() - lastCheck >= HEARTBEAT_MS) {
            checked = cursor; // Force a read rather than a live heartbeat.
            next = 0;
            return;
          }
        }
        if (!active()) return;
      }
      checked = cursor;
      fullPages = page.length === PAGE && cursor > before ? fullPages + 1 : 0;
      misses = high > cursor && cursor === before ? misses + 1 : 0;
      idle = !subscriber && cursor === before ? idle + 1 : 0;
      // End bounded replay windows at the last delivered sequence. The client
      // then reconnects with fresh authentication, retaining its own cursor.
      if (fullPages >= 100 || misses >= 3 || idle >= 30) return finish();
      if (fullPages) next = 0;
      else if (high > cursor) next = GAP_MS;
      else if (runAccess.isTerminalStatus(owned.status)) return finish();
      if (Date.now() - lastWrite >= HEARTBEAT_MS) send({ type: 'heartbeat', ts: new Date().toISOString() });
    } catch {
      if (active()) finish();
    } finally {
      replaying = false;
      if (!draining) {
        clearTimeout(timer);
        timer = null;
        schedule(next);
      }
    }
  }

  if (!active()) return;
  try {
    const attached = await pubsub.createRunSubscriber(runId, event => accept(event, true), { signal: lifetime.signal });
    if (!active()) return release(attached);
    subscriber = attached;
  } catch { /* Continue with durable replay only. */ }
  await replay(run);
}

module.exports = { streamRunEvents };
