'use strict';

/**
 * The words of a request as they were meant, when the phone's corrector or a
 * quick thumb changed them. «crea un excel que pueda medir mis ingresos y
 * gastos» arrived as «crea un excelente que pueda medir mis ingresos y gatos»,
 * and the chat drew a picture (prod 2026-12-24). Only what leaves no doubt:
 * «un excelente resumen» and «mis gatos» stay as they are. The browser and the
 * server read a request the same way; the message on screen keeps its words.
 */

const WORD_ENDS = '(?![\\wáéíóúñ])';
// «crea un excelente, que tenga…» asks for the file; «haz un excelente, claro y breve resumen» praises the summary.
const THEN = `(?=\\s*(?:$|[.;:!?)\\n])|\\s*,\\s*(?:que|para|con|de|donde|por\\s+favor|porfa\\w*|plis|pls|necesito|quiero|debe\\w*|tiene|gracias|that|for|with|to|please|thanks)${WORD_ENDS}|\\s*,\\s*$|\\s+(?:que|para|de|del|con|donde|sobre|por\\s+favor|porfa\\w*|that|to|for|with|of|please)${WORD_ENDS})`;
const ORDER = '(?:cr[eé]|gen[eé]r|h[aá]z|has(?=me|nos|\\s)|hac|hag|[aá]rm|prep[aá]r|elab[oó]r|dise[nñ]|constru|desarroll|dame|danos|p[aá]s|m[aá]nd|env[ií]|quier|quisier|necesit|make|build|generat|give|need|want)[a-záéíóúñ]*';
const FILLER = '(?:\\s+(?:por\\s+favor|porfa(?:vor)?|tambi[eé]n|ahora|ya|solo|me|nos|please))*';
const MONEY = '(?:ingresos?|egresos?|ventas?|compras?|ahorros?|deudas?|presupuestos?|gastos?)';

// What the same letters are when they are no mistake.
const STATE_RE = /(?:^|\s)(?:est[aáeé]n?|estaban?|qued\S*|sigue[ns]?|encuentran?|conserva\S*|calificaci[oó]n|calificado|nota|de\s+\S+)\s*$/i;
const COMPANY_RE = /\b(?:la|una|del?)\s+(?:empresa|compa[nñ][ií]a|marca|grupo|cliente|proveedor|firma)\s+$/i;
const PETS_RE = /\b(?:gastos|refugios?|veterinari[oa]s?|mascotas?|adoptad[oa]s?|adopci[oó]n|perr[oa]s?|animal(?:es)?|vacunas?|razas?|felinos?|cachorros?|croquetas)\b/i;
const CLAUSE_START_RE = /(?:^|[.,;:!?¿¡\n(«"]\s*|(?:^|\s)(?:yo|y|e|pero|tambi[eé]n|ahora|hola|buenas|oye|ok|s[ií]|no|ya|solo|porque|que|lo|la|los|las|te|le|les)\s+)$/i;

const MEANT = [
  // «crea un excelente que…»: nothing is excellent there, it is the file.
  [`(\\b${ORDER}${FILLER}\\s+(?:un|otro|mi|el|este|an?)\\s+(?:nuevo\\s+)?(?:archivo\\s+(?:(?:de|en)\\s+)?)?)excell?ent(?:e|es)?${THEN}`, '$1excel'],
  // «ponlo en excelente», «un cuadro en formato excelente»; not «está en excelente…».
  [`(\\ben\\s+(?:un\\s+)?(?:formato\\s+|archivo\\s+)?|(?:lo|la|los|las)\\s+a\\s+(?:un\\s+)?)excelente(?=\\s*(?:$|[.,;:!?)\\n])|\\s+(?:que|para|con|por\\s+favor|porfa\\w*)${WORD_ENDS})`, '$1excel', ({ before }) => STATE_RE.test(before)],
  // «la empresa Exel», «Exel Logistics» are names.
  ['\\b(?:exell?|excell|excle|exsel|exzel|e[cs]c?xel|e[cs]?cel)\\b', 'excel', ({ before, word, after }) => COMPANY_RE.test(before) || (/^E/.test(word) && /^\s+[A-ZÁÉÍÓÚ]/.test(after))],
  ['\\b(?:wrod|owrd|wodr|worrd|wordd|guord)\\b', 'word'],
  ['(\\b(?:en|a|un|documento|archivo)\\s+)wor(?=\\s|$|[.,;])', '$1word'],
  ['\\bdiap(?:ositib|osotiv|isitiv|ositv|osiciv)a(s?)\\b', 'diapositiva$1'],
  ['\\bdocu(?:emnto|emto|meto|metno|mneto|emento|mnto|menot|mentp|nento)(s?)\\b', 'documento$1'],
  ['\\b(?!necesit|nicecito)n[ei][csz]e[csz]it(o|a|amos|aba|aria)\\b', 'necesit$1'],
  // «el kero inca» is a cup.
  ['\\b(?:ki|qi|kui|qu|k|q)ero\\b', 'quiero', ({ before, word }) => /^(?:k|qu)ero$/i.test(word) && !CLAUSE_START_RE.test(before)],
  ['\\b(?!power[\\s-]?point\\b)(?:p[ao]w?u?er|powe|poer|pwer|powr)\\s?-?(?:point|poin|poit|ponit|pont|pint|poing)\\b', 'powerpoint'],
  [`(\\b${MONEY}\\s*(?:y|e|o|u|,|/|vs\\.?)\\s*(?:(?:mis|los|sus)\\s+)?)gatos\\b`, '$1gastos', ({ whole }) => PETS_RE.test(whole)],
  [`\\bgatos(?=\\s*(?:y|e|o|u|,|/|vs\\.?)\\s*(?:(?:mis|los|sus)\\s+)?${MONEY}\\b|\\s+(?:mensuales|fijos|variables|operativos|administrativos|hormiga)\\b)`, 'gastos', ({ whole }) => PETS_RE.test(whole)],
].map(([pattern, word, isRight]) => ({ pattern: new RegExp(pattern, 'gi'), word, isRight }));

function meantWords(text) {
  const said = String(text == null ? '' : text);
  return MEANT.reduce((read, { pattern, word, isRight }) => read.replace(pattern, (match, ...rest) => {
    const at = rest.findIndex((part) => typeof part === 'number');
    const offset = rest[at];
    if (isRight && isRight({ whole: read, word: match, before: read.slice(Math.max(0, offset - 40), offset), after: read.slice(offset + match.length, offset + match.length + 20) })) return match;
    return word.replace('$1', at > 0 ? rest[0] : '');
  }), said);
}

// ── The verb of an order, one slip away ───────────────────────────────────
// «geenra una imagen», «divuja un gato», and «ocupo un logo», which is «necesito» in Mexico. It may be another word,
// so it only serves to ask what they meant (media-request.js): nobody's words change with it.
const ORDER_VERBS = ['crea', 'creame', 'crear', 'genera', 'generame', 'generar', 'haz', 'hazme', 'hacer', 'dibuja', 'dibujame', 'dibujar', 'disena', 'disename', 'disenar',
  'pinta', 'pintame', 'ilustra', 'ilustrame', 'quiero', 'quisiera', 'necesito', 'dame'];
const SAID_SO = new Map(Object.entries({ as: 'haz', hase: 'haz', hace: 'haz', asme: 'hazme', aser: 'hacer', ocupo: 'necesito', ocupamos: 'necesito' }));

// Real words one letter away: «dime una pintura famosa», «creo un sticker y no se guarda», «piña una rodaja».
const OWN_WORDS = new Set(('ame area brea clear corea cream crean crear creas creer crei creia crema creo creta crew cria crian criar rea rear urea general generan generara genero venera haber hacen hacker haze nacer racer '
  + 'dibujan dibujara dibujo disenan disenara diseno disnea cinta pina pinata pinta pint pintan pinto pinza pista pita punta tinta ilustran ilustre ilustro lustra quiera quiere quieto quisieran necesita necesite '
  + 'came dale dam dama dame damn damp dare date dave dime dome fame game lame name same tame').split(' '));

/** Two letters swapped, or one missing, added or changed. */
function oneSlipAway(typed, word) {
  if (Math.abs(typed.length - word.length) > 1) return false;
  let at = 0;
  while (at < typed.length && typed[at] === word[at]) at += 1;
  if (typed[at] === word[at + 1] && typed[at + 1] === word[at] && typed.slice(at + 2) === word.slice(at + 2)) return true;
  const [left, wanted] = [typed.slice(at), word.slice(at)];
  return word.length > 3 && (left.slice(1) === wanted.slice(1) || left.slice(1) === wanted || left === wanted.slice(1));
}

/** The verb that a word looks like, in lower case and without accents, or null: also when it is one. */
const verbMeant = (word) => (ORDER_VERBS.includes(word) || OWN_WORDS.has(word) ? null : SAID_SO.get(word) || ORDER_VERBS.find((verb) => oneSlipAway(word, verb)) || null);

module.exports = { meantWords, verbMeant };
