'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fileTextApp } = require('./helpers/file-text-http.cjs');

// This double covers the write contract and fault paths. The companion
// file-text-versions-postgres test exercises actual SQL, locks and reads.
function storage() {
  const file = { id: 'notes', userId: 'owner', originalName: 'Notas.txt', filename: 'upload',
    extractedText: 'Original', deletedAt: null };
  const rows = [];
  let updates = 0;
  const db = {
    file: { findFirst: async ({ where }) => where.id === file.id && where.userId === file.userId ? file : null },
    fileVersion: {
      findFirst: async ({ where }) => rows.findLast(row => row.fileId === where.fileId &&
        (!where.userId || row.userId === where.userId) && (!where.id || row.id === where.id)) || null,
      create: async ({ data }) => {
        const row = { id: 'legacy-' + (rows.length + 1), createdAt: new Date(), ...data };
        rows.push(row);
        return row;
      },
      update: async () => { updates++; throw new Error('synthetic second write failure'); },
    },
    async $queryRaw(strings, id, actor) {
      if (strings.join('?').includes('FROM chats')) return id === 'mine' && actor === file.userId ? [{ id }] : [];
      return id === file.id && actor === file.userId && !file.deletedAt ? [file] : [];
    },
    async $transaction(fn) {
      const count = rows.length;
      try { return await fn(db); } catch (err) {
        rows.length = count;
        throw err;
      }
    },
  };
  return { db, file, rows, updates: () => updates };
}

test('manual edits never acknowledge an empty row, trim text, or update the original', async t => {
  const { db, file, rows, updates } = storage();
  const api = fileTextApp(t, db);
  const original = { ...file };
  const content = '  Línea con e\u0301, 🧩, tabulador\t\r\n\r\nFin.  \n';
  const requestId = randomUUID();
  const body = { content, expectedVersion: 0, requestId, chatId: 'mine' };

  await t.test('one insert contains the full text and the previous update cannot be swallowed', async () => {
    const response = await api.edit(body);
    assert.equal(response.status, 201);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, content);
    assert.equal(updates(), 0);
    assert.equal(response.body.fileId, file.id);
    assert.equal(response.body.requestId, requestId);
    assert.deepEqual(Object.keys(response.body.version).sort(), ['createdAt', 'filename', 'id', 'version']);
    assert.equal(response.body.version.version, 1);
    assert.equal(response.body.version.id, rows[0].id);
    assert.doesNotMatch(JSON.stringify(response.body), /Línea/);
    assert.deepEqual(file, original);
  });

  await t.test('replay reuses only an exact request and conflicts do not append', async () => {
    const replay = await api.edit(body);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.reused, true);
    assert.equal(replay.body.version.id, rows[0].id);
    for (const patch of [{ content: content.trim() }, { summary: 'Otra' }, { chatId: null }, { expectedVersion: 1 }]) {
      const res = await api.edit({ ...body, ...patch });
      assert.equal(res.status, 409);
      assert.deepEqual(res.body, { error: 'request_id_conflict', latestVersion: 1 });
    }
    const stale = await api.edit({ ...body, requestId: randomUUID() });
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.body, { error: 'version_conflict', latestVersion: 1 });
    assert.equal(rows.length, 1);
  });

  await t.test('older callers keep the original response fields and exact whitespace', async () => {
    const legacy = await api.edit({ content, summary: '  Manual  ', chatId: 'mine' });
    assert.equal(legacy.status, 201);
    assert.equal(legacy.body.version.version, 2);
    assert.equal(legacy.body.version.summary, 'Manual');
    assert.equal(legacy.body.version.validationPassed, true);
    assert.equal(legacy.body.version.downloadUrl, null);
    assert.equal(rows[1].content, content);
    assert.equal(rows[1].createdByChatId, 'mine');
    assert.equal(rows[1].artifactId, null);
    assert.deepEqual(file, original);
    assert.equal((await api.edit(body)).body.version.id, rows[0].id);
    assert.equal(rows.length, 2);
  });

  await t.test('invalid UTF-16, NUL, size, version or partial request identity never enter a write', async () => {
    const invalid = [
      { content: 5 }, { content: '' }, { content: ' \r\n\t ' }, { content: 'a\0b' }, { content: 'a\uD800b' },
      { content: 'a\u0001b' }, { content: 'a\fb' }, { content: 'a\uFFFEb' }, { content: 'a\uFFFFb' },
      { content: 'a\uDC00' }, { content: 'x'.repeat(2_000_001) }, { expectedVersion: -1 },
      { expectedVersion: Number.MAX_SAFE_INTEGER + 1 }, { expectedVersion: 1.5 }, { expectedVersion: '0' },
      { requestId: 'bad' }, { requestId: 'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa' },
      { requestId: 'aaaaaaaa-aaaa-4aaa-1aaa-aaaaaaaaaaaa' }, { requestId: undefined }, { expectedVersion: undefined },
    ];
    for (const patch of invalid) assert.equal((await api.edit({ ...body, ...patch })).status, 400);
    assert.equal((await api.list('bad')).status, 400);
    assert.equal(rows.length, 2);
  });

  await t.test('unowned, deleted, unauthenticated or cross-chat requests do not create versions', async () => {
    assert.equal((await api.edit(body, null)).status, 401);
    assert.equal((await api.edit(body, 'peer')).status, 404);
    assert.equal((await api.edit({ ...body, chatId: 'other-chat' })).status, 404);
    file.deletedAt = new Date();
    assert.equal((await api.edit(body)).status, 404);
    file.deletedAt = null;
    assert.equal(rows.length, 2);
  });

  await t.test('an invalid insert receipt rolls back and never replies with 201', async sub => {
    const create = db.fileVersion.create;
    sub.mock.method(db.fileVersion, 'create', async args => ({ ...await create(args), content: null }));
    const result = await api.edit({ content: 'Secreto de prueba' });
    assert.equal(result.status, 500);
    assert.doesNotMatch(JSON.stringify(result.body), /Secreto de prueba/);
    assert.equal(rows.length, 2);
  });
});
