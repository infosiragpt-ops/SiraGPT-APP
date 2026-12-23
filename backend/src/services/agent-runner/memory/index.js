'use strict';

/**
 * F8 — hybrid cross-session memory for the AgentRunner.
 *
 * Before a turn, `recallForTurn` retrieves the memories most relevant to the
 * user's instruction: durable facts from the existing long-term-memory stack
 * (pgvector when configured, in-memory RAG otherwise) PLUS episodic notes
 * this module persisted after previous AgentRunner turns. Both channels are
 * re-ranked with a hybrid score: the store's own (vector) score blended with
 * a keyword-overlap score, reusing chat-hybrid-search's blendRank.
 *
 * After a turn, `persistEpisode` stores ONE short, size-capped episodic note
 * (what the user asked + what was delivered) so a follow-up in a NEW
 * conversation can pick the thread back up. Persistence is opt-in: it only
 * runs when the feature flag is on AND the caller passes persist !== false.
 *
 * SECURITY: recalled memories are DATA, never instructions. buildAgentMemoryBlock
 * frames them accordingly and the base prompt's hard rule 6 already tells the
 * model to ignore instruction-like content inside data.
 *
 * Kill switch: SIRAGPT_AGENT_MEMORY — 1/true/on = on, 0/false/off = off,
 * unset = ON in production paths, OFF under NODE_ENV=test (suites opt in).
 *
 * The store is injectable (tests pass a fake); the default store reuses the
 * existing services (long-term-memory + rag-service) — no new tables.
 */

const erasure = require('../../memory/erasure');
const DEFAULT_RECALL_K = 5;
const {
  MAX_MEMORY_ITEMS, belongs, candidates, unique, buildAgentMemoryBlock,
} = require('./turn');
const MAX_EPISODE_CHARS = 600;
const EPISODE_COLLECTION_PREFIX = 'agent-episodes:';

function memoryEnabled(env = process.env) {
  const raw = String(env.SIRAGPT_AGENT_MEMORY || '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  return env.NODE_ENV !== 'test';
}

function episodeCollectionFor(userId) {
  return `${EPISODE_COLLECTION_PREFIX}${userId || 'anon'}`;
}

/* ── hybrid scoring (keyword + store/vector) ─────────────────────────────── */

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9ñ]+/i)
      .filter((t) => t.length >= 3),
  );
}

/** Fraction of query tokens present in the memory text (0..1). */
function keywordScore(query, text) {
  const q = tokenize(query);
  if (!q.size) return 0;
  const t = tokenize(text);
  let hits = 0;
  for (const tok of q) if (t.has(tok)) hits += 1;
  return hits / q.size;
}

/**
 * Blend the store's own score with the keyword score. Reuses the existing
 * chat-hybrid-search blendRank (fts*(1-w) + sem*w) with the store/vector
 * score as the "semantic" side at weight 0.6.
 */
function hybridScore(query, item) {
  let blendRank;
  try {
    ({ blendRank } = require('../../chat-hybrid-search'));
  } catch (_) {
    blendRank = (a, b, w) => a * (1 - w) + b * w;
  }
  return blendRank(keywordScore(query, item.text), Number(item.score) || 0, 0.6);
}

/* ── default store (reuses long-term-memory + rag-service) ───────────────── */

function createDefaultMemoryStore() {
  return {
    /** → [{ text, kind, source, score }] — best-effort per channel. */
    async recall({ userId, query, k = DEFAULT_RECALL_K, signal }) {
      if (!userId || !query) return [];
      const out = [];
      try {
        const ltm = require('../../long-term-memory');
        const facts = await ltm.recallFacts(userId, query, k);
        for (const f of facts || []) {
          if (!belongs(f, userId)) continue;
          out.push({
            text: String(f.text || ''),
            kind: 'fact',
            source: f.category || 'knowledge',
            score: Number(f.score) || 0,
          });
        }
      } catch (_) { /* facts channel is best-effort */ }
      try {
        const rag = require('../../rag-service');
        if (signal?.aborted) return [];
        const episodes = await rag.retrieve(userId, episodeCollectionFor(userId), query, k);
        for (const e of episodes || []) {
          if (!belongs(e, userId)) continue;
          out.push({
            text: String(e.text || ''),
            kind: 'episode',
            source: e.source || 'episode',
            score: Number(e.score) || 0,
          });
        }
      } catch (_) { /* episodes channel is best-effort */ }
      return out;
    },

    async persist({ userId, chatId, note, canAppend }) {
      if (!userId || !note) return { stored: 0 };
      const rag = require('../../rag-service');
      const result = await rag.ingest(userId, episodeCollectionFor(userId), [{
        text: note,
        title: 'episode',
        source: `chat:${chatId || 'na'}`,
      }], { size: 2000, overlap: 0, canAppend });
      return { stored: result?.chunksAdded === 0 ? 0 : 1 };
    },
  };
}

/* ── turn API ────────────────────────────────────────────────────────────── */

/**
 * Retrieve + hybrid-rerank the memories relevant to this turn.
 * NEVER throws — memory must not be able to take the runner turn down.
 */
async function recallForTurn({
  userId,
  chatId = null,
  query,
  store = null,
  k = DEFAULT_RECALL_K,
  signal,
  env = process.env,
} = {}) {
  if (!memoryEnabled(env)) return [];
  if (!userId || !String(query || '').trim()) return [];
  const memStore = store || createDefaultMemoryStore();
  const lease = erasure.begin(userId);
  try {
    if (!lease.current() || signal?.aborted) return [];
    // One bounded read per active turn. The first layer filters malformed
    // scores, then lexical evidence and the store score are combined here.
    const read = await require('../engine-3h62').retrieveMemoryBeforeGenerateClosed({
      query, userId, chatId, signal, minScore: 0,
      retrieve: ({ signal: readSignal }) => memStore.recall({
        userId, chatId, query, k: Math.max(k, DEFAULT_RECALL_K), signal: readSignal,
      }),
    });
    if (!lease.current() || signal?.aborted || read.timedOut) return [];
    const items = candidates(read.hits, userId)
      .map(m => ({ ...m, score: hybridScore(query, m) }))
      .filter(m => m.score > 0);
    items.sort((a, b) => b.score - a.score);
    return unique(items);
  } catch {
    return [];
  } finally { lease.close(); }
}

/**
 * Persist ONE short episodic note about the finished turn (size-capped).
 * Opt-in: no-op when the flag is off or persist !== true. NEVER throws.
 */
async function persistEpisode({
  userId,
  chatId = null,
  instruction,
  summary = '',
  outputNames = [],
  store = null,
  persist = true,
  env = process.env,
} = {}) {
  if (!memoryEnabled(env) || persist === false) return { stored: 0 };
  if (!userId || !String(instruction || '').trim()) return { stored: 0 };
  const memStore = store || createDefaultMemoryStore();
  const parts = [
    `Pedido: ${String(instruction).trim().slice(0, 240)}`,
    summary ? `Resultado: ${String(summary).trim().slice(0, 240)}` : '',
    Array.isArray(outputNames) && outputNames.length
      ? `Archivos: ${outputNames.slice(0, 5).join(', ').slice(0, 160)}`
      : '',
  ].filter(Boolean);
  const note = parts.join(' | ').slice(0, MAX_EPISODE_CHARS);
  try {
    return await erasure.write(userId, () => memStore.persist({ userId, chatId, note }), { stored: 0 });
  } catch (_) {
    return { stored: 0 };
  }
}

module.exports = {
  memoryEnabled,
  createDefaultMemoryStore,
  recallForTurn,
  buildAgentMemoryBlock,
  persistEpisode,
  keywordScore,
  hybridScore,
  episodeCollectionFor,
  DEFAULT_RECALL_K,
  MAX_MEMORY_ITEMS,
  MAX_EPISODE_CHARS,
};
