'use strict';

// Route-level contract tests for DELETE /api/memory ("forget me").
//
// This is a PRIVACY action that must clear BOTH the per-user memory
// document and the learned vector facts. If the vector store fails to
// clear, the endpoint must NOT report full success — otherwise the user
// is told they were forgotten while learned facts remain recallable.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-memory-route-'));
process.env.SIRAGPT_COWORK_STORE_DIR = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const express = require('express');
const request = require('supertest');

// Stub the auth middleware BEFORE the route module is required so the
// router's `router.use(authenticateToken)` picks up a pass-through that
// injects a deterministic test user.
const authPath = require.resolve('../src/middleware/auth');
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: {
    authenticateToken: (req, _res, next) => {
      req.user = { id: 'u_test_clear' };
      next();
    },
  },
};

const memoryDocument = require('../src/services/memory-document');
const longTermMemory = require('../src/services/long-term-memory');
const memoryRouter = require('../src/routes/memory');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/memory', memoryRouter);
  return app;
}

test('DELETE /api/memory reports full success when both stores clear', async () => {
  const origDoc = memoryDocument.clear;
  const origVec = longTermMemory.clearUserMemory;
  memoryDocument.clear = () => true;
  longTermMemory.clearUserMemory = async () => ({ cleared: 0 });
  try {
    const res = await request(makeApp()).delete('/api/memory');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.documentCleared, true);
    assert.equal(res.body.vectorCleared, true);
  } finally {
    memoryDocument.clear = origDoc;
    longTermMemory.clearUserMemory = origVec;
  }
});

test('DELETE /api/memory does NOT report success when vector clear fails', async () => {
  const origDoc = memoryDocument.clear;
  const origVec = longTermMemory.clearUserMemory;
  memoryDocument.clear = () => true;
  longTermMemory.clearUserMemory = async () => {
    throw new Error('vector store unavailable');
  };
  try {
    const res = await request(makeApp()).delete('/api/memory');
    assert.equal(res.status, 500);
    assert.notEqual(res.body.ok, true);
    assert.equal(res.body.partial, true);
    assert.equal(res.body.documentCleared, true);
    assert.equal(res.body.vectorCleared, false);
  } finally {
    memoryDocument.clear = origDoc;
    longTermMemory.clearUserMemory = origVec;
  }
});

test('DELETE /api/memory fails closed when the document clear itself throws', async () => {
  const origDoc = memoryDocument.clear;
  const origVec = longTermMemory.clearUserMemory;
  let vectorAttempted = false;
  memoryDocument.clear = () => {
    throw new Error('disk write failed');
  };
  longTermMemory.clearUserMemory = async () => {
    vectorAttempted = true;
    return { cleared: 0 };
  };
  try {
    const res = await request(makeApp()).delete('/api/memory');
    assert.equal(res.status, 500);
    assert.notEqual(res.body.ok, true);
    assert.equal(res.body.documentCleared, false);
    assert.equal(res.body.vectorCleared, false);
    assert.equal(vectorAttempted, false, 'must not touch vector store after document clear failed');
  } finally {
    memoryDocument.clear = origDoc;
    longTermMemory.clearUserMemory = origVec;
  }
});

test('clear retires disk context, frozen notes and pending writes across reloads for just one owner', async () => {
  const active = require('../src/services/active-memory');
  const curated = require('../src/services/agents/hermes-curated-memory');
  const disk = require('../src/services/cowork-disk-persistence');
  const owner = 'u_test_clear', other = 'u_test_clear::other';
  const origVec = longTermMemory.clearUserMemory;
  longTermMemory.clearUserMemory = async () => ({ cleared: 0 });
  try {
    const entry = active.createMemoryEntry(owner, 'Prueba de recuerdo guardado');
    disk.saveMemoryEntries(owner, [entry]);
    active.createMemoryEntry(owner, 'Escritura aún pendiente');
    const otherEntry = active.createMemoryEntry(other, 'Conservar la segunda cuenta');
    disk.saveMemoryEntries(other, [otherEntry]);
    curated.add(owner, { target: 'user', content: 'Primera cuenta: castellano' });
    curated.add(other, { target: 'user', content: 'Segunda cuenta: francés' });
    assert.match(curated.getFrozenPromptBlock(owner, { chatId: 'other::demo' }), /castellano/);
    assert.match(curated.getFrozenPromptBlock(other, { chatId: 'demo' }), /francés/);
    const result = await request(makeApp()).delete('/api/memory').expect(200);
    assert.equal(result.body.contextCleared, true);
    assert.equal(active.listEntries(owner).length, 0);
    assert.equal(curated.status(owner).snapshots, 0);
    assert.equal(curated.status(other).snapshots, 1);
    await new Promise(resolve => setTimeout(resolve, 475));
    active.stopCleanup();
    delete require.cache[require.resolve('../src/services/active-memory')];
    const restarted = require('../src/services/active-memory');
    try {
      curated.resetForTests();
      assert.equal(restarted.listEntries(owner).length, 0);
      assert.equal(restarted.listEntries(other).length, 1);
      assert.equal(curated.read(owner, { target: 'user' }).count, 0);
      assert.equal(curated.read(other, { target: 'user' }).count, 1);
    } finally { restarted.stopCleanup(); }
  } finally { longTermMemory.clearUserMemory = origVec; }
});

test('unavailable context storage cannot return a successful erasure', async () => {
  const disk = require('../src/services/cowork-disk-persistence');
  const save = disk.saveCuratedMemory;
  disk.saveCuratedMemory = () => { throw new Error('private fixture'); };
  try {
    const res = await request(makeApp()).delete('/api/memory').expect(500);
    assert.equal(res.body.partial, true);
    assert.equal(res.body.contextCleared, false);
    assert.equal(res.body.vectorCleared, false);
    assert.equal(res.body.error, 'memory_context_clear_failed');
  } finally { disk.saveCuratedMemory = save; }
});

test('conditional edits and deletes use the last reviewed account entry, including same-fold text changes', async t => {
  const vault = require('../src/services/memory/vault');
  const { createFakePrisma } = require('./helpers/fake-memory-prisma');
  const db = createFakePrisma();
  vault.setDeps({ prisma: db, log: { warn() {} } });
  t.after(() => vault.resetForTests());
  const app = makeApp();
  const initial = { text: 'Cafe de lunes', category: 'preference' };
  const added = await request(app).post('/api/memory').send(initial).expect(201);
  const id = added.body.entry.id;
  const target = '/api/memory/' + id;
  const read = async () => (await request(app).get('/api/memory').expect(200)).body.entries.find(e => e.id === id);
  const first = await read();
  assert.match(first.revision, /^[a-f0-9]{32}$/);
  assert.equal(added.body.entry.revision, first.revision);
  const match = e => '"memory-' + e.revision + '"';
  const patch = (etag, body) => request(app).patch(target).set('If-Match', etag).send(body);
  const remove = etag => request(app).delete(target).set('If-Match', etag);
  for (const bad of ['*', 'W/' + match(first), 'bad', match(first) + ', ' + match(first)]) {
    await patch(bad, { text: 'Error' }).expect(400);
    await remove(bad).expect(400);
  }
  assert.deepEqual(await read(), first);
  const corrected = await patch(match(first), { text: 'Café de lunes' }).expect(200);
  const second = await read();
  assert.equal(second.revision, corrected.body.entry.revision);
  assert.notEqual(second.revision, first.revision);
  assert.equal(second.text, 'Café de lunes');
  const stale = await patch(match(first), { text: 'Texto obsoleto' }).expect(412);
  assert.equal(stale.body.error, 'memory_changed');
  assert.equal((await remove(match(first)).expect(412)).body.error, 'memory_changed');
  assert.deepEqual(await read(), second);
  await patch(match(second), { category: 'work' }).expect(200);
  await remove(match(second)).expect(412);
  const last = await read();
  assert.equal(last.category, 'work');
  assert.notEqual(last.revision, second.revision);
  await remove(match(last)).expect(200);
  assert.equal(await read(), undefined);
});
