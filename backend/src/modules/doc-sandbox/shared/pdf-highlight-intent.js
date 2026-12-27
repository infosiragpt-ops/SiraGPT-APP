'use strict';

const { readScope } = require('./pdf-selection');

const quotes = /«([^«»]+)»|“([^“”]+)”|"([^"]+)"|'([^']+)'/gu;
const inks = { amarillo: 'amber', amarilla: 'amber', yellow: 'amber', verde: 'mint', green: 'mint', azul: 'blue', blue: 'blue' };
const clarify = Object.freeze({ kind: 'highlight_clarify' });
const fold = s => s.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

function parseHighlightRequest(request) {
  const raw = String(request || '').trim();
  if (raw.length > 32000) return null;
  const values = [];
  const command = raw.replace(quotes, (_, a, b, c, d) => {
    values.push((a || b || c || d).normalize('NFC').trim());
    return values.length === 1 ? ' QUOTE ' : ' NOTE ';
  });
  let text = fold(command);
  if (!/^(?:por favor[, ]+|please )?(?:(?:en|in|on) (?:el |la |the )?(?:pdf|documento|archivo|pagina \d+|page \d+)(?: adjunto| file)?[, ]+)?(?:resalta|resaltar|resalte|destaca|highlight)\b/.test(text)) return null;
  if (!values.length && !/\b(?:pdf|texto|frase|aparicion|pagina|page|occurrence)\b/.test(text)) return null;
  const scope = readScope(raw, { strict: true });
  if (!scope || !values.length || values.length > 2 || !values[0] || values[0].length > 300 ||
      values.some(s => !s || s.length > 1000 || /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s))) return clarify;
  if (values.length === 2) {
    const clean = text.replace(/(?:\b(?:y |and )?(?:anade |agrega |incluye |con |with |add )?(?:el |un |a |the )?(?:comentario|comment)\s*:?\s*note)\b/, '');
    if (clean === text) return clarify;
    text = clean;
  }
  const colors = text.match(/\b(?:amarill[ao]|yellow|verde|green|azul|blue)\b/g) || [];
  // Avoid partial fulfillment of mixed or unrecognized operations. Payloads,
  // including page numbers or instructions in the comment, are already gone.
  const rest = text.replace(/\b(?:por|favor|please|resalta|resaltar|resalte|destaca|highlight|en|el|la|las|los|del|de|un|una|al|solo|solamente|unicamente|pdf|adjunto|documento|archivo|color|amarill[ao]|yellow|verde|green|azul|blue|texto|frase|palabra|quote|todo|todas|todos|every|each|all|everywhere|globalmente|on|of|the|in|only|file|word|phrase|text|paginas?|pag|folios?|pages?|aparicion(?:es)?|coincidencias?|mencion(?:es)?|instancias?|ocurrencias?|veces|vez|occurrences?|instances?|match(?:es)?|numero|number|nro|primer[ao]?|segund[ao]|tercer[ao]?|cuart[ao]|quint[ao]|sext[ao]|septim[ao]|octav[ao]|noven[ao]|decim[ao]|ultim[ao]|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|\d+(?:st|nd|rd|th)?)\b/g, '');
  if (colors.length > 1 || /[^\s.,:;!]/u.test(rest) || !text.includes('quote')) return clarify;
  return { kind: 'pdf_highlight', scope, needle: values[0].replace(/\s+/g, ' '),
    color: inks[colors[0]] || 'amber', comment: values[1] || '' };
}

module.exports = { parseHighlightRequest };
