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
const CLEAR = 5; // letters: a shorter word is like some other one of any poster, «casa» like «cada»

const inSmall = (word) => word.toLocaleLowerCase('es');
const inCapitals = (word) => word.toLocaleUpperCase('es');
const hasNumber = (word) => /\p{N}/u.test(word);
const DATE_RE = /(?<![\d.,:/-])(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?![.,:/-]?\d)/g;
/** Numbers as they are said, however each one writes them: «7:00» and «07» are «7», «25.00» is «25», «1,500» is «1.500» and «14.03.27» is «14/3/2027». */
const asSaid = (text) => text.replace(DATE_RE, (_, day, month, year) => `${day}/${month}/${year.padStart(4, '20')}`).replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, '').replace(/(?<=\d)[.,:]0{1,2}(?!\d)/g, '').replace(/(?<=\d)[.,:](?=\d)/g, '.')
  .replace(/(?<![\p{L}\p{N}.])0(?=[1-9](?!\d))/gu, '');
/**
 * The letters and the digits of a word, with the signs that are inside of a number: «S/25.00» and «s/ 25» are the same. So is what
 * each one writes in its own way: «2×1» and «2x1», «Nº» and «N°», «m²» and «m2», «9:00–18:00» and «9 - 18».
 */
const bare = (word) => asSaid(word.replace(/^n[°º]/i, 'no').replace(/^s\/\.?(?=\W*\d)/i, '').replace(/[°ºª]/g, '').replace(/×/g, 'x').normalize('NFKC'))
  .replace(/[^\p{L}\p{N}.,:/]/gu, '')
  .replace(/(?<!\p{N})[.,:/]+|[.,:/]+(?!\p{N})/gu, '');
/** Without the accents; an ñ is another letter, not an accent. */
const toneless = (word) => word.normalize('NFD').replace(/[\u0300-\u0302\u0304-\u036f]/g, '').normalize('NFC');
// What no lettering tells apart: an o and a zero; a capital i, a small l and a one. The i of «Feliz» has its dot, and the L of «FELIZ» its foot.
const SHAPES = { O: '0', o: '0', I: '1', l: '1' };
const shapes = (word) => [...toneless(word)].map((letter) => SHAPES[letter] || inSmall(letter)).join('');

// A telephone is one word, in whatever groups it is written, and so is «S/ 1 200». «9:00-18:00» and «7pm» are two, like «9 am - 6 pm» and «7 pm».
const [SPACE, HYPHEN] = ['\u2060', '\u2061'];
// Nor is the year before it a part of one: «marzo 2027 987 654 321».
const TELEPHONE_RE = /(?<![\d+])(?!\d{2,4}(?:[ -]\d{3}){3}(?!\d))(?:\d{2,4}[ -]\d{3,4}[ -]\d{3,4}|\d{3,4}[ -]\d{4})(?!\d)/g;
const parted = (text) => text.replace(TELEPHONE_RE, (number) => number.replace(/ /g, SPACE).replace(/-/g, HYPHEN))
  .replace(/(?<=(?:\bs\/\.?|[$€£]) *\d{1,3}) (?=\d{3}(?![\d\u2060\u2061]))/gi, SPACE)
  .replace(/(?<=\d)(?=[ap]\.?m\b)|(?<=\d|\d *[ap]\.?m\.?)[-–—](?=\d)/gi, ' ');
const isSign = (raw) => /^(?:s\/\.?|[$€£%])$/i.test(raw);
/** What is written in a text, piece by piece: the comma of «14,» is not of the word. */
const piecesOf = (text) => parted(String(text || '')).split(/[\s"«»“”()]+|(?<![,;:])[,;:]+(?=\s|$)/).filter(Boolean)
  .map((raw) => ({ raw: raw.replaceAll(SPACE, ' ').replaceAll(HYPHEN, '-'), letters: bare(raw) })).filter(({ raw, letters }) => letters || isSign(raw))
  .map((one) => ({ ...one, word: inSmall(one.letters) }));

const PART_OF_DAY_RE = /^(?:mañana|tarde|noche|madrugada|morning|afternoon|evening|night)$/;
const HOURS_RE = /^(?:h|hrs?|horas?|hours?)$/;
const MONEY_RE = /^(?:soles|pesos|euros|d[oó]lares|dollars)$/;
const MONTH = 'ene(?:ro)?|feb(?:rero|ruary)?|mar(?:zo|ch)?|abr(?:il)?|may(?:o)?|jun(?:io|e)?|jul(?:io|y)?|ago(?:sto)?|se[pt](?:t?iembre|tember)?|oct(?:ubre|ober)?|nov(?:iembre|ember)?|dic(?:iembre)?|jan(?:uary)?|apr(?:il)?|aug(?:ust)?|dec(?:ember)?';
const MONTH_RE = new RegExp(`^(?:${MONTH})$`);
const DAY_RE = new RegExp(`^(?:${MONTH}|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$`);
// «a las 5 de la tarde» is «5:00 PM», and «25 soles» is «S/ 25»: after a number, it is no mistake that they are nowhere.
const isOfNumber = (word) => [/^[ap]m$/, PART_OF_DAY_RE, HOURS_RE, MONEY_RE].some((re) => re.test(word));

const NUMBER_RE = new RegExp(`\\d|(?<!\\p{L})(?:${[
  'dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veint\\p{L}+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien(?:to)?|mil|mitad|doble|mediod[ií]a|medianoche',
  'two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half|double|twice|noon|midnight',
].join('|')})(?!\\p{L})`, 'iu');
/** Whether somebody says a number, in digits or in words: «a las siete de la noche», «al doble». */
const saysANumber = (text) => NUMBER_RE.test(text);

/** Which half of the day an hour is of, by what is next to it: «am» or «pm», «h» when it does not say it, and nothing when it does not say that it is an hour of the day. */
function clockOf(words, index) {
  const at = (by) => words[index + by]?.word || '';
  const { raw = '', word = '' } = words[index] || {};
  if (!hasNumber(word)) return '';
  const part = /^(?:de|in|at)$/.test(at(1)) && [at(2), at(3)].find((said) => PART_OF_DAY_RE.test(said));
  const half = [at(1), at(1) + at(2)].find((said) => /^[ap]m$/.test(said)) || (part && (/^(?:mañana|madrugada|morning)$/.test(part) ? 'am' : 'pm'));
  if (half) return half;
  if (!/\d:\d/.test(raw) && !(at(-2) === 'a' && /^las?$/.test(at(-1)))) return '';
  return word >= 13 ? 'pm' : 'h';
}
const TO_RE = /^(?:al?|to|hasta)$/;
/** What a number is, by what is next to it, or nothing. */
function kindOf(words, index) {
  const { raw, word } = words[index];
  const at = (by) => words[index + by]?.word || '';
  if (!hasNumber(word)) return '';
  // «24 horas» may be how long something takes. In «de 5 a 7 pm» both are hours.
  if (clockOf(words, index) || HOURS_RE.test(at(1)) || (TO_RE.test(at(1)) && clockOf(words, index + 2))) return 'hour';
  if (/%$/.test(raw)) return '%';
  if (/^s\/|[$€£]/i.test(raw) || MONEY_RE.test(at(1))) return 'price';
  const isDay = /^\d{1,2}$/.test(word) && (DAY_RE.test(at(-1)) || MONTH_RE.test(at(1)) || (/^(?:de|of)$/.test(at(1)) && MONTH_RE.test(at(2))));
  return isDay || /^\d{1,2}\/\d{1,2}(?:\/\d+)?$/.test(word) ? 'date' : '';
}
/** The words that some pieces are, and what each number is. «S/ 25» and «20 %» are one word, also with the sign in another line. */
function wordsIn(pieces) {
  const isNumberAt = (index) => hasNumber(pieces[index]?.word || '');
  const isAfter = (index) => /^[%€]$/.test(pieces[index]?.raw) && isNumberAt(index - 1);
  const isBefore = (index) => isSign(pieces[index]?.raw) && !isAfter(index) && isNumberAt(index + 1);
  const words = pieces.flatMap((one, index) => (isAfter(index) || isBefore(index) || !one.word ? []
    : [{ ...one, raw: [isBefore(index - 1) && isNumberAt(index) && pieces[index - 1].raw, one.raw, isAfter(index + 1) && pieces[index + 1].raw].filter(Boolean).join(' ') }]));
  const all = words.map((one, index) => ({ ...one, kind: kindOf(words, index), clock: clockOf(words, index) }));
  const at = (index) => all[index]?.word || '';
  // «8 am a 7 pm» is «8 am - 7 pm», and «a las 7 pm» is «7 pm».
  const isJoint = (index) => Boolean(all[index + 1]?.clock) && ((TO_RE.test(at(index)) && [hasNumber, isOfNumber].some((is) => is(at(index - 1)))) || (at(index - 1) === 'a' && /^las?$/.test(at(index))));
  return all.filter((_, index) => !isJoint(index) && !(at(index) === 'a' && /^las?$/.test(at(index + 1)) && isJoint(index + 1)));
}
/**
 * The words of a text.
 * @param {string} text
 * @returns {Array<{ raw: string, letters: string, word: string, kind: ''|'hour'|'date'|'price'|'%', clock: string }>}  `kind`: what a number is. The 7 of «7 pm» is not the one of «Sábado 7»
 */
const wordsOf = (text) => wordsIn(piecesOf(text));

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
  const most = word.length > 1 ? Math.max(1, Math.floor(word.length * 0.4)) : 0;
  return Math.abs(word.length - other.length) <= most && mistakes(toneless(word), toneless(other)) <= most;
}
const isTelling = (word) => word.length >= LEAST_LONG || hasNumber(word);
const lettersOf = (word) => [...new Set(toneless(word))].sort().join('');
/**
 * «Yolita» for «Yolyta», «Lius» for «Luis», or a telephone with two digits the wrong way round: whoever wrote it slipped. Of «7 pm» and «8 pm»
 * nobody can say that, nor of a short word with other letters: «casa» is like «cada».
 */
const isSlipOf = (word, other) => (hasNumber(word) ? /\d{3}/.test(word) : word.length >= CLEAR || lettersOf(word) === lettersOf(other)) && mistakes(toneless(word), toneless(other)) < 2;

/** «17:30» and «5:30 PM», and «0:30» and «12:30 am». */
function isSameHour(one, other) {
  if (![one, other].every(({ word, kind }) => kind === 'hour' && /^\d{1,2}(?:\.\d\d)?$/.test(word)) || !(one.clock || other.clock)) return false;
  const [early, late] = [one, other].sort((a, b) => a.word - b.word);
  return Math.round(100 * (late.word - early.word)) === 1200 && (early.word < 1 ? late.clock === 'am' : early.clock !== 'am');
}
/** An hour and a price, though the number is the same. */
const isOther = (one, other) => Boolean(one.kind && other.kind) && one.kind !== other.kind;
/** The words of a text that tell which one it is, for a number of it. */
const tellsOf = (its, number) => its.filter((word) => word !== number && isTelling(word) && !isOfNumber(word));
/**
 * Whether a number of a picture is the one of a text, and not the same one of another thing: «más de 20 años» is not the price of a dish. What it is
 * tells it, and the words that are with it.
 * @param {{ word: string, kind: string }} one
 * @param {{ word: string, kind: string, line: Set<string> }} there  the one of the picture, and the words of its line
 * @param {string[]} its  the words of the text
 */
function isTheOne(one, there, its) {
  const tells = tellsOf(its, one.word);
  if (isOther(one, there) || (/m$/.test(one.clock) && /m$/.test(there.clock) && one.clock !== there.clock)) return false;
  return tells.some((word) => there.line.has(word))
    || (one.kind === there.kind && (tells.every(hasNumber) || [...there.line].every((word) => word === there.word || !isTelling(word) || isOfNumber(word))));
}

/** The words of a picture, strung together: whatever the lines and the spaces between them, a text that is written in it comes in there. */
function strung(read) {
  const ends = new Map([[0, 0]]);
  let text = '';
  read.forEach(({ word }, index) => ends.set((text += toneless(word)).length, index + 1));
  return { read, text, ends };
}
// «QUE» is «qué» and «que»: capitals may go without their accents.
const isPlain = (letters) => letters === inCapitals(letters) && letters === toneless(letters);
/** Each run of words of a picture that says some others. */
function runsOf(its, { read, text, ends }) {
  const wanted = its.join('');
  const plain = toneless(wanted);
  const runs = [];
  for (let at = plain ? text.indexOf(plain) : -1; at >= 0; at = text.indexOf(plain, at + 1)) {
    const run = ends.has(at) && ends.has(at + plain.length) ? read.slice(ends.get(at), ends.get(at + plain.length)) : [];
    let from = 0;
    if (run.length && run.every(({ word, letters }) => word === wanted.slice(from, from += word.length) || isPlain(letters))) runs.push(run);
  }
  return runs;
}
// «@bodegayolita» has the letters of the name of the shop, and is not its title.
const isHandle = ({ raw }) => /^[@#]/.test(raw);
/** Each place of a picture where a text is, whole and right. The 20 of «más de 20 años» is not «S/ 20». */
function placesOf(words, whole) {
  const its = words.map(({ word }) => word);
  return runsOf(its, whole).filter((run) => (words.some(isHandle) || !run.some(isHandle)) && run.every((there) => {
    const same = words.filter(({ word }) => word === there.word);
    return !same.length || same.some((one) => !one.kind || one.kind === there.kind || (!there.kind && tellsOf(its, one.word).length > 0));
  }));
}

/** «#» for a number, whichever it is, and another sign for a telephone. */
const shapeOf = (word) => word.replace(/\d+(?:\.\d+)*/g, (digits) => (digits.length > 5 ? '☎' : '#'));
/**
 * What is written where a word had to be, or nothing when nobody can tell. Another number, or a short word, is in any poster: the 20 of
 * «Entrada S/ 20» is not the 10 of «10 pm» badly written. It is the one that goes with the rest of its text, or that is by itself.
 *
 * @param {object} one
 * @param {string[]} rest  the other words of its text
 * @param {object[]} strangers  what is in the picture and is not of this text, nor of another one
 * @param {Set<string>} wanted  every word that the picture had to have
 * @returns {{ found: object, place: 1|2|3 }|undefined}
 */
function writtenInstead(one, rest, strangers, wanted) {
  const isNumber = hasNumber(one.word);
  const near = strangers.filter((other) => other.word !== one.word && (!isNumber || (hasNumber(other.word) && !isOther(one, other)))).flatMap((other) => {
    const [like, isSameShape] = [isLike(one.word, other.word), isNumber && shapeOf(one.word) === shapeOf(other.word)];
    // «S/ 25» is another one of what «S/ 30» is, and «15%» of what «30%» is.
    const isSame = isSameShape && one.kind === other.kind && (Boolean(one.kind) || rest.length > 0 || shapeOf(one.word) !== '#');
    if (!like && !isSame && !isSameShape) return [];
    const goesWithIt = rest.length > 0 && (rest.some((word) => isTelling(word) && other.line.has(word)) || rest.every((word) => other.line.has(word)));
    const isByItself = () => (like || isSame) && [...other.line].every((word) => word === other.word || !isTelling(word) || isOfNumber(word) || [...wanted].some((said) => isLike(said, word)));
    const isClear = isNumber ? !rest.length && (isSame || (like && one.word.length >= LEAST_LONG)) : isSlipOf(one.word, other.word);
    const place = goesWithIt ? 3 : isByItself() ? 2 : Number(isClear || (like && other.unsure));
    return place ? [{ found: other, place, by: 4 * place + 2 * isSame + like, off: mistakes(one.word, other.word) }] : [];
  }).sort((a, b) => b.by - a.by || a.off - b.off);
  const best = near.filter(({ by }) => by === near[0].by);
  // With a price in each of two lines, nobody knows which one it is.
  return best.find(({ found }) => found.unsure) || (isNumber && best.some(({ found }) => found.line !== best[0].found.line) ? undefined : best[0]);
}

/**
 * The words of a text that are not in a picture as they had to be.
 *
 * @param {string} text
 * @param {Array<{ text: string, box?: object|null }>} copied  what somebody read in the picture, line by line, without knowing it
 * @param {string[]} [others]  what else it has to say
 * @returns {Array<{ word: string, read: string|null, box: object|null }>}  `read`: how that word was written, null when it is nowhere
 */
function wrongWords(text, copied, others = []) {
  const words = wordsOf(text);
  const its = words.map(({ word }) => word);
  const besides = others.map(wordsOf).map((other) => (other.map(({ word }) => word).join(' ') === its.join(' ') ? [] : other));
  const all = lettered([words, ...besides].flat());
  const hourOf = (one, wanted) => ((one.clock === 'pm' && wanted.find((its) => its.word >= 13 && isSameHour(its, one)))
    || wanted.find(({ word }) => word === one.word) || wanted.find((its) => isSameHour(its, one)))?.word;
  const read = wordsIn(copied.flatMap((line) => piecesOf(line.text).map((one) => ({ ...one, at: line }))))
    .map((one) => ({ ...one, word: (one.kind === 'hour' && (hourOf(one, words) || hourOf(one, besides.flat()))) || asWanted(one, all), box: one.at.box || null, unsure: one.raw.includes(UNSURE) }));
  const lines = new Map(copied.map((line) => [line, new Set()]));
  for (const one of read) one.line = lines.get(one.at).add(one.word);
  const whole = strung(read);
  // What is another text, whole and right, has nothing of this one: «Sábado 14 de marzo», beside «Sábado 21 de marzo».
  const [taken, pending] = [new Set(), new Set()];
  besides.forEach((other, index) => {
    // Of one that is there twice, the other one may be this one badly written. They are read in the order of the list.
    const place = placesOf(other, whole).at(index > others.indexOf(text) ? -1 : 0);
    if (place) place.forEach((one) => taken.add(one));
    else other.forEach(({ word }) => pending.add(word));
  });
  if (placesOf(words, whole).some((place) => !place.every((one) => taken.has(one)))) return [];
  const inHandle = runsOf(its, whole).length > 0;
  const used = new Set();
  const left = words.map((one, index) => ({ one, index, there: runsOf([one.word], whole).filter(([there]) => !isOther(one, there) && (isHandle(one) || !isHandle(there))) })).filter(({ one, there }) => {
    const here = there.find((run) => !run.some((it) => taken.has(it) || used.has(it)) && (!hasNumber(one.word) || isTheOne(one, run[0], its)));
    here?.forEach((it) => used.add(it));
    return !here;
  });
  // What another text still has to say may be there because of it, unless it is in a line of this one.
  let strangers = read.filter((one) => !taken.has(one) && !used.has(one) && (hasNumber(one.word) || !its.includes(one.word))
    && (!pending.has(one.word) || its.some((word) => isTelling(word) && one.line.has(word))));
  return left.flatMap(({ one: { raw, word }, one, index, there }) => {
    const { found, place } = writtenInstead(one, its.filter((_, at) => at !== index), strangers, all.words) || {};
    // It is somewhere else, and nothing else is in its place.
    if ((there.length && !(place > 1)) || (!found && inHandle)) return [];
    strangers = strangers.filter((other) => other !== found);
    // Nobody could tell: it is not a mistake. «@pasteles_lucia» has a _ of its own.
    if ((found?.unsure && !raw.includes(UNSURE)) || (!found && (!isTelling(word) || (isOfNumber(word) && its.slice(0, index).some(hasNumber))))) return [];
    return [{ word: raw, read: found?.raw || null, box: found?.box || null }];
  });
}

/**
 * The lines of a copy where a text is written, well or badly: the one that has most of it, and then the ones that have something
 * else of it. «Entrada de 9 a 5» has a «de» like «Feria de Lima», and is not one of its lines. Nor is one that is another text, whole and right.
 */
const linesOf = (text, copied, others = []) => {
  const words = wordsOf(text);
  const its = words.map(({ word }) => word);
  const tells = words.filter(({ word }) => isTelling(word));
  const plain = (said) => wordsOf(said).map(({ word }) => toneless(word)).join(' ');
  const free = copied.filter((line) => plain(line.text).includes(plain(text)) || !others.some((other) => plain(other) === plain(line.text)));
  const found = new Set();
  return (free.length ? free : copied)
    .map((line) => ({ line, said: wordsOf(line.text) }))
    .map(({ line, said }) => {
      const inIt = new Set(said.map(({ word }) => word));
      const isIn = (one) => said.some((other) => (one.word.length < LEAST_LONG && !hasNumber(one.word) ? one.word === other.word : isLike(one.word, other.word))
        && (!hasNumber(one.word) || isTheOne(one, { ...other, line: inIt }, its)));
      return { line, has: (tells.length ? tells : words).filter(isIn).map(({ word }) => word) };
    })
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
const spelled = (word) => [...String(word).replace(/\s/g, '')].join('-');

module.exports = { wrongWords, wordsOf, linesOf, isSameHour, isOther, saysANumber, quotedIn, asSaid, toneless, isSlipOf, mistakes, spelled };
