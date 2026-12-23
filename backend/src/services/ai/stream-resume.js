'use strict';

/**
 * stream-resume — SSE resumption tokens for /api/ai/generate.
 *
 * MVP token-based resume layer that complements `stream-cache` (which
 * snapshots by chatId for reload). This module is keyed by an opaque
 * `streamId` (UUID) so a transient network drop can be recovered by
 * re-issuing the request with `Last-Event-ID: <streamId>:<position>`.
 *
 * Storage backends (in priority order):
 *  1. Injected redis client (ioredis-compatible — uses set/get/del with EX)
 *  2. process.env.REDIS_URL via lazy ioredis require
 *  3. In-process Map fallback (single-instance only — fine for MVP and tests)
 *
 * Records have chunks: string[], complete: boolean, error?: string, errorCode?: string and
 * optionally replaceAt, the 1-based position of the latest replacement.
 * Positions never shift. The route replays inclusively from the browser's
 * cursor or the last correction, whichever is newer. Earlier text is erased
 * in place when a correction arrives. Legacy records remain append-only.
 *
 * Failure policy: every Redis call is best-effort. A storage error
 * downgrades to "no resume available" — the request path is never broken.
 */

const configuredTtlSeconds = Number.parseInt(process.env.AI_STREAM_RESUME_TTL_SECONDS || '', 10);
// Long-running agent turns can spend hours thinking or executing tools without
// emitting content. Active owners renew this bounded lease independently of
// the browser socket (see touch()), so runtime is unbounded while terminal or
// abandoned records are reclaimed promptly.
const DEFAULT_TTL_SECONDS = Number.isFinite(configuredTtlSeconds) && configuredTtlSeconds >= 300
  ? configuredTtlSeconds
  : 10 * 60;
const DEFAULT_MAX_CHUNKS = 4000;    // hard cap per-stream to bound memory
const KEY_PREFIX = 'sira:sse-resume:';
// Hard cap on distinct sessions held in the in-process fallback Map so an
// abandoned-stream leak (open → drop → never resumed) can't grow unbounded.
// Oldest-expiring entries are evicted first when over the cap.
const DEFAULT_MAX_MEMORY_ENTRIES = 5000;
const SWEEP_INTERVAL_MS = 60 * 1000; // proactive expiry sweep cadence

let _injectedRedis = null;
let _ioredisClient = null;
let _nowFn = () => Date.now();
const _memoryStore = new Map(); // streamId -> { record, expiresAt }

// ─── Per-streamId serialization ────────────────────────────────────────
// open(persist)/append/complete/fail/destroy each do a read-modify-write
// across an `await` (memory + best-effort Redis). The resume handler fires
// append() fire-and-forget per content frame, so many can be in flight at
// once on the same streamId, and complete()/fail() can race them. Without
// serialization, two concurrent ops read the same snapshot and the later
// write clobbers the earlier (lost chunk / resurrected `complete:false`),
// corrupting the replay tail a reconnecting client sees. We chain every
// mutating op per streamId onto a tail promise so they run strictly in the
// order they were invoked. The chain map is pruned when it drains.
const _opChains = new Map(); // streamId -> Promise (tail of the op queue)

function _runExclusive(streamId, fn) {
  const prev = _opChains.get(streamId) || Promise.resolve();
  // Never let a rejected predecessor break the chain — settle then run.
  const next = prev.then(() => fn(), () => fn());
  // Track the tail; prune when this op is the last one standing.
  _opChains.set(streamId, next);
  const release = () => {
    if (_opChains.get(streamId) === next) _opChains.delete(streamId);
  };
  next.then(release, release);
  return next;
}

let _sweepTimer = null;

function _sweepExpired() {
  const now = _now();
  for (const [id, entry] of _memoryStore) {
    if (entry.expiresAt < now) _memoryStore.delete(id);
  }
}

function _ensureSweeper() {
  if (_sweepTimer) return;
  _sweepTimer = setInterval(_sweepExpired, SWEEP_INTERVAL_MS);
  // Don't keep the event loop alive just for the sweep.
  if (_sweepTimer && typeof _sweepTimer.unref === 'function') _sweepTimer.unref();
}

function _now() { return _nowFn(); }

function _setInjectedRedis(client) {
  // Test seam — pass an ioredis-compatible fake.
  _injectedRedis = client;
}

function _setNowForTests(nowFn) {
  _nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
}

function _resetForTests() {
  _injectedRedis = null;
  _ioredisClient = null;
  _memoryStore.clear();
  _opChains.clear();
  _nowFn = () => Date.now();
  if (_sweepTimer) {
    clearInterval(_sweepTimer);
    _sweepTimer = null;
  }
}

function _getRedis() {
  if (_injectedRedis) return _injectedRedis;
  if (_ioredisClient) return _ioredisClient;
  if (!process.env.REDIS_URL) return null;
  try {
    const IORedis = require('ioredis');
    _ioredisClient = new IORedis(process.env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      connectTimeout: 2000,
    });
    _ioredisClient.on('error', () => { /* swallowed — best effort */ });
    return _ioredisClient;
  } catch {
    return null;
  }
}

function _memoryGet(streamId) {
  const entry = _memoryStore.get(streamId);
  if (!entry) return null;
  if (entry.expiresAt < _now()) {
    _memoryStore.delete(streamId);
    return null;
  }
  return entry.record;
}

function _memorySet(streamId, record, ttlSeconds) {
  _ensureSweeper();
  _memoryStore.set(streamId, {
    record,
    expiresAt: _now() + (ttlSeconds * 1000),
  });
  // Bound the fallback store. Drop already-expired entries first; if still
  // over the cap, evict the soonest-to-expire sessions. The live stream's
  // record was just (re)inserted so it is the freshest and never evicted
  // for a single overflowing insert.
  if (_memoryStore.size > DEFAULT_MAX_MEMORY_ENTRIES) {
    _sweepExpired();
    if (_memoryStore.size > DEFAULT_MAX_MEMORY_ENTRIES) {
      const victims = [];
      for (const [id, entry] of _memoryStore) {
        if (id === streamId) continue;
        victims.push([id, entry.expiresAt]);
      }
      victims.sort((a, b) => a[1] - b[1]);
      const toDrop = _memoryStore.size - DEFAULT_MAX_MEMORY_ENTRIES;
      for (let i = 0; i < toDrop && i < victims.length; i += 1) {
        _memoryStore.delete(victims[i][0]);
      }
    }
  }
}

async function _redisLookup(streamId) {
  const redis = _getRedis();
  if (!redis) return { record: null, storeError: false };
  try {
    const raw = await redis.get(`${KEY_PREFIX}${streamId}`);
    if (!raw) return { record: null, storeError: false };
    return { record: JSON.parse(raw), storeError: false };
  } catch {
    return { record: null, storeError: true };
  }
}

async function _redisGet(streamId) {
  return (await _redisLookup(streamId)).record;
}

async function _redisSet(streamId, record, ttlSeconds) {
  const redis = _getRedis();
  if (!redis) return false;
  try {
    await redis.set(`${KEY_PREFIX}${streamId}`, JSON.stringify(record), 'EX', ttlSeconds);
    return true;
  } catch {
    return false;
  }
}

async function _redisDel(streamId) {
  const redis = _getRedis();
  if (!redis) return false;
  try {
    await redis.del(`${KEY_PREFIX}${streamId}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse a `Last-Event-ID` header into { streamId, position }.
 * Accepts either `<streamId>` (position=0) or `<streamId>:<position>`.
 * Returns null on malformed input.
 */
function parseLastEventId(header) {
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx === -1) {
    return { streamId: trimmed, position: 0 };
  }
  const streamId = trimmed.slice(0, colonIdx);
  const posStr = trimmed.slice(colonIdx + 1);
  const position = Number.parseInt(posStr, 10);
  if (!streamId || !Number.isFinite(position) || position < 0) return null;
  return { streamId, position };
}

/**
 * Generate a fresh streamId. Uses crypto.randomUUID() when available.
 */
function generateStreamId() {
  try {
    return require('crypto').randomUUID();
  } catch {
    return `sse-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Create or open a resumable session.
 * - If `streamId` is given and a record exists, returns the existing record so
 *   the caller can replay chunks from `position` and continue appending.
 * - Otherwise creates an empty record under a fresh id.
 *
 * @returns {Promise<{ streamId, record, isResume }>}
 */
async function open({ streamId = null, ttlSeconds = DEFAULT_TTL_SECONDS, getReplayCreatedAt = null } = {}) {
  if (streamId) {
    const fromMem = _memoryGet(streamId);
    if (fromMem) return { streamId, record: fromMem, isResume: true };
    const fromRedis = await _redisGet(streamId);
    if (fromRedis) return { streamId, record: fromRedis, isResume: true };
  }
  const id = streamId || generateStreamId();
  const record = { chunks: [], complete: false, error: null, ttlSeconds };
  // Only the original owner can opt in. Never upgrade an existing or
  // legacy session on read, retry, append or renewal.
  if (getReplayCreatedAt) record.getReplayCreatedAt = getReplayCreatedAt;
  // Persist initial empty record so a fast reconnect finds it
  _memorySet(id, record, ttlSeconds);
  await _redisSet(id, record, ttlSeconds);
  return { streamId: id, record, isResume: false };
}

/**
 * Look up an existing session without creating one.
 *
 * Memory is checked first because the active owner updates it synchronously
 * before its best-effort Redis write settles. A Redis read is only a fallback
 * for another process; its failure is surfaced to explicit resume callers so
 * they cannot accidentally fall through into a new generation.
 *
 * @returns {Promise<{streamId, record: object|null, found: boolean, storeError: boolean}>}
 */
async function openExisting({ streamId } = {}) {
  if (!streamId) return { streamId: null, record: null, found: false, storeError: false, isResume: true };
  const fromMem = _memoryGet(streamId);
  if (fromMem) {
    return { streamId, record: fromMem, found: true, storeError: false, isResume: true };
  }
  const fromRedis = await _redisLookup(streamId);
  if (fromRedis.record) {
    return { streamId, record: fromRedis.record, found: true, storeError: false, isResume: true };
  }
  return { streamId, record: null, found: false, storeError: fromRedis.storeError, isResume: true };
}

// Before the count was verified at completion, a record exactly at the cap
// could be a truncated prefix. Only a live owner or the final count can
// disambiguate it. Older, shorter records remain readable.
function isReplayDegraded(record, active) {
  if (active?.resumeDegraded || record?.resumeDegraded || !Array.isArray(record?.chunks)) return true;
  const count = record.chunks.length;
  if (count > DEFAULT_MAX_CHUNKS) return true;
  for (const chunk of record.chunks) if (typeof chunk !== 'string') return true;
  if (record.completedChunks != null) return record.complete !== true || record.completedChunks !== count;
  if (count < DEFAULT_MAX_CHUNKS) return false;
  return !(active && active.nextPosition === count && !active.resumeDegraded);
}

// Never replay a discarded draft: the missing frame may be a replacement.
// Keep the error on disk for older replicas that do not know this flag.
function degradeRecord(record) {
  record.resumeDegraded = true;
  record.complete = false;
  record.chunks = [];
  delete record.completedChunks;
  delete record.replaceAt;
  if (!record.error) record.error = 'stream_resume_degraded';
}

async function markDegraded(streamId, { ttlSeconds = DEFAULT_TTL_SECONDS } = {}) {
  if (!streamId) return;
  return _runExclusive(streamId, async () => {
    const record = _memoryGet(streamId) || await _redisGet(streamId) || { ttlSeconds };
    degradeRecord(record);
    _memorySet(streamId, record, ttlSeconds);
    await _redisSet(streamId, record, ttlSeconds);
  });
}

/** Append a chunk. An assigned position prevents a lost write shifting later ids. */
async function _appendImpl(streamId, chunk, ttlSeconds, replace, position) {
  let record = _memoryGet(streamId) || await _redisGet(streamId);
  if (!record) {
    record = { chunks: [], complete: false, error: null, ttlSeconds };
  }
  if (record.complete || record.resumeDegraded || typeof chunk !== 'string' || (!chunk && !replace)) {
    return record.chunks?.length || 0;
  }
  if (!Array.isArray(record.chunks) || record.chunks.length >= DEFAULT_MAX_CHUNKS
    || (position != null && position !== record.chunks.length + 1)) {
    degradeRecord(record);
  } else {
    if (replace) {
      // Keep IDs monotone for already-connected readers. Never replay the
      // discarded draft, even when a provider deliberately clears it to ''.
      record.chunks.fill('');
      record.replaceAt = record.chunks.length + 1;
    }
    record.chunks.push(chunk);
  }
  _memorySet(streamId, record, ttlSeconds);
  // Best-effort persistence — serialized per streamId so the read-modify-write
  // above can't be clobbered by a concurrent append/complete/fail.
  await _redisSet(streamId, record, ttlSeconds);
  return record.chunks.length;
}

async function append(streamId, chunk, { ttlSeconds = DEFAULT_TTL_SECONDS, replace = false, position } = {}) {
  if (!streamId) return 0;
  return _runExclusive(streamId, () => _appendImpl(streamId, chunk, ttlSeconds, replace === true, position));
}

/**
 * Renew an active stream's resumability lease without adding a content frame.
 * This is deliberately independent of res.write: a detached browser socket
 * must not make a still-running owner lose its Last-Event-ID record.
 */
async function _touchImpl(streamId, ttlSeconds) {
  const record = _memoryGet(streamId) || await _redisGet(streamId);
  if (!record) return false;
  const effectiveTtl = Number.isFinite(ttlSeconds) && ttlSeconds > 0
    ? ttlSeconds
    : (Number.isFinite(record.ttlSeconds) && record.ttlSeconds > 0
      ? record.ttlSeconds
      : DEFAULT_TTL_SECONDS);
  record.ttlSeconds = effectiveTtl;
  _memorySet(streamId, record, effectiveTtl);
  await _redisSet(streamId, record, effectiveTtl);
  return true;
}

async function touch(streamId, options = {}) {
  if (!streamId) return false;
  return _runExclusive(streamId, () => _touchImpl(streamId, options.ttlSeconds));
}

/**
 * Mark the session complete (graceful end of stream). Caller may also
 * delete the record afterwards to release storage early.
 */
async function _completeImpl(streamId, ttlSeconds, stoppedByUser, expectedChunks, resumeDegraded) {
  const stored = _memoryGet(streamId) || await _redisGet(streamId);
  if (!stored && !resumeDegraded && expectedChunks == null) return;
  const record = stored || { ttlSeconds };
  // Even if the earlier warning write failed or this process evicted its
  // prefix, the owner's terminal snapshot cannot certify a partial record.
  if (resumeDegraded || record.resumeDegraded || !Array.isArray(record.chunks)
    || (expectedChunks != null && expectedChunks !== record.chunks.length)) {
    degradeRecord(record);
  } else {
    record.complete = true;
    if (expectedChunks != null) record.completedChunks = expectedChunks;
  }
  if (stoppedByUser === true) record.stoppedByUser = true;
  _memorySet(streamId, record, ttlSeconds);
  await _redisSet(streamId, record, ttlSeconds);
}

async function complete(streamId, {
  ttlSeconds = DEFAULT_TTL_SECONDS, stoppedByUser = false, expectedChunks, resumeDegraded = false,
} = {}) {
  if (!streamId) return;
  // Serialized after any in-flight appends so it can't read a pre-append
  // snapshot and a late append can't resurrect complete:false on Redis.
  return _runExclusive(streamId, () => _completeImpl(streamId, ttlSeconds, stoppedByUser, expectedChunks, resumeDegraded));
}

/**
 * Record a fatal stream error. Resumes that hit this will see it and
 * surface to the client.
 */
const PUBLIC_CODES = new Set([
  'E_CONTEXT_UNAVAILABLE', 'E_TIMEOUT', 'E_PROVIDER', 'E_GITHUB_CONNECT', 'E_SANDBOX',
  'turn_unconfirmed', 'E_PARAMS', 'E_QUOTA', 'E_CONTENT', 'provider_unavailable', 'connection_unavailable',
]);
async function _failImpl(streamId, message, ttlSeconds, code) {
  let record = _memoryGet(streamId) || await _redisGet(streamId);
  if (!record) {
    record = { chunks: [], complete: false, error: null, ttlSeconds };
  }
  record.error = String(message || 'stream_failed');
  if (PUBLIC_CODES.has(code)) record.errorCode = code;
  else delete record.errorCode;
  _memorySet(streamId, record, ttlSeconds);
  await _redisSet(streamId, record, ttlSeconds);
}

async function fail(streamId, message, { ttlSeconds = DEFAULT_TTL_SECONDS, code } = {}) {
  if (!streamId) return;
  return _runExclusive(streamId, () => _failImpl(streamId, message, ttlSeconds, code));
}

async function destroy(streamId) {
  if (!streamId) return;
  // Serialize the delete behind any in-flight appends so a late append's
  // write can't re-create the record after destroy.
  return _runExclusive(streamId, async () => {
    _memoryStore.delete(streamId);
    await _redisDel(streamId);
  });
}

/**
 * Load a record without mutating it. Used by the resume handler to
 * replay chunks before re-attaching upstream.
 */
async function load(streamId) {
  if (!streamId) return null;
  return _memoryGet(streamId) || await _redisGet(streamId);
}

module.exports = {
  open,
  openExisting,
  append,
  markDegraded,
  isReplayDegraded,
  touch,
  complete,
  fail,
  destroy,
  load,
  parseLastEventId,
  generateStreamId,
  DEFAULT_TTL_SECONDS,
  DEFAULT_MAX_CHUNKS,
  // Test seams
  _setInjectedRedis,
  _setNowForTests,
  _resetForTests,
};
