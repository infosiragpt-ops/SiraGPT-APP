-- Catalog only. Does not read memory content, chats, users or settings.
WITH facts AS (
  SELECT t.relname AS table_name, a.attname AS column_name,
         pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type, a.attnotnull AS required
  FROM pg_catalog.pg_class t
  JOIN pg_catalog.pg_attribute a ON t.oid = a.attrelid
  WHERE t.oid IN (pg_catalog.to_regclass('public.user_memories'),
                  pg_catalog.to_regclass('public.user_memory_embeddings'))
    AND a.attnum > 0 AND NOT a.attisdropped
    AND a.attname IN ('id','user_id','memory_id','content_hash','embedding','embedding_vector')
)
SELECT facts.*,
       (SELECT extversion FROM pg_catalog.pg_extension WHERE extname='vector') AS pgvector,
       EXISTS (
         SELECT 1 FROM pg_catalog.pg_index i
         WHERE i.indrelid = pg_catalog.to_regclass('public.user_memories')
           AND i.indisunique AND i.indisvalid AND i.indisready
           AND i.indexprs IS NULL AND i.indpred IS NULL AND i.indnkeyatts=2
           AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
                FROM pg_catalog.pg_attribute a
                WHERE a.attrelid=i.indrelid AND a.attnum IN (i.indkey[0], i.indkey[1])
               )=ARRAY['content_hash','user_id']
       ) AS has_owner_hash_key
FROM facts
ORDER BY table_name, column_name;
