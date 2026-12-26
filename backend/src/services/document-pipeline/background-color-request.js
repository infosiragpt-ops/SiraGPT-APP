'use strict';

const { isColour } = require('../document-request');

// A series/label/accent color is not a request to repaint the whole deck.
// Leave detailed chart styling to the selected model and native chart options.
const LOCAL_TARGET_RE = /\b(?:gr[aá]fic[ao]s?|charts?|series?|barras?|columnas?|l[ií]neas?|leyendas?|ejes?|t[ií]tulos?|textos?|tablas?|celdas?|paleta|acentos?|multicolor|combinaci[oó]n)\b/i;
const COLOR_TOKEN = '(#[0-9a-fA-F]{6}(?![0-9a-fA-F])|[a-záéíóúñ]+)';
const BACKGROUND_RE = new RegExp(`\\b(?:fondo|background)(?:\\s+(?:general|global|de\\s+(?:(?:la|las|el|los)\\s+)?(?:presentaci[oó]n|pptx?|diapositivas?|slides?|deck)))?\\s*(?::|=)?\\s*(?:(?:de\\s+)?color\\s+|en\\s+|de\\s+)?${COLOR_TOKEN}`, 'gi');

const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const wordSet = (words) => new Set(words.split(' '));
const CALLED = wordSet('el la lo los las un una uno ese esa este esta the that all todo de del color colores colors colour colours tono tonos fondo fondos background');
// «ya no la quiero rosada», «en vez de azul», «ni verde», «quita el rojo»: the colour that goes.
const NOT_THAT = wordSet('no ni nada sin menos excepto not without vez lugar instead');
const SAID_OF_IT_RE = /^(?:me|te|se|le|it|in|en|of|que|mas|muy|tan|gust\w+|quier\w+|queri\w+|pedi\w*|dij\w+|sean?|est[ea]n?|eran?|es|pong\w+|hag\w+|dej\w+|us\w+|want|like|be)$/;
const TAKES_OUT_RE = /^(?:quit|sac|elimin|borr|remov)/;
// «cambia el rosado por azul», «de rosado a azul», «reemplaza el rosado con azul».
const FROM_RE = /^(?:from|desde|(?:cambi|pas|chang|turn|convert|conviert|reemplaz|sustitu)\w*)$/;
const REPLACES_RE = /^(?:reemplaz|sustitu|replac|swap)/;
const GRADIENT_RE = /\b(?:degrad|gradien|difumin)\w*/;
const SHADE_RE = /^(?:pastel|neon)/;

/**
 * The colours of a message, in order, and whether each is the one that it
 * leaves behind: «cambia el rosado (old) por azul». Word by word: a pattern
 * of repeated words takes forever with a long text.
 */
function coloursOf(text) {
  const said = fold(text);
  const words = [...said.matchAll(/#[0-9a-f]{6}(?![0-9a-f])|[a-z]+/g)].map(({ 0: word, index }) => ({ word, from: index, to: index + word.length }));
  /** Whether nothing but a space parts that word from the one before. */
  const follows = (at) => at > 0 && !said.slice(words[at - 1].to, words[at].from).trim();
  const colours = words.flatMap(({ word }, at) => (word.startsWith('#') || (isColour(word) && !SHADE_RE.test(word)) ? [at] : []));
  const fades = GRADIENT_RE.test(said);
  return colours.map((at, turn) => {
    // «el rosado», «el color del fondo rosado»: from its first word, and what is before it.
    let first = at;
    let of = false;
    while (follows(first) && CALLED.has(words[first - 1].word)) {
      first -= 1;
      of ||= /^del?$/.test(words[first].word);
    }
    const before = follows(first) ? words[first - 1].word : '';
    let not = first;
    while (follows(not) && !NOT_THAT.has(words[not - 1].word) && (CALLED.has(words[not - 1].word) || SAID_OF_IT_RE.test(words[not - 1].word))) not -= 1;
    const refused = follows(not) && NOT_THAT.has(words[not - 1].word);
    // «por azul», «a un azul», «con el azul».
    const next = colours[turn + 1];
    let joins = at + 1;
    while (joins < next && follows(joins) && (joins === at + 1 || CALLED.has(words[joins].word))) joins += 1;
    const join = next !== undefined && next > at + 1 && joins === next && follows(next) ? words[at + 1].word : '';
    const replaced = join === 'por' || (/^(?:con|with)$/.test(join) && REPLACES_RE.test(before))
      || (/^(?:al?|to|hacia)$/.test(join) && (of || FROM_RE.test(before)) && !fades);
    return { ...words[at], old: replaced || refused || TAKES_OUT_RE.test(before) };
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
