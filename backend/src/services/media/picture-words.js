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
/**
 * «14/3/2027», of three numbers in a row, or nothing: «28 / 30 / 32» are sizes, and «6 / 12 / 24» or «10 / 20 / 30», instalments, which go up and have no
 * zero before them. The second one is a month, and the year may be one of our days; or it is a whole one, and the month may come first.
 */
function dateOf(one, other, year) {
  const isWhole = year.length > 2;
  const [day, month] = isWhole && other > 12 ? [other, one] : [one, other];
  const goesUp = ![one, other].some((its) => its.startsWith('0')) && Number(one) < Number(other) && Number(other) < Number(year);
  const isDate = day >= 1 && day <= 31 && month >= 1 && month <= 12 && (isWhole ? /^(?:19|20)/.test(year) : !goesUp || (year >= 26 && year <= 35));
  return isDate ? `${Number(one)}/${Number(other)}/${isWhole ? year : `${year > 35 ? 19 : 20}${year}`}` : '';
}
// What each one writes in its own way.
const SAME_WAYS = [
  [/^(\d{1,2})[^\p{L}\p{N},:]+(\d{1,2})[^\p{L}\p{N},:]+(\d{4}|\d\d)$/u, (word, ...numbers) => dateOf(...numbers.slice(0, 3)) || word], // «14.03.27», «14 | 03 | 2027»
  [/^(de|a)l$/i, '$1'],
  [/^(?:n\.?[°º]|nro\.?)$/i, 'n'], // «Nº», «N.º», «Nro.»
  [/^(?:[s$]\/\.?|us\$)(?=\W*\d)/i, ''],
  [/^(\d{1,2})h(?=\d\d$)/i, '$1:'], // «19h30»
  [/^(\d{1,2})(?:st|nd|rd|th|er|[rdtmvn][oa])\.?$/i, '$1'], // «14th», «1ro», «2da»
  [/(?<=\d)[.,]?(?=[\u2070\u00b9\u00b2\u00b3\u2074-\u2079]{2}$)/, '.'], // «S/ 9⁹⁰», with its cents up there
  [/^(se)(?=tiembre$)/i, '$1p'],
  [/^min(?:s|utos?|utes?)?\.?$/i, 'minutos'],
  [/^(?:kgs?|kilos?)\.?$/i, 'kilos'],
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
const DATE_RE = /(?<![\d.,:/-])(\d{1,2}) ?([./·•|–—-]) ?(\d{1,2}) ?\2 ?(\d{4}|\d\d)(?![.,:/-]?\d)/g;
// «28/30/32», three or more that are not a date, are as many words.
const ROW_RE = /(?<![\d.,:/-])\d{1,3}([/·•|])\d{1,3}(?:\1\d{1,3})+(?![.,:/-]?\d)/g;
const rowOf = (all, sign) => { const its = all.split(sign); return its.length === 3 && dateOf(...its) ? all : its.join(' '); };
// Nor is the year before it a part of one: «marzo 2027 987 654 321».
const TELEPHONE_RE = /(?<![\d+])(?!\d{2,4}(?:[ -]\d{3}){3}(?!\d))(?:\d{2,4}[ -]\d{3,4}[ -]\d{3,4}|\d{3,4}[ -]\d{4})(?!\d)/g;
const parted = (text) => text.replace(DATE_RE, (all, one, sign, other, year) => (dateOf(one, other, year) ? asOne(all) : all)).replace(ROW_RE, rowOf).replace(TELEPHONE_RE, asOne)
  .replace(/(?<=(?:\bs\/\.?|[$€£]) *\d{1,3}) (?=\d{3}(?![\d\u2060\u2061]))|(?<=(?<!\d)\d{1,3}) (?=\d{3} +(?:soles|pesos|euros|d[oó]lares|dollars)\b)/gi, SPACE)
  .replace(/(?<=\d{4})\/(?=[\d\u2060\u2061]{6})/g, ' ')
  .replace(/(?<=\d)(?=(?:[ap]\.?m|h(?:rs?|oras?|ours?)?|min|kg)\b|[\u00bc-\u00be])|(?<=\bn\.?[°º])(?=\d)|(?<=\d|\d *(?:[ap]\.?m|h(?:rs?)?)\.?)[-–—](?=\d)/gi, ' ');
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
    .map((one, index, all) => {
      if (one.word === 'm' && all[index - 1]?.word === '12') return { ...one, word: 'pm' }; // «12 m.» is noon
      return /^no\.$/i.test(one.raw) && hasNumber(all[index + 1]?.word || '') ? { ...one, word: 'n' } : one; // «No. 5» is «Nº 5»
    });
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
  if (!besides.length && one.kind === there.kind) return true;
  // «Pizza familiar S/ 28» is not where the 28 of «Pizza mediana S/ 28» is when «Pizza mediana» has another price.
  if (one.kind && read.some((other) => other.kind === one.kind && other.word !== one.word && !words.some((its) => its.word === other.word && !isTurned(its, other)) && hasOf(other.line) > most)) return false;
  // It may be in a row with the prices of other things: «S/ 20  S/ 10», or «20  10», below «ADULTOS  NIÑOS».
  return most > 0 || ((one.kind === there.kind || (!there.kind && tells.length > 0)) && (besides.every(hasNumber) || tells.every(({ word }) => hasNumber(word))));
}

/** Without the signs that are inside of a number: «14/3/2027» may be there as «14 | 03 | 2027», in one line or in three. */
const closed = (word) => word.replace(/(?<=\d)[./](?=\d)/g, '');
// «Sábados de 9 am a 1 pm» may be «SÁBADOS 9 AM - 1 PM», and «28, 30 y 32», «28 / 30 / 32».
const LITTLE_RE = /^(?:de|la|el|al|en|[aeouy]|of|or|to|in|at|on|an)$/;
/** The words of a picture, strung together: whatever the lines and the spaces between them, a text that is written in it comes in there. */
function strung(read) {
  const ends = new Map([[0, 0]]);
  const each = read.map(({ word }) => closed(word));
  let text = '';
  each.forEach((word, index) => ends.set((text += toneless(word)).length, index + 1));
  let short;
  const withoutLittle = () => { short ??= strung(read.filter(({ word }) => !LITTLE_RE.test(word))); return short; };
  return { read, each, text, ends, withoutLittle };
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
/** Each place of a picture where a text is, whole and right, with its little words or without them. The 20 of «más de 20 años» is not «S/ 20». */
function placesOf(words, whole, inAnyWay) {
  const isRight = (run) => (words.some(isHandle) || !run.some(isHandle)) && run.every((there) => {
    const same = words.filter(({ word }) => word === there.word);
    return !same.length || same.some((one) => !isTurned(one, there) && (!one.kind || one.kind === there.kind || (!there.kind && tellsOf(words, one.word).length > 0)));
  });
  const [its, short] = [words, words.filter(({ word }) => !LITTLE_RE.test(word))].map((some) => some.map(({ word }) => word));
  const places = runsOf(its, whole, inAnyWay).filter(isRight);
  return places.length || short.length < 2 ? places : runsOf(short, whole.withoutLittle(), inAnyWay).filter(isRight);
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
  // The «a» of «martes a domingo» is not the «am» of an hour badly written.
  const isSmall = LITTLE_RE.test(one.word);
  const near = strangers.filter((other) => (other.word !== one.word || isTurned(one, other)) && LITTLE_RE.test(other.word) === isSmall && (!isNumber || (hasNumber(other.word) && !isOther(one, other)))).flatMap((other) => {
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

const isSame = (one, other) => one.word === other.word && !isOther(one, other) && !isTurned(one, other);
/** How many times each word is there. */
function timesOf(words) {
  const times = new Map();
  for (const { word } of words) times.set(word, (times.get(word) || 0) + 1);
  return times;
}
const MOST_PAIRS = 1_000_000; // a thousand words in each one: more than that is somebody who repeats himself
/**
 * Which word is in the place of which one, when one text is read beside another one: the same one, or another one instead of it, a number of a number.
 * @returns {Array<[object, object]>}  in their order; none for a word that is only in one of them
 */
function sideBySide(some, others) {
  if (some.length * others.length > MOST_PAIRS) return [];
  const [isNumber, areNumbers] = [some, others].map((words) => words.map(({ word }) => hasNumber(word)));
  const costOf = (at, by) => (isSame(some[at], others[by]) ? 0 : isNumber[at] === areNumbers[by] ? 1 : 2);
  // How far apart they are from each place on: a word instead of another one, one more or one fewer.
  const far = Array.from({ length: some.length + 1 }, (_, at) => new Uint16Array(others.length + 1).fill(some.length - at));
  others.forEach((_, by) => { far[some.length][by] = others.length - by; });
  for (let at = some.length - 1; at >= 0; at -= 1) {
    for (let by = others.length - 1; by >= 0; by -= 1) far[at][by] = Math.min(far[at + 1][by] + 1, far[at][by + 1] + 1, far[at + 1][by + 1] + costOf(at, by));
  }
  const pairs = [];
  let [at, by] = [0, 0];
  while (at < some.length && by < others.length) {
    const cost = costOf(at, by);
    if (far[at][by] === far[at + 1][by + 1] + cost) {
      if (cost < 2) pairs.push([some[at], others[by]]);
      at += 1;
      by += 1;
    } else if (far[at][by] === far[at + 1][by] + 1) at += 1;
    else by += 1;
  }
  return pairs;
}
/** What a number is or, when nothing says it, how it looks. */
const sortOf = ({ word, kind }) => kind || shapeOf(word);
/**
 * Which number of a picture is in the place of each one, when all of them are in their order, or all but one. In a row of prices below a row of names
 * nothing else says which one is of which, and one that is out of its order alone is another number: only two may have changed places.
 * @param {object[]} wanted  the words that the picture had to have, in the order of its texts
 * @param {object[]} read  the ones that it has. In a part of it there are fewer
 * @returns {Map<object, object>|null}  from each number that was wanted to the one that is there: none for one that is not, and null when nobody can tell
 */
function numbersInOrder(wanted, read) {
  const [its, there] = [wanted, read].map((some) => some.filter(({ word }) => hasNumber(word)));
  if (there.length < 2 || there.length > its.length) return null;
  const pair = (some, others) => others.map((found, index) => [some[index], found]);
  const oddIn = (pairs) => pairs.filter(([one, found]) => !isSame(one, found));
  const bySort = (some) => [...some].sort((one, other) => (sortOf(one) < sortOf(other) ? -1 : Number(sortOf(one) > sortOf(other))));
  const isAll = there.length === its.length;
  const inRow = Array.from({ length: its.length - there.length + 1 }, (_, from) => pair(its.slice(from), there));
  // In columns, all the minutes come before all the prices.
  const ways = (isAll && oddIn(inRow[0]).length > 1 ? [pair(bySort(its), bySort(there))] : inRow).filter((pairs) => oddIn(pairs).length < 2);
  if (ways.length !== 1) return null;
  const [[one, found] = []] = oddIn(ways[0]);
  if (one) return one.kind === found.kind && shapeOf(one.word) === shapeOf(found.word) && (isAll || !its.some((other) => isSame(other, found))) ? new Map(ways[0]) : null;
  const times = timesOf(wanted);
  const [names, said] = [wanted, read].map((some) => some.filter(({ word }) => times.get(word) === 1 && isTelling(word) && !hasNumber(word)).map(({ word }) => word).join(' '));
  return isAll && names === said ? new Map(ways[0]) : null;
}

/**
 * The number that is where another one had to be, when a number that is nowhere is the only other thing that is wrong: of «Causa S/ 15» and
 * «Jalea S/ 40», in «CAUSA / JALEA / S/ 48», the 48 is not the price of the first one.
 * @returns {[object, object]|[]}  the one that was wanted, and the one that is there
 */
function oneInPlace(wanted, read) {
  const pairs = sideBySide(wanted, read);
  const off = pairs.filter(([one, found]) => hasNumber(one.word) && !isSame(one, found));
  const [[one, found] = []] = off;
  // Of «MESA 6» and «MESA 7», nobody can tell which one had to be «Mesa 5».
  const isLikeIt = (other) => other.kind === one.kind && shapeOf(other.word) === shapeOf(one.word) && !wanted.some((its) => isSame(its, other));
  if (off.length !== 1 || !isLikeIt(found) || read.filter(isLikeIt).length > 1) return [];
  // It is after the name of what it is of. In «CEVICHE / JALEA S/ 40», where nobody asked for the jalea, the 40 is not of the ceviche.
  const isName = ({ word }) => isTelling(word) && !hasNumber(word) && !isOfNumber(word);
  const name = wanted.slice(0, wanted.indexOf(one)).findLast(isName);
  const [, there] = pairs.find(([its, other]) => its === name && isSame(its, other)) || [];
  const isBeside = there && !read.slice(read.indexOf(there) + 1, read.indexOf(found)).some((other) => isName(other) && !wanted.some((its) => isSame(its, other)));
  return isBeside ? [one, found] : [];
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
    // The day before a telephone, or the hour after it, is not one of its digits: one that is whole comes first.
    const start = near.findIndex((_, next) => groupsFrom(at + next, isWhole).length);
    const groups = start < 0 ? near : start === 0 ? groupsFrom(at, isWhole) : [];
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
/** Each place where a text is, that is not a part of the one that it takes the place of: «Yolita» is not there yet in «Bodega Yolita». */
function placesApart(words, old, whole) {
  // «Panadería» is not «Panaderia», when it is the accent that changes.
  const [now, before] = [words, old].map((some) => some.map(({ word }) => toneless(word)).join(' '));
  const inOld = new Set(placesOf(old, whole, now !== before).flat());
  return placesOf(words, whole, true).filter((place) => !place.every((one) => inOld.has(one)));
}
const linesWith = (some) => [...new Set(some.map(({ at }) => at))];
const asItIs = (some) => some.map(({ raw }) => raw).join(' ');
/** Each place where a text is written in a picture, whole, with its accents or without them, and is not a part of `was`: as it is there, and the lines that have it. */
const placesIn = (text, copied, was = '') => {
  const [words, old] = [wordsOf(text), wordsOf(was)];
  return placesApart(words, old, strung(readFor(copied, [...words, ...old]))).map((place) => ({ text: asItIs(place), lines: linesWith(place) }));
};

/** The ones of `some` that have no pair among `others`. */
function without(some, others) {
  const left = [...others];
  return some.filter((one) => {
    const at = left.findIndex((other) => isSame(one, other));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}
/** What goes and what comes when a text takes the place of another one: of «Ceviche S/ 30» instead of «Ceviche S/ 25», the two prices. */
function swapOf(words, old) {
  // The «pm» of an hour goes with it.
  const tells = (some) => some.filter(({ word }, index) => isTelling(word) && !(isOfNumber(word) && some.slice(0, index).some((one) => hasNumber(one.word))));
  const [goes, comes] = [tells(without(old, words)), tells(without(words, old))];
  // «Lomo S/ 37» instead of «Lomo saltado» gives it a price: the dish is only said in short.
  const isPriced = comes.length > 0 && comes.every(({ word }) => hasNumber(word)) && !goes.some(({ word }) => hasNumber(word));
  return { goes: isPriced ? [] : goes, comes };
}
/** What is written from the first one of some words to the last one, with the little ones between them: «Pollo a la brasa». */
const stretch = (all, some) => { const at = some.map((one) => all.indexOf(one)); return all.slice(Math.min(...at), Math.max(...at) + 1); };
/**
 * Two texts without what they have in common at the start and at the end: of «Pollo a la brasa» and «Pollo saltado», «a la brasa» and «saltado». Of
 * «Chicharrón de pollo» and «Pollo saltado», all: with only the words that are other, it would be «saltado de pollo».
 */
function apart(some, others) {
  const most = Math.min(some.length, others.length);
  const sharedBy = (limit, at) => Array.from({ length: limit }, (_, index) => index).find((index) => !isSame(some.at(at(index)), others.at(at(index)))) ?? limit;
  const head = sharedBy(most, (index) => index);
  const tail = sharedBy(most - head, (index) => -1 - index);
  return [some, others].map((its) => its.slice(head, its.length - tail));
}
/**
 * Of a new text, what is not already beside the place of the old one: when «Bodega Doña Rosita» takes the place of «Yolyta», in «BODEGA YOLYTA», it is
 * «Doña Rosita». What is there begins a line or ends it: in «Clínica San Juan», the «Juan» is not the one of the «Juan Pérez» that goes below it.
 */
function notBeside(words, all, place) {
  const [start, end] = [all.indexOf(place[0]), all.indexOf(place.at(-1)) + 1];
  const isEdge = (at) => at <= 0 || at >= all.length || all[at - 1].at !== all[at].at;
  const isRun = (some, from) => from >= 0 && from + some.length <= all.length && some.every((one, index) => isSame(one, all[from + index]));
  const longest = (is) => Array.from({ length: words.length - 1 }, (_, index) => words.length - 1 - index).find(is) || 0;
  const head = longest((many) => isEdge(start - many) && isRun(words.slice(0, many), start - many));
  const tail = longest((many) => many < words.length - head && isEdge(end + many) && isRun(words.slice(-many), end));
  return words.slice(head, words.length - tail);
}
/** What came to a picture with a change: what is written in it, without what was there before and did not have to go. */
function cameIn(now, stays, were) {
  const left = new Set(stays);
  const others = now.filter((one) => !left.delete(were.get(one)));
  return new Set(without(others, [...left]));
}
/**
 * What there is of some texts that had to take the place of others. Another dish may have the new price already, or the old one too, so none of them
 * is looked for in all that is written: what their picture said, without what had to go, is taken out of it, and what is left is what came.
 * @param {Array<{ text: string, was: string }>} changes
 * @param {Array<{ text: string }>} copied  what somebody read in the result, line by line
 * @param {Array<{ text: string }>} theirs  and in the picture that changes
 * @returns {Array<{ wrong: Array<{ word: string, read: string|null }>, lines: object[], isAsItWas: boolean, isLeftOut: boolean }|null>}  for each one, null when
 *   it was made, or when nobody can tell what there is instead. `lines`: the ones that have it, none when it may be in several. `isAsItWas`: the old one is
 *   still there, and `isLeftOut`, that something had to be added to it and did not come
 */
function changesIn(changes, copied, theirs) {
  const sides = changes.map(({ text, was }) => [text, was].map(wordsOf));
  const swaps = sides.map(([words, old]) => swapOf(words, old));
  const all = lettered(sides.flat(2));
  // «Sabado» is the «Sábado» of the list, unless it is the accent that changes.
  const asListed = (one) => (all.words.has(one.word) || !all.plain.has(toneless(one.word)) ? one : { ...one, word: all.plain.get(toneless(one.word)) });
  const [now, before] = [copied, theirs].map((lines) => readFor(lines, sides.flat(2), [], all).map(asListed));
  const [whole, wasWhole] = [now, before].map(strung);
  const stays = without(before, swaps.flatMap(({ goes }) => goes));
  // Of three dishes that now cost the same, the one that changed is the one that had another price in that place.
  const came = cameIn(now, stays, new Map(sideBySide(now, before).filter(([one, was]) => isSame(one, was))));
  /** Takes out of what came the same word, when it is there. */
  const take = (one) => { const there = [...came].find((other) => isSame(one, other)); if (there) came.delete(there); return there; };
  // One that is whole, in the new text or in the old one, has its own before the others look for theirs.
  const places = sides.map(([words, old], index) => {
    const { goes, comes } = swaps[index];
    const [news, olds] = [(its) => placesApart(words, old, its), (its) => placesOf(old, its, true)].map((placesIn) => [whole, wasWhole].map(placesIn));
    const isThere = olds[0].length >= Math.max(1, olds[1].length) && news[0].length <= news[1].length;
    // The new price in another dish, where it was before, is not this one.
    const made = !(isThere && goes.length) && comes.length > 0 && (news[0].find((place) => place.some((one) => came.has(one))) || (news[0].length > news[1].length && news[0][0]));
    if (made) made.forEach((one) => came.delete(one));
    else if (isThere) goes.forEach(take);
    return { isMade: Boolean(made), isThere, old: olds[0] };
  });
  // And each one takes what it has of its own before any of them looks for what came instead: in a column nothing else says which price is of which.
  const sought = places.map(({ isMade, isThere }, index) => {
    const { goes, comes } = swaps[index];
    const isStill = isThere && !isMade && goes.length > 0;
    return { isStill, missing: isMade || isStill ? comes : comes.filter((one) => !take(one)), kept: isMade ? [] : goes.filter((one) => isStill || take(one)) };
  });
  const strangers = () => [...came].filter((one) => !swaps.some(({ goes }) => goes.some((other) => isSame(one, other))));
  return changes.map(({ text }, index) => {
    const [words, old] = sides[index];
    const { goes, comes } = swaps[index];
    const { isMade, isThere, old: its } = places[index];
    const { isStill, missing, kept } = sought[index];
    if (isMade) return null;
    const itsLines = (some) => (its.length === 1 ? linesWith(some) : []);
    /** What has to be there, in the place of what is there: «Sofía» for «Mateo». Of more than a name, all of it. */
    const instead = () => {
      const [own, place] = [notBeside(words, now, its[0]), stretch(now, its[0])];
      const names = [...goes, ...comes].some(({ word }) => hasNumber(word)) ? [] : apart(own, place);
      const [wanted, there] = names.length && names.every((some) => some.length) ? names : [own, place];
      return { wrong: [{ word: wanted.length < words.length ? asItIs(wanted) : text, read: asItIs(there) }], lines: itsLines(there), isAsItWas: true, isLeftOut: !goes.length };
    };
    const areNumbers = goes.length > 0 && goes.every(({ word }) => hasNumber(word));
    const isName = ({ word }) => isTelling(word) && !hasNumber(word) && !isOfNumber(word);
    const saysMore = (there, one) => wordsOfLine(there.at).some((its) => its.word !== one.word && isName(its) && words.some((other) => other.word === its.word));
    // «Pollo a la brasa S/ 70» instead of «S/ 65»: the dish was there before, and it only says which one it is.
    const isBeside = (one) => areNumbers && stays.some((other) => isSame(one, other) && (!hasNumber(one.word) || (saysMore(other, one) && goes.every((gone) => isOther(gone, one)))));
    // When only a number changes it is told by itself. Of «Luis» instead of «Luis Pérez», what changes is what goes; of «Jalea mixta S/ 51» instead of «Jalea S/ 38», more than the price.
    const isMore = old.some(isName) && comes.some((one) => isName(one) && !isBeside(one));
    if (isStill && (!comes.length || !areNumbers || isMore)) return instead();
    const still = kept.map((one) => {
      const same = (isStill && its.length === 1 ? its[0] : now).filter((other) => isSame(one, other));
      const own = same.filter((there) => saysMore(there, one));
      return { ...same[0], places: same.length === 1 ? same : own.length === 1 ? own : [] };
    });
    if (!comes.length) return still.length ? { wrong: [{ word: text, read: asItIs(still) }], lines: linesWith(still.flatMap((one) => one.places)), isAsItWas: true, isLeftOut: false } : null;
    const absent = missing.filter((one) => !isBeside(one));
    const off = absent.length || missing.length < comes.length ? absent : missing;
    const told = [];
    const tell = (word, read, where, isOld) => told.push({ word, read, where, isOld });
    const [names, oldNames] = [off, still].map((some) => some.filter(({ word }) => !hasNumber(word)));
    if (names.length && oldNames.length) {
      // All of the old name when it is there, and of «Camila Quispe», which had to be «Camila Torres», only «Quispe».
      const [wanted, gone] = apart(...[words, old].map((some) => some.filter(({ word }) => !hasNumber(word))));
      const run = placesOf(gone, whole, true);
      if (run.length) tell(asItIs(wanted), asItIs(stretch(now, run[0])), run.length === 1 ? run[0] : [], true);
      else tell(asItIs(stretch(words, names)), asItIs(oldNames), oldNames.flatMap((one) => one.places), true);
    }
    for (const one of off.filter(({ word }) => hasNumber(word) || !oldNames.length)) {
      const isLikely = (other) => (hasNumber(one.word) ? hasNumber(other.word) && !isOther(one, other) && shapeOf(one.word) === shapeOf(other.word) : isLike(one.word, other.word));
      const at = still.findIndex(isLikely);
      const other = at >= 0 ? still.splice(at, 1)[0] : strangers().filter(isLikely).sort((a, b) => mistakes(one.word, a.word) - mistakes(one.word, b.word))[0];
      if (other) {
        came.delete(other);
        // «$» may be all that whoever copied it knows of «S/».
        tell(...(isTurned(one, other) ? [one.said, other.said] : [one.raw, other.raw]), other.places || [other], at >= 0 && (one.word !== other.word || one.clock !== other.clock));
      }
    }
    if (told.length) {
      return {
        wrong: told.map(({ word, read }) => ({ word, read })), lines: told.every(({ where }) => where.length) ? linesWith(told.flatMap(({ where }) => where)) : [],
        isAsItWas: told.some(({ isOld }) => isOld), isLeftOut: false,
      };
    }
    if (goes.length || !missing.length) return null;
    return isThere && missing.length === comes.length ? instead() : { wrong: missing.map(({ raw }) => ({ word: raw, read: null })), lines: itsLines(its[0]), isAsItWas: false, isLeftOut: true };
  });
}

// Its logo says it, and the icon of a calendar says «Fecha:» or «Cuándo:». Nothing says «Niños:» in its place, and the one of a telephone says «Reservas:»
// when there is no other telephone. So does a pin say «Visítanos:», a verb with its «nos», which has its accent there.
const LOGO_RE = /^(?:whatsapp|instagram|facebook|tiktok|youtube|telegram|twitter|linkedin)$/;
const [ICON_RE, CALL_RE] = [
  ['fecha|d[ií]a|cu[aá]ndo|hora|horario|inicio|atenci[oó]n|evento|duraci[oó]n|lugar|d[oó]nde|local|sede|direcci[oó]n|ubicaci[oó]n|modalidad|cupo|precio|costo|valor|inversi[oó]n|entrada',
    'tel[eé]fono|telf?|fono|cel(?:ular)?|m[oó]vil|contacto|correo|e-?mail|electr[oó]nico|p[aá]gina|web',
    'date|when|day|time|hour|start|duration|place|where|venue|address|location|phone|contact|price|cost|ticket'],
  ['consulta|cita|informe|informaci[oó]n|inscripci[oó]n|inscripcione|reserva|pedido|venta|delivery|llama|rsvp|booking|reservation|order|call'],
].map((names) => new RegExp(`^(?:${names.join('|')})s?$`));
const TO_US_RE = /[áéíóú]\p{L}*nos$/u;
/** The words of a line that tell of which text it is: not what the icon beside a number says and nobody asked for, «WhatsApp 987 654 321». */
const tellingIn = (words, wanted) => new Set(words.map(({ word }) => word)
  .filter((word, _, all) => wanted.has(word) || !(ICON_RE.test(word) || LOGO_RE.test(word)) || !all.some(hasNumber)));
const LABEL_RE = /(?<![^\s,;|·•(])([^\s\d,;:|·•()][^\d,;:|·•()\n]{0,30}):(?=\s*\S)/g;
/** The words before a colon that an icon may say in their place, in one of several texts. */
function labelsOf(text, others) {
  const said = String(text || '');
  const callsIn = (words) => words.filter(({ word }) => shapeOf(word) === '☎').length;
  const all = callsIn([wordsOf(said), ...others].flat());
  return new Set([...said.matchAll(LABEL_RE)].flatMap((found, at, labels) => {
    const its = callsIn(wordsOf(said.slice(found.index + found[0].length, labels[at + 1]?.index)));
    const words = wordsOf(found[1]);
    const isCall = its > 0 && its === all;
    // «Haz tu pedido:», «Call now:». The «Don Lucho» of «Don Lucho Delivery:» is a name.
    const isAsking = isCall && words.some(({ word }) => CALL_RE.test(word)) && words.slice(1).every(({ raw, word }) => raw === word);
    return words.filter(({ word }) => isAsking || ICON_RE.test(word) || (isCall && CALL_RE.test(word)) || (TO_US_RE.test(word) && (isCall || !its))).map(({ raw }) => raw);
  }));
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
  const besides = wordsOfAll(others).map((other) => (other.map(({ word }) => word).join(' ') === its.join(' ') ? [] : other));
  const all = lettered([words, ...besides].flat());
  const read = readFor(copied, words, besides.flat(), all);
  const whole = strung(read);
  // What is another text, whole and right, has nothing of this one: «Sábado 14 de marzo», beside «Sábado 21 de marzo».
  const [taken, pending, waiting] = [new Map(), new Set(), []];
  const own = others.indexOf(text);
  besides.forEach((other, index) => {
    if (index === own) waiting.push(...words);
    // Of one that is there twice, the other one may be this one badly written. They are read in the order of the list.
    const place = placesOf(other, whole).at(index > own ? -1 : 0);
    if (place) place.forEach((one) => taken.set(one, { other, place }));
    else other.forEach((one) => { waiting.push(one); pending.add(one.word); });
  });
  if (placesOf(words, whole).some((place) => !place.every((one) => taken.has(one)))) return [];
  const free = read.filter((one) => !taken.has(one));
  const order = own < 0 ? [...waiting, ...words] : waiting;
  const inOrder = numbersInOrder(order, free) || new Map();
  // Nor does a heading that is written again and again tell it: «Vaso S/ 8» and «Jarra S/ 20», below each drink.
  const [asked, said] = [[words, ...besides].flat(), read].map(timesOf);
  const isHeading = ({ word }) => !hasNumber(word) && said.get(word) > asked.get(word);
  const lines = new Map(copied.map((line) => [line, []]));
  for (const one of free) if (!isHeading(one)) lines.get(one.at).push(one);
  for (const [line, its] of lines) lines.set(line, tellingIn(its, all.words));
  for (const one of read) one.line = lines.get(one.at);
  const inHandle = runsOf(its, whole).some((run) => run.some(isHandle));
  const used = new Set();
  const left = words.map((one, index) => ({ one, index, there: runsOf([one.word], whole).filter(([there]) => !isOther(one, there) && (isHandle(one) || !isHandle(there))) })).filter(({ one, there }) => {
    if (inOrder.has(one)) return !isSame(one, inOrder.get(one));
    const right = there.filter((run) => !run.some((it) => taken.has(it) || used.has(it)) && (!hasNumber(one.word) || isTheOne(one, run[0], words, free)));
    // Of «05:00 - 17:00», the 5 pm is the second one.
    const here = right.find(([it]) => it.clock === one.clock && it.own === one.word) || right.find(([it]) => it.clock === one.clock) || right[0];
    here?.forEach((it) => used.add(it));
    return !here;
  });
  // What another text still has to say may be there because of it, unless it is in a line of this one.
  const [odd, instead] = inOrder.size || !left.some(({ one }) => hasNumber(one.word)) ? [] : oneInPlace(order, free);
  const inPlace = new Set([...inOrder.values(), ...(instead ? [instead] : [])]);
  let strangers = free.filter((one) => !used.has(one) && !inPlace.has(one) && (hasNumber(one.word) || !its.includes(one.word))
    && (!pending.has(one.word) || its.some((word) => isTelling(word) && one.line.has(word))));
  // The 8 of «Sábados 8 am a 1 pm» is not the one of «Domingos a 1 pm»: each one that is there is of another text, which is whole and has nothing of this
  // one, or is in the place of another number. «Sábados y domingos», above the same hours, has it, and so does a text that the list says twice.
  const namesOf = (some) => tellsOf(some).filter(({ word }) => !hasNumber(word)).map(({ word }) => word);
  const names = namesOf(words);
  const isOfAnother = ([it]) => {
    if (inPlace.has(it)) return true;
    const { other = [], place = [] } = taken.get(it) || {};
    const theirs = namesOf(other);
    const ofThis = names.filter((word) => !theirs.includes(word));
    return ofThis.length > 0 && !theirs.every((word) => names.includes(word)) && !read.some((one) => ofThis.includes(one.word) && place.some(({ at }) => at === one.at));
  };
  const turned = new Set(); // the hours that are of the other half of the day: «pm» has nothing more to say
  const wrong = left.flatMap(({ one: { raw, word }, one, index, there }) => {
    if (isOfNumber(word) && [1, 2, 3].some((by) => turned.has(index - by))) return [];
    const rest = its.filter((_, at) => at !== index);
    // What another text still has to say is right there: the wrong one is first the one that is of nobody.
    const { found, place } = (inOrder.has(one) && { found: inOrder.get(one), place: 3 }) || (one === odd && { found: instead, place: 3 })
      || writtenInstead(one, rest, strangers.filter((other) => !pending.has(other.word)), all.words) || writtenInstead(one, rest, strangers, all.words) || {};
    // It is somewhere else, and nothing else is in its place. The same number of another text is not it, when it is another thing there.
    const isElsewhere = there.some((run) => run[0].kind === one.kind || !run.some((it) => taken.has(it))) && !(place > 1);
    if (isElsewhere && hasNumber(word) && there.every(isOfAnother)) return [{ word: one.said, read: null, box: null }];
    if (isElsewhere || (!found && inHandle)) return [];
    strangers = strangers.filter((other) => other !== found);
    // Nobody could tell: it is not a mistake. «@pasteles_lucia» has a _ of its own, and «24 hrs» is «24 horas».
    if ((found?.unsure && !raw.includes(UNSURE)) || (!found && (!isTelling(word) || /^\+\d{1,3}$/.test(raw) || (isOfNumber(word) && its.slice(0, index).some(hasNumber)))) || (HOURS_RE.test(word) && HOURS_RE.test(found?.word))) return [];
    if (found && isTurned(one, found)) turned.add(index);
    const [wanted, said] = turned.has(index) ? [one.said, found.said] : [raw, found?.raw];
    return [{ word: wanted, read: said || null, box: found?.box || null }];
  });
  const labels = labelsOf(text, besides);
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
  // Whoever copied it may have left the «a» of «9 am a 4 pm» out.
  const plain = (said) => said.filter(({ word }) => !LITTLE_RE.test(word)).map(({ word }) => toneless(word)).join(' ');
  const [own, theirs] = [plain(words), new Set(wordsOfAll(others).map(plain))];
  const some = copied.filter((line) => plain(wordsOfLine(line)) === own || !theirs.has(plain(wordsOfLine(line))));
  const free = some.length ? some : copied;
  // A «30» in another line is like the «32» that is in its own.
  const [whole] = placesIn(text, free);
  if (whole) return whole.lines;
  const found = new Set();
  const { words: wanted } = lettered([words, ...wordsOfAll(others)].flat());
  const saidIn = free.map((line) => {
    const inIt = tellingIn(wordsOfLine(line), wanted);
    return wordsOfLine(line).map((one) => ({ ...one, line: inIt }));
  });
  const read = saidIn.flat();
  const each = free.map((line, index) => {
    // The 45 of another dish is not the 15 of this one badly written.
    const isIn = (one) => saidIn[index].some((other) => (one.word === other.word || (isLike(one.word, other.word) && (hasNumber(one.word) ? !wanted.has(other.word) : one.word.length >= LEAST_LONG)))
      && (!hasNumber(one.word) || isTheOne(one, other, words, one.kind === 'hour' ? read : [])));
    const has = (tells.length ? tells : words).filter(isIn).map(({ word }) => word);
    return { line, index, has, most: has.join('').length };
  });
  const best = each.reduce((one, other) => (other.most > one.most ? other : one), each[0]);
  // The price of a dish is in its row, or in the line below its name: it is not the one of the first dish that costs something like it.
  const middle = ({ line: { box }, index }) => (box && best.line.box ? box.y + box.height / 2 : 100 * index);
  const farOf = (one) => Math.abs(middle(one) - middle(best)) + (one.index < best.index ? 1 : 0);
  return each
    .sort((a, b) => b.most - a.most || farOf(a) - farOf(b))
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

module.exports = { wrongWords, wordsOf, linesOf, placesIn, changesIn, swapOf, isSameHour, isOther, isSameNumber, isFigure, saysANumber, quotesIn, quotedIn, toneless, isSlipOf, mistakes, spelled };
