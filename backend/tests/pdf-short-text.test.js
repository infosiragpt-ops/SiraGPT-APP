'use strict';

// Real digital PDFs, Poppler and PDF.js. No OCR data, vision or text providers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { PDFDocument, StandardFonts, PDFName, rgb } = require('pdf-lib');
const { tryPdftotext } = require('../src/services/document-extract-fastpath');
const { planTextLayerOcr } = require('../src/services/document/mixed-pdf');

const title = 'Meta de ventas';
const body = 'Resumen del trimestre para la ciudad de Tacna.';
async function fixture(t, kinds) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-title-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const kind of kinds) {
    const page = pdf.addPage([460, 650]);
    if (kind === 'empty') continue;
    if (kind === 'image' || kind === 'scan') {
      const png = await pdf.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
      page.drawImage(png, { x: 15, y: 26, width: 425, height: 482 });
    }
    if (kind === 'scan') continue;
    if (kind === 'graphics') page.drawRectangle({ x: 44, y: 105, width: 61, height: 76, color: rgb(.15, .2, .4) });
    if (kind === 'annotation') {
      const note = pdf.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [20, 20, 48, 48] });
      page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(note)]));
    }
    const text = ({ body, number: '12', image: 'Foto de archivo', graphics: 'Gráfico anual',
      white: 'Texto en blanco', annotation: 'Aviso de control' })[kind] || title;
    page.drawText(text, { font, x: 24, y: 550, size: 16, color: kind === 'white' ? rgb(1, 1, 1) : rgb(0, 0, 0) });
  }
  const file = path.join(dir, 'input.pdf');
  await fs.writeFile(file, await pdf.save());
  return file;
}

test('a short page drawn exclusively with verified text does not require OCR', async t => {
  const file = await fixture(t, ['title', 'body']);
  const result = await tryPdftotext(file);
  assert.equal(result.used, true);
  assert.equal(result.textLayer.kind, 'text');
  assert.deepEqual(result.textLayer.verifiedShortPages, [1]);
  assert.deepEqual(result.textLayer.ocrPages, []);
  assert.equal(result.textLayer.counts.short, 0);
  assert.match(result.text, /Meta de ventas[\s\S]*Tacna/);
});

test('a single short line under the old 20-character floor can be verified independently', async t => {
  const file = await fixture(t, ['title']);
  const result = await tryPdftotext(file);
  assert.equal(result.used, true);
  assert.deepEqual(result.textLayer.verifiedShortPages, [1]);
  assert.equal(result.pages[0].text.trim(), title);
});

test('an image with a title, vector drawing, blank, white text or note cannot be certified as text only', async t => {
  const file = await fixture(t, ['title', 'image', 'graphics', 'empty', 'white', 'annotation', 'number', 'body']);
  const { textLayer } = await tryPdftotext(file);
  assert.equal(textLayer.kind, 'mixed');
  assert.deepEqual(textLayer.verifiedShortPages, [1]);
  assert.deepEqual(textLayer.ocrPages, [2, 3, 4, 5, 6, 7]);
  assert.equal(textLayer.counts.short, 6);
  assert.equal(textLayer.reasons[2], 'short');
  assert.equal(textLayer.reasons[1], undefined);
});

test('a scanned appendix and a blank closing sheet keep their physical page numbers', async t => {
  const file = await fixture(t, ['body', 'scan', 'empty']);
  const result = await tryPdftotext(file);
  assert.equal(result.pageCount, 3);
  assert.equal(result.textLayer.kind, 'mixed');
  assert.deepEqual(result.textLayer.ocrPages, [2, 3]);
});

test('mismatched readers, page count, interrupted or absent input preserve the original OCR plan', async t => {
  const { verifyShortPages } = require('../src/services/document/pdf-short-text');
  const file = await fixture(t, ['title']);
  for (const [input, text, signal] of [
    [file, 'Otra cabecera'], [file, title, AbortSignal.abort()],
    [file + '-missing', title], [await fixture(t, ['title', 'body']), title],
  ]) {
    const pages = [{ page: 1, text }];
    const original = planTextLayerOcr(pages);
    const copy = structuredClone(original);
    assert.deepEqual(await verifyShortPages(input, pages, original, signal), copy);
    assert.deepEqual(original, copy);
  }
});

test('original upload bytes retain the short title instead of selecting an OCR provider', async t => {
  const file = await fixture(t, ['body']);
  await fs.writeFile(file, await require('./helpers/synthetic-pdf.cjs').documentPdf());
  const { textLayer, used } = await tryPdftotext(file);
  assert.equal(used, true);
  assert.equal(textLayer.kind, 'text');
  assert.deepEqual(textLayer.verifiedShortPages, [1]);
});

test('processor asks the offline OCR double for the image page only and merges the result in order', async t => {
  const reader = require('../src/services/fileProcessor');
  const engine = require('../src/services/ocr-engine');
  const calls = [];
  t.mock.method(engine, 'extractPdfPagesSubset', async (_file, pages) => {
    calls.push(pages);
    return { pages: [{ page: 2, text: 'Pie de foto recuperado' }], ocr: { pagesProcessed: 1 } };
  });
  t.mock.method(engine, 'extractFromPdfImages', async () => { throw new Error('Unexpected full OCR'); });
  const file = await fixture(t, ['title', 'image', 'body']);
  const { extractedText, ocr } = await reader.processPDF(file, { detailed: true });
  assert.deepEqual(calls, [[2]]);
  assert.match(extractedText, /Meta de ventas[\s\S]*Pie de foto recuperado[\s\S]*Tacna/);
  assert.equal(ocr.mixedOcr.scannedPages, 1);
  assert.equal(ocr.mixedOcr.ocrPagesWithText, 1);
});

test('mid-read cancellation leaves the source plan unchanged and large batches stay bounded', async t => {
  const { verifyShortPages } = require('../src/services/document/pdf-short-text');
  const file = await fixture(t, ['title']);
  const pages = [{ page: 1, text: title }];
  const plan = planTextLayerOcr(pages);
  const controller = new AbortController();
  const pending = verifyShortPages(file, pages, plan, controller.signal);
  controller.abort();
  assert.equal(await pending, plan);
  const many = Array.from({ length: 9 }, (_, index) => ({ page: index + 1, text: 'Cabecera ' + index }));
  const batch = planTextLayerOcr(many);
  assert.equal(await verifyShortPages(file, many, batch), batch);
});

test('unexpected short-page verification errors do not discard the mixed OCR plan', async t => {
  const proof = require('../src/services/document/pdf-short-text');
  t.mock.method(proof, 'verifyShortPages', async () => { throw new Error('fixture worker unavailable'); });
  const file = await fixture(t, ['title', 'scan', 'body']);
  const { textLayer } = await tryPdftotext(file);
  assert.equal(textLayer.kind, 'mixed');
  assert.deepEqual(textLayer.ocrPages, [1, 2]);
});
