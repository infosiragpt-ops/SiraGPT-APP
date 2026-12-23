'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contentHash, vecToLiteral, createPgUserMemoryStore } = require('../src/services/user-memory-store');
const { vectorWidth, embedTurns } = require('../src/services/memory/vector-layout');
const vault = require('../src/services/memory/vault');

const vector = seed => Array.from({ length: 1024 }, (_, i) => ((seed * i) % 11 - 6) / 10);
function cosine(a, b) {
  assert.equal(a.length, b.length);
  return a.reduce((n, x, i) => n + x * b[i], 0) / Math.hypot(...a) / Math.hypot(...b);
}

for (const width of [1024, 1536]) {
  test('configured 1024 fact space is preserved for writes, editable facts and queries on vector(' + width + ')', async () => {
    let layouts = 0;
    const writes = [];
    const queries = [];
    const prisma = {
      async $queryRawUnsafe(sql, ...args) {
        if (sql.includes('pg_catalog.pg_attribute')) {
          layouts++;
          assert.equal(args.length, 0);
          return [{ shape: 'extensions.vector(' + width + ')' }];
        }
        queries.push({ sql, args });
        return [];
      },
      async $executeRawUnsafe(sql, ...args) {
        writes.push({ sql, args });
        return 1;
      },
    };
    const store = createPgUserMemoryStore({ prisma, embedder: async texts => texts.map(text => vector(text === 'query' ? 3 : 2)) });
    const item = { fact: 'Trabajo con ilustración botánica' };
    await Promise.all([store.upsertFacts('alice', [item]), store.recall('alice', 'query', 3)]);
    assert.deepEqual(await store.upsertFacts('alice', [item], { existingOnly: true }), { upserted: 1 });
    assert.equal(layouts, 1);
    assert.equal(writes.length, 2);
    assert.equal(queries.length, 1);
    assert.equal(writes[0].args[2], vault.contentHash(item.fact));
    assert.equal(writes[1].args[2], vault.contentHash(item.fact));
    assert.match(writes[1].sql, /UPDATE user_memories SET embedding/);
    assert.match(writes[1].sql, /WHERE user_id = \$1 AND content = \$2 AND content_hash = \$3/);
    assert.doesNotMatch(writes[1].sql, /INSERT INTO|SET category|SET source/);
    const written = JSON.parse(writes[0].args[3]);
    const query = JSON.parse(queries[0].args[1]);
    assert.equal(written.length, width);
    assert.equal(query.length, width);
    assert.deepEqual(written, JSON.parse(writes[1].args[3]));
    assert.deepEqual(written.slice(0, 1024), vector(2));
    assert.ok(written.slice(1024).every(x => x === 0));
    assert.ok(Math.abs(cosine(written, query) - cosine(vector(2), vector(3))) < 1e-12);
  });
}

test('vault and vector writer share identities, including case-sensitive bookmarks', () => {
  for (const text of ['Índice de Poesía', 'https://docs.example.org/Manual?a=A']) {
    assert.equal(contentHash(text), vault.contentHash(text));
  }
  assert.notEqual(contentHash('https://docs.example.org/Guia'), contentHash('https://docs.example.org/guia'));
});

test('bad layout fails before embedding or writing, successful retry is cached independently per client', async () => {
  let count = 0;
  const db = { async $queryRawUnsafe() { return [{ shape: count++ ? 'vector(1536)' : 'vector(384)' }]; } };
  const other = { async $queryRawUnsafe() { return [{ shape: 'vector(1024)' }]; } };
  const store = createPgUserMemoryStore({ prisma: db, embedder: async () => assert.fail('bad layout reached embedder') });
  await assert.rejects(store.upsertFacts('owner', [{ fact: 'Ilustración' }]), /unsupported_memory_vector_layout/);
  assert.equal(await vectorWidth(db), 1536);
  assert.equal(await vectorWidth(other), 1024);
  assert.equal(await vectorWidth(db), 1536);
  assert.equal(count, 2);
  assert.throws(() => vecToLiteral([NaN, ...vector(2).slice(1)]), /invalid_memory_embedding/);
});

test('turn embedding uses the actual vector width, never a truncated or wrong-size result', async () => {
  const requested = [];
  const turn = 'Patrón de ilustración para la colección.';
  const db = shape => ({ async $queryRawUnsafe() { return [{ shape }]; } });
  const rag = { embed: async texts => { requested.push('rag'); return texts.map(() => new Float32Array(1536)); } };
  const provider = { embed: async (texts, { targetDim }) => {
    requested.push(targetDim);
    return texts.map(() => new Float32Array(targetDim));
  } };
  assert.equal((await embedTurns(db('vector(1536)'), rag, [turn], provider))[0].length, 1536);
  assert.equal((await embedTurns(db('vector(1024)'), rag, [turn], provider))[0].length, 1024);
  assert.deepEqual(requested, ['rag', 1024]);
  await assert.rejects(embedTurns(db('vector(1024)'), rag, [turn], rag), /invalid_conversation_embedding/);
});

test('one invalid fact in an embedding batch prevents partial writes', async () => {
  let writes = 0;
  const store = createPgUserMemoryStore({
    prisma: {
      async $queryRawUnsafe() { return [{ shape: 'vector(1024)' }]; },
      async $executeRawUnsafe() { writes++; return 1; },
    },
    embedder: async () => [vector(3), new Float32Array(512)],
  });
  await assert.rejects(store.upsertFacts('owner', [{ fact: 'Una' }, { fact: 'Otra' }]), /expected 1024/);
  assert.equal(writes, 0);
});
