'use strict';

/**
 * A change that the chat makes inside an answer («cuéntame de mi gato y ponle un
 * gorro en la foto»), as precise as one that is asked for by itself: a model that
 * sees the pictures words it and says what changes and what each of the others
 * gives, only that is taken from what is painted, and somebody looks at it.
 */

const { writePictureInstruction } = require('./picture-instruction');
const { gather, usesOf } = require('./picture-material');
const { editExactly } = require('./exact-edit');
const { paintSides } = require('./image-edit-canvas');
const { reviewPicture, betterPicture } = require('./picture-review');
const { paintUntilRight, paintedAgain, bufferOf } = require('./picture-rounds');
const { withExactColours } = require('./picture-colors');
const { asSent, drawnHere } = require('./image-source');

/** «la segunda» is the second one that the person sees: the ones of the chat, and then what they sent. */
function inOrderSeen(sources, sentIds) {
  const sentAt = ({ fileId }) => sentIds.map(String).indexOf(String(fileId));
  return [...sources].sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity) || sentAt(a) - sentAt(b));
}

/** A part that is painted close up may have to be painted again with the whole picture in sight. */
const ENOUGH_FOR_TWO = 150_000;
const TO_LOOK_MS = 45_000;

const nameOf = (source) => (drawnHere(source) ? source.metadata?.title : source.record?.originalName) || '';

/**
 * What somebody who sees the pictures says of the change.
 * @param {{ ask: Function, request: string, sources: object[], sentIds?: string[] }} edit  the first one of `sources` is the one
 *   that seems to change; the rest is as in writePictureInstruction
 * @returns {Promise<{ instruction: string, part: object|null, colours: object|null, source: object|null, canvas: object|null, given: { base: number|'new', uses: object[] }|null }|null>}
 *   `source`: the one that changes, null for a new one made with them, on the `canvas` that suits it. `given`: what each of the
 *   others gives, when it was said. Null when nobody could say.
 */
async function readChange({ ask, sources, sentIds = [], ...asked }) {
  const seen = inOrderSeen(sources, sentIds);
  const change = await writePictureInstruction({ ...asked, ask, pictures: seen.map(({ buffer }) => buffer), names: seen.map(nameOf), base: seen.indexOf(sources[0]) + 1 });
  if (!change?.instruction) return null;
  const { instruction, part, colours, canvas, given } = change;
  return {
    instruction, part, colours, canvas,
    source: !given ? sources[0] : given.base === 'new' ? null : await asSent(seen[given.base - 1]),
    given: given && { base: given.base, uses: usesOf(given, instruction, seen.length).map((use) => ({ ...use, source: seen[use.picture - 1] })) },
  };
}

/** What goes with the one that changes: what was said that each of the others gives or, when nobody said it, all of them whole. */
const materialOf = (change, sources, most) => gather({
  uses: change?.given?.uses ?? sources.slice(1).map((source) => ({ source })), base: change?.given?.base, most, worded: Boolean(change?.given),
});

/**
 * Paints it, and once more when whoever looks at it says that it is not there.
 *
 * @param {{ paint: (spec: object) => Promise<{ ok: boolean, images?: Array<{ b64: string }> }>, material: object,
 *   shapeFor: (canvas: object) => object, prompt: string, canvas: { imageBuffer: Buffer, maskBuffer?: Buffer|null, maskBounds?: object|null, operation: string }|null,
 *   change?: object|null, ask?: Function|null, request?: string, keepsShape?: boolean, cutOut?: boolean, timeLeft: () => number, signal?: AbortSignal }} edit
 *   `paint`: one picture of the image engine. `material`: what goes with the one that changes (gather). `canvas`: that one
 *   (prepareEditCanvas), null for a new one. `keepsShape`: the result goes on the same canvas.
 * @returns what the engine answered, with the finished picture in it
 */
async function paintChange({
  paint, material, shapeFor, prompt, canvas, change = null, ask = null, request = '', keepsShape = true, cutOut = false, timeLeft, signal,
}) {
  const refused = (result) => Object.assign(new Error(result.error || 'not painted'), { refused: result });
  const one = (words) => async ({ imageBuffer, maskBuffer, canvas: size, note = '' }) => {
    const [first, ...others] = [...(imageBuffer ? [{ buffer: imageBuffer, mimeType: 'image/png' }] : []), ...material.images];
    const result = await paint({
      prompt: [note, material.named(words), material.note].filter(Boolean).join('\n\n'),
      imageBuffer: first.buffer, mimeType: first.mimeType, referenceImages: others,
      ...(maskBuffer ? { maskBuffer } : {}), ...(canvas ? {} : { isNew: true }), ...(size ? { canvas: size } : {}), ...(changes?.only ? { touchesLittle: true } : {}),
    });
    if (!result.ok || !result.images?.length) throw refused(result);
    return result;
  };
  const changes = canvas?.maskBuffer ? { only: [canvas.maskBounds] } : keepsShape && !cutOut && change?.part;
  const startedAt = Date.now();
  const mayRepeat = () => timeLeft() > Date.now() - startedAt;
  const attempt = async (words, again = false) => {
    const view = one(words);
    if (canvas?.operation === 'reframe') return paintSides({ canvas, shapeFor, paint: view, mayRepeat, signal });
    if (changes) return editExactly({ picture: canvas.imageBuffer, part: changes, mask: canvas.maskBuffer, trust: again, mayRepeat: !again && timeLeft() > ENOUGH_FOR_TWO, shapeFor, paint: view, signal });
    return withExactColours(await view(canvas || {}), prompt, { not: change?.colours?.not, signal });
  };
  try {
    if (!ask || !change || cutOut || canvas?.maskBuffer) return await attempt(prompt);
    const original = canvas?.imageBuffer || null;
    const { next, ...result } = await paintUntilRight({
      paint: (wrong) => attempt(wrong ? paintedAgain(prompt, wrong) : prompt, Boolean(wrong)),
      look: (painted) => reviewPicture({ ask, request, original, given: material.given, colours: change.colours, result: bufferOf(painted) }),
      better: (first, second) => betterPicture({ ask, request, original, pictures: [bufferOf(first), bufferOf(second)] }),
      mayRepeat: (took) => timeLeft() > took * 1.2,
      mayLook: () => timeLeft() > TO_LOOK_MS,
      onError: (error) => {
        signal?.throwIfAborted();
        if (!error.refused) console.warn('[images] second attempt failed:', error?.message || error);
      },
    });
    return result;
  } catch (error) {
    if (error.refused) return error.refused;
    throw error;
  }
}

module.exports = { inOrderSeen, nameOf, readChange, materialOf, paintChange };
