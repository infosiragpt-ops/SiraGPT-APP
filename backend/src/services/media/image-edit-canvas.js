'use strict';

const sharp = require('sharp');
const { normalizeImageSelection } = require('../agents/image-directive');
const { takeChange, keptAt, pixelsOf, protect, marginsFor, LEAST_PIXELS } = require('./exact-edit');
const MAX_PIXELS = 40 * 1024 * 1024;
function params(message) { const error = new Error(message); error.code = 'E_PARAMS'; error.status = 400; return error; }
const read = (buffer) => sharp(buffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' });

function canvasSize(width, height, ratio) {
  const [w, h] = String(ratio || '').split(':').map(Number);
  if (!w || !h || !Number.isFinite(w / h)) throw params('El formato de imagen no es válido.');
  // Whole multiples retain the EXACT target ratio, extending the canvas.
  const unit = Math.ceil(Math.max(width / w, height / h));
  const target = { width: unit * w, height: unit * h };
  if (target.width * target.height > MAX_PIXELS) throw params('El nuevo lienzo es demasiado grande. Usa una imagen de menor tamaño.');
  return target;
}

/** What the strokes of a brush surround is marked too: nobody paints every point of what they want gone. */
async function withoutGaps(mask, { width, height }) {
  const scale = Math.min(1, 512 / Math.max(width, height));
  const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  const kept = await read(mask).extractChannel('alpha').resize(w, h, { fit: 'fill', kernel: 'nearest' }).raw().toBuffer();
  // From the edges inwards, through what is not marked: what is not reached is surrounded.
  const reached = new Uint8Array(w * h);
  const next = [];
  const reach = (x, y) => {
    const at = y * w + x;
    if (x < 0 || y < 0 || x >= w || y >= h || reached[at] || kept[at] < 128) return;
    reached[at] = 1;
    next.push(at);
  };
  for (let x = 0; x < w; x += 1) { reach(x, 0); reach(x, h - 1); }
  for (let y = 0; y < h; y += 1) { reach(0, y); reach(w - 1, y); }
  while (next.length) {
    const at = next.pop();
    const [x, y] = [at % w, Math.floor(at / w)];
    reach(x - 1, y); reach(x + 1, y); reach(x, y - 1); reach(x, y + 1);
  }
  const gaps = Buffer.alloc(4 * w * h);
  let found = false;
  for (let at = 0; at < reached.length; at += 1) {
    if (kept[at] < 128 || reached[at]) continue;
    found = true;
    // One point more on each side, over the stroke: nothing is left between both.
    for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) gaps[4 * (at + dy * w + dx) + 3] = 255;
  }
  if (!found) return mask;
  const cut = await sharp(gaps, { raw: { width: w, height: h, channels: 4 } }).resize(width, height, { fit: 'fill', kernel: 'nearest' }).png().toBuffer();
  return read(mask).ensureAlpha().composite([{ input: cut, blend: 'dest-out' }]).png().toBuffer();
}

/** Transparent mask pixels are editable; opaque pixels are protected. */
async function prepareEditCanvas({ imageBuffer, operation = 'edit', aspectRatio, selection, maskDataUrl } = {}) {
  const source = await read(imageBuffer).rotate().ensureAlpha().png().toBuffer();
  const metadata = await read(source).metadata();
  const sourceWidth = metadata.width; const sourceHeight = metadata.height;
  let width = sourceWidth; let height = sourceHeight;
  let original = source; let protectedMask = null;
  if (operation === 'reframe') {
    if (selection || maskDataUrl) throw params('Cambia primero el tamaño y después edita una región.');
    ({ width, height } = canvasSize(sourceWidth, sourceHeight, aspectRatio));
    const left = Math.floor((width - sourceWidth) / 2); const top = Math.floor((height - sourceHeight) / 2);
    original = await sharp({ create: { width, height, channels: 4, background: '#00000000' } })
      .composite([{ input: source, left, top }]).png().toBuffer();
    protectedMask = await sharp({ create: { width, height, channels: 4, background: '#00000000' } })
      .composite([{ input: await sharp({ create: { width: sourceWidth, height: sourceHeight, channels: 4, background: '#ffffffff' } }).png().toBuffer(), left, top }]).png().toBuffer();
  } else if (maskDataUrl) {
    const match = String(maskDataUrl).match(/^data:image\/png;base64,([a-z0-9+/=]+)$/i);
    if (!match || match[1].length > 8 * 1024 * 1024) throw params('La máscara debe ser un PNG de hasta 6 MB.');
    const mask = Buffer.from(match[1], 'base64');
    const info = await read(mask).metadata();
    if (info.format !== 'png' || !info.hasAlpha || info.width !== width || info.height !== height) {
      throw params('La máscara PNG debe tener transparencia y el mismo tamaño que la imagen.');
    }
    protectedMask = await withoutGaps(await read(mask).ensureAlpha().png().toBuffer(), { width, height });
  } else if (selection) {
    const normalized = normalizeImageSelection(selection);
    if (!normalized.ok || normalized.selection.kind !== 'box') throw params('Selecciona una región rectangular válida para editar.');
    const box = normalized.selection;
    const left = Math.floor(box.x * width / 100); const top = Math.floor(box.y * height / 100);
    const boxWidth = Math.min(width - left, Math.max(1, Math.ceil(box.width * width / 100)));
    const boxHeight = Math.min(height - top, Math.max(1, Math.ceil(box.height * height / 100)));
    protectedMask = await sharp({ create: { width, height, channels: 4, background: '#ffffffff' } })
      .composite([{ input: await sharp({ create: { width: boxWidth, height: boxHeight, channels: 4, background: '#ffffffff' } }).png().toBuffer(), left, top, blend: 'dest-out' }]).png().toBuffer();
  }
  // Normalize masks to binary alpha so partially transparent paint strokes do
  // not leak changes into pixels the user did not include in the selection.
  // Also compute normalized bounding coordinates (0..100%) so models without
  // native alpha-mask inputs still receive exact spatial focus guidance.
  let maskBounds = null;
  if (protectedMask) {
    const rgba = await read(protectedMask).ensureAlpha().raw().toBuffer();
    let editableCount = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      const index = pixel * 4;
      const alpha = rgba[index + 3] < 128 ? 0 : 255;
      rgba[index] = 255; rgba[index + 1] = 255; rgba[index + 2] = 255; rgba[index + 3] = alpha;
      if (alpha === 0) {
        editableCount += 1;
        const px = pixel % width;
        const py = (pixel - px) / width;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    if (editableCount === 0 && operation !== 'reframe') throw params('La selección no contiene ninguna zona editable.');
    if (editableCount > 0 && maxX >= minX && maxY >= minY) {
      const round1 = (value) => Math.round(value * 10) / 10;
      maskBounds = {
        x: round1((minX / width) * 100),
        y: round1((minY / height) * 100),
        width: round1(((maxX - minX + 1) / width) * 100),
        height: round1(((maxY - minY + 1) / height) * 100),
        coveragePercent: round1((editableCount / (width * height)) * 100),
      };
    }
    protectedMask = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
  }
  return { imageBuffer: original, mimeType: 'image/png', maskBuffer: protectedMask, maskBounds, width, height, sourceWidth, sourceHeight, operation };
}

/** A change of the whole picture keeps its proportions, at the size of the larger of the two. */
async function finishWhole(resultBuffer, { width, height }) {
  const painted = await read(resultBuffer).metadata();
  const scale = Math.max(1, Math.min(painted.width / width, painted.height / height));
  // A hair of another shape is stretched; more than that would deform what it shows.
  const off = Math.abs(Math.log((painted.width / painted.height) / (width / height)));
  return read(resultBuffer).resize(Math.round(width * scale), Math.round(height * scale), { fit: off < 0.04 ? 'fill' : 'cover' }).png().toBuffer();
}

/**
 * A picture with new sides, or with a zone that somebody marked, and what was painted there: both meet without a line.
 * @param {Buffer} painted  what the model made of the canvas
 * @returns {Promise<Buffer|false|null>}  false when what came with the new sides is another picture; null when it cannot be
 *   told: a small picture, or one with transparency
 */
async function join(painted, canvas, { signal } = {}) {
  const { width, height, sourceWidth, sourceHeight, imageBuffer, maskBuffer } = canvas;
  if (width * height < LEAST_PIXELS) return null;
  const grew = canvas.operation === 'reframe';
  const [left, top] = [Math.floor((width - sourceWidth) / 2), Math.floor((height - sourceHeight) / 2)];
  const source = grew ? await read(imageBuffer).extract({ left, top, width: sourceWidth, height: sourceHeight }).png().toBuffer() : imageBuffer;
  if (!(await read(source).stats()).isOpaque) return null;
  const sides = { left, top, right: width - sourceWidth - left, bottom: height - sourceHeight - top };
  const original = await pixelsOf(grew ? await read(source).extend({ ...sides, extendWith: 'copy' }).png().toBuffer() : source);
  let joined;
  try {
    joined = await takeChange({ original, painted, kept: await keptAt(maskBuffer, canvas), grew, signal });
  } catch (error) {
    signal?.throwIfAborted();
    console.warn('[images] join failed:', error?.message || error);
    return null;
  }
  if (!joined) return grew ? false : null;
  const picture = await sharp(joined.data, { raw: { width, height, channels: 3 } }).png().toBuffer();
  return grew ? picture : protect(picture, source, maskBuffer);
}

const WHERE_IT_IS = 'The photograph in the middle stays exactly where it is and as large as it is. Paint only what is around it.';

/**
 * Paints the new sides of a picture, in proportions that the model has, and joins them with it.
 * @param {{ canvas: object, shapeFor: (canvas: { width: number, height: number }) => { width: number, height: number },
 *   paint: (view: { imageBuffer: Buffer, maskBuffer: Buffer, canvas?: object, note?: string }) => Promise<{ images: Array<{ b64: string }> }>,
 *   mayRepeat?: () => boolean, signal?: AbortSignal }} edit  `mayRepeat`: there is time for another when what comes is another picture
 * @returns the result of `paint` with the finished picture in it, `exact: true`; as it was painted when it could not be told. `repeated`: it was painted twice
 */
async function paintSides({ canvas, shapeFor, paint, mayRepeat = () => false, signal }) {
  const { width, height } = canvas;
  const margins = marginsFor(canvas, shapeFor({ width, height }));
  const [wide, high] = [width + margins.left + margins.right, height + margins.top + margins.bottom];
  const framed = wide > width || high > height;
  const larger = (buffer) => read(buffer).extend({ ...margins, background: '#00000000' }).png().toBuffer();
  const view = framed ? { imageBuffer: await larger(canvas.imageBuffer), maskBuffer: await larger(canvas.maskBuffer), canvas: { width: wide, height: high } }
    : { imageBuffer: canvas.imageBuffer, maskBuffer: canvas.maskBuffer };
  const attempt = async (note) => {
    const result = await paint({ ...view, note });
    let painted = Buffer.from(result.images[0].b64, 'base64');
    if (framed) {
      const seen = await read(painted).metadata();
      const [x, y] = [seen.width / wide, seen.height / high];
      painted = await read(painted).extract({
        left: Math.round(margins.left * x), top: Math.round(margins.top * y), width: Math.floor(width * x), height: Math.floor(height * y),
      }).png().toBuffer();
    }
    return { result, painted, joined: await join(painted, canvas, { signal }) };
  };
  let last = await attempt('');
  const repeated = last.joined === false && mayRepeat();
  if (repeated) {
    last = await attempt(WHERE_IT_IS).catch((error) => {
      signal?.throwIfAborted();
      console.warn('[images] second try of the new sides failed:', error?.message || error);
      return last;
    });
  }
  const { result, painted, joined } = last;
  const picture = joined || (joined === false ? await finishWhole(painted, canvas) : null);
  return { ...result, repeated, ...(picture ? { exact: true } : {}), images: [{ ...result.images[0], b64: (picture || painted).toString('base64') }] };
}

/**
 * What was painted, with every protected point as it was. When the new sides came
 * with another picture, it is delivered as it was painted: half of each is neither.
 */
async function finishEditCanvas(resultBuffer, canvas, { signal } = {}) {
  if (!canvas.maskBuffer) return finishWhole(resultBuffer, canvas);
  const joined = await join(resultBuffer, canvas, { signal });
  if (joined) return joined;
  if (joined === false) return finishWhole(resultBuffer, canvas);
  const edited = await read(resultBuffer).resize(canvas.width, canvas.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  const original = await read(canvas.imageBuffer).ensureAlpha().raw().toBuffer();
  const mask = await read(canvas.maskBuffer).ensureAlpha().raw().toBuffer();
  for (let index = 0; index < edited.length; index += 4) {
    if (mask[index + 3] === 255) original.copy(edited, index, index, index + 4);
  }
  return sharp(edited, { raw: { width: canvas.width, height: canvas.height, channels: 4 } }).png().toBuffer();
}

module.exports = { prepareEditCanvas, finishEditCanvas, paintSides, join, canvasSize };
