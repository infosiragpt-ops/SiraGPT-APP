'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

// Express, JWT auth, route, persisted-ref checks and object-storage adapter are
// real. Only a session table, one File row and an offline signer are supplied.
const dir = mkdtempSync(join(tmpdir(), 'renewal-'));
process.env.AGENT_ARTIFACT_DIR = dir;
process.env.R2_ENDPOINT = 'https://storage.example.test';
process.env.R2_BUCKET_NAME = 'fixture';
const root = 'https://storage.example.test/fixture/';
const key = 'uploads/owner/01_report.docx';
const locator = root + key;
const id = '0011223344556677';
const agentKey = 'agent-artifacts/Curso-2026/' + id + '-Prueba.xlsx';
const metadata = { id, ownerUserId: 'owner', filename: 'Prueba.xlsx', folderCode: 'Curso-2026',
  storedRelPath: agentKey.slice('agent-artifacts/'.length), storageRef: 'r2:' + agentKey };
const row = { userId: 'owner', path: 'r2:' + key, filename: '01_report.docx', deletedAt: null };
const issued = item => root + item + '?X-Amz-Date=20260601T010101Z&X-Amz-Expires=60&X-Amz-Signature=fiction';
const queries = [];
const signatures = [];
let match, sign, server, auth, path;
const database = require.resolve('../src/config/database');
require.cache[database] = { id: database, filename: database, loaded: true, exports: {
  session: { findUnique: async () => null },
  file: { findFirst: async ({ where }) => { queries.push(where); return match(); } },
} };
const { buildRouteTestApp, installAuthSessionMock } = require('./http-test-utils');
const storage = require('../src/services/object-storage');
const offline = {
  enabled: true,
  async signedGetUrl(item, ttl) { signatures.push({ item, ttl }); return sign(item); },
};

before(async () => {
  auth = installAuthSessionMock({ id: 'owner' });
  const app = buildRouteTestApp('/api/artifacts', require('../src/routes/artifacts'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  path = 'http://127.0.0.1:' + server.address().port + '/api/artifacts/re-presign';
});
beforeEach(() => {
  storage.__setStorageForTests(offline);
  delete process.env.SIRAGPT_R2_ENABLED;
  queries.length = signatures.length = 0;
  match = () => row;
  sign = issued;
});
after(async () => {
  auth?.restore();
  if (server) await new Promise(resolve => server.close(resolve));
  storage.__setStorageForTests(null);
  rmSync(dir, { recursive: true, force: true });
});
async function post(url, session = true) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: auth.authHeader } : {}) },
    body: JSON.stringify({ url }),
  });
}
async function denied(value, status = 404) {
  const response = await post(value);
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.doesNotMatch(await response.text(), /https?:|secret|r2:|\.docx|X-Amz/i);
}

test('no renewal for anonymous callers or missing and oversized locators', async () => {
  assert.equal((await post(locator, false)).status, 401);
  for (const value of ['', undefined, [locator], locator + '?' + 'a'.repeat(8192)]) await denied(value, 400);
  assert.deepEqual(queries, []);
  assert.deepEqual(signatures, []);
});
test('owner renewal uses the exact active database ref and a short GET, old signed input also works', async () => {
  for (const value of [locator, locator + '?X-Amz-Signature=old&X-Amz-Expires=98765#fragment']) {
    const response = await post(value);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /private, no-store/);
    assert.deepEqual(await response.json(), { url: issued(key) });
    assert.deepEqual(queries.at(-1), { userId: row.userId, path: row.path, deletedAt: null });
    assert.deepEqual(signatures.at(-1), { item: key, ttl: 60 });
  }
  assert.equal(signatures.length, 2);
});
test('only canonical locators under this endpoint, bucket and user enter the file lookup', async () => {
  for (const input of [
    locator.replace('https:', 'http:'), locator.replace('https://', 'https://example@'),
    locator.replace('.test', '.test.invalid'), locator.replace('.test', '.test:9999'),
    locator.replace('fixture/', 'fixture2/'), locator.replace('owner/', 'owner-2/'),
    locator.replace('owner/', 'owner/../owner/'), locator.replace('owner/', '%6fwner/'),
    locator.replace('owner/', 'owner%2F'), locator.replace('owner/', 'owner\\'),
    locator.replace('owner/', 'owner/extra/'), locator.replace('owner/', 'owner//'),
    root + 'uploads/owner/..', root + 'videos/owner/test', root + 'agent-artifacts/test-foo',
    'file:///tmp/example', '/uploads/owner/01_report.docx',
  ]) await denied(input);
  assert.deepEqual(queries, []);
  assert.deepEqual(signatures, []);
});
test('even a plausible user prefix cannot renew missing, deleted, differently named or unrelated files', async () => {
  for (const candidate of [null, { ...row, userId: 'other' }, { ...row, deletedAt: new Date() },
    { ...row, filename: 'other' }, { ...row, path: key }, { ...row, path: 'r2:uploads/other/01_report.docx' }]) {
    match = () => candidate;
    await denied(locator);
  }
  assert.deepEqual(signatures, []);
});
test('generated copies require the owner, ID, exact recorded storage reference and relative filename', async () => {
  const url = root + agentKey;
  await denied(url);
  for (const overrides of [{ ownerUserId: 'other' }, { id: 'other' }, { storageRef: null },
    { storedRelPath: 'elsewhere' }, { filename: 'other.xls' }, { storageRef: 'r2:' + key }]) {
    writeFileSync(join(dir, id + '.json'), JSON.stringify({ ...metadata, ...overrides }));
    await denied(url);
  }
  writeFileSync(join(dir, id + '.json'), JSON.stringify(metadata));
  await denied(url.replace('/Curso-2026', ''));
  assert.deepEqual(signatures, []);
  const response = await post(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url: issued(agentKey) });
  assert.deepEqual(signatures, [{ item: agentKey, ttl: 60 }]);
  assert.deepEqual(queries, []);
});
test('disabled storage, provider mismatches or failed lookups expose no credential or internal exception', async () => {
  process.env.SIRAGPT_R2_ENABLED = 'false';
  await denied(locator, 503);
  delete process.env.SIRAGPT_R2_ENABLED;
  storage.__setStorageForTests({ enabled: false });
  await denied(locator, 503);
  storage.__setStorageForTests(offline);
  match = () => { throw Error('secret in database query'); };
  await denied(locator, 503);
  assert.deepEqual(signatures, []);
  match = () => row;
  for (const value of [null, locator, issued('elsewhere'), issued(key).replace('.test', '.test.invalid'),
    issued(key).replace('=60', '=900'), issued(key) + '#fragment', issued(key) + '&X-Amz-Expires=100']) {
    sign = () => value;
    await denied(locator, 503);
  }
  sign = () => { throw Error('secret in signer'); };
  await denied(locator, 503);
});
