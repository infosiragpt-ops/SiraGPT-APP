'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const PizZip = require('pizzip');
const { readXlsxBuffer, readXlsxFile } = require('../src/services/xlsx-safe-workbook');
const { renderPreview } = require('../src/services/doc-preview');
const { wordHttpApp, frames } = require('./helpers/word-http-app');

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const drawing = 'xl/drawings/drawing1.xml';
const media = 'xl/media/image1.png';
const sheet = 'xl/worksheets/sheet2.xml';
const drawingLinks = 'xl/drawings/_rels/drawing1.xml.rels';
const sheetLinks = 'xl/worksheets/_rels/sheet2.xml.rels';
const prompt = 'En la hoja «Ventas Perú», cambia la celda A2 a «Revisión & cierre»';
const available = spawnSync('python3', ['-I', '-B', '-c', 'import openpyxl,PIL']).status === 0;
if (process.env.CI) assert.ok(available, 'XLSX drawing tests require openpyxl and Pillow');

function python(code, input) {
  const result = spawnSync('python3', ['-I', '-B', '-c', code], { input, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

function fixture() {
  const bytes = python(`from io import BytesIO
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from PIL import Image as Picture
import sys
book=Workbook()
book.active.title='Archivo'
book.active.append(['Mantener', 32])
tab=book.create_sheet('Ventas Perú')
tab.append(['Estado','Cantidad','Importe','Total'])
tab.append(['Pendiente',2,5,'=B2*C2'])
tab['D2'].number_format='#,##0.00'
image=BytesIO()
Picture.new('RGB',(48,24),'teal').save(image,format='PNG')
image.seek(0)
tab.add_image(Image(image),'A5')
book.save(sys.stdout.buffer)`);
  assert.match(new PizZip(bytes).file(drawing).asText(), /<wsDr xmlns="[^"]+spreadsheetDrawing"/);
  return bytes;
}

function alter(input, part, before, after) {
  const zip = new PizZip(input);
  const text = zip.file(part).asText();
  const changed = text.replace(before, after);
  assert.notEqual(changed, text);
  zip.file(part, changed);
  return zip.generate({ type: 'nodebuffer' });
}

async function inspect(bytes, value) {
  const book = await readXlsxBuffer(bytes);
  const tab = book.getWorksheet('Ventas Perú');
  assert.equal(tab.getCell('A2').value, value);
  assert.equal(tab.getCell('D2').formula, 'B2*C2');
  assert.equal(tab.getCell('D2').result, undefined, 'reading does not evaluate the formula');
  assert.equal(tab.getCell('D2').numFmt, '#,##0.00');
  const [image] = tab.getImages();
  assert.equal(image.range.tl.nativeRow, 4);
  assert.ok(book.getImage(image.imageId).buffer.equals(new PizZip(bytes).file(media).asNodeBuffer()));
  const preview = await renderPreview('xlsx', bytes.toString('base64'));
  assert.match(preview.html, /Ventas Perú/);
  assert.ok(preview.html.includes('<td>' + value.replace('&', '&amp;') + '</td>'));
}

test('chat edits and previews an openpyxl drawing workbook without rewriting any drawing, relationship or image',
  { skip: !available, timeout: 60000 }, async t => {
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
    t.mock.method(require('../src/services/office-image-extractor'), 'extractImageAppendix', async () => '');
    const intelligence = require('../src/services/document-intelligence');
    // No asynchronous OCR or database indexing. Exercise the actual text
    // extraction, and the independent disk-based fallback for missing text.
    t.mock.method(intelligence, 'analyzeFile', async () => null);
    async function turn(input, key) {
      const id = await h.upload(input, key + '.xlsx', mime);
      if (key === 'drawing') {
        const uploaded = h.filesDb.files.get(id);
        assert.match(uploaded.extractedText, /Ventas Perú/);
        assert.match(uploaded.extractedText, /Pendiente\t2\t5/);
        const tables = await intelligence.buildTables(uploaded, '');
        assert.equal(tables.length, 2);
        assert.equal(tables[1].sheetName, 'Ventas Perú');
        assert.equal(tables[1].preview[0].Estado, 'Pendiente');
      }
      const result = (await frames(await h.edit(prompt, [id], key, {
        provider: 'QA-offline-provider', model: 'QA-offline-model',
      }))).at(-1);
      assert.ok(fs.readFileSync(h.filesDb.files.get(id).path).equals(input));
      assert.equal(calls, 0);
      return result;
    }

    const input = fixture();
    await inspect(input, 'Pendiente');
    const done = await turn(input, 'drawing');
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const response = await h.api(done.files[0].downloadUrl);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    await inspect(bytes, 'Revisión & cierre');
    const before = new PizZip(input); const after = new PizZip(bytes);
    const parts = zip => Object.keys(zip.files).filter(name => !zip.files[name].dir).sort();
    assert.deepEqual(parts(after), parts(before));
    for (const part of parts(before)) {
      if (part !== sheet) assert.ok(before.file(part).asNodeBuffer().equals(after.file(part).asNodeBuffer()), part);
    }
    python(`from openpyxl import load_workbook
from io import BytesIO
import sys
book=load_workbook(BytesIO(sys.stdin.buffer.read()))
tab=book['Ventas Perú']
assert tab['A2'].value=='Revisión & cierre' and book['Archivo']['B1'].value==32
assert tab['D2'].value=='=B2*C2' and tab['D2'].number_format=='#,##0.00'
assert len(tab._images)==1 and tab._images[0].anchor._from.row==4`, bytes);

    for (const [i, damaged] of [
      alter(input, drawing, '</wsDr>', ''),
      alter(input, drawing, 'spreadsheetDrawing"', 'chart"'),
      alter(input, drawing, '<wsDr ', '<wsDr xmlns:xdr="urn:wrong" '),
      alter(input, drawingLinks, '</Relationships>', ''),
      alter(input, drawingLinks, 'image1.png', 'missing.png'),
      alter(input, sheetLinks, '</Relationships>', ''),
      alter(input, sheet, '</worksheet>', ''),
    ].entries()) {
      await assert.rejects(readXlsxBuffer(damaged), { code: 'XLSX_DRAWING_UNSAFE' });
      const failure = await turn(damaged, 'invalid-drawing-' + i);
      assert.equal(failure.ok, false);
      assert.equal(failure.code, 'NEEDS_INPUT');
      assert.deepEqual(failure.files, []);
    }
  });

test('ExcelJS drawings with prefixed identifiers and relative image links still load',
  { skip: !available }, async () => {
    const book = new (require('exceljs').Workbook)();
    const tab = book.addWorksheet('Vista');
    tab.getCell('A1').value = 'Sin cambios';
    const buffer = new PizZip(fixture()).file(media).asNodeBuffer();
    const id = book.addImage({ buffer, extension: 'png' });
    tab.addImage(id, 'B2:C3');
    const input = Buffer.from(await book.xlsx.writeBuffer());
    const zip = new PizZip(input);
    assert.match(zip.file(drawing).asText(), /<xdr:wsDr/);
    assert.ok(zip.file(drawingLinks).asText().includes('../media/image1.png'));
    const restored = await readXlsxBuffer(input);
    const sheet = restored.getWorksheet('Vista');
    assert.equal(sheet.getCell('A1').value, 'Sin cambios');
    assert.equal(sheet.getImages().length, 1);
    assert.ok(restored.getImage(sheet.getImages()[0].imageId).buffer.equals(buffer));
    await assert.rejects(readXlsxBuffer(alter(input, drawing, 'r:embed="rId1"', 'r:embed="rId7"')),
      { code: 'XLSX_DRAWING_UNSAFE' });
  });

test('oversized workbooks are rejected before loading the file into memory', async t => {
  let read = false; let closed = false;
  t.mock.method(require('node:fs/promises'), 'open', async () => ({
    stat: async () => ({ size: Number.MAX_SAFE_INTEGER }),
    readFile: async () => { read = true; },
    close: async () => { closed = true; },
  }));
  await assert.rejects(readXlsxFile('Oversized.xlsx'), { code: 'XLSX_READ_LIMIT' });
  assert.ok(closed && !read);
});

test('a valid cell and a new digest cannot excuse a changed image', { skip: !available }, async () => {
  const { planOfficeLiteralEdits, executeOfficeLiteralEdits, validateEditedBuffer } =
    require('../src/services/source-preserving-document-edit').INTERNAL;
  const input = fixture();
  const format = 'xlsx';
  const plan = planOfficeLiteralEdits({ input, format, requestText: prompt });
  const run = await executeOfficeLiteralEdits({ input, format, plan, sourceFile: { originalName: 'Ventas.xlsx' } });
  const zip = new PizZip(run.buffer);
  const bytes = zip.file(media).asNodeBuffer();
  zip.file(media, Buffer.concat([bytes, Buffer.of(0)]));
  const changed = zip.generate({ type: 'nodebuffer' });
  const literalOutputSha256 = createHash('sha256').update(changed).digest('hex');
  const operations = run.operations.map(op => ({ ...op, literalOutputSha256 }));
  const result = await validateEditedBuffer(changed, format, [], { beforeBuffer: input, operations });
  assert.equal(result.passed, false);
  assert.equal(result.details.sourcePreservation.reason, 'unrequested_package_changes');
});
