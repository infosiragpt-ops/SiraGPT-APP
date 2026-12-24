-- Local fixture for memory-postgres.cjs, only on its disposable test database.
-- Simulate the optional-vector layout after checking the catalog. Existing
-- synthetic identifiers, vectors and foreign keys must survive the exercise.
DO $plain_facts$
DECLARE
  required boolean;
BEGIN
  LOCK TABLE public.user_memories IN ACCESS EXCLUSIVE MODE NOWAIT;
  SELECT a.attnotnull INTO STRICT required
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
  JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_type'::regclass
    AND d.objid = t.oid AND d.deptype = 'e' AND d.refclassid = 'pg_catalog.pg_extension'::regclass
  JOIN pg_catalog.pg_extension ext ON ext.oid = d.refobjid AND ext.extname = 'vector'
  WHERE a.attrelid = 'public.user_memories'::regclass AND a.attname = 'embedding'
    AND a.attnum > 0 AND NOT a.attisdropped AND t.typname = 'vector'
    AND a.atttypmod IN (1024, 1536)
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute i
      WHERE i.attrelid = a.attrelid AND i.attname = 'id' AND NOT i.attisdropped
        AND i.atttypid IN ('uuid'::regtype, 'text'::regtype)
    );
  IF required THEN
    ALTER TABLE public.user_memories ALTER COLUMN embedding DROP NOT NULL;
  END IF;
END
$plain_facts$;
