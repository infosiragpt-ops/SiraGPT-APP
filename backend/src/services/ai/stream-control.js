'use strict';

// These are process-local handles. The separately signed replay cursor and
// the durable turn identity never grant access to an abort controller.
const { normalizeTurnIdentifier } = require('../../utils/turn-identifier');
const STREAM_SCOPES = Object.freeze(['chat', 'document', 'webdev', 'image']);

function streamControlKey(userId, streamId, chatId, scope = 'chat') {
  const stream = normalizeTurnIdentifier(streamId);
  if (!userId || !stream ||
      (chatId != null && typeof chatId !== 'string') || !STREAM_SCOPES.includes(scope)) return null;
  return JSON.stringify([String(userId), stream, String(chatId || '').trim(), scope]);
}

function resolveStreamControl(registry, { userId, streamId, chatId, scope }) {
  const none = { key: null, controller: null, ambiguous: false };
  if (!streamControlKey(userId, streamId, chatId, scope ?? 'chat')) return none;
  let match = none;
  if (chatId) {
    // Constant-time exact lookups. Old clients don't specify a scope. Never
    // pick a winner by insertion order if both a chat and a document match.
    for (const kind of scope ? [scope] : STREAM_SCOPES) {
      const key = streamControlKey(userId, streamId, chatId, kind);
      const controller = registry.get(key);
      if (!controller) continue;
      if (match.controller) return { ...none, ambiguous: true };
      match = { controller, key, ambiguous: false };
    }
  } else {
    // Legacy stream-only Stop can still interrupt a unique response. Match
    // the entire pair of JSON fields, even when an id contains delimiters.
    const prefix = JSON.stringify([String(userId), streamId.trim()]).slice(0, -1) + ',';
    for (const [key, controller] of registry) {
      if (!key.startsWith(prefix) || (scope && !key.endsWith(',' + JSON.stringify(scope) + ']'))) continue;
      if (match.controller) return { ...none, ambiguous: true };
      match = { controller, key, ambiguous: false };
    }
  }
  return match;
}

module.exports = { streamControlKey, resolveStreamControl, STREAM_SCOPES };
