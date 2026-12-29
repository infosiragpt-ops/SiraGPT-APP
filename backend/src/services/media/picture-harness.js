'use strict';

/**
 * Paints a picture until it is what they asked for, or as near as time allows.
 *
 * Each attempt is measured and looked at as it would be delivered (picture-review.js).
 * What is wrong in a part of it is put right there, over the picture itself, so that
 * nothing that was right is lost; what is wrong with all of it is painted again from the
 * start, saying what was wrong. The one that is delivered is the best of them, which is
 * not always the last, and what is still not right in it is told.
 *
 * Every attempt costs as much as the picture and the person pays for one. So a second one
 * is only for what is plainly wrong, and a third one for what is certain.
 */

const { writeChecks, asPainted } = require('./picture-checks');
const { quotedIn } = require('./picture-words');
const { editExactly } = require('./exact-edit');
const { measurePicture } = require('./picture-measures');
const { asTheirsSay } = require('./picture-reading');
const { lookAtPicture, languageOf, isAboutWords } = require('./picture-review');
const { flat, takeOff, onItsKey } = require('./image-background-key');
const { within } = require('../../utils/within');

const LOOK_MS = 12_000; // what a look usually takes
const USUAL_ATTEMPTS = 2;
const MOST_AT_ONCE = 4; // things that are put right together: with more, it is another picture
const LARGEST_REPAIR = 0.5; // of the picture
const ROOM = 2; // around what is wrong, in percent
const EMPTY = 100; // what a picture with nothing in it lacks
const WRITTEN = new Set(['words', 'invented']); // what is wrong is in the letters
// What can be put right without knowing where it is: what is not there, or one too many. Anything else without a place is about all of the picture.
// The text that a change of one part had to write is asked for with all that was said of it: by itself, a new name goes beside the one that had to go.
const isSomewhere = ({ kind, absent }, ofOnePart) => kind === 'count' || (Boolean(absent) && !ofOnePart);
const ONE_MORE = 1; // or one fewer: with more, whoever paints has to place them all again
// What anyone can check, seen twice: a letter, a number, something that they gave and is not there.
const CERTAIN = new Set(['words', 'count', 'given', 'invented']);
const isCertain = ({ kind, sure }) => sure && CERTAIN.has(kind);
// «Un fondo negro para mi celular»: one that seems empty may be what they asked for.
const PLAIN_RE = new RegExp([
  '\\b(?:lis[oa]s?|plan[oa]s?|s[oó]lid[oa]s?|vac[ií][oa]s?|en blanco(?! y negro)|un solo color|solid|plain|blank|empty)\\b',
  '\\b(?:tod[oa]|(?:total|completa|entera)mente|pur[oa]|fondo|pantalla|imagen|lienzo|all|pure|completely|totally|entirely) (?:negr[oa]|blanc[oa]|black|white)\\b',
  '\\b(?:black|white) (?:background|wallpaper|image|picture|screen|canvas)\\b',
].join('|'), 'i');

// Attempts in a row, of anybody, that did not leave a picture better. Whoever looks or whoever paints is not up to it
// today: for a while nobody pays for another one.
const IN_VAIN = 10;
const REST_MS = 60 * 60_000;
const inARow = { inVain: 0, restUntil: 0 };

/** How much of what they asked for is not in a picture. With `Math.ceil`, a text that is nearly right is as wrong as any other. */
const lacks = ({ blank, faults }, weigh = Number) => faults.reduce((all, { weight }) => all + weigh(weight), blank ? EMPTY : 0);

/** Where what is wrong is, with some room around it. The end of a line moves with any of its letters, and one that is cut is left half old and half new. */
const placeOf = ({ box: { x, y, width, height }, kind, wrong }) => {
  const across = kind === 'words' ? Math.max(2 * ROOM, width * 0.1) : ROOM;
  const [left, top] = [Math.max(0, x - across), Math.max(0, y - ROOM)];
  const place = { x: left, y: top, width: Math.min(100, x + width + across) - left, height: Math.min(100, y + height + ROOM) - top };
  // Of «the text on her shirt is cut» nobody knows here whether it is a thing or a line: the engine finds out.
  const isWritten = WRITTEN.has(kind);
  return isWritten || !isAboutWords(wrong) ? { ...place, isThing: !isWritten } : place;
};

/** How much of a picture some boxes cover together, from 0 to 1. */
function coveredBy(boxes) {
  const cells = new Set();
  for (const { x, y, width, height } of boxes) {
    for (let i = Math.floor(x / 5); i < Math.ceil((x + width) / 5); i += 1) {
      for (let j = Math.floor(y / 5); j < Math.ceil((y + height) / 5); j += 1) cells.add(20 * j + i);
    }
  }
  return cells.size / 400;
}

const sentence = (words) => (/[.!?]$/.test(words) ? words : `${words}.`);
/** What was wrong, in the words of whoever looked: no more an order to imitate an artist than the ones of the person. What is in quotes is written in it. */
function listed(faults) {
  const said = faults.map(({ wrong }) => sentence(asPainted(wrong, quotedIn(wrong))));
  return said.length > 1 ? said.map((words, index) => `${index + 1}. ${words}`).join('\n') : said[0];
}

/** What is told to who puts right a part of a picture that was just painted. */
function repairWords(faults, material = []) {
  const [these, them] = faults.length > 1 ? ['these things, and only they change', 'each of them'] : ['this, and only this changes', 'it'];
  return `The picture is finished except for ${these}:
${listed(faults)}

Leave ${them} as it has to be, in the style, the light, the colours and the lettering of the rest. Everything else stays exactly as it is: the composition, the framing, the people, the objects and every other word.${material.length ? `
The images after the first one show what has to be in it: ${material.map(({ what }) => what || 'material for it').join('; ')}.` : ''}`;
}

/** What is told to who paints all of it again. */
const againWords = (instruction, faults) => `${instruction}\n\nA first attempt was not right: ${listed(faults)} This time it has to be plain to see.`;

/** Whether what is wrong can be put right over the picture, without losing the rest of it. */
function isPartOfIt(faults, { changes = false, whole = true } = {}) {
  return faults.length <= MOST_AT_ONCE && coveredBy(faults.flatMap(({ box }) => box || [])) <= LARGEST_REPAIR
    && faults.every((fault) => (fault.box || isSomewhere(fault, changes && !whole)) && Math.abs(fault.off || 0) <= ONE_MORE)
    // What comes first on the list of a change is the change itself: it is asked for again, over the original.
    && !(changes && faults.some(({ check, kind }) => check === 0 && kind === 'must'));
}

/**
 * The `repair` of paintUntilRight: the image model paints only the part that is wrong, and it goes on the picture that is there.
 * @param {{ edit: (spec: { prompt: string, imageBuffer: Buffer, mimeType: string, referenceImages: object[], canvas?: object }) => Promise<object>,
 *   shapeFor: (canvas: object) => object, mayRepeat: () => boolean, signal?: AbortSignal }} by  as in editExactly. `edit`: one picture made from another
 */
const inItsPlace = ({ edit, shapeFor, mayRepeat, signal }) => (picture, { words, boxes, elsewhere, material, mayRepeat: repeats }) => editExactly({
  picture, part: { only: boxes }, inOnePiece: true, elsewhere: elsewhere && boxes.length > 0, shapeFor, mayRepeat: repeats && mayRepeat(), signal,
  paint: ({ imageBuffer, canvas, note }) => edit({
    prompt: [note, words].filter(Boolean).join('\n\n'), imageBuffer, mimeType: 'image/png', touchesLittle: true,
    referenceImages: material.map(({ buffer, mimeType = 'image/png' }) => ({ buffer, mimeType })), ...(canvas ? { canvas } : {}),
  }),
});

/**
 * The end of the time of a picture, for whoever paints it. A model that runs out of its own time is not asked again
 * for an hour (image-engine.js); one that was cut by the end of ours did nothing wrong.
 */
const untilThen = (ms, signal) => AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.round(ms)))].filter(Boolean));

/**
 * @param {{ paint: (words: string, again: boolean, mayRepeat: boolean) => Promise<object>,
 *   repair?: ((picture: Buffer, part: { words: string, boxes: object[], elsewhere: boolean, material: object[], mayRepeat: boolean }) => Promise<object|null>)|null,
 *   finish?: ((result: object) => Promise<object>)|null, instruction: string, request: string, typed?: string, piece?: string, ask?: Function|null,
 *   checks?: Promise<object[]>|object[]|null, original?: Buffer|null, whole?: boolean, given?: object[], colours?: object|null, key?: object|null,
 *   timeLeft: () => number, began?: number, turns?: () => number, most?: number, keep?: (result: object) => void,
 *   onAgain?: (done: number) => void, signal?: AbortSignal }} picture
 *   `paint`: all of it, as the image engine answers. `again`: it is not the first time that this is asked for. `mayRepeat`: what does not fit
 *   the picture that changes may be painted twice in the same attempt, which is `repeated` in the answer: that is once for each picture.
 *   `repair`: only what is in some boxes of a picture that was painted and, with `elsewhere`, what is found to change out of them (inItsPlace);
 *   null when the model cannot. `finish`: a picture as it is delivered, with its margins cut off. `instruction`: what is told to who paints, and
 *   `request`, the words of the person; `typed`: what else they wrote in the chat; `piece`: what this one shows, when they asked for more things. `ask`: who sees it, or null.
 *   `checks`: what has to be seen in it (picture-checks.js), also while it is being written. `original`: the picture that changes,
 *   and `whole`, that all of it is painted again. `given`, `colours`: as in lookAtPicture. `key`: the colour that a picture with nothing behind
 *   it is painted on (image-background-key.js), which is taken off here; its `original` has nothing behind it either. `began`: when the first one began to be painted, if it was before.
 *   `turns`: how many times the work of this one there still is, with this one. `most`: attempts, with the first one.
 *   `keep`: is told of the best one so far. `onAgain`: another one begins, and how many there were.
 * @returns {Promise<object>} what the engine answered for the best one, with `next`, what they will ask of it, and `left`, what is still not right in it
 */
async function paintUntilRight({
  paint, repair = null, finish = null, instruction, request, typed = '', piece = '', ask = null, checks = null, original = null, whole = true,
  given = [], colours = null, key = null, timeLeft, began = Date.now(), turns = () => 1, most = USUAL_ATTEMPTS, keep = () => {}, onAgain = () => {}, signal,
}) {
  // Whoever looks has until the end of the time of the picture, and then it is delivered as it is.
  const inTime = (work) => within(Math.max(1, timeLeft()), work);
  const eyes = ask && ((question) => inTime(ask(question)));
  // It is written while the first one is painted: nobody waits for it.
  const list = Promise.resolve(!ask ? [] : checks ?? writeChecks({ ask, request, piece, original, whole }))
    .then((its) => asTheirsSay({ ask: eyes, checks: its, sent: given, typed: `${request}\n${typed}` })).catch(() => []);
  const told = [];
  let mayRepeat = true;
  let onKey = null;
  /** The one that changes, on the same colour as what is painted. */
  const before = () => (key && original ? (onKey ??= flat(original, key.hex)) : original);

  /** Null when it could not be done. */
  const attempt = async (how, work) => {
    const startedAt = told.length ? Date.now() : began;
    let result = await work();
    if (!result) return null;
    mayRepeat &&= !result.repeated;
    // One that cannot be opened here is delivered as it came.
    if ((ask || key) && finish) result = await finish(result).catch(() => { signal?.throwIfAborted(); return result; });
    const painted = Buffer.from(result.images[0].b64, 'base64');
    const off = key && await takeOff(painted, key, original).catch(() => null);
    const picture = off?.picture || painted;
    if (off?.picture) result = { ...result, images: [{ ...result.images[0], b64: picture.toString('base64') }] };
    if (!told.length) keep(result);
    // The ones that are still waiting are painted, and looked at, before this one is looked at any longer.
    const spare = timeLeft() - LOOK_MS - (turns() - 1) * (Date.now() - startedAt + LOOK_MS);
    const { blank, facts } = await measurePicture(painted, { original: whole && !result.exact ? await before() : null, had: original, cutOut: Boolean(key) }).catch(() => ({ blank: false, facts: [] }));
    const { seen, faults, next } = await lookAtPicture({
      ask: spare > 0 ? eyes : null, request, piece, result: picture, original, given, colours, checks: (spare > 0 && await inTime(list)) || [], instruction, measured: facts, clear: key && Boolean(off?.clear), closer: spare > LOOK_MS,
    }).catch(() => ({ seen: false, faults: [], next: [] }));
    signal?.throwIfAborted();
    // Whoever sees an empty picture knows whether it is what they asked for.
    const one = { result, painted, seen, next, faults, blank: blank && !seen && !PLAIN_RE.test(request), took: Date.now() - startedAt };
    told.push(`${how}: ${one.blank ? 'empty' : faults.map(({ kind }) => kind).join(', ') || (seen ? 'right' : 'not looked at')}`);
    return one;
  };

  const ready = ({ result, next, faults }) => ({ ...result, next, left: faults });
  let best = await attempt('painted', () => paint(instruction, false, mayRepeat));
  keep(ready(best));
  let number = 1;
  let inVain = false; // the last thing that was put right did not leave it better
  while (lacks(best) > 0 && told.length < (best.faults.some(isCertain) ? most : Math.min(most, USUAL_ATTEMPTS))
    && timeLeft() > best.took * turns() && Date.now() >= inARow.restUntil) {
    const { faults, blank, painted, result } = best;
    const wrong = blank ? [{ kind: 'empty', wrong: 'it came out empty' }] : faults;
    const inPlace = Boolean(repair) && !blank && !inVain && isPartOfIt(faults, { changes: Boolean(original), whole });
    const material = faults.flatMap((fault) => fault.given || []);
    const boxes = faults.flatMap((fault) => (fault.box ? [placeOf(fault)] : []));
    console.log(`[images] the picture is not what was asked for (${wrong.map(({ kind }) => kind).join(', ')}); ${inPlace ? 'putting it right' : 'drawing it once more'}`);
    onAgain(told.length);
    let failed = false;
    // eslint-disable-next-line no-await-in-loop
    const next = await attempt(inPlace ? 'put right' : 'painted again', async () => {
      if (!inPlace) return paint(againWords(instruction, wrong), true, mayRepeat);
      const words = repairWords(wrong, material);
      const { exact, ...repaired } = await repair(painted, { words: key ? onItsKey(words, key) : words, boxes, elsewhere: boxes.length < faults.length, material, mayRepeat }) || {};
      // On its place in the picture, that one is still as finished as it was.
      return repaired.images && { ...repaired, ...(exact && { exact: result.exact, finished: result.finished }) };
    }).catch((error) => {
      signal?.throwIfAborted();
      console.warn('[images] another attempt failed:', error?.message || error);
      failed = true;
    });
    if (failed || (!next && !inPlace)) break;
    const better = Boolean(next) && lacks(next) < lacks(best);
    // One wrong letter fewer may be chance, and does not say that whoever paints is up to it.
    if (next?.seen) inARow.inVain = lacks(next, Math.ceil) < lacks(best, Math.ceil) ? 0 : inARow.inVain + 1;
    if (inARow.inVain >= IN_VAIN) {
      Object.assign(inARow, { inVain: 0, restUntil: Date.now() + REST_MS });
      console.warn(`[images] ${IN_VAIN} attempts in a row did not leave a picture better: for an hour, each one is painted once`);
    }
    inVain = inPlace && !better;
    // As good as the other one, or not looked at: it was painted from the start knowing what was wrong. What was put right in vain is the same picture, a little worse.
    if (better || (next && !inPlace && lacks(next) === lacks(best))) {
      best = next;
      number = told.length;
      keep(ready(best));
    }
  }
  if (told.length > 1 || best.faults.length) console.log(`[images] ${told.join(' → ')}${number === told.length ? '' : `; number ${number} is delivered`}`);
  return ready(best);
}

const MOST_TOLD = 3;
const LONGEST_FIX = 80;
const LONGEST_SAID = 160;
// Part of it may be copied from the picture, where anybody may have written it: it is read, and is never a link nor another picture of the chat.
const plain = (said) => {
  const words = said.slice(0, 2000).replace(/\w{0,12}:\/\/+/g, '').replace(/(?:\bwww\.)+/gi, '').replace(/[[\]<>`\\\s]+/g, ' ').replace(/(?<=«) | (?=»)/g, '').replace(/[\s.,;:]+$/, '').trim();
  return words.length > LONGEST_SAID ? `${words.slice(0, LONGEST_SAID).trim()}…` : words;
};
const together = (parts, and) => [parts.slice(0, -1).join('; '), parts.at(-1)].filter(Boolean).join(` ${and} `);

/**
 * What the person is told of what is still not right, and how they ask for it. Only what was seen twice:
 * nobody is told that a good picture is wrong.
 * @param {Array<{ left?: object[], title?: string }>} pictures
 * @returns {{ said: string, fix: string|null }}  both empty when there is nothing to tell. `fix`: the order that puts it right, for one picture
 */
function whatIsLeft(pictures, request) {
  const english = languageOf(request) === 'en';
  const all = pictures.flatMap(({ left = [], title = '' }) => left.filter(({ said, sure }) => said && sure).map(({ said, order }) => ({ said: plain(said), order, title })));
  // The same thing in three variants is said once.
  const told = [...new Map(all.map((one) => [`${one.said} ${one.title}`, one])).values()];
  if (!told.length) return { said: '', fix: null };
  const parts = told.slice(0, MOST_TOLD).map(({ said, title }) => (title ? `${said} (${title})` : said));
  const [{ said, order }] = told;
  const fix = order || (english ? `Fix this: ${said}` : `Corrige esto: ${said}`);
  return {
    said: english
      ? `${told.length > 1 ? 'Some details are' : 'One detail is'} not as you asked: ${together(parts, 'and')}. Ask me and I will fix ${told.length > 1 ? 'them' : 'it'}.`
      : `${told.length > 1 ? 'Unos detalles no quedaron' : 'Un detalle no quedó'} como pediste: ${together(parts, 'y')}. Pídemelo y ${told.length > 1 ? 'los corrijo' : 'lo corrijo'}.`,
    fix: pictures.length === 1 && fix.length <= LONGEST_FIX ? fix : null,
  };
}

module.exports = { paintUntilRight, inItsPlace, isPartOfIt, untilThen, whatIsLeft, _inARow: inARow };
