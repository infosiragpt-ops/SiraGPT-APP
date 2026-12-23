'use strict';

/**
 * user-memory-store — optional pgvector-backed durable memory.
 *
 * Enabled only when SIRAGPT_USER_MEMORY_STORE=pgvector. The existing
 * long-term-memory RAG path remains the fallback, so deploys can roll this
 * out after applying the migration and configuring Voyage/Jina keys.
 */

const { contentHash } = require('./memory/fact-identity');
const { vectorWidth } = require('./memory/vector-layout');

const EMBED_DIM = 1024;
const DEFAULT_MODEL = process.env.SIRAGPT_MEMORY_EMBED_MODEL || 'voyage-3-large';
const DEFAULT_PROVIDER = (process.env.SIRAGPT_MEMORY_EMBED_PROVIDER || 'voyage').toLowerCase();

function isEnabled(env = process.env) {
  return env.SIRAGPT_USER_MEMORY_STORE === 'pgvector';
}

/**
 * The pgvector store can be flag-enabled but still lack the embedding
 * provider's API key. In that state we must NOT engage the store: every
 * recall/upsert would throw `VOYAGE_API_KEY not configured` per chat turn.
 * Returning `false` here lets long-term-memory fall back cleanly to its
 * in-memory RAG path (which needs no external key) instead of throwing.
 */
function isConfigured(env = process.env) {
  if (!isEnabled(env)) return false;
  const provider = (env.SIRAGPT_MEMORY_EMBED_PROVIDER || 'voyage').toLowerCase();
  if (provider === 'voyage') return Boolean(env.VOYAGE_API_KEY);
  if (provider === 'jina') return Boolean(env.JINA_API_KEY);
  // `auto` / `ladder`: any provider able to serve 1024 dims with a usable,
  // non-rejected key (OpenAI `dimensions`, Gemini outputDimensionality,
  // Voyage, Jina, Mistral) — see services/embedding-provider.
  if (provider === 'auto' || provider === 'ladder' || provider === 'openai' || provider === 'gemini' || provider === 'mistral') {
    try { return require('./embedding-provider').isAvailable(EMBED_DIM, env); } catch { return false; }
  }
  // Unknown provider: let getStore() proceed so embedTexts surfaces the
  // explicit "unsupported provider" error rather than silently disabling.
  return true;
}

function vecToLiteral(vector, width = EMBED_DIM) {
  if (!Array.isArray(vector) && !(vector instanceof Float32Array)) {
    throw new TypeError('user-memory-store: embedding vector must be an array');
  }
  if (vector.length !== EMBED_DIM) {
    throw new Error(`user-memory-store: expected ${EMBED_DIM}-dimension embedding, got ${vector.length}`);
  }
  if (!vector.every(Number.isFinite)) throw new Error('invalid_memory_embedding');
  if (width !== EMBED_DIM && width !== 1536) throw new Error('unsupported_memory_vector_layout');
  // Facts always use the configured 1024-space model. On wider storage,
  // embedding the same vector in a zero-extended space on both write and
  // query preserves dot products, norms and cosine distance exactly.
  const parts = Array.from(vector, n => n.toFixed(6));
  while (parts.length < width) parts.push('0');
  return '[' + parts.join(',') + ']';
}

async function postJson(url, headers, body, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    // Bound the embedding-provider call (Voyage/Jina) so a stall can't hang the
    // memory write/recall path.
    signal: AbortSignal.timeout(Number(process.env.EMBED_TIMEOUT_MS) || 15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`embedding provider failed: ${res.status} ${text.slice(0, 160)}`);
  }
  return res.json();
}

function coerceEmbedding(vector) {
  if (!Array.isArray(vector)) throw new Error('embedding provider returned no vector');
  if (vector.length !== EMBED_DIM) {
    throw new Error(`embedding provider returned ${vector.length} dims; configure a ${EMBED_DIM}-dim memory model`);
  }
  return Float32Array.from(vector);
}

async function embedTexts(texts, opts = {}) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  const provider = (opts.provider || DEFAULT_PROVIDER).toLowerCase();
  const model = opts.model || DEFAULT_MODEL;
  const fetchImpl = opts.fetch || globalThis.fetch;

  if (provider === 'voyage') {
    const apiKey = opts.apiKey || process.env.VOYAGE_API_KEY;
    if (!apiKey) throw new Error('VOYAGE_API_KEY not configured for pgvector user memory');
    const json = await postJson(
      'https://api.voyageai.com/v1/embeddings',
      { authorization: `Bearer ${apiKey}` },
      { model, input: texts, input_type: 'document', output_dimension: EMBED_DIM },
      fetchImpl,
    );
    return (json.data || []).map(item => coerceEmbedding(item.embedding));
  }

  if (provider === 'jina') {
    const apiKey = opts.apiKey || process.env.JINA_API_KEY;
    if (!apiKey) throw new Error('JINA_API_KEY not configured for pgvector user memory');
    const json = await postJson(
      'https://api.jina.ai/v1/embeddings',
      { authorization: `Bearer ${apiKey}` },
      { model: opts.model || 'jina-embeddings-v3', input: texts, dimensions: EMBED_DIM },
      fetchImpl,
    );
    return (json.data || []).map(item => coerceEmbedding(item.embedding));
  }

  if (provider === 'auto' || provider === 'ladder' || provider === 'openai' || provider === 'gemini' || provider === 'mistral') {
    // Memory ladder: 1024-dim vectors from whichever provider is healthy;
    // sticky per dimension so one memory table never mixes two spaces.
    const ladder = require('./embedding-provider');
    const env = provider === 'auto' || provider === 'ladder'
      ? process.env
      : { ...process.env, SIRAGPT_EMBED_PROVIDER_ORDER: provider };
    const vecs = await ladder.embed(texts, { targetDim: EMBED_DIM, env, fetchImpl, inputType: 'document' });
    return vecs.map((v) => coerceEmbedding(Array.from(v)));
  }

  throw new Error(`unsupported memory embedding provider: ${provider}`);
}

function createPgUserMemoryStore({ prisma, embedder = embedTexts, storageWidth = vectorWidth } = {}) {
  if (!prisma) {
    // Lazy to preserve the feature-off import path while still sharing the
    // process-wide configured and instrumented Prisma client.
    prisma = require('../config/database');
  }

  return {
    async upsertFacts(userId, facts, { existingOnly = false, mayPersistMemory } = {}) {
      if (!userId || !Array.isArray(facts) || facts.length === 0) return { upserted: 0 };
      const clean = facts
        .filter(f => f && typeof f.fact === 'string' && f.fact.trim())
        .map(f => ({
          content: f.fact.trim(),
          category: f.category || 'knowledge',
          confidence: typeof f.confidence === 'number' ? f.confidence : 0.8,
          importanceScore: typeof f.importanceScore === 'number' ? f.importanceScore : 0.1,
          source: f.source || null,
        }));
      if (clean.length === 0) return { upserted: 0 };

      const width = await storageWidth(prisma);
      if (mayPersistMemory && !await mayPersistMemory(userId)) return { upserted: 0 };
      const embeddings = await embedder(clean.map(f => f.content));
      if (!Array.isArray(embeddings) || embeddings.length !== clean.length) throw new Error('invalid_memory_batch');
      const literals = embeddings.map(value => vecToLiteral(value, width));
      const persist = async db => {
        let upserted = 0;
        for (let i = 0; i < clean.length; i++) {
          const f = clean[i];
          const hash = contentHash(f.content);
          const embedding = literals[i];
          if (existingOnly) {
            // An extractor already wrote this through the vault. A deleted,
            // edited or reclassified fact must not be recreated while embedding.
            upserted += Number(await db.$executeRawUnsafe(
              `UPDATE user_memories SET embedding = $4::vector
               WHERE user_id = $1 AND content = $2 AND content_hash = $3
                 AND (source IS NULL OR source NOT LIKE 'chat:%')
                 AND (category IS NULL OR category NOT IN ('conversation-turn-user', 'conversation-turn-assistant', 'chat_turn_user', 'chat_turn_assistant'))`,
              userId, f.content, hash, embedding,
            ));
            continue;
          }
          // eslint-disable-next-line no-await-in-loop
          upserted += Number(await db.$executeRawUnsafe(
            `INSERT INTO user_memories
               (user_id, content, content_hash, embedding, category, importance_score, confidence, source, access_count, id, updated_at)
             VALUES ($1, $2, $3, $4::vector, $5, $6, $7, $8, 1, gen_random_uuid(), NOW())
             ON CONFLICT (user_id, content_hash)
             DO UPDATE SET
               embedding = EXCLUDED.embedding,
               category = COALESCE(user_memories.category, EXCLUDED.category),
               importance_score = LEAST(1.0, user_memories.importance_score + 0.05),
               confidence = GREATEST(user_memories.confidence, EXCLUDED.confidence),
               source = COALESCE(user_memories.source, EXCLUDED.source),
               access_count = user_memories.access_count + 1,
               last_accessed_at = NOW()
             WHERE user_memories.content = EXCLUDED.content
               AND (user_memories.source IS NULL OR user_memories.source NOT LIKE 'chat:%')
               AND (user_memories.category IS NULL OR user_memories.category NOT IN ('conversation-turn-user', 'conversation-turn-assistant', 'chat_turn_user', 'chat_turn_assistant'))`,
            userId,
            f.content,
            hash,
            embedding,
            f.category,
            f.importanceScore,
            f.confidence,
            f.source,
          ));
        }
        return { upserted };
      };
      if (!mayPersistMemory) return persist(prisma);
      return require('./memory/commit').commitAutomaticMemory(prisma, userId, persist, { upserted: 0 });
    },

    async recall(userId, query, k = 5, { deferAccess, reinforce = false } = {}) {
      if (!userId || !query) return [];
      const width = await storageWidth(prisma);
      const deferred = typeof deferAccess === 'function';
      if (deferred && !await require('./memory/automatic').readAutomaticMemory(prisma, userId)) return [];
      const [queryEmbedding] = await embedder([query]);
      const q = vecToLiteral(queryEmbedding, width);
      const limit = Math.max(1, Math.min(Number(k) || 5, 20));
      // The adapter schedules both the access count and any promotion after
      // a live read. Direct callers keep the synchronous access count.
      const touch = deferred ? '' : `,
         touched AS (
           UPDATE user_memories
           SET access_count = user_memories.access_count + 1,
               last_accessed_at = NOW()
           WHERE user_id = $1 AND id IN (SELECT id FROM ranked)
           RETURNING id
         )`;
      const rows = await prisma.$queryRawUnsafe(
        `WITH ranked AS (
           SELECT id, xmin::text AS revision, content, category, importance_score, confidence, access_count,
                  1 - (embedding <=> $2::vector) AS cosine
           FROM user_memories
           WHERE user_id = $1
             AND embedding IS NOT NULL
             AND (source IS NULL OR source NOT LIKE 'chat:%')
             AND (category IS NULL OR category NOT IN ('conversation-turn-user', 'conversation-turn-assistant', 'chat_turn_user', 'chat_turn_assistant'))
           ORDER BY embedding <=> $2::vector
           LIMIT $3
         )${touch}
         SELECT id::text AS id, revision, content, category, importance_score, confidence, access_count, cosine
         FROM ranked
         ORDER BY (cosine * 0.75 + importance_score * 0.20 + LEAST(access_count, 10) / 10.0 * 0.05) DESC`,
        userId,
        q,
        limit,
      );
      const hits = rows.filter(r => r.cosine != null && Number.isFinite(Number(r.cosine)));
      if (deferred && hits.length) {
        if (!await require('./memory/automatic').readAutomaticMemory(prisma, userId)) return [];
        // xmin is the version of this exact PostgreSQL tuple. A deleted,
        // replaced or edited fact never qualifies for a late reinforcement.
        // Keep both the identity and the operation out of the public hits.
        const seen = JSON.stringify(hits.map(({ id, revision }) => ({ id, revision })));
        deferAccess(() => require('./memory/commit').commitAutomaticMemory(prisma, userId,
          tx => tx.$executeRawUnsafe(
            `UPDATE user_memories AS m
             SET access_count = m.access_count + 1, last_accessed_at = NOW(),
                 importance_score = CASE WHEN $3::boolean AND m.importance_score >= 0.8
                   THEN LEAST(1.0, m.importance_score + 0.05) ELSE m.importance_score END
             FROM jsonb_to_recordset($2::jsonb) AS seen(id text, revision text)
             WHERE m.user_id = $1 AND m.id::text = seen.id AND m.xmin::text = seen.revision`,
            userId, seen, reinforce === true,
          ), 0));
      }
      return hits.map(r => ({
        text: r.content,
        category: r.category || 'knowledge',
        // Mirror the SQL ORDER BY exactly — the returned score dropped the
        // access_count term, so it disagreed with the order rows came back in.
        score: Number(r.cosine || 0) * 0.75
          + Number(r.importance_score || 0) * 0.2
          + (Math.min(Number(r.access_count || 0), 10) / 10) * 0.05,
        cosine: Number(r.cosine || 0),
        importance: Number(r.importance_score || 0),
        confidence: Number(r.confidence || 0),
        mentions: Number(r.access_count || 0),
      }));
    },

    async clear(userId) {
      if (!userId) return { removed: 0 };
      const removed = await prisma.$executeRawUnsafe(
        `DELETE FROM user_memories WHERE user_id = $1`,
        userId,
      );
      return { removed: Number(removed || 0) };
    },

    async stats(userId) {
      const rows = await prisma.$queryRawUnsafe(
        `SELECT COUNT(*)::int AS memories,
                COUNT(DISTINCT category)::int AS categories,
                COALESCE(AVG(importance_score), 0)::float AS avg_importance
         FROM user_memories WHERE user_id = $1
           AND (source IS NULL OR source NOT LIKE 'chat:%')
           AND (category IS NULL OR category NOT IN ('conversation-turn-user', 'conversation-turn-assistant', 'chat_turn_user', 'chat_turn_assistant'))`,
        userId,
      );
      const row = rows[0] || {};
      return {
        memories: Number(row.memories || 0),
        categories: Number(row.categories || 0),
        avgImportance: Number(row.avg_importance || 0),
        dim: EMBED_DIM,
        store: 'pgvector',
      };
    },
  };
}

let singleton = null;
let warnedUnconfigured = false;
function getStore() {
  if (!isEnabled()) return null;
  if (!isConfigured()) {
    // Detect the unconfigured state ONCE: log a single startup-style
    // warning, then return null so callers degrade to the RAG fallback
    // silently instead of throwing/logging on every chat turn.
    if (!warnedUnconfigured) {
      warnedUnconfigured = true;
      const provider = (process.env.SIRAGPT_MEMORY_EMBED_PROVIDER || 'voyage').toLowerCase();
      const keyName = provider === 'jina' ? 'JINA_API_KEY' : 'VOYAGE_API_KEY';
      console.warn(
        `[user-memory-store] SIRAGPT_USER_MEMORY_STORE=pgvector but ${keyName} is not set; ` +
        'falling back to in-memory RAG user memory (set the key to enable pgvector).',
      );
    }
    return null;
  }
  if (!singleton) singleton = createPgUserMemoryStore();
  return singleton;
}

module.exports = {
  EMBED_DIM,
  contentHash,
  createPgUserMemoryStore,
  embedTexts,
  getStore,
  isConfigured,
  isEnabled,
  vecToLiteral,
};
