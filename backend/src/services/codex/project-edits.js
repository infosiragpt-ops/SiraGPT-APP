'use strict';

const { EDITOR_MAX_BYTES } = require('./editor-file-contract');
const MAX_EDITS = 32;
const allowed = new Set(['oldText', 'newText', 'offset', 'column']);
const invalid = (code, message) => ({ ok: false, code, message });

function validText(content) {
  return typeof content === 'string' && !content.includes('\0') && content.length <= EDITOR_MAX_BYTES
    && Buffer.byteLength(content, 'utf8') <= EDITOR_MAX_BYTES && Buffer.from(content, 'utf8').toString('utf8') === content;
}

// Resolve every target against the same verified input, never the result of
// an earlier replacement. Coordinates follow project_read (zero based, with
// UTF-16 columns). No regexes, normalization or replacement string macros.
function applyEdits(source, edits) {
  if (!validText(source) || !Array.isArray(edits) || !edits.length || edits.length > MAX_EDITS) {
    return invalid('invalid_edits', 'Indica entre 1 y 32 cambios de texto UTF-8 en el mismo archivo.');
  }
  const spans = [];
  let inserted = 0;
  let removed = 0;
  for (const [index, edit] of edits.entries()) {
    const label = 'Cambio ' + (index + 1) + '. ';
    if (!edit || typeof edit !== 'object' || Array.isArray(edit) || Object.keys(edit).some(key => !allowed.has(key))
        || !validText(edit.oldText) || !edit.oldText || !validText(edit.newText) || edit.oldText === edit.newText) {
      return invalid('invalid_edits', label + 'Indica el texto exacto que se sustituirá y su nuevo valor.');
    }
    const { oldText, newText, offset, column } = edit;
    inserted += Buffer.byteLength(newText);
    removed += Buffer.byteLength(oldText);
    if (inserted > EDITOR_MAX_BYTES || removed > EDITOR_MAX_BYTES) {
      return invalid('content_too_large', 'El lote de cambios supera el límite de 500 KB.');
    }
    let from = 0;
    let lastStart = source.length;
    if (offset !== undefined || column !== undefined) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > source.length
          || (column !== undefined && (!Number.isSafeInteger(column) || column < 0))) {
        return invalid('invalid_range', label + 'Indica una línea y columna válidas, contando desde cero.');
      }
      for (let row = 0; row < offset; row++) {
        from = source.indexOf('\n', from) + 1;
        if (!from) return invalid('invalid_range', label + 'La línea indicada no existe.');
      }
      const lineEnd = source.indexOf('\n', from);
      if (lineEnd !== -1) lastStart = lineEnd;
      if (column !== undefined) {
        if (column > lastStart - from) return invalid('invalid_range', label + 'La columna indicada no existe.');
        from += column;
        lastStart = from;
      }
    }
    const at = source.indexOf(oldText, from);
    if (at < 0 || at > lastStart) {
      return invalid('target_missing', label + 'No se encontró el texto en la posición indicada. Relee el archivo.');
    }
    const other = at < lastStart ? source.indexOf(oldText, at + 1) : -1;
    if (other >= 0 && other <= lastStart) {
      return invalid('target_ambiguous', label + 'Hay varias coincidencias. Incluye más contexto o indica offset y column.');
    }
    spans.push({ at, end: at + oldText.length, newText });
  }
  if (Buffer.byteLength(source) + inserted - removed > EDITOR_MAX_BYTES) {
    return invalid('content_too_large', 'El archivo resultante supera el límite de 500 KB.');
  }
  const pieces = [];
  let cursor = 0;
  for (const span of spans.sort((a, b) => a.at - b.at)) {
    if (span.at < cursor) return invalid('edits_overlap', 'Hay cambios superpuestos. Reúne los cambios de cada intervalo.');
    pieces.push(source.slice(cursor, span.at), span.newText);
    cursor = span.end;
  }
  pieces.push(source.slice(cursor));
  const content = pieces.join('');
  if (content === source) return invalid('invalid_edits', 'El lote no cambia el contenido del archivo.');
  return { ok: true, content };
}

module.exports = { applyEdits, MAX_EDITS, validText };
