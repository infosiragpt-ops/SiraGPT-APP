'use strict';

/**
 * Whether the words painted in a picture are the ones that it had to have, letter by letter.
 *
 * Somebody who knows what a poster should say reads it that way, also when it says
 * «Mistrua». So whoever copies the words is not told what was asked for
 * (picture-review.js), and here what they copied is compared with it.
 */

const UNSURE = '_'; // a letter that could not be told
const LEAST_LONG = 3; // «y», «de»: a copy leaves them out more often than a picture does. Not a number: «7 pm»

const inSmall = (word) => word.toLocaleLowerCase('es');
const inCapitals = (word) => word.toLocaleUpperCase('es');
/**
 * The letters and the digits of a word, with the signs that are inside of a number: «S/25.00» and «s/ 25.00» are the same. So is what
 * each one writes in its own way: «2×1» and «2x1», «Nº» and «N°», «m²» and «m2», «9:00–18:00» and «9:00 - 18:00».
 */
const bare = (word) => word.replace(/^n[°º]/i, 'no').replace(/[°ºª]/g, '').replace(/×/g, 'x').normalize('NFKC')
  .replace(/[^\p{L}\p{N}.,:/]/gu, '')
  .replace(/(?<!\p{N})[.,:/]+|[.,:/]+(?!\p{N})/gu, '');
/** Without the accents; an ñ is another letter, not an accent. */
const toneless = (word) => word.normalize('NFD').replace(/[\u0300-\u0302\u0304-\u036f]/g, '').normalize('NFC');
// What no lettering tells apart: an o and a zero; a capital i, a small l and a one. The i of «Feliz» has its dot, and the L of «FELIZ» its foot.
const SHAPES = { O: '0', o: '0', I: '1', l: '1' };
const shapes = (word) => [...toneless(word)].map((letter) => SHAPES[letter] || inSmall(letter)).join('');

const wordsOf = (text) => String(text || '').split(/\s+/).map((raw) => ({ raw, letters: bare(raw) })).filter(({ letters }) => letters)
  .map(({ raw, letters }) => ({ raw, letters, word: inSmall(letters) }));

/** How many letters are other, missing, left over or the wrong way round. */
function mistakes(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** Whether some words come one after the other in a longer text, whatever the lines and the spaces between them. */
function comesIn(words, { text, ends }) {
  const wanted = words.join('');
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (ends.has(at) && ends.has(at + wanted.length)) return true;
  }
  return false;
}
function strung(words) {
  const ends = new Set([0]);
  let text = '';
  for (const word of words) ends.add((text += word).length);
  return { text, ends };
}

/** A word that was copied, as the one that was wanted when only its lettering is another: «PANADERIA», «l0gro». «LÚCES» is not «Luces». */
function asWanted({ letters, word }, { words, plain, drawn }) {
  if (words.has(word)) return word;
  if (letters === inCapitals(letters) && plain.has(word)) return plain.get(word);
  const same = drawn.get(shapes(letters));
  return same && toneless(same) !== toneless(word) ? same : word;
}
/** The words that were wanted, in the ways in which they may be lettered. */
const lettered = (wanted) => ({
  words: new Set(wanted.map(({ word }) => word)),
  plain: new Map(wanted.map(({ word }) => [toneless(word), word])),
  drawn: new Map(wanted.flatMap(({ letters, word }) => [letters, word, inCapitals(word)].map((way) => [shapes(way), word]))),
});
function isLike(word, other) {
  const most = Math.max(1, Math.floor(word.length * 0.4));
  return Math.abs(word.length - other.length) <= most && mistakes(word, other) <= most;
}

const withoutNumbers = (word) => word.replace(/\d+(?:[.,:]\d+)*/g, '#');
/** «S/ 25» where «S/ 30» had to be: another number, in the only line that has the rest of the text. */
function otherNumber(word, words, strangers) {
  if (!/\d/.test(word)) return null;
  const rest = words.filter((one) => one !== word);
  const same = strangers.filter((one) => withoutNumbers(one.word) === withoutNumbers(word) && (rest.length ? rest.every((other) => one.line.has(other)) : /\p{L}/u.test(word)));
  return same.length === 1 ? same[0] : null;
}

/**
 * The words that are not in a picture as they had to be.
 *
 * @param {string[]} wanted  what it has to say, each text by itself
 * @param {Array<{ text: string, box?: object|null }>} copied  what somebody read in it, line by line, without knowing the others
 * @returns {Array<{ text: string, wrong: Array<{ word: string, read: string|null, box: object|null }> }>}
 *   one for each text that is not right, with its words that are not; `read`: how that word was written, null when it is nowhere.
 */
function wrongWords(wanted, copied) {
  const texts = wanted.map((text) => ({ text, words: wordsOf(text) })).filter(({ words }) => words.length);
  const all = lettered(texts.flatMap(({ words }) => words));
  const marked = !texts.some(({ text }) => text.includes(UNSURE)); // «@pasteles_lucia» has its own
  const read = copied.flatMap(({ text, box = null }) => {
    const line = new Set();
    return wordsOf(text).map((one) => {
      const word = asWanted(one, all);
      line.add(word);
      return { ...one, word, box, line, unsure: marked && one.raw.includes(UNSURE) };
    });
  });
  const whole = strung(read.map(({ word }) => word));
  const strangers = read.filter(({ word }) => !all.words.has(word));
  return texts.flatMap(({ text, words }) => {
    const wantedWords = words.map(({ word }) => word);
    if (comesIn(wantedWords, whole)) return [];
    const wrong = words.flatMap(({ raw, word }) => {
      if (comesIn([word], whole)) return [];
      const near = strangers
        .filter((one) => isLike(word, one.word))
        .sort((a, b) => mistakes(word, a.word) - mistakes(word, b.word))[0] || otherNumber(word, wantedWords, strangers);
      // Nobody could tell: it is not a mistake.
      if (near?.unsure || (!near && word.length < LEAST_LONG && !/\p{N}/u.test(word))) return [];
      return [{ word: raw, read: near?.raw || null, box: near?.box || null }];
    });
    return wrong.length ? [{ text, wrong }] : [];
  });
}

/**
 * The lines of a copy where a text is written, well or badly: the one that has most of it, and then the ones that have something
 * else of it. «Entrada de 9 a 5» has a «de» like «Feria de Lima», and is not one of its lines.
 */
const linesOf = (text, copied) => {
  const words = wordsOf(text).map(({ word }) => word);
  const tells = words.filter((word) => word.length >= LEAST_LONG || /\p{N}/u.test(word));
  const found = new Set();
  return copied
    .map((line) => ({ line, its: wordsOf(line.text) }))
    .map(({ line, its }) => ({ line, has: (tells.length ? tells : words).filter((one) => its.some(({ word }) => (word.length < LEAST_LONG ? one === word : isLike(one, word)))) }))
    .sort((a, b) => b.has.join('').length - a.has.join('').length)
    .filter(({ has }) => {
      const more = has.some((word) => !found.has(word));
      for (const word of has) found.add(word);
      return more;
    })
    .map(({ line }) => line);
};

const QUOTED_RE = /«([^«»]+)»|“([^“”]+)”|"([^"]+)"/g;
/** The texts between quotes: in the words of whoever describes a picture, the ones that are written in it. */
const quotedIn = (text) => [...String(text || '').matchAll(QUOTED_RE)].map((found) => found.slice(1).find(Boolean).trim());

/** «M-i-s-t-u-r-a»: an image model that got a word wrong gets it right when it is spelled. */
const spelled = (word) => [...String(word)].join('-');

module.exports = { wrongWords, wordsOf, linesOf, quotedIn, mistakes, spelled, UNSURE };
