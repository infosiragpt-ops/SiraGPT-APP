'use strict';

/**
 * What is done with pictures without painting them again: several on one sheet
 * (a collage, one beside the other, before and after), one after another in a
 * GIF, one cut into parts, or all of them in one PDF. Every photo stays as it is.
 */

const sharp = require('sharp');
const { inDigits } = require('./gif-request');

const MOST_ON_SHEET = 24;
const MOST_PARTS = 20;
const SHEET_WIDTH = 2400;
const LONGEST_SHEET = 6000;
const SLIDE_SIDE = 640; // twelve photos of this side are a GIF that still travels by chat
const MARGIN = 0.02; // of the longest side of the sheet
const TITLE = 0.075;
const LABEL = 0.032;

// What the words ask for, when no model reads them.
const SHEETS = [
  ['slides', /\bgifs?\b/],
  ['pages', /\b(?:en|a|como|in|into|as)\s+(?:(?:un|una|el|mismo|solo|unico|a|one|single)\s+)*(?:archivo\s+)?pdf\b/],
  ['row', /\b(?:lado a lado|una? al lado (?:de la|del) otr[ao]|en (?:una )?fila|side by side|antes y despues|before and after)\b/],
  ['column', /\b(?:una? (?:debajo|encima|arriba) (?:de la|del) otr[ao]|en (?:una )?columna|one above the other)\b/],
  ['grid', /\b(?:collages?|mosaicos?|cuadricula|grid|(?:en|a) (?:una?|la|el) (?:sol[ao]|mism[ao]|unic[ao]) (?:hoja|imagen|lamina|foto|pagina)|(?:en|a) una (?:hoja|lamina|pagina)|(?:one|single) (?:sheet|picture|image|page)|junta(?:las|los)?|une(?:las|los)?)\b/],
];

/**
 * «haz un collage», «ponlas lado a lado», «todas en un pdf»
 * @returns {{ layout: string, title: string, labels: string[] }|null}
 */
function askedSheet(request) {
  const words = String(request || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const layout = SHEETS.find(([, said]) => said.test(words))?.[0];
  if (!layout) return null;
  const labels = /\bantes y despues\b/.test(words) ? ['Antes', 'Después'] : /\bbefore and after\b/.test(words) ? ['Before', 'After'] : [];
  return { layout, title: '', labels };
}

// «córtala en 9 cuadros», «divídela en 3 para un carrusel», «pártela por la mitad»
const CUT = /\b(?:(?:re)?cort[ae]\w*|divid\w*|separ[ae]\w*|partir\w*|cut|split|slice)\b|(?<!\b(?:la|una|otra|esa|esta|cada|de) )\bparte(?:la|lo)?\b/;
const PIECES = '(?:partes?|pedazos?|trozos?|piezas?|cuadros?|cuadritos?|cuadrados?|recuadros?|secciones|tiras|franjas|columnas|filas|slides?|laminas|posts?|publicaciones|imagenes|fotos|parts?|pieces?|squares?|tiles?|strips?|columns|rows|images|pictures)';
const HOW_MANY = new RegExp(`\\b(\\d{1,2}) ${PIECES}\\b|\\b(?:en|into|in) (\\d{1,2})(?= ?(?:$|[,.;!?]|(?:para|iguales|for|equal)\\b))`);
const AS_GRID = /\b(\d) ?(?:x|por|by) ?(\d)\b/;
const GRIDS = { 4: [2, 2], 6: [3, 2], 8: [4, 2], 9: [3, 3], 12: [4, 3], 15: [5, 3], 16: [4, 4], 20: [5, 4] };

/**
 * One picture that is cut into equal parts, by the words.
 * @returns {{ columns: number, rows: number }|null}
 */
function askedParts(request) {
  const words = inDigits(request);
  if (!CUT.test(words)) return null;
  const [, across, down] = AS_GRID.exec(words) || [];
  // «en 3x4» is also the size of a photo.
  if (across && (across === down || new RegExp(`\\b(?:${PIECES}|cuadricula|grid)\\b`).test(words))) return inParts(Number(across), Number(down));
  const said = HOW_MANY.exec(words);
  const count = said ? Number(said[1] || said[2]) : /\b(?:por la mitad|in half)\b/.test(words) ? 2 : 0;
  if (/\b(?:filas|franjas|rows|horizontales)\b/.test(words)) return inParts(1, count);
  const inARow = !GRIDS[count] || /\b(?:carrusel|carousel|slides?|laminas|columnas|columns|tiras|strips?|verticales|panoramica)\b/.test(words);
  return inARow ? inParts(count, 1) : inParts(...GRIDS[count]);
}

const inParts = (columns, rows) => (columns * rows > 1 && columns * rows <= MOST_PARTS ? { columns, rows } : null);

const read = (buffer) => sharp(buffer, { limitInputPixels: 80 * 1024 * 1024 });
const upright = (buffer) => read(buffer).rotate().png().toBuffer({ resolveWithObject: true });

/** The pictures in rows of the same width, in their order, so that the sheet comes out nearest to `shape`. */
function inRows(ratios, layout, shape) {
  if (layout === 'row') return [ratios.map((_, index) => index)];
  if (layout === 'column') return ratios.map((_, index) => [index]);
  let best = null;
  for (let count = 1; count <= ratios.length; count += 1) {
    // Rows that weigh the same: none is left with one tiny or one huge picture.
    const each = ratios.reduce((sum, ratio) => sum + ratio, 0) / count;
    const rows = [[]];
    let width = 0;
    ratios.forEach((ratio, index) => {
      const row = rows.at(-1);
      const left = ratios.length - index;
      if (row.length && rows.length < count && (width + ratio / 2 > each || left <= count - rows.length)) {
        rows.push([]);
        width = 0;
      }
      rows.at(-1).push(index);
      width += ratio;
    });
    const height = rows.reduce((sum, row) => sum + 1 / row.reduce((all, index) => all + ratios[index], 0), 0);
    const far = Math.abs(Math.log(1 / height / shape));
    if (!best || far < best.far) best = { rows, far };
  }
  return best.rows;
}

const escaped = (text) => String(text).replace(/[&<>"']/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[sign]);

/** One line of text centred in a band; a long one is made smaller to fit. */
function writing(text, { width, height, weight = 400 }) {
  const size = Math.min(height * 0.62, (width * 0.94) / Math.max(1, text.length * 0.56));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="50%" y="${height / 2 + size * 0.35}" text-anchor="middle" font-family="Liberation Sans, Noto Sans, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="#111111">${escaped(text)}</text></svg>`);
}

/**
 * Several pictures on one white sheet, whole and in their order.
 *
 * @param {Buffer[]} pictures
 * @param {{ layout?: 'grid'|'row'|'column', title?: string, labels?: string[], format?: { width: number, height: number, exact?: boolean }|null }} [asked]
 *   `labels`: what goes under each one. `format`: the sheet, when a size or a proportion was asked for.
 * @returns {Promise<Buffer>} a PNG
 */
async function placeTogether(pictures, { layout = 'grid', title = '', labels = [], format = null } = {}) {
  const opened = await Promise.all(pictures.map(upright));
  const ratios = opened.map(({ info }) => info.width / info.height);
  const width = format?.exact ? format.width : SHEET_WIDTH;
  const shape = format ? format.width / format.height : 1;
  const gap = Math.round(width * MARGIN);
  const captions = labels.some(Boolean) ? Math.round(width * LABEL) : 0;
  const heading = title ? Math.round(width * TITLE) : 0;
  const rows = inRows(ratios, layout, shape);
  const heights = rows.map((row) => (width - gap * (row.length + 1)) / row.reduce((sum, index) => sum + ratios[index], 0));
  const height = Math.round(gap + heading + heights.reduce((sum, high) => sum + high + captions + gap, 0));
  // A long column of pictures would make a sheet that no phone opens.
  const scale = Math.min(1, LONGEST_SHEET / height, format ? width / shape / height : 1);
  const fit = (length) => Math.max(1, Math.round(length * scale));

  const placed = [];
  const across = Math.round((width - width * scale) / 2);
  let top = gap;
  if (heading) {
    placed.push({ input: writing(title, { width: fit(width - 2 * gap), height: fit(heading), weight: 700 }), left: across + fit(gap), top: fit(gap / 2) });
    top += heading;
  }
  for (const [at, row] of rows.entries()) {
    let left = gap;
    for (const index of row) {
      const size = { width: fit(heights[at] * ratios[index]), height: fit(heights[at]) };
      placed.push({ input: await read(opened[index].data).resize({ ...size, fit: 'fill', kernel: 'lanczos3' }).png().toBuffer(), left: across + fit(left), top: fit(top) });
      if (captions && labels[index]) placed.push({ input: writing(labels[index], { width: size.width, height: fit(captions) }), left: across + fit(left), top: fit(top + heights[at]) });
      left += heights[at] * ratios[index] + gap;
    }
    top += heights[at] + captions + gap;
  }
  const sheet = format
    ? { width, height: format.exact ? format.height : Math.round(width / shape) }
    : { width: scale < 1 ? fit(width) : width, height: fit(height) };
  const down = Math.max(0, Math.round((sheet.height - height * scale) / 2));
  const aside = format ? 0 : across; // without a format the sheet shrinks with what it holds
  return sharp({ create: { ...sheet, channels: 3, background: '#ffffff' } })
    .composite(placed.map((piece) => ({ ...piece, left: piece.left - aside, top: piece.top + down })))
    .png().toBuffer();
}

/** How long each one stays: «cada una 2 segundos», or «un gif de 10 segundos» shared among them. */
function secondsEach(request, count) {
  const said = Number(/(\d{1,4}(?:[.,]\d{1,3})?) ?(?:s|seg|segs|segundos?|sec|secs|seconds?)\b/i.exec(request)?.[1]?.replace(',', '.'));
  if (!said) return 1;
  return Math.min(10, Math.max(0.1, /\b(?:cada|each|per)\b/i.test(request) ? said : said / count));
}

/**
 * Several pictures one after another in an animated GIF, each one whole.
 * The first one, or the format asked for, says its shape.
 * @returns {Promise<Buffer>}
 */
async function slideShow(pictures, { seconds = 1, format = null } = {}) {
  const opened = await Promise.all(pictures.map(upright));
  const { width, height } = format || opened[0].info;
  const scale = Math.min(1, SLIDE_SIDE / Math.max(width, height));
  const frame = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  const frames = await Promise.all(opened.map(({ data }) => read(data).resize({ ...frame, fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' }).png().toBuffer()));
  return sharp(frames, { join: { animated: true } }).gif({ delay: frames.map(() => Math.round(seconds * 1000)), loop: 0, effort: 5 }).toBuffer();
}

/**
 * One picture cut into equal parts, from left to right and from top to bottom.
 * @returns {Promise<Buffer[]>}
 */
async function cutInParts(picture, { columns, rows }) {
  const { data, info } = await upright(picture);
  const width = Math.floor(info.width / columns);
  const height = Math.floor(info.height / rows);
  return Promise.all(Array.from({ length: columns * rows }, (_, index) => read(data)
    .extract({ left: (index % columns) * width, top: Math.floor(index / columns) * height, width, height }).png().toBuffer()));
}

module.exports = { MOST_ON_SHEET, MOST_PARTS, askedSheet, askedParts, placeTogether, slideShow, secondsEach, cutInParts };
