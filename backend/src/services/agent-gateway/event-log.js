'use strict';

/**
 * 3H-BE-009 — per-session gateway event ring for Last-Event-ID replay.
 * 3H2-BE-021 leftover: stamp seq, TTL prune so replay cannot grow forever.
 * OpenClaw idea rewritten: events are sequenced and resumable. No source copied.
 */

const crypto = require('node:crypto');
const { authorizeEventReplay } = require('../agents/session-isolation');

const DEFAULT_MAX = 200;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

function createEventLog({ max = DEFAULT_MAX, ttlMs = DEFAULT_TTL_MS } = {}) {
  const rings = new Map(); // sessionKey -> frames[]
  const hashes = new Map(); // sessionKey -> Map(hash -> at)
  const owners = new Map(); // sessionKey -> ownerUserId
  const saving = new Map();
  const sweepState = { lastSweepAt: 0 };
  const watermarks = new Map();
  // 3H16: per-session seq (strict event order on the single gateway).
  // A global counter made Last-Event-ID from session A skip frames in B.

  function prune(list, now) {
    const cut = now - ttlMs;
    while (list.length && Number(list[0] && list[0].at || 0) < cut) list.shift();
    while (list.length > max) list.shift();
    return list;
  }

  function ownerOf(sessionKey) {
    return owners.get(String(sessionKey || '')) || '';
  }

  function stampOwner(sessionKey, ownerUserId) {
    const key = String(sessionKey || '');
    const owner = String(ownerUserId || '').trim();
    if (!key || !owner) return '';
    const previous = ownerOf(key);
    if (previous && previous !== owner) return '';
    if (!previous && rings.get(key)?.length) return '';
    owners.set(key, owner);
    return owner;
  }

  function remember(sessionKey, frame, meta = {}) {
    const key = String(sessionKey || '');
    if (!key || !frame) return 0;
    if (meta.ownerUserId && !stampOwner(key, meta.ownerUserId)) return 0;
    const list = prune(rings.get(key) || [], Date.now());
    const lastSeq = list.length ? Number(list[list.length - 1].seq) || 0 : watermark(key);
    const requested = Number(frame.seq);
    const hasSourceSeq = Number.isSafeInteger(requested) && requested > 0;
    if (hasSourceSeq && requested <= lastSeq) return list.length;
    let seq;
    try {
      const stamped = require('../agent-runner/engine-completion').stampMonotonicSeq(lastSeq, frame.seq);
      // Live events are allocated here. Imported frames carry a cursor
      // which must retain gaps so a subscriber can detect missing history.
      seq = hasSourceSeq ? requested : stamped.seq;
    } catch (_) {
      seq = frame.seq != null ? Number(frame.seq) : lastSeq + 1;
      if (!Number.isFinite(seq) || seq !== lastSeq + 1) seq = lastSeq + 1;
    }
    const stamped = {
      ...frame,
      seq,
      id: seq,
      at: frame.at || Date.now(),
    };
    try {
      const nxt = require('../agent-runner/engine-next');
      const layer = require('../agent-runner/engine-layer');
      if (!hashes.has(key)) hashes.set(key, new Map());
      const store = hashes.get(key);
      layer.pruneHashTtl(store);
      const hash = nxt.eventContentHash(key, stamped);
      const dup = layer.rememberHashTtl(store, hash);
      if (dup.duplicate) return list.length;
    } catch (_) { /* fail-open */ }
    list.push(stamped);
    const beforeLen = list.length;
    try {
      const parity = require('../agent-runner/engine-parity');
      const capped = parity.dropOldestSse(list, max);
      if (capped && capped.dropped) list.splice(0, list.length, ...capped.frames);
      parity.watermarkLastEventId(watermarks, key, stamped.seq);
    } catch (_) { /* optional */ }
    rings.set(key, prune(list, Date.now()));
    if (meta.onStored) meta.onStored(stamped);
    try {
      const ops = require('../agent-runner/engine-ops');
      const kept = rings.get(key) || [];
      const dropped = Math.max(0, beforeLen - kept.length);
      if (dropped > 0) ops.recordReplayMetrics({ frames: kept, dropped, truncated: true });
    } catch (_) { /* optional */ }
    if (!meta.restoring) {
      // The KV adapter performs a read/merge/write. Serialize appends
      // from this instance so a burst does not lose earlier frames.
      const name = storageKey(key);
      const pending = (saving.get(name) || Promise.resolve()).then(() => {
        const dur = require('../agent-runner/engine-durability');
        return dur.persistEventFrame(dur.getSharedKv(), name, stamped);
      }).catch(() => 0);
      saving.set(name, pending);
      pending.then(() => { if (saving.get(name) === pending) saving.delete(name); });
    }
    return list.length;
  }

  // Never recover the old unscoped KV list under a new account. A caller
  // cannot change the owner by including it as request metadata.
  function storageKey(key) {
    return 'gw2-' + crypto.createHash('sha256').update(JSON.stringify([ownerOf(key), key])).digest('hex');
  }

  function canReplay(key, meta) {
    if (meta.actorUserId == null && !meta.requireOwner) return true;
    const owner = ownerOf(key);
    if (meta.ownerUserId && meta.ownerUserId !== owner) return false;
    return authorizeEventReplay({
      ownerUserId: owner, actorUserId: meta.actorUserId,
      sessionKnown: !!owner,
    }).allowed;
  }

  function replayFrom(sessionKey, lastId, meta = {}) {
    const key = String(sessionKey || '');
    if (!key || !canReplay(key, meta)) return [];
    const n = Number(lastId) || 0;
    const list = prune(rings.get(key) || [], Date.now());
    if (list.length) rings.set(key, list);
    const local = list.filter(f => f.seq > n);
    const { fillSseGaps } = require('../agent-runner/engine-hardening');
    return fillSseGaps(local, n).frames;
  }

  async function replayFromDurable(sessionKey, lastId, meta = {}) {
    const key = String(sessionKey || '');
    if (!key || !canReplay(key, meta)) return [];
    const name = storageKey(key);
    await saving.get(name);
    if (storageKey(key) !== name || !canReplay(key, meta)) return [];
    const local = replayFrom(key, lastId, meta);
    if (local.length && !local.some(f => f.type === 'sse_gap')) return local;
    try {
      const dur = require('../agent-runner/engine-durability');
      const frames = await dur.replayEventFrames(dur.getSharedKv(), name, lastId);
      if (storageKey(key) !== name || !canReplay(key, meta)) return [];
      const since = Date.now() - ttlMs;
      const valid = frames.filter(f => f && f.type !== 'sse_gap' && f.at >= since && Number.isSafeInteger(f.seq));
      if (!valid.length) return local;
      const bySeq = new Map(valid.map(f => [f.seq, f]));
      for (const f of local) if (f.type !== 'sse_gap') bySeq.set(f.seq, f);
      const { fillSseGaps } = require('../agent-runner/engine-hardening');
      return fillSseGaps([...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-max), lastId).frames;
    } catch { return local; }
  }

  function lastSeq(sessionKey) {
    const list = rings.get(String(sessionKey || '')) || [];
    if (!list.length) return 0;
    return Number(list[list.length - 1].seq) || 0;
  }

  function watermark(sessionKey) {
    try {
      const parity = require('../agent-runner/engine-parity');
      return parity.readWatermark(watermarks, sessionKey).seq;
    } catch (_) {
      return lastSeq(sessionKey);
    }
  }

  function size(sessionKey) {
    if (sessionKey == null) return rings.size;
    return (rings.get(String(sessionKey)) || []).length;
  }

  function clear(sessionKey) {
    if (sessionKey == null) {
      rings.clear();
      hashes.clear();
      owners.clear();
      watermarks.clear();
    } else {
      rings.delete(String(sessionKey));
      hashes.delete(String(sessionKey));
      owners.delete(String(sessionKey));
      watermarks.delete(String(sessionKey));
    }
  }

  function pruneHashes({ now = Date.now(), ttlMs, intervalMs } = {}) {
    let pruned = 0;
    let swept = false;
    try {
      const ops = require('../agent-runner/engine-ops');
      const due = ops.hashSweepDue(sweepState.lastSweepAt, { now, intervalMs });
      if (!due.due) return { pruned: 0, sessions: hashes.size, swept: false };
      swept = true;
      sweepState.lastSweepAt = now;
      const layer = require('../agent-runner/engine-layer');
      for (const store of hashes.values()) {
        const out = layer.pruneHashTtl(store, { now, ttlMs });
        pruned += Number(out && out.pruned) || 0;
      }
    } catch (_) { /* optional */ }
    return { pruned, sessions: hashes.size, swept };
  }

  const orphans = (function makeOrphans() {
    try { return require('../agent-runner/engine-control').createOrphanStreamRegistry(); }
    catch (_) { return { register() { return { ok: false }; }, beat() { return { ok: false }; }, close() { return { ok: false }; }, closeStale() { return { closed: 0 }; }, size() { return 0; } }; }
  }());

  function attachStream(sessionKey, closer) {
    return orphans.register(sessionKey, closer);
  }
  function beatStream(sessionKey) {
    return orphans.beat(sessionKey);
  }
  function reapOrphans(now) {
    return orphans.closeStale(now);
  }
  async function hydrate(sessionKey, lastId = 0, meta = {}) {
    const key = String(sessionKey || '');
    const name = storageKey(key);
    const remote = await replayFromDurable(key, lastId, meta);
    if (!key || storageKey(key) !== name || !canReplay(key, meta)) {
      return { ok: false, frames: [], replayed: 0, code: 'forbidden' };
    }
    for (const f of remote) {
      if (f.type !== 'sse_gap') remember(key, f, { restoring: true });
    }
    const frames = replayFrom(key, lastId, meta);
    return { ok: true, frames, replayed: frames.length, code: null };
  }

  return { remember, replayFrom, replayFromDurable, lastSeq, watermark, size, clear, pruneHashes, attachStream, beatStream, reapOrphans, hydrate, ownerOf, stampOwner };
}

module.exports = { createEventLog, DEFAULT_MAX, DEFAULT_TTL_MS };
