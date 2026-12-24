'use strict';

/**
 * 3H-BE-012 — Hermes idea rewritten: searchable memory that survives process restart.
 * 3H2-BE-018 leftover: actual search, TTL prune, never cross-user.
 * File under /app/data (scheduler_data volume). Scoped by userId. Never throws.
 */

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');

const DEFAULT_PATH = process.env.SIRAGPT_MEMORY_SEARCH_PATH || '/app/data/memory-search.json';
const MAX_PER_USER = 200;
const MAX_TEXT = 4000;
const MAX_QUERY_CHARS = 200;
const MAX_ITEMS_PER_USER = 200;
const MAX_CHAT_ID_CHARS = 128;
const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

// Reads may fall back to no hits. Mutations must distinguish a missing
// index from a corrupt/unreadable one, as the same file holds other owners.
function readIndex(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return Object.create(null);
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('index_invalid');
  return Object.assign(Object.create(null), parsed);
}

function loadIndex(file = DEFAULT_PATH) {
  try { return readIndex(file); }
  catch { return Object.create(null); }
}

function saveIndex(index, file = DEFAULT_PATH) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(index), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* no temporary file */ }
    return false;
  }
}

function mutate(file, fn, failed) {
  const lock = file + '.lock';
  let fd;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fd = fs.openSync(lock, 'wx', 0o600);
    const index = readIndex(file);
    const { response, changed } = fn(index);
    if (changed && !saveIndex(index, file)) return failed;
    return response;
  } catch { return failed; }
  finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* keep cleanup independent */ }
      try { fs.unlinkSync(lock); } catch { /* later writers fail closed */ }
    }
  }
}

function pruneUserList(list, now = Date.now(), ttlMs = DEFAULT_TTL_MS) {
  const arr = (Array.isArray(list) ? list : []).filter((e) => e && (now - Number(e.at || 0)) <= ttlMs);
  if (arr.length > MAX_ITEMS_PER_USER) return arr.slice(arr.length - MAX_ITEMS_PER_USER);
  return arr;
}

function persistEpisode({ userId, chatId = null, text, file = DEFAULT_PATH } = {}) {
  // 3H3-BE-017 leftover: cap per-user episodes (TTL prune already shipped).
  const uid = String(userId || '').trim();
  const rawText = String(text || '').trim();
  if (!uid) return { indexed: 0, error: 'user_required' };
  if (require('./memory/erasure').erasing(uid)) return { indexed: 0, persisted: false, error: 'memory_clear_in_progress' };
  if (!rawText) return { indexed: 0, error: 'empty_text' };
  // 3H15 leftover: oversized text fail-closed (never silent slice into identity).
  if (rawText.length > MAX_TEXT) return { indexed: 0, error: 'payload_too_long' };
  const body = rawText;
  const cidRaw = chatId == null || chatId === '' ? null : String(chatId);
  // 3H15 leftover: oversized chatId fail-closed (never identity).
  if (cidRaw && cidRaw.length > MAX_CHAT_ID_CHARS) return { indexed: 0, error: 'chat_id_too_long' };
  const cid = cidRaw;
  const failed = { indexed: 0, persisted: false, error: 'memory_persist_failed' };
  return mutate(file, index => {
    if (Object.hasOwn(index, uid) && !Array.isArray(index[uid])) return { response: failed };
    const list = pruneUserList(index[uid]);
    const last = list.at(-1);
    if (last?.userId === uid && last.text === body && String(last.chatId || '') === String(cid || '')) {
      return { response: { indexed: 0, duplicate: true, size: list.length, persisted: true } };
    }
    list.push({ userId: uid, chatId: cid, text: body, at: Date.now() });
    index[uid] = pruneUserList(list);
    return { changed: true, response: { indexed: 1, size: index[uid].length, persisted: true } };
  }, failed);
}

function loadUserEpisodes(userId, file = DEFAULT_PATH) {
  const uid = String(userId || '').trim();
  if (!uid || require('./memory/erasure').erasing(uid)) return [];
  // Reading a stale snapshot must never write a forgotten fact back.
  return pruneUserList(loadIndex(file)[uid]).filter(e => e.userId === uid);
}

function searchUserEpisodes({ userId, query, limit = 8, chatId = null, file = DEFAULT_PATH } = {}) {
  const uid = String(userId || '').trim();
  if (!uid) return [];
  const q = String(query || '').trim().toLowerCase().slice(0, MAX_QUERY_CHARS);
  if (!q) return [];
  const terms = q.split(/\s+/).filter((t) => t.length >= 2).slice(0, 8);
  const list = loadUserEpisodes(uid, file);
  const cid = chatId == null || chatId === '' ? null : String(chatId);
  const scored = [];
  for (const ep of list) {
    if (ep && ep.userId && ep.userId !== uid) continue; // never cross-user
    if (cid && String(ep.chatId || '') !== cid) continue;
    const hay = String(ep && ep.text || '').toLowerCase();
    let score = 0;
    for (const t of terms) {
      let idx = 0;
      while ((idx = hay.indexOf(t, idx)) !== -1) { score += 1; idx += t.length; }
    }
    if (score > 0) scored.push({ ...ep, score });
  }
  scored.sort((a, b) => (b.score - a.score) || (b.at - a.at));
  return scored.slice(0, Math.max(1, Math.min(40, Number(limit) || 8)));
}

function deleteUserEpisodes({ userId, chatId = null, file = DEFAULT_PATH } = {}) {
  const uid = String(userId || '').trim();
  if (!uid) return { deleted: 0, error: 'user_required' };
  const cid = chatId == null || chatId === '' ? null : String(chatId);
  const failed = { deleted: 0, ok: false, error: 'memory_delete_failed' };
  const ok = deleted => ({ ok: true, deleted, userId: uid, chatId: cid });
  try {
    // A vault-only deployment need not provision a gateway memory directory.
    fs.statSync(file);
  } catch (error) {
    if (error.code === 'ENOENT' && !fs.existsSync(file + '.lock')) return ok(0);
    return failed;
  }
  return mutate(file, index => {
    if (!Object.hasOwn(index, uid)) return { response: ok(0) };
    const list = index[uid];
    if (!Array.isArray(list)) return { response: failed };
    const kept = cid ? list.filter(e => String(e && e.chatId || '') !== cid) : [];
    if (kept.length) index[uid] = kept;
    else delete index[uid];
    return { changed: true, response: ok(list.length - kept.length) };
  }, failed);
}

module.exports = {
  persistEpisode,
  loadUserEpisodes,
  searchUserEpisodes,
  deleteUserEpisodes,
  pruneUserList,
  loadIndex,
  saveIndex,
  DEFAULT_PATH,
  MAX_PER_USER,
  MAX_QUERY_CHARS,
  MAX_TEXT,
  MAX_CHAT_ID_CHARS,
  DEFAULT_TTL_MS,
};
