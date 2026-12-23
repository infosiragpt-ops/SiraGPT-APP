'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { start } = require('./chat-qa-process.cjs');
const { backend, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { prompt, seedPdf, assertMarked } = require('./pdf-source.cjs');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function assertVersion(row, ordinal, reply) {
  assert.equal(reply.files.length, 1);
  const file = reply.files[0];
  assert.ok(row.id);
  assert.equal(row.version, ordinal);
  assert.equal(row.userId, 'owner');
  assert.equal(row.createdByChatId, 'chat-1');
  assert.equal(row.fileId, 'pdf-owner');
  assert.equal(file.validation.documentEdit.sourceFileId, row.fileId);
  assert.equal(row.artifactId, file.artifactId);
  assert.equal(row.filename, file.filename);
  assert.equal(row.validationPassed, true);
  assert.equal(row.content, null);
  assert.equal(row.editPlan.type, 'document_edit');
  assert.equal(row.editPlan.inputSha256, file.validation.inputSha256);
  assert.equal(row.editPlan.outputSha256, file.validation.outputSha256);
  assert.equal(row.editPlan.messageId, reply.assistantMessageId);
  assert.equal(row.reply, reply.assistantMessageId);
  assert.deepEqual(typeof row.cards === 'string' ? JSON.parse(row.cards) : row.cards, reply.files);
}

test('document edit across processes claims one turn, preserves versions and rejects other owners', { timeout: 120_000 }, async t => {
  // Include three cold Node + Prisma processes and a real cluster restart
  // in the outer budget. Each IPC operation retains its 10 second deadline.
  let checkpoint = performance.now();
  function stage(label) {
    const now = performance.now();
    t.diagnostic(label + ': ' + Math.round(now - checkpoint) + ' ms');
    checkpoint = now;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-pdf-turn-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const launch = await postgres(t);
  const { db, sql, pgSocket } = await launch(t, 'agent_shared');
  await seedConversation(sql);
  for (const name of ['20260703230000_add_file_versions', '20260811000000_add_file_version_content']) {
    await sql.query(await fs.readFile(path.join(backend, 'prisma/migrations', name, 'migration.sql'), 'utf8'));
  }
  // Independent client. Keep orphans and unexpected owners/roots visible.
  // xmin also catches a replay rewriting a row with identical values.
  const versions = async () => (await sql.query(`
    SELECT v.*, v.xmin::text AS revision, m.id AS reply, m.files AS cards
    FROM file_versions v LEFT JOIN messages m ON m.id = (v."editPlan"->>'messageId')
      AND m.role = 'ASSISTANT' AND m."chatId" = v."createdByChatId" AND m."deletedAt" IS NULL
    ORDER BY v.version, v.id`)).rows;
  const { file, original } = await seedPdf(sql, dir);
  const artifacts = path.join(dir, 'artifacts');
  const saved = async () => (await fs.readdir(artifacts).catch(err => {
    if (err.code !== 'ENOENT') throw err;
    return [];
  })).filter(name => /^[a-f0-9]{16}\.json$/.test(name)).sort();
  const totals = async () => [
    await db.message.count({ where: { role: 'USER' } }),
    await db.message.count({ where: { role: 'ASSISTANT' } }),
    (await saved()).length,
  ];
  const launchApi = async () => {
    const server = await start(dir, pgSocket, { editor: true });
    t.after(() => server.close());
    return server;
  };
  stage('Database and PDF');
  const [a, b] = await Promise.all([launchApi(), launchApi()]);
  stage('Two cold processes');
  assert.notEqual(a.pid, b.pid);
  const request = { prompt, key: 'pdf-test-first', fileIds: ['pdf-owner'], options: { sourceVersion: 'attached' } };
  const stats = async () => Promise.all([a.ask('stats'), b.ask('stats')]);

  await Promise.all([a.ask('hold'), b.ask('hold')]);
  const left = a.ask('edit', request);
  const right = b.ask('edit', request);
  const rejected = await Promise.race([left, right]);
  assert.equal(rejected.status, 409, JSON.stringify(rejected.data).slice(0, 100));
  assert.equal(rejected.data.code, 'DOCUMENT_EDIT_BUSY');
  assert.deepEqual(await totals(), [1, 0, 0]);
  assert.deepEqual(await versions(), []);
  const live = await a.ask('receipt', request);
  assert.equal(live.status, 202);
  assert.equal(live.data.type, 'active');
  await Promise.all([a.ask('release'), b.ask('release')]);
  const responses = await Promise.all([left, right]);
  const success = responses.find(result => result.status === 200);
  assert.equal(success?.data?.ok, true, JSON.stringify(responses.map(r => [r.status, r.data?.code, r.data?.content?.slice(0, 100)])));
  assert.equal(success.data.files.length, 1);
  const delivered = success.data.files[0];
  const first = await versions();
  assert.equal(first.length, 1);
  assertVersion(first[0], 1, success.data);
  assert.equal(first[0].editPlan.inputSha256, digest(original));
  assert.deepEqual(await totals(), [1, 1, 1]);
  const counts = await stats();
  assert.equal(counts.reduce((total, x) => total + x.engine, 0), 1);
  assert.equal(counts.reduce((total, x) => total + x.quota, 0), 1);
  assert.deepEqual(await fs.readFile(file), original);
  for (const process of counts) {
    assert.deepEqual(process.unexpected, []);
    assert.equal(process.generations, 0);
  }
  stage('Concurrent requests and first edit');
  await Promise.all([a.close(), b.close()]);
  const c = await launchApi();
  stage('Restart');
  const newReceipt = await c.ask('receipt', request);
  const replay = await c.ask('edit', request);
  for (const response of [newReceipt, replay]) {
    assert.equal(response.status, 200);
    assert.equal(response.data.replayed, true);
    assert.equal(response.data.assistantMessageId, success.data.assistantMessageId);
    assert.deepEqual(response.data.files, [delivered]);
  }
  assert.deepEqual(await totals(), [1, 1, 1]);
  assert.deepEqual(await versions(), first);
  const freshFile = await c.ask('download', delivered.downloadUrl);
  assert.equal(freshFile.status, 200);
  const copy = Buffer.from(freshFile.bytes, 'base64');
  await assertMarked(copy);
  assert.equal(first[0].editPlan.outputSha256, digest(copy));
  const conflict = await c.ask('edit', { ...request, prompt: prompt.replace('azul', 'verde') });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'DOCUMENT_EDIT_CONFLICT');
  for (const id of ['other-chat', 'peer-chat']) {
    const result = await c.ask('receipt', { ...request, chatId: id });
    assert.equal(result.status, 404);
    assert.equal(result.data.files, undefined);
  }
  for (const [i, changes, status] of [
    [1, { fileIds: ['pdf-other'] }, 409],
    [2, { chatId: 'peer-chat' }, 404],
    [3, { options: { permission: 'read' } }, 403],
    [4, { chatId: 'other-chat', fileIds: ['artifact:' + delivered.artifactId] }, 409],
  ]) {
    const denied = await c.ask('edit', { ...request, key: 'denied-' + i, ...changes });
    assert.equal(denied.status, status, String(i));
  }
  assert.deepEqual(await c.ask('stats'), { engine: 0, usage: 0, quota: 0, unexpected: [], generations: 0 });
  assert.deepEqual(await totals(), [1, 1, 1]);
  assert.deepEqual(await versions(), first);

  const second = {
    key: 'second-pdf', fileIds: ['artifact:' + delivered.artifactId],
    prompt: 'Resalta en amarillo «Meta de ventas» en la página 1 del PDF con el comentario «Comparar».',
  };
  const child = await c.ask('edit', second);
  assert.equal(child.status, 200);
  assert.equal(child.data.ok, true, child.data.content || child.data.code);
  assert.deepEqual(await totals(), [2, 2, 2]);
  const revised = child.data.files[0];
  assert.notEqual(revised.artifactId, delivered.artifactId);
  const both = await versions();
  assert.equal(both.length, 2);
  assert.deepEqual(both[0], first[0]);
  assertVersion(both[1], 2, child.data);
  assert.notEqual(both[1].id, first[0].id);
  const updated = await c.ask('download', revised.downloadUrl);
  assert.equal(updated.status, 200);
  assert.equal(both[1].editPlan.outputSha256, digest(Buffer.from(updated.bytes, 'base64')));
  assert.equal(revised.validation.documentEdit.parentArtifactId, delivered.artifactId);
  assert.equal(revised.validation.inputSha256, delivered.validation.outputSha256);
  assert.notEqual(revised.validation.outputSha256, revised.validation.inputSha256);
  assert.deepEqual(await c.ask('download', delivered.downloadUrl), freshFile);
  assert.deepEqual(await fs.readFile(file), original);
  const latest = await db.message.findFirst({ where: { id: child.data.assistantMessageId } });
  const trace = JSON.stringify(latest.agentMetadata?.activityTrace || []);
  assert.match(trace, /Resaltando la frase en una copia/);
  assert.match(trace, /Verificando texto, página y resaltado/);
  assert.doesNotMatch(trace, /Meta de ventas|Revisión de julio|Comparar|ventas\.pdf/);

  // Replay both the new and the superseded delivery. Neither moves the head.
  const beforeReplay = await c.ask('stats');
  for (const [turn, reply] of [[second, child.data], [request, success.data]]) {
    const again = await c.ask('edit', turn);
    assert.equal(again.status, 200);
    assert.equal(again.data.replayed, true);
    assert.equal(again.data.assistantMessageId, reply.assistantMessageId);
    assert.deepEqual(again.data.files, reply.files);
    assert.deepEqual(await versions(), both);
  }
  assert.deepEqual(await c.ask('stats'), beforeReplay);
  assert.deepEqual(await totals(), [2, 2, 2]);

  await sql.query('UPDATE files SET "deletedAt"=now() WHERE id=$1', ['pdf-owner']);
  const removed = await c.ask('edit', { ...request, key: 'removed-pdf' });
  assert.equal(removed.status, 409, 'files in trash must not be edited ' +
    JSON.stringify({ delivered: removed.data.ok, copies: removed.data.files?.length, totals: await totals() }));
  assert.deepEqual(await totals(), [2, 2, 2]);

  // A new request was admitted while the file existed. Remove it before
  // the real editor reads bytes. A stale preflight record cannot restore it.
  await sql.query('UPDATE files SET "deletedAt"=NULL WHERE id=$1', ['pdf-owner']);
  const late = { ...request, key: 'removed-mid-turn' };
  await c.ask('hold');
  const inFlight = c.ask('edit', late);
  let liveStatus;
  for (let i = 0; i < 50 && liveStatus !== 202; i++) {
    liveStatus = (await c.ask('receipt', late)).status;
    if (liveStatus !== 202) await delay(20);
  }
  assert.equal(liveStatus, 202);
  assert.deepEqual(await versions(), both);
  await sql.query('UPDATE files SET "deletedAt"=now() WHERE id=$1', ['pdf-owner']);
  await c.ask('release');
  const lateResult = await inFlight;
  assert.equal(lateResult.data.ok, false);
  assert.equal(lateResult.data.code, 'FILE_UNAVAILABLE');
  assert.deepEqual(lateResult.data.files, []);
  assert.deepEqual(await totals(), [3, 3, 2]);
  assert.deepEqual(await versions(), both);
  assert.deepEqual(await fs.readFile(file), original);
  stage('Replay, descendant edit and rejected requests');
  await c.close();
});
