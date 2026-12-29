'use strict';

/**
 * A change by words alone that touches nothing else.
 *
 * An image model paints the whole picture again to change one thing, and a face,
 * a text or a texture that nobody mentioned comes back a little different and
 * softer. Here the person's picture stays as it is and only what changed is
 * taken from the new one (workers/exact-edit.worker.js). A small part of a large
 * picture is painted by itself, close up, so that it has all its detail.
 */

const sharp = require('sharp');
const { Semaphore } = require('../../utils/async-semaphore');
const { inThread } = require('../../utils/in-thread');
const { quotedIn } = require('./picture-words');

const WORKER = require.resolve('../../workers/exact-edit.worker.js');
const COMPARED_SIDE = 1024; // the size where the worker compares two pictures
const LIMIT_MS = 45_000;
const MAX_PIXELS = 40 * 1024 * 1024;
const LEAST_PIXELS = 640 * 480; // a smaller picture gains more from being painted again, larger
const LOOSEST_SEAM = 10; // how different both may be just outside the change, in levels of 255
const AROUND = 0.6; // of a part, on each side: what the model sees around it
const LEAST_SIDE = 256;
const SEEN_SIDE = 1024; // the model sees a close up at least this large
const LARGEST_PART = 0.4; // of the picture; from there on, it is painted whole
const REST_MS = 60 * 60_000;
const threads = new Semaphore(2);
// Close ups in a row that did not fit. After three, the whole picture is painted at once for a while: nobody pays for two.
const closeUps = { missed: 0, restUntil: 0 };
const closeUpsOfWords = { missed: 0, restUntil: 0 }; // small letters are the hardest ones, and say nothing of the rest
/**
 * Whether what changes is something written. Whoever wrote the instruction says what is in each box; when nobody did, what is written comes in
 * quotes. In doubt it is written: small letters are the ones that come half old and half new.
 */
const isWritten = ({ only }, instruction) => (only?.some(({ isThing }) => isThing !== undefined)
  ? only.some(({ isThing }) => isThing === false) : quotedIn(instruction).length > 0);

const open = (buffer) => sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: 'none' });

async function pixelsOf(buffer) {
  const { data, info } = await open(buffer).rotate().toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
}

/** The part of a picture where the change is, with what is around it, or null when it is most of it. */
function closeUp(only, { width, height }) {
  if (!only?.length) return null;
  const ends = (from, long, size) => {
    const [start, end] = [Math.min(...only.map((box) => box[from])), Math.max(...only.map((box) => box[from] + box[long]))].map((value) => (value * size) / 100);
    const around = Math.max((end - start) * AROUND, size * 0.06, (LEAST_SIDE - (end - start)) / 2);
    return [Math.max(0, Math.floor(start - around)), Math.min(size, Math.ceil(end + around))];
  };
  // No model paints a strip well: its short side grows.
  const grown = ([from, to], size, least) => {
    const long = Math.min(size, Math.max(to - from, least));
    const start = Math.max(0, Math.min(size - long, Math.round((from + to - long) / 2)));
    return [start, start + long];
  };
  const across = ends('x', 'width', width);
  const down = ends('y', 'height', height);
  const [left, right] = grown(across, width, Math.ceil((down[1] - down[0]) / 2));
  const [top, bottom] = grown(down, height, Math.ceil((right - left) / 2));
  const part = { left, top, width: right - left, height: bottom - top };
  return part.width * part.height <= width * height * LARGEST_PART ? part : null;
}

/** What is added at the sides, as a mirror, so that a picture has proportions that the model paints. */
function marginsFor({ width, height }, shape) {
  const wanted = shape.width / shape.height;
  const missing = [Math.max(0, Math.round(height * wanted) - width), Math.max(0, Math.round(width / wanted) - height)];
  const [x, y] = Math.abs(Math.log(width / height / wanted)) < 0.02 ? [0, 0] : missing;
  return { left: x >> 1, right: x - (x >> 1), top: y >> 1, bottom: y - (y >> 1) };
}

const percent = (value, size) => Math.round((value * 100) / size);
const closeUpNote = (part, { width, height }) => `The first image is a part of a larger picture, seen close up: it goes from ${percent(part.left, width)} % to ${percent(part.left + part.width, width)} % of its width and from ${percent(part.top, height)} % to ${percent(part.top + part.height, height)} % of its height. A place that the instruction mentions is a place of the larger picture. Keep the framing, the scale, the light and everything that touches the edges exactly as they are, because it goes back to its place.`;

/**
 * What stays, for the worker: a byte for each point, at the size where both pictures are compared.
 * @param {Buffer} mask  a PNG where what may change is transparent
 */
async function keptAt(mask, { width, height }) {
  const scale = Math.min(1, COMPARED_SIDE / Math.max(width, height));
  const alpha = await open(mask).extractChannel('alpha').resize(Math.round(width * scale), Math.round(height * scale), { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  return Uint8Array.from(alpha, (v) => (v ? 255 : 0));
}

/**
 * Takes from `painted` only what changed.
 * @param {{ original: Picture, painted: Buffer, only?: Box[], stays?: Box[], kept?: Uint8Array, grew?: boolean, trust?: boolean, elsewhere?: boolean, inOnePiece?: boolean, cutAt?: object, signal?: AbortSignal }} edit
 *   `kept`: what stays, said point by point (keptAt), when the person marked a zone or, with `grew`, when the picture has new sides.
 *   `trust`: what is in the zone is taken as it came, with whatever else changed; `inOnePiece`, without the rest. `elsewhere`: what plainly changed out of it is taken too. `cutAt`: where it is cut, from 0 to 1, on each side where the picture goes on.
 * @returns {Promise<{ data: Uint8Array, width: number, height: number, taken: number, seam: number }|null>}  null when both do not fit
 */
async function takeChange({ original, painted, signal, ...edit }) {
  const { width, height } = original;
  const seen = await pixelsOf(painted);
  if (Math.abs(Math.log((seen.width / seen.height) / (width / height))) >= 0.04) return null;
  const copy = { width, height, data: Uint8Array.from(original.data) };
  const found = await threads.run(() => inThread(WORKER, { original: copy, painted: seen, seam: LOOSEST_SEAM, ...edit }, {
    signal, limitMs: LIMIT_MS, transferList: [copy.data.buffer, seen.data.buffer],
  }), { signal });
  const fits = Boolean(found?.data);
  console.log(`[images] exact edit: ${fits ? 'fits' : 'does not fit'}, ${found ? `${(found.taken * 100).toFixed(1)} % is new, seam ${found.seam}` : 'nothing is the same'}${Object.values(edit.cutAt || {}).some((at) => at !== null) ? ', close up' : ''}`);
  return fits ? { data: found.data, width, height, taken: found.taken, seam: found.seam } : null;
}

/** What is outside of the zone, from the original to the last byte. */
async function protect(changed, picture, mask) {
  const { data, width, height } = await pixelsOf(picture);
  const over = await sharp(data, { raw: { width, height, channels: 3 } }).joinChannel(await open(mask).extractChannel('alpha').png().toBuffer()).png().toBuffer();
  return sharp(changed, { limitInputPixels: MAX_PIXELS }).composite([{ input: over }]).removeAlpha().png().toBuffer();
}

/**
 * Paints a change and puts it on the picture.
 *
 * @param {{ picture: Buffer, part: { only?: Box[], stays?: Box[] }, mask?: Buffer|null, shapeFor: (canvas: Size) => Size,
 *   paint: (view: { imageBuffer: Buffer, maskBuffer?: Buffer, canvas?: Size, note: string }) => Promise<{ images: Array<{ b64: string }> }>,
 *   trust?: boolean, elsewhere?: boolean, inOnePiece?: boolean, mayRepeat?: boolean, signal?: AbortSignal }} edit
 *   `mask`: the zone that the person marked, transparent; nothing outside of it changes, and `part.only` is the box around it.
 *   `part`: what changes, or who stays when the rest does; without boxes, it is found by comparing. `shapeFor`: the
 *   proportions that the model paints for a canvas. `paint`: draws the change on what it is given. `trust`: it is the
 *   second time that this is asked for. `elsewhere`: something changes too that no box says where. `inOnePiece`: what changes is taken
 *   with what is between, as the letters of a word are, and not point by point. Its boxes say whether each one is about a thing or about
 *   something written (`isThing`), when that is known.
 *   `mayRepeat`: there is time to paint the whole picture if the close up does not fit.
 * @returns the result of `paint` with the exact picture in it, `exact: true`; as it was painted when it cannot be put on the other.
 *   `repeated`: the close up did not fit, and it was painted twice
 */
async function editExactly({ picture, part, mask = null, shapeFor, paint, trust = false, elsewhere = false, inOnePiece = false, mayRepeat = true, signal }) {
  // Who was meant to stay may be what was not right («más pequeño», «de espaldas»): the second time it comes as it is painted.
  const possible = !(trust && part.stays) && (await open(picture).stats()).isOpaque;
  const whole = possible ? await pixelsOf(picture) : null;
  if (!whole || whole.width * whole.height < LEAST_PIXELS) return paint({ imageBuffer: picture, ...(mask ? { maskBuffer: mask } : {}), note: '' });
  const size = { width: whole.width, height: whole.height };
  const image = ({ data, width, height }) => sharp(data, { raw: { width, height, channels: 3 } });

  /** Paints a view of the picture. Gives back what was painted and, when it fits, that view with the change in it. */
  const change = async (view, note) => {
    const margins = marginsFor(view, shapeFor({ width: view.width, height: view.height }));
    const canvas = { width: view.width + margins.left + margins.right, height: view.height + margins.top + margins.bottom };
    const all = view.width === size.width && view.height === size.height;
    const framed = canvas.width > view.width || canvas.height > view.height;
    const seen = all && !framed ? whole.data
      : new Uint8Array(await image(whole).extract(view).extend({ ...margins, extendWith: 'mirror' }).raw().toBuffer());
    const larger = Math.max(1, SEEN_SIDE / Math.max(canvas.width, canvas.height));
    const shownAt = [Math.round(canvas.width * larger), Math.round(canvas.height * larger)];
    const shown = all && !framed ? picture : await image({ ...canvas, data: seen }).resize(...shownAt, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
    const zone = mask && (all && !framed ? mask : await open(await open(mask).extract(view).extend({ ...margins, background: '#ffffff' }).png().toBuffer()).resize(...shownAt, { fit: 'fill', kernel: 'nearest' }).png().toBuffer());
    const result = await paint({ imageBuffer: shown, ...(zone ? { maskBuffer: zone } : {}), canvas, note });
    const boxes = (list) => list?.map((box) => ({
      ...box,
      x: (((box.x * size.width) / 100 - view.left + margins.left) * 100) / canvas.width,
      y: (((box.y * size.height) / 100 - view.top + margins.top) * 100) / canvas.height,
      width: (box.width * size.width) / canvas.width, height: (box.height * size.height) / canvas.height,
    }));
    const stays = part.stays && (part.stays.length ? part.stays : [{ x: 0, y: 0, width: 100, height: 100 }]);
    const changed = await takeChange({
      original: { ...canvas, data: seen }, painted: Buffer.from(result.images[0].b64, 'base64'), trust, elsewhere, inOnePiece, signal,
      ...(zone ? { kept: await keptAt(zone, canvas) } : stays ? { stays: boxes(stays) } : { only: part.only?.length ? boxes(part.only) : null }),
      // What is beyond those sides, also in the margins, does not go back to the picture.
      cutAt: {
        left: view.left > 0 ? margins.left / canvas.width : null,
        right: view.left + view.width < size.width ? (margins.left + view.width) / canvas.width : null,
        top: view.top > 0 ? margins.top / canvas.height : null,
        bottom: view.top + view.height < size.height ? (margins.top + view.height) / canvas.height : null,
      },
    }).catch((error) => {
      signal?.throwIfAborted();
      console.warn('[images] exact edit failed:', error?.message || error);
      return null;
    });
    // Close up, a zone that does not meet the picture well is worth painting again with all of it in sight.
    if (!changed || (zone && !all && changed.seam > LOOSEST_SEAM)) return { result, changed: null };
    return { result, changed: framed ? image(changed).extract({ left: margins.left, top: margins.top, width: view.width, height: view.height }) : image(changed) };
  };
  const deliver = async (result, exact) => {
    const changed = await exact.png().toBuffer();
    return { ...result, exact: true, images: [{ ...result.images[0], b64: (mask ? await protect(changed, picture, mask) : changed).toString('base64') }] };
  };

  const past = inOnePiece && !part.only?.every(({ isThing }) => isThing) ? closeUpsOfWords : closeUps;
  // A second time it is seen whole, as nobody knows what was wrong with the place; the one that the person marked is right.
  const near = mayRepeat && !elsewhere && (!trust || mask) && Date.now() >= past.restUntil ? closeUp(part.only, size) : null;
  if (near) {
    const { result, changed } = await change(near, closeUpNote(near, size));
    past.missed = changed ? 0 : past.missed + 1;
    if (past.missed >= 3) Object.assign(past, { missed: 0, restUntil: Date.now() + REST_MS });
    if (changed) return deliver(result, image(whole).composite([{ input: await changed.png().toBuffer(), left: near.left, top: near.top }]));
  }
  const { result, changed } = await change({ left: 0, top: 0, ...size }, '');
  const its = near ? { ...result, repeated: true } : result;
  return changed ? deliver(its, changed) : its;
}

module.exports = { editExactly, isWritten, takeChange, keptAt, pixelsOf, protect, closeUp, marginsFor, LEAST_PIXELS, _closeUps: closeUps };
