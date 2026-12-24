'use strict';

const fs = require('node:fs');
const { once } = require('node:events');
const PDFDocument = require('pdfkit');
const { sourceBody } = require('./source-blocks');

// PDFKit's standard Latin fonts silently truncate code points. Use the
// local fonts shipped in the backend image and embed only the used glyphs.
// The candidate paths and font names below are constants, never user input.
const fontRoots = [
  '/usr/share/fonts/truetype/dejavu', '/usr/share/fonts/dejavu',
  '/usr/share/fonts/TTF', '/usr/share/fonts/ttf-dejavu',
];
const notoRoots = ['/usr/share/fonts/truetype/noto', '/usr/share/fonts/noto', '/usr/share/fonts/opentype/noto'];

function findFont(name, roots) {
  return roots.map(dir => dir + '/' + name).find(file => fs.existsSync(file));
}

function fontSelector() {
  const fonts = {
    normal: findFont('DejaVuSans.ttf', fontRoots) || findFont('NotoSans-Regular.ttf', notoRoots) || 'Helvetica',
    bold: findFont('DejaVuSans-Bold.ttf', fontRoots) || findFont('NotoSans-Bold.ttf', notoRoots) || 'Helvetica-Bold',
    mono: findFont('DejaVuSansMono.ttf', fontRoots) || findFont('NotoSansMono-Regular.ttf', notoRoots) || 'Courier',
  };
  const cjk = findFont('NotoSansCJK-Regular.ttc', notoRoots);
  const indic = findFont('NotoSansDevanagari-Regular.ttf', notoRoots);
  return (doc, body, variant = 'normal') => {
    if (cjk && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(body)) {
      const language = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(body) ? 'jp'
        : /\p{Script=Hangul}/u.test(body) ? 'kr' : 'sc';
      return doc.font(cjk, 'NotoSansCJK' + language + '-Regular');
    }
    if (indic && /\p{Script=Devanagari}/u.test(body)) return doc.font(indic);
    return doc.font(fonts[variant]);
  };
}

function pdfBlocks(plan) {
  const blocks = [];
  if (plan.draft) blocks.push({ type: 'label', text: 'Plantilla para completar' });
  blocks.push({ type: 'title', text: plan.title });
  if (plan.referenceFiles?.length) {
    blocks.push({ type: 'heading', text: 'Material de referencia incorporado' });
    for (const ref of plan.referenceBriefs.slice(0, 5)) {
      blocks.push({ type: 'paragraph', text: ref.name + ': ' + (ref.excerpt || 'Sin texto extraído disponible.') });
    }
  }
  if (plan.sourceContent) {
    if (plan.referenceFiles?.length) blocks.push({ type: 'heading', text: 'Contenido' });
    return blocks.concat(sourceBody(plan));
  }
  for (const [i, section] of plan.sections.entries()) {
    blocks.push({ type: 'heading', text: (i + 1) + '. ' + section, newPage: i === 4 });
    const block = plan.blocks?.[i];
    if (!block || block._error || !block.paragraph?.trim()) continue;
    blocks.push({ type: 'paragraph', text: block.paragraph.trim() });
    for (const bullet of block.bullets || []) {
      const text = String(bullet || '').trim();
      if (text) blocks.push({ type: 'bullet', text });
    }
    if (block.table) blocks.push({ type: 'table', ...block.table });
    const notes = typeof block.notes === 'string' ? block.notes.trim() : '';
    if (notes && !/no respond.* en este intento/i.test(notes)) blocks.push({ type: 'note', text: notes });
  }
  return blocks;
}

function blockText(block) {
  return block.type === 'bullet' ? '• ' + block.text : block.text;
}

function labelledRow(table, index) {
  const fields = table.rows[index].map((cell, at) => table.headers[at] + ' · ' + String(cell));
  return ['Fila ' + (index + 1), ...fields];
}

// PDF text extraction inserts, drops and reflows whitespace. Compare all
// other characters, including digits and punctuation, in reading order.
// This does not certify exact spacing, glyph placement or table geometry.
function matchesPdfText(plan, extracted) {
  const compact = text => String(text).normalize('NFC').replace(/\s+/gu, '');
  // Both parsers delimit pages with two newlines here. A repeated header
  // is valid at a page boundary in a table, never in the middle of a row.
  const pages = String(extracted).split(/\n\n/).map(compact);
  const text = pages.join('');
  const starts = new Set();
  let offset = 0;
  for (const page of pages) {
    starts.add(offset);
    offset += page.length;
  }
  let position = 0;
  const consume = part => {
    const expected = compact(part);
    if (!text.startsWith(expected, position)) return false;
    position += expected.length;
    return true;
  };
  for (const block of pdfBlocks(plan)) {
    if (block.type !== 'table') {
      if (!consume(blockText(block))) return false;
      continue;
    }
    const start = position;
    if (block.headers.every(consume) && block.rows.every((row, index) => {
      // A run of empty cells has no extracted characters. It may finish
      // at the boundary immediately before the following section.
      if (index && starts.delete(position)) {
        const repeated = consume(block.headers.join(''));
        if (!repeated && row.some(cell => compact(cell))) return false;
      }
      return row.every(consume);
    })) continue;
    // Wide or tall grids use labelled lines instead of tiny columns.
    position = start;
    if (!block.rows.every((_, i) => labelledRow(block, i).every(consume))) return false;
  }
  return position > 0 && position === text.length;
}

function drawTable(doc, font, table) {
  const rows = [table.headers, ...table.rows];
  const width = (doc.page.width - doc.page.margins.left - doc.page.margins.right) / table.headers.length;
  const text = rows.map(row => row.join(' ')).join(' ');
  font(doc, text).fontSize(10).fillColor('#1e293b');
  const heights = width < 64 ? [] : rows.map(row => 13 + Math.ceil(Math.max(
    ...row.map(cell => doc.heightOfString(String(cell), { width: width - 14 })),
  )));
  if (!heights.length || heights.some(height => height > 248)) {
    for (let index = 0; index < table.rows.length; index++) {
      const [label, ...fields] = labelledRow(table, index);
      font(doc, label, 'bold').text(label);
      for (const field of fields) font(doc, field).text(field);
      doc.moveDown(.5);
    }
    return;
  }
  // Keep the header and at least one data row together. PDFKit otherwise
  // continues the grid without any column labels on subsequent pages.
  let next = 1;
  const bottom = doc.page.height - doc.page.margins.bottom - 2;
  const total = heights.reduce((sum, height) => sum + height, 0);
  if (doc.y + total > bottom && total <= bottom - doc.page.margins.top) doc.addPage();
  while (next < rows.length) {
    if (doc.y + heights[0] + heights[next] > bottom) doc.addPage();
    const first = next;
    let end = doc.y + heights[0];
    do { end += heights[next++]; } while (next < rows.length && end + heights[next] <= bottom);
    doc.table({
      data: [rows[0], ...rows.slice(first, next)].map(row => row.map(String)),
      defaultStyle: { padding: 6, border: .5, borderColor: '#cfdae9', textColor: '#1e293b' },
      rowStyles: i => ({
        height: heights[i === 0 ? 0 : first + i - 1],
        backgroundColor: i === 0 ? '#e1edff' : i % 2 ? '#ffffff' : '#f4f7fb',
      }),
    });
    doc.x = doc.page.margins.left;
    if (next < rows.length) doc.addPage();
  }
}

function drawBlock(doc, font, block) {
  if (block.type === 'table') return drawTable(doc, font, block);
  const text = blockText(block);
  if (block.newPage || (block.type === 'heading' && doc.y > doc.page.height - doc.page.margins.bottom - 72)) doc.addPage();
  switch (block.type) {
    case 'label':
      font(doc, text, 'bold').fontSize(11).fillColor('#1454bd').text(text);
      break;
    case 'title':
      font(doc, text, 'bold').fontSize(24).fillColor('#0f172a').text(text, { lineGap: 4 });
      break;
    case 'heading':
      font(doc, text, 'bold').fontSize(block.level >= 3 ? 13 : 15).fillColor('#111827').text(text, { lineGap: 2 });
      break;
    case 'code':
      font(doc, text, 'mono').fontSize(9.5).fillColor('#243448').text(text, { lineGap: 2 });
      break;
    case 'note':
      font(doc, text).fontSize(9.5).fillColor('#475569').text(text, { lineGap: 3, oblique: true });
      break;
    default:
      font(doc, text).fontSize(10.5).fillColor('#374151').text(text, { lineGap: 4 });
  }
}

async function buildPdf(plan, outputPath) {
  const doc = new PDFDocument({
    size: 'A4', margin: 54, font: null,
    info: { Title: plan.title, Author: 'siraGPT Document Pipeline' },
  });
  const font = fontSelector();
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  for (const block of pdfBlocks(plan)) {
    drawBlock(doc, font, block);
    doc.moveDown(block.type === 'title' ? .8 : .5);
  }
  const done = once(doc, 'end');
  doc.end();
  await done;
  const buffer = Buffer.concat(chunks);
  await fs.promises.writeFile(outputPath, buffer);
  return buffer;
}

async function verifyPdfText(plan, buffer, text) {
  if (matchesPdfText(plan, text)) return true;
  // pdf-parse 1.x can turn characters beyond the BMP into private-use
  // characters. Only retry when such a code point is actually expected.
  // The second parser still has to match the complete original in order.
  if (!pdfBlocks(plan).some(block => /[\u{10000}-\u{10ffff}]/u.test(
    block.type === 'table' ? [block.headers, ...block.rows].join(' ') : blockText(block),
  ))) return false;
  const { inspectPdf } = require('../doc-agent/pdf-output-validation');
  const pages = await inspectPdf(buffer, { withText: true });
  const readback = pages.map(p => p.items.map(item => item.text).join('')).join('\n\n');
  return matchesPdfText(plan, readback);
}

module.exports = { buildPdf, matchesPdfText, verifyPdfText };
