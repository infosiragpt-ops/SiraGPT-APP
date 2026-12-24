'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const ExcelJS = require('exceljs');
const PizZip = require('pizzip');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const address = 'xl/worksheets/sheet1.xml';
const exact = 'En la hoja «Ventas», cambia la celda E2 a «00123»';
const fake = { provider: 'QA-offline-provider', model: 'qa-offline-model' };

async function workbook() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Ventas');
  sheet.addRow(['A', 'B', 'C', 'Total', 'Código', 'Máximo']);
  sheet.addRow([-2, 0, 2, { formula: 'SUM(A2:C2)', result: 0 }, '00302', { formula: 'MAX(A2:C2)', result: 2 }]);
  sheet.addRow([2, 4, 5, { formula: 'SUM(A3:C3)', result: 11 }, '00303', { formula: 'MAX(A3:C3)', result: 5 }]);
  sheet.getCell('D2').numFmt = '#,##0.00';
  sheet.getCell('E2').font = { bold: true };
  sheet.addRow(['Control', 'B', 'C', 'D', 'E', 'F']);
  sheet.mergeCells('A4:B4');
  sheet.getCell('C4').dataValidation = { type: 'list', formulae: ['"C,Z"'] };
  sheet.getRow(5).hidden = true;
  sheet.getCell('E5').value = 'Oculto';
  book.addWorksheet('Fuentes').addRow(['00123', 'Referencia compartida']);
  return Buffer.from(await book.xlsx.writeBuffer());
}

test('only complete commands on one named or unambiguous sheet qualify as offline assignments', () => {
  const { parseXlsxCellAssignments: parse } = require('../src/services/source-preserving-document-edit');
  const plan = parse('En la hoja "Ventas Perú", cambia la celda e2 a «00123» y la celda F3 a 0.');
  assert.deepEqual(plan.operations.map(op => [op.sheetCue, op.cellRef, op.value, op.quoted]),
    [['Ventas Perú', 'E2', '00123', true], ['Ventas Perú', 'F3', '0', false]]);
  assert.equal(parse('Pon la celda C2 en “sí y no, hoja Azul”').operations[0].value, 'sí y no, hoja Azul');
  assert.equal(parse('En la hoja Ventas, cambia la celda E2 a "1234567890123456789"').operations[0].value, '1234567890123456789');
  for (const line of [
    '¿Puedes cambiar la celda E2 a 500?', 'No cambies la celda E2 a 500',
    'El texto dice: cambia la celda E2 a 500', 'La celda E2 a 500', 'E2=500',
    exact + ' si D2 es positivo', exact + ' y crea una gráfica', exact + ' salvo que ya esté cerrado',
    exact + ' y en la hoja «Otra» cambia la celda E3 a 42', exact + ' y entrega una copia en PDF',
    'En ambos libros, cambia la celda E2 a 500', 'Cambia la celda E2 a =SUM(A2:C2)',
    'En la hoja «Ventas», rellena D2:D4 con =SUMA(A2:C2), ajusta las referencias por fila',
    'Cambia la celda E2 a "00123" y la celda F2 a 1 si A2 > 5',
  ]) assert.equal(parse(line), null, line);
});

test('chat checks the exact typed cell on the selected XLSX revision before saving one copy', async t => {
  // Real HTTP, owner checks, upload and artifact files, turn and Office reader.
  // Prisma/session doubles. No provider is configured in this test.
  const provider = require('../src/services/ai/custom-provider-client');
  let lookups = 0;
  t.mock.method(provider, 'resolveCustomConnectionForTurn', async () => {
    lookups++; return { isCustom: true, connection: null };
  });
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const storage = require('../src/services/agents/task-tools');
  const save = t.mock.method(storage, 'saveArtifact');
  const input = await workbook();
  const id = await h.upload(input, 'Ventas.xlsx', mime);
  const send = (key, prompt, ids, extra) => h.edit(prompt, ids, key, { ...fake, ...extra });
  const turn = async (...args) => (await frames(await send(...args))).at(-1);
  const download = async done => {
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const file = done.files[0];
    const res = await h.api(file.downloadUrl);
    assert.equal(res.status, 200);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(file.validation.outputSha256, hash(bytes));
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);
    return { file, bytes, sheet: book.getWorksheet('Ventas') };
  };

  const earlier = await turn('prior', 'En la hoja «Ventas», cambia la celda E3 a «00301»', [id]);
  const first = await download(earlier);
  const ref = 'artifact:' + first.file.artifactId;
  assert.equal(first.sheet.getCell('E3').value, '00301');

  await t.test('latest copy without re-upload, typed value and original survive receipt and replay', async () => {
    const events = await frames(await send('identifier', exact, []));
    assert.deepEqual(events.filter(e => e.step === 'tool_result' && e.ok).map(e => e.tool),
      ['open', 'locate', 'set_cells', 'verify_package']);
    const done = events.at(-1);
    const { file, bytes, sheet } = await download(done);
    assert.equal(sheet.getCell('E2').value, '00123');
    assert.equal(sheet.getCell('E2').font.bold, true);
    assert.equal(sheet.getCell('E3').value, '00301');
    assert.equal(sheet.getCell('D2').formula, 'SUM(A2:C2)');
    assert.equal(sheet.getCell('D2').result, 0);
    assert.equal(sheet.getCell('D2').numFmt, '#,##0.00');
    assert.equal(sheet.getCell('F2').result, 2);
    assert.equal(file.validation.inputSha256, hash(first.bytes));
    assert.equal(file.validation.documentEdit.parentArtifactId, first.file.artifactId);
    assert.equal(file.validation.documentEdit.sourceFileId, id);
    const zip = new PizZip(bytes); const baseline = new PizZip(first.bytes);
    for (const [name, entry] of Object.entries(baseline.files)) {
      if (entry.dir || name === address) continue;
      assert.ok(zip.file(name).asNodeBuffer().equals(entry.asNodeBuffer()), name);
    }
    assert.match(zip.file(address).asText(), /<c r="E2"[^>]*t="inlineStr"><is><t[^>]*>00123<\/t>/);
    const counts = { ...h.counts };
    const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': 'identifier' } });
    assert.equal(receipt.status, 200);
    assert.deepEqual((await receipt.json()).files, done.files);
    assert.deepEqual((await turn('identifier', exact, [])).files, done.files);
    assert.deepEqual(h.counts, counts);
    assert.equal(save.mock.callCount(), 2);
    assert.equal((await send('identifier', exact + ' y la celda C2 a 7', [])).status, 409);
  });

  await t.test('explicit older version and original remain distinct, dependent caches are invalidated', async () => {
    const step = await download(await turn('exact-version', exact + ' y la celda C2 a 500', [ref]));
    assert.equal(step.file.validation.inputSha256, hash(first.bytes));
    assert.equal(step.sheet.getCell('C2').value, 500);
    assert.equal(step.sheet.getCell('E2').value, '00123');
    assert.equal(step.sheet.getCell('E3').value, '00301');
    assert.equal(step.sheet.getCell('D2').formula, 'SUM(A2:C2)');
    assert.equal(step.sheet.getCell('D2').result, undefined);
    assert.equal(step.sheet.getCell('D3').result, 11);
    const original = await download(await turn('attached', exact, [id], { sourceVersion: 'attached' }));
    assert.equal(original.file.validation.inputSha256, hash(input));
    assert.equal(original.sheet.getCell('E3').value, '00303');
    assert.ok((await download(earlier)).bytes.equals(first.bytes));
    assert.equal(save.mock.callCount(), 4);
  });

  await t.test('no partial edit, no-op before an invalid target and a wrong numeric result cannot save a copy', async () => {
    const unchanged = await turn('unchanged', 'En la hoja «Ventas», cambia la celda E2 a «00302»', [ref]);
    assert.equal(unchanged.code, 'NO_CHANGES_NEEDED');
    for (const [i, prompt] of [
      'Cambia la celda E2 a 123', 'En la hoja «Venta», cambia la celda E2 a 123',
      exact + ' y la celda E2 a 500', exact + ' y la celda E3 a 00123',
      exact + ' y la celda D2 a 7', exact + ' y la celda E5 a 50',
      exact + ' y la celda B4 a 1', exact + ' y la celda C4 a 5',
      'En la hoja «Ventas», cambia la celda E2 a «00302» y la celda C4 a 7',
    ].entries()) {
      const error = await turn('invalid-' + i, prompt, [ref]);
      assert.equal(error.code, 'NEEDS_INPUT', prompt);
      assert.deepEqual(error.files, []);
    }
    const zip = new PizZip(input);
    const before = zip.file(address).asText();
    const duplicated = before.replace(/<c r="E2"[^>]*>[\s\S]*?<\/c>/, cell => cell + cell);
    assert.notEqual(duplicated, before);
    zip.file(address, duplicated);
    const duplicateId = await h.upload(zip.generate({ type: 'nodebuffer' }), 'Duplicado.xlsx', mime);
    const duplicate = await turn('duplicate-occurrence', exact, [duplicateId]);
    assert.equal(duplicate.code, 'NEEDS_INPUT');
    assert.deepEqual(duplicate.files, []);
    // Simulate the old model's mistake with a structurally valid, internally
    // consistent result for 123. The independent user-intent check must fail.
    const editor = require('../src/services/source-preserving-document-edit').INTERNAL;
    const run = editor.executeOfficeLiteralEdits;
    const wrong = t.mock.method(editor, 'executeOfficeLiteralEdits', options => run({
      ...options, plan: { ...options.plan, operations: options.plan.operations.map(op => ({ ...op, value: '123' })) },
    }));
    const error = await turn('lost-zeros', exact, [ref]);
    wrong.mock.restore();
    assert.equal(wrong.mock.callCount(), 1);
    assert.equal(error.code, 'NO_VALID_OUTPUT');
    assert.deepEqual(error.files, []);
    assert.equal(save.mock.callCount(), 4);
  });

  await t.test('permissions, chat owner, exact reference, and recheck after reservation', async () => {
    const counts = { ...h.counts };
    for (const permission of ['read', 'protected']) {
      assert.equal((await send('blocked-' + permission, exact, [ref], { permission })).status, 403);
    }
    assert.equal((await send('reference', exact, [ref, ''])).status, 400);
    assert.equal((await send('duplicate-ref', exact, [ref, ref])).status, 400);
    h.db.chats.add('chat-2');
    assert.equal((await send('other-chat', exact, [ref], { chatId: 'chat-2' })).status, 409);
    assert.deepEqual(h.counts, counts);
    const source = h.filesDb.files.get(id);
    h.control.beforeEdit = () => { source.deletedAt = new Date(); };
    const gone = await turn('disappeared', exact, [id], { sourceVersion: 'attached' });
    h.control.beforeEdit = null; source.deletedAt = null;
    assert.equal(gone.code, 'FILE_UNAVAILABLE');
    assert.deepEqual(gone.files, []);
    const editor = require('../src/services/source-preserving-document-edit').INTERNAL;
    const validate = editor.validateEditedBuffer;
    const revoke = t.mock.method(editor, 'validateEditedBuffer', async (...args) => {
      const result = await validate(...args);
      source.deletedAt = new Date();
      return result;
    });
    const changed = await turn('before-save', exact, [id], { sourceVersion: 'attached' });
    revoke.mock.restore();
    source.deletedAt = null;
    assert.equal(revoke.mock.callCount(), 1);
    assert.equal(changed.code, 'FILE_UNAVAILABLE');
    assert.deepEqual(changed.files, []);
    assert.equal(save.mock.callCount(), 4);
    assert.equal(lookups, 0);
  });

  await t.test('the provider is still selected for semantic and batch requests', async () => {
    const other = await h.upload(input, 'Otro.xlsx', mime);
    for (const [key, line, ids] of [['semantic', exact + ' si hay saldo', [ref]], ['batch', exact, [id, other]]]) {
      const res = await send(key, line, ids);
      assert.equal(res.status, 503);
      assert.equal((await res.json()).error, 'custom_connection_unavailable');
    }
    assert.equal(lookups, 2);
    assert.equal(save.mock.callCount(), 4);
  });
  assert.ok(fs.readFileSync(h.filesDb.files.get(id).path).equals(input));
});
