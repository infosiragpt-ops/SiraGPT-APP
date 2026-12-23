'use strict';

// Two real routers and Prisma clients, plus independent SQL observations.
// The identity middleware, document bytes and local storage are fixtures.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const { postgres, load } = require('./private-store.cjs');
const { createRestoreFixture } = require('./file-restore-fixture.cjs');
const { fileTextApp } = load('./tests/helpers/file-text-http.cjs');

test('binary restore verifies a delivery and appends exactly one owner-scoped revision', {
  timeout: 150_000,
}, async t => {
  const cluster = await postgres(t);
  const { sql, db, client } = await cluster(t, 'file_restore');
  const other = client();
  t.after(() => other.$disconnect());
  const files = await createRestoreFixture(t, sql, db);
  const api = [fileTextApp(t, db), fileTextApp(t, other)];
  const snapshot = async () => (await sql.query(`SELECT *, xmin::text AS rev FROM file_versions ORDER BY version`)).rows;
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const [first, second] = files;
  const before = await snapshot();
  const url = id => '/api/files/notes/versions/' + id + '/restore';
  const post = (body, i = 0, actor = 'owner', versionId = first.row.id) =>
    api[i % 2].call('post', url(versionId), actor, body);
  const intent = (expectedVersion = 2) => ({ requestId: randomUUID(), expectedVersion, chatId: 'mine' });
  const change = patch => fs.writeFileSync(first.index, JSON.stringify({ ...first.metadata, ...patch }));
  const rollback = () => { change({}); fs.writeFileSync(first.data, first.bytes); };
  await t.test('the missing binary is never marked validated', async () => {
    fs.unlinkSync(first.data);
    try {
      const result = await post(intent());
      assert.deepEqual({ status: result.status, code: result.body.code, versions: (await snapshot()).length },
        { status: 404, code: 'DOCUMENT_VERSION_UNAVAILABLE', versions: 2 });
    } finally { rollback(); }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test('version, binary proof and account changes cannot become a new head', async () => {
    const notSaved = async (request, expected) => {
      const response = await request;
      assert.equal(response.status, expected);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      assert.equal(response.body.version, undefined);
      assert.deepEqual(await snapshot(), before);
    };
    await notSaved(post(intent(), 1, 'peer'), 404);
    await notSaved(post(intent(1)), 409);
    await notSaved(post({ expectedVersion: 2 }), 400);
    await notSaved(post({ ...intent(), requestId: 'not-a-uuid' }), 400);
    await notSaved(post({ ...intent(), chatId: 'foreign' }), 409);
    await notSaved(post({ ...intent(), chatId: 'second' }), 409);
    await notSaved(api[1].call('post', url(first.row.id).replace('notes', 'twin'), 'owner', intent()), 404);
    for (const patch of [
      { ownerUserId: 'peer' }, { filename: 'Otra.docx' }, { id: second.metadata.id },
      { deletedAt: new Date().toISOString() },
      { validation: { ...first.metadata.validation, documentEdit: { sourceFileId: 'twin' } } },
      { validation: { ...first.metadata.validation, outputSha256: '' } },
    ]) {
      try {
        change(patch);
        await notSaved(post(intent()), patch.ownerUserId || patch.deletedAt ? 404 : 409);
      } finally { rollback(); }
    }
    const altered = Buffer.from(first.bytes);
    altered[altered.length - 1] ^= 1;
    try {
      fs.writeFileSync(first.data, altered);
      await notSaved(post(intent()), 409);
      // Even a sidecar changed together with the bytes cannot supersede the DB receipt.
      change({ validation: { ...first.metadata.validation, outputSha256: hash(altered) } });
      await notSaved(post(intent()), 409);
    } finally { rollback(); }
    await sql.query(`UPDATE files SET "projectId"='project' WHERE id='notes'`);
    await notSaved(post(intent()), 404);
    await sql.query(`UPDATE files SET "projectId"=NULL, "deletedAt"=NOW() WHERE id='notes'`);
    await notSaved(post(intent()), 404);
    assert.equal((await api[0].call('get', '/api/files/notes/versions', 'owner')).status, 404);
    await sql.query(`UPDATE files SET "deletedAt"=NULL WHERE id='notes'`);
  });

  const initial = intent();
  await t.test('two workers, one receipt, one new head', async () => {
    const body = initial;
    const requests = await Promise.all(Array.from({ length: 6 }, (_, i) => post(body, i)));
    const current = await snapshot();
    assert.deepEqual({ responses: requests.map(r => r.status).sort(), versions: current.length },
      { responses: [200, 200, 200, 200, 200, 201], versions: 3 });
    assert.deepEqual(current.slice(0, 2), before);
    for (const reply of requests) {
      assert.equal(reply.body.version.id, current[2].id);
      assert.equal(reply.body.sourceVersion, 1);
      assert.equal(reply.body.version.downloadUrl, '/api/agent/artifact/' + first.metadata.id);
    }
    assert.equal(current[2].editPlan.outputSha256, hash(first.bytes));
    assert.equal(requests.filter(r => r.body.reused).length, 5);
    const different = await post(body, 1, 'owner', second.row.id);
    assert.equal(different.status, 409);
    assert.deepEqual(await snapshot(), current);
  });

  await t.test('a later save does not let an old retry displace the head', async () => {
    const competing = await Promise.all([post(intent(3)), post(intent(3), 1, 'owner', second.row.id)]);
    assert.deepEqual(competing.map(r => r.status).sort(), [201, 409]);
    const current = await snapshot();
    assert.equal(current.length, 4);
    const old = await post(initial);
    assert.equal(old.status, 200);
    assert.equal(old.body.version.id, current[2].id);
    assert.deepEqual(await snapshot(), current);
  });

  await t.test('post-commit transport loss can be confirmed by a read on another client', async () => {
    let dropped = false;
    const unstable = fileTextApp(t, {
      file: db.file, fileVersion: db.fileVersion,
      async $transaction(fn) {
        const result = await db.$transaction(fn);
        if (!dropped && result.restored) {
          dropped = true;
          throw Error('lost acknowledgement');
        }
        return result;
      },
    });
    const body = intent(4);
    const answer = await unstable.call('post', url(first.row.id), 'owner', body);
    assert.equal(answer.status, 500);
    assert.equal(dropped, true);
    const current = await snapshot();
    assert.equal(current.length, 5);
    const list = (key, actor = 'owner', fileId = 'notes') => api[1].call('get', '/api/files/' + fileId +
      '/versions', actor, undefined, key ? { restoreRequestId: key } : undefined);
    const receipt = await list(body.requestId);
    assert.equal(receipt.headers['cache-control'], 'private, no-store');
    assert.equal(receipt.body.latestVersion, 5);
    assert.equal(receipt.body.versions.length, 5);
    assert.equal(receipt.body.versions[0].artifactId, first.metadata.id);
    assert.equal(receipt.body.versions[0].downloadUrl, '/api/agent/artifact/' + first.metadata.id);
    assert.deepEqual(receipt.body.restoreReceipt, { versionId: current[4].id, sourceVersionId: first.row.id });
    assert.equal((await list(body.requestId, 'peer')).status, 404);
    assert.equal((await list(body.requestId, 'owner', 'twin')).body.restoreReceipt, null);
    assert.equal((await list(randomUUID())).body.restoreReceipt, null);
    assert.equal((await list('malformed')).status, 400);
    assert.equal((await list()).body.restoreReceipt, undefined);
    assert.doesNotMatch(JSON.stringify(receipt.body), /contentHash|outputSha256|requestHash|editPlan|storedRelPath/);
    assert.deepEqual(await snapshot(), current);
  });

  await t.test('an older caller may restore a verified file without an idempotency token', async () => {
    const old = await post({}, 1, 'owner', second.row.id);
    assert.equal(old.status, 201);
    assert.equal(old.body.version.version, 6);
    assert.equal(old.body.version.downloadUrl, '/api/agent/artifact/' + second.metadata.id);
    const current = await snapshot();
    assert.equal(current.length, 6);
    assert.deepEqual(current.slice(0, 2), before);
    for (const item of files) assert.deepEqual(fs.readFileSync(item.data), item.bytes);
    assert.equal((await sql.query(`SELECT "extractedText" FROM files WHERE id='notes'`)).rows[0].extractedText, 'Original');
  });
});
