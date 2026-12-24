'use strict';

const { isDeepStrictEqual } = require('node:util');
const { PDFName, PDFHexString, degrees } = require('pdf-lib');
const { inspectPdf } = require('../doc-agent/pdf-output-validation');
const { selectMatches } = require('../../modules/doc-sandbox/shared/pdf-selection');
const { wordPages, wordRect } = require('./pdf-words');
const { makeHighlight } = require('./pdf-highlight-appearance');
const { reviewInput } = require('./pdf-review-input');

const ink = { amber: [1, .82, 0], mint: [.17, .85, .51], blue: [.18, .64, 1] };
const options = { withText: true, geometry: true, highlights: true };
const save = { updateFieldAppearances: false, addDefaultPage: false };

function ensure(condition, code = 'pdf_highlight_unverified') {
  if (!condition) throw new Error(code);
}

// Poppler reports words in rotated display space. Use a separate unrotated
// parser input so all three readers share the original native coordinates.
async function upright(buffer, document) {
  if (!document.getPages().some(page => page.getRotation().angle)) return buffer;
  const scratch = await reviewInput(buffer);
  for (const page of scratch.getPages()) page.setRotation(degrees(0));
  return Buffer.from(await scratch.save(save));
}

function overlaps(a, b) {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

async function highlightPdf(buffer, request) {
  ensure(request?.kind === 'pdf_highlight' && Object.hasOwn(ink, request.color));
  const doc = await reviewInput(buffer);
  const before = await inspectPdf(buffer, options);
  ensure(before.length === doc.getPageCount());
  const matches = selectMatches(before, request.needle, request.scope);
  ensure(matches?.length && matches.length <= 100, 'pdf_highlight_target');
  const positions = await wordPages(await upright(buffer, doc));
  ensure(positions.length === before.length, 'pdf_positions_invalid');
  const byPage = new Map();
  for (const match of matches) {
    const original = before[match.page];
    const page = doc.getPage(match.page);
    ensure(original.ref === page.ref.objectNumber && original.generation === page.ref.generationNumber);
    const rect = wordRect(positions[match.page], original, match);
    ensure(rect, 'pdf_positions_invalid');
    if (!byPage.has(match.page)) byPage.set(match.page, []);
    const marks = byPage.get(match.page);
    ensure(!marks.some(other => overlaps(rect, other)) &&
      !original.annotations.some(other => overlaps(rect, other.rect)), 'pdf_highlight_overlap');
    marks.push(rect);
  }
  for (const [index, rects] of byPage) {
    const page = doc.getPage(index);
    const entries = doc.context.obj(page.node.Annots()?.asArray() || []);
    for (const rect of rects) {
      entries.push(makeHighlight(doc.context, page.ref, rect, ink[request.color], PDFHexString.fromText(request.comment)));
    }
    page.node.set(PDFName.of('Annots'), entries);
  }
  return { buffer: Buffer.from(await doc.save(save)), before, byPage, count: matches.length };
}


function close(a, b, tolerance) {
  return a.length === b.length && a.every((n, i) => Math.abs(b[i] - n) <= tolerance);
}

async function verifyHighlight(originalBuffer, editedBuffer, request) {
  try {
    ensure(Buffer.isBuffer(editedBuffer) && request?.kind === 'pdf_highlight');
    // This operation is deterministic. Reconstructing from the uploaded bytes
    // rejects unrequested page, stream, attachment or annotation changes,
    // including an invisible appearance that only claims the correct bounds.
    const expected = await highlightPdf(originalBuffer, request);
    ensure(editedBuffer.equals(expected.buffer));
    const after = await inspectPdf(editedBuffer, options);
    ensure(after.length === expected.before.length);
    const rgb = ink[request.color].map(channel => Math.round(channel * 255));
    for (const [index, output] of after.entries()) {
      const { annotations: oldMarks, ...oldPage } = expected.before[index];
      const { annotations, ...newPage } = output;
      const rects = expected.byPage.get(index) || [];
      ensure(isDeepStrictEqual(oldPage, newPage) && annotations.length === oldMarks.length + rects.length);
      ensure(isDeepStrictEqual(oldMarks, annotations.slice(0, oldMarks.length)));
      for (const [slot, rect] of rects.entries()) {
        const mark = annotations[oldMarks.length + slot];
        const [l, b, r, t] = rect;
        ensure(mark.appearance && mark.flags === 4 && mark.opacity === .45 && mark.comment === request.comment &&
          close(mark.rect, rect, .1) && close(mark.points, [l, t, r, t, l, b, r, b], .1) && close(mark.color, rgb, 1));
      }
    }
    return { ok: true, reason: 'pdf_highlight_verified', count: expected.count };
  } catch {
    return { ok: false, reason: 'pdf_highlight_unverified' };
  }
}

async function highlightFlow(input, request) {
  try {
    const { buffer, count, byPage } = await highlightPdf(input, request);
    const pages = Array.from(byPage.keys(), index => index + 1);
    return {
      buffer, operation: { kind: 'pdf_highlight', count, pages },
      steps: [{ kind: 'pdf_highlight', label: 'Resaltado de PDF' }], suffix: 'resaltado', titleSuffix: 'resaltado',
      summary: 'resalté ' + (count === 1 ? 'una aparición' : count + ' apariciones') +
        (pages.length === 1 ? ' en la página ' : ' en las páginas ') + pages.join(', ') +
        (request.comment ? ' con el comentario solicitado' : ''),
    };
  } catch (error) {
    const messages = {
      pdf_highlight_target: 'Comprueba la frase exacta, la página y el número de aparición. Si quieres marcar todas las coincidencias, indícalo expresamente.',
      pdf_highlight_overlap: 'La frase ya tiene un resaltado o se superpone con otra marca. Revisa el archivo en Editar copia.',
      pdf_review_protected: 'Usa un PDF de hasta 8 MB y 150 páginas, sin firma, cifrado ni formularios activos.',
    };
    return { clarification: true, message: messages[error.message] || 'No pude confirmar la posición exacta de la frase. Usa Editar copia para resaltar el área sobre la página.' };
  }
}

module.exports = { highlightPdf, verifyHighlight, highlightFlow };
