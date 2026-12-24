'use strict';

// Both historical shapes exist in migrations. ADD COLUMN IF NOT EXISTS
// never changes an existing vector(1024) to vector(1536). Resolve the column
// on the configured connection before embedding. Do not inspect user rows.
const layouts = new WeakMap();

async function vectorWidth(db) {
  const known = layouts.get(db);
  if (known && known.until > Date.now()) return known.pending;
  const pending = (async () => {
    const result = await db.$queryRawUnsafe(
      "SELECT pg_catalog.format_type(atttypid, atttypmod) AS shape FROM pg_catalog.pg_attribute " +
      "WHERE attrelid = pg_catalog.to_regclass('user_memories') AND attname = 'embedding' " +
      "AND attnum > 0 AND NOT attisdropped",
    );
    const match = /(?:^|\.)vector\((1024|1536)\)$/.exec(String(result?.[0]?.shape || ''));
    if (!match) throw new Error('unsupported_memory_vector_layout');
    return Number(match[1]);
  })();
  layouts.set(db, { pending, until: Date.now() + 60000 });
  try { return await pending; }
  catch (error) {
    if (layouts.get(db)?.pending === pending) layouts.delete(db);
    throw error;
  }
}

// Chat turns use the existing embedding provider at its native supported
// width. Never slice a wider embedding. A failed lookup skips optional recall.
async function embedTurns(prisma, rag, texts, provider) {
  const targetDim = await vectorWidth(prisma);
  const vectors = targetDim === 1536
    ? await rag.embed(texts)
    : await (provider || require('../embedding-provider')).embed(texts, { targetDim, openaiClient: rag.getOpenAI?.() });
  if (!Array.isArray(vectors) || vectors.length !== texts.length || vectors.some(v => v?.length !== targetDim)) {
    throw new Error('invalid_conversation_embedding');
  }
  return vectors;
}

module.exports = { vectorWidth, embedTurns };
