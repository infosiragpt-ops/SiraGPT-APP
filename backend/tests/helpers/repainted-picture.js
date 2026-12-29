'use strict';

/**
 * A picture that an image model painted again: a cat among lines and a red ball,
 * always the same, and what a model gives back when it is asked for a hat. The
 * whole of it comes a little moved, softer and with another light, and with
 * something that nobody asked for: the ball is green.
 */

const sharp = require('sharp');

// Everything is said on a sheet of 900 × 700, whatever the size of the picture.
const WIDTH = 720;
const HEIGHT = 560;
const HAT = [{ x: 40, y: 8, width: 22, height: 22 }];
const svg = (inside) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 900 700">${inside}</svg>`);

/** Clouds of colour, always the same: a photo has something everywhere. */
function clouds(seed, width, height) {
  const cells = Buffer.alloc(3 * 45 * 35);
  let state = seed;
  for (let i = 0; i < cells.length; i += 1) { state = (state * 48271) % 2147483647; cells[i] = 90 + (state % 90); }
  return sharp(cells, { raw: { width: 45, height: 35, channels: 3 } }).resize(width, height, { kernel: 'cubic', fit: 'fill' });
}
const LINES = Array.from({ length: 26 }, (_, i) => `<path d="M${30 * i} 700 L${35 * i + 40} 420" stroke="rgb(${60 + 5 * i},70,${190 - 5 * i})" stroke-width="${2 + (i % 4)}"/>`).join('');
const CAT = `<ellipse cx="450" cy="350" rx="210" ry="170" fill="#8a6a4a"/><circle cx="380" cy="320" r="26" fill="#3f8f3f"/><circle cx="520" cy="320" r="26" fill="#3f8f3f"/>
  <circle cx="380" cy="320" r="9"/><circle cx="520" cy="320" r="9"/><path d="M430 400 L470 400 L450 425 Z" fill="#c05050"/>`;
const drawn = async (...shapes) => (await clouds(7, WIDTH, HEIGHT).png().toBuffer().then((base) => sharp(base).composite(shapes.map((input) => ({ input: svg(input) }))).removeAlpha().png().toBuffer()));
const photo = drawn(LINES + CAT + '<circle cx="800" cy="90" r="30" fill="#c02020"/>');
// With a hat, and the red ball in green: nobody asked for that.
const withHat = drawn(LINES + CAT + '<path d="M450 60 L375 205 L525 205 Z" fill="#1f5fd0"/><circle cx="800" cy="90" r="30" fill="#20a040"/>');

/** The same picture as a model gives it back. */
async function repainted(picture, { x = 5, y = -4, softer = 0.8, gain = [1.03, 1, 0.95], shift = [5, 1, -6] } = {}) {
  const { width, height } = await sharp(picture).metadata();
  const small = await sharp(picture).resize(Math.round(width * softer), Math.round(height * softer), { fit: 'fill' }).toBuffer();
  const again = await sharp(small).resize(width, height, { fit: 'fill' }).linear(gain, shift).toBuffer();
  const wide = await sharp(again).extend({ left: 20, right: 20, top: 20, bottom: 20, extendWith: 'copy' }).toBuffer();
  return sharp(wide).extract({ left: 20 - x, top: 20 - y, width, height }).png().toBuffer();
}
const pixels = async (picture) => {
  const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y, start = 3 * (Math.round((y * info.width) / 900) * info.width + Math.round((x * info.width) / 900))) => [...data.subarray(start, start + 3)];
  return { data, at, ...info };
};
const near = (a, b, most) => a.every((v, i) => Math.abs(v - b[i]) <= most);
/** What part of both is the same, byte by byte. */
function same(a, b) {
  let equal = 0;
  for (let i = 0; i < a.data.length; i += 3) if (a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2]) equal += 1;
  return (3 * equal) / a.data.length;
}

const BARS = [(half) => `h${half}`, (half, tall) => `m0 ${tall / 2} h${half}`, (half, tall) => `m0 ${tall} h${half}`, (half, tall) => `l${half} ${tall}`, (half, tall) => `m${half} 0 v${tall}`];
/** A line of letters, each of them a stem and the bar that says which one it is: the same ones on any machine, with or without fonts. */
const written = (word, { x, y, tall, wide = 1, ink = '#fff' }) => [...word].map((kind, i) => (
  `<path d="M${x + i * tall * 0.9 * wide} ${y} v${-tall} ${BARS[kind](tall * 0.55, tall)}" stroke="${ink}" stroke-width="${tall / 7}" fill="none"/>`)).join('');

module.exports = { WIDTH, HEIGHT, HAT, LINES, CAT, svg, clouds, drawn, photo, withHat, repainted, pixels, near, same, written };
