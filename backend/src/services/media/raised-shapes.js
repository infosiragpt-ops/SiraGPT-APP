'use strict';

/**
 * A logo, some letters or a flat drawing made a 3D model here: its own shapes
 * get their depth, so its lines and its colours stay exactly as they are. A
 * drawing with shades keeps them too: it covers its outline as it is.
 */

const sharp = require('sharp');
const { inThread } = require('../../utils/in-thread');
const { flatShapes } = require('./flat-picture');
const { cutoutBackground } = require('./image-cutout');
const { writeGlb } = require('./glb');

const LONGEST_SIDE = 2048; // of the picture that covers it
const BLANK = 2; // how much the colours of an empty sheet change

const read = (buffer) => sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 });

/**
 * @param {Buffer} buffer  the drawing
 * @param {{ name?: string, paper?: 'auto'|'empty'|'painted', depth?: number, finish?: string, signal?: AbortSignal }} [as]
 *   `paper`: what is of the colour of the paper inside its shapes is a hole («empty»), as in an «O»,
 *   or a part of it («painted»), as white letters on a badge. `depth`: how thick it is, 1 as usual
 * @returns {Promise<{ glb: Buffer, colours: string[], size: number[] }|null>}  null when there is no shape in it
 */
async function raiseDrawing(buffer, { name, paper = 'auto', depth = 1, finish, signal } = {}) {
  const solid = (made) => inThread(require.resolve('../../workers/raised-shapes.worker.js'), { shapes: made.shapes, width: made.width, height: made.height, depth }, { signal, limitMs: 60_000 });
  const flat = await flatShapes(buffer, { paper, signal });
  if (flat) {
    const { parts, size } = await solid(flat);
    return { glb: writeGlb(parts.map((part) => ({ ...part, colour: flat.colours[part.label] })), { name, finish }), colours: [...new Set(parts.map(({ label }) => flat.colours[label]))], size };
  }
  // A sheet with nothing on it.
  if ((await read(buffer).stats()).channels.every(({ stdev }) => stdev < BLANK)) return null;
  const outline = await flatShapes(await cutoutBackground(buffer, { signal }) || buffer, { outline: true, signal });
  if (!outline) return null;
  const { parts, size } = await solid(outline);
  const cover = await read(buffer).rotate().resize({ width: LONGEST_SIDE, height: LONGEST_SIDE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer();
  return { glb: writeGlb(parts, { name, finish, picture: { buffer: cover, mimeType: 'image/jpeg' } }), colours: [], size };
}

module.exports = { raiseDrawing };
