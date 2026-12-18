'use strict';

const sharp = require('sharp');
const { setImmediate: yieldTurn } = require('node:timers/promises');

// Conservative, non-generative operation for marks on plain or softly graded
// backdrops. A null result means the selected alpha editor is still needed.
// At most 9 bytes/pixel of JS storage (RGBA, visited, FIFO), plus the codec.
const MAX_PIXELS = 12 * 1024 * 1024;

// At a hard contour the original antialiasing is a mix of the backdrop
// and the next solid pixel. Recover coverage only for a convincing match
// in all three channels. No blur, erosion or recolouring of the interior.
function recoverCoverage(data, pixel, outside, inside) {
  if (data[pixel + 3] !== 255 || data[inside + 3] !== 255) return;
  let dot = 0;
  let contrast = 0;
  for (let c = 0; c < 3; c++) {
    const span = data[inside + c] - data[outside + c];
    dot += span * (data[pixel + c] - data[outside + c]);
    contrast += span * span;
  }
  if (contrast < 64 * 64) return;
  const alpha = dot / contrast;
  if (alpha < 0.08 || alpha >= 0.98) return;
  for (let c = 0; c < 3; c++) {
    const expected = data[inside + c] * alpha + data[outside + c] * (1 - alpha);
    if (Math.abs(data[pixel + c] - expected) > 8) return;
  }
  data.copy(data, pixel, inside, inside + 3);
  data[pixel + 3] = Math.round(255 * alpha);
}

async function cutoutBackground(input, { signal } = {}) {
  signal?.throwIfAborted();
  let decoded;
  try {
    decoded = await sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .rotate().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch {
    return null;
  }
  const { data, info: { width, height } } = decoded;
  const size = width * height;
  if (Math.min(width, height) < 8 || Math.max(width, height) > 16384) return null;
  signal?.throwIfAborted();

  const edge = [];
  for (let x = 0; x < width; x++) edge.push(x, size - width + x);
  for (let y = 1; y < height - 1; y++) edge.push(y * width, (y + 1) * width - 1);
  const asPng = () => sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  if (edge.every(i => data[i * 4 + 3] === 0)) {
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 127) return asPng();
    }
    return null;
  }
  // Refuse a busy perimeter, cropped subject, or partial pre-existing mask.
  if (edge.some(i => data[i * 4 + 3] !== 255)) return null;
  const [r, g, b] = [0, 1, 2].map(c => Math.round(edge.reduce((sum, i) => sum + data[i * 4 + c], 0) / edge.length));
  function distance(i) {
    return Math.max(Math.abs(data[i] - r), Math.abs(data[i + 1] - g), Math.abs(data[i + 2] - b));
  }
  const spread = edge.reduce((max, i) => Math.max(max, distance(i * 4)), 0);
  if (spread > 32) return null;

  // Flood only the connected exterior. Never key out matching colours
  // inside closed glyphs, lettering or enclosed regions of the product.
  const threshold = Math.max(12, spread * 2 + 8);
  const visited = new Uint8Array(size);
  // Follow a smooth shadow or gradient beyond the edge range, but never
  // cross a sharp transition or drift indefinitely across a photograph.
  function step(i, j) {
    return Math.max(Math.abs(data[i] - data[j]), Math.abs(data[i + 1] - data[j + 1]), Math.abs(data[i + 2] - data[j + 2]));
  }
  const queue = new Uint32Array(size);
  let tail = 0;
  let uncertain = 0;
  let boundary = 0;
  function visit(i, from) {
    if (visited[i]) return;
    visited[i] = 1;
    const offset = 4 * i;
    const delta = distance(offset);
    if (delta <= threshold || (delta < 96 && step(offset, from * 4) <= 12)) {
      data[offset + 3] = 0;
      queue[tail++] = i;
    } else {
      boundary++;
      if (step(offset, from * 4) < 32) uncertain++;
      // All perimeter pixels fit the edge range, so i is an interior
      // point with an in-bounds neighbour in the direction of the fill.
      recoverCoverage(data, offset, from * 4, (2 * i - from) * 4);
    }
  }
  visit(0, 0);
  for (let head = 0; head < tail; head++) {
    if ((head & 65535) === 0) {
      await yieldTurn();
      signal?.throwIfAborted();
    }
    const i = queue[head];
    if (i % width) visit(i - 1, i);
    if ((i + 1) % width) visit(i + 1, i);
    if (i >= width) visit(i - width, i);
    if (i + width < size) visit(i + width, i);
  }
  // Require a substantial foreground with a distinct, uncomplicated contour.
  // A flat page, weak shadows and textured photos should never pass as logos.
  if (tail < size * 0.04 || tail > size * 0.995 || !boundary
      || uncertain > boundary * 0.35 || boundary > (width + height) * 8) return null;
  signal?.throwIfAborted();
  // A frame around an already transparent hole must not become an empty file.
  let opaque = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 127 && ++opaque >= size * 0.004) return asPng();
  }
  return null;
}

module.exports = { cutoutBackground };
