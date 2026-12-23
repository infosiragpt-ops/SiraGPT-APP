'use strict';

// Express-validator counts code points, but the stream registry, Stop
// and the message schema bound UTF-16 units. Use the same limit everywhere.
// Never trim a key down to a prefix: that can alias two different turns.
const MAX_IDEMPOTENCY_KEY_CHARS = 200;

function normalizeTurnIdentifier(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (!key || key.length > MAX_IDEMPOTENCY_KEY_CHARS) return null;
  // JSON and UTF-8 must round-trip without replacement characters. In
  // Unicode mode the surrogate range only matches an unpaired code unit.
  return /[\p{Cc}\p{Cs}]/u.test(key) ? null : key;
}

// Document receipt recovery sends the key as an HTTP header. Validate
// the same alphabet at reservation time as at lookup.
function normalizeDocumentKey(value) {
  const key = normalizeTurnIdentifier(value);
  return key && /^[A-Za-z0-9._~:/+=@-]+$/.test(key) ? key : null;
}

module.exports = { MAX_IDEMPOTENCY_KEY_CHARS, normalizeTurnIdentifier, normalizeDocumentKey };
