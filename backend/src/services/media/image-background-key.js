'use strict';

/**
 * Real transparency for editors whose API refuses `background: transparent`,
 * for new pictures, that no API paints without one, and for a change of a
 * picture that has nothing behind it. The SAME model paints a flat key color
 * behind the subject and the key is removed here, so the user's chosen model
 * never changes.
 */
const sharp = require('sharp');
const { setImmediate: yieldTurn } = require('node:timers/promises');

const MAX_PIXELS = 40 * 1024 * 1024;

const KEYS = [
  { name: 'magenta', hex: '#FF00FF', rgb: [255, 0, 255] },
  { name: 'green', hex: '#00FF00', rgb: [0, 255, 0] },
  { name: 'cyan', hex: '#00FFFF', rgb: [0, 255, 255] },
  { name: 'yellow', hex: '#FFFF00', rgb: [255, 255, 0] },
];
const distance = (r, g, b, key) => Math.hypot(r - key[0], g - key[1], b - key[2]);

/** The key color farthest from everything in the source picture and, when it changes, from what is said that it will have. */
async function pickKeyColor(buffer, words = '') {
  const { data } = await sharp(buffer, { limitInputPixels: MAX_PIXELS }).rotate().flatten({ background: '#ffffff' })
    .resize(96, 96, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const times = timesIn(words);
  return leastOf(KEYS, (key) => {
    let near = 0;
    for (let i = 0; i < data.length; i += 3) if (distance(data[i], data[i + 1], data[i + 2], key.rgb) < 150) near += 1;
    // A hundredth of the picture weighs as much as being said twice.
    return times(key) + (200 * near) / (data.length / 3);
  });
}
const leastOf = (list, amount) => list.map((one) => [one, amount(one)]).reduce((best, next) => (next[1] < best[1] ? next : best))[0];

// What a picture has when these are said of it: that color would be taken off with the key.
const HAS = {
  magenta: /\b(?:magenta|fucsia|fuchsia|rosa|rosad\w*|rosas|pinks?|morad\w*|purple|violet\w*|lilas?|purpura|flamencos?|flamingos?|unicorni\w*|unicorns?)\b/g,
  green: /\b(?:verd\w*|greens?|lim[ao]n?|limes?|plantas?|plants?|hojas?|leaf|leaves|arbol\w*|trees?|cesped|grass|ranas?|frogs?|cactus|dinosaur\w*)\b/g,
  cyan: /\b(?:cian|cyan|turques\w*|turquoise|celestes?|aqua\w*|azul\w*|blues?|agua|water|cielo|sky|mar|sea)\b/g,
  yellow: /\b(?:amarill\w*|yellows?|dorad\w*|gold\w*|oro|sol|soles|suns?|miel|honey|bananas?|platanos?|girasol\w*|sunflowers?|quesos?|cheese|abejas?|bees?|estrellas?|stars?)\b/g,
};
const CODE = /#([0-9a-f]{6}|[0-9a-f]{3})\b/g;
const NEAR_CODE = 180;

/** How many times each key is said of a picture, by its name or by the code of a color like it. */
function timesIn(words) {
  const said = String(words || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const codes = [...said.matchAll(CODE)].map(([, code]) => (code.length === 3 ? code.replace(/./g, '$&$&') : code).match(/../g).map((two) => parseInt(two, 16)));
  return ({ name, rgb }) => (said.match(HAS[name]) || []).length + 10 * codes.filter((code) => distance(...code, rgb) < NEAR_CODE).length;
}
/** The key color for a picture that is not painted yet: the one that is said least of it. */
const keyFor = (words) => leastOf(KEYS, timesIn(words));

/** What is told to who paints a new picture with nothing behind it. */
const onKey = (prompt, key) => `${prompt}\n\nThe picture is delivered with nothing behind it, cut out along its edges. For that, paint it whole and by itself, with a margin on every side, on a perfectly flat, uniform ${key.name} background (${key.hex}) that fills every background pixel, including the holes inside it. Wherever the words above say transparent, white or without a background, it is that ${key.name}, and never a checkerboard. No shadow, gradient, texture, reflection or glow on the background, and no ${key.name} in the picture itself. Keep the edges clean.`;

/** What is told to who changes a picture that is on its key. */
const onItsKey = (prompt, key) => `${prompt}\n\nWhat is behind the picture is not a part of it: one flat, uniform ${key.name} (${key.hex}) that is taken off later. It stays exactly that color from edge to edge, in every hole and also where something is gone, with no gradient, texture, glow or shadow that was not asked for, and no ${key.name} goes in what changes.`;

function keyedPrompt(prompt, key) {
  return `${prompt}\n\nPlace the unchanged subject on a perfectly flat, uniform ${key.name} background (${key.hex}) that fills every background pixel, including holes inside the subject. No shadow, gradient, texture, reflection or glow on the background, and no ${key.name} on the subject. Keep the edges clean.`;
}

const CLEAR = 60; // as far from it as what was painted of it gets
const REACH = 3; // points from its edge that may be mixed with it
const SHADOW = 0.4; // of it in a point, for a shadow or a glow on it: they go further than an edge
const FITS = 28; // how far a mixed point is from the line between the two colors
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

/** Reads how much of the key a point has: what the channels where it is high are over the ones where it is low. Nothing gray, black or white has any. */
function readerOf(data, key, painted) {
  const [high, low] = [[0, 1, 2].filter((c) => key.rgb[c]), [0, 1, 2].filter((c) => !key.rgb[c])];
  const [h, hh, l, ll] = [high[0], high.at(-1), low[0], low.at(-1)];
  const whole = Math.min(painted[h], painted[hh]) - Math.max(painted[l], painted[ll]);
  const [one, other] = high.length > 1 ? high : low;
  return {
    share: (i) => Math.max(0, Math.min(1, (Math.min(data[i + h], data[i + hh]) - Math.max(data[i + l], data[i + ll])) / whole)),
    /** Whether it is the key with some gray, black or white in it, and no other color. */
    isShade: (i, share) => Math.abs(data[i + one] - data[i + other] - share * (painted[one] - painted[other])) < 26,
  };
}

/**
 * Turn the key color into alpha. Throws when the model did not paint a flat
 * key background: an opaque picture is never delivered as transparent.
 */
async function removeKeyBackground(buffer, key) {
  const { data, info } = await sharp(buffer, { limitInputPixels: MAX_PIXELS }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  // The model rarely hits the exact hex: measure the color it painted.
  const border = [];
  const take = (x, y) => { const i = (y * width + x) * 4; if (distance(data[i], data[i + 1], data[i + 2], key.rgb) < 120) border.push(i); };
  for (let x = 0; x < width; x += 1) { take(x, 0); take(x, height - 1); }
  for (let y = 0; y < height; y += 1) { take(0, y); take(width - 1, y); }
  if (border.length < (width + height) * 0.5) throw new Error('El modelo no devolvió un fondo uniforme que se pueda quitar.');
  const median = (channel) => { const values = border.map((i) => data[i + channel]).sort((a, b) => a - b); return values[values.length >> 1]; };
  const painted = [median(0), median(1), median(2)];
  const { share, isShade } = readerOf(data, key, painted);
  const size = width * height;
  const [red, green, blue] = painted;

  // 1: nothing. 2: a shadow or a glow on it. 3: next to one of them, or up to REACH points away.
  const what = new Uint8Array(size);
  let cleared = 0;
  for (let p = 0, i = 0; p < size; p += 1, i += 4) {
    if (p % 1_048_576 === 0) await yieldTurn(); // eslint-disable-line no-await-in-loop
    const [r, g, b] = [data[i] - red, data[i + 1] - green, data[i + 2] - blue];
    if (r * r + g * g + b * b <= CLEAR * CLEAR) { what[p] = 1; cleared += 1; }
  }
  if (cleared >= size * 0.995) throw new Error('El modelo no conservó el contenido de la imagen.');

  /** Adds to `list` the points around one that are still nothing of that, as `mark` says that they are. */
  const reach = (p, list, mark) => {
    const x = p % width;
    for (let y = p >= width ? p - x - width : p - x; y <= p - x + width && y < size; y += width) {
      for (let u = x && x - 1; u <= x + 1 && u < width; u += 1) if (!what[y + u] && (what[y + u] = mark(y + u))) list.push(y + u);
    }
  };
  const next = () => 3;
  const isShadow = (p) => { const part = share(4 * p); return part >= SHADOW && isShade(4 * p, part) ? 2 : 0; };
  const shadows = [];
  const edges = [];
  for (let p = 0; p < size; p += 1) {
    if (p % 262_144 === 0) await yieldTurn(); // eslint-disable-line no-await-in-loop
    // Most of the points have the same all around them.
    if (what[p] === 1 && (!what[p + 1] || !what[p - 1] || !what[p + width] || !what[p - width] || !what[p - width - 1] || !what[p - width + 1] || !what[p + width - 1] || !what[p + width + 1])) edges.push(p);
  }
  for (const p of edges) reach(p, shadows, isShadow);
  for (let at = 0; at < shadows.length; at += 1) {
    if (at % 65_536 === 0) await yieldTurn(); // eslint-disable-line no-await-in-loop
    reach(shadows[at], shadows, isShadow);
  }
  const mixed = [];
  for (const p of edges) reach(p, mixed, next);
  for (const p of shadows) reach(p, mixed, next);
  const first = mixed.length;
  for (let far = 1, from = 0; far < REACH; far += 1) {
    const to = mixed.length;
    for (; from < to; from += 1) reach(mixed[from], mixed, next);
  }

  // Each one is some of the subject next to it and some of the key: the color of the subject, and as much of it as there is.
  const as = new Uint8Array(4 * mixed.length);
  for (let at = 0; at < mixed.length; at += 1) {
    if (at % 16_384 === 0) await yieldTurn(); // eslint-disable-line no-await-in-loop
    const p = mixed[at];
    const i = 4 * p;
    const [r, g, b] = [data[i] - red, data[i + 1] - green, data[i + 2] - blue];
    const x = p % width;
    let best = -1;
    let part = 1;
    let furthest = 0;
    for (let way = 0; way < 8; way += 1) {
      const [dx, dy] = AROUND[way];
      for (let step = 1, u = x + dx, q = p + dx + dy * width; step <= REACH + 1 && u >= 0 && u < width && q >= 0 && q < size; step += 1, u += dx, q += dx + dy * width) {
        if (what[q] === 1 || what[q] === 2) break;
        const j = 4 * q;
        const s = data[j] - red;
        const t = data[j + 1] - green;
        const w = data[j + 2] - blue;
        const long = s * s + t * t + w * w;
        if (long <= furthest) continue;
        const some = Math.max(0, Math.min(1, (r * s + g * t + b * w) / long));
        const off = (r - some * s) ** 2 + (g - some * t) ** 2 + (b - some * w) ** 2;
        if (off <= FITS * FITS) { best = j; part = some; furthest = long; }
      }
    }
    const from = best >= 0 && part < 0.97 ? best : i;
    // The middle of a thin line has some of the key too.
    const some = share(from);
    const isMixed = some > 0.08 && (best < 0 ? at < first : what[from >> 2] === 3 && isShade(from, some));
    leave(from, isMixed ? some : 0, from === i ? 1 : part, as, 4 * at);
  }
  /** Writes `part` of a point, without the `some` of the key that is in it. */
  function leave(from, some, part, into, at) {
    for (let c = 0; c < 3; c += 1) into[at + c] = Math.max(0, Math.min(255, Math.round((data[from + c] - painted[c] * some) / Math.max(1 - some, 0.01))));
    into[at + 3] = Math.round(data[from + 3] * (1 - some) * part);
  }
  for (const p of shadows) leave(4 * p, share(4 * p), 1, data, 4 * p);
  for (let at = 0; at < mixed.length; at += 1) for (let c = 0; c < 4; c += 1) data[4 * mixed[at] + c] = as[4 * at + c];
  // White, for a program that does not know that there is nothing.
  for (let p = 0, i = 0; p < size; p += 1, i += 4) {
    if (p % 1_048_576 === 0) await yieldTurn(); // eslint-disable-line no-await-in-loop
    if (what[p] === 1) { data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 0; }
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

const LARGEST = 80 * 1024 * 1024;
/** Whether a picture has nothing behind what it shows: most of its border is empty, and not all of it. */
async function isCutOut(buffer) {
  if (!(await sharp(buffer, { limitInputPixels: LARGEST, failOn: 'none' }).metadata()).hasAlpha) return false;
  const { edge, solid } = await remainsOf(buffer);
  return edge < 0.5 && solid > 0.002;
}

/** A canvas of image-edit-canvas.js whose picture has nothing behind it, on the key that is taken off once it is changed. */
async function putOnKey(canvas, words) {
  const key = await pickKeyColor(canvas.imageBuffer, words);
  return { ...canvas, key, bare: canvas.imageBuffer, imageBuffer: await flat(canvas.imageBuffer, key.hex) };
}
/** A picture with nothing behind it on another canvas: there is nothing to paint around it. */
async function withNewSides(buffer, { width, height, exact }) {
  const upright = await sharp(buffer, { limitInputPixels: LARGEST }).rotate().ensureAlpha().png().toBuffer();
  const { width: wide, height: high } = await sharp(upright).metadata();
  const [across, down] = exact ? [width, height] : [Math.max(wide, Math.round((high * width) / height)), Math.max(high, Math.round((wide * height) / width))];
  return sharp(upright).resize(across, down, { fit: 'contain', background: '#00000000' }).png().toBuffer();
}
const flat = (buffer, color) => sharp(buffer, { limitInputPixels: LARGEST }).flatten({ background: color }).png().toBuffer();

/** What there is of a background in a picture: `edge`, of its border; `haze`, of its points, half there; `left`, like the key; and `solid`, all that is there. */
async function remainsOf(buffer, key = null) {
  const { data, info: { width, height } } = await sharp(buffer, { limitInputPixels: LARGEST, failOn: 'none' }).resize(256, 256, { fit: 'inside', kernel: 'nearest', withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { share, isShade } = key ? readerOf(data, key, key.rgb) : { share: () => 0 };
  let [haze, left, edge, solid] = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const [x, y, alpha] = [(i / 4) % width, Math.floor(i / 4 / width), data[i + 3]];
    if (alpha > 12 && alpha < 243) haze += 1;
    if (alpha <= 127) continue;
    solid += 1;
    if (share(i) > 0.5 && isShade(i, share(i))) left += 1;
    if (!x || !y || x === width - 1 || y === height - 1) edge += 1;
  }
  const all = width * height;
  return { left: left / all, haze: haze / all, solid: solid / all, edge: edge / (2 * (width + height)) };
}

/** What did not change, as it was: a glass or a shadow that is half there loses nothing on its way through the key. */
async function withWhatStayed(bare, painted, key, original) {
  const pointsOf = async (buffer) => {
    const { data, info } = await sharp(buffer, { limitInputPixels: MAX_PIXELS }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { buffer: bytes, byteOffset } = data.byteOffset % 4 ? Uint8Array.from(data) : data;
    return { ...info, points: new Uint32Array(bytes, byteOffset, info.width * info.height) };
  };
  const before = await pointsOf(await flat(original, key.hex));
  const { points: stayed, width, height } = await pointsOf(painted);
  if (before.width !== width || before.height !== height) return bare;
  for (let p = 0; p < stayed.length; p += 1) stayed[p] = stayed[p] === before.points[p] ? 1 : 0;
  before.points = null;
  const [{ points: was }, { points: now }] = [await pointsOf(original), await pointsOf(bare)];
  for (let p = 0; p < now.length; p += 1) if (stayed[p]) now[p] = was[p];
  return sharp(Buffer.from(now.buffer, now.byteOffset, now.byteLength), { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/**
 * Takes off the key of a picture, or the plain background that was painted instead.
 * @param {Buffer} painted
 * @param {object} key
 * @param {Buffer|null} [original]  the one that was changed, with nothing behind it
 * @returns {Promise<{ picture: Buffer|null, clear: boolean }>}  `clear`: it is gone, and not only a part of it: a frame around the
 *   key, a gradient that leaves it, a glow on it. No picture when nothing could be taken off.
 */
async function takeOff(painted, key, original = null) {
  let picture = await removeKeyBackground(painted, key).catch(async () => (
    // The grey and white squares would still be seen through its holes.
    await require('./picture-measures').paintedSquares(painted) ? null : require('./image-cutout').cutoutBackground(painted)
  ));
  if (!picture) return { picture: null, clear: false };
  if (original) picture = await withWhatStayed(picture, painted, key, original);
  const [now, before] = [await remainsOf(picture, key), original ? await remainsOf(original, key) : { left: 0, haze: 0, edge: 0 }];
  return { picture, clear: now.left < before.left + 0.005 && now.haze < before.haze + 0.2 && now.edge < before.edge + 0.25 };
}

const PLAIN = ['#ffffff', '#404040', '#9a9a9a', '#a9c8f5'];
/** The plain color on which most of some pictures with nothing behind them is seen: white letters are lost on white. */
async function plainFor(...pictures) {
  const lost = PLAIN.map(() => 0);
  for (const buffer of pictures) {
    const open = () => sharp(buffer, { limitInputPixels: LARGEST, failOn: 'none' });
    if (!(await open().metadata()).hasAlpha) continue; // eslint-disable-line no-await-in-loop
    // eslint-disable-next-line no-await-in-loop
    const data = await open().resize(128, 128, { fit: 'inside', kernel: 'nearest' }).ensureAlpha().raw().toBuffer();
    PLAIN.forEach((color, index) => {
      const [r, g, b] = color.match(/[0-9a-f]{2}/g).map((two) => parseInt(two, 16));
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 127 && Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b)) < 64) lost[index] += 1;
      }
    });
  }
  return PLAIN[lost.indexOf(Math.min(...lost))];
}
/** A picture with nothing behind it, as somebody who looks at it can see it. */
const onPlain = async (buffer) => flat(buffer, await plainFor(buffer));

module.exports = { pickKeyColor, keyFor, keyedPrompt, onKey, onItsKey, removeKeyBackground, takeOff, isCutOut, putOnKey, withNewSides, plainFor, onPlain, flat, KEYS };
