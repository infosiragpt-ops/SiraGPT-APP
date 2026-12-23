'use strict';

// A Playwright child talks only to its QA parent via IPC. Every HTTP call
// uses the real files router on a transient loopback-only supertest socket.
if (process.env.NODE_ENV !== 'test' || typeof process.send !== 'function') {
  throw Error('Requires the local file-text QA parent.');
}
require('./loopback.cjs');
const fs = require('node:fs');
const { postgres, load } = require('./private-store.cjs');
const { createTextTables } = require('./file-text-tables.cjs');
const { fileTextApp } = load('./tests/helpers/file-text-http.cjs');

const hooks = [];
const context = { after(fn) { hooks.push(fn); }, diagnostic() {} };
const active = new Set();
const parent = process.ppid;
let stopping = false;
const orphan = setInterval(() => {
  if (!process.connected || process.ppid !== parent || parent === 1) void stop();
}, 1000);
orphan.unref();

async function start() {
  const pg = await postgres(context);
  const { sql, db } = await pg(context, 'file_text_browser');
  if (process.argv[2] === 'restore') {
    const { createRestoreFixture } = require('./file-restore-fixture.cjs');
    const files = await createRestoreFixture(context, sql, db);
    return { sql, files, api: fileTextApp(context, db, { globalLimit: true }) };
  }
  await createTextTables(sql);
  await sql.query(`
    INSERT INTO files (id, "userId", filename, "originalName", "extractedText") VALUES
      ('file-fixture', 'owner', 'Informe.md', 'Informe.md', $1),
      ('other-account', 'peer', 'Privado.md', 'Privado.md', 'Otro texto de prueba')
  `, ['# Informe\r\n\r\nNorte y sur.\r\n']);
  return { sql, api: fileTextApp(context, db, { globalLimit: true }) };
}

function send(message) {
  if (!process.connected || stopping) return;
  try { process.send(message, err => { if (err) void stop(); }); }
  catch { void stop(); }
}

const ready = start();
ready.then(() => send({ ready: true }), () => {
  send({ ready: false, error: 'fixture_unavailable' });
  void stop(true);
});

async function handle({ id, inspect, actor = 'owner', method, url, body }) {
  const { sql, api, files } = await ready;
  const bad = { id, status: 400, body: { error: 'invalid_fixture_request' } };
  if (actor !== 'owner' && actor !== 'peer') return bad;
  if (files && inspect === true && actor === 'owner') {
    // Independent SQL observations, not the browser's history response.
    const { rows } = await sql.query(`SELECT id, version, "userId", "createdByChatId",
        "artifactId", filename, "validationPassed", xmin::text AS revision,
        "editPlan"->>'sourceVersionId' AS source, "editPlan"->>'outputSha256' AS digest
      FROM file_versions WHERE "fileId" = 'notes' ORDER BY version`);
    const original = await sql.query(`SELECT "extractedText" FROM files WHERE id = 'notes'`);
    const { id: artifactId, filename, format, sizeBytes: size, validation } = files[1].metadata;
    const card = { type: 'doc', format, filename, artifactId, size, validation,
      url: '/api/agent/artifact/' + artifactId };
    return { id, status: 200, body: {
      card, versions: rows, original: original.rows[0].extractedText,
      firstBytes: fs.readFileSync(files[0].data).toString('base64'),
      intact: files.every(file => file.bytes.equals(fs.readFileSync(file.data)) &&
        fs.readFileSync(file.index, 'utf8') === JSON.stringify(file.metadata)),
    } };
  }
  if (inspect === true && actor === 'owner') {
    const result = await sql.query(`SELECT version, content FROM file_versions
      WHERE "fileId" = 'file-fixture' ORDER BY version ASC`);
    return { id, status: 200, body: { versions: result.rows } };
  }
  if (typeof url !== 'string' || url.length > 1024) return bad;
  if (files) {
    const list = /^\/api\/files\/notes\/versions(?:\?restoreRequestId=[a-f0-9-]{36})?$/i.test(url);
    const restore = /^\/api\/files\/notes\/versions\/[a-zA-Z0-9_-]{1,128}\/restore$/.test(url);
    if (!(list && method === 'GET') && !(restore && method === 'POST')) return bad;
  } else {
    const allowed = /^\/api\/files\/(?:file-fixture|other-account)\/(edit|text-versions|versions\/[A-Za-z0-9_-]{1,128}\/content)(?:\?[^#\s]*)?$/.exec(url);
    if (!allowed || method !== (allowed[1] === 'edit' ? 'POST' : 'GET')) return bad;
  }
  const result = await api.call(method.toLowerCase(), url, actor, method === 'POST' ? body : undefined);
  return { id, status: result.status, body: result.body };
}

async function stop(failed = false) {
  if (stopping) return;
  stopping = true;
  clearInterval(orphan);
  await ready.catch(() => {});
  await Promise.allSettled(active);
  for (const hook of hooks.reverse()) {
    try { await hook(); } catch { failed = true; }
  }
  if (process.connected) process.disconnect();
  if (failed) {
    process.stderr.write('File text browser fixture failed.\n');
    process.exitCode = 1;
  }
}

process.on('message', message => {
  if (message?.stop === true) return void stop();
  if (stopping || !Number.isSafeInteger(message?.id)) return;
  const call = handle(message)
    .then(send, () => send({ id: message.id, status: 500, body: { error: 'fixture_request_failed' } }))
    .finally(() => active.delete(call));
  active.add(call);
});
process.once('disconnect', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });
