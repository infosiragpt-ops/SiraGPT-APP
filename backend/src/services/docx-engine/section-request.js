'use strict';

// Shared with the chat admission check. No ZIP, filesystem or model access.
const { documentOutputIntent } = require('../document-editing/document-output-intent');
const { mention, indicator, numberedMention } = require('../document-editing/occurrence-notation');
const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const change = '(?:cambia(?:r|me)?|sustituye|reemplaza(?:r)?|modifica(?:r)?|actualiza(?:r)?|corrige)';
const only = '(?:(?:solo|unicamente|solamente) )?';
// These suffixes constrain preservation or delivery. Never discard free
// text, a condition ("si…"), a new verb or a second location.
const keep = '(?:conserv(?:a|ar|ando)|manten(?:er|iendo)?|preserv(?:a|ar|ando)|respet(?:a|ar|ando)|sin (?:alterar|tocar|cambiar|modificar|perder)|no (?:cambies|modifiques|alteres|toques))';
const property = '(?:(?:el|la|los|las) )?(?:formato|estilos?|estructura|numeracion|salto(?: de pagina)?|negritas?|cursivas?|texto repetido|(?:otra|otras|demas) (?:mencion(?:es)?|aparici(?:on|ones)|coincidencias?|ocurrencias?)|contenido(?: restante)?|resto(?: del documento)?|(?:todo )?lo demas|nada mas|palabras?|texto)(?: original(?:es)?| intact[oa]s?)?';
const delivery = '(?:entrega(?:me|r)?|devuelve(?:me)?|dame|genera) (?:una |la |el )?(?:copia(?: editada| modificada)?(?: (?:de |en )?(?:word|docx))?|(?:documento|archivo|docx|word)(?: editado)?)';
const preservation = new RegExp('[,.;\\s]+(?:y )?(?:' + keep + ' ' + property + '(?:(?:,? y |, )' + property + '){0,6}|' +
  delivery + '|sin inventar (?:datos|informacion)|sin cambiar (?:las )?palabras ni otros estilos|por favor)[.! ]*$');

// A heading is a structural address, never text to look for inside a
// paragraph. Resolve grouped pairs here while quotations are still opaque.
const sectionVerb = '(?:' + change + '|replace|change|substitute|update)';
const sectionLead = '(?:' + only + 'en (?:(?:la|el) )?(?:seccion|apartado|capitulo)|(?:only )?in (?:the )?(?:section|chapter)) ';
const location = '(?:' + sectionLead + '(§\\d+§|[\\p{L}\\p{N}][\\p{L}\\p{N}_ /-]{0,119}?)|(?:only )?in (?:the )?(§\\d+§) (?:section|chapter))';
const beforeSection = new RegExp('^' + location + '(?:\\s*[, :]\\s*)(?=' + sectionVerb + ' )', 'du');
const joiner = '(?:\\s*[,;\\n.]\\s*(?:(?:y|and) )?| (?:y|and) )';
const afterSection = new RegExp('^ ' + location + '(?=$|' + joiner + ')', 'du');
const joinClauses = new RegExp('^' + joiner);
const sectionToken = '(§\\d+§|[\\p{L}\\p{N}][\\p{L}\\p{N}_-]{0,99})';
const esOrdinal = 'primera segunda tercera cuarta quinta sexta septima octava novena decima'.split(' ');
const enOrdinal = 'first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ');
const esPosition = esOrdinal.join('|') + '|ultima';
const enPosition = enOrdinal.join('|') + '|last';
const replacement = sectionToken + ' (?:por|a|with|to) ' + sectionToken + '(?=$|[ ,;\\n.])';
const sectionPair = new RegExp('^(' + sectionVerb + ' ' + only + ')?' +
  '(?:(?:la )?((?:' + esPosition + ') ' + mention + '|' + numberedMention + ') de |(?:the )?(' + enPosition + ') occurrence of )?' +
  replacement, 'du');

// Only at the head of a failed replacement clause. A malformed position
// must not fall through to a paragraph/global replacement or a model.
// Quoted content is still opaque and other commands retain their own parser.
const position = '(?:' + esPosition + '|' + enPosition + '|penultima|antepenultima|undecima|duodecima|\\d+(?:\\.?[ªºa]|da|st|nd|rd|th)?)';
const positions = position + '(?:,? (?:y|o|and|or) (?:(?:la|the) )?' + position + ')?';
const unit = '(?:' + mention + '|apariciones|menciones|coincidencias|ocurrencias|occurrences?)';
const markedPosition = '(?:' + positions + ' ' + unit + '(?: ' + indicator + positions + ')?|' + unit + ' ' + indicator + positions + ')';
const invalidSelection = new RegExp('^(' + sectionVerb + ' ' + only + ')?(?:(?:la|las|the) )?' +
  markedPosition + ' (?:de|of) ' + replacement, 'u');
const repeatedPosition = new RegExp('^[, ]+' + only + '(?:en |in )?(?:(?:la|las|the) )?' + markedPosition + '$');

function sectionChanges(prepared) {
  const { values } = prepared;
  let rest = prepared.raw;
  // A file is selectable only outside the heading and replacement pairs.
  // Filename-looking literals inside either remain document content.
  const file = /^(?:(?:en|in) )?(?:(?:el archivo|el documento|the file|the document) )?(§\d+§|[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.docx)\s*[:,]\s*/du.exec(fold(rest));
  const read = (m, i) => {
    const s = rest.slice(...m.indices[i]);
    return s.startsWith('§') ? values[Number(s.slice(1, -1))] : s;
  };
  let sourceFilename;
  if (file) {
    sourceFilename = read(file, 1);
    if (!/^[^<>:"/\\|?*\r\n]+\.docx$/iu.test(sourceFilename)) return null;
    rest = rest.slice(file[0].length);
  }
  const tasks = [];
  let group = '';
  while (rest) {
    const prefix = beforeSection.exec(fold(rest));
    if (prefix) {
      group = read(prefix, prefix[1] ? 1 : 2);
      rest = rest.slice(prefix[0].length);
    }
    const pair = sectionPair.exec(fold(rest));
    if (!pair || (!pair[1] && !group)) {
      const attempted = invalidSelection.exec(fold(rest));
      if (attempted && (attempted[1] || group)) prepared.invalidSelector = true;
      return null;
    }
    const from = read(pair, 4);
    const value = read(pair, 5);
    rest = rest.slice(pair[0].length);
    if (group && repeatedPosition.test(fold(rest))) {
      prepared.invalidSelector = true;
      return null;
    }
    const suffix = afterSection.exec(fold(rest));
    if (suffix && prefix) return null;
    const section = suffix ? read(suffix, suffix[1] ? 1 : 2) : group;
    if (!section?.trim() || section.length > 180 || !from.trim() || !value.trim() || tasks.length >= 8) return null;
    const title = (suffix || prefix)?.[1];
    if (title && !title.startsWith('§') &&
        /\b(?:excepto|salvo|sin|cuando|si|antes|despues|pero|unicamente|solo|except|unless|if|when|without|before|after|but)\b/.test(title))
      return null;
    if (suffix) {
      rest = rest.slice(suffix[0].length);
      group = '';
    }
    // Keep the raw offsets for headings and literal values. A numeric alias
    // cannot extend the range of the existing first-to-tenth section editor.
    const number = pair[2]?.match(/\d+/)?.[0];
    if (number && !/^(?:[1-9]|10)$/.test(number)) {
      prepared.invalidSelector = true;
      return null;
    }
    const ordinal = pair[2]?.split(' ')[0] || pair[3];
    const occurrence = number ? Number(number) : !ordinal ? undefined : ordinal === 'ultima' || ordinal === 'last' ? 'last'
      : (pair[2] ? esOrdinal : enOrdinal).indexOf(ordinal) + 1;
    tasks.push({ kind: 'sectionReplace', section, from, value, occurrence, ...(sourceFilename ? { sourceFilename } : {}) });
    if (!rest) return tasks;
    const sep = joinClauses.exec(fold(rest));
    if (!sep) return null;
    if (/[.;\n]/.test(sep[0])) group = '';
    rest = rest.slice(sep[0].length);
  }
  return null;
}

function prepareContextRequest(request) {
  const input = String(request || '');
  if (input.length > 6000 || /[§\uE000\uE001]/u.test(input)) return null;
  const { sourceInstruction } = documentOutputIntent(input);
  const values = [];
  let raw = sourceInstruction.replace(/"([^"\r\n]*)"|“([^“”\r\n]*)”|«([^«»\r\n]*)»|‘([^‘’\r\n]*)’|'([^'\r\n]*)'/gu, (_, ...items) => {
    values.push(items.slice(0, 5).find(s => typeof s === 'string'));
    return '§' + (values.length - 1) + '§';
  }).normalize('NFC').replace(/[ \t]+/g, ' ')
    .replace(/\s{9,}/g, (blank) => (blank.includes('\n') ? '\n\n' : ' ')).trim().replace(/[.!]+$/, '');
  if (/["“”«»?¿]/u.test(raw) || fold(raw).length !== raw.length) return null;
  const lead = /^(?:(?:por favor|please),? )?(?:(?:quiero que |necesito que |puedes |podrias )?)(?:en (?:el|este|mi) (?:(?:docum[e]?n?to|archivo) (?:de )?)?(?:word|docx|documento|archivo)(?: adjunto)?,? )?/.exec(fold(raw));
  raw = raw.slice(lead[0].length);
  for (let n = 0; n < 4; n++) {
    const suffix = preservation.exec(fold(raw));
    if (!suffix) break;
    raw = raw.slice(0, suffix.index).trim().replace(/[.,;]$/, '');
  }
  const prepared = { raw, values };
  // An unsupported clause in a section request must never fall through to
  // the same-paragraph context matcher (e.g. "Ver la sección Resultados").
  if (/\b(?:en (?:(?:la|el) )?(?:seccion|apartado|capitulo)|in (?:the )?(?:§\d+§ )?(?:section|chapter))\b/.test(fold(raw)))
    prepared.section = sectionChanges(prepared);
  return prepared;
}

function isSectionReplacement(request) {
  return Boolean(prepareContextRequest(request)?.section?.length);
}

module.exports = { prepareContextRequest, isSectionReplacement, change, only, fold };
