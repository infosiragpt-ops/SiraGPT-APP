'use strict';

/**
 * The file a person receives: the picture with the exact size of its format
 * (picture-format.js), in the type of file they asked for.
 */

const sharp = require('sharp');

const read = (buffer) => sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 });
// A PNG this large weighs tens of megabytes, too much for a phone to open.
const LARGEST_PNG = 5_000_000;
const SHARPEST_ENLARGEMENT = 1.25; // beyond it an enlarged picture looks soft

/**
 * The part of the painted picture that is delivered, for the instruction of a
 * model that cannot paint the shape itself (a 4:1 banner painted at 3:1).
 * @returns {string} '' when the whole picture is delivered.
 */
function keepInside(format, painted) {
  const wanted = format.width / format.height;
  const got = painted.width / painted.height;
  if (Math.abs(Math.log(wanted / got)) < 0.03) return '';
  const [share, side, edges] = wanted > got
    ? [got / wanted, 'height', 'above and below it']
    : [wanted / got, 'width', 'to its left and right'];
  const percent = Math.floor(share * 100);
  return `Only the central ${percent}% of the ${side} is delivered: compose everything that matters (subject, words, logos) inside that central band, and paint only background ${edges}.`;
}

/**
 * The proportions a person sees: a phone photo is often stored lying down.
 * @returns {Promise<{ width: number, height: number }|null>} null when the file cannot be opened here
 */
async function shapeOf(buffer) {
  const { width, height, orientation } = await read(buffer).metadata().catch(() => ({}));
  if (!width) return null;
  return orientation >= 5 ? { width: height, height: width } : { width, height };
}

/** The picture at the size of its format; one that is only a ratio keeps its own pixels. */
async function fitPicture(buffer, format) {
  const { width, height } = await read(buffer).metadata().catch(() => ({}));
  if (!width) return buffer; // delivered as it came (pictureFiles)
  const shape = format.width / format.height;
  if (!format.exact && Math.abs(width / height - shape) < 0.01) return read(buffer).png().toBuffer();
  const size = format.exact
    ? { width: format.width, height: format.height }
    : width / height > shape
      ? { width: Math.max(1, Math.round(height * shape)), height }
      : { width, height: Math.max(1, Math.round(width / shape)) };
  const picture = read(buffer).resize({ ...size, fit: 'cover', kernel: 'lanczos3' });
  if (Math.max(size.width / width, size.height / height) > SHARPEST_ENLARGEMENT) picture.sharpen({ sigma: 0.8 });
  return picture.png().toBuffer();
}

const onWhite = (picture) => picture.flatten({ background: '#ffffff' });

async function icon(buffer) {
  const sizes = [16, 32, 48, 64, 128, 256];
  const pictures = await Promise.all(sizes.map((side) => read(buffer)
    .resize(side, side, { fit: 'contain', background: '#00000000' }).png().toBuffer()));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  pictures.forEach((picture, index) => {
    const entry = 6 + 16 * index;
    header.writeUInt8(sizes[index] % 256, entry); // 0 stands for 256
    header.writeUInt8(sizes[index] % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(picture.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += picture.length;
  });
  return Buffer.concat([header, ...pictures]);
}

/** A page for each picture, of the size of the paper, or of the screen when no paper was named. */
async function pagesOf(buffers, dpi) {
  const { PDFDocument } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  const points = 72 / (dpi || 96);
  for (const buffer of buffers) {
    const { data, info } = await onWhite(read(buffer).rotate()).jpeg({ quality: 94, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true });
    const picture = await pdf.embedJpg(data);
    const size = [info.width * points, info.height * points];
    pdf.addPage(size).drawImage(picture, { x: 0, y: 0, width: size[0], height: size[1] });
  }
  return Buffer.from(await pdf.save());
}

// Traced on an enlarged copy, a circle stays round. A picture with the detail
// of a photo is traced as it is: thousands of tiny shapes would weigh megabytes.
const TRACED_SIDE = 3000;
const DETAILED_BYTES = 250_000;

/** The shapes of the picture in flat colours, sharp at any size; a transparent background stays so. */
async function vector(buffer) {
  const { flatShapes, svgOf } = require('./flat-picture');
  const drawing = await flatShapes(buffer).catch(() => null);
  if (drawing) return Buffer.from(svgOf(drawing));
  const { vectorize, ColorMode, Hierarchical, PathSimplifyMode } = require('@neplex/vectorizer');
  const { width, height } = await read(buffer).metadata();
  const flat = (scale) => read(buffer)
    .resize(Math.round(width * scale), Math.round(height * scale), { fit: 'fill', kernel: 'cubic' })
    .png({ palette: true, colours: 16, dither: 0, effort: 7 }).toBuffer();
  const enlarged = Math.min(4, Math.max(1, TRACED_SIDE / Math.max(width, height)));
  let traced = await flat(enlarged);
  if (traced.length > DETAILED_BYTES) traced = await flat(1);
  const shapes = await vectorize(traced, {
    colorMode: ColorMode.Color, hierarchical: Hierarchical.Stacked, mode: PathSimplifyMode.Spline,
    filterSpeckle: 16, colorPrecision: 8, layerDifference: 0, cornerThreshold: 60, lengthThreshold: 4,
    maxIterations: 10, spliceThreshold: 45, pathPrecision: 1,
  }, AbortSignal.timeout(30_000));
  const [, w, h] = shapes.match(/<svg[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/);
  return Buffer.from(shapes.replace(/^[\s\S]*?<svg[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}">`));
}

const withDensity = (picture, dpi) => (dpi ? picture.withMetadata({ density: dpi }) : picture);
// `shown`: a browser draws it as a picture; the others are delivered as a file.
const TYPES = {
  png: { mimeType: 'image/png', shown: true, make: (buffer, dpi) => withDensity(read(buffer), dpi).png().toBuffer() },
  jpg: { mimeType: 'image/jpeg', shown: true, make: (buffer, dpi) => withDensity(onWhite(read(buffer)), dpi).jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer() },
  webp: { mimeType: 'image/webp', shown: true, make: (buffer) => read(buffer).webp({ quality: 92 }).toBuffer() },
  avif: { mimeType: 'image/avif', shown: true, make: (buffer) => read(buffer).avif({ quality: 70, effort: 2 }).toBuffer() },
  gif: { mimeType: 'image/gif', shown: true, make: (buffer) => read(buffer).gif({ effort: 3 }).toBuffer() },
  tif: { mimeType: 'image/tiff', make: (buffer, dpi) => withDensity(read(buffer), dpi).tiff({ compression: 'lzw' }).toBuffer() },
  ico: { mimeType: 'image/x-icon', make: icon },
  pdf: { mimeType: 'application/pdf', make: (buffer, dpi) => pagesOf([buffer], dpi) },
  svg: { mimeType: 'image/svg+xml', make: vector },
};

const canSaveAs = (type) => Object.hasOwn(TYPES, type);
const isShown = (type) => canSaveAs(type) && Boolean(TYPES[type].shown);

const OWN_TYPE = { png: 'png', jpeg: 'jpg', webp: 'webp', gif: 'gif', tiff: 'tif', svg: 'svg' };

/**
 * In the type asked for; without one, in the type it was painted in. A file that
 * is already so is not written again: nothing is lost and it carries its credentials.
 * @param {Buffer} buffer
 * @param {{ type?: string|null, dpi?: number }} as
 * @returns {Promise<{ buffer: Buffer, type: string, mimeType: string, width: number, height: number }>}
 */
async function savePictureAs(buffer, { type, dpi } = {}) {
  const { width, height, format } = await read(buffer).metadata();
  const own = OWN_TYPE[format];
  const chosen = canSaveAs(type) ? type
    : own !== 'png' && isShown(own) ? own
      : width * height > LARGEST_PNG && (await read(buffer).stats()).isOpaque ? 'jpg' : 'png';
  const { mimeType, make } = TYPES[chosen];
  return { buffer: own === chosen && !dpi ? buffer : await make(buffer, dpi), type: chosen, mimeType, width, height };
}

/**
 * Every file of one picture: first the one that the chat shows, then the other
 * types that were asked for, such as a PDF.
 * @param {Buffer} buffer
 * @param {{ format?: object|null, types?: string[] }} asked  picture-format.js
 */
async function pictureFiles(buffer, { format = null, types = [] } = {}) {
  if (!(await shapeOf(buffer))) {
    // It was painted and paid for: never lost because it cannot be opened here.
    console.warn('[picture-file] a picture could not be opened: delivered as it came');
    return [{ buffer, type: 'png', mimeType: 'image/png' }];
  }
  const picture = format ? await fitPicture(buffer, format) : buffer;
  const drawn = types.find(isShown) || null;
  const files = [await savePictureAs(picture, { type: drawn, dpi: format?.dpi })];
  for (const type of types.filter((other) => other !== drawn && canSaveAs(other))) files.push(await savePictureAs(picture, { type, dpi: format?.dpi }));
  return files;
}

const slug = (text) => String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** «miniatura-de-youtube-1280x720.png», «aries.png» */
function pictureName({ title = '', format, width, height, type, index = 0 }) {
  if (slug(title)) return `${slug(title)}.${type}`;
  const name = [slug(format?.name || '') || 'imagen', format?.exact && `${width}x${height}`, index && index + 1].filter(Boolean).join('-');
  return `${name}.${type}`;
}

module.exports = { keepInside, shapeOf, fitPicture, savePictureAs, pictureFiles, pictureName, pagesOf };
