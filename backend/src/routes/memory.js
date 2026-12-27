'use strict';

/**
 * /api/memory — management surface for the per-user memory DOCUMENT.
 *
 * The document is auto-populated by the chat pipeline
 * (long-term-memory.extractFactsAsync → memory-document.recordFacts);
 * these routes let the user (and, via GET, any LLM) read, search, edit
 * and clear it.
 *
 *   GET    /api/memory          → { entries, markdown, stats }
 *   GET    /api/memory/search   → { results }            (?q=)
 *   POST   /api/memory          → { entry }              ({ text, category })
 *   PATCH  /api/memory/:id      → { entry }              ({ text?, category? })
 *   DELETE /api/memory/:id      → { ok }
 *   DELETE /api/memory          → { ok }                 (clears document + vector facts)
 */

const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const vault = require('../services/memory/vault');
const consolidation = require('../services/memory/consolidation');
const longTermMemory = require('../services/long-term-memory');
const erasure = require('../services/memory/erasure');

const router = express.Router();

router.use(authenticateToken);
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  // A refreshed cookie can authenticate a different account while the old
  // panel is still mounted. A hint may reject a request, never choose its owner.
  const account = req.get('X-Memory-Account');
  if (account !== undefined) {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: 'unauthorized' });
    if (account !== encodeURIComponent(userId)) return res.status(409).json({ error: 'memory_account_changed' });
  }
  next();
});

function getUserId(req) {
  return req.user?.id || req.userId || null;
}

router.get('/status', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  try {
    return res.json({ stats: { total: await vault.countEntries(userId) } });
  } catch {
    return res.status(503).json({ error: 'memory_unavailable' });
  }
});

// URLs only. Identity comes from the verified session, never the query.
router.get('/links', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  try {
    // A live tab must discard a late response from another account. The
    // optional echo is always derived from authenticated middleware.
    const list = await vault.savedLinks(userId);
    return res.json(req.query.confirmAccount === '1' ? { ...list, account: userId } : list);
  } catch {
    return res.status(503).json({ error: 'memory_unavailable' });
  }
});

// Older clients may omit the condition. Once supplied, a malformed or
// stale tag can never fall back to an unconditional write.
function revisionFor(req) {
  const tag = req.get('If-Match');
  if (tag === undefined) return undefined;
  return /^"memory-([a-f0-9]{32})"$/.exec(tag)?.[1] || null;
}

function reviewed(userId, entry) {
  return { ...entry, revision: vault.entryRevision(userId, entry) };
}

// Read the full document (entries + rendered markdown + stats).
router.get('/', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  try {
    const doc = await vault.getDocument(userId);
    return res.json({ ...doc, entries: doc.entries.map(entry => reviewed(userId, entry)) });
  } catch {
    return res.status(503).json({ error: 'memory_unavailable' });
  }
});

// The always-loaded index exactly as the model sees it (for the settings UI).
router.get('/index', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const block = await vault.buildIndexBlock(userId, { tools: false });
  return res.json({ block, stats: await vault.stats(userId) });
});

router.get('/topics/:topic', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  return res.json(await vault.readTopic(userId, req.params.topic, { limit: 200 }));
});

// grep first; vector rung only when the corpus is large.
router.get('/search', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const raw = req.query.q ?? '';
  if (!vault.validQuery(raw)) return res.status(400).json({ error: 'invalid_memory_query' });
  const q = raw.trim();
  if (!q) return res.json({ query: q, results: [] });
  const out = await vault.search(userId, q, { limit: 20 });
  return res.json({ query: q, mode: out.mode, results: out.results });
});

function validManualText(value) {
  return typeof value === 'string' && value.trim().length >= vault.MIN_ENTRY_CHARS
    && value.trim().length <= vault.MAX_ENTRY_CHARS;
}

function validTopic(value) {
  return value === undefined || (typeof value === 'string' && value.trim().length > 0 && value.length <= 80);
}

function mutationError(res, error) {
  if (error === 'memory_changed') return res.status(412).json({ error });
  if (error === 'not_found') return res.status(404).json({ error });
  if (error === 'memory_write_rate_limited') return res.status(429).json({ error });
  if (['memory_duplicate', 'memory_conflict'].includes(error)) return res.status(409).json({ error });
  if (['memory_text_too_short', 'memory_text_looks_like_secret', 'bad_request'].includes(error)) {
    return res.status(400).json({ error });
  }
  return res.status(503).json({ error: 'memory_unavailable' });
}

router.post('/', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const { text, category, topic } = req.body || {};
  if (!validTopic(topic) || !validTopic(category) || !validManualText(text)) return res.status(400).json({ error: 'invalid_memory_text' });
  const r = await vault.write(userId, { text, topic: topic || category, source: 'manual', reinforce: false, importance: 0.7, confidence: 1 });
  if (!r.ok) return mutationError(res, r.error);
  return res.status(201).json({
    entry: reviewed(userId, r.entry), created: r.created,
    ...(r.bookmarkPreserved ? { bookmarkPreserved: true } : {}),
  });
});

router.patch('/:id', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const { text, category, topic } = req.body || {};
  if (!validTopic(topic) || !validTopic(category) || (text === undefined ? !(topic || category) : !validManualText(text))) {
    return res.status(400).json({ error: 'invalid_memory_text' });
  }
  const expectedRevision = revisionFor(req);
  if (expectedRevision === null) return res.status(400).json({ error: 'invalid_memory_revision' });
  const r = await vault.update(userId, req.params.id, { text, topic: topic || category, expectedRevision });
  if (!r.ok) return mutationError(res, r.error);
  return res.json({ entry: reviewed(userId, r.entry) });
});

router.delete('/:id', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const expectedRevision = revisionFor(req);
  if (expectedRevision === null) return res.status(400).json({ error: 'invalid_memory_revision' });
  const r = await vault.forget(userId, req.params.id, { expectedRevision });
  if (!r.ok) return mutationError(res, r.error);
  return res.json({ ok: true });
});

// Wipe everything — a PRIVACY action: vault + legacy document + vector store.
// Fails closed: partial clears are reported as such, never as success.
router.delete('/', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });

  try {
    return await erasure.erase(userId, ticket => clearAll(req, res, userId, ticket));
  } catch {
    return res.status(503).json({ error: 'memory_clear_unavailable', partial: true });
  }
});

async function clearAll(req, res, userId, ticket) {
  let documentCleared = false;
  try {
    // eslint-disable-next-line global-require
    documentCleared = require('../services/memory-document').clear(userId) === true;
    if (!documentCleared) throw new Error('legacy_clear_failed');
  } catch (err) {
    req.log?.error?.('memory: document clear failed');
    return res.status(500).json({ error: 'memory_clear_failed', documentCleared: false, vectorCleared: false });
  }

  // Also retire context used by the chat and pending disk flushes. This
  // layer is distinct from the legacy document and the PostgreSQL facts.
  try {
    require('../services/active-memory').clearUserMemory(userId);
    require('../services/style-notes').forgetStyles(userId);
  } catch {
    req.log?.error?.('memory: context clear incomplete');
    return res.status(500).json({ error: 'memory_context_clear_failed', partial: true,
      documentCleared, contextCleared: false, vectorCleared: false });
  }
  try {
    // clearUserMemory wipes the vault (Postgres) + vector store together.
    await longTermMemory.clearUserMemory(userId, ticket);
  } catch (vecErr) {
    req.log?.error?.('memory: vector clear failed (document cleared)');
    return res.status(500).json({ error: 'memory_vector_clear_failed', partial: true, documentCleared, vectorCleared: false });
  }

  return res.json({ ok: true, documentCleared, contextCleared: true, vectorCleared: true });
}

// ── consolidation ("dreaming") — reviewable and reversible ────────────────
router.get('/consolidation', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  try {
    return res.json({ enabled: consolidation.isEnabled(), reports: await consolidation.listReports(userId, { strict: true }) });
  } catch {
    return res.status(503).json({ error: 'memory_unavailable' });
  }
});

router.post('/consolidation/run', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const abort = new AbortController();
  const cancel = () => { if (!res.writableEnded) abort.abort(); };
  res.once('close', cancel);
  let r;
  try {
    r = await consolidation.consolidateManually(userId, { signal: abort.signal });
  } catch {
    if (abort.signal.aborted) return;
    return res.status(503).json({ error: 'consolidation_failed' });
  } finally { res.off('close', cancel); }
  if (abort.signal.aborted) return;
  if (!r.ok && r.error === 'memory_changed') return res.status(409).json({ error: r.error });
  if (!r.ok) return res.status(503).json({ error: 'consolidation_failed' });
  return res.json({ ok: true, skipped: r.skipped || null, report: r.report || null });
});

router.post('/consolidation/:id/revert', async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: 'unauthorized' });
  const r = await consolidation.revert(userId, req.params.id);
  if (!r.ok) {
    if (r.error === 'not_found') return res.status(404).json({ error: r.error });
    if (['memory_changed', 'already_reverted', 'unsafe_snapshot'].includes(r.error)) {
      return res.status(409).json({ error: r.error });
    }
    return res.status(503).json({ error: 'revert_failed' });
  }
  return res.json({ ok: true, restored: r.restored, report: r.report });
});

module.exports = router;
