'use strict';

// Real Express files router, Prisma transactions and isolated PostgreSQL.
// Synthetic account middleware and uploads. No object store or provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { postgres, load } = require('./private-store.cjs');
const { createTextTables } = require('./file-text-tables.cjs');
const { fileTextApp } = load('./tests/helpers/file-text-http.cjs');

async function tables(sql) {
  await createTextTables(sql);
  await sql.query(`
    INSERT INTO files (id, "userId", filename, "originalName", "extractedText")
    SELECT id, 'owner', 'stored-' || id, id || '.md', 'Original: ' || id
    FROM unnest(ARRAY['notes', 'other', 'moved', 'blocked', 'missing-ack', 'collide', 'legacy',
      'same-key', 'broken', 'long-text', 'other-account', 'global-limit', 'older-text']) AS id;
    UPDATE files SET "userId"='peer' WHERE id='other-account';
    INSERT INTO chats (id, "userId") VALUES ('mine', 'owner'), ('foreign', 'peer'), ('changing', 'owner');
    INSERT INTO chats (id, "userId", "deletedAt") VALUES ('deleted', 'owner', CURRENT_TIMESTAMP);
  `);
}

function privateRead(response, status = 200) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  return response.body;
}

test('manual text versions use the original owner, one transaction and a durable scoped receipt', {
  timeout: 90000,
}, async t => {
  const cluster = await postgres(t);
  const { sql, db, client } = await cluster(t, 'file_text');
  await tables(sql);
  const replica = client();
  t.after(() => replica.$disconnect());
  const one = fileTextApp(t, db);
  const two = fileTextApp(t, replica);
  const original = async () => (await sql.query(`SELECT *, xmin::text AS rev FROM files WHERE id='notes'`)).rows;
  const before = await original();
  const snapshot = async id => (await sql.query(`SELECT *, xmin::text AS rev FROM file_versions
    WHERE "fileId"=$1 ORDER BY version ASC`, [id])).rows;
  const content = '  Título con e\u0301 y 🦋\t\r\n\r\n  Siguiente línea.  \n';
  const requestId = randomUUID();
  const body = { content, requestId, expectedVersion: 0, chatId: 'mine' };
  const expectedId = 'text-' + createHash('sha256').update(JSON.stringify(['owner', 'notes', requestId])).digest('hex');
  let first;

  await t.test('empty history, parallel replays and exact bytes on both replicas', async () => {
    assert.deepEqual(privateRead(await one.list()), { fileId: 'notes', latestVersion: 0, versions: [], truncated: false });
    const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? one : two).edit(body)));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
    first = responses.find(r => r.status === 201).body.version;
    assert.equal(first.version, 1);
    assert.equal(first.id, expectedId);
    for (const response of responses) {
      assert.deepEqual(response.body.version, first);
      assert.equal(response.body.requestId, requestId);
      assert.equal(response.body.reused, response.status === 200 ? true : undefined);
    }
    const rows = await snapshot('notes');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, content);
    assert.equal(rows[0].createdByChatId, 'mine');
    assert.equal(rows[0].editPlan.type, 'manual_edit');
    assert.equal(rows[0].artifactId, null);
    const listing = privateRead(await two.list(requestId));
    assert.deepEqual(listing, { fileId: 'notes', latestVersion: 1, versions: [first], truncated: false, requestId, receipt: first });
    assert.equal(privateRead(await one.read(first.id)).version.content, content);
    assert.deepEqual(await original(), before);
  });

  await t.test('one winner for a shared base, conflict for altered replay, old acknowledgement is stable', async () => {
    const edits = ['Primera', 'Segunda'].map(value => ({ content: value, expectedVersion: 1, requestId: randomUUID() }));
    const results = await Promise.all([one.edit(edits[0]), two.edit(edits[1])]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const rejected = results.findIndex(r => r.status === 409);
    assert.deepEqual(results[rejected].body, { error: 'version_conflict', latestVersion: 2 });
    assert.equal(privateRead(await one.list(edits[rejected].requestId)).receipt, null);
    const committed = await snapshot('notes');
    assert.equal(committed.length, 2);
    for (const patch of [{ content: content.trim() }, { chatId: null }, { expectedVersion: 2 }, { summary: 'Otra' }]) {
      const denied = await two.edit({ ...body, ...patch });
      assert.equal(denied.status, 409);
      assert.deepEqual(denied.body, { error: 'request_id_conflict', latestVersion: 2 });
    }
    const replay = await one.edit({ ...body, requestId: requestId.toUpperCase() });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body.version, first);
    assert.deepEqual(await snapshot('notes'), committed);
  });

  await t.test('missing acknowledgement after a committed INSERT is resolved by GET alone', async sub => {
    let writes = 0;
    const loseReceipt = fileTextApp(sub, {
      async $transaction(fn) {
        writes++;
        await db.$transaction(fn);
        throw Error('synthetic lost receipt after commit');
      },
    });
    const lost = await loseReceipt.edit(body, 'owner', 'missing-ack');
    assert.equal(lost.status, 500);
    assert.doesNotMatch(JSON.stringify(lost.body), /synthetic|Título/);
    const confirmed = privateRead(await two.list(requestId, 'owner', 'missing-ack'));
    assert.equal(confirmed.requestId, requestId);
    assert.equal(confirmed.receipt.version, 1);
    assert.notEqual(confirmed.receipt.id, expectedId);
    assert.equal(privateRead(await one.read(confirmed.receipt.id, 'owner', 'missing-ack')).version.content, content);
    assert.equal(writes, 1);
    assert.equal((await snapshot('missing-ack')).length, 1);
  });

  await t.test('receipt search covers older manual versions and latestVersion spans other edits', async () => {
    await sql.query(`
      INSERT INTO file_versions (id,"fileId","userId",version,filename,content,"editPlan")
      SELECT 'version-'||n, 'notes', 'owner', n, 'notes.md', 'Ficticio ' || n, '{"type":"manual_edit"}'::jsonb
        FROM generate_series(3,42) n;
      UPDATE file_versions SET "validationPassed"=false WHERE version=42;
      UPDATE file_versions SET "artifactId"='binary' WHERE version=41;
      UPDATE file_versions SET "editPlan"='{"type":"restore"}'::jsonb WHERE version=40;
      UPDATE file_versions SET content=NULL WHERE version=39;
      UPDATE file_versions SET content=E' \\t\\r\\n' WHERE version=38;
      UPDATE file_versions SET "userId"='peer' WHERE version=37;
      UPDATE file_versions SET content=repeat('🧩',1000001) WHERE version=36;
    `);
    const listing = privateRead(await two.list(requestId));
    assert.equal(listing.latestVersion, 42);
    assert.equal(listing.truncated, true);
    assert.equal(listing.versions.length, 30);
    assert.deepEqual(listing.versions.map(row => row.version), Array.from({ length: 30 }, (_, i) => 35 - i));
    assert.deepEqual(listing.receipt, first);
    assert.equal(privateRead(await one.list()).receipt, undefined);
    assert.doesNotMatch(JSON.stringify(listing), /Título|Ficticio|manual_edit|summary/);
    const stale = await one.edit({ content, expectedVersion: 35, requestId: randomUUID() });
    assert.equal(stale.status, 409);
    const next = await one.edit({ content, expectedVersion: 42, requestId: randomUUID() });
    assert.equal(next.status, 201);
    assert.equal(next.body.version.version, 43);
    privateRead(await one.read('version-36'), 404);
    privateRead(await two.read('version-42'), 404);
    privateRead(await two.read('version-39'), 404);
  });

  await t.test('unowned, transferred or deleted files, foreign versions and chats never disclose receipts', async () => {
    privateRead(await one.list(requestId, 'peer'), 404);
    privateRead(await one.read(first.id, 'peer'), 404);
    privateRead(await one.read(first.id, 'owner', 'other'), 404);
    assert.equal(privateRead(await one.list(requestId, 'owner', 'other')).receipt, null);
    assert.equal(privateRead(await one.list(requestId, 'peer', 'other-account')).receipt, null);
    for (const chatId of ['deleted', 'foreign', 'absent']) {
      assert.equal((await two.edit({ ...body, chatId }, 'owner', 'other')).status, 404);
    }
    assert.equal((await snapshot('other')).length, 0);
    assert.equal((await one.edit(body, 'peer')).status, 404);
    const saved = await one.edit(body, 'owner', 'moved');
    await sql.query(`UPDATE files SET "deletedAt"=now() WHERE id='moved'`);
    privateRead(await two.list(requestId, 'owner', 'moved'), 404);
    privateRead(await one.read(saved.body.version.id, 'owner', 'moved'), 404);
    assert.equal((await two.edit(body, 'owner', 'moved')).status, 404);
    await sql.query(`UPDATE files SET "deletedAt"=NULL,"userId"='peer' WHERE id='moved'`);
    privateRead(await two.read(saved.body.version.id, 'owner', 'moved'), 404);
    privateRead(await two.read(saved.body.version.id, 'peer', 'moved'), 404);
    const current = privateRead(await two.list(requestId, 'peer', 'moved'));
    assert.deepEqual(current.versions, []);
    assert.equal(current.receipt, null);
    assert.equal(current.latestVersion, 1);
  });

  await t.test('a database constraint rejection leaves no historical shell and no receipt', async () => {
    const result = await two.edit({ ...body, content: 'Synthetic storage rejection' }, 'owner', 'broken');
    assert.equal(result.status, 500);
    assert.equal((await snapshot('broken')).length, 0);
    const listing = privateRead(await one.list(requestId, 'owner', 'broken'));
    assert.equal(listing.latestVersion, 0);
    assert.equal(listing.receipt, null);
  });


  await t.test('a simultaneous artifact writer forces a fresh P2002 transaction, never a stale overwrite', async sub => {
    const collisions = [];
    const seen = new Set();
    const raced = db.$extends({ query: { fileVersion: {
      async create({ args, query }) {
        const { fileId, version, userId } = args.data;
        if (!seen.has(fileId)) {
          seen.add(fileId);
          // Existing background producers use only the unique version key.
          // Insert on the second connection between SELECT and INSERT.
          await replica.fileVersion.create({ data: fileId === 'same-key' ? args.data : {
            id: 'background-' + fileId, fileId, version, userId,
            filename: 'synthetic.pdf', artifactId: 'synthetic-artifact',
          } });
        }
        try { return await query(args); } catch (err) {
          collisions.push([fileId, err.code]);
          throw err;
        }
      },
    } } });
    const api = fileTextApp(sub, raced);
    const stale = await api.edit(body, 'owner', 'collide');
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.body, { error: 'version_conflict', latestVersion: 1 });
    assert.equal((await snapshot('collide')).length, 1);
    const replay = await api.edit(body, 'owner', 'same-key');
    assert.equal(replay.status, 200);
    assert.equal(replay.body.reused, true);
    assert.equal((await snapshot('same-key')).length, 1);
    const legacy = await api.edit({ content }, 'owner', 'legacy');
    assert.equal(legacy.status, 201);
    assert.equal(legacy.body.version.version, 2);
    assert.deepEqual((await snapshot('legacy')).map(row => row.content), [null, content]);
    assert.deepEqual(collisions, [['collide', 'P2002'], ['same-key', 'P2002'], ['legacy', 'P2002']]);
  });

  await t.test('manual project edits work without chat and only link an eligible chat', async () => {
    await sql.query(`
      INSERT INTO projects (id, "userId") VALUES ('north', 'owner'), ('south', 'owner');
      INSERT INTO chats (id, "userId", "projectId") VALUES ('north-chat', 'owner', 'north'), ('south-chat', 'owner', 'south');
      INSERT INTO files (id, "userId", "projectId", filename, "originalName")
        VALUES ('project-text', 'owner', 'north', 'notes', 'Notas.md');
    `);
    const save = (expectedVersion, chatId) => one.edit({
      content, requestId: randomUUID(), expectedVersion, chatId,
    }, 'owner', 'project-text');
    assert.equal((await save(0)).status, 201);
    assert.equal((await save(1, 'south-chat')).status, 404);
    assert.equal((await save(1, 'north-chat')).status, 201);
    const rows = await snapshot('project-text');
    assert.deepEqual(rows.map(row => row.createdByChatId), [null, 'north-chat']);
    await sql.query(`UPDATE projects SET "deletedAt" = now() WHERE id = 'north'`);
    assert.equal((await save(2)).status, 404);
    assert.deepEqual(await snapshot('project-text'), rows);
  });

  await t.test('file transfer and chat deletion queued ahead of the writer win before commit', async () => {
    for (const [file, chatId, change] of [
      ['blocked', 'mine', `UPDATE files SET "userId"='peer' WHERE id='blocked'`],
      ['other', 'changing', `UPDATE chats SET "deletedAt"=now() WHERE id='changing'`],
    ]) {
      await sql.query('BEGIN');
      let waiting = false, response;
      try {
        await sql.query(change);
        response = two.edit({ ...body, chatId }, 'owner', file).then(r => r);
        const until = Date.now() + 3000;
        while (Date.now() < until) {
          const [result] = await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event_type='Lock' AND state='active') AS waiting`;
          if (result.waiting) { waiting = true; break; }
          await delay(10);
        }
      } finally { await sql.query('COMMIT'); }
      const result = await response;
      assert.equal(waiting, true, 'the edit must actually wait for the identity lock');
      assert.equal(result.status, 404);
      assert.equal((await snapshot(file)).length, 0);
    }
  });

  await t.test('exact UTF-16 limit survives INSERT, version listing and readback', async () => {
    const text = '🦋' + 'x'.repeat(1_999_998);
    assert.equal(text.length, 2_000_000);
    const oversized = await one.edit({ ...body, content: text + 'x' }, 'owner', 'long-text');
    assert.equal(oversized.status, 400);
    const result = await one.edit({ ...body, content: text }, 'owner', 'long-text');
    assert.equal(result.status, 201);
    const listing = privateRead(await two.list(requestId, 'owner', 'long-text'));
    assert.deepEqual(listing.receipt, result.body.version);
    const received = privateRead(await two.read(listing.receipt.id, 'owner', 'long-text')).version.content;
    assert.equal(received.length, text.length);
    assert.equal(received === text, true);
  });

  await t.test('the browser fixture enforces the shared 1 MiB JSON cap before the separate text limit', async sub => {
    const browser = fileTextApp(sub, db, { globalLimit: true });
    const bytes = 1024 * 1024 - Buffer.byteLength(JSON.stringify({ ...body, content: '' }));
    const text = 'é'.repeat(Math.floor(bytes / 2)) + 'x'.repeat(bytes % 2);
    assert.equal(Buffer.byteLength(JSON.stringify({ ...body, content: text })), 1024 * 1024);
    const oversized = await browser.edit({ ...body, content: text + 'x' }, 'owner', 'global-limit');
    assert.equal(oversized.status, 413);
    assert.equal((await snapshot('global-limit')).length, 0);
    const accepted = await browser.edit({ ...body, content: text }, 'owner', 'global-limit');
    assert.equal(accepted.status, 201);
    assert.equal((await snapshot('global-limit')).length, 1);
  });

  await t.test('manual history skips unsafe editor text, older API can still read its own versions', async () => {
    for (const value of ['a\u0001b', 'form\fbreak', 'end\u001f', 'a\ufffeb', 'x\uffff']) {
      assert.equal((await one.edit({ ...body, content: value }, 'owner', 'older-text')).status, 400);
      const legacy = await one.edit({ content: value }, 'owner', 'older-text');
      assert.equal(legacy.status, 201);
      const saved = privateRead(await two.read(legacy.body.version.id, 'owner', 'older-text'));
      assert.equal(saved.version.content, value);
    }
    assert.deepEqual(privateRead(await one.list(undefined, 'owner', 'older-text')), {
      fileId: 'older-text', latestVersion: 5, versions: [], truncated: false,
    });
  });

  assert.deepEqual(await original(), before);
});
