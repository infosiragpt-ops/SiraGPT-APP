'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ExcelJS = require('exceljs');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const F = require('./helpers/synthetic-word');

const fields = ['Estado', 'Plazo', 'Lugar'];
const original = fields.map(label => label + ' inicial');
const changed = fields.map(label => label + ' nuevo');
const fake = { provider: 'QA-offline', model: 'qa-offline-model' };

async function fixture(ext) {
  if (ext === 'docx') return {
    bytes: F.word(F.p(F.run(original.join(' / '), '<w:b/>'))),
    line: i => 'Cambia solo la primera aparición de «' + original[i] + '» por «' + changed[i] + '».',
    read: bytes => {
      const { paragraphs } = F.inspect(bytes);
      assert.equal(paragraphs[0], 'Proyecto Atlas');
      return paragraphs[1].split(' / ');
    },
  };
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Ventas');
  sheet.addRow(fields);
  sheet.addRow(original);
  return {
    bytes: Buffer.from(await book.xlsx.writeBuffer()),
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    line: i => 'En la hoja «Ventas», cambia la celda ' + 'ABC'[i] + '2 a «' + changed[i] + '»',
    read: async bytes => {
      const result = new ExcelJS.Workbook();
      await result.xlsx.load(bytes);
      return result.getWorksheet('Ventas').getRow(2).values.slice(1);
    },
  };
}

// Real HTTP upload, router, turns, storage, receipts, download and Office
// readers. Only the account, DB, usage meter and renderer are test doubles.
test('editor admits only a verifiable historical source before provider or quota', async t => {
  const provider = t.mock.method(require('../src/services/ai/custom-provider-client'),
    'resolveCustomConnectionForTurn', async () => ({ isCustom: true, connection: null }));
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  t.mock.method(require('../src/services/docx-engine/soffice'), 'sofficeAvailable', async () => false);
  const save = t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact');
  const counts = () => ({ ...h.counts, messages: h.db.rows.length, provider: provider.mock.callCount(), saves: save.mock.callCount() });
  for (const ext of ['docx', 'xlsx']) await t.test(ext + ' keeps the selected source across retries and version failures', async () => {
    const { bytes, mime, line, read } = await fixture(ext);
    const chatId = 'versions-' + ext;
    h.db.chats.add(chatId);
    const filename = 'Ejemplo.' + ext;
    const id = await h.upload(bytes, filename, mime);
    const originalRow = h.filesDb.files.get(id);
    let serial = 0;
    const next = () => ext + '-edit-' + ++serial;
    const request = (prompt, ids, key, extra) => h.edit(prompt, ids, key, { ...fake, chatId, ...extra });
    const receipt = key => h.api('/api/chats/' + chatId + '/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
    const edit = async (prompt, ids, input, expected, options = {}) => {
      const key = next();
      const post = () => request(prompt, ids, key, options);
      const before = counts();
      const result = (await frames(await post())).at(-1);
      assert.equal(result.ok, true, result.content);
      assert.equal(result.files.length, 1);
      const file = result.files[0];
      assert.equal(file.validation.inputSha256, F.digest(input));
      const response = await h.api(file.downloadUrl);
      assert.equal(response.status, 200);
      const copy = Buffer.from(await response.arrayBuffer());
      assert.equal(F.digest(copy), file.validation.outputSha256);
      assert.deepEqual(await read(copy), expected);
      assert.deepEqual((await (await receipt(key)).json()).files, result.files);
      assert.deepEqual((await frames(await post())).at(-1).files, result.files);
      assert.deepEqual(counts(), { ...before, messages: before.messages + 2, saves: before.saves + 1,
        quota: before.quota + 1, engine: before.engine + 1, usage: before.usage + 1 });
      return { file, copy };
    };
    const reject = async (ids = [], extra, prompt = line(2)) => {
      const key = next();
      const before = counts();
      const res = await request(prompt, ids, key, extra);
      assert.equal(res.status, 409, prompt);
      const body = await res.json();
      assert.equal(body.error, 'DOCUMENT_VERSION_UNCERTAIN');
      assert.match(body.message, /adjunta|selecciona|revisa/i);
      assert.equal((await receipt(key)).status, 404);
      assert.deepEqual(counts(), before);
    };
    const first = await edit(line(0), [id], bytes, [changed[0], ...original.slice(1)], { sourceVersion: 'attached' });
    const second = await edit(line(1), [], first.copy, [...changed.slice(0, 2), original[2]]);
    const store = process.env.AGENT_ARTIFACT_DIR;
    const json = path.join(store, second.file.artifactId + '.json');
    const raw = fs.readFileSync(json);
    const metadata = JSON.parse(raw);
    const binary = path.join(store, metadata.storedRelPath);
    const pin = ['artifact:' + second.file.artifactId];
    fs.renameSync(json, json + '.held');
    try {
      await reject();
      await reject([id]);
      await reject(pin);
      await reject(['artifact:' + first.file.artifactId], { followLatest: true });
      await reject([], {}, 'Continúa con la última versión y mejora la redacción.');
    } finally { fs.renameSync(json + '.held', json); }
    for (const replacement of ['{', { ownerUserId: 'other' }, { chatId: 'other-chat' }, { deletedAt: new Date() },
      { validation: null }, { validation: { ...metadata.validation, outputSha256: F.digest(first.copy) } }]) {
      fs.writeFileSync(json, typeof replacement === 'string' ? replacement : JSON.stringify({ ...metadata, ...replacement }));
      try { await reject(); } finally { fs.writeFileSync(json, raw); }
    }
    fs.renameSync(binary, binary + '.held');
    try {
      await reject();
      await reject(pin);
      fs.writeFileSync(binary, first.copy);
      await reject();
    } finally { fs.renameSync(binary + '.held', binary); }
    for (const change of [{ deletedAt: new Date() }, { userId: 'other' }, { projectId: 'other' }]) {
      h.filesDb.files.set(id, { ...originalRow, ...change });
      try { await reject(); } finally { h.filesDb.files.set(id, originalRow); }
    }
    const delivery = h.db.rows.at(-1);
    delivery.deletedAt = new Date();
    try { await reject(); } finally { delivery.deletedAt = null; }
    await reject([], {}, 'Parte del archivo original, usa la última versión y cambia el lugar.');
    const third = await edit(line(2), [], second.copy, changed);
    assert.equal(third.file.validation.documentEdit.parentArtifactId, second.file.artifactId);
    const thirdMeta = path.join(store, third.file.artifactId + '.json');
    fs.renameSync(thirdMeta, thirdMeta + '.held');
    try {
      const reset = await edit('Parte del archivo original, ' + line(2), [], bytes, [...original.slice(0, 2), changed[2]]);
      assert.equal(reset.file.validation.documentEdit.parentArtifactId, null);
      assert.equal(h.db.rows.at(-2).files, null);
    } finally { fs.renameSync(thirdMeta + '.held', thirdMeta); }
    const other = await h.upload(bytes, filename, mime);
    const fresh = await edit(line(1), [other], bytes, [original[0], changed[1], original[2]]);
    assert.equal(fresh.file.validation.documentEdit.sourceFileId, other);
    assert.equal(fresh.file.validation.documentEdit.parentArtifactId, null);
    const pinned = await edit(line(0), [id], bytes, [changed[0], ...original.slice(1)], { sourceVersion: 'attached' });
    assert.equal(pinned.file.validation.documentEdit.parentArtifactId, null);
    assert.deepEqual(fs.readFileSync(originalRow.path), bytes);
    assert.deepEqual(fs.readFileSync(binary), second.copy);
  });
  assert.equal(provider.mock.callCount(), 0);
});
