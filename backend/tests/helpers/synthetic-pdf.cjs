'use strict';

const { PDFDocument, StandardFonts, degrees, PDFName, PDFDict, PDFHexString, PDFArray } = require('pdf-lib');
const assert = require('node:assert/strict');

const prompt = 'Resalta en azul la segunda aparición de «Meta de ventas» en la página 2 del PDF con el comentario «Revisión de julio».';

async function documentPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const cover = doc.addPage([450, 610]);
  cover.drawText('Meta de ventas', { font, x: 90, y: 370, size: 18 });
  const page = doc.addPage([450, 610]);
  page.setCropBox(15, 25, 430, 570);
  page.setRotation(degrees(90));
  page.drawText('Meta de ventas / Meta de ventas', { font, x: 46, y: 352, size: 18 });
  return Buffer.from(await doc.save());
}

async function assertMarked(bytes) {
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 2);
  assert.equal(doc.getPage(0).node.Annots()?.size() || 0, 0);
  const selected = doc.getPage(1);
  assert.equal(selected.getRotation().angle, 90);
  const annotations = selected.node.Annots();
  assert.equal(annotations.size(), 1);
  const mark = annotations.lookup(0, PDFDict);
  assert.equal(mark.lookup(PDFName.of('Contents'), PDFHexString).decodeText(), 'Revisión de julio');
  assert.equal(mark.lookup(PDFName.of('Subtype')), PDFName.of('Highlight'));
  assert.deepEqual(mark.lookup(PDFName.of('C'), PDFArray).asArray().map(Number), [.18, .64, 1]);
  const [left, bottom, right, top] = mark.lookup(PDFName.of('Rect'), PDFArray).asArray().map(Number);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const start = 46 + font.widthOfTextAtSize('Meta de ventas / ', 18);
  assert.ok(Math.abs(left - start) < 1 && Math.abs(right - start - font.widthOfTextAtSize('Meta de ventas', 18)) < 1);
  assert.ok(top > 361 && bottom < 352);
}

module.exports = { prompt, documentPdf, assertMarked };
