'use strict';

/**
 * Real transparency for editors whose API refuses `background: transparent`,
 * and for new pictures, that no API paints without one. The SAME model paints
 * a flat key color behind the subject and the key is removed here, so the
 * user's chosen model never changes.
 */
const sharp = require('sharp');
const MAX_PIXELS = 40 * 1024 * 1024;

const KEYS = [
  { name: 'magenta', hex: '#FF00FF', rgb: [255, 0, 255] },
  { name: 'green', hex: '#00FF00', rgb: [0, 255, 0] },
  { name: 'cyan', hex: '#00FFFF', rgb: [0, 255, 255] },
];
const distance = (r, g, b, key) => Math.hypot(r - key[0], g - key[1], b - key[2]);

/** The key color farthest from everything in the source picture. */
async function pickKeyColor(buffer) {
  const { data } = await sharp(buffer, { limitInputPixels: MAX_PIXELS }).rotate().flatten({ background: '#ffffff' })
    .resize(96, 96, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let best = KEYS[0]; let bestNear = Infinity;
  for (const key of KEYS) {
    let near = 0;
    for (let i = 0; i < data.length; i += 3) if (distance(data[i], data[i + 1], data[i + 2], key.rgb) < 150) near += 1;
    if (near < bestNear) { best = key; bestNear = near; }
  }
  return best;
}

// What a picture has when these are said of it: that color would be taken off with the key.
const HAS = {
  magenta: /\b(?:magenta|fucsia|fuchsia|rosa|rosad\w*|rosas|pinks?|morad\w*|purple|violet\w*|lilas?|purpura|flamencos?|flamingos?|unicorni\w*|unicorns?)\b/g,
  green: /\b(?:verd\w*|greens?|lim[ao]n?|limes?|plantas?|plants?|hojas?|leaf|leaves|arbol\w*|trees?|cesped|grass|ranas?|frogs?|cactus|dinosaur\w*)\b/g,
  cyan: /\b(?:cian|cyan|turques\w*|turquoise|celestes?|aqua\w*|azul\w*|blues?|agua|water|cielo|sky|mar|sea)\b/g,
};

/** The key color for a picture that is not painted yet: the one that is said least of it. */
function keyFor(words) {
  const said = String(words || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const times = ({ name }) => (said.match(HAS[name]) || []).length;
  return [...KEYS].sort((a, b) => times(a) - times(b))[0];
}

/** What is told to who paints a new picture with nothing behind it. */
const onKey = (prompt, key) => `${prompt}\n\nThe picture is delivered with nothing behind it, cut out along its edges. For that, paint it whole and by itself, with a margin on every side, on a perfectly flat, uniform ${key.name} background (${key.hex}) that fills every background pixel, including the holes inside it. Wherever the words above say transparent, white or without a background, it is that ${key.name}, and never a checkerboard. No shadow, gradient, texture, reflection or glow on the background, and no ${key.name} in the picture itself. Keep the edges clean.`;

function keyedPrompt(prompt, key) {
  return `${prompt}\n\nPlace the unchanged subject on a perfectly flat, uniform ${key.name} background (${key.hex}) that fills every background pixel, including holes inside the subject. No shadow, gradient, texture, reflection or glow on the background, and no ${key.name} on the subject. Keep the edges clean.`;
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
  const CLEAR = 60; const SOLID = 170;
  let cleared = 0;
  for (let i = 0; i < data.length; i += 4) {
    const d = distance(data[i], data[i + 1], data[i + 2], painted);
    if (d <= CLEAR) { data[i + 3] = 0; cleared += 1; continue; }
    if (d >= SOLID) continue;
    // Edge pixel = subject mixed with the key: recover the subject's color.
    const alpha = (d - CLEAR) / (SOLID - CLEAR);
    for (let c = 0; c < 3; c += 1) data[i + c] = Math.max(0, Math.min(255, Math.round((data[i + c] - painted[c] * (1 - alpha)) / alpha)));
    data[i + 3] = Math.round(data[i + 3] * alpha);
  }
  if (cleared >= width * height * 0.995) throw new Error('El modelo no conservó el contenido de la imagen.');
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** A picture without its key, or without the plain background that was painted instead. Null when neither can be taken off. */
const takeOff = (buffer, key) => removeKeyBackground(buffer, key).catch(async () => (
  // The grey and white squares would still be seen through its holes.
  await require('./picture-measures').paintedSquares(buffer) ? null : require('./image-cutout').cutoutBackground(buffer)
));

/** A picture with nothing behind it, on the plain color on which it is seen: a white logo is lost on white. */
async function onPlain(buffer) {
  const open = () => sharp(buffer, { limitInputPixels: MAX_PIXELS });
  const { data } = await open().resize(64, 64, { fit: 'inside', kernel: 'nearest' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let [light, seen] = [0, 0];
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 127) { light += Math.max(data[i], data[i + 1], data[i + 2]); seen += 1; }
  return open().flatten({ background: seen && light / seen > 200 ? '#404040' : '#ffffff' }).png().toBuffer();
}

module.exports = { pickKeyColor, keyFor, keyedPrompt, onKey, removeKeyBackground, takeOff, onPlain, KEYS };
