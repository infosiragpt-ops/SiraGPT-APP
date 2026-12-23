const express = require('express');
const { body, validationResult } = require('express-validator');
const { authenticateToken } = require('../middleware/auth');
const prisma = require('../config/database');
const { streamResearch } = require('../services/searchBrain/chat-stream');
const { semanticBoostForMessages, mergeHybridResults } = require('../services/chat-hybrid-search');
const {
  SCHEDULES: RESEARCH_ALERT_SCHEDULES,
  executeSavedSearch,
  nextRunForSchedule,
  normalizeSavedSearchFilters,
} = require('../services/research/saved-search-alerts');
// runAgenticBatch is consumed by the POST /web streaming route below; it was
// used without ever being imported → ReferenceError on every call.
const { runAgenticBatch } = require('../services/searchBrain/agenticBatch');

const router = express.Router();
const { createReaderHandler } = require('../services/web/browser-reader');

router.post('/reader', authenticateToken, createReaderHandler());

/**
 * Clean and validate search query
 */
function cleanSearchQuery(query) {
  let cleaned = query;

  // Remove emojis and special symbols
  cleaned = cleaned.replace(/[\u{1F300}-\u{1F9FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]/gu, '');

  // Remove common search instructions
  const instructionPatterns = [
    /^(search\s+for|find\s+me|look\s+for|get\s+me|show\s+me|tell\s+me\s+about)\s+/gi,
    /\s+(please|pls|thanks)$/gi,
  ];

  instructionPatterns.forEach(pattern => {
    cleaned = cleaned.replace(pattern, '');
  });

  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return cleaned;
}

/**
 * Validate search query
 */
function isValidSearchQuery(query) {
  const cleanQuery = query.replace(/[^\p{L}\p{N}\s]/gu, '').trim();

  if (cleanQuery.length < 2 || !/\p{L}/u.test(cleanQuery)) {
    return false;
  }

  // Check for excessive repeated characters
  const repeatedChars = cleanQuery.match(/(.)\1{3,}/g);
  if (repeatedChars && repeatedChars.join('').length > cleanQuery.length * 0.7) {
    return false;
  }

  return true;
}

/**
 * Back-compat proxy to the agentic orchestrator.
 *
 * The legacy POST /api/search/web used to pipe an LLM "search-preview"
 * completion into the chat. That path produced raw JSON when the
 * model's response was non-parseable, and the chat surface rendered
 * the JSON verbatim into the message bubble. See commit 317a8b7 for
 * the canonical agentic implementation and for the chat-interface
 * wiring; here we only preserve the old URL + SSE event shape so
 * cached clients keep working.
 *
 * Event translation:
 *   agentic `start`            → legacy `start` + intro markdown
 *   agentic `batch`            → legacy `content` with a one-line
 *                                progress row (`🟡 [N] provider
 *                                +X/target`)
 *   agentic `batch_error`      → legacy `content` warning line
 *   agentic `provider_done`    → legacy `content` one-liner
 *   agentic `collection_done`  → legacy `content` separator + tally
 *   agentic `ranking_start`    → legacy `content` message
 *   agentic `selected`         → nothing (the final summary carries
 *                                the whole top-K already)
 *   agentic `summary`          → legacy `content` with the markdown
 *                                report (the whole polished output)
 *   agentic `done`             → legacy `done` + persisted dbMessage
 *   agentic `error`            → legacy `error`
 */
router.post(
  '/web',
  [
    body('query').isString().trim().isLength({ min: 2, max: 500 }).withMessage('Search query must be 2-500 chars'),
    body('chatId').optional().isString().trim().isLength({ min: 1, max: 200 }),
    body('idempotencyKey').optional().isString().matches(/^[A-Za-z0-9:._-]{1,200}$/),
  ],
  authenticateToken,
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'invalid_query' });

    const query = cleanSearchQuery(req.body.query);
    if (!isValidSearchQuery(query)) return res.status(400).json({ error: 'invalid_query' });
    return streamResearch(req, res, { prisma, runAgenticBatch, legacy: legacyProgress,
      options: { query, target: 500, batchSize: 10, topK: 25 } });
  }
);

function legacyProgress(evt, send) {
  const append = content => send({ type: 'content', content });
  switch (evt.type) {
    case 'start':
      send({ type: 'start', content: 'Búsqueda agéntica en curso.\n\n' });
      break;
    case 'batch':
      append(
        `🟡 \`[${String(evt.batchN).padStart(2, '0')}]\` **${evt.provider}** → +${evt.unique} nuevas` +
        (evt.duplicates > 0 ? ` (·${evt.duplicates} dup)` : '') +
        ` · ${evt.totalCollected}/${evt.target}\n`
      );
      break;
    case 'batch_error':
      append(`⚠️ \`[${evt.batchN}]\` ${evt.provider} falló: ${evt.error}\n`);
      break;
    case 'provider_done':
      append(`✓ **${evt.provider}** agotado (${evt.contributed} contribuidas)\n`);
      break;
    case 'collection_done':
      append(`\n✅ **Recopilación completa:** ${evt.totalCollected} fuentes (${evt.deduped} únicas) en ${(evt.elapsedMs / 1000).toFixed(1)}s\n\n`);
      break;
    case 'ranking_start':
      append(`🧠 ${evt.message}\n\n`);
      break;
    case 'rerank_error':
      append(`⚠️ Reranking parcial: ${evt.error}\n`);
      break;
    case 'validation_start':
      append(`🔎 ${evt.message}\n`);
      break;
    case 'validation_done':
      append(`✓ DOI comprobados: ${evt.resolved} resueltos, ${evt.notFound} no localizados, ${evt.unavailable} no disponibles.\n\n`);
      break;
    case 'validation_error':
      append(`⚠️ Comprobación DOI parcial: ${evt.error}\n`);
      break;
    case 'selected':
      append(`✨ **Top ${evt.topK} seleccionado**${evt.rerankerWasUsed ? ' con reranker LLM' : ' (heurístico)'}.\n\n---\n\n`);
      break;
    case 'summary':
      append(evt.markdown);
      break;
    case 'aborted':
      send(evt);
      break;
    case 'error':
      send({ type: 'error', error: evt.message });
      break;
  }
}

/**
 * Full-text search across the authenticated user's own chats /
 * messages. Backed by the Postgres tsvector column on Message.content
 * (see migration 20260519040000_add_message_fts) and a GIN index for
 * cheap ranking.
 *
 *   GET /api/search?q=…&limit=20&lang=spanish
 *
 * Returns ranked hits with chat context:
 *   {
 *     query, lang, total, results: [
 *       { messageId, chatId, chatTitle, role, snippet, timestamp, rank }
 *     ]
 *   }
 *
 * Soft-deleted chats / messages are filtered out. Hits are scoped to
 * the calling user via the Chat.userId join — no cross-user leakage.
 *
 * `lang` accepts a Postgres `regconfig` name. We allowlist a handful
 * to prevent regconfig injection through a string interpolation; any
 * unknown value falls back to `spanish`.
 */
const FTS_ALLOWED_LANGS = new Set([
  'spanish', 'english', 'simple', 'portuguese', 'french', 'german', 'italian',
]);

router.get('/', authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (!rawQ) return res.status(400).json({ error: 'q is required' });

  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  const lang = FTS_ALLOWED_LANGS.has(String(req.query.lang || '').toLowerCase())
    ? String(req.query.lang).toLowerCase()
    : 'spanish';

  // Optional filters. Everything is whitelisted/parsed before it
  // reaches SQL so a hostile querystring can't smuggle expressions
  // through the $queryRawUnsafe call below — values are still bound
  // as parameters, not concatenated. Invalid values are rejected with
  // 400 rather than silently ignored so a typo doesn't return the
  // unfiltered result set.
  const chatId = typeof req.query.chatId === 'string' && req.query.chatId.trim().length > 0
    ? req.query.chatId.trim()
    : null;
  const model = typeof req.query.model === 'string' && req.query.model.trim().length > 0
    ? req.query.model.trim().slice(0, 200)
    : null;

  function parseDate(raw, field) {
    if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
    const s = String(raw);
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return { ok: false, error: `invalid ${field} date` };
    return { ok: true, value: d };
  }
  const fromParse = parseDate(req.query.from, 'from');
  const toParse = parseDate(req.query.to, 'to');
  if (!fromParse.ok) return res.status(400).json({ error: fromParse.error });
  if (!toParse.ok) return res.status(400).json({ error: toParse.error });
  const fromDate = fromParse.value;
  const toDate = toParse.value;

  // websearch_to_tsquery handles user-typed input (quoted phrases,
  // OR, NOT) without throwing on stray punctuation the way
  // to_tsquery would. headline() builds a short snippet with the
  // match highlighted.
  try {
    // Build the WHERE clause incrementally so absent filters never
    // become "= NULL" no-ops. Param indices stay 1-based and tracked
    // by `params.length`; the IS NOT NULL guard on the model branch
    // prevents picking up legacy rows where metadata was stored as a
    // JSON string with no model key.
    const params = [lang, rawQ, userId];
    let sql = `
      SELECT m."id"                                          AS "messageId",
             m."chatId"                                      AS "chatId",
             c."title"                                       AS "chatTitle",
             m."role"                                        AS "role",
             m."timestamp"                                   AS "timestamp",
             ts_rank(m."content_tsv", websearch_to_tsquery($1::regconfig, $2)) AS "rank",
             ts_headline($1::regconfig, m."content",
                         websearch_to_tsquery($1::regconfig, $2),
                         'MaxFragments=2, MaxWords=18, MinWords=4, StartSel=<mark>, StopSel=</mark>')
                                                             AS "snippet"
        FROM "messages" m
        JOIN "chats"    c ON c."id" = m."chatId"
       WHERE c."userId"    = $3
         AND c."deletedAt" IS NULL
         AND m."deletedAt" IS NULL
         AND m."content_tsv" @@ websearch_to_tsquery($1::regconfig, $2)`;

    if (chatId) {
      params.push(chatId);
      sql += `\n         AND m."chatId" = $${params.length}`;
    }
    if (fromDate) {
      params.push(fromDate);
      sql += `\n         AND m."timestamp" >= $${params.length}`;
    }
    if (toDate) {
      params.push(toDate);
      sql += `\n         AND m."timestamp" <= $${params.length}`;
    }
    if (model) {
      // metadata is `Json?`. Cast to jsonb defensively — some legacy
      // rows store it as a stringified JSON literal, in which case
      // ->>'model' returns NULL and the row is correctly excluded.
      params.push(model);
      sql += `\n         AND m."metadata" IS NOT NULL`
          + `\n         AND (m."metadata"::jsonb)->>'model' = $${params.length}`;
    }

    params.push(limit);
    sql += `\n       ORDER BY "rank" DESC, m."timestamp" DESC`
        + `\n       LIMIT $${params.length}`;

    const rows = await prisma.$queryRawUnsafe(sql, ...params);

    // BigInt safety + ISO timestamps for the wire.
    let results = rows.map((r) => ({
      messageId: r.messageId,
      chatId: r.chatId,
      chatTitle: r.chatTitle,
      role: r.role,
      snippet: r.snippet,
      timestamp: r.timestamp instanceof Date ? r.timestamp.toISOString() : r.timestamp,
      rank: Number(r.rank) || 0,
    }));

    const semanticMap = await semanticBoostForMessages({
      userId,
      query: rawQ,
      messageIds: results.map((r) => r.messageId),
    });
    if (semanticMap.size > 0) {
      results = mergeHybridResults(results, semanticMap);
    }

    res.json({ query: rawQ, lang, total: results.length, results, hybrid: semanticMap.size > 0 });
  } catch (err) {
    // TODO(FTS): if Postgres FTS is unavailable (e.g. SQLite dev),
    // fall back to ILIKE with proper escaping. Today we just surface
    // the error so the schema mismatch is visible.
    console.error('[search] FTS query failed:', err.message);

    // Defensive fallback: LIKE with escaped wildcards. Useful while
    // the FTS migration hasn't landed in a particular environment.
    try {
      const escaped = rawQ.replace(/\\/g, '\\\\').replace(/[%_]/g, '\\$&');
      const like = `%${escaped}%`;
      // Mirror the same filter set as the FTS path. The model filter
      // uses Prisma's JSON `path` predicate, which only matches when
      // metadata is stored as a JSON object (not a stringified JSON
      // literal) — same caveat documented in the SQL branch above.
      const where = {
        deletedAt: null,
        content: { contains: rawQ, mode: 'insensitive' },
        chat: { userId, deletedAt: null },
      };
      if (chatId) where.chatId = chatId;
      if (fromDate || toDate) {
        where.timestamp = {};
        if (fromDate) where.timestamp.gte = fromDate;
        if (toDate) where.timestamp.lte = toDate;
      }
      if (model) {
        where.metadata = { path: ['model'], equals: model };
      }
      const rows = await prisma.message.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        take: limit,
        include: { chat: { select: { id: true, title: true } } },
      });
      const results = rows.map((m) => ({
        messageId: m.id,
        chatId: m.chatId,
        chatTitle: m.chat?.title || '',
        role: m.role,
        snippet: (m.content || '').slice(0, 240),
        timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp,
        rank: 0,
      }));
      // unused but documents the intent of the escape pass.
      void like;
      return res.json({ query: rawQ, lang, total: results.length, results, fallback: 'like' });
    } catch (fallbackErr) {
      console.error('[search] LIKE fallback failed:', fallbackErr.message);
      return res.status(500).json({ error: 'search failed' });
    }
  }
});

/**
 * Saved searches — small CRUD on the user's named queries.
 *
 *   POST   /api/search/saved   { name, query, filters? }
 *   GET    /api/search/saved
 *   DELETE /api/search/saved/:id
 */
router.post('/saved', authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  const kind = req.body?.kind === 'scientific' ? 'scientific' : 'general';
  const filters = kind === 'scientific'
    ? normalizeSavedSearchFilters(req.body?.filters)
    : (req.body?.filters ?? null);
  const schedule = RESEARCH_ALERT_SCHEDULES.has(req.body?.schedule) ? req.body.schedule : 'manual';
  const active = req.body?.active !== false;
  const notifyInApp = req.body?.notifyInApp !== false;
  if (!name) return res.status(400).json({ error: 'name is required' });
  if (!query) return res.status(400).json({ error: 'query is required' });
  if (name.length > 120) return res.status(400).json({ error: 'name too long' });
  if (query.length > 2000) return res.status(400).json({ error: 'query too long' });
  if (kind === 'scientific' && query.length > 500) return res.status(400).json({ error: 'scientific query too long' });

  try {
    const row = await prisma.savedSearch.create({
      data: {
        userId,
        name,
        query,
        filters: filters || undefined,
        kind,
        schedule: kind === 'scientific' ? schedule : 'manual',
        active,
        notifyInApp,
        nextRunAt: kind === 'scientific' && active ? nextRunForSchedule(schedule) : null,
      },
    });
    res.status(201).json(row);
  } catch (err) {
    console.error('[search/saved] create failed:', err.message);
    res.status(500).json({ error: 'failed to save search' });
  }
});

router.get('/saved', authenticateToken, async (req, res) => {
  const userId = req.user.id;
  try {
    const kind = req.query.kind === 'scientific' ? 'scientific' : null;
    const rows = await prisma.savedSearch.findMany({
      where: { userId, ...(kind ? { kind } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.json({ items: rows });
  } catch (err) {
    console.error('[search/saved] list failed:', err.message);
    res.status(500).json({ error: 'failed to list saved searches' });
  }
});

router.patch('/saved/:id', authenticateToken, async (req, res) => {
  try {
    const existing = await prisma.savedSearch.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!existing) return res.status(404).json({ error: 'not found' });
    const data = {};
    if (typeof req.body?.name === 'string' && req.body.name.trim()) data.name = req.body.name.trim().slice(0, 120);
    if (typeof req.body?.query === 'string' && req.body.query.trim()) data.query = req.body.query.trim().slice(0, existing.kind === 'scientific' ? 500 : 2000);
    if (req.body?.filters && existing.kind === 'scientific') data.filters = normalizeSavedSearchFilters(req.body.filters);
    if (typeof req.body?.notifyInApp === 'boolean') data.notifyInApp = req.body.notifyInApp;
    if (typeof req.body?.active === 'boolean') data.active = req.body.active;
    if (RESEARCH_ALERT_SCHEDULES.has(req.body?.schedule) && existing.kind === 'scientific') data.schedule = req.body.schedule;
    const nextActive = Object.prototype.hasOwnProperty.call(data, 'active') ? data.active : existing.active;
    const nextSchedule = data.schedule || existing.schedule;
    if (Object.prototype.hasOwnProperty.call(data, 'active') || data.schedule) {
      data.nextRunAt = nextActive ? nextRunForSchedule(nextSchedule) : null;
    }
    if (!Object.keys(data).length) return res.status(400).json({ error: 'no updatable fields' });
    return res.json(await prisma.savedSearch.update({ where: { id: existing.id }, data }));
  } catch (err) {
    console.error('[search/saved] update failed:', err.message);
    return res.status(500).json({ error: 'failed to update saved search' });
  }
});

router.post('/saved/:id/run', authenticateToken, async (req, res) => {
  try {
    const existing = await prisma.savedSearch.findFirst({ where: { id: req.params.id, userId: req.user.id } });
    if (!existing) return res.status(404).json({ error: 'not found' });
    if (existing.kind !== 'scientific') return res.status(400).json({ error: 'scientific saved search required' });
    return res.json(await executeSavedSearch(prisma, existing));
  } catch (err) {
    console.error('[search/saved] run failed:', err.message);
    return res.status(502).json({ error: 'failed to run saved search' });
  }
});

router.delete('/saved/:id', authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const id = req.params.id;
  try {
    const existing = await prisma.savedSearch.findUnique({ where: { id } });
    if (!existing || existing.userId !== userId) {
      return res.status(404).json({ error: 'not found' });
    }
    await prisma.savedSearch.delete({ where: { id } });
    res.json({ ok: true });
  } catch (err) {
    console.error('[search/saved] delete failed:', err.message);
    res.status(500).json({ error: 'failed to delete saved search' });
  }
});

module.exports = router;
