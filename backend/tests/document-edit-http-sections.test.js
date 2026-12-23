'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const F = require('./helpers/synthetic-word');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const fake = { model: 'qa-offline-model', provider: 'QA-offline-provider' };
const prompt = 'En «Informe Sol.docx», en la sección «Resultados», cambia «Pendiente» por «Listo».';
const unqualified = 'En la sección «Resultados», cambia «Pendiente» por «Listo».';
const fixture = site => F.word(F.heading('Resultados') + F.p(F.run(site + ': Pendiente')) +
  F.heading('Referencias') + F.p(F.run('Ver la sección Resultados. Pendiente.')));

// Exercise the real multipart, route, editor, reservation, SSE and download.
// Test-only account, catalog, sessions, Prisma storage and usage counter.
test('offline section edits resolve every DOCX before selecting a single source', { timeout: 120000 }, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  const prisma = require('../src/config/database');
  const catalog = require('../src/services/ai-product-os/model-router');
  const getModel = catalog.getModel;
  t.mock.method(catalog, 'getModel', model => model === 'qa-restricted'
    ? { plans: ['ENTERPRISE'], name: 'QA restricted' } : getModel(model));
  // Offline controls must never resolve provider connections for a complete
  // local section change. The deliberately nonlocal controls get no provider.
  let lookups = 0;
  for (const [table, key, empty] of [[prisma.aiModel, 'findFirst', null], [prisma.aiModel, 'findUnique', null],
    [prisma.adminConnection, 'findMany', []]]) {
    const original = table[key];
    table[key] = async () => { lookups++; return empty; };
    t.after(() => { table[key] = original; });
  }
  const editor = require('../src/services/source-preserving-document-edit');
  const reads = t.mock.method(editor, 'readSourceBuffer');
  const inputs = [fixture('Otro'), fixture('Sol')];
  const hashes = inputs.map(F.digest);
  const ids = [await h.upload(inputs[0], 'Informe.docx'), await h.upload(inputs[1], 'Informe Sol.docx')];
  const notes = await h.upload(Buffer.from('Anotación de prueba'), 'Notas.txt', 'text/plain');
  const edit = (key, instruction = prompt, files = ids, options = {}) =>
    h.edit(instruction, files, key, { ...fake, ...options });
  let clients = 0;
  h.control.beforeEdit = options => { if (options.llm.client) clients++; };
  const download = async done => {
    assert.equal(done.ok, true, done.code);
    assert.equal(done.files.length, 1);
    const response = await h.api(done.files[0].downloadUrl);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    return F.preserved(inputs[1], bytes, hashes[1]).xml;
  };
  const original = F.inspect(inputs[1]).xml;

  await t.test('permission, owner, plan, partial and malformed selections do not reserve a turn', async () => {
    for (const permission of ['read', 'protected']) {
      const response = await edit('alpha', prompt, ids, { permission });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error, 'permission_blocks_document_edit');
    }
    assert.equal((await edit('alpha', prompt, ids, { chatId: 'other-chat' })).status, 404);
    for (const invalid of [[ids[1], ids[1]], [ids[1], ''], [ids[1], { id: ids[0] }], [ids[1], ' bad '], Array(11).fill(ids[1])])
      assert.equal((await edit('alpha', prompt, invalid)).status, 400);
    assert.equal((await edit('alpha', prompt, [ids[1], 'missing'])).status, 409);
    for (const change of [{ userId: 'other-owner' }, { deletedAt: new Date() }]) {
      const row = h.filesDb.files.get(ids[0]);
      h.filesDb.files.set(ids[0], { ...row, ...change });
      try {
        const res = await edit('alpha', prompt, ids);
        assert.equal(res.status, 409);
        assert.equal((await res.json()).error, 'DOCUMENT_VERSION_UNCERTAIN');
      } finally { h.filesDb.files.set(ids[0], row); }
    }
    h.auth.user.plan = 'PRO';
    try {
      const res = await edit('alpha', prompt, ids, { model: 'qa-restricted' });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error, 'plan_does_not_include_model');
    } finally { h.auth.user.plan = 'ENTERPRISE'; }
    assert.deepEqual(h.counts, { engine: 0, usage: 0, quota: 0 });
    assert.equal(h.db.rows.length, 0);
    assert.equal(reads.mock.callCount(), 0);
  });

  await t.test('quota is checked even without a provider', async () => {
    Object.assign(h.auth.user, { apiUsage: 10, monthlyLimit: 10 });
    try {
      const res = await edit('alpha');
      assert.equal(res.status, 429);
    } finally {
      delete h.auth.user.apiUsage;
      delete h.auth.user.monthlyLimit;
    }
    assert.equal(h.db.rows.length, 0);
    assert.deepEqual(h.counts, { engine: 0, usage: 0, quota: 1 });
  });

  const before = lookups;
  const first = (await frames(await edit('alpha'))).at(-1);
  assert.equal(await download(first), original.replace('Sol: Pendiente', 'Sol: Listo'));
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(reads.mock.calls[0].arguments[0].id, ids[1]);
  assert.deepEqual(h.db.rows.map(row => row.role), ['USER', 'ASSISTANT']);
  assert.deepEqual(JSON.parse(h.db.rows[0].files).map(row => row.id), ids);
  assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 2 });

  await t.test('a retry replays the receipt once and changing the full selection conflicts', async () => {
    const retry = (await frames(await edit('alpha'))).at(-1);
    assert.equal(retry.replayed, true);
    assert.equal(retry.assistantMessageId, first.assistantMessageId);
    assert.equal(retry.files[0].downloadUrl, first.files[0].downloadUrl);
    const conflict = await edit('alpha', prompt, [...ids].reverse());
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error, 'DOCUMENT_EDIT_CONFLICT');
    assert.equal(h.db.rows.length, 2);
    assert.equal(reads.mock.callCount(), 1);
    assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 2 });
  });

  await t.test('a delivered artifact from a different chat cannot complete a partial selection', async () => {
    h.db.chats.add('other');
    const artifact = first.files[0].downloadUrl.match(/\/artifact\/([a-f0-9]{6,40})/i)?.[1];
    assert.ok(artifact);
    const res = await edit('other', prompt, [ids[0], 'artifact:' + artifact], { chatId: 'other' });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, 'DOCUMENT_VERSION_UNCERTAIN');
    assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 2 });
    assert.equal(reads.mock.callCount(), 1);
  });

  await t.test('ambiguous and unmatched names produce no attachment, source read or billed use', async () => {
    const changes = [unqualified, prompt.replace('Informe Sol.docx', 'Ausente.docx'),
      unqualified.replace('Listo', 'Informe Sol.docx')];
    for (const [i, instruction] of changes.entries()) {
      const done = (await frames(await edit('ambiguous-' + i, instruction, ids, { sourceVersion: 'attached' }))).at(-1);
      assert.equal(done.ok, false);
      assert.equal(done.code, 'DOCX_EDIT_SOURCE_AMBIGUOUS');
      assert.equal(done.files.length, 0);
      assert.ok(done.assistantMessageId);
    }
    assert.equal(reads.mock.callCount(), 1);
    assert.equal(h.counts.usage, 1);
  });

  await t.test('latest derived copy and the explicitly attached original stay distinct', async () => {
    const next = (await frames(await edit('latest', prompt.replace('Pendiente', 'Listo').replace('por «Listo»', 'por «Final»')))).at(-1);
    assert.equal(await download(next), original.replace('Sol: Pendiente', 'Sol: Final'));
    const fresh = (await frames(await edit('fresh', prompt.replace('Listo', 'Archivado'), ids, { sourceVersion: 'attached' }))).at(-1);
    assert.equal(await download(fresh), original.replace('Sol: Pendiente', 'Sol: Archivado'));
    assert.equal(await download(first), original.replace('Sol: Pendiente', 'Sol: Listo'));
    assert.equal(h.counts.usage, 3);
  });

  await t.test('an upload disappearing after reservation cannot redirect the edit', async () => {
    const snapshot = h.filesDb.files.get(ids[0]);
    const beforeEdit = h.control.beforeEdit;
    const readCount = reads.mock.callCount();
    h.control.beforeEdit = opts => {
      beforeEdit(opts);
      h.filesDb.files.set(ids[0], { ...snapshot, deletedAt: new Date() });
    };
    try {
      const done = (await frames(await edit('late', prompt, ids, { sourceVersion: 'attached' }))).at(-1);
      assert.equal(done.ok, false);
      assert.equal(done.files.length, 0);
      assert.equal(reads.mock.callCount(), readCount);
      assert.equal(h.counts.usage, 3);
    } finally {
      h.control.beforeEdit = beforeEdit;
      h.filesDb.files.set(ids[0], snapshot);
    }
  });

  assert.equal(clients, 0);
  assert.equal(lookups, before);
  const counts = { ...h.counts };
  // A creative second instruction cannot piggyback on local eligibility.
  for (const external of [
    await edit('incomplete', prompt + ' Traduce también el resto.'),
    await edit('mixed', prompt, [notes, ids[1]]),
    await edit('not-a-section', 'Resume y mejora el estilo de ambos documentos.'),
  ]) {
    assert.equal(external.status, 503);
    assert.equal((await external.json()).error, 'provider_unavailable');
  }
  assert.deepEqual(h.counts, counts);
  await t.test('an ordinal expansion and a separate section edit survive receipt recovery as one verified copy', async () => {
    const line = F.p(F.run('Pendiente / ') + F.run('Pendiente', '<w:i/>'));
    const input = F.word(F.heading('Resumen') + F.p(F.run('Pendiente')) + F.heading('Resultados') + line);
    const hash = F.digest(input);
    const id = await h.upload(input, 'Repetido.docx');
    const key = 'two-sections';
    const instruction = 'En la sección «Resultados», cambia la segunda aparición de «Pendiente» por «Pendiente / Pendiente»' +
      ' y en la sección «Resumen», cambia «Pendiente» por «Validado».';
    const receipt = () => h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
    const start = { ...h.counts };
    const rowCount = h.db.rows.length;
    const prior = h.control.beforeEdit;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    h.control.beforeEdit = async options => { prior(options); await gate; };
    let response;
    try {
      response = await edit(key, instruction, [id], { sourceVersion: 'attached' });
      assert.equal(response.status, 200);
      const active = await receipt();
      assert.equal(active.status, 202);
      assert.equal((await active.json()).streamId, 'stream-' + key);
    } finally {
      release();
      h.control.beforeEdit = prior;
    }
    const events = await frames(response);
    const done = events.at(-1);
    assert.equal(done.ok, true, done.code);
    const check = events.filter(e => e.type === 'stage' && e.label === 'Reemplazando texto');
    assert.equal(new Set(check.map(e => e.callId)).size, 2);
    const read = await receipt();
    assert.equal(read.status, 200);
    const replay = await read.json();
    assert.equal(replay.replayed, true);
    assert.equal(replay.assistantMessageId, done.assistantMessageId);
    assert.equal(replay.streamId, 'stream-' + key);
    assert.deepEqual(replay.files, done.files);
    assert.equal(replay.files.length, 1);
    const download = await h.api(replay.files[0].downloadUrl);
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    const after = F.preserved(input, bytes, hash);
    assert.equal(after.xml, F.inspect(input).xml
      .replace(F.p(F.run('Pendiente')), F.p(F.run('Validado')))
      .replace(line, F.p(F.run('Pendiente / ') + F.run('Pendiente / Pendiente', '<w:i/>'))));
    assert.equal(replay.files[0].validation.inputSha256, hash);
    assert.equal(replay.files[0].validation.outputSha256, F.digest(bytes));
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hash);
    assert.deepEqual(h.db.rows.slice(rowCount).map(row => row.role), ['USER', 'ASSISTANT']);
    assert.deepEqual(h.counts, { engine: start.engine + 1, quota: start.quota + 1, usage: start.usage + 1 });
    assert.equal(clients, 0);
  });
  await t.test('each ordinal is bound to its section and a replay returns one copy and one message pair', async () => {
    const row = (x, y) => F.p(F.run(x) + F.run(' | ') + F.run(y, '<w:b/>'));
    const repeated = row('Pendiente', 'Pendiente');
    const result = F.heading('Resultados') + repeated + F.p(F.run('Pendiente')) + repeated;
    const input = F.word(F.heading('Resumen') + repeated + result + F.heading('Referencias') + repeated);
    const hash = F.digest(input);
    const id = await h.upload(input, 'Ordinales.docx');
    const instruction = 'En «Ordinales.docx», en la sección «Resultados», cambia la segunda ocurrencia de «Pendiente» por «Norte», ' +
      'la cuarta aparición de «Pendiente» por «Sur» y la última coincidencia de «Pendiente» por «Este»; ' +
      'en la sección «Resumen», cambia la última ocurrencia de «Pendiente» por «Oeste».';
    const send = text => edit('ordinals', text, [ids[1], id], { sourceVersion: 'attached' });
    const start = { ...h.counts };
    const messages = h.db.rows.length;
    const events = await frames(await send(instruction));
    const done = events.at(-1);
    assert.equal(done.ok, true, done.code);
    assert.equal(done.files.length, 1);
    const stages = events.filter(e => e.type === 'stage' && e.label === 'Reemplazando texto');
    assert.equal(new Set(stages.map(e => e.callId)).size, 4);
    const response = await h.api(done.files[0].downloadUrl);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const copy = F.preserved(input, bytes, hash);
    const expected = row('Pendiente', 'Oeste') + F.heading('Resultados') +
      row('Pendiente', 'Norte') + F.p(F.run('Pendiente')) + row('Sur', 'Este');
    assert.equal(copy.xml, F.inspect(input).xml.replace(repeated + result, expected));
    assert.equal(done.files[0].validation.outputSha256, F.digest(bytes));
    const replay = (await frames(await send(instruction))).at(-1);
    assert.equal(replay.replayed, true);
    assert.equal(replay.assistantMessageId, done.assistantMessageId);
    assert.deepEqual(replay.files, done.files);
    const conflict = await send(instruction.replace('cuarta', 'tercera'));
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error, 'DOCUMENT_EDIT_CONFLICT');
    assert.deepEqual(h.db.rows.slice(messages).map(row => row.role), ['USER', 'ASSISTANT']);
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hash);
    assert.deepEqual(h.counts, { engine: start.engine + 1, quota: start.quota + 1, usage: start.usage + 1 });
    assert.equal(clients, 0);
  });
  for (const [i, id] of ids.entries())
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hashes[i]);
});
