'use strict';

// Scope is taken only from the instruction around the quotes. Never interpret
// "page 2" inside an exact search or the proposed replacement as a selector.
const NUMBERS = new Map([
  [['primer', 'primera', 'primero', 'first'], 1],
  [['segunda', 'segundo', 'second'], 2],
  [['tercer', 'tercera', 'tercero', 'third'], 3],
  [['cuarta', 'cuarto', 'fourth'], 4],
  [['quinta', 'quinto', 'fifth'], 5],
  [['sexta', 'sexto', 'sixth'], 6],
  [['septima', 'septimo', 'seventh'], 7],
  [['octava', 'octavo', 'eighth'], 8],
  [['novena', 'noveno', 'ninth'], 9],
  [['decima', 'decimo', 'tenth'], 10],
  [['ultima', 'ultimo', 'last'], 'last'],
].flatMap(([names, value]) => names.map(name => [name, value])));
const POSITION = '(?:' + Array.from(NUMBERS.keys()).join('|') + '|[1-9][0-9]{0,3}(?:st|nd|rd|th|\\.?[ªº])?)';
const MATCH = '(?:aparicion|coincidencia|mencion|instancia|vez|ocurrencia|occurrence|instance|match)';
const PAGE = '(?:pagina|pag\\.?|page|folio)';
const COUNT = '(?:(?:numero|number|nro\\.?|n[º°]|#)\\s*)?';

function rank(value) {
  return NUMBERS.get(value) ?? parseInt(value, 10);
}

function readScope(instruction, { strict = false } = {}) {
  let text = String(instruction || '').replace(/«[^«»]*»|“[^“”]*”|"[^"]*"|'[^']*'/gu, ' QUOTE ')
    .normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
  if (text.length > 32000 || /\b(?:excepto|salvo|except|menos|excluye|excluyendo|exceptuando|exceptuar|excluding|penultim[ao]|antepenultim[ao])\b/.test(text)) return null;
  const every = /\b(?:(?:todas|todos)(?: las| los)? (?:apariciones|veces|coincidencias|menciones|instancias|ocurrencias|paginas|quote)|(?:all|each|every)(?: the)? (?:occurrences?|instances?|matches|pages?|quote)|everywhere|globalmente|en todo el (?:pdf|documento))\b/.test(text);
  text = text.replace(/\b(?:todas las paginas|(?:all|every) pages?)\b/g, ' ');
  function ranks(kind) {
    const values = [];
    const pattern = new RegExp('\\b(?:(' + POSITION + ')\\s+' + kind + '|' + kind + '\\s*' + COUNT + '(' + POSITION + '))(?![\\p{L}\\d])', 'gu');
    text = text.replace(pattern, (_, a, b) => { values.push(rank(a || b)); return ' SELECTED '; });
    return values;
  }
  const pages = ranks(PAGE);
  const occurrences = ranks(MATCH);
  text = text.replace(new RegExp('\\b(' + POSITION + ')\\s+quote\\b', 'g'), (_, n) => {
    occurrences.push(rank(n));
    return ' SELECTED ';
  });
  if (strict && new RegExp('\\b(?:' + POSITION + '|\\d+)\\b').test(text)) return null;
  if (pages.length > 1 || occurrences.length > 1 || (every && occurrences.length) ||
      /SELECTED\s*(?:(?:[–—,-]|y|a|al|or|o|and|to|hasta|through)\s*)(?:\d|primer|segund|tercer|cuart|quint)/iu.test(text) ||
      /\b(?:paginas?|pag|pages?|folios?|aparicion|coincidencia|mencion|ocurrencia|instancia|occurrence|instance|penultimate|ordinal)\b/.test(text)) return null;
  return { page: pages[0], occurrence: occurrences[0], every };
}

function selectMatches(pages, needle, scope) {
  if (!scope || !needle || needle.length > 1000 || pages.length > 1000) return null;
  const page = scope.page === 'last' ? pages.length : scope.page;
  if (page !== undefined && (!Number.isInteger(page) || page < 1 || page > pages.length)) return null;
  const found = [];
  for (const [index, data] of pages.entries()) {
    if (page !== undefined && index + 1 !== page) continue;
    for (const item of data.items) {
      for (let start = item.text.indexOf(needle); start >= 0; start = item.text.indexOf(needle, start + needle.length)) {
        if (found.length >= 4096) return null;
        found.push({ page: index, item, start, end: start + needle.length });
      }
    }
  }
  if (!found.length) return null;
  if (scope.every) return found;
  if (scope.occurrence === undefined) return found.length === 1 ? found : null;
  // Text streams need not be emitted in reading order. Work in the original
  // page's upright coordinate space. Do not guess between overprinted runs.
  found.sort((a, b) => a.page - b.page || b.item.y - a.item.y || a.item.x - b.item.x || a.start - b.start);
  const i = scope.occurrence === 'last' ? found.length - 1 : scope.occurrence - 1;
  const selected = found[i];
  if (!selected || found.some(other => other.page === selected.page && other.item !== selected.item &&
      Math.abs(other.item.x - selected.item.x) <= .75 && Math.abs(other.item.y - selected.item.y) <= .75)) return null;
  return [selected];
}

module.exports = { readScope, selectMatches };
