'use strict';

const { quotedInstruction } = require('./docx-precision-intent');

// A comment in a table's "Observaciones" column is ordinary document text.
// A native review comment is a separate part, anchored outside that text.
const add = '(?:agrega|anade|inserta|deja|pon|coloca)';
const comment = '(?:un |el )?comentario(?: nativo)?(?: de revision)?(?: de word)?';
const anchor = '(?:en el|sobre el|al|en|para el) parrafo (?:numero |n\\.?[º°] ?|#)?([1-9]\\d{0,3}|\\uE000[01]\\uE001)';
const start = '^(?:por favor[, ]+)?(?:en (?:el |este )?(?:word|docx|documento)(?: de word)?[, ]+)?' + add + ' ' + comment;
const targetFirst = new RegExp(start + ' ' + anchor + '(?: (?:que diga|con el texto|con este texto|que diga lo siguiente))? *:? *\\uE000([01])\\uE001$');
const valueFirst = new RegExp(start + ' (?:con el texto )?\\uE0000\\uE001 ' + anchor + '$');
const PRESERVE = /[.,; ]+(?:no (?:cambies|edites|modifiques)|sin (?:cambiar|editar|modificar)) el (?:texto|contenido|formato)(?: original)?$/;
const INVALID = /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF\uE000\uE001\uFFFE\uFFFF]/u;

function parseWordComment(instruction) {
  const raw = String(instruction || '');
  if (!/\bcomentarios?\b/i.test(raw)) return null;
  const { text, values } = quotedInstruction(raw);
  const command = text.replace(/\s+/g, ' ').trim().replace(/[.!]$/, '').replace(PRESERVE, '');
  if (!/\bcomentarios?\b/.test(command) ||
      !/\b(?:agrega(?:r|me)?|anade|anadir|inserta(?:r|me)?|deja|pon|coloca|escribe|incluye|responde|resuelve|acepta|rechaza|elimina|borra|modifica|edita)\b/.test(command)) return null;
  const native = /\bcomentarios? (?:nativos?|de revision|de word|al margen|en el margen)\b/.test(command);
  if (!native && (/\b(?:tablas?|columnas?|celdas?|pdf|pptx|diapositivas?|xlsx|excel)\b/.test(command) ||
      !/\b(?:un comentario|el comentario)\b/.test(command) || !/\b(?:parrafos?|word|docx)\b/.test(command))) return null;

  const invalid = { error: 'Indica un solo párrafo del cuerpo por número o texto completo y escribe el comentario entre comillas. Por ejemplo, «En el Word, agrega un comentario al párrafo 2 que diga “Verificar la fecha”». No modifiqué el archivo.' };
  if (raw.length > 4000 || /[\uE000\uE001]/.test(raw) ||
      values.some(value => !value.trim() || INVALID.test(value) || value.length > 1500)) return invalid;
  const targetThenValue = targetFirst.exec(command);
  const match = targetThenValue || valueFirst.exec(command);
  if (!match) return invalid;
  if (match[1].startsWith('\uE000')) {
    if (values.length !== 2) return invalid;
    return targetThenValue ? { paragraphText: values[0], text: values[1] } : { paragraphText: values[1], text: values[0] };
  }
  return values.length === 1 ? { number: Number(match[1]), text: values[0] } : invalid;
}

module.exports = { parseWordComment };
