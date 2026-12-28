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
/** Numbers as they are said, however each one writes them: «7:00» and «07» are «7», «25.00» is «25» and «1,500» is «1.500». */
const asSaid = (text) => text.replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, '').replace(/(?<=\d)[.,:]0{1,2}(?!\d)/g, '').replace(/(?<=\d)[.,:](?=\d)/g, '.')
  .replace(/(?<![\p{L}\p{N}.])0(?=[1-9](?!\d))/gu, '');
// What each one writes in its own way.
const SAME_WAYS = [
  [/^(\d{1,2})[^\p{L}\p{N},:]+(\d{1,2})[^\p{L}\p{N},:]+(?:20)?(\d\d)$/u, '$1/$2/20$3'], // «14.03.27», «14 | 03 | 2027»
  [/^(de|a)l$/i, '$1'],
  [/^(?:n\.?[°º]|no\.|nro\.?)$/i, 'n'], // «Nº», «N.º», «No.», «Nro.»
  [/^(?:[s$]\/\.?|us\$)(?=\W*\d)/i, ''],
  [/^(\d{1,2})h(?=\d\d$)/i, '$1:'], // «19h30»
  [/^(\d{1,2})(?:st|nd|rd|th|er|[rdtmvn][oa])\.?$/i, '$1'], // «14th», «1ro», «2da»
  [/(?<=\d)[.,]?(?=[\u2070\u00b9\u00b2\u00b3\u2074-\u2079]{2}$)/, '.'], // «S/ 9⁹⁰», with its cents up there
  [/^(se)(?=tiembre$)/i, '$1p'],
  [/^(?:https?:\/\/(?:www\.)?|www\.)/i, ''],
  [/[°ºª]/g, ''],
  [/×/g, 'x'],
];
/**
 * The letters and the digits of a word, with the signs that are inside of a number: «S/25.00» and «s/ 25» are the same, and so are «2×1» and
 * «2x1», «½» and «1/2», or «9:00–18:00» and «9 - 18».
 */
const bare = (word) => asSaid(SAME_WAYS.reduce((all, [way, same]) => all.replace(way, same), word).normalize('NFKC').replace(/\u2044/g, '/'))
  .replace(/[^\p{L}\p{N}.,:/]/gu, '')
  .replace(/(?<!\p{N})[.,:/]+|[.,:/]+(?!\p{N})/gu, '');
/** Without the accents; an ñ is another letter, not an accent. */
const toneless = (word) => word.normalize('NFD').replace(/[\u0300-\u0302\u0304-\u036f]/g, '').normalize('NFC');
// What no lettering tells apart: an o and a zero; a capital i, a small l and a one. The i of «Feliz» has its dot, and the L of «FELIZ» its foot.
const SHAPES = { O: '0', o: '0', I: '1', l: '1' };
const shapes = (word) => [...toneless(word)].map((letter) => SHAPES[letter] || inSmall(letter)).join('');

// A telephone is one word, in whatever groups it is written, and so are «S/ 1 200» and «14 · 03 · 2027». «9:00-18:00» and «7pm» are two, like «9 am - 6 pm» and «7 pm».
const [SPACE, HYPHEN] = ['\u2060', '\u2061'];
const asOne = (text) => text.replace(/ /g, SPACE).replace(/-/g, HYPHEN);
// Its year is one of these: «36 / 38 / 40» are three sizes.
const DATE_RE = /(?<![\d.,:/-])(?:0?[1-9]|[12]\d|3[01]) ?([./·•|–—-]) ?(?:0?[1-9]|[12]\d|3[01]) ?\1 ?(?:20)?[23]\d(?![.,:/-]?\d)/g;
// Nor is the year before it a part of one: «marzo 2027 987 654 321».
const TELEPHONE_RE = /(?<![\d+])(?!\d{2,4}(?:[ -]\d{3}){3}(?!\d))(?:\d{2,4}[ -]\d{3,4}[ -]\d{3,4}|\d{3,4}[ -]\d{4})(?!\d)/g;
const parted = (text) => text.replace(DATE_RE, asOne).replace(TELEPHONE_RE, asOne)
  .replace(/(?<=(?:\bs\/\.?|[$€£]) *\d{1,3}) (?=\d{3}(?![\d\u2060\u2061]))|(?<=(?<!\d)\d{1,3}) (?=\d{3} +(?:soles|pesos|euros|d[oó]lares|dollars)\b)/gi, SPACE)
  .replace(/(?<=\d{4})\/(?=[\d\u2060\u2061]{6})/g, ' ')
  .replace(/(?<=\d)(?=(?:[ap]\.?m|h(?:rs?|oras?|ours?)?)\b|[\u00bc-\u00be])|(?<=\bn\.?[°º])(?=\d)|(?<=\d|\d *[ap]\.?m\.?)[-–—](?=\d)/gi, ' ');
const isSign = (raw) => /^(?:[s$]\/\.?|(?:us)?\$|[€£%])$/i.test(raw);
/** What is written in a text, piece by piece: the comma of «14,» is not of the word. */
const piecesOf = (text) => parted(String(text || '')).split(/[\s"«»“”()]+|(?<![,;:])[,;:]+(?=\s|$)/).filter(Boolean)
  .map((raw) => ({ raw: raw.replaceAll(SPACE, ' ').replaceAll(HYPHEN, '-'), letters: bare(raw) })).filter(({ raw, letters }) => letters || isSign(raw))
  .map((one) => ({ ...one, word: inSmall(one.letters) }));

const PART_OF_DAY_RE = /^(?:mañana|mediod[ií]a|tarde|noche|madrugada|morning|afternoon|evening|night)$/;
const HOURS_RE = /^(?:h|hrs?|horas?|hours?)$/;
const MONEY_RE = /^(?:soles|pesos|euros|d[oó]lares|dollars)$/;
const MONTH = 'ene(?:ro)?|feb(?:rero|ruary)?|mar(?:zo|ch)?|abr(?:il)?|may(?:o)?|jun(?:io|e)?|jul(?:io|y)?|ago(?:sto)?|se[pt](?:t?iembre|tember)?|oct(?:ubre|ober)?|nov(?:iembre|ember)?|dic(?:iembre)?|jan(?:uary)?|apr(?:il)?|aug(?:ust)?|dec(?:ember)?';
const WEEKDAY = 'lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?';
const [MONTH_RE, WEEKDAY_RE, DAY_RE] = [MONTH, WEEKDAY, `${MONTH}|${WEEKDAY}`].map((names) => new RegExp(`^(?:${names})$`));
// «a las 5 de la tarde» is «5:00 PM», and «25 soles» is «S/ 25»: after a number, it is no mistake that they are nowhere.
const isOfNumber = (word) => [/^[ap]m$/, PART_OF_DAY_RE, HOURS_RE, MONEY_RE].some((re) => re.test(word));
// In «Fecha: 14/03 Hora: 7 pm» it is of the number that comes after it. Only «1 hora» is one.
const isInHours = (number, word, next) => HOURS_RE.test(word) && (word !== 'hora' || (number === '1' && !hasNumber(next)));
// Each money by its sign and by its name. «$/ 25» is «S/ 25», copied by somebody who does not know that sign.
const MONEYS = [['soles', /^[s$]\//i, /^soles$/], ['euros', /€/, /^euros$/], ['dollars', /\$/, /^(?:pesos|d[oó]lares|dollars)$/]];

const NUMBER_RE = new RegExp(`\\d|(?<!\\p{L})(?:${[
  'dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veint\\p{L}+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien(?:to)?|mil|mitad|doble|mediod[ií]a|medianoche',
  'two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half|double|twice|noon|midnight',
].join('|')})(?!\\p{L})`, 'iu');
/** Whether somebody says a number, in digits or in words: «a las siete de la noche», «al doble». */
const saysANumber = (text) => NUMBER_RE.test(text);

/** The words after an hour that say which half of the day it is of: «pm», «p. m.», «de la tarde». */
function halfOf(words, index) {
  const at = (by) => words[index + by]?.word || '';
  const by = [1, 2].find((many) => /^[ap]m$/.test(at(1) + (many > 1 ? at(2) : ''))) || (/^(?:de|in|at)$/.test(at(1)) && [2, 3].find((many) => PART_OF_DAY_RE.test(at(many)))) || 0;
  return words.slice(index + 1, index + 1 + by);
}
/** Which half of the day an hour is of, by what is next to it: «am» or «pm», «h» when it does not say it, and nothing when it does not say that it is an hour of the day. */
function clockOf(words, index) {
  const at = (by) => words[index + by]?.word || '';
  const { raw = '', word = '' } = words[index] || {};
  if (!hasNumber(word)) return '';
  const half = halfOf(words, index).map((one) => one.word).join('');
  if (half) return /^am$|(?:mañana|madrugada|morning)$/.test(half) || (word === '12' && /(?:noche|night)$/.test(half)) ? 'am' : 'pm';
  if (!/\d[:h]\d/i.test(raw) && !(at(-2) === 'a' && /^las?$/.test(at(-1)))) return '';
  return word >= 13 ? 'pm' : 'h';
}
/** Which money a price is in, when its sign or what comes after it says it. */
const moneyOf = (words, index) => (hasNumber(words[index].word) && MONEYS.find(([, sign, name]) => sign.test(words[index].raw) || name.test(words[index + 1]?.word))?.[0]) || '';
const TO_RE = /^(?:al?|to|hasta)$/;
/** What a number is, by what is next to it, or nothing. */
function kindOf(words, index) {
  const { raw, word } = words[index];
  const at = (by) => words[index + by]?.word || '';
  if (!hasNumber(word)) return '';
  if (/%$/.test(raw)) return '%';
  if (/^s\/|[$€£]/i.test(raw) || MONEY_RE.test(at(1))) return 'price';
  // «24 horas» may be how long something takes. In «de 5 a 7 pm» both are hours.
  if (clockOf(words, index) || isInHours(word, at(1), at(2)) || (TO_RE.test(at(1)) && clockOf(words, index + 2))) return 'hour';
  const isDay = /^\d{1,2}$/.test(word) && (DAY_RE.test(at(-1)) || MONTH_RE.test(at(1)) || (/^(?:de|of)$/.test(at(1)) && MONTH_RE.test(at(2))));
  return isDay || /^\d{1,2}\/\d{1,2}(?:\/\d+)?$/.test(word) ? 'date' : '';
}
/** The words that some pieces are, and what each number is. «S/ 25» and «20 %» are one word, also with the sign in another line. */
function wordsIn(pieces) {
  const isNumberAt = (index) => hasNumber(pieces[index]?.word || '');
  const isAfter = (index) => /^[%€]$/.test(pieces[index]?.raw) && isNumberAt(index - 1);
  const isBefore = (index) => isSign(pieces[index]?.raw) && !isAfter(index) && isNumberAt(index + 1);
  const words = pieces.flatMap((one, index) => (isAfter(index) || isBefore(index) || !one.word ? []
    : [{ ...one, raw: [isBefore(index - 1) && isNumberAt(index) && pieces[index - 1].raw, one.raw, isAfter(index + 1) && pieces[index + 1].raw].filter(Boolean).join(' ') }]))
    .map((one, index, all) => (one.word === 'm' && all[index - 1]?.word === '12' ? { ...one, word: 'pm' } : one)); // «12 m.» is noon
  const all = words.map((one, index) => ({
    ...one, kind: kindOf(words, index), clock: clockOf(words, index), money: moneyOf(words, index),
    said: [one, ...halfOf(words, index), ...(MONEY_RE.test(words[index + 1]?.word) ? [words[index + 1]] : [])].map(({ raw }) => raw).join(' '),
  }));
  const at = (index) => all[index]?.word || '';
  // «8 am a 7 pm» is «8 am - 7 pm», and «a las 7 pm» is «7 pm».
  const isJoint = (index) => Boolean(all[index + 1]?.clock) && ((TO_RE.test(at(index)) && [hasNumber, isOfNumber].some((is) => is(at(index - 1)))) || (at(index - 1) === 'a' && /^las?$/.test(at(index))));
  return all.filter((_, index) => !isJoint(index) && !(at(index) === 'a' && /^las?$/.test(at(index + 1)) && isJoint(index + 1)));
}
/**
 * The words of a text.
 * @param {string} text
 * @returns {Array<{ raw: string, letters: string, word: string, kind: ''|'hour'|'date'|'price'|'%', clock: string, money: string, said: string }>}
 *   `kind`: what a number is. The 7 of «7 pm» is not the one of «Sábado 7». `said`: with its half of the day, or its money
 */
const wordsOf = (text) => wordsIn(piecesOf(text));

/** What is worked out of the same lines, or of the same list of texts, for each text that is looked for: it is worked out once. */
function once(work) {
  const done = new WeakMap();
  return (its) => done.get(its) || done.set(its, work(its)).get(its);
}
const wordsOfAll = once((texts) => texts.map(wordsOf));
const wordsOfLine = once(({ text }) => wordsOf(text));
/** Each word that somebody read in a picture, with its line. */
const wordsRead = once((copied) => wordsIn(copied.flatMap((line) => piecesOf(line.text).map((one) => ({ ...one, at: line })))));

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
// «No fumar» without its «no» says the contrary.
const isTelling = (word) => word.length >= LEAST_LONG || hasNumber(word) || word === 'no';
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
/** «1 pm» and «1 am», or «S/ 25» and «$25»: the number is the same, and it says another thing. */
const isTurned = (one, other) => [[one.clock, other.clock], [one.money, other.money]].some(([a, b]) => a !== b && [a, b].every((said) => said && said !== 'h'));
/** Whether what is wrong beside a number is only its sign, or its half of the day: «$ 25» for «S/ 25». */
const isSameNumber = ({ word, read }) => {
  const [one, there] = [word, read].map((text) => wordsOf(text).find((its) => hasNumber(its.word))?.word);
  return Boolean(one) && one === there;
};
/** The words of a text that tell which one it is, for a number of it. */
const tellsOf = (words, number) => words.filter(({ word }) => word !== number && isTelling(word) && !isOfNumber(word));
/**
 * Whether a number of a picture is the one of a text, and not the same one of another thing: «más de 20 años» is not the price of a dish. What it is
 * tells it, and the words that are with it.
 * @param {{ word: string, kind: string }} one
 * @param {{ word: string, kind: string, line: Set<string> }} there  the one of the picture, and the words of its line
 * @param {Array<{ word: string, kind: string }>} words  the ones of the text
 * @param {object[]} [read]  all that is in the picture and is not of another text
 */
function isTheOne(one, there, words, read = []) {
  const tells = tellsOf(words, one.word);
  if (isOther(one, there) || isTurned(one, there)) return false;
  // The 60 of «Masaje 60 min» is not in the line of «S/ 60».
  const isThere = ({ word, kind }, line) => line.has(word) && (!hasNumber(word) || !read.length || read.some((it) => it.line === line && it.word === word && (it.kind === 'price') === (kind === 'price')));
  const hasOf = (line) => tells.filter((its) => isThere(its, line)).length;
  const most = hasOf(there.line);
  const besides = [...there.line].filter((word) => word !== there.word && isTelling(word) && !isOfNumber(word));
  if (!besides.length) return one.kind === there.kind;
  // «Pizza familiar S/ 28» is not where the 28 of «Pizza mediana S/ 28» is when «Pizza mediana» has another price.
  if (one.kind && read.some((other) => other.kind === one.kind && other.word !== one.word && !words.some(({ word }) => word === other.word) && hasOf(other.line) > most)) return false;
  // It may be in a row with the prices of other things: «S/ 20  S/ 10», below «ADULTOS  NIÑOS».
  return most > 0 || (one.kind === there.kind && (besides.every(hasNumber) || tells.every(({ word }) => hasNumber(word))));
}

/** Without the signs that are inside of a number: «14/3/2027» may be there as «14 | 03 | 2027», in one line or in three. */
const closed = (word) => word.replace(/(?<=\d)[./](?=\d)/g, '');
/** The words of a picture, strung together: whatever the lines and the spaces between them, a text that is written in it comes in there. */
function strung(read) {
  const ends = new Map([[0, 0]]);
  const each = read.map(({ word }) => closed(word));
  let text = '';
  each.forEach((word, index) => ends.set((text += toneless(word)).length, index + 1));
  return { read, each, text, ends };
}
/** Where some words that are strung together are parted: at the end of each one and, `inside`, at the signs of its numbers. */
function cutsOf(words) {
  const [all, inside] = [new Set(), []];
  let at = 0;
  for (const word of words) {
    word.split(/(?<=\d)[./](?=\d)/).forEach((part, index, { length }) => {
      all.add(at += part.length);
      if (index < length - 1) inside.push(at);
    });
  }
  return { all, inside };
}
/** «S/ 990» is not «S/ 9.90»: where a number of one of them has its sign, the other one is parted too. */
const isParted = (some, others) => [cutsOf(some), cutsOf(others)].every(({ inside }, index, both) => inside.every((at) => both[1 - index].all.has(at)));
// «QUE» is «qué» and «que»: capitals may go without their accents.
const isPlain = (letters) => letters === inCapitals(letters) && letters === toneless(letters);
/** Each run of words of a picture that says some others, `inAnyWay`: with their accents or without them. */
function runsOf(its, { read, each, text, ends }, inAnyWay = false) {
  const wanted = its.map(closed).join('');
  const plain = toneless(wanted);
  const hasSigns = wanted.length < its.join('').length;
  const runs = [];
  for (let at = plain ? text.indexOf(plain) : -1; at >= 0; at = text.indexOf(plain, at + 1)) {
    const [from, to] = [ends.get(at), ends.get(at + plain.length)];
    const run = from === undefined || to === undefined ? [] : read.slice(from, to);
    let next = 0;
    if (run.length && run.every(({ letters }, index) => each[from + index] === wanted.slice(next, next += each[from + index].length) || inAnyWay || isPlain(letters))
      && (!(hasSigns || run.some(({ word }, index) => word !== each[from + index])) || isParted(its, run.map(({ word }) => word)))) runs.push(run);
  }
  return runs;
}
// «@bodegayolita» has the letters of the name of the shop, and is not its title.
const isHandle = ({ raw }) => /^[@#]/.test(raw);
/** Each place of a picture where a text is, whole and right. The 20 of «más de 20 años» is not «S/ 20». */
function placesOf(words, whole, inAnyWay) {
  const its = words.map(({ word }) => word);
  return runsOf(its, whole, inAnyWay).filter((run) => (words.some(isHandle) || !run.some(isHandle)) && run.every((there) => {
    const same = words.filter(({ word }) => word === there.word);
    return !same.length || same.some((one) => !isTurned(one, there) && (!one.kind || one.kind === there.kind || (!there.kind && tellsOf(words, one.word).length > 0)));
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
  const near = strangers.filter((other) => (other.word !== one.word || isTurned(one, other)) && (!isNumber || (hasNumber(other.word) && !isOther(one, other)))).flatMap((other) => {
    const [like, isSameShape] = [isLike(one.word, other.word), isNumber && shapeOf(one.word) === shapeOf(other.word)];
    // «S/ 25» is another one of what «S/ 30» is, «15%» of what «30%» is, and «domingo» of what «sábado» is.
    const isSame = isNumber ? isSameShape && one.kind === other.kind && (Boolean(one.kind) || rest.length > 0 || shapeOf(one.word) !== '#')
      : [WEEKDAY_RE, MONTH_RE].some((re) => re.test(one.word) && re.test(other.word));
    if (!like && !isSame && !isSameShape) return [];
    const withIt = rest.filter((word) => isTelling(word) && other.line.has(word)).length;
    const goesWithIt = withIt > 0 || (rest.length > 0 && rest.every((word) => other.line.has(word)));
    const isByItself = () => (like || isSame) && [...other.line].every((word) => word === other.word || !isTelling(word) || isOfNumber(word) || [...wanted].some((said) => isLike(said, word)));
    const isClear = isNumber ? !rest.length && (isSame || (like && one.word.length >= LEAST_LONG)) : isSlipOf(one.word, other.word);
    const place = goesWithIt ? 3 : isByItself() ? 2 : Number(isClear || (like && other.unsure));
    // «Ceviche mixto S/ 35» is nearer to «Ceviche mixto S/ 40» than «Ceviche simple S/ 45», and a price to a price than to the number of a street.
    return place ? [{ found: other, place, by: 100 * place + 150 * isSame + 10 * Math.min(withIt, 9) + like, off: mistakes(one.word, other.word) }] : [];
  }).sort((a, b) => b.by - a.by || a.off - b.off);
  const best = near.filter(({ by }) => by === near[0].by);
  // With a price in each of two lines, nobody knows which one it is.
  return best.find(({ found }) => found.unsure) || (isNumber && best.some(({ found }) => found.line !== best[0].found.line) ? undefined : best[0]);
}

const MOST_GROUPS = 5; // of digits, in a telephone
/**
 * What was read, with each telephone in one piece. «987 654 21» is «987 654 321» with a digit less, and «150 200 100», below three names, are three
 * prices: which one it is, the numbers that the picture had to have say it.
 */
function grouped(read, { words }) {
  const long = [...words].filter((word) => /^\d{6,}$/.test(word));
  const isNear = (digits) => long.some((word) => isSlipOf(word, digits));
  const parts = read.flatMap((one) => {
    const groups = /^\d+(?:[ -]\d+)+$/.test(one.raw) && !isNear(one.word) ? one.raw.split(/[ -]/) : [];
    return groups.some((group) => words.has(bare(group))) ? groups.map((raw) => ({ ...one, raw, said: raw, letters: bare(raw), word: bare(raw) })) : [one];
  });
  if (!long.length) return parts;
  /** The groups from there that make one together, or none. */
  const groupsFrom = (at, isOne) => {
    const some = parts.slice(at, at + MOST_GROUPS);
    const end = some.findIndex(({ raw }) => !/^\d{1,6}$/.test(raw));
    const groups = some.slice(0, end < 0 ? some.length : end).map(({ raw }) => raw);
    while (groups.length && !(groups.length > 1 && isOne(groups.join('')))) groups.pop();
    return groups;
  };
  const isWhole = (digits) => long.includes(digits);
  const all = [];
  for (let at = 0; at < parts.length; at += 1) {
    const near = groupsFrom(at, isNear);
    // The day before a telephone, or the hour after it, is not one of its digits.
    const whole = near.findIndex((_, next) => groupsFrom(at + next, isWhole).length);
    const groups = whole > 0 ? [] : whole ? near : groupsFrom(at, isWhole);
    if (groups.length) {
      all.push({ ...parts[at], raw: groups.join(' '), said: groups.join(' '), letters: groups.join(''), word: groups.join('') });
      at += groups.length - 1;
    } else all.push(parts[at]);
  }
  return all;
}

/** Each word that was read, as the one of a text, or of the others, when it is only written in another way. */
function readFor(copied, words, others = [], all = lettered([...words, ...others])) {
  const hourOf = (one, wanted) => ((one.clock === 'pm' && wanted.find((its) => its.word >= 13 && isSameHour(its, one)))
    || wanted.find((its) => its.word === one.word && !isOther(its, one)) || wanted.find((its) => isSameHour(its, one)))?.word;
  return grouped(wordsRead(copied), all).map((one) => ({
    ...one, own: one.word, word: (one.kind === 'hour' && (hourOf(one, words) || hourOf(one, others))) || asWanted(one, all), box: one.at.box || null, unsure: one.raw.includes(UNSURE),
  }));
}
/** Each place where a text is written in a picture, whole, with its accents or without them: as it is there, and the lines that have it. */
const placesIn = (text, copied) => {
  const words = wordsOf(text);
  return placesOf(words, strung(readFor(copied, words)), true).map((place) => ({ text: place.map(({ raw }) => raw).join(' '), lines: [...new Set(place.map(({ at }) => at))] }));
};

// Its logo says it, and the icon of a calendar says «Fecha:».
const LOGO_RE = /^(?:whatsapp|instagram|facebook|tiktok|youtube|telegram|twitter|linkedin)$/;
const LABEL_RE = /(?<![^\s,;|·•(])([^\s\d,;:|·•()][^\d,;:|·•()\n]{0,30}):(?=\s*\S)/g;
/** The words of a text that an icon may say in their place: the name of a network, and what comes before a colon. */
const labelsOf = (text) => new Set([...String(text || '').matchAll(LABEL_RE)].flatMap(([, label]) => wordsOf(label).map(({ raw }) => raw)));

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
  const besides = wordsOfAll(others).map((other) => (other.map(({ word }) => word).join(' ') === its.join(' ') ? [] : other));
  const all = lettered([words, ...besides].flat());
  const read = readFor(copied, words, besides.flat(), all);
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
  const free = read.filter((one) => !taken.has(one));
  const lines = new Map(copied.map((line) => [line, new Set()]));
  for (const one of free) lines.get(one.at).add(one.word);
  for (const one of read) one.line = lines.get(one.at);
  const inHandle = runsOf(its, whole).some((run) => run.some(isHandle));
  const used = new Set();
  const left = words.map((one, index) => ({ one, index, there: runsOf([one.word], whole).filter(([there]) => !isOther(one, there) && (isHandle(one) || !isHandle(there))) })).filter(({ one, there }) => {
    const right = there.filter((run) => !run.some((it) => taken.has(it) || used.has(it)) && (!hasNumber(one.word) || isTheOne(one, run[0], words, free)));
    // Of «05:00 - 17:00», the 5 pm is the second one.
    const here = right.find(([it]) => it.clock === one.clock && it.own === one.word) || right.find(([it]) => it.clock === one.clock) || right[0];
    here?.forEach((it) => used.add(it));
    return !here;
  });
  // What another text still has to say may be there because of it, unless it is in a line of this one.
  let strangers = free.filter((one) => !used.has(one) && (hasNumber(one.word) || !its.includes(one.word))
    && (!pending.has(one.word) || its.some((word) => isTelling(word) && one.line.has(word))));
  const turned = new Set(); // the hours that are of the other half of the day: «pm» has nothing more to say
  const wrong = left.flatMap(({ one: { raw, word }, one, index, there }) => {
    if (isOfNumber(word) && [1, 2, 3].some((by) => turned.has(index - by))) return [];
    const { found, place } = writtenInstead(one, its.filter((_, at) => at !== index), strangers, all.words) || {};
    // It is somewhere else, and nothing else is in its place. The same number of another text is not it, when it is another thing there.
    if ((there.some((run) => run[0].kind === one.kind || !run.some((it) => taken.has(it))) && !(place > 1)) || (!found && inHandle)) return [];
    strangers = strangers.filter((other) => other !== found);
    // Nobody could tell: it is not a mistake. «@pasteles_lucia» has a _ of its own, and «24 hrs» is «24 horas».
    if ((found?.unsure && !raw.includes(UNSURE)) || (!found && (!isTelling(word) || /^\+\d{1,3}$/.test(raw) || (isOfNumber(word) && its.slice(0, index).some(hasNumber)))) || (HOURS_RE.test(word) && HOURS_RE.test(found?.word))) return [];
    if (found && isTurned(one, found)) turned.add(index);
    const [wanted, said] = turned.has(index) ? [one.said, found.said] : [raw, found?.raw];
    return [{ word: wanted, read: said || null, box: found?.box || null }];
  });
  const labels = labelsOf(text);
  return wrong.length < words.length && wrong.every(({ word, read: there }) => !there && (labels.has(word) || LOGO_RE.test(inSmall(word)))) ? [] : wrong;
}

/**
 * The lines of a copy where a text is written, well or badly: the ones that have it whole or, when it is not, the one that has most of it, and then
 * the ones that have something else of it. «Entrada de 9 a 5» has a «de» like «Feria de Lima», and is not one of its lines. Nor is one that is another text, whole and right.
 */
const linesOf = (text, copied, others = []) => {
  const words = wordsOf(text);
  const its = words.map(({ word }) => word);
  const tells = words.filter(({ word }) => isTelling(word));
  const plain = (said) => said.map(({ word }) => toneless(word)).join(' ');
  const [own, theirs] = [plain(words), new Set(wordsOfAll(others).map(plain))];
  const some = copied.filter((line) => plain(wordsOfLine(line)) === own || !theirs.has(plain(wordsOfLine(line))));
  const free = some.length ? some : copied;
  // A «30» in another line is like the «32» that is in its own.
  const [whole] = placesIn(text, free);
  if (whole) return whole.lines;
  const found = new Set();
  return free
    .map((line) => ({ line, said: wordsOfLine(line) }))
    .map(({ line, said }) => {
      const inIt = new Set(said.map(({ word }) => word));
      const isIn = (one) => said.some((other) => (one.word.length < LEAST_LONG && !hasNumber(one.word) ? one.word === other.word : isLike(one.word, other.word))
        && (!hasNumber(one.word) || isTheOne(one, { ...other, line: inIt }, words)));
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
/** The texts between quotes, and what comes before each one: in the words of whoever describes a picture, the ones that are written in it. */
function quotesIn(text) {
  const said = String(text || '');
  let at = 0;
  return [...said.matchAll(QUOTED_RE)].map((found) => {
    const before = said.slice(at, found.index);
    at = found.index + found[0].length;
    return { text: found.slice(1).find(Boolean).trim(), before };
  });
}
const quotedIn = (text) => quotesIn(text).map((one) => one.text);
/** Whether a text is only a price, an hour, a date or another number. */
const isFigure = (text) => {
  const its = wordsOf(text).filter(({ word }) => isTelling(word));
  return its.some(({ word }) => hasNumber(word)) && its.every(({ word }) => hasNumber(word) || isOfNumber(word) || DAY_RE.test(word));
};

/** «M-i-s-t-u-r-a»: an image model that got a word wrong gets it right when it is spelled. */
const spelled = (word) => [...String(word).replace(/\s/g, '')].join('-');

module.exports = { wrongWords, wordsOf, linesOf, placesIn, isSameHour, isOther, isSameNumber, isFigure, saysANumber, quotesIn, quotedIn, toneless, isSlipOf, mistakes, spelled };
