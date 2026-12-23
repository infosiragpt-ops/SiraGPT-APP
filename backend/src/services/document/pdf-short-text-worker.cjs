'use strict';

// Keep PDF parsing off the request thread. This worker reads a bounded local
// file, receives no application environment and returns only page numbers.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const { PDFName } = require('pdf-lib');
const { reviewInput } = require('../document-editing/pdf-review-input');

function readInput(filename) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 8 || stat.size > 2 * 1024 * 1024) return null;
    const bytes = Buffer.alloc(stat.size);
    return fs.readSync(fd, bytes, 0, stat.size, 0) === stat.size ? bytes : null;
  } finally { fs.closeSync(fd); }
}

const normalize = text => text.normalize('NFC').replace(/\s+/gu, ' ').trim();

function drawnTextOnly({ fnArray, argsArray }, OPS, expected) {
  const allowed = new Set([
    OPS.save, OPS.restore, OPS.transform, OPS.beginText, OPS.endText, OPS.dependency, OPS.setFont,
    OPS.setLeading, OPS.setTextMatrix, OPS.moveText, OPS.nextLine, OPS.showText, OPS.setFillRGBColor,
  ]);
  if (fnArray.length > 300) return false;
  let text = '';
  for (const [index, op] of fnArray.entries()) {
    if (!allowed.has(op)) return false;
    if (op === OPS.setFillRGBColor) {
      const color = argsArray[index][0];
      if (!/^#[0-9a-f]{6}$/i.test(color) || [1, 3, 5].some(i => parseInt(color.slice(i, i + 2), 16) > 180)) return false;
    }
    if (op === OPS.showText) {
      for (const glyph of argsArray[index][0]) {
        if (typeof glyph === 'number') continue;
        if (!glyph?.isInFont || !glyph.unicode || glyph.accent) return false;
        text += glyph.unicode;
      }
    }
  }
  return normalize(text) === normalize(expected);
}

async function prove({ filename, total, candidates }) {
  const bytes = readInput(filename);
  if (!bytes) return [];
  const original = await reviewInput(bytes);
  if (original.getPageCount() !== total) return [];
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0, isEvalSupported: false,
    disableFontFace: true, useSystemFonts: true, stopAtErrors: true, maxImageSize: 1, useWasm: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages !== total) return [];
    const passed = [];
    for (const { page, text } of candidates) {
      const source = original.getPage(page - 1);
      const objects = source.node.Resources()?.lookup(PDFName.of('XObject'));
      if (source.node.Annots()?.size() || objects?.keys().length) continue;
      const reader = await pdf.getPage(page);
      try {
        if ((await reader.getAnnotations()).length || !drawnTextOnly(await reader.getOperatorList(), OPS, text)) continue;
        const [left, bottom, right, top] = reader.view;
        const words = (await reader.getTextContent()).items.filter(item => item.str?.trim());
        const visible = words.every(({ width, height, transform: [a, b, c, d, x, y] }) =>
          a > 0 && b === 0 && c === 0 && d > 0 && width > 0 && height >= 5 &&
          x >= left && x + width <= right && y - height * .2 >= bottom && y + height <= top);
        if (visible && normalize(words.map(item => item.str).join(' ')) === normalize(text)) passed.push(page);
      } catch { /* An unsupported page keeps the original OCR decision. */ }
      finally { reader.cleanup(); }
    }
    return passed;
  } finally { await task.destroy(); }
}

if (parentPort) prove(workerData).then(
  pages => parentPort.postMessage(pages),
  () => parentPort.postMessage([]),
);
