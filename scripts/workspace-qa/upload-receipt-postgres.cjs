'use strict';

// Two independent Express routers, separate Prisma clients, real local
// multipart traffic and PostgreSQL. No vendor is called, no transcription
// runs. The two apps use the same temporary uploads root unless stated.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { postgres, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { createUploadApp } = require('./upload-receipt-http.cjs');
const express = load('express');
const request = load('supertest');

const part = Buffer.concat([Buffer.from('ID3\x04'), Buffer.alloc(1024)]);
const key = () => 'upload-' + randomUUID() + '-1';

function post(app, id, files = ['brief.mp3'], data = part) {
  const req = request(app).post('/api/files/upload')
    .set('Idempotency-Key', id).field('chatId', 'chat-1')
    .field('uploadReceipt', '1').field('asyncProcessing', '1');
  for (const filename of files) req.attach('files', data, { filename, contentType: 'audio/mpeg' });
  return req;
}

function read(app, id, chatId = 'chat-1') {
  return request(app).get('/api/files/upload/receipt').set('Idempotency-Key', id)
    .query({ chatId }).expect('Cache-Control', 'no-store');
}

test('multipart receipt survives a lost POST reply across HTTP replicas with a shared upload volume', { timeout: 90_000 }, async t => {
  const start = await postgres(t);
  const { db, sql, client } = await start(t, 'upload_receipts');
  const peer = client();
  t.after(() => peer.$disconnect());
  await seedConversation(sql);
  // Match File.createdAt in the production Prisma schema. The one additional
  // fixture rule gives a deterministic database rejection for a single part.
  await sql.query('ALTER TABLE files ALTER COLUMN "createdAt" SET DEFAULT now(), ' +
    'ADD CONSTRAINT qa_reject_one CHECK ("originalName" <> \'rejected.mp3\')');
  const rows = async () => (await sql.query('SELECT id, "userId", filename, size, path, "processingStage" FROM files')).rows;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-receipt-sql-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const shared = { dir: path.join(root, 'shared'), owner: 'owner', sessionId: 'session-owner' };
  const binaries = async dir => (await fs.readdir(path.join(dir, 'owner'))).filter(name => !name.startsWith('.'));

  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  let inserted = 0;
  let loseDatabaseAck = false;
  const producer = db.$extends({ query: { file: {
    async create({ args, query }) {
      if (++inserted === 1) { enter(); await held; }
      const row = await query(args);
      if (loseDatabaseAck) {
        loseDatabaseAck = false;
        throw new Error('Simulated lost acknowledgement after committed INSERT');
      }
      return row;
    },
  } } });
  const a = createUploadApp({ ...shared, db: producer });
  const b = createUploadApp({ ...shared, db: peer });
  const jobs = () => [...a.enqueued, ...b.enqueued];
  const transport = express();
  let lost = 0;
  transport.use((_req, res, next) => {
    const send = res.json.bind(res);
    res.json = body => {
      if (!lost && body.receiptStatus === 'ready' && body.files[0]?.success) {
        lost++;
        return res.destroy();
      }
      return send(body);
    };
    next();
  });
  transport.use(a.app);
  const id = key();
  const first = assert.rejects(post(transport, id).then(res => res), { code: 'ECONNRESET' });
  try {
    await Promise.race([entered, first.then(() => assert.fail('expected a held INSERT'))]);
    assert.equal((await read(b.app, id).expect(202)).body.receiptStatus, 'pending');
    await post(b.app, id).expect(202);
    assert.deepEqual(await rows(), []);
    assert.deepEqual(jobs(), []);
  } finally { release(); await first; }

  assert.equal(lost, 1);
  const stored = await rows();
  assert.equal(stored.length, 1);
  const [row] = stored;
  assert.equal(row.userId, shared.owner);
  assert.equal(row.size, part.byteLength);
  assert.equal(row.processingStage, 'uploaded');
  assert.deepEqual(await fs.readFile(row.path), part);
  const saved = await read(b.app, id).expect(200);
  assert.equal(saved.body.receiptStatus, 'ready');
  assert.deepEqual(saved.body.files.map(f => [f.id, f.index, f.success]), [[row.id, 0, true]]);
  const repeat = await post(b.app, id).expect(200);
  assert.deepEqual(repeat.body.files, saved.body.files);
  const changed = Buffer.from(part);
  changed[changed.length - 1] = 1;
  await post(b.app, id, undefined, changed).expect(409);
  await read(b.app, id, 'other-chat').expect(404);
  await read(b.app, id, 'peer-chat').expect(404);
  const rotated = createUploadApp({ ...shared, db: peer, sessionId: 'other-session' });
  await read(rotated.app, id).expect(404);
  await post(rotated.app, id).expect(409);
  const other = createUploadApp({ ...shared, db: peer, owner: 'other' });
  await read(other.app, id).expect(404);
  await post(other.app, id).expect(404);
  assert.deepEqual(await rows(), stored);
  assert.deepEqual(await binaries(shared.dir), [row.filename]);
  assert.deepEqual(jobs(), [{ userId: shared.owner, fileId: row.id }]);
  assert.deepEqual([...other.enqueued, ...rotated.enqueued], []);
  t.diagnostic('Lost HTTP ACK, concurrent and repeated POST, then recovery: 1 SQL row, 1 binary, 1 simulated dispatch');

  // A disjoint volume cannot read the receipt. The shared File.id prevents
  // another delivery, but the other host cannot claim the upload as a success.
  const secondDir = path.join(root, 'private');
  const isolated = createUploadApp({ ...shared, db: peer, dir: secondDir });
  await read(isolated.app, id).expect(404);
  await post(isolated.app, id).expect(409);
  assert.deepEqual(await rows(), stored);
  assert.deepEqual(await binaries(secondDir), []);
  assert.deepEqual(isolated.enqueued, []);
  await read(b.app, id).expect(200);


  // Loss of just the binary is not evidence that the attachment is usable.
  const moved = row.path + '.offline';
  await fs.rename(row.path, moved);
  try {
    const missing = await read(b.app, id).expect(503);
    assert.deepEqual(missing.body, { receiptStatus: 'unavailable' });
    await post(a.app, id).expect(503);
  } finally { await fs.rename(moved, row.path); }
  await read(b.app, id).expect(200);
  // Loss of the receipt volume must not let a new position in a changed
  // multipart retry start independently of the existing first position.
  const expanded = createUploadApp({ ...shared, db: peer, dir: path.join(root, 'expanded') });
  await post(expanded.app, id, ['brief.mp3', 'extra.mp3']).expect(409);
  await read(expanded.app, id).expect(409);
  assert.deepEqual(await rows(), stored);
  assert.deepEqual(await binaries(path.join(root, 'expanded')), []);
  assert.deepEqual(expanded.enqueued, []);
  assert.equal(jobs().length, 1);

  loseDatabaseAck = true;
  const next = key();
  const databaseLoss = await post(a.app, next).expect(200);
  assert.equal(databaseLoss.body.files[0].success, true);
  assert.deepEqual((await read(b.app, next).expect(200)).body.files, databaseLoss.body.files);
  assert.equal(inserted, 2);
  assert.equal((await rows()).length, 2);
  assert.equal(jobs().length, 2);
  t.diagnostic('Lost database ACK after commit: 1 additional SQL row and dispatch without reinsertion');

  const batch = key();
  const parts = ['brief.mp3', 'rejected.mp3', 'brief.mp3'];
  const partial = await post(b.app, batch, parts).expect(200);
  const files = partial.body.files;
  assert.deepEqual(files.map(f => [f.index, f.success]), [[0, true], [1, false], [2, true]]);
  assert.equal(files[1].id, undefined);
  assert.notEqual(files[0].id, files[2].id);
  assert.deepEqual((await read(a.app, batch).expect(200)).body.files, files);
  assert.deepEqual((await post(a.app, batch, parts).expect(200)).body.files, files);
  await sql.query('UPDATE files SET "deletedAt" = now() WHERE id=$1', [files[0].id]);
  const invalid = await read(a.app, batch).expect(409);
  assert.deepEqual(invalid.body, { receiptStatus: 'conflict' });
  await sql.query('UPDATE files SET "userId" = $1 WHERE id=$2', ['other', row.id]);
  await read(a.app, id).expect(409);
  const all = await rows();
  assert.equal(all.length, 4);
  assert.equal((await binaries(shared.dir)).length, 4);
  assert.deepEqual(jobs().map(j => j.fileId).sort(), all.map(r => r.id).sort());
  t.diagnostic('Partial batch, revoked access, deleted file and separate volume: 4 total SQL rows, 4 binaries, 4 simulated dispatches');

  // If the only committed position was 1, neither repeating [0,1] nor
  // retrying just the failed [0] on another volume can safely infer absence.
  const sparseKey = key();
  const sparse = await post(b.app, sparseKey, ['rejected.mp3', 'brief.mp3']).expect(200);
  assert.deepEqual(sparse.body.files.map(f => [f.index, f.success]), [[0, false], [1, true]]);
  for (const names of [['brief.mp3'], ['brief.mp3', 'other.mp3']]) {
    const dir = path.join(root, 'sparse-' + names.length);
    const retry = createUploadApp({ ...shared, db: peer, dir });
    await read(retry.app, sparseKey).expect(404);
    await post(retry.app, sparseKey, names).expect(409);
    assert.deepEqual(retry.enqueued, []);
    assert.deepEqual(await binaries(dir), []);
  }
  assert.deepEqual((await read(a.app, sparseKey).expect(200)).body.files, sparse.body.files);
  assert.equal((await rows()).length, 5);
  assert.equal(jobs().length, 5);
  t.diagnostic('Volume lost after sparse commit: 1 SQL row at index 1, 0 new dispatches on shortened or expanded retries');
  await sql.query('UPDATE chats SET "deletedAt" = now() WHERE id=$1', ['chat-1']);
  await read(b.app, next).expect(404);
});
