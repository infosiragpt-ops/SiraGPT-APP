'use strict';

/**
 * The pictures that the chat makes inside an answer («cuéntame de mi gato y ponle un
 * gorro en la foto», «escribe el cuento y dibuja la portada»), as good as the ones that
 * are asked for by themselves. For a change, a model that sees the pictures words it and
 * says what changes and what each of the others gives, and only that is taken from what
 * is painted. And somebody looks at each one until it is right (picture-harness.js).
 */

const { writePictureInstruction } = require('./picture-instruction');
const { gather, usesOf } = require('./picture-material');
const { editExactly, isWritten } = require('./exact-edit');
const { paintSides } = require('./image-edit-canvas');
const { writeChecks } = require('./picture-checks');
const { paintUntilRight, inItsPlace } = require('./picture-harness');
const { withExactColours } = require('./picture-colors');
const { keyFor, onKey, onItsKey } = require('./image-background-key');
const { asSent, drawnHere } = require('./image-source');

/** «la segunda» is the second one that the person sees: the ones of the chat, and then what they sent. */
function inOrderSeen(sources, sentIds) {
  const sentAt = ({ fileId }) => sentIds.map(String).indexOf(String(fileId));
  return [...sources].sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity) || sentAt(a) - sentAt(b));
}

/** A part that is painted close up may have to be painted again with the whole picture in sight. */
const ENOUGH_FOR_TWO = 150_000;

const nameOf = (source) => (drawnHere(source) ? source.metadata?.title : source.record?.originalName) || '';

/**
 * What somebody who sees the pictures says of the change.
 * @param {{ ask: Function, request: string, sources: object[], sentIds?: string[] }} edit  the first one of `sources` is the one
 *   that seems to change; the rest is as in writePictureInstruction
 * @returns {Promise<{ instruction: string, part: object|null, colours: object|null, behind: boolean|null, source: object|null, canvas: object|null, given: { base: number|'new', uses: object[] }|null }|null>}
 *   `source`: the one that changes, null for a new one made with them, on the `canvas` that suits it. `given`: what each of the
 *   others gives, when it was said. Null when nobody could say.
 */
async function readChange({ ask, sources, sentIds = [], ...asked }) {
  const seen = inOrderSeen(sources, sentIds);
  const change = await writePictureInstruction({ ...asked, ask, pictures: seen.map(({ buffer }) => buffer), names: seen.map(nameOf), base: seen.indexOf(sources[0]) + 1 });
  if (!change?.instruction) return null;
  const { instruction, part, colours, behind, canvas, given } = change;
  return {
    instruction, part, colours, behind, canvas,
    source: !given ? sources[0] : given.base === 'new' ? null : await asSent(seen[given.base - 1]),
    given: given && { base: given.base, uses: usesOf(given, instruction, seen.length).map((use) => ({ ...use, source: seen[use.picture - 1] })) },
  };
}

/** What goes with the one that changes: what was said that each of the others gives or, when nobody said it, all of them whole. */
const materialOf = (change, sources, most) => gather({
  uses: change?.given?.uses ?? sources.slice(1).map((source) => ({ source })), base: change?.given?.base, most, worded: Boolean(change?.given),
});

const refused = (result) => Object.assign(new Error(result.error || 'not painted'), { refused: result });
/** What the image engine painted. When it did not, its own answer is what the caller gets. */
const painted = (result) => { if (!result.ok || !result.images?.length) throw refused(result); return result; };
const orItsAnswer = (error) => { if (error.refused) return error.refused; throw error; };
/** Several that were made at the same time, as one answer of the engine: the ones that came out. */
const asOne = (results) => {
  const done = results.filter(({ ok, images }) => ok && images?.length);
  return done.length ? { ...done[0], images: done.map(({ images, exact, finished, left }) => ({ ...images[0], exact, finished, left })) } : results[0];
};

/**
 * Paints a change until it is what was asked for.
 *
 * @param {{ paint: (spec: object) => Promise<{ ok: boolean, images?: Array<{ b64: string }> }>, material: object,
 *   shapeFor: (canvas: object) => object, prompt: string, canvas: { imageBuffer: Buffer, maskBuffer?: Buffer|null, maskBounds?: object|null, operation: string }|null,
 *   change?: object|null, ask?: Function|null, request?: string, count?: number, keepsShape?: boolean, cutOut?: boolean, finish?: Function|null,
 *   timeLeft: () => number, spare?: () => number, onAgain?: () => void, signal?: AbortSignal }} edit
 *   `paint`: one picture of the image engine. `material`: what goes with the one that changes (gather). `canvas`: that one
 *   (prepareEditCanvas, and putOnKey when it has nothing behind it), null for a new one. `count`: how many times it is made. `keepsShape`: the result goes on the same canvas.
 *   `finish`: a result as it is delivered. `spare`: how much of the time there is to look at it and paint it again.
 *   `onAgain`: one of them is put right or painted again
 * @returns what the engine answered, with each finished picture in it and, in its `left`, what is still not right
 */
async function paintChange({
  paint, material, shapeFor, prompt, canvas, change = null, ask = null, request = '', count = 1, keepsShape = true, cutOut = false, finish = null,
  timeLeft, spare = timeLeft, onAgain, signal,
}) {
  const edit = async (spec) => painted(await paint(spec));
  const one = (words) => ({ imageBuffer, maskBuffer, canvas: size, note = '' }) => {
    const [first, ...others] = [...(imageBuffer ? [{ buffer: imageBuffer, mimeType: 'image/png' }] : []), ...material.images];
    return edit({
      prompt: [note, material.named(words), material.note].filter(Boolean).join('\n\n'),
      imageBuffer: first.buffer, mimeType: first.mimeType, referenceImages: others,
      ...(maskBuffer ? { maskBuffer } : {}), ...(imageBuffer ? {} : { isNew: true }), ...(size ? { canvas: size } : {}), ...(changes?.only ? { touchesLittle: true } : {}),
    });
  };
  const marked = Boolean(canvas?.maskBuffer);
  const reframes = canvas?.operation === 'reframe';
  const changes = marked ? { only: [canvas.maskBounds] } : keepsShape && !cutOut && change?.part;
  const whole = !changes && !reframes;
  const { key = null, bare = null } = canvas || {};
  const original = bare || canvas?.imageBuffer || null;
  const eyes = cutOut ? null : ask;
  const checks = eyes && writeChecks({ ask, request, description: change?.instruction || '', original, whole });
  const inColours = (result) => (whole ? withExactColours(result, prompt, { not: change?.colours?.not, signal }) : result);
  const repair = inItsPlace({ edit, shapeFor, mayRepeat: () => spare() > ENOUGH_FOR_TWO, signal });
  const make = () => {
    const startedAt = Date.now();
    return paintUntilRight({
      instruction: key ? onItsKey(prompt, key) : prompt, key, request, ask: eyes, checks, original, whole, given: material.given, colours: cutOut ? null : change?.colours, timeLeft: spare, signal, finish, onAgain,
      paint: async (words, again, mayRepeat) => {
        const view = one(words);
        if (reframes) return paintSides({ canvas, shapeFor, paint: view, mayRepeat: () => mayRepeat && timeLeft() > Date.now() - startedAt, signal });
        if (changes) {
          return editExactly({
            picture: canvas.imageBuffer, part: changes, mask: canvas.maskBuffer, trust: again, inOnePiece: isWritten(changes, change?.instruction || request),
            mayRepeat: mayRepeat && (marked || !again) && timeLeft() > ENOUGH_FOR_TWO, shapeFor, paint: view, signal,
          });
        }
        return inColours(await view(canvas || {}));
      },
      // What the person marked, or their picture inside of its new sides, is not touched twice: it is painted again.
      repair: marked || reframes ? null : async (picture, part) => inColours(await repair(picture, part)),
    }).catch(orItsAnswer);
  };
  return asOne(await Promise.all(Array.from({ length: count }, make)));
}

/**
 * Paints several of one request, new or made again from one that is there, each until it is what was asked for.
 *
 * @param {{ paint: (words: string, count: number) => Promise<object>, edit?: ((spec: object) => Promise<object>)|null, shapeFor: (canvas: object) => object,
 *   prompt: string, count?: number, request: string, piece?: string, description?: string, colours: string, ask?: Function|null, original?: Buffer|null,
 *   given?: object[], clear?: boolean, finish?: Function|null, timeLeft: () => number, spare?: () => number, onAgain?: () => void, signal?: AbortSignal }} pictures
 *   `paint`: as many as it says in one call of the image engine, and `edit`, one from another; null when the model cannot. `prompt`: what is painted.
 *   `request`: the message of the person, and `piece`, which of the things that it asks for this is; `description`: how somebody pictured it.
 *   `colours`: the words where a colour is said by its code. `clear`: with nothing behind it. `spare` and `onAgain`: as in paintChange
 * @returns what the engine answered, with each finished picture in it and, in its `left`, what is still not right
 */
async function paintAnew({
  paint, edit = null, shapeFor, prompt, count = 1, request, piece = '', description = '', colours, ask = null, original = null, given = [], clear = false, finish = null,
  timeLeft, spare = timeLeft, onAgain, signal,
}) {
  const began = Date.now();
  const checks = ask && writeChecks({ ask, request, piece, description, original });
  const key = clear ? keyFor(prompt) : null;
  const instruction = key ? onKey(prompt, key) : prompt;
  const first = await paint(instruction, count);
  if (!first.ok || !first.images?.length) return first;
  const inColours = (result) => withExactColours(result, colours, { signal });
  const repair = edit && inItsPlace({ edit: async (spec) => painted(await edit(spec)), shapeFor, mayRepeat: () => spare() > ENOUGH_FOR_TWO, signal });
  return asOne(await Promise.all(first.images.map((image) => paintUntilRight({
    instruction, request, piece, ask, checks, original, given, key, timeLeft: spare, began, signal, finish, onAgain,
    paint: async (words, again) => inColours(again ? painted(await paint(words, 1)) : { ...first, images: [image] }),
    repair: repair && (async (picture, part) => inColours(await repair(picture, part))),
  }))));
}

module.exports = { inOrderSeen, nameOf, readChange, materialOf, paintChange, paintAnew };
