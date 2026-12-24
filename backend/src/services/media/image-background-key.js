'use strict';

/**
 * Real transparency for editors whose API refuses `background: transparent`.
 * The SAME model paints a flat key color behind the subject and the key is
 * removed here, so the user's chosen model never changes.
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

module.exports = { pickKeyColor, keyedPrompt, removeKeyBackground, KEYS };
