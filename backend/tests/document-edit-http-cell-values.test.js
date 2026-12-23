'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const ExcelJS = require('exceljs');
const PizZip = require('pizzip');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const part = 'xl/worksheets/sheet1.xml';
const workbook = async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Ventas');
  sheet.addRows([['Código', 'Serie', 'Total', 'Tasa'], ['00456', 'A-12', 2, 0.25], ['Sur', 'Otro', 0, 0]]);
  sheet.getCell('A2').font = { bold: true, name: 'Arial' };
  sheet.getCell('D2').numFmt = '0.00%';
  book.addWorksheet('Otra').addRow(['001']);
  return Buffer.from(await book.xlsx.writeBuffer());
};

test('quoted Excel identifiers survive edit, receipt, retry and reopening as text', { timeout: 120000 }, async t => {
  const provider = require('../src/services/ai/custom-provider-client');
  let calls = 0;
  const rejectModel = async () => { calls++; throw new Error('no model expected'); };
  t.mock.method(provider, 'resolveCustomConnectionForTurn', async () => ({
    isCustom: true, connection: { url: 'http://127.0.0.1:9/v1', authType: 'None' },
  }));
  t.mock.method(provider, 'createCustomProviderClient', () => ({
    chat: { completions: { create: rejectModel } }, responses: { create: rejectModel },
  }));
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const input = await workbook();
  // A new upload takes the deterministic path. A later revision of an
  // already-delivered artifact has a separate selected-model contract.
  const originals = [];
  async function turn(prompt, key) {
    const id = await h.upload(input, key + '.xlsx', mime);
    originals.push(id);
    return () => h.edit('En la hoja «Ventas», ' + prompt, [id], key, {
      provider: 'QA-offline-provider', model: 'QA-offline-model',
    }).then(frames).then(events => events.at(-1));
  }
  async function copy(prompt, key) {
    const send = await turn(prompt, key);
    const result = await send();
    assert.equal(result.ok, true, result.code);
    assert.equal(result.files.length, 1);
    const before = { ...h.counts };
    const response = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
    const receipt = await response.json();
    assert.equal(receipt.replayed, true);
    const retry = await send();
    for (const replay of [receipt, retry]) {
      assert.deepEqual(replay.files, result.files);
      assert.equal(replay.content, result.content);
    }
    assert.deepEqual(h.counts, before);
    const attachment = await h.api(result.files[0].downloadUrl);
    assert.equal(attachment.status, 200);
    const bytes = Buffer.from(await attachment.arrayBuffer());
    const after = new PizZip(bytes);
    const original = new PizZip(input);
    for (const name of Object.keys(original.files)) {
      if (name === part || original.files[name].dir) continue;
      assert.ok(original.file(name).asNodeBuffer().equals(after.file(name).asNodeBuffer()), name);
    }
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(bytes);
    const sheet = read.getWorksheet('Ventas');
    assert.equal(sheet.getCell('A2').font.bold, true);
    assert.equal(sheet.getCell('D2').numFmt, '0.00%');
    return sheet.getRow(2).values.slice(1);
  }

  await t.test('single identifier and mixed assignments', async () => {
    assert.deepEqual(await copy('Cambia la celda A2 a "00123"', 'single'), ['00123', 'A-12', 2, 0.25]);
    const prompt = 'Cambia la celda A2 a «00123.40» y la celda B2 a "12345678901234567" y la celda C2 a -25.30 y la celda D2 a "0.125"';
    assert.deepEqual(await copy(prompt, 'mixed'), ['00123.40', '12345678901234567', -25.3, 0.125]);
    const decimal = 'Cambia la celda A2 a "10.00" y la celda B2 a «0001,20» y la celda C2 a 999999999999999 y la celda D2 a 0';
    assert.deepEqual(await copy(decimal, 'decimal'), ['10.00', '0001,20', 999999999999999, 0]);
  });
  await t.test('ambiguous unquoted values never commit a prefix or fall through to a model', async () => {
    for (const [i, value] of ['00123', '12345678901234567', '0.1234567890123456'].entries()) {
      const send = await turn('Cambia la celda C2 a 20 y la celda D2 a ' + value, 'ambiguous-' + i);
      const failure = await send();
      assert.equal(failure.ok, false);
      assert.equal(failure.code, 'NEEDS_INPUT');
      assert.match(failure.content, /comillas/i);
      assert.deepEqual(failure.files, []);
    }
  });
  assert.equal(calls, 0);
  for (const id of originals) assert.ok(fs.readFileSync(h.filesDb.files.get(id).path).equals(input));
});

test('same XML digits with the wrong native cell type fail the final content check', async () => {
  const { planOfficeLiteralEdits, executeOfficeLiteralEdits, validateEditedBuffer } =
    require('../src/services/source-preserving-document-edit').INTERNAL;
  const input = await workbook();
  const format = 'xlsx';
  const requestText = 'En la hoja «Ventas», cambia la celda A2 a «00123» y la celda C2 a 500';
  const plan = planOfficeLiteralEdits({ input, format, requestText });
  const execution = await executeOfficeLiteralEdits({ input, format, plan, sourceFile: { originalName: 'Ventas.xlsx' } });
  for (const [address, wrong] of [
    ['A2', '<c r="A2" s="1"><v>00123</v></c>'],
    ['C2', '<c r="C2" t="inlineStr"><is><t>500</t></is></c>'],
  ]) {
    const zip = new PizZip(execution.buffer);
    const pattern = new RegExp('<c r="' + address + '"[^>]*>[\\s\\S]*?</c>');
    zip.file(part, zip.file(part).asText().replace(pattern, wrong));
    const buffer = zip.generate({ type: 'nodebuffer' });
    // Bind the proof to exactly these bytes to isolate the native type check.
    const literalOutputSha256 = createHash('sha256').update(buffer).digest('hex');
    const operations = execution.operations.map(op => ({ ...op, literalOutputSha256 }));
    const result = await validateEditedBuffer(buffer, format, [], { beforeBuffer: input, operations });
    assert.equal(result.passed, false, address);
    assert.equal(result.details.operationCriteria.find(c => c.details.address === address).passed, false);
  }
});
