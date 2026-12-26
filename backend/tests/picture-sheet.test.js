'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { askedSheet, askedParts, placeTogether, slideShow, secondsEach, cutInParts } = require('../src/services/media/picture-sheet');
const { pagesOf } = require('../src/services/media/picture-file');

const RED = [200, 40, 40]; const BLUE = [40, 40, 200]; const GREEN = [40, 160, 80];
const photo = (width, height, [r, g, b]) => sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).png().toBuffer();
/** Where a colour is, in parts of the sheet. */
async function placeOf(sheet, colour) {
  const { data, info } = await sharp(sheet).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let [left, top, right, bottom] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const at = (y * info.width + x) * 3;
      if (colour.every((value, index) => Math.abs(data[at + index] - value) < 6)) {
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}
const ratioOf = ({ width, height }) => width / height;

test('a collage has every photo whole, in its order', async () => {
  const sheet = await placeTogether(await Promise.all([photo(300, 200, RED), photo(200, 300, BLUE), photo(200, 200, GREEN)]));
  const [red, blue, green] = await Promise.all([RED, BLUE, GREEN].map((colour) => placeOf(sheet, colour)));
  for (const [place, ratio] of [[red, 1.5], [blue, 2 / 3], [green, 1]]) assert.ok(Math.abs(ratioOf(place) - ratio) < 0.02, `${ratioOf(place)} is not ${ratio}`);
  assert.ok(red.top < blue.top && blue.top === green.top && blue.left < green.left, 'the widest alone, the other two one beside the other');
});

test('before and after go side by side with the same height, and with their words', async () => {
  const photos = await Promise.all([photo(400, 300, RED), photo(300, 400, BLUE)]);
  const [plain, named] = await Promise.all([placeTogether(photos, { layout: 'row' }), placeTogether(photos, { layout: 'row', labels: ['Antes', 'Después'], title: 'Mi sala' })]);
  const [red, blue] = await Promise.all([placeOf(plain, RED), placeOf(plain, BLUE)]);
  assert.ok(Math.abs(red.height - blue.height) <= 1 && red.top === blue.top);
  const [{ height: short }, { height: tall }] = await Promise.all([plain, named].map((sheet) => sharp(sheet).metadata()));
  assert.ok(tall > short, 'the title and the words have their own place');
});

test('the sheet has the size that was asked for and nothing is cut', async () => {
  const photos = await Promise.all([photo(300, 200, RED), photo(200, 300, BLUE)]);
  const paper = await placeTogether(photos, { format: { width: 620, height: 877, exact: true }, title: 'Álbum' });
  const { width, height } = await sharp(paper).metadata();
  assert.deepEqual([width, height], [620, 877]);
  assert.ok(Math.abs(ratioOf(await placeOf(paper, RED)) - 1.5) < 0.03 && Math.abs(ratioOf(await placeOf(paper, BLUE)) - 2 / 3) < 0.03);
});

test('several go one after another in a GIF, each one whole and as long as it was asked for', async () => {
  const photos = await Promise.all([photo(1280, 960, RED), photo(300, 600, BLUE), photo(640, 480, GREEN)]);
  const gif = await slideShow(photos, { seconds: 2 });
  const { format, pages, pageHeight, width, delay, loop } = await sharp(gif, { animated: true }).metadata();
  assert.deepEqual([format, pages, width, pageHeight, delay, loop], ['gif', 3, 640, 480, [2000, 2000, 2000], 0]);
  const second = await sharp(gif, { page: 1 }).png().toBuffer();
  const { width: across, height: high } = await placeOf(second, BLUE);
  assert.deepEqual([across, high], [240, 480]);
  const square = await sharp(await slideShow(photos, { format: { width: 1080, height: 1080 } }), { animated: true }).metadata();
  assert.deepEqual([square.width, square.pageHeight, square.delay[0]], [640, 640, 1000]);

  const start = performance.now();
  assert.equal(secondsEach(`un gif ${'1'.repeat(200_000)}`, 5), 1);
  assert.ok(performance.now() - start < 500);
  for (const [request, seconds] of [['haz un gif con estas fotos', 1], ['un gif, cada una 2 segundos', 2], ['un gif de 10 segundos', 2], ['0,5 s each', 0.5], ['un gif de 900 segundos', 10]]) assert.equal(secondsEach(request, 5), seconds, request);
});

test('a picture is cut into equal parts from left to right', async () => {
  const wide = await sharp({ create: { width: 90, height: 40, channels: 3, background: 'white' } })
    .composite(await Promise.all([RED, GREEN, BLUE].map(async (colour, index) => ({ input: await photo(30, 40, colour), left: index * 30, top: 0 })))).png().toBuffer();
  const parts = await cutInParts(wide, { columns: 3, rows: 1 });
  assert.equal(parts.length, 3);
  for (const [index, colour] of [RED, GREEN, BLUE].entries()) assert.deepEqual(await placeOf(parts[index], colour), { left: 0, top: 0, width: 30, height: 40 });
});

test('a document has one page for each picture, the right way up', async () => {
  const sideways = await sharp(await photo(80, 40, BLUE)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const { PDFDocument } = require('pdf-lib');
  const pdf = await PDFDocument.load(await pagesOf([await photo(96, 48, RED), sideways]));
  assert.deepEqual(pdf.getPages().map((page) => { const { width, height } = page.getSize(); return [width, height]; }), [[72, 36], [30, 60]]);
});

test('the words say how they go together when no model reads them', () => {
  for (const [request, layout] of [
    ['haz un collage con todas', 'grid'], ['júntalas en una sola imagen', 'grid'], ['ponlas en una hoja', 'grid'],
    ['ponlas lado a lado', 'row'], ['haz un antes y después', 'row'], ['una debajo de la otra', 'column'],
    ['ponlas todas en un pdf', 'pages'], ['mételas en el mismo pdf', 'pages'],
  ]) assert.equal(askedSheet(request)?.layout, layout, request);
  for (const request of ['ponle un sombrero a la segunda', 'todas en 3d', 'usa las dos fotos para un afiche']) assert.equal(askedSheet(request), null, request);
  assert.deepEqual(askedSheet('haz un antes y después').labels, ['Antes', 'Después']);
});

test('a picture to cut in equal parts is known by the words', () => {
  for (const [request, columns, rows] of [
    ['divídela en 3 para un carrusel', 3, 1], ['córtala en nueve cuadros', 3, 3], ['corta esta foto en 9 partes para mi perfil', 3, 3],
    ['pártela por la mitad', 2, 1], ['divide la imagen en 4', 2, 2], ['divídela en 4 slides', 4, 1], ['recórtala en una cuadrícula de 3x2', 3, 2],
    ['córtala en 3 x 3', 3, 3], ['divídela en 2 filas', 1, 2], ['parte la foto en doce pedazos', 4, 3], ['split it into 5 squares', 5, 1], ['cut it in half', 2, 1],
  ]) assert.deepEqual(askedParts(request), { columns, rows }, request);
  for (const request of [
    'recorta la foto en 4:5', 'corta la foto en 3x4', 'ponle un sombrero', 'pinta la parte de arriba en 2 colores', 'haz 3 partes iguales de pastel', 'córtale el pelo',
    'córtala en 40 partes', 'recórtala en 16 x 9', 'divide las tareas de la casa', 'corta el fondo', 'pon en esta parte 2 globos',
  ]) assert.equal(askedParts(request), null, request);
});
