'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const express = require('express');
const request = require('supertest');
const { __sessionDedup } = require('../src/middleware/auth');
const { installAuthSessionMock, buildRouteTestApp, reloadModule } = require('./http-test-utils');

const KEY = 'upload-' + randomUUID() + '-1';
const NAME = 'synthetic-internal.txt';
const BODY = 'Synthetic attachment AA';
const chatId = 'synthetic-chat';
const text = (body = BODY) => ({ name: NAME, mime: 'text/plain', data: Buffer.from(body) });
const audio = { name: 'synthetic.mp3', mime: 'audio/mpeg', data: Buffer.concat([Buffer.from('ID3\x04'), Buffer.alloc(1024)]) };

// Real Express, auth middleware, multipart parsing, upload policy, disk and
// receipts. Test doubles only for the account, data and extraction workers.
async function fixture(t) {
  __sessionDedup.clear();
  const auth = installAuthSessionMock();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'upload-receipt-'));
  const previous = process.env.UPLOAD_DIR;
  process.env.UPLOAD_DIR = dir;
  delete require.cache[require.resolve('../src/middleware/upload')];
  const prisma = require('../src/config/database');
  const media = require('../src/services/media-transcription-queue');
  const rows = new Map();
  const ctx = { beforeCreate: null, rows, prisma, dir, inserts: 0, scheduled: 0, media: [], dropped: 0, live: true };
  const restorers = [];
  function replace(obj, method, value) {
    const old = obj[method];
    obj[method] = value;
    restorers.push(() => { obj[method] = old; });
  }
  replace(prisma, '$queryRawUnsafe', async () => []); // activity write-behind
  const originalSession = prisma.session.findUnique;
  replace(prisma.session, 'findUnique', async args => {
    const session = await originalSession(args);
    return session && ctx.rotate ? { ...session, id: 'new-synthetic-session' } : session;
  });
  replace(prisma.chat, 'findFirst', async ({ where }) => {
    assert.equal(where.userId, auth.user.id);
    assert.equal(where.deletedAt, null);
    return where.id === chatId && ctx.live ? { id: chatId } : null;
  });
  replace(prisma.file, 'create', async ({ data }) => {
    const ordinal = ++ctx.inserts;
    if (ctx.beforeCreate) await ctx.beforeCreate(data, ordinal);
    const row = { id: 'file-' + ordinal, deletedAt: null, ...data };
    rows.set(row.id, row);
    if (ctx.afterCreate) await ctx.afterCreate(row);
    return row;
  });
  replace(prisma.file, 'findFirst', async ({ where }) => {
    assert.equal(where.userId, auth.user.id);
    if (typeof where.id !== 'string') {
      const { gte, lte, startsWith } = where.id;
      return [...rows.values()].find(row => row.userId === where.userId &&
        row.id >= gte && row.id <= lte && row.id.startsWith(startsWith));
    }
    assert.equal(where.deletedAt, null);
    if (ctx.unavailable) throw new Error('offline fixture');
    const row = rows.get(where.id);
    return row && !row.deletedAt && row.userId === where.userId ? row : null;
  });
  replace(prisma.file, 'update', async ({ where, data }) => Object.assign(rows.get(where.id), data));
  replace(prisma.file, 'findMany', async ({ where }) => {
    assert.equal(where.userId, auth.user.id);
    assert.equal(where.deletedAt, null);
    if (ctx.unavailable) throw new Error('offline fixture');
    return [...rows.values()].reverse().filter(row =>
      row.userId === where.userId && row.deletedAt === null && where.id.in.includes(row.id));
  });
  replace(media, 'enqueueMediaTranscription', async data => { ctx.media.push(data.fileId); });
  const normal = global.setImmediate;
  t.mock.method(global, 'setImmediate', (fn, ...args) => {
    if (fn.name === 'drainAsyncFileProcessingQueue') { ctx.scheduled++; return; }
    return normal(fn, ...args);
  });
  t.after(async () => {
    for (const restore of restorers.reverse()) restore();
    auth.restore();
    if (previous === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = previous;
    delete require.cache[require.resolve('../src/middleware/upload')];
    delete require.cache[require.resolve('../src/routes/files')];
    await fs.rm(dir, { force: true, recursive: true });
  });

  const app = express();
  app.use((req, res, next) => {
    if (ctx.dropAck && req.method === 'POST') {
      const send = res.json.bind(res);
      res.json = body => {
        if (body.files) {
          ctx.dropAck = false;
          ctx.dropped++;
          return res.destroy();
        }
        return send(body);
      };
    }
    next();
  });
  app.use(buildRouteTestApp('/api/files', reloadModule('../src/routes/files')));
  function post(parts = [text()], fields = {}, key = KEY) {
    const req = request(app).post('/api/files/upload').set('Authorization', auth.authHeader);
    if (key) req.set('Idempotency-Key', key);
    for (const [field, value] of Object.entries({ uploadReceipt: '1', asyncProcessing: '1', chatId, ...fields })) {
      if (value !== undefined) req.field(field, value);
    }
    for (const part of parts) req.attach('files', part.data, { filename: part.name, contentType: part.mime });
    return req;
  }
  function get(query = { chatId }, key = KEY) {
    return request(app).get('/api/files/upload/receipt').query(query)
      .set('Authorization', auth.authHeader).set('Idempotency-Key', key);
  }
  const userDir = path.join(dir, auth.user.id);
  const binaries = async () => (await fs.readdir(userDir)).filter(name => !name.startsWith('.'));
  return Object.assign(ctx, { app, auth, get, post, userDir, binaries });
}

for (const part of [text(), audio]) {
  test('lost response for ' + part.mime + ' followed by the same POST and a GET, one insert and one job', async t => {
    const h = await fixture(t);
    h.dropAck = true;
    await assert.rejects(h.post([part]).then(value => value), { code: 'ECONNRESET' });
    assert.equal(h.dropped, 1);
    assert.equal(h.inserts, 1);
    const repeat = await h.post([part]).expect(200);
    assert.equal(h.inserts, 1);
    assert.equal(h.scheduled + h.media.length, 1);
    const replay = await h.get().expect(200).expect('Cache-Control', 'no-store');
    for (const res of [repeat, replay]) {
      assert.equal(res.body.receiptStatus, 'ready');
      assert.equal(res.body.files.length, 1);
      assert.equal(res.body.files[0].index, 0);
      assert.equal(res.body.files[0].id, [...h.rows.keys()][0]);
      assert.match(res.body.files[0].id, /^c[a-z0-9]{22}00$/);
      assert.equal(res.body.files[0].name, part.name);
      assert.equal(res.body.files[0].success, true);
      assert.equal(res.body.files[0].extractedText, null);
    }
    assert.equal(h.inserts, 1);
    assert.equal(h.scheduled + h.media.length, 1);
    assert.equal((await h.binaries()).length, 1);
  });
}

test('a parallel POST and a status GET see the same pending reservation before the first insert', async t => {
  const h = await fixture(t);
  let release;
  let entered;
  const wait = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  h.beforeCreate = async () => { entered(); await wait; };
  const first = h.post().then(res => res);
  try {
    await Promise.race([started, first.then(() => assert.fail('expected a pending producer'))]);
    for (const request of [h.post(), h.get()]) {
      const res = await request.expect(202).expect('Retry-After', '1').expect('Cache-Control', 'no-store');
      assert.deepEqual(res.body, { receiptStatus: 'pending' });
    }
    assert.equal(h.inserts, 1);
    assert.equal((await h.binaries()).length, 1);
  } finally {
    release();
    await first;
  }
  assert.equal((await first).status, 200);
  await h.get().expect(200);
  assert.equal(h.scheduled, 1);
});

test('fingerprint covers byte changes, order, filename, MIME, channel and per-part metadata', async t => {
  const h = await fixture(t);
  const first = await h.post([text(), audio]).expect(200);
  const metadata = JSON.stringify([null, { tier: 'copy', sourceSize: 45, sourceName: 'camera.mp4' }]);
  for (const [parts, fields] of [
    [[text(BODY.slice(0, -1) + 'B'), audio]], [[audio, text()]], [[text()]],
    [[{ ...text(), name: 'other.txt' }, audio]], [[{ ...text(), mime: 'application/octet-stream' }, audio]],
    [[text(), audio], { sourceChannel: 'paste' }], [[text(), audio], { clientExtracted: metadata }],
  ]) {
    const res = await h.post(parts, fields).expect(409);
    assert.deepEqual(res.body, { receiptStatus: 'conflict' });
  }
  assert.deepEqual((await h.get()).body.files, first.body.files);
  assert.equal(h.inserts, 2);
  assert.equal(h.scheduled, 1);
  assert.equal(h.media.length, 1);
  assert.equal((await h.binaries()).length, 2);
});

test('one failed part between two same-name files stays failed and cannot alias a successful part', async t => {
  const h = await fixture(t);
  h.beforeCreate = (_, index) => { if (index === 2) throw new Error('private synthetic db failure'); };
  const parts = [audio, audio, audio];
  const first = await h.post(parts).expect(200);
  for (const res of [first, await h.post(parts).expect(200), await h.get().expect(200)]) {
    assert.equal(res.body.receiptStatus, 'ready');
    const files = res.body.files;
    assert.deepEqual(files.map(f => [f.index, f.success]), [[0, true], [1, false], [2, true]]);
    assert.equal(files[1].code, 'db_create_failed');
    assert.equal(files[1].processingStage, 'failed');
    assert.equal(files[1].id, undefined);
    assert.equal(files[1].url, undefined);
    assert.doesNotMatch(files[1].error, /private/);
    assert.notEqual(files[0].id, files[2].id);
    assert.deepEqual(files, first.body.files);
  }
  assert.deepEqual([...h.media].sort(), [first.body.files[0].id, first.body.files[2].id].sort());
  assert.equal(h.inserts, 3);
  assert.equal((await h.binaries()).length, 2);
});

test('missing, different session, wrong or deleted chat, stale file and read failures never expose the batch', async t => {
  const h = await fixture(t);
  const none = async (req, code, receiptStatus) => {
    const res = await req.expect(code);
    assert.deepEqual(res.body, { receiptStatus });
  };
  await none(h.get(), 404, 'missing');
  await none(h.post([text()], { chatId: 'not-the-owner' }), 404, 'missing');
  assert.equal(h.inserts, 0);
  assert.equal((await h.binaries()).length, 0);
  await h.post().expect(200);
  await none(h.get({}), 404, 'missing');
  await none(h.post([text()], { chatId: undefined }), 409, 'conflict');
  // The fake session deliberately changes ID under the same fixture login.
  // Clear the 50 ms query cache when switching this same mock login.
  h.rotate = true;
  __sessionDedup.clear();
  await none(h.get(), 404, 'missing');
  await none(h.post(), 409, 'conflict');
  h.rotate = false;
  __sessionDedup.clear();
  h.live = false;
  await none(h.get(), 404, 'missing');
  h.live = true;
  h.unavailable = true;
  await none(h.get(), 503, 'unavailable');
  h.unavailable = false;
  await h.get().expect(200);
  const [row] = h.rows.values();
  row.deletedAt = new Date();
  await none(h.get(), 409, 'conflict');
  row.deletedAt = null;
  row.userId = 'another-owner';
  await none(h.post(), 409, 'conflict');
  await none(h.get(), 409, 'conflict');
  assert.equal(h.inserts, 1);
  assert.equal(h.scheduled, 1);
  assert.equal((await h.binaries()).length, 1);
});

test('temporary chats work with old random keys, invalid opt-in fails closed, legacy POST remains independent', async t => {
  const h = await fixture(t);
  const old = 'upload-1700000000000-hk73ab17-1';
  await h.post([text()], {}, null).expect(400);
  await h.post([text()], { asyncProcessing: '0' }).expect(400);
  await h.post([text()], {}, 'invalid key').expect(400);
  await h.post([text()], { uploadReceipt: 'yes' }).expect(400);
  await h.post([text()], { chatId: '' }).expect(400);
  await h.get({ chatId, idempotencyKey: old }).expect(400);
  await request(h.app).get('/api/files/upload/receipt').set('Idempotency-Key', KEY).expect(401).expect('Cache-Control', 'no-store');
  await request(h.app).head('/api/files/upload/receipt').set('Authorization', h.auth.authHeader).expect(405);
  assert.equal(h.inserts, 0);
  assert.equal((await h.binaries()).length, 0);
  const first = await h.post([text()], { chatId: undefined }, old).expect(200);
  assert.deepEqual((await h.get({}, old)).body.files, first.body.files);
  await h.get({ chatId }, old).expect(404);
  const plain = await h.post([text()], { uploadReceipt: undefined }).expect(200);
  assert.equal(plain.body.receiptStatus, undefined);
  await h.get().expect(404);
  assert.equal(h.inserts, 2);
});

test('a lost INSERT ACK is reconciled only for this exact binary without a second INSERT', async t => {
  const h = await fixture(t);
  h.afterCreate = () => { throw new Error('synthetic lost ACK'); };
  const first = await h.post().expect(200);
  assert.equal(first.body.files[0].success, true);
  const id = first.body.files[0].id;
  assert.equal((await h.get()).body.files[0].id, id);
  assert.equal(h.inserts, 1);
  assert.equal(h.scheduled, 1);
  assert.equal((await h.binaries()).length, 1);
});

test('unknown INSERT result preserves its binary, a mismatched row cannot start extraction', async t => {
  const h = await fixture(t);
  h.afterCreate = () => { throw new Error('synthetic lost ACK'); };
  h.unavailable = true;
  await h.post().expect(503);
  h.unavailable = false;
  await h.get().expect(503);
  await h.post().expect(503);
  assert.equal(h.inserts, 1);
  assert.equal((await h.binaries()).length, 1);
  h.afterCreate = row => { row.size++; throw new Error('a different size'); };
  await h.post([text()], {}, KEY + '-changed').expect(409);
  await h.get({ chatId }, KEY + '-changed').expect(409);
  h.afterCreate = row => { row.path += '.other'; throw new Error('a different attempt'); };
  await h.post([text()], {}, KEY + '-other').expect(409);
  assert.equal(h.inserts, 3);
  assert.equal((await h.binaries()).length, 2);
  assert.equal(h.scheduled, 0);
});

test('validation rejects the wrong part before insertion, preserving the others and their positions', async t => {
  const h = await fixture(t);
  const invalid = { name: '~$book.docx', data: Buffer.from('office lock'), mime: 'application/octet-stream' };
  const first = await h.post([audio, invalid, audio]).expect(200);
  assert.deepEqual(first.body.files.map(f => [f.index, f.success]), [[0, true], [1, false], [2, true]]);
  assert.equal(first.body.files[1].code, 'office_temp_lock_file');
  assert.deepEqual((await h.get()).body.files, first.body.files);
  assert.equal(h.media.length, 2);
  assert.equal(h.inserts, 2);
  assert.equal((await h.binaries()).length, 2);
});

test('rate limiting still gates every multipart POST, not status reads, and cleans unclaimed parts', async t => {
  const h = await fixture(t);
  const rate = require('../src/middleware/rate-limit-store');
  const original = h.prisma.organization.findUnique;
  h.prisma.organization.findUnique = async () => ({ billingPlan: 'FREE' });
  t.after(() => { h.prisma.organization.findUnique = original; });
  let calls = 0;
  t.mock.method(rate, 'consume', async () => ({ allowed: ++calls === 2, remaining: 0 }));
  await h.post().set('x-org-id', 'org-a').expect(429);
  await h.get().set('x-org-id', 'org-a').expect(404);
  assert.equal(calls, 1);
  assert.equal(h.inserts, 0);
  await h.post().set('x-org-id', 'org-a').expect(200);
  await h.post().set('x-org-id', 'org-a').expect(429);
  await h.get().set('x-org-id', 'org-a').expect(200);
  assert.equal(calls, 3);
  assert.equal(h.inserts, 1);
  assert.equal((await h.binaries()).length, 1);
});

test('a failed receipt publication cannot dispatch again and cannot erase a registered file', async t => {
  const h = await fixture(t);
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (path.basename(to) === 'ready') throw new Error('synthetic lost completion');
    return rename(from, to);
  });
  const failure = await h.post().expect(503);
  assert.deepEqual(failure.body, { receiptStatus: 'unavailable' });
  await h.get().expect(202);
  await h.post().expect(202);
  assert.equal(h.inserts, 1);
  assert.equal(h.scheduled, 1);
  assert.equal((await h.binaries()).length, 1);
});

test('owner, session and credential identity cannot be substituted or inferred for draft uploads', async t => {
  const h = await fixture(t);
  const receipt = require('../src/services/upload-receipt');
  const req = { user: { id: 'synthetic' }, method: 'GET', query: {}, get: () => KEY };
  assert.equal(receipt.scope(req, h.userDir).code, 403);
  const session = receipt.scope({ ...req, userSession: { id: 'synthetic' } }, h.userDir);
  const api = receipt.scope({ ...req, authMethod: 'api_key', apiKey: { id: 'synthetic' } }, h.userDir);
  assert.equal(api.slot, session.slot);
  assert.notEqual(api.binding, session.binding);
  await h.post([text()], { chatId: undefined }).expect(200);
  const other = installAuthSessionMock({ id: 'synthetic-second-owner' });
  try {
    const get = await request(h.app).get('/api/files/upload/receipt').set('Authorization', other.authHeader)
      .set('Idempotency-Key', KEY).expect(404);
    assert.deepEqual(get.body, { receiptStatus: 'missing' });
  } finally { other.restore(); }
  await h.get({}).expect(200);
});

test('private receipts contain no names, text or raw identity and reject damaged positional associations', async t => {
  const h = await fixture(t);
  const result = await h.post([text(), audio]).expect(200);
  const dir = path.join(h.userDir, '.upload-receipts');
  const children = await fs.readdir(dir, { recursive: true });
  const file = name => path.join(dir, children.find(item => path.basename(item) === name));
  const contents = [children.join('/'), await fs.readFile(file('claim'), 'utf8'), await fs.readFile(file('ready'), 'utf8')].join('|');
  for (const sensitive of [KEY, NAME, BODY, h.auth.user.id, chatId, result.body.files[0].filename]) {
    assert.equal(contents.includes(sensitive), false);
  }
  const items = JSON.parse(await fs.readFile(file('ready'), 'utf8'));
  for (const changed of [items.slice(1), [...items].reverse(), [items[0], { ...items[1], id: items[0].id }]]) {
    await fs.writeFile(file('ready'), JSON.stringify(changed));
    const response = await h.get().expect(503);
    assert.deepEqual(response.body, { receiptStatus: 'unavailable' });
    await h.post([text(), audio]).expect(503);
  }
  assert.equal(h.inserts, 2);
  assert.equal((await h.binaries()).length, 2);
});

test('two independent processes publish one reservation, an interrupted writer cannot be replaced before expiry', async t => {
  const receipt = require('../src/services/upload-receipt');
  const { sweepAllChunkedUploads } = require('../src/services/chunked-upload-store');
  const exec = require('node:util').promisify(require('node:child_process').execFile);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'upload-receipt-race-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDir = path.join(root, 'owner');
  const target = receipt.scope({
    user: { id: 'owner' }, userSession: { id: 'session' }, method: 'GET', query: {}, get: () => KEY,
  }, userDir);
  const modulePath = require.resolve('../src/services/upload-receipt');
  const hash = 'a'.repeat(64);
  const script = [
    'const receipt = require(process.argv[1]);',
    'receipt.claim(JSON.parse(process.argv[2]), process.argv[3], 1)',
    '  .then(state => process.stdout.write(JSON.stringify(state)));',
  ].join('\n');
  const producer = async () => JSON.parse((await exec(process.execPath,
    ['-e', script, modulePath, JSON.stringify(target), hash], { timeout: 30_000 })).stdout);
  const both = await Promise.all([producer(), producer()]);
  assert.deepEqual(both.map(s => s.status).sort(), ['claimed', 'pending']);
  const old = both.find(s => s.status === 'claimed');
  const start = Number(path.basename(old.dir).slice(0, 13));
  const now = t.mock.method(Date, 'now', () => start + receipt.ACTIVE);
  assert.equal((await receipt.claim(target, hash, 1)).status, 'conflict');
  assert.equal((await receipt.inspect(target)).status, 'conflict');
  await sweepAllChunkedUploads(root, { now: start + receipt.TTL - 1 });
  await fs.access(old.dir);
  now.mock.mockImplementation(() => start + receipt.TTL);
  assert.equal((await receipt.inspect(target)).status, 'missing');
  await sweepAllChunkedUploads(root, { now: Date.now() });
  const fresh = await receipt.claim(target, hash, 1);
  assert.equal(fresh.status, 'claimed');
  assert.equal((await receipt.finish(old, [{ success: false }])).status, 'conflict');
  assert.equal((await receipt.inspect(target)).status, 'pending');
  await receipt.finish(fresh, [{ success: false }]);
  assert.equal((await receipt.inspect(target)).status, 'ready');
});

test('disconnect while pending and an exhausted API allowance cannot resubmit, release or remove the part', { timeout: 20_000 }, async t => {
  const h = await fixture(t);
  const { mountLimits } = require('./helpers/limiter-app');
  const { MemoryStore } = require('express-rate-limit');
  const stores = {};
  const app = express();
  mountLimits(app, { api: 1, storeFor: name => (stores[name] = new MemoryStore()) });
  t.after(() => Object.values(stores).forEach(store => store.shutdown()));
  let drop, release, completed;
  const held = new Promise(resolve => { release = resolve; });
  const published = new Promise(resolve => { completed = resolve; });
  app.use((req, res, next) => {
    if (req.method === 'POST') {
      drop = () => res.destroy();
      const send = res.json.bind(res);
      res.json = body => { completed(body.receiptStatus); return send(body); };
    }
    next();
  });
  app.use(h.app);
  h.beforeCreate = async () => { drop(); await held; };
  const send = () => request(app).post('/api/files/upload').set('Authorization', h.auth.authHeader).set('Idempotency-Key', KEY)
    .field('uploadReceipt', '1').field('asyncProcessing', '1').field('chatId', chatId)
    .attach('files', audio.data, { filename: audio.name, contentType: audio.mime });
  const read = () => request(app).get('/api/files/upload/receipt').set('Authorization', h.auth.authHeader).query({ chatId }).set('Idempotency-Key', KEY);
  try {
    await assert.rejects(send().then(r => r), { code: 'ECONNRESET' });
    const throttled = await read().expect(429);
    assert.ok(Number(throttled.headers['retry-after']) > 0);
    await send().expect(429);
    assert.equal(h.inserts, 1);
    assert.equal(h.rows.size, 0);
    assert.equal((await h.binaries()).length, 1);
    await stores.api.resetAll(); // simulate the next admission window
    await read().expect(202).expect('Retry-After', '1');
  } finally { release(); }
  assert.equal(await published, 'ready');
  await read().expect(429);
  await stores.api.resetAll();
  const result = await read().expect(200);
  assert.equal(result.body.receiptStatus, 'ready');
  assert.equal(h.inserts, 1);
  assert.equal(h.rows.size, 1);
  assert.deepEqual(h.media, [result.body.files[0].id]);
  assert.equal((await h.binaries()).length, 1);
});

test('local bytes must exist at the expected size, a completed storage handoff needs no remote read', async t => {
  const h = await fixture(t);
  const storage = require('../src/services/object-storage');
  const exists = t.mock.method(storage, 'exists', () => { throw new Error('no provider'); });
  const stat = t.mock.method(storage, 'stat', () => { throw new Error('no provider'); });
  const saved = await h.post().expect(200);
  const [row] = h.rows.values();
  const local = row.path;
  await fs.truncate(local, 2);
  await h.get().expect(503);
  await fs.unlink(local);
  await h.get().expect(503);
  await h.post().expect(503);
  row.path = storage.refFromKey(storage.uploadKey(row.userId, row.filename));
  const remote = await h.get().expect(200);
  assert.equal(remote.body.files[0].url, saved.body.files[0].url);
  assert.equal(JSON.stringify(remote.body).includes(row.path), false);
  row.size++;
  await h.get().expect(503);
  row.size--;
  row.path = storage.refFromKey(storage.uploadKey('other', row.filename));
  await h.get().expect(503);
  assert.equal(exists.mock.callCount() + stat.mock.callCount(), 0);
  assert.equal(h.inserts, 1);
  assert.equal(h.scheduled, 1);
});

test('desktop attachment fixture admits a second key and still detects a replay after losing its receipt', async t => {
  const receipt = require('../src/services/upload-receipt');
  const { installInMemoryPrisma } = require('./helpers/word-upload-store');
  const db = { file: {}, fileVersion: {}, documentAnalysis: {}, documentChunk: {},
    documentTable: {}, generatedArtifact: {}, message: {} };
  const store = installInMemoryPrisma(db);
  t.after(() => store.restore());
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sheet-attachment-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = (key, volume = 'initial') => receipt.scope({
    user: { id: 'owner' }, userSession: { id: 'session' }, get: () => key, method: 'GET', query: {},
  }, path.join(root, volume));

  // The desktop keyboard check adds a neighbouring file to the XLSX.
  for (const [key, name] of [['sheet', 'Pedidos.xlsx'], ['note', 'Referencia.txt']]) {
    const request = target(key);
    const claim = await receipt.admit(db, request, 'a'.repeat(64), 1);
    assert.equal(claim.status, 'claimed', name);
    const id = receipt.fileId(request, 0);
    await db.file.create({ data: { id, userId: 'owner', originalName: name } });
    await receipt.finish(claim, [{ id, success: true, size: 14 }]);
  }
  assert.equal(store.files.size, 2);
  const replay = await receipt.admit(db, target('sheet', 'empty'), 'a'.repeat(64), 1);
  assert.equal(replay.status, 'conflict');
  const id = receipt.fileId(target('sheet'), 0);
  const find = (filter, userId = 'owner') => db.file.findFirst({ where: { userId, id: filter } });
  assert.equal((await find(id)).id, id);
  assert.equal((await find({ gte: id, lte: id })).id, id);
  assert.equal(await find({ startsWith: 'unrelated' }), null);
  assert.equal(await find({ startsWith: id, gte: id + '1' }), null);
  assert.equal(await find({ startsWith: id, lte: id.slice(0, -1) }), null);
  assert.equal(await find({ startsWith: id }, 'peer'), null);
});

test('all allowed indexes have distinct fixed-width IDs and older receipts retain their exact positional IDs', async t => {
  const h = await fixture(t);
  const { fileId, scope } = require('../src/services/upload-receipt');
  const { MAX_SAFE_SIMULTANEOUS_DOCUMENTS: cap } = require('../src/config/document-batch-limits');
  const target = scope({ get: () => KEY, user: h.auth.user, userSession: { id: 'http-session-1' },
    method: 'GET', query: { chatId } }, h.userDir);
  const ids = Array.from({ length: cap }, (_, index) => fileId(target, index));
  assert.equal(new Set(ids).size, cap);
  assert.ok(ids.every(id => /^c[a-z0-9]{24}$/.test(id) && id.startsWith(ids[0].slice(0, -2))));
  assert.deepEqual([...ids].sort(), ids);
  assert.throws(() => fileId(target, cap));
  assert.throws(() => fileId(target, -1));
  const saved = await h.post().expect(200);
  assert.equal(saved.body.files[0].id, ids[0]);
  const dir = path.join(target.slot, (await fs.readdir(target.slot))[0]);
  const claim = JSON.parse(await fs.readFile(path.join(dir, 'claim'), 'utf8'));
  delete claim.version;
  await fs.writeFile(path.join(dir, 'claim'), JSON.stringify(claim));
  const [row] = h.rows.values();
  h.rows.delete(row.id);
  row.id = fileId(target, 0, 1);
  h.rows.set(row.id, row);
  await fs.writeFile(path.join(dir, 'ready'), JSON.stringify([{ index: 0, id: row.id, size: row.size }]));
  assert.equal((await h.get().expect(200)).body.files[0].id, row.id);
  assert.equal((await h.post().expect(200)).body.files[0].id, row.id);
  assert.equal(h.inserts, 1);
  assert.equal(h.scheduled, 1);
});
