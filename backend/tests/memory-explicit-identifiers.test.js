'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakePrisma } = require('./helpers/fake-memory-prisma');
const vault = require('../src/services/memory/vault');
const edits = require('../src/services/memory/revisions');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const userId = 'memory-id-fixture';

function fixture(t) {
  const db = createFakePrisma();
  vault.resetForTests();
  vault.setDeps({ prisma: db, log: { warn() {}, info() {} } });
  t.after(() => vault.resetForTests());
  // Inspect what the application submits, before the Prisma default can run.
  const insert = t.mock.method(db.userMemory, 'create');
  return { db, submitted: () => insert.mock.calls.map(call => call.arguments[0].data.id) };
}

test('new manual, learned and imported facts supply UUIDs and retries reuse their IDs', async t => {
  const { submitted } = fixture(t);
  const note = { text: 'Usa una tabla por semana.', topic: 'work' };
  const saved = await vault.write(userId, note);
  assert.equal(saved.ok, true);
  assert.equal((await vault.write(userId, note)).entry.id, saved.entry.id);
  const learned = await vault.recordFacts(userId, [{ text: 'Prefiere gráficos de barras.' }]);
  assert.equal(learned.stored, 1);
  t.mock.method(require('../src/services/memory-document'), 'getDocument', () => ({
    entries: [{ text: 'Escribe los meses completos.' }, { text: 'Escribe los meses completos.' }],
  }));
  assert.equal((await vault.importLegacy('legacy-fixture')).imported, 1);
  assert.equal((await vault.importLegacy('legacy-fixture')).imported, 0);
  const ids = submitted();
  assert.equal(ids.length, 3);
  for (const id of ids) assert.match(id, uuid);
  assert.equal(ids[0], saved.entry.id);
  assert.equal(new Set(ids).size, 3);
});

test('consolidation supplies a new UUID and undo restores the original text ID exactly', async t => {
  const { db, submitted } = fixture(t);
  const existing = 'cmemoryfixture00000000001';
  const content = 'Prepara una tabla cada lunes.';
  await db.userMemory.create({ data: { id: existing, userId, content, category: 'work',
    source: 'manual', contentHash: vault.contentHash(content) } });
  const accepted = await edits.inputs(db, userId);
  assert.deepEqual(accepted.map(row => row.id), [existing]);
  const result = await edits.commit(db, userId, accepted, {
    entries: [{ from: [existing], text: 'Prepara un cuadro semanal el lunes.', topic: 'work', importance: 0.7 }],
    drop: [],
  }, {}, Date.now);
  assert.equal(result.ok, true, result.error);
  const [changed] = await vault.list(userId);
  assert.equal((await edits.revert(db, userId, result.report.id, Date.now)).ok, true);
  assert.deepEqual((await vault.list(userId)).map(row => [row.id, row.text]), [[existing, content]]);
  assert.match(submitted()[1], uuid);
  assert.deepEqual(submitted(), [existing, changed.id, existing]);
});
