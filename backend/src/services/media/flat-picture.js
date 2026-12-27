'use strict';

/**
 * A logo, an icon or some letters as clean shapes: one for each patch of flat
 * colour, with its exact colour, sharp corners and round curves. For its SVG
 * (picture-file.js) and for its solid (raised-shapes.js).
 */

const sharp = require('sharp');
const { inThread } = require('../../utils/in-thread');

const TRACED_SIDE = 2000; // on an enlarged copy, a line is right to a part of a point
const MOST_ENLARGED = 4;

/**
 * @param {Buffer} buffer
 * @param {{ paper?: null|'auto'|'empty'|'painted', outline?: boolean, signal?: AbortSignal }} [options]
 *   `paper`: null keeps it. Otherwise it is taken off, and what has its colour inside a shape is a
 *   hole («empty»), a part of the drawing («painted») or whichever its place tells («auto»).
 *   `outline`: only the shape of what is seen, whatever its colours
 * @returns {Promise<{ width: number, height: number, picture: { width: number, height: number }, colours: string[], shapes: Array<{ label: number, level: number, area: number, outlines: number[][][][] }> }|null>}
 *   the shapes, from the ones below to the ones on top, on a copy of `width` by `height` of the picture;
 *   null for a picture that is not made of flat colours
 */
async function flatShapes(buffer, { paper = null, outline = false, signal } = {}) {
  const read = () => sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 });
  const { width, height, orientation } = await read().metadata();
  const size = orientation >= 5 ? { width: height, height: width } : { width, height };
  const scale = Math.min(MOST_ENLARGED, TRACED_SIDE / Math.max(width, height));
  const { data, info } = await read().rotate().toColourspace('srgb').ensureAlpha()
    .resize(Math.round(size.width * scale), Math.round(size.height * scale), { fit: 'fill', kernel: 'cubic' })
    .raw().toBuffer({ resolveWithObject: true });
  const points = new Uint8Array(data);
  const { shapes, colours } = await inThread(require.resolve('../../workers/flat-picture.worker.js'), {
    data: points, width: info.width, height: info.height, scale, paper, outline,
  }, { signal, limitMs: 40_000, transferList: [points.buffer] });
  if (!shapes?.length) return null;
  return { width: info.width, height: info.height, picture: size, shapes, colours: colours.map((rgb) => `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase()) };
}

/** The shapes as an SVG of the size of the picture. */
function svgOf({ width, height, picture, shapes, colours }) {
  const number = (value) => String(Number(value.toFixed(2)));
  const point = ([x, y]) => `${number(x * picture.width / width)} ${number(y * picture.height / height)}`;
  const path = (outline) => `M${point(outline[0][0])}${outline.map((curve) => (curve.length === 2 ? `L${point(curve[1])}` : `C${curve.slice(1).map(point).join(' ')}`)).join('')}Z`;
  // Two shapes side by side would let the paper be seen between them, in a hair.
  const line = shapes.filter(({ level }) => level === 0).length > 1 ? 0.35 : 0;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${picture.width}" height="${picture.height}" viewBox="0 0 ${picture.width} ${picture.height}" fill-rule="evenodd">`,
    ...shapes.map(({ label, level, outlines }) => `<path fill="${colours[label]}"${line && !level ? ` stroke="${colours[label]}" stroke-width="${line}" stroke-linejoin="round"` : ''} d="${outlines.map(path).join('')}"/>`),
    '</svg>',
  ].join('\n');
}

module.exports = { flatShapes, svgOf };
