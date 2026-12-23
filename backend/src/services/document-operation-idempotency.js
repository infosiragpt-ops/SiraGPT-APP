'use strict';

const {
  computeBodyHash,
  createIdempotencyStore,
} = require('../middleware/idempotency');

const { documentArtifactId, documentArtifactSet } = require('./document-artifact-reference');

const DEFAULT_LOCK_MS = 15 * 60 * 1000;
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
let defaultStore = null;

function getDefaultStore() {
  if (!defaultStore) defaultStore = createIdempotencyStore(process.env);
  return defaultStore;
}

const { normalizeDocumentKey: normalizeKey } = require('../utils/turn-identifier');

function fingerprintBody(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return computeBodyHash(body);
  const copy = { ...body };
  delete copy.idempotencyKey;
  return computeBodyHash(copy);
}

function buildScopeKey(userId, route, normalizedKey) {
  return `document:${String(userId)}:${String(route)}:${normalizedKey}`;
}

function classifyExisting(existing, bodyHash, normalizedKey) {
  if (!existing) return { outcome: 'new', key: normalizedKey };
  if ((existing.bodyHash ?? null) !== (bodyHash ?? null)) {
    return { outcome: 'conflict', key: normalizedKey };
  }
  if (existing.state === 'unconfirmed'
      || (existing.state === 'pending' && existing.activeUntil && existing.activeUntil <= Date.now())) {
    return { outcome: 'unconfirmed', key: normalizedKey };
  }
  if (existing.state === 'final') {
    return { outcome: 'replay', key: normalizedKey, result: existing.result || null };
  }
  return { outcome: 'in_progress', key: normalizedKey };
}

/** Read-only probe used before quota enforcement so a completed retry is free. */
async function inspectDocumentOperation({
  userId,
  route = 'doc.generate',
  key,
  body,
  store = getDefaultStore(),
} = {}) {
  const normalizedKey = normalizeKey(key);
  if (!normalizedKey) return { outcome: key == null ? 'disabled' : 'invalid_key' };
  if (!userId) return { outcome: 'invalid_user' };
  const bodyHash = fingerprintBody(body);
  const existing = await store.get(buildScopeKey(userId, route, normalizedKey));
  return classifyExisting(existing, bodyHash, normalizedKey);
}

function durableFileUrl(file = {}) {
  for (const candidate of [file.downloadUrl, file.url]) {
    if (typeof candidate !== 'string') continue;
    const value = candidate.trim();
    if (!value || /^(?:data|blob):/i.test(value)) continue;
    if (value.startsWith('/') || /^https?:\/\//i.test(value)) return value;
  }
  return null;
}

function compactFile(source, format) {
  const durableUrl = source && typeof source === 'object'
    ? durableFileUrl(source)
    : null;
  const artifactId = durableUrl && source.type === 'doc' && documentArtifactId(source.artifactId);
  return source && typeof source === 'object'
    ? {
        id: source.id || null,
        ...(artifactId ? { artifactId } : {}),
        ...(source.type === 'doc' ? { type: 'doc' } : {}),
        url: durableUrl,
        downloadUrl: durableUrl,
        filename: source.filename || source.name || null,
        format: source.format || format || null,
        mime: source.mime || source.mimeType || null,
        sizeBytes: Number(source.sizeBytes || source.size) || null,
      }
    : null;
}

function compactResult(result = {}) {
  const content = typeof result.content === 'string' ? result.content.slice(0, 12_000) : '';
  const downloads = documentArtifactSet(result.files, result.file)
    ? result.files.map(item => compactFile(item, result.format)) : null;
  const file = downloads ? downloads[0] : compactFile(result.file, result.format);
  return {
    chatId: result.chatId || null,
    assistantMessageId: result.assistantMessageId || null,
    content,
    format: result.format || file?.format || null,
    file,
    ...(downloads ? { files: downloads } : {}),
    ...(result.partial === true ? { partial: true } : {}),
    assistantMessage: result.assistantMessageId ? {
      id: result.assistantMessageId,
      role: 'ASSISTANT',
      content,
      files: downloads || (file ? [file] : []),
    } : null,
    completedAt: new Date().toISOString(),
  };
}

function buildDocumentReplayFrame(result = {}) {
  const replay = result && typeof result === 'object' ? result : {};
  return {
    type: 'final',
    content: typeof replay.content === 'string' ? replay.content : '',
    file: replay.file && typeof replay.file === 'object' ? replay.file : null,
    ...(documentArtifactSet(replay.files, replay.file) ? { files: replay.files } : {}),
    ...(replay.partial === true ? { partial: true } : {}),
    format: replay.format || replay.file?.format || null,
    assistantMessage: replay.assistantMessage && typeof replay.assistantMessage === 'object'
      ? replay.assistantMessage
      : null,
    replayed: true,
  };
}

async function beginDocumentOperation({
  userId,
  route = 'doc.generate',
  key,
  body,
  store = getDefaultStore(),
  lockMs = DEFAULT_LOCK_MS,
  ttlSeconds = DEFAULT_TTL_SECONDS,
} = {}) {
  const normalizedKey = normalizeKey(key);
  if (!normalizedKey) return { outcome: key == null ? 'disabled' : 'invalid_key' };
  if (!userId) return { outcome: 'invalid_user' };

  const bodyHash = fingerprintBody(body);
  const scopeKey = buildScopeKey(userId, route, normalizedKey);
  if (!bodyHash) return { outcome: 'conflict', key: normalizedKey };
  const claim = await store.tryAcquire(scopeKey, bodyHash, lockMs);
  // The shared store may allow ordinary reads to proceed during an outage.
  // Starting a generator without a real claim would risk duplicating work.
  if (claim.uncoordinated || (!claim.acquired && !claim.existing)) {
    return { outcome: 'busy', key: normalizedKey };
  }

  if (!claim.acquired) {
    return classifyExisting(claim.existing || null, bodyHash, normalizedKey);
  }

  const leaseToken = claim.leaseToken || null;
  let settled = false;
  let dispatched = false;

  // A short lease is enough before quota admission. Once a chat producer
  // could have created a file, a missing transcript is *not* proof it never
  // ran. Retain only a hash, even when the process dies before finalizing.
  const releaseOrStop = async () => {
    if (!dispatched) return store.release(scopeKey, leaseToken);
    return store.putIfLease(scopeKey, leaseToken, { state: 'unconfirmed', bodyHash }, ttlSeconds);
  };
  return {
    outcome: 'acquired',
    key: normalizedKey,
    async sealForDispatch() {
      if (settled || dispatched || typeof store.putIfLease !== 'function') return false;
      const confirmed = await store.putIfLease(scopeKey, leaseToken, {
        state: 'pending', leaseToken, bodyHash, activeUntil: Date.now() + lockMs,
      }, ttlSeconds);
      dispatched = confirmed === true;
      return dispatched;
    },
    async complete(result) {
      if (settled) return;
      const compact = compactResult(result);
      // A data:/blob: URL only works in the originating browser response.
      // Caching it without its bytes would turn every retry for 24 hours into
      // a successful-looking but non-downloadable replay. Legacy standalone
      // calls release the claim. Sealed chat turns stay protected.
      if (result?.file && !compact.file?.downloadUrl) {
        settled = true;
        await releaseOrStop();
        return false;
      }
      try {
        // Finalization is compare-and-set. A worker whose lease expired must
        // never overwrite the newer retry's pending or final record.
        const stored = typeof store.putIfLease === 'function'
          ? await store.putIfLease(scopeKey, leaseToken, {
            state: 'final',
            bodyHash,
            result: compact,
          }, ttlSeconds)
          : false;
        if (stored === false) {
          await releaseOrStop();
          settled = true;
          return false;
        }
        settled = true;
        return true;
      } catch (error) {
        try { await releaseOrStop(); } catch { /* preserve original storage error */ }
        settled = true;
        throw error;
      }
    },
    async fail() {
      if (settled) return;
      settled = true;
      await releaseOrStop();
    },
  };
}

function _resetDefaultStoreForTests() {
  defaultStore = null;
}

module.exports = {
  beginDocumentOperation,
  inspectDocumentOperation,
  buildDocumentReplayFrame,
  compactResult,
  durableFileUrl,
  fingerprintBody,
  buildScopeKey,
  normalizeKey,
  DEFAULT_LOCK_MS,
  DEFAULT_TTL_SECONDS,
  _resetDefaultStoreForTests,
};
