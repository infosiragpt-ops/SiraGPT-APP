'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ExcelJS = require('exceljs');
const PizZip = require('pizzip');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const book = 'xl/workbook.xml';
const part = n => 'xl/worksheets/sheet' + n + '.xml';
const xml = (zip, path) => zip.file(path).asText();
const formula = (formula, result) => ({ formula, result });

async function workbook({ manual = true, ambiguous = false } = {}) {
  const wb = new ExcelJS.Workbook();
  const tab = wb.addWorksheet('Ventas Perú');
  tab.addRows([
    ['Código', 'Cantidad', 'Valor', 'Total', 'Control', 'Anterior', 'Otro'],
    ['Inicial', 100, 200, formula('SUM($B2:C$2)', 300), formula('D2*2', 600), formula('C2-200', 0), 50],
    ['Otro', 110, 210, formula('B3+C3', 320), formula('LEN(A2)', 7)],
  ]);
  tab.getCell('D2').numFmt = '#,##0.00';
  tab.getCell('D2').font = { bold: true, name: 'Arial' };
  tab.getCell('D4').value = formula('B2', 100);
  tab.getRow(4).hidden = true;
  tab.getCell('H2').value = formula('C2', 200);
  tab.getColumn(8).hidden = true;
  wb.addWorksheet('Resumen').addRow([
    formula("'Ventas Perú'!$E2+1", 601), formula('Reservada!A1', 600),
    formula("'Ventas Perú'!D3", 320), formula('Sellada!A1', 100),
  ]);
  wb.addWorksheet('Reservada', { state: 'veryHidden' }).addRow([formula("'Ventas Perú'!E2", 600), 'Solo interna']);
  const locked = wb.addWorksheet('Sellada');
  locked.addRow([formula("'Ventas Perú'!$B$2", 100), 'No editar']);
  await locked.protect();
  wb.addWorksheet('Ajena').addRow([2, formula('A1+2', 4)]);
  if (ambiguous) wb.addWorksheet('Dinámica').addRow([
    formula('INDIRECT("Resumen!A1")', 601), formula('SUM(A2:XFD1048576)', 0),
  ]);
  const zip = new PizZip(Buffer.from(await wb.xlsx.writeBuffer()));
  zip.file(book, xml(zip, book).replace(/<calcPr\b[^>]*\/>/, manual
    ? '<calcPr calcId="171027" calcMode="manual" calcCompleted="1" fullCalcOnLoad="0" forceFullCalc="0"/>'
    : ''));
  return zip.generate({ type: 'nodebuffer' });
}

function preserved(before, after, allowed) {
  const a = new PizZip(before); const b = new PizZip(after);
  const parts = z => Object.keys(z.files).filter(name => !z.files[name].dir).sort();
  assert.deepEqual(parts(b), parts(a));
  for (const name of parts(a)) {
    if (!allowed.includes(name)) assert.ok(a.file(name).asNodeBuffer().equals(b.file(name).asNodeBuffer()), name);
  }
}

async function local(input, requestText) {
  const { planOfficeLiteralEdits, executeOfficeLiteralEdits, validateEditedBuffer } =
    require('../src/services/source-preserving-document-edit').INTERNAL;
  const format = 'xlsx';
  const plan = planOfficeLiteralEdits({ input, format, requestText });
  assert.equal(plan.status, 'complete');
  const run = await executeOfficeLiteralEdits({ input, format, plan, sourceFile: { originalName: 'Prueba.xlsx' } });
  const validation = await validateEditedBuffer(run.buffer, format, [], { beforeBuffer: input, operations: run.operations });
  assert.equal(validation.passed, true);
  return run;
}

test('chat invalidates reachable results, preserves restricted XML and reports pending status across two downloads', { timeout: 120000 }, async t => {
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
  const originals = new Map();
  async function turn(input, key, prompt) {
    // Fresh uploads exercise the deterministic editor. Following the latest
    // artifact without reattaching it has a separate model-based contract.
    const id = await h.upload(input, key + '.xlsx', mime);
    originals.set(id, input);
    const send = () => h.edit(prompt, [id], key, {
      provider: 'QA-offline-provider', model: 'QA-offline-model',
    }).then(frames).then(events => events.at(-1));
    const result = await send();
    const counts = { ...h.counts };
    const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
    const record = await receipt.json();
    assert.equal(record.replayed, true);
    for (const replay of [record, await send()]) {
      assert.deepEqual(replay.files, result.files);
      assert.equal(replay.content, result.content);
    }
    assert.deepEqual(h.counts, counts);
    return result;
  }
  async function download(result) {
    assert.equal(result.ok, true, result.content);
    assert.equal(result.files.length, 1);
    const attachment = await h.api(result.files[0].downloadUrl);
    assert.equal(attachment.status, 200);
    return Buffer.from(await attachment.arrayBuffer());
  }

  const original = await workbook();
  const prompt = 'En la hoja «Ventas Perú», cambia la celda B2 a 500 y la celda C2 a 700';
  const first = await turn(original, 'calculation-1', prompt);
  const copy = await download(first);
  assert.match(first.content, /recálculo pendiente.*modo manual.*valores anteriores/i);
  assert.doesNotMatch(first.content, /Reservada|Sellada|Solo interna/);
  assert.deepEqual(first.files[0].validation.recalculation, {
    pending: true, manual: true, alreadyPending: false, cleared: 6, retained: 4, uncertain: false,
  });
  const source = new PizZip(original); const output = new PizZip(copy);
  preserved(original, copy, [book, part(1), part(2)]);
  assert.equal(xml(output, book), xml(source, book).replace('calcCompleted="1" fullCalcOnLoad="0" forceFullCalc="0"',
    'calcCompleted="0" fullCalcOnLoad="1" forceFullCalc="1"'));
  const cell = (zip, ref) => xml(zip, part(1)).match(new RegExp('<c\\b[^>]*r="' + ref + '"[^>]*>[\\s\\S]*?</c>'))[0];
  for (const ref of ['D2', 'E2', 'F2']) {
    const originalCell = cell(source, ref);
    assert.match(originalCell, /<v>\d+<\/v>/);
    assert.equal(cell(output, ref), originalCell.replace(/<v>\d+<\/v>/, ''), ref);
  }
  for (const ref of ['D3', 'D4', 'E3', 'H2']) assert.equal(cell(output, ref), cell(source, ref), ref);
  assert.equal(xml(output, part(2)), xml(source, part(2)).replace(/<v>(601|600|100)<\/v>/g, ''));
  const firstRead = new ExcelJS.Workbook(); await firstRead.xlsx.load(copy);
  assert.equal(firstRead.getWorksheet(1).getCell('B2').value, 500);
  assert.equal(firstRead.getWorksheet(1).getCell('C2').value, 700);
  assert.deepEqual(firstRead.getWorksheet(1).getCell('D2').value, { formula: 'SUM($B2:C$2)' });

  const second = await turn(copy, 'calculation-2', 'En la hoja «Ventas Perú», cambia la celda B3 a 550');
  const latest = await download(second);
  assert.match(second.content, /recálculo pendiente.*modo manual.*valores anteriores/i);
  assert.deepEqual(second.files[0].validation.recalculation, {
    pending: true, manual: true, alreadyPending: true, cleared: 2, retained: 0, uncertain: false,
  });
  preserved(copy, latest, [part(1), part(2)]);
  const revised = new PizZip(latest);
  assert.equal(cell(revised, 'D2'), cell(output, 'D2'));
  assert.equal(cell(revised, 'D3'), cell(output, 'D3').replace('<v>320</v>', ''));
  assert.equal(xml(revised, part(2)), xml(output, part(2)).replace('<v>320</v>', ''));
  assert.equal(cell(revised, 'B2'), cell(output, 'B2'));
  assert.match(cell(revised, 'B3'), /<v>550<\/v>/);
  assert.deepEqual(await download(first), copy, 'the first delivery is immutable');

  // openpyxl emits a package-absolute Target before Id. Its formula
  // placeholders are empty, not cached zeroes or values to delete.
  const native = new PizZip(original);
  const rels = 'xl/_rels/workbook.xml.rels';
  const reordered = xml(native, rels).replace(/<Relationship\b[^>]*\/>/g, tag => {
    const target = tag.match(/\sTarget="(worksheets\/sheet\d+\.xml)"/)?.[1];
    if (!target) return tag;
    return tag.replace(/\sTarget="[^"]+"/, '').replace('<Relationship ', '<Relationship Target="/xl/' + target + '" ');
  });
  assert.match(reordered, /Target="\/xl\/worksheets\/sheet1.xml"[^>]+Id="/);
  native.file(rels, reordered);
  for (const name of [part(1), part(2)]) native.file(name, xml(native, name).replace('<v>320</v>', '<v></v>'));
  const generated = native.generate({ type: 'nodebuffer' });
  const third = await turn(generated, 'target-order', 'En la hoja «Ventas Perú», cambia la celda B3 a 150');
  const changed = await download(third);
  assert.equal(third.files[0].validation.recalculation.cleared, 0);
  preserved(generated, changed, [book, part(1)]);
  assert.match(cell(new PizZip(changed), 'B3'), /<v>150<\/v>/);
  assert.equal(cell(new PizZip(changed), 'D3'), cell(native, 'D3'));

  for (const [i, name] of ['Sellada', 'Reservada'].entries()) {
    const noEdit = await turn(original, 'blocked-sheet-' + i, 'En la hoja «' + name + '», cambia la celda B1 a 7');
    assert.equal(noEdit.ok, false);
    assert.equal(noEdit.code, 'NEEDS_INPUT');
    assert.deepEqual(noEdit.files, []);
  }
  assert.equal(calls, 0);
  for (const [id, bytes] of originals) assert.ok(fs.readFileSync(h.filesDb.files.get(id).path).equals(bytes));
});

test('an external or ambiguous sheet relationship never resolves to a different local worksheet', async () => {
  const adapter = require('../src/services/document-editing/xlsx-adapter');
  const zip = new PizZip(await workbook());
  const rels = 'xl/_rels/workbook.xml.rels';
  const before = xml(zip, rels);
  const tag = before.match(/<Relationship\b[^>]*Target="worksheets\/sheet1.xml"[^>]*\/>/)[0];
  const id = tag.match(/\sId="([^"]+)"/)[1];
  function edit(replacement) {
    zip.file(rels, before.replace(tag, replacement));
    adapter.setCellValue({ buffer: zip.generate({ type: 'nodebuffer' }), sheet: 'Ventas Perú', cellRef: 'B2', value: '75' });
  }
  assert.throws(() => edit(tag.replace('<Relationship ', '<Relationship TargetMode="External" ')), /leer la hoja/);
  assert.throws(() => edit(tag + '<Relationship Target="/xl/worksheets/sheet2.xml" Id="' + id + '"/>'), /ambiguo/);
});

test('protected sheets and concealed values cannot be altered by an otherwise valid edit', async () => {
  const input = await workbook();
  for (const prompt of [
    'En la hoja «Sellada», aplica formato de moneda al rango A1:B1',
    'En la hoja «Ventas Perú», cambia la celda B2 a 8 y la celda H2 a 7',
    'En la hoja «Ventas Perú», cambia la celda D4 a 8',
  ]) await assert.rejects(local(input, prompt), { code: 'XLSX_RECALC_UNSAFE' });
});

test('independent values and format-only changes do not invalidate unrelated cells or metadata', async () => {
  const input = await workbook();
  for (const request of ['cambia la celda G2 a 75', 'aplica formato de moneda al rango C2:C3']) {
    const run = await local(input, 'En la hoja «Ventas Perú», ' + request);
    assert.equal(run.recalculation, null);
    preserved(input, run.buffer, [part(1), ...(request.startsWith('aplica') ? ['xl/styles.xml'] : [])]);
    const before = xml(new PizZip(input), part(1));
    const after = xml(new PizZip(run.buffer), part(1));
    assert.equal(after.match(/<f>.*?<\/f><v>.*?<\/v>/g).join(''), before.match(/<f>.*?<\/f><v>.*?<\/v>/g).join(''));
  }
});

test('text replacement and a missing calcPr are covered without touching uncertain or independent formulas', async () => {
  const input = await workbook({ manual: false, ambiguous: true });
  const run = await local(input, 'En la hoja «Ventas Perú», reemplaza "Inicial" por "Cerrado"');
  assert.deepEqual(run.recalculation, {
    pending: true, manual: false, alreadyPending: false, cleared: 1, retained: 0, uncertain: true,
  });
  preserved(input, run.buffer, [book, part(1)]);
  const zip = new PizZip(run.buffer);
  assert.match(xml(zip, book), /<calcPr fullCalcOnLoad="1" forceFullCalc="1" calcCompleted="0"\/>/);
  assert.doesNotMatch(xml(zip, book), /calcMode/);
  assert.match(xml(zip, part(1)), /<f>LEN\(A2\)<\/f><\/c>/);
  assert.match(xml(zip, part(1)), /<f>B3\+C3<\/f><v>320<\/v>/);
});
