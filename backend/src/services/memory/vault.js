'use strict';

/**
 * memory/vault — the ONE canonical user memory, Claude-Code style.
 *
 *   index always loaded   → buildIndexBlock(userId): a compact, always-on
 *                           system-prompt block (topics + the most important
 *                           entries) that tells the model what it knows and
 *                           how to open more.
 *   topic files on demand → readTopic(userId, topic): the full entries of one
 *                           topic, fetched only when the model asks.
 *   agentic search        → grep(userId, query): exact/lexical first;
 *                           search() adds the vector rung ONLY when the corpus
 *                           no longer fits the grep budget.
 *   same-conversation     → write()/forget() are deliberate, guarded writes
 *   writes                  the model (memory_write tool) and the extractor
 *                           both use; recordFacts() is the extractor sink.
 *
 * Storage: the existing `user_memories` table (Prisma `UserMemory`), which is
 * durable, per-user, unique on (userId, contentHash) and already indexed by
 * (userId, category). `category` == topic. No schema change.
 *
 * Recall in a chat degrades gracefully. Explicit settings reads surface
 * unavailability, so an outage cannot look like an empty account.
 */

const { randomUUID } = require('node:crypto');
const { validSearchQuery, lexicalRows } = require('./lexical-query');
const { fold, linkText, factKey, digest, contentHash, legacyVectorHash } = require('./fact-identity');
const history = require('./history-store');

const TOPICS = Object.freeze({
  personal: 'Datos personales',
  preference: 'Preferencias',
  work: 'Trabajo y contexto',
  project: 'Proyectos',
  people: 'Personas',
  decision: 'Decisiones',
  tool: 'Herramientas',
  instruction: 'Instrucciones',
  knowledge: 'Conocimiento',
});
const TOPIC_ALIASES = Object.freeze({
  identity: 'personal', perfil: 'personal', profile: 'personal', datos: 'personal',
  preferencias: 'preference', preferences: 'preference', gusto: 'preference',
  trabajo: 'work', empresa: 'work', job: 'work', context: 'work', contexto: 'work',
  proyecto: 'project', proyectos: 'project', projects: 'project',
  persona: 'people', personas: 'people', person: 'people', contacts: 'people',
  decisiones: 'decision', decisions: 'decision', decision: 'decision',
  herramienta: 'tool', herramientas: 'tool', tools: 'tool', stack: 'tool',
  instrucciones: 'instruction', instructions: 'instruction', rule: 'instruction', regla: 'instruction',
  general: 'knowledge', conocimiento: 'knowledge', fact: 'knowledge', hecho: 'knowledge',
});

const MAX_ENTRY_CHARS = 400;
const MIN_ENTRY_CHARS = 3;
const validQuery = value => validSearchQuery(value, MAX_ENTRY_CHARS);
const DEFAULT_INDEX_LINES = 12;
const DEFAULT_INDEX_MAX_CHARS = 1800;
const WRITE_WINDOW_MS = 10 * 60 * 1000;
const WRITE_WINDOW_MAX = 60;

const deps = { prisma: null, log: console };
const writeWindows = new Map(); // userId → timestamps
const legacyImported = new Map();
const erasure = require('./erasure');

function setDeps(next = {}) { Object.assign(deps, next); }
function resetForTests() { deps.prisma = null; writeWindows.clear(); legacyImported.clear(); }

function prisma() {
  if (deps.prisma) return deps.prisma;
  try {
    // eslint-disable-next-line global-require
    deps.prisma = require('../../config/database');
  } catch (err) {
    deps.log.warn?.('[memory-vault] prisma unavailable');
    deps.prisma = null;
  }
  return deps.prisma;
}

function grepMaxChars(env = process.env) {
  const n = Number(env.SIRAGPT_MEMORY_GREP_MAX_CHARS);
  return Number.isFinite(n) && n >= 2000 ? n : 24000;
}

function normalizeTopic(topic) {
  const t = String(topic || '').toLowerCase().trim();
  if (!t) return 'knowledge';
  if (Object.hasOwn(TOPICS, t)) return t;
  return Object.hasOwn(TOPIC_ALIASES, t) ? TOPIC_ALIASES[t] : 'knowledge';
}

function topicLabel(topic) { return TOPICS[normalizeTopic(topic)] || topic; }

function cleanText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_ENTRY_CHARS);
}

// Recognize a pre-existing folded URL only if the full text and owner agree.
// A differently cased sibling must not reinforce or replace that old row.
function legacyLink(db, userId, text) {
  if (!linkText(text)) return null;
  return db.userMemory.findFirst({
    where: { userId, content: text, contentHash: digest(fold(text)), ...VAULT_ROW_WHERE },
    select: BASE_SELECT,
  });
}

function neutralize(text) {
  return String(text || '').replace(/[\r\n]+/g, ' ').replace(/</g, '‹').replace(/>/g, '›').trim();
}

function looksLikePii(text) {
  try {
    // eslint-disable-next-line global-require
    return require('../memory-document').looksLikePii(text);
  } catch { return false; }
}

// Distinct from contentHash: this guards exactly what was reviewed,
// including accents, letter case and category, for one account and row.
function entryRevision(userId, entry) {
  return digest(JSON.stringify(['v1', userId, entry.id, entry.createdAt, entry.updatedAt,
    entry.text, entry.category, entry.source]));
}

function toEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    text: row.content,
    category: normalizeTopic(row.category),
    topic: normalizeTopic(row.category),
    source: row.source || null,
    importance: Number(row.importanceScore || 0),
    confidence: Number(row.confidence || 0),
    createdAt: row.createdAt ? new Date(row.createdAt).getTime() : null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).getTime() : null,
  };
}

// cross-chat-retrieval.js stores RAW conversation turns in the same table
// (source `chat:<id>`, importance 0.1) for similarity recall. They are not
// facts about the user and must never surface in the index or the tools.
const TURN_CATEGORIES = ['conversation-turn-user', 'conversation-turn-assistant', 'chat_turn_user', 'chat_turn_assistant'];
const VAULT_ROW_WHERE = Object.freeze({
  AND: [
    { OR: [{ source: null }, { NOT: { source: { startsWith: 'chat:' } } }] },
    { OR: [{ category: null }, { NOT: { category: { in: TURN_CATEGORIES } } }] },
  ],
});

const BASE_SELECT = { id: true, userId: true, content: true, category: true, importanceScore: true, confidence: true, source: true, createdAt: true, updatedAt: true, contentHash: true };

async function listRows(userId, { topic = null, limit = 500, strict = false } = {}) {
  const db = prisma();
  if (!db || !userId) {
    if (strict) throw new Error('memory_unavailable');
    return [];
  }
  try {
    return await db.userMemory.findMany({
      where: { userId, ...VAULT_ROW_WHERE, ...(topic ? { category: normalizeTopic(topic) } : {}) },
      select: BASE_SELECT,
      orderBy: [{ importanceScore: 'desc' }, { updatedAt: 'desc' }],
      take: Math.max(1, Math.min(2000, limit)),
    });
  } catch (err) {
    if (strict) throw new Error('memory_unavailable');
    deps.log.warn?.('[memory-vault] list unavailable');
    return [];
  }
}

async function list(userId, opts = {}) {
  return (await listRows(userId, opts)).map(toEntry);
}

async function stats(userId) {
  return summarize(await listRows(userId, { limit: 2000 }));
}

function summarize(rows) {
  const byCategory = {};
  let chars = 0;
  for (const r of rows) {
    const t = normalizeTopic(r.category);
    byCategory[t] = (byCategory[t] || 0) + 1;
    chars += String(r.content || '').length;
  }
  return { total: rows.length, byCategory, chars };
}

function renderMarkdown(entries) {
  const groups = new Map();
  for (const e of entries) {
    const t = normalizeTopic(e.topic || e.category);
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(e);
  }
  const lines = ['# Memoria de SiraGPT sobre ti', ''];
  for (const [t, items] of groups) {
    lines.push(`## ${topicLabel(t)} (${items.length})`);
    for (const e of items) lines.push(`- ${e.text}`);
    lines.push('');
  }
  return lines.join('\n').trim();
}

/** Route/UI contract of the legacy memory document: { entries, markdown, stats }. */
async function getDocument(userId) {
  await importLegacy(userId, { strict: true });
  const rows = await listRows(userId, { limit: 2000, strict: true });
  const entries = rows.map(toEntry);
  const s = summarize(rows);
  return { entries, markdown: renderMarkdown(entries), stats: { total: s.total, byCategory: s.byCategory } };
}

/** A status check never requests the text or the raw chat records. */
async function countEntries(userId) {
  const db = prisma();
  if (!db || !userId) throw new Error('memory_unavailable');
  return db.userMemory.count({ where: { userId, ...VAULT_ROW_WHERE } });
}

// Match the reader's indexed prefixes as well as its public URL checks.
// This only parses the address. No DNS lookup or request occurs on save.
function savedLinkAddress(content) {
  if (!/^https?:\/\//.test(content) || !linkText(content) || content.length > MAX_ENTRY_CHARS ||
      /[\s#\\<>\u202a-\u202e\u2066-\u2069]/u.test(content)) return null;
  const { publicAddress } = require('../web/public-target');
  const url = publicAddress(content);
  return url && url.href.length <= MAX_ENTRY_CHARS ? url.href : null;
}

/** Reader bookmarks live in explicit work memories. This read cannot import
 * older settings, load chat turns, increment counters or contact a URL. */
async function savedLinks(userId) {
  const db = prisma();
  if (!db || !userId) throw new Error('memory_unavailable');
  const limit = 100;
  // A note starting with an address is not necessarily a bookmark. Bound
  // work separately from the visible limit (4 queries, 512 candidates plus
  // one lookahead). Only the validated, distinct URLs leave this service.
  const batchSize = 128;
  const maxBatches = 4;
  const links = new Set();
  let cursor;
  for (let batch = 0; batch < maxBatches; batch++) {
    const rows = await db.userMemory.findMany({
      where: { userId, source: 'manual', category: 'work', OR: [
        { content: { startsWith: 'https://' } }, { content: { startsWith: 'http://' } },
      ], ...(cursor && { AND: [{ OR: [
        { updatedAt: { lt: cursor.updatedAt } },
        { updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
      ] }] }) },
      select: { id: true, updatedAt: true, content: true },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: batch === maxBatches - 1 ? batchSize + 1 : batchSize,
    });
    for (const { content } of rows.slice(0, batchSize)) {
      const url = savedLinkAddress(content);
      if (!url || links.has(url)) continue;
      if (links.size === limit) return { links: [...links], truncated: true };
      links.add(url);
    }
    if (rows.length < batchSize || (batch === maxBatches - 1 && rows.length === batchSize)) {
      return { links: [...links], truncated: false };
    }
    cursor = rows[rows.length - 1];
  }
  return { links: [...links], truncated: true };
}

async function readTopic(userId, topic, { limit = 60 } = {}) {
  const t = normalizeTopic(topic);
  const entries = await list(userId, { topic: t, limit });
  return { topic: t, label: topicLabel(t), entries };
}

// ── search ──────────────────────────────────────────────────────────────────

function terms(query) {
  return Array.from(new Set(fold(query).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3))).slice(0, 12);
}

function scoreEntry(entry, query, termList) {
  const hay = fold(entry.text);
  const q = fold(query);
  let hits = 0;
  for (const t of termList) if (hay.includes(t)) hits += 1;
  if (!hits && !(q && hay.includes(q))) return 0;
  const coverage = termList.length ? hits / termList.length : 0;
  const phrase = q && hay.includes(q) ? 0.35 : 0;
  const ageDays = entry.updatedAt ? (Date.now() - entry.updatedAt) / 86400000 : 365;
  const recency = Math.max(0, 0.15 - Math.min(ageDays, 365) / 365 * 0.15);
  return Number((coverage * 0.6 + phrase + Math.min(1, entry.importance) * 0.15 + recency).toFixed(4));
}

/** Lexical, exact-ish search over the user's whole memory. Cheap, no network. */
async function grep(userId, query, { limit = 10, topic = null } = {}) {
  const address = linkText(query);
  const termList = address ? [] : terms(query);
  if (!termList.length && !fold(query)) return [];
  const db = prisma();
  if (!db || !userId) return [];
  let rows = [];
  try {
    const category = topic ? normalizeTopic(topic) : null;
    if (!address && typeof db.$queryRaw === 'function') {
      rows = await lexicalRows(db, { userId, category, excluded: TURN_CATEGORIES, query, words: termList });
    } else {
      // Addresses are byte-sensitive. Adapters without a SQL interface
      // apply the same lexical check below, after scoping the candidates.
      rows = await db.userMemory.findMany({
        where: {
          userId, ...VAULT_ROW_WHERE,
          ...(category ? { category } : {}),
          ...(address ? { content: address } : {}),
        },
        select: BASE_SELECT,
        take: address ? 1 : 2000,
      });
    }
  } catch (err) {
    deps.log.warn?.('[memory-vault] grep failed');
    return [];
  }
  return rows.map(toEntry)
    .map((e) => ({ ...e, score: address ? 1 : scoreEntry(e, query, termList) }))
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(50, limit)));
}

/**
 * grep first; the vector rung joins ONLY when the corpus no longer fits the
 * grep budget (SIRAGPT_MEMORY_GREP_MAX_CHARS, default 24k chars ≈ 6k tokens).
 */
async function search(userId, query, { limit = 10, env = process.env, vectorRecall = null } = {}) {
  const lease = erasure.begin(userId);
  const empty = { mode: 'grep', corpusChars: 0, results: [] };
  try {
    if (!lease.current()) return empty;
    const result = await searchCurrent(userId, query, { limit, env, vectorRecall });
    return lease.current() ? result : empty;
  } finally { lease.close(); }
}

async function searchCurrent(userId, query, { limit, env, vectorRecall }) {
  const s = await stats(userId);
  const lexical = await grep(userId, query, { limit });
  if (linkText(query) || !terms(query).length || s.chars <= grepMaxChars(env)) return { mode: 'grep', corpusChars: s.chars, results: lexical };
  let vector = [];
  try {
    const recall = vectorRecall || defaultVectorRecall;
    const results = await recall(userId, query, limit);
    vector = vectorRecall ? await currentFacts(userId, results) : results;
  } catch (err) {
    deps.log.warn?.('[memory-vault] vector rung failed');
  }
  const seen = new Set(lexical.map((e) => contentHash(e.text)));
  const merged = [...lexical];
  for (const v of vector) {
    const text = cleanText(v.text || v.fact || v.content);
    if (!text) continue;
    const h = contentHash(text);
    if (seen.has(h)) continue;
    seen.add(h);
    merged.push({ id: v.id || null, text, topic: normalizeTopic(v.category || v.topic), category: normalizeTopic(v.category || v.topic), score: Number(v.score || 0.3), source: 'vector' });
  }
  return { mode: 'hybrid', corpusChars: s.chars, results: merged.sort((a, b) => b.score - a.score).slice(0, limit) };
}

// Semantic retrieval is an index. Old chunks (including pre-migration
// copies), missing entries and raw chat turns cannot override the vault.
async function currentFacts(userId, hits) {
  if (!userId || !Array.isArray(hits) || !hits.length || erasure.erasing(userId)) return [];
  const db = prisma();
  if (!db) return [];
  const requested = new Map();
  for (const hit of hits.slice(0, 100)) {
    if (!hit || (hit.userId && hit.userId !== userId) || (hit.ownerId && hit.ownerId !== userId)) continue;
    if (String(hit.source || '').startsWith('chat:') || TURN_CATEGORIES.includes(hit.category)) continue;
    const raw = hit.text || hit.content || hit.fact;
    if (typeof raw !== 'string' || raw.length > MAX_ENTRY_CHARS || !Number.isFinite(Number(hit.score))) continue;
    const text = cleanText(raw);
    if (text && !requested.has(text)) requested.set(text, hit);
  }
  if (!requested.size) return [];
  const rows = await db.userMemory.findMany({
    where: { userId, content: { in: [...requested.keys()] }, ...VAULT_ROW_WHERE },
    select: BASE_SELECT, take: requested.size * 2,
  });
  const approved = new Map();
  for (const row of rows) {
    if (row.userId !== userId || String(row.source || '').startsWith('chat:') || TURN_CATEGORIES.includes(row.category)) continue;
    if (!approved.has(row.content) || row.contentHash === contentHash(row.content)) approved.set(row.content, row);
  }
  return [...requested.entries()].flatMap(([text, hit]) => {
    const row = approved.get(text);
    return row ? [{ id: row.id, text, category: row.category, title: row.category, score: Number(hit.score) }] : [];
  });
}

async function defaultVectorRecall(userId, query, k) {
  // eslint-disable-next-line global-require
  const ltm = require('../long-term-memory');
  const facts = await ltm.recallFacts(userId, query, k);
  return Array.isArray(facts) ? facts : [];
}

// ── writes ──────────────────────────────────────────────────────────────────

function checkWriteWindow(userId) {
  const now = Date.now();
  const list0 = (writeWindows.get(userId) || []).filter((t) => now - t < WRITE_WINDOW_MS);
  if (list0.length >= WRITE_WINDOW_MAX) { writeWindows.set(userId, list0); return false; }
  list0.push(now);
  writeWindows.set(userId, list0);
  return true;
}

function validateText(text) {
  if ((linkText(text)?.length || 0) > MAX_ENTRY_CHARS) return { ok: false, error: 'memory_text_too_long' };
  const clean = cleanText(text);
  if (clean.length < MIN_ENTRY_CHARS) return { ok: false, error: 'memory_text_too_short' };
  if (looksLikePii(clean)) return { ok: false, error: 'memory_text_looks_like_secret' };
  return { ok: true, text: clean };
}

function matchesFact(row, userId, hash, text) {
  return row?.userId === userId && row.contentHash === hash &&
    !String(row.source || '').startsWith('chat:') && !TURN_CATEGORIES.includes(row.category) && factKey(row.content) === factKey(text);
}

/**
 * Deliberate, guarded write. Upserts on (userId, contentHash): re-learning the
 * same fact bumps importance and refreshes updatedAt instead of duplicating.
 */
async function write(userId, entry, { automatic = false } = {}) {
  if (!userId) return { ok: false, error: 'no_user' };
  const unavailable = { ok: false, error: 'memory_unavailable' };
  return erasure.write(userId, async () => {
    const db = prisma();
    if (!automatic) return writeEntry(userId, entry, db);
    try {
      return await require('./commit').commitAutomaticMemory(db, userId,
        tx => writeEntry(userId, entry, tx), { ok: false, error: 'memory_disabled' });
    } catch {
      return unavailable;
    }
  }, unavailable);
}

async function writeEntry(userId, { text, topic = null, source = 'manual', importance = 0.5, confidence = 0.8, reinforce = true } = {}, db) {
  if (!userId) return { ok: false, error: 'no_user' };
  const v = validateText(text);
  if (!v.ok) return v;
  if (!checkWriteWindow(userId)) return { ok: false, error: 'memory_write_rate_limited' };
  if (!db) return { ok: false, error: 'memory_unavailable' };
  const category = normalizeTopic(topic);
  const hash = contentHash(v.text);
  // Reinforcing a known fact without naming a topic must not re-file it.
  const explicitTopic = topic != null && String(topic).trim() !== '';
  // A background pass cannot move an address between the reader and another topic.
  const address = linkText(v.text);
  const manualLink = Boolean(address && source === 'manual' && savedLinkAddress(address));
  const bookmark = manualLink && category === 'work';
  // Adding a fact again is not an explicit edit. Preserve the marker used
  // by savedLinks. Retrying after a lost response must also leave the
  // ranking and edit revision alone. Learning via tools still reinforces.
  const acknowledge = row => {
    if (manualLink && explicitTopic && category !== 'work' && row.category === 'work' &&
        row.source === 'manual' && row.content === v.text) {
      return { ok: true, created: false, bookmarkPreserved: true, entry: toEntry(row) };
    }
    if (!reinforce && (!explicitTopic || row.category === category) && (!bookmark || row.source === 'manual')) {
      return { ok: true, created: false, entry: toEntry(row) };
    }
    return null;
  };
  const imp = Math.max(0, Math.min(1, Number(importance) || 0.5));
  const conf = Math.max(0, Math.min(1, Number(confidence) || 0.8));
  try {
    const lookup = { where: { userId_contentHash: { userId, contentHash: hash } }, select: BASE_SELECT };
    const current = await db.userMemory.findUnique(lookup);
    const existing = current ?? await legacyLink(db, userId, v.text);
    if (existing) {
      const previousHash = current ? hash : digest(fold(v.text));
      if (!matchesFact(existing, userId, previousHash, v.text)) return { ok: false, error: 'memory_conflict' };
      const receipt = acknowledge(existing);
      if (receipt) return receipt;
      const identity = { id: existing.id, userId, contentHash: previousHash, ...VAULT_ROW_WHERE };
      const unchanged = manualLink ? { category: existing.category, source: existing.source } : {};
      const data = {
        ...(explicitTopic && (!address || source === 'manual') ? { category } : {}),
        ...(bookmark ? { source: 'manual' } : {}),
        // Bookmarking a note moves the same row without recording a recall.
        ...(!reinforce && bookmark ? {} : {
          importanceScore: Math.min(1, Math.max(existing.importanceScore || 0, imp) + 0.05),
          confidence: Math.max(existing.confidence || 0, conf),
          accessCount: { increment: 1 }, lastAccessedAt: new Date(),
        }),
      };
      try {
        const row = await db.userMemory.update({ where: { ...identity, ...unchanged }, data, select: BASE_SELECT });
        return { ok: true, created: false, entry: toEntry(row) };
      } catch (err) {
        // A bookmark or explicit edit may have landed between the read and
        // update. Confirm the winner once, never overwrite or recreate it.
        if (!manualLink || err?.code !== 'P2025') throw err;
        const winner = await db.userMemory.findFirst({ where: identity, select: BASE_SELECT });
        if (!matchesFact(winner, userId, previousHash, v.text)) return { ok: false, error: 'memory_conflict' };
        return acknowledge(winner) || { ok: false, error: 'memory_conflict' };
      }
    }
    try {
      // Both text and UUID deployments accept a UUID. Do not rely on the
      // generated client's CUID default for a new memory row.
      const row = await db.userMemory.create({
        data: { id: randomUUID(), userId, content: v.text, category, importanceScore: imp,
          confidence: conf, contentHash: hash, source: String(source || 'manual').slice(0, 80) },
        select: BASE_SELECT,
      });
      return { ok: true, created: true, entry: toEntry(row) };
    } catch (err) {
      // The unique (userId, contentHash) constraint arbitrates concurrent
      // inserts across workers. A replay cannot overwrite the winning topic.
      if (err?.code !== 'P2002') throw err;
      const winner = await db.userMemory.findUnique(lookup);
      if (!matchesFact(winner, userId, hash, v.text)) return { ok: false, error: 'memory_conflict' };
      const receipt = acknowledge(winner);
      if (receipt) return receipt;
      if (!reinforce || (bookmark && (winner.source !== 'manual' || winner.category !== 'work'))) {
        return { ok: false, error: 'memory_conflict' };
      }
      return { ok: true, created: false, entry: toEntry(winner) };
    }
  } catch (err) {
    deps.log.warn?.('[memory-vault] write failed');
    return { ok: false, error: 'memory_write_failed' };
  }
}

async function update(userId, id, patch) {
  if (!userId || !id) return { ok: false, error: 'bad_request' };
  if (patch?.text === undefined) {
    return erasure.write(userId, () => updateEntry(userId, id, patch), { ok: false, error: 'memory_unavailable' });
  }
  try { return await erasure.erase(userId, () => updateEntry(userId, id, patch)); }
  catch { return { ok: false, error: 'memory_unavailable' }; }
}

async function updateEntry(userId, id, { text, topic, expectedRevision } = {}) {
  const db = prisma();
  if (!db) return { ok: false, error: 'memory_unavailable' };
  if (!userId || !id) return { ok: false, error: 'bad_request' };
  const data = {};
  if (text !== undefined) {
    const v = validateText(text);
    if (!v.ok) return v;
    data.content = v.text;
    data.contentHash = contentHash(v.text);
  }
  if (topic !== undefined) data.category = normalizeTopic(topic);
  try {
    return await history.atomic(db, async tx => {
      const existing = await tx.userMemory.findFirst({ where: { id, userId, ...VAULT_ROW_WHERE }, select: BASE_SELECT });
      if (!existing) return { ok: false, error: 'not_found' };
      if (expectedRevision !== undefined && entryRevision(userId, toEntry(existing)) !== expectedRevision) {
        return { ok: false, error: 'memory_changed' };
      }
      const previous = data.content && await legacyLink(tx, userId, data.content);
      if (previous && previous.id !== id) return { ok: false, error: 'memory_duplicate' };
      // A linked vector has no text of its own. Retire it under the same
      // owner-scoped parent update so a later read cannot pair an older
      // representation with corrected text. Keep vectors on topic moves.
      const changed = data.content !== undefined && data.content !== existing.content;
      const row = await tx.userMemory.update({
        where: { id, userId, ...VAULT_ROW_WHERE },
        data: changed ? { ...data, embeddings: { deleteMany: {} } } : data,
        select: BASE_SELECT,
      });
      if (existing.content !== row.content) {
        // Prisma does not expose Unsupported(vector). Never pair corrected
        // text with an old embedding. On an incompatible non-null schema
        // the edit must roll back instead of reporting a false success.
        await tx.$executeRawUnsafe(
          'UPDATE user_memories SET embedding = NULL WHERE user_id = $1 AND id::text = $2 AND embedding IS NOT NULL',
          userId, id,
        );
        await retireCopies(tx, userId, existing);
      }
      if (existing.content !== row.content || existing.category !== row.category) {
        await updateReports(tx, userId, id, false);
      }
      return { ok: true, entry: toEntry(row) };
    });
  } catch (err) {
    if (err?.code === 'P2002') return { ok: false, error: 'memory_duplicate' };
    if (err?.code === 'P2034') return { ok: false, error: 'memory_changed' };
    if (err?.code === 'P2025') return { ok: false, error: 'not_found' };
    deps.log.warn?.('[memory-vault] update failed');
    return { ok: false, error: 'memory_update_failed' };
  }
}

// Resolve a proposed interactive deletion without mutating the vault.
// Fuzzy search may locate one candidate, never a group deletion.
async function removalCandidate(userId, { id, query } = {}) {
  const db = prisma();
  if (!db || !userId) return null;
  if (id && typeof id === 'string') {
    return toEntry(await db.userMemory.findFirst({ where: { id, userId, ...VAULT_ROW_WHERE }, select: BASE_SELECT }));
  }
  if (typeof query !== 'string' || !query.trim()) return null;
  const hits = (await grep(userId, query, { limit: 2 })).filter(e => e.score >= 0.5);
  if (hits.length !== 1 || (linkText(hits[0].text) && linkText(query) !== hits[0].text)) return null;
  return hits[0];
}

// Work from the selected row, never from a fuzzy query. The historical
// vector writer duplicated auto facts under a 64-digit hash. Only clean
// up a mirror with the same owner, exact text, source and old digest.
async function retireCopies(tx, userId, entry) {
  const { content } = entry;
  await history.retireLegacy(tx, userId);
  await tx.userMemory.deleteMany({
    where: {
      userId, content, ...VAULT_ROW_WHERE, contentHash: legacyVectorHash(content),
      source: { startsWith: 'mem:' },
    },
  });
  // Cache eviction may survive a transaction rollback. A failed eviction
  // must leave the editable row in place so the user can retry.
  await require('../long-term-memory').forgetExact(userId, content, tx);
}

// Edits keep the audit counts but invalidate undo. Explicit deletion also
// destroys any restorable copy of the reviewed fact.
async function updateReports(tx, userId, id, deleted) {
  const reports = await history.read(tx, userId);
  const contains = r => r.snapshot?.some(item => item.id === id) || r.revision?.ids?.includes(id);
  if (!reports.some(contains)) return;
  const retained = deleted ? reports.filter(r => !contains(r)) : reports.map(r => {
    if (!contains(r) || !r.revision) return r;
    return { ...r, revision: { ...r.revision, superseded: true } };
  });
  if (retained.length) await history.save(tx, userId, retained);
  else await history.clear(tx, userId);
}

async function forget(userId, id, { expectedText, expectedRevision } = {}) {
  const db = prisma();
  if (!db) return { ok: false, error: 'memory_unavailable' };
  if (!userId || !id) return { ok: false, error: 'bad_request' };
  try {
    return await erasure.erase(userId, () => history.atomic(db, async tx => {
      const match = expectedText === undefined ? {} : { content: expectedText };
      const where = { id, userId, ...VAULT_ROW_WHERE, ...match };
      const entry = await tx.userMemory.findFirst({ where, select: BASE_SELECT });
      if (!entry) return { ok: false, error: expectedText === undefined ? 'not_found' : 'memory_changed' };
      if (expectedRevision !== undefined && entryRevision(userId, toEntry(entry)) !== expectedRevision) {
        return { ok: false, error: 'memory_changed' };
      }
      const res = await tx.userMemory.deleteMany({ where });
      if (!res.count) return { ok: false, error: 'memory_changed' };
      await updateReports(tx, userId, id, true);
      await retireCopies(tx, userId, entry);
      return { ok: true };
    }));
  } catch (err) {
    if (err?.code === 'P2034') return { ok: false, error: 'memory_changed' };
    deps.log.warn?.('[memory-vault] forget failed');
    return { ok: false, error: 'memory_forget_failed' };
  }
}

/** Forget by text match (the model says "olvida que X"). */
async function forgetMatching(userId, query, { limit = 3 } = {}) {
  const hits = await grep(userId, query, { limit });
  const removed = [];
  for (const h of hits) {
    if (h.score < 0.5 || !h.id) continue;
    if (linkText(h.text) && linkText(query) !== h.text) continue;
    const r = await forget(userId, h.id, { expectedText: h.text });
    if (r.ok) removed.push(h);
  }
  return { ok: true, removed };
}

async function clear(userId) {
  const db = prisma();
  if (!db || !userId) return { ok: false };
  try {
    await history.atomic(db, async tx => {
      await tx.userMemory.deleteMany({ where: { userId } });
      await history.clear(tx, userId);
      await history.retireLegacy(tx, userId);
    });
    return { ok: true };
  } catch (err) {
    deps.log.warn?.('[memory-vault] clear failed');
    return { ok: false };
  }
}

/** Extractor sink: facts `{ fact|text, category, confidence }` → vault rows. */
async function recordFacts(userId, facts, options) {
  return erasure.write(userId, () => writeFacts(userId, facts, options),
    { stored: 0, updated: 0, skipped: Array.isArray(facts) ? facts.length : 0 });
}

async function writeFacts(userId, facts, { source = 'auto', includeAccepted = false, automatic = false } = {}) {
  const out = { stored: 0, updated: 0, skipped: 0 };
  if (includeAccepted) out.accepted = [];
  if (!userId || !Array.isArray(facts)) return out;
  for (const f of facts.slice(0, 20)) {
    const text = f && (f.fact || f.text || f.content);
    const r = await write(userId, { text, topic: f && f.category, source, confidence: f && f.confidence, importance: 0.5 }, { automatic });
    if (!r.ok) out.skipped += 1;
    else if (r.created) out.stored += 1;
    else out.updated += 1;
    if (includeAccepted && r.ok && r.entry?.text && !out.accepted.some(e => e.fact === r.entry.text)) {
      out.accepted.push({ fact: r.entry.text, category: r.entry.topic, confidence: r.entry.confidence });
    }
  }
  return out;
}

/** The status endpoint never calls this. Only hydrate a new, empty vault.
 * Concurrent first readers share one attempt. The receipt and rows commit
 * together so a restart, interrupted import or user deletion is unambiguous. */
async function importLegacy(userId, { strict = false } = {}) {
  if (!userId) return { imported: 0 };
  if (erasure.erasing(userId)) {
    if (strict) throw new Error('memory_unavailable');
    return { imported: 0 };
  }
  const previous = legacyImported.get(userId);
  if (previous) {
    try { await previous; }
    catch { if (strict) throw new Error('memory_unavailable'); }
    return { imported: 0 };
  }
  const importing = erasure.write(userId, async () => {
    const db = prisma();
    if (!db) throw new Error('memory_unavailable');
    if (await db.userMemory.count({ where: { userId, ...VAULT_ROW_WHERE } }) > 0 ||
      await history.wasImported(db, userId)) return { imported: 0 };
    const doc = require('../memory-document').getDocument(userId);
    const entries = Array.isArray(doc?.entries) ? doc.entries : [];
    if (!entries.length) return { imported: 0 };
    const rows = new Map();
    for (const e of entries.slice(0, 200)) {
      if (typeof e?.text !== 'string' || e.text.trim().length > MAX_ENTRY_CHARS) continue;
      const checked = validateText(e.text);
      if (!checked.ok) continue;
      const hash = contentHash(checked.text);
      if (rows.has(hash)) continue;
      rows.set(hash, { userId, content: checked.text, category: normalizeTopic(e.category), importanceScore: 0.5,
        confidence: 0.8, contentHash: hash, source: 'legacy-import' });
    }
    return history.atomic(db, async tx => {
      if (await history.wasImported(tx, userId) ||
        await tx.userMemory.count({ where: { userId, ...VAULT_ROW_WHERE } }) > 0) return { imported: 0 };
      for (const data of rows.values()) await tx.userMemory.create({ data: { ...data, id: randomUUID() } });
      await history.retireLegacy(tx, userId);
      return { imported: rows.size };
    });
  }, { imported: 0 });
  if (legacyImported.size >= 4096) legacyImported.delete(legacyImported.keys().next().value);
  legacyImported.set(userId, importing);
  try { return await importing; }
  catch {
    if (legacyImported.get(userId) === importing) legacyImported.delete(userId);
    if (strict) throw new Error('memory_unavailable');
    deps.log.warn?.('[memory-vault] legacy import unavailable');
    return { imported: 0 };
  }
}

// ── the always-loaded index ────────────────────────────────────────────────

/**
 * Compact index for the system prompt: topic counts + the most important
 * entries, capped by lines and chars. Tells the model how to open more.
 */
async function buildIndexBlock(userId, { maxLines = DEFAULT_INDEX_LINES, maxChars = DEFAULT_INDEX_MAX_CHARS, tools = true, onReceipt } = {}) {
  if (!userId) return '';
  await importLegacy(userId);
  const capture = typeof onReceipt === 'function';
  const rows = await listRows(userId, { limit: 400, strict: capture });
  const entries = [];
  if (!rows.length) {
    if (capture) onReceipt({ userId, entries });
    return '';
  }
  const byTopic = new Map();
  for (const r of rows) {
    const t = normalizeTopic(r.category);
    byTopic.set(t, (byTopic.get(t) || 0) + 1);
  }
  const topicsLine = Array.from(byTopic.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${topicLabel(t)} (${n})`)
    .join(' · ');
  const lines = [
    '## Memoria del usuario (índice — siempre cargado)',
    `Temas: ${topicsLine}. Entradas: ${rows.length}.`,
  ];
  const picked = rows.slice(0, maxLines);
  for (const r of picked) {
    const line = `- [${topicLabel(r.category)}] ${neutralize(r.content).slice(0, 160)}`;
    if (lines.join('\n').length + line.length + 1 > maxChars) break;
    lines.push(line);
    if (capture) entries.push({ id: r.id, revision: entryRevision(userId, toEntry(r)) });
  }
  if (capture) onReceipt({ userId, entries });
  if (rows.length > picked.length) lines.push(`- … ${rows.length - picked.length} entradas más por tema.`);
  if (tools) {
    lines.push('Usa `memory_read_topic` para abrir un tema completo, `memory_search` para buscar en toda la memoria y `memory_write` para guardar algo nuevo y duradero (nunca datos sensibles). Si el usuario te contradice ahora, gana lo que dice ahora.');
  }
  return lines.join('\n');
}

// Retain only the IDs and exact edit revisions of the displayed facts for
// this turn. A slow page read may overlap an edit on a different replica.
async function indexReceiptCurrent(userId, receipt) {
  if (!userId || receipt?.userId !== userId || !Array.isArray(receipt.entries)
    || receipt.entries.length > DEFAULT_INDEX_LINES) return false;
  if (!receipt.entries.length) return true;
  try {
    const expected = new Map(receipt.entries.map(({ id, revision }) => [id, revision]));
    if (expected.size !== receipt.entries.length) return false;
    const rows = await prisma().userMemory.findMany({
      where: { userId, ...VAULT_ROW_WHERE, id: { in: [...expected.keys()] } },
      select: BASE_SELECT, take: expected.size,
    });
    return rows.length === expected.size && rows.every(row =>
      row.userId === userId && expected.get(row.id) === entryRevision(userId, toEntry(row)));
  } catch {
    return false;
  }
}

module.exports = {
  TOPICS,
  VAULT_ROW_WHERE,
  BASE_SELECT,
  validateText,
  toEntry,
  entryRevision,
  MAX_ENTRY_CHARS,
  validQuery,
  MIN_ENTRY_CHARS,
  countEntries,
  savedLinks,
  linkText,
  normalizeTopic,
  topicLabel,
  contentHash,
  cleanText,
  list,
  stats,
  getDocument,
  renderMarkdown,
  readTopic,
  grep,
  search,
  write,
  update,
  forget,
  forgetMatching,
  removalCandidate,
  clear,
  recordFacts,
  importLegacy,
  buildIndexBlock,
  indexReceiptCurrent,
  currentFacts,
  setDeps,
  resetForTests,
  _internal: { terms, scoreEntry, validateText, grepMaxChars },
};
