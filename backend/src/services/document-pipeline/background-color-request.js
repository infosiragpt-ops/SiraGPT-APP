'use strict';

const { isColour } = require('../document-request');

// A series/label/accent color is not a request to repaint the whole deck.
// Leave detailed chart styling to the selected model and native chart options.
const LOCAL_TARGET_RE = /\b(?:gr[aá]fic[ao]s?|charts?|series?|barras?|columnas?|l[ií]neas?|leyendas?|ejes?|t[ií]tulos?|textos?|tablas?|celdas?|paleta|acentos?|multicolor|combinaci[oó]n)\b/i;
const COLOR_TOKEN = '(#[0-9a-fA-F]{6}(?![0-9a-fA-F])|[a-záéíóúñ]+)';
const BACKGROUND_RE = new RegExp(`\\b(?:fondo|background)(?:\\s+(?:general|global|de\\s+(?:(?:la|las|el|los)\\s+)?(?:presentaci[oó]n|pptx?|diapositivas?|slides?|deck)))?\\s*(?::|=)?\\s*(?:(?:de\\s+)?color\\s+|en\\s+|de\\s+)?${COLOR_TOKEN}`, 'gi');

const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const CALLED = '(?:(?:el|la|l[oa]s?|un[oa]?|ese|esa|este|esta|the|that|all|todo|del?|colou?r(?:es|s)?|tonos?|fondos?|background)\\s+)*';
// «ya no la quiero rosada», «en vez de azul», «ni verde», «quita el rojo»: the colour that goes.
const NOT_THAT_RE = new RegExp(`(?:^|[^a-z])(?:no|ni|nada|sin|menos|excepto|not?|without|(?:en\\s+)?(?:vez|lugar)|instead)\\s+(?:(?:me|te|se|le|it|in|en|of|que|mas|muy|tan|gust\\w+|quier\\w+|queri\\w+|pedi\\w*|dij\\w+|sean?|est[ea]n?|eran?|es|pong\\w+|hag\\w+|dej\\w+|us\\w+|want|like|be)\\s+|${CALLED})*$`);
const TAKES_OUT_RE = new RegExp(`(?:^|[^a-z])(?:quit|sac|elimin|borr|remov)\\w*\\s+${CALLED}$`);
// «cambia el rosado por azul», «de rosado a azul», «reemplaza el rosado con azul».
const FOR_RE = new RegExp(`^\\s+por\\s+${CALLED}$`);
const TO_RE = new RegExp(`^\\s+(?:al?|to|hacia)\\s+${CALLED}$`);
const FROM_RE = new RegExp(`(?:^|[^a-z])(?:del?|from|desde|(?:cambi|pas|chang|turn|convert|conviert|reemplaz|sustitu)\\w*)\\s+${CALLED}$`);
const WITH_RE = new RegExp(`^\\s+(?:con|with)\\s+${CALLED}$`);
const REPLACES_RE = new RegExp(`(?:^|[^a-z])(?:reemplaz|sustitu|replac|swap)\\w*\\s+${CALLED}$`);
const GRADIENT_RE = /\b(?:degrad|gradien|difumin)\w*/;
const SHADE_RE = /^(?:pastel|neon)/;

/** The colours of a message, in order, and whether each is the one that it leaves behind: «cambia el rosado (old) por azul». */
function coloursOf(text) {
  const said = fold(text);
  const found = [...said.matchAll(/#[0-9a-f]{6}(?![0-9a-f])|[a-z]+/g)].map(({ 0: word, index }) => ({ word, from: index, to: index + word.length }))
    .filter(({ word }) => word.startsWith('#') || (isColour(word) && !SHADE_RE.test(word)));
  return found.map((colour, at) => {
    const before = said.slice(0, colour.from);
    const between = found[at + 1] && said.slice(colour.to, found[at + 1].from);
    const replaced = between !== undefined && (FOR_RE.test(between) || (WITH_RE.test(between) && REPLACES_RE.test(before))
      || (TO_RE.test(between) && FROM_RE.test(before) && !GRADIENT_RE.test(said)));
    return { ...colour, old: replaced || NOT_THAT_RE.test(before) || TAKES_OUT_RE.test(before) };
  });
}

/** The colours that a message asks for. */
const coloursAsked = (text) => coloursOf(text).filter(({ old }) => !old).map(({ word }) => word);

/** The message without the colours that it leaves behind. */
function withoutOldColours(text) {
  const prompt = String(text || '').normalize('NFC');
  const old = coloursOf(prompt).filter((colour) => colour.old);
  if (!old.length || fold(prompt).length !== prompt.length) return prompt;
  return old.reduceRight((rest, { from, to }) => `${rest.slice(0, from)}${rest.slice(to)}`, prompt);
}

function backgroundColorRequest(text) {
  const prompt = withoutOldColours(text);
  if (!LOCAL_TARGET_RE.test(prompt)) return prompt;
  // Explicit whole-canvas backgrounds can coexist with any number of series
  // colors. Ignore a plot-specific background and negated instructions.
  for (const match of prompt.matchAll(BACKGROUND_RE)) {
    const prefix = prompt.slice(Math.max(0, match.index - 70), match.index);
    const localBackground = /(?:gr[aá]fic[ao]|chart|plot|[aá]rea de trazado)\s+(?:con\s+|de\s+)?$/i.test(prefix);
    const negated = /\b(?:sin|no|evita|excepto)\s+$/i.test(prefix);
    const suffix = prompt.slice(match.index + match[0].length, match.index + match[0].length + 50);
    if (!localBackground && !negated && !/^\s+(?:de|del)\s+(?:(?:la|el)\s+)?(?:gr[aá]fic[ao]|chart|plot)\b/i.test(suffix)) {
      return match[1];
    }
  }
  return '';
}

module.exports = { backgroundColorRequest, coloursAsked };
