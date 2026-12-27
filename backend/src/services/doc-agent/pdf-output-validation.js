'use strict';

// The document-agent loop accepts PDF outputs from the selected model. A
// filename and nonzero bytes are not evidence that the file opens or that a
// requested literal replacement was actually made. Use the PDF parser already
// shipped with the backend; keep this check independent of the model/sandbox.

const { readScope, selectMatches } = require('../../modules/doc-sandbox/shared/pdf-selection');
const { parseHighlightRequest } = require('../../modules/doc-sandbox/shared/pdf-highlight-intent');

let pdfJsPromise;

function quotedReplacementPairs(instruction) {
  const value = String.raw`(?:«([^«»]+)»|“([^“”]+)”|"([^"]+)"|'([^']+)')`;
  const pair = new RegExp(String.raw`${value}\s*(?:por|con|a|to|with|→|->|para\s+que\s+(?:diga|sea|quede\s+como))\s*${value}`, 'giu');
  return [...String(instruction || '').matchAll(pair)].map((match) => ({
    before: match.slice(1, 5).find(Boolean),
    after: match.slice(5, 9).find(Boolean),
  })).filter(({ before, after }) => before && after && before !== after);
}

// A simple unquoted instruction can still identify an exact replacement. Keep
// this intentionally narrow: ambiguous prose is not a safe source of a PDF
// text plan, and quoted pairs above remain authoritative when present.
function unquotedReplacementPairs(instruction) {
  const command = /\b(?:cambia|reemplaza|sustituye|change|replace)\s+(?:(?:solo|solamente|únicamente)\s+)?(?:(?:el|la)\s+(?:título|texto|frase|palabra|nombre|fecha)\s+(?:de\s+)?)?([^.;:\n]{2,100}?)\s+(?:por|con|a|to|with|→|->)\s+([^.;:\n]{2,100})(?:[.;:\n]|$)/giu;
  const visualTarget = /^(?:(?:el|la|los|las)\s+)?(?:color|fondo|tipografía|fuente|tamaño|margen(?:es)?|diseño|estilo|layout)\b/iu;
  return [...String(instruction || '').matchAll(command)].map((match) => ({
    before: match[1].trim().replace(/^(?:(?:la|el|the)\s+)?(?:(?:[\p{L}\d]+)\s+(?:aparición|coincidencia|mención|vez|instancia|ocurrencia|occurrence|instance)|(?:aparición|coincidencia|mención|instancia|ocurrencia)\s+(?:número\s+)?\d+|todas\s+las\s+(?:apariciones|coincidencias|menciones)|all\s+occurrences)\s+(?:de|of)\s+/iu, ''),
    after: match[2].replace(/\s+(?:y\s+)?(?:conserva|mant[eé]n|preserva)\b.*$/iu, '').trim(),
  })).filter(({ before, after }) => before && after && before !== after
    && !/[«»“”"']/.test(before + after) && !visualTarget.test(before));
}

function normalizedText(value) {
  return String(value || '').normalize('NFC').replace(/\s+/gu, ' ').trim();
}

async function inspectPdf(buffer, { withText = false, geometry = false, highlights = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('invalid_pdf_header');
  }
  pdfJsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs');
  const { getDocument } = await pdfJsPromise;
  const loading = getDocument({
    data: Uint8Array.from(buffer),
    isEvalSupported: false,
    useSystemFonts: true,
    stopAtErrors: true,
  });
  let document;
  try {
    document = await loading.promise;
    if (!document.numPages) throw new Error('empty_pdf');
    if (highlights && document.numPages > 150) throw new Error('pdf_review_limit');
    const pages = [];
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const items = withText
        ? (await page.getTextContent()).items.filter((item) => normalizedText(item.str)).map((item) => ({
          text: normalizedText(item.str),
          ...(geometry ? { matrix: item.transform?.slice(0, 4), dir: item.dir, width: item.width } : {}),
          x: Number(item.transform?.[4]),
          y: Number(item.transform?.[5]),
          size: Math.hypot(Number(item.transform?.[0]), Number(item.transform?.[1])),
        }))
        : [];
      let annotations;
      if (highlights) {
        annotations = (await page.getAnnotations()).filter(a => a.subtype === 'Highlight').map(a => ({
          rect: a.rect, points: Array.from(a.quadPoints || []), color: Array.from(a.color || []),
          comment: a.contentsObj?.str || '', appearance: a.hasAppearance, flags: a.annotationFlags, opacity: a.opacity,
        }));
      }
      pages.push({ width: viewport.width, height: viewport.height, items,
        ...(highlights ? { annotations, ref: page.ref?.num, generation: page.ref?.gen } : {}),
        ...(geometry ? { rotation: page.rotate, box: page.view, unit: page.userUnit } : {}),
      });
      page.cleanup();
    }
    return pages;
  } finally {
    if (document) await document.destroy();
    else await loading.destroy();
  }
}

function replacements(pages, pairs, scope) {
  if (!scope || pairs.length > 32 || pairs.length > 1 && scope.occurrence !== undefined) return null;
  const edits = new Map();
  let count = 0;
  for (const pair of pairs) {
    const needle = normalizedText(pair.before);
    const value = normalizedText(pair.after);
    if (!needle || !value || value === needle || value.length > 1000) return null;
    const selected = selectMatches(pages, needle, scope);
    if (!selected || (count += selected.length) > 4096) return null;
    for (const { item, start, end } of selected) {
      if (!edits.has(item)) edits.set(item, []);
      edits.get(item).push({ start, end, value });
    }
  }
  // Resolve all operations against the original. Inserting "$&" is literal,
  // and an inserted word cannot itself become the target of a later pair.
  const result = new Map();
  for (const [item, changes] of edits) {
    let text = '';
    let tail = 0;
    for (const { start, end, value } of changes.sort((a, b) => a.start - b.start)) {
      if (start < tail) return null;
      text += item.text.slice(tail, start) + value;
      tail = end;
    }
    result.set(item, text + item.text.slice(tail));
  }
  return result;
}

function near(a, b, tolerance) {
  return Array.isArray(a) && a.length === 4 && Array.isArray(b) && b.length === 4 &&
    a.every((n, i) => Number.isFinite(n) && Number.isFinite(b[i]) && Math.abs(n - b[i]) <= tolerance);
}

function textChangeMatches(beforePages, afterPages, pairs, scope) {
  if (beforePages.length !== afterPages.length) return false;
  const edits = replacements(beforePages, pairs, scope);
  if (!edits || !edits.size) return false;
  for (let pageIndex = 0; pageIndex < beforePages.length; pageIndex += 1) {
    const before = beforePages[pageIndex];
    const after = afterPages[pageIndex];
    if (Math.abs(before.width - after.width) > 0.5 || Math.abs(before.height - after.height) > 0.5) return false;
    if (before.items.length !== after.items.length || before.rotation !== after.rotation ||
      before.unit !== after.unit || !near(before.box, after.box, .5)) return false;
    const remaining = new Map();
    for (const item of after.items) {
      if (!remaining.has(item.text)) remaining.set(item.text, []);
      remaining.get(item.text).push(item);
    }
    for (const original of before.items) {
      const expected = edits.get(original) ?? original.text;
      const candidates = remaining.get(expected) || [];
      const matchIndex = candidates.findIndex((candidate) =>
        near(candidate.matrix, original.matrix, .5)
        && candidate.dir === original.dir
        && (edits.has(original) || Math.abs(candidate.width - original.width) <= .75)
        && Math.abs(candidate.x - original.x) <= 0.75
        && Math.abs(candidate.y - original.y) <= 0.75
        && Math.abs(candidate.size - original.size) <= 0.5);
      if (matchIndex < 0) return false;
      candidates.splice(matchIndex, 1);
    }
    if ([...remaining.values()].some((items) => items.length)) return false;
  }
  return true;
}

async function validateEditedPdf({ originalBuffer, editedBuffer, instruction = '' } = {}) {
  const highlight = Buffer.isBuffer(originalBuffer) && parseHighlightRequest(instruction);
  if (highlight) {
    const { verifyHighlight } = require('../document-editing/pdf-highlights');
    return verifyHighlight(originalBuffer, editedBuffer, highlight);
  }
  const quoted = Buffer.isBuffer(originalBuffer) ? quotedReplacementPairs(instruction) : [];
  const pairs = quoted.length ? quoted : (Buffer.isBuffer(originalBuffer) ? unquotedReplacementPairs(instruction) : []);
  let after;
  try {
    after = await inspectPdf(editedBuffer, { withText: pairs.length > 0, geometry: pairs.length > 0 });
  } catch {
    return { ok: false, reason: 'pdf_unreadable' };
  }
  if (!pairs.length) return { ok: true, reason: 'pdf_readable' };
  let before;
  try {
    before = await inspectPdf(originalBuffer, { withText: true, geometry: true });
  } catch {
    return { ok: false, reason: 'pdf_baseline_unreadable' };
  }
  // Visual instructions are excluded by the unquoted parser. Once a literal
  // replacement is recognized, missing source text makes the edit impossible.
  if (!quoted.length && !pairs.every(({ before: needle }) => before.some((page) =>
    normalizedText(page.items.map((item) => item.text).join(' ')).includes(normalizedText(needle))))) {
    return { ok: false, reason: 'pdf_source_text_missing' };
  }
  return textChangeMatches(before, after, pairs, readScope(instruction))
    ? { ok: true, reason: 'pdf_literal_edit_verified' }
    : { ok: false, reason: 'pdf_edit_unverified' };
}

module.exports = { inspectPdf, validateEditedPdf, quotedReplacementPairs, unquotedReplacementPairs };
