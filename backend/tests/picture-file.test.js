'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { PDFDocument } = require('pdf-lib');
const { keepInside, shapeOf, fitPicture, pictureFiles, pictureName } = require('../src/services/media/picture-file');
const { readFormat } = require('../src/services/media/picture-format');

const picture = (width, height, background = '#1040fa') => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
const sizeOf = async (buffer) => { const { width, height } = await sharp(buffer).metadata(); return [width, height]; };

test('a place is delivered with its pixels, a ratio with those of the picture', async () => {
  const painted = await picture(1376, 768);
  assert.deepEqual(await sizeOf(await fitPicture(painted, readFormat('miniatura para youtube'))), [1280, 720]);
  assert.deepEqual(await sizeOf(await fitPicture(painted, { width: 1, height: 1, exact: false })), [768, 768]);
  assert.deepEqual(await sizeOf(await fitPicture(await picture(800, 800), { width: 1, height: 1, exact: false })), [800, 800]);
  // Never stretched: what is left over goes.
  const halves = await sharp({ create: { width: 300, height: 100, channels: 3, background: '#ff0000' } })
    .composite([{ input: await picture(100, 100, '#00ff00'), left: 100, top: 0 }]).png().toBuffer();
  const { data } = await sharp(await fitPicture(halves, { width: 1, height: 1, exact: false })).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 3)], [0, 255, 0]);
});

test('the model is told what part of the canvas is delivered', () => {
  assert.equal(keepInside({ width: 1280, height: 720 }, { width: 16, height: 9 }), '');
  assert.match(keepInside({ width: 1584, height: 396 }, { width: 3, height: 1 }), /central 75% of the height .* above and below/);
  assert.match(keepInside({ width: 1080, height: 1920 }, { width: 2, height: 3 }), /central 84% of the width .* left and right/);
});

test('a photo of a phone is measured the right way up', async () => {
  const sideways = await sharp(await picture(400, 300)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  assert.deepEqual(await shapeOf(sideways), { width: 300, height: 400 });
});

test('every type of file that was asked for comes, the picture first', async () => {
  const files = await pictureFiles(await picture(600, 600, '#ff000080'), { types: ['pdf', 'jpg', 'ico', 'doc'] });
  assert.deepEqual(files.map(({ type, mimeType }) => [type, mimeType]), [['jpg', 'image/jpeg'], ['pdf', 'application/pdf'], ['ico', 'image/x-icon']]);
  assert.equal((await sharp(files[0].buffer).metadata()).format, 'jpeg');
  assert.deepEqual([files[2].buffer.readUInt16LE(2), files[2].buffer.readUInt16LE(4)], [1, 6]); // an icon with six sizes

  // Without a type, a picture is a PNG; one that would weigh too much for a phone, a JPG.
  assert.equal((await pictureFiles(await picture(300, 200)))[0].type, 'png');
  assert.equal((await pictureFiles(await picture(3000, 2000)))[0].type, 'jpg');
  assert.equal((await pictureFiles(await picture(3000, 2000, '#ff000000')))[0].type, 'png', 'a transparent one keeps its background');
});

test('a vector has the shapes of the design, sharp at any size', async () => {
  const logo = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><circle cx="300" cy="200" r="150" fill="#d9480f"/><rect x="250" y="150" width="100" height="100" fill="#ffffff"/></svg>')).png().toBuffer();
  const [shown, vector] = await pictureFiles(logo, { types: ['svg'] });
  assert.deepEqual([shown.type, vector.type, vector.mimeType], ['png', 'svg', 'image/svg+xml']);
  const text = String(vector.buffer);
  assert.match(text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="600" height="400" viewBox="0 0 600 400"/);
  assert.doesNotMatch(text, /<image|<script|base64/, 'not a photo inside a vector');
  // Its own two colours, each one shape, in a few curves.
  assert.deepEqual([...text.matchAll(/<path[^>]*fill="(#[0-9A-F]{6})"/gi)].map(([, colour]) => colour.toUpperCase()), ['#D9480F', '#FFFFFF']);
  assert.ok(text.length < 2000, String(text.length));
  const redrawn = await sharp(vector.buffer).resize(600, 400).ensureAlpha().raw().toBuffer();
  const colourAt = (x, y) => [...redrawn.subarray((y * 600 + x) * 4, (y * 600 + x) * 4 + 4)];
  const near = (actual, expected) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 6), `${actual} ≠ ${expected}`);
  near(colourAt(300, 200), [255, 255, 255, 255]);
  near(colourAt(300, 80), [217, 72, 15, 255]);
  assert.equal(colourAt(5, 5)[3], 0, 'the transparent background stays so');
});

test('a sheet to print has its size in centimetres', async () => {
  const [shown, page] = await pictureFiles(await picture(700, 1000), { format: readFormat('en A5'), types: ['pdf'] });
  assert.equal(shown.type, 'png');
  assert.equal((await sharp(shown.buffer).metadata()).density, 300);
  const { width, height } = (await PDFDocument.load(page.buffer)).getPage(0).getSize();
  assert.deepEqual([width, height].map((points) => Math.round(points / 72 * 25.4)), [148, 210]);
});

test('the name says what it is', () => {
  const format = readFormat('miniatura para youtube');
  assert.equal(pictureName({ format, width: 1280, height: 720, type: 'png' }), 'miniatura-de-youtube-1280x720.png');
  assert.equal(pictureName({ format: null, width: 10, height: 10, type: 'jpg', index: 1 }), 'imagen-2.jpg');
});

test('a picture with no format or type asked is delivered byte by byte, in the type it was painted in', async () => {
  const base = sharp({ create: { width: 64, height: 40, channels: 3, background: '#336699' } });
  for (const [type, mimeType, painted] of [['png', 'image/png', await base.clone().png().toBuffer()], ['jpg', 'image/jpeg', await base.clone().jpeg().toBuffer()], ['webp', 'image/webp', await base.clone().webp().toBuffer()]]) {
    const [file, ...others] = await pictureFiles(painted);
    assert.equal(file.type, type);
    assert.equal(file.mimeType, mimeType);
    assert.ok(file.buffer.equals(painted), `${type} is not written again`);
    assert.deepEqual([file.width, file.height, others.length], [64, 40, 0]);
  }
});

test('a picture that cannot be opened here is delivered as it came, never lost', async () => {
  const painted = Buffer.from('not a picture that sharp reads');
  const files = await pictureFiles(painted, { format: { name: 'Miniatura de YouTube', width: 1280, height: 720, exact: true }, types: ['pdf'] });
  assert.equal(files.length, 1);
  assert.ok(files[0].buffer.equals(painted));
  assert.equal(files[0].width, undefined, 'no size is claimed for it');
});
