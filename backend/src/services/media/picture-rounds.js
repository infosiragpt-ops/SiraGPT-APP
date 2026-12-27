'use strict';

/**
 * How a picture gets right: it is painted, somebody who sees looks at it and,
 * when something is wrong, it is put right or painted once more.
 *
 * What is wrong in a word or a hand is corrected on that same picture: painted
 * again from nothing, it lost what had come out well and brought other faults.
 * The second one is looked at too, and between two with faults the better one is
 * delivered. Never more than two are painted: each one costs.
 */

const { reviewPicture, betterPicture, wordsIn } = require('./picture-review');

const bufferOf = (result) => Buffer.from(result.images[0].b64, 'base64');

/** What is asked of the second one when it is painted again. */
const paintedAgain = (instruction, wrong) => `${instruction}\n\nA first attempt was not right: ${wrong} This time it has to be plain to see.`;

/** What is asked when only something of the first one has to be put right. */
function correction(wrong, { request = '', words = [] } = {}) {
  return [
    `Correct one thing of the supplied picture: ${wrong}`,
    'Everything else stays exactly as it is: the subject, the composition, the framing, the light, the colours, the style and every word that is already right. Nothing is added.',
    words.length && `Its words, letter by letter: ${words.map((word) => `"${word}"`).join(', ')}.`,
    request && `The picture is what somebody asked for with «${request}», to be fulfilled and not written in it.`,
  ].filter(Boolean).join('\n\n');
}

/**
 * @param {{ paint: (wrong: string|null) => Promise<object>, look: (result: object) => Promise<{ wrong?: string|null, fix?: boolean, next?: string[] }>,
 *   correct?: ((first: object, wrong: string) => Promise<object>)|null, better?: ((first: object, second: object) => Promise<number>)|null,
 *   mayRepeat: (took: number) => boolean, mayLook?: () => boolean, onError?: (error: Error) => void }} picture
 *   `paint`: told what was wrong with the first one, the second time. `correct`: puts it right on the same picture, when the
 *   model can. `better`: 0 or 1, which of the two goes. `mayRepeat`: there is time, knowing what the first one took.
 * @returns {Promise<object>} what was painted, with `next`: what they will most likely ask of it
 */
async function paintUntilRight({ paint, look, correct = null, better = null, mayRepeat, mayLook = () => true, onError = () => {} }) {
  const startedAt = Date.now();
  const first = await paint(null);
  const took = Date.now() - startedAt;
  const { wrong, fix, next } = await look(first).catch(() => ({}));
  if (!wrong || !mayRepeat(took)) return { ...first, next };
  console.log(`[images] the picture is not what was asked for; ${fix && correct ? 'putting it right' : 'painting it once more'}`);
  const second = await (fix && correct ? correct(first, wrong) : paint(wrong)).catch((error) => { onError(error); return null; });
  if (!second) return { ...first, next };
  if (!better || !mayLook()) return { ...second, next };
  const again = await look(second).catch(() => ({}));
  const goes = again.wrong && mayLook() && await better(first, second).catch(() => 1) === 0 ? first : second;
  if (again.wrong) console.log(`[images] both have something wrong; the ${goes === first ? 'first' : 'second'} one goes`);
  return { ...goes, next: goes === second && again.next?.length ? again.next : next };
}

/**
 * The same for the pictures that a tool of the chat already painted at once.
 * @param {{ result: { images: object[] }, ask: Function|null, request: string, took: number, timeLeft: () => number,
 *   paint: (wrong: string, timeoutMs: number) => Promise<object>, correct?: ((picture: Buffer, words: string, timeoutMs: number) => Promise<object>)|null }} made
 * @returns {Promise<object>} `result` with the pictures that go
 */
async function lookedAt({ result, ask, request, took, timeLeft, paint, correct = null }) {
  if (!ask) return result;
  const words = wordsIn(request);
  const limit = () => Math.max(10_000, Math.min(150_000, timeLeft()));
  // The tool ends with its time: the first picture, that is paid for, never waits for the second beyond it.
  const inTime = (work) => {
    let timer;
    return Promise.race([work, new Promise((_, late) => { timer = setTimeout(() => late(new Error('no time left')), limit()); })]).finally(() => clearTimeout(timer));
  };
  const images = await Promise.all(result.images.map(async (image) => {
    const { images: [one] } = await paintUntilRight({
      paint: (wrong) => (wrong ? inTime(paint(wrong, limit())) : { images: [image] }),
      look: (one) => reviewPicture({ ask, request, words, result: bufferOf(one) }),
      correct: correct && ((first, wrong) => inTime(correct(bufferOf(first), correction(wrong, { words }), limit()))),
      better: (first, second) => betterPicture({ ask, request, pictures: [bufferOf(first), bufferOf(second)] }),
      mayRepeat: () => timeLeft() > took * 1.2,
      mayLook: () => timeLeft() > 45_000,
    });
    return one;
  }));
  return { ...result, images };
}

module.exports = { paintUntilRight, lookedAt, paintedAgain, correction, bufferOf };
