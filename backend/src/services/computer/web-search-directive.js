'use strict';

// Shared by the composer and API. Only pass the current instruction here,
// before adding any previous turns, tool results or document excerpts.
const QUOTED = /^[ \t]*>.*$|\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|"[^"\n]*"|«[^«»]*»|“[^“”]*”|‘[^‘’]*’|(?<!\w)'[^'\n]*'(?!\w)/gm;
const PREVIOUS = /\b(?:antes|ayer|anteriormente|en (?:el|la|nuestro|nuestra) (?:chat|conversacion|mensaje|turno) anterior) (?:te |me )?(?:dije|pedi|pediste|dijiste|escribi|escribiste)\b[^.!?;\n]*?(?=[,;.!?\n]|\b(?:ahora|pero)\b|$)/g;

function currentWebInstruction(input) {
  return String(input || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(QUOTED, ' ').replace(PREVIOUS, ' ').replace(/\s+/g, ' ').trim();
}

// Scope a refusal to public lookup. A refusal to search local files does
// not override a separate request to look something up on the web.
const DECLINES_WEB = /\b(?:sin|no(?: (?:quiero|necesito|deseo|autorizo|permito)(?: que)?)?) (?:me )?(?:(?:busca(?:r|s)?|busques?|consult(?:ar|es?)|investig(?:ar|ues?)|us(?:ar|es?)|utili(?:zar|ces?)|naveg(?:ar|ues?)|acced(?:er|as?)|hacer|hagas?|realiz(?:ar|es?))(?: nada)? )?(?:(?:en|por|a) )?(?:la |una |ninguna )?(?:web|internet|google|busquedas? (?:en (?:la )?)?web|fuentes externas)\b/;
// «no navegues», said alone: of the sea or a site they say where.
const DECLINES_BROWSING = /\b(?:sin navegar|no naveg(?:ar|ues?)|(?:without|no) browsing|(?:do not|don['’]t|never) browse)(?= ?(?:$|[.,;:!?)]|(?:y|ni|o|and|or) ))/;
const DECLINES_WEB_EN = /\b(?:(?:do not|don['’]t|never|without|no) (?:(?:search(?:ing)?|brows(?:e|ing)|us(?:e|ing)|check(?:ing)?|access(?:ing)?) (?:on )?)?(?:the )?(?:web|internet|online|external sources))\b/;

// "Only this source" may accompany a URL the user explicitly wants read.
// Require a reference to material already available, or a direct refusal
// to discover other sources. Ignore mentions of the rule and its negation.
const ONLY_EXISTING = /\b(?:(?:solo|solamente|unicamente|exclusivamente)(?: (?:usa|utiliza|emplea|considera|consulta|basate))?(?: (?:en|con|a|de))?|limitate a|cinete a|only(?: (?:use|from|with|on|using))?) /g;
const PRIOR_MATERIAL = [
  /^(?:lo (?:anterior|ya (?:leido|dicho|visto|compartido)|que ya (?:leimos|tenemos|tienes))|(?:el )?historial)\b/,
  /^(?:los |las |la |el )?(?:fuentes|lecturas|datos|documentos|informacion|material|contexto|respuesta) (?:anterior(?:es)?|disponibles?|previ[oa]s?|(?:ya )?(?:consultad[oa]s?|leid[oa]s?|compartid[oa]s?)|que ya (?:leimos|tenemos|tienes|comparti)|del chat|de esta conversacion)\b(?! en (?:internet|la web)\b)/,
  /^(?:(?:the )?(?:available|previous|existing|provided) (?:sources|information|data)|what we (?:already )?(?:read|have))\b(?! (?:online|on the web)\b)/,
];
const NO_DISCOVERY = /\b(?:sin|no(?: (?:quiero|necesito|permito)(?: que)?)?) (?:(?:consult(?:ar|es)|bus(?:car|ques)|us(?:ar|es)|utili(?:zar|ces)|anad(?:ir|as)|agreg(?:ar|ues)|hacer|hagas|realizar|realices|recurrir a) )?(?:(?:otras|nuevas|mas) fuentes|fuentes (?:adicionales|nuevas|distintas|externas)|(?:(?:ninguna|mas) )?(?:consultas?|busquedas?) externas?|(?:nada )?fuera del chat)\b/g;
const NO_DISCOVERY_EN = /\b(?:do not|don['’]t|without|no) (?:(?:consult(?:ing)?|look(?:ing)? up|search(?:ing)? for|use|using) )?(?:(?:any )?(?:other|new|additional|external) sources|external (?:searches|lookups))\b/g;
const NEGATED = /\b(?:no|sin|ni|not|don't|don’t|never)(?: (?:quiero|necesito|deseo|una|respuesta|que|te|me|uses|usar|utilices|utilizar|digas|respondas|emplees|consultes|consideres|bases|limites|cinas|a|en|con|rely|on|use|consult|answer|reply)){0,6} $/;
const EXAMPLE = /\b(?:(?:ejemplo|example) *:|(?:frase|expresion|que significa|phrase|what does) *:?) (?:(?:usa|utiliza|emplea|consulta|use|rely on) )?$/;

// «usa solo el dossier siguiente», «solo estos datos»: what the message brings, unless it brings a link.
const MATERIAL = '(?:dossier|textos?|datos|informacion|material(?:es)?|fuentes|documentos?|extractos?|fragmentos?|articulos?|notas?|tabla|text|data|information|sources?|documents?|notes?)';
const IN_THE_MESSAGE = [
  new RegExp(`^(?:(?:el|la|los|las|the) (?:siguientes?|following)|est[eao]s?|estos|this|these) ${MATERIAL}\\b`),
  new RegExp(`^(?:(?:el|la|los|las|the) )?${MATERIAL}(?: [a-z]+){0,3}? (?:siguientes?|de abajo|adjunt[oa]s?|pegad[oa]s?|a continuacion|que (?:te )?(?:doy|paso|pego|adjunto|comparto|proporciono|sigue|siguen)|below|attached|i (?:give|paste|attach))\\b`),
];

function priorSourcesOnly(text) {
  const material = /https?:\/\/|\bwww\./.test(text) ? PRIOR_MATERIAL : [...PRIOR_MATERIAL, ...IN_THE_MESSAGE];
  for (const pattern of [ONLY_EXISTING, NO_DISCOVERY, NO_DISCOVERY_EN]) {
    for (const match of text.matchAll(pattern)) {
      const before = text.slice(Math.max(0, match.index - 96), match.index);
      if (EXAMPLE.test(before) || NEGATED.test(before)) continue;
      const start = match.index + match[0].length;
      if (pattern !== ONLY_EXISTING || material.some(rule => rule.test(text.slice(start, start + 120)))) return true;
    }
  }
  return false;
}

function declined(text) {
  return DECLINES_WEB.test(text) || DECLINES_WEB_EN.test(text) || DECLINES_BROWSING.test(text) || priorSourcesOnly(text);
}

function declinesWebSearch(input) {
  return declined(currentWebInstruction(input));
}

function permittedWebInstruction(input) {
  const text = currentWebInstruction(input);
  return declined(text) ? '' : text;
}

// Only standalone find commands. A page mentioned in an analysis, a quote,
// a source list or a second instruction is not a request to open Ctrl+F.
// null means ordinary chat, '' opens Find without entering a term. Preserve
// the spelling and accents to show the user the exact text being located.
function currentPageFind(input) {
  if (typeof input !== 'string' || input.length > 400) return null;
  const text = input.trim().replace(/[.!]$/, '').trim();
  if (/[\r\n]|https?:\/\/|www\.|(?:^|\s)-?site:/i.test(text)) return null;
  const es = text.match(/^(?:por favor,? +)?(?:b[uú]sca(?:r|me)?|encu[eé]ntra(?:me)?|local[ií]za(?:me)?) +(?:(.+?) +)?en +(?:esta +(?:p[aá]gina|pesta[nñ]a)|la +(?:p[aá]gina|pesta[nñ]a) +(?:actual|activa|abierta))(?: +(.+))?$/i);
  const match = es || text.match(/^(?:please +)?(?:search|find) +(?:(?:for +)?(.+?) +)?(?:in|on) +(?:this|the +(?:current|active|open)) +(?:page|tab)(?: +for +(.+))?$/i)
    || text.match(/^(?:please +)?search +(?:this|the +(?:current|active|open)) +(?:page|tab)(?: +for +(.+))?$/i);
  if (!match || (match[1] && match[2])) return null;
  let term = (match[1] || match[2] || '').trim();
  if (!term) return '';
  term = term.replace(/^(?:la +(?:palabra|frase)|el +(?:texto|t[eé]rmino)|the +(?:word|phrase|text)) *:? +/i, '');
  const quoted = term.match(/^(?:"([^"]+)"|«([^«»]+)»|“([^“”]+)”|'([^']+)')$/);
  if (quoted) {
    term = quoted.slice(1).find(Boolean).trim();
  } else {
    const plain = term.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (/["«»“”?!;,]|\b(?:y|e|and|then|tambien|internet|web|google|online|fuentes|sources)\b/.test(plain)) return null;
    if (/\b(?:analisis|resumen|summary|compara\w*|analiza\w*|explica\w*|resume\w*|summari[sz]\w*|que|como|donde|cuando|cual|cuanto|why|how|what|where|when)\b/.test(plain)) return null;
  }
  // Keep the reader's input limit. Never silently truncate the term.
  return term && term.length <= 160 ? term : null;
}

// The document planner also supports older requests to omit references
// altogether. Those do not imply a blanket browser ban in normal chat.
function hasNoSearchDirective(input) {
  const text = currentWebInstruction(input);
  return declined(text) || /\b(?:sin (?:busqueda|fuentes|citas|referencias)|no (?:busques?|buscar)(?! en (?:mis?|los?|las?|el|este|esta|estos|estas) ))\b/.test(text);
}

module.exports = { permittedWebInstruction, declinesWebSearch, hasNoSearchDirective, currentPageFind };
