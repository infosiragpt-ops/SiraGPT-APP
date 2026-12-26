'use strict';

// Several pictures in one: which one changes, and what each of the others gives.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { takeMaterial, usesOf, takeFrom, shareOut, gather } = require('../src/services/media/picture-material');

const photo = (background, width = 300, height = 200) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const source = async (...picture) => ({ buffer: await photo(...picture), mimeType: 'image/png' });
const sizeOf = async (buffer) => { const { width, height, format } = await sharp(buffer).metadata(); return [width, height, format]; };
const colorAt = async (buffer, left, top) => [...await sharp(buffer).removeAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer()];

test('which one changes and what the others give, as each model writes it', () => {
  const box = { x: 10, y: 5, width: 40, height: 60 };
  for (const line of ['USE 5 10,5,40,60: the straw hat', '**USE 5 10,5,40,60:** the straw hat', '- USE 5 (10, 5, 40, 60): "the straw hat".', 'USE 5 10%,5%,40%,60% the straw hat', 'USE 5 x=10,y=5,w=40,h=60: the straw hat', 'USE [5] 100,50,400,600 — the straw hat']) {
    const { base, uses, text } = takeMaterial(`BASE 2\n${line}\nThe woman wears it.`, 6);
    assert.deepEqual([base, uses, text.trim()], [2, [{ picture: 5, box, what: 'the straw hat' }], 'The woman wears it.'], line);
  }
  const { base, uses } = takeMaterial('BASE NEW: a family photo\nUSE 1: the man of the number 7 shirt\nUSE 2 5,5,20,40 | 60,5,20,40: the twins\nUSE 3\nUSE 9: nobody', 4);
  assert.equal(base, 'new');
  assert.deepEqual(uses, [
    { picture: 1, box: null, what: 'the man of the number 7 shirt' },
    { picture: 2, box: { x: 5, y: 5, width: 20, height: 40 }, what: 'the twins' }, { picture: 2, box: { x: 60, y: 5, width: 20, height: 40 }, what: 'the twins' },
    { picture: 3, box: null, what: '' },
  ]);
  assert.equal(takeMaterial('USE 1 0,0,100,100: all of it', 2).uses[0].box, null, 'all of it is no part');
  for (const reply of ['The base 2 of the statue is used', 'BASE 9', '', 'Use the hat of the second picture']) assert.deepEqual(takeMaterial(reply, 4), { base: null, uses: [], text: reply.replace('BASE 9', ' ') }, reply);
});

test('what was named besides goes too, and a piece of a set takes what it names', () => {
  const hat = { picture: 1, box: null, what: 'the hat' };
  const bag = { picture: 3, box: null, what: 'the bag' };
  const given = { base: 2, uses: [hat, bag, { picture: 2, box: null, what: 'herself' }] };
  assert.deepEqual(usesOf(given, 'She of [2] wears the hat of [1] on the beach of [4], not [9]', 5), [hat, bag, { picture: 4, box: null, what: '' }]);
  assert.deepEqual(usesOf(given, 'The same woman with the bag of [3]', 5, { piece: true }), [bag]);
  assert.deepEqual(usesOf(given, 'The same woman, smiling', 5, { piece: true }), [hat, bag]);
  assert.deepEqual(usesOf({ base: 'new', uses: [] }, 'picture 1 beside picture 2, among 3 people', 3).map(({ picture }) => picture), [1, 2], 'also without brackets');
});

test('a part is taken close up, and a small picture that goes whole is sent as it is', async () => {
  const halves = await sharp(await photo('#c00000', 4000, 3000)).composite([{ input: await photo('#0000c0', 1000, 3000), left: 3000, top: 0 }]).jpeg().toBuffer();
  const part = await takeFrom({ buffer: halves, mimeType: 'image/jpeg' }, { x: 80, y: 40, width: 10, height: 10 }, 1536);
  assert.deepEqual([part.mimeType, await sizeOf(part.buffer)], ['image/jpeg', [512, 384, 'jpeg']], 'enlarged: a model barely looks at a tiny picture');
  assert.ok((await colorAt(part.buffer, 256, 192))[2] > 180);
  assert.deepEqual(await sizeOf((await takeFrom({ buffer: halves, mimeType: 'image/jpeg' }, null, 1536)).buffer), [1536, 1152, 'jpeg']);
  // A phone photo is often stored lying down: the box is of what is seen.
  const turned = await sharp(halves).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const foot = await takeFrom({ buffer: turned, mimeType: 'image/jpeg' }, { x: 40, y: 85, width: 20, height: 10 }, 1536);
  assert.ok((await colorAt(foot.buffer, 20, 20))[2] > 180);
  const small = await source('#123456');
  assert.equal((await takeFrom(small, null, 1536)).buffer, small.buffer);
  // A logo without a background keeps having none.
  const logo = { buffer: await sharp({ create: { width: 900, height: 900, channels: 4, background: '#ff000000' } }).png().toBuffer(), mimeType: 'image/png' };
  assert.equal((await sharp((await takeFrom(logo, { x: 10, y: 10, width: 30, height: 30 }, 1024)).buffer).metadata()).hasAlpha, true);
});

test('each thing has its place in what is sent, and the instruction names it by it', async () => {
  const [hat, beach] = [await source('#c00000', 600, 600), await source('#0000c0')];
  const { images, note, named, given } = await gather({
    base: 2, most: 16, worded: true,
    uses: [{ picture: 1, source: hat, box: { x: 10, y: 10, width: 20, height: 20 }, what: 'the straw hat' }, { picture: 3, source: beach, what: 'the beach' }],
  });
  assert.equal(images.length, 2);
  assert.equal(note, [
    'The images, in the order they are supplied:', 'Image 1: the picture to change.',
    'Image 2: the straw hat, taken out of a larger photo: nothing else of it is used.', 'Image 3: the beach.',
  ].join('\n'));
  assert.equal(named('The woman of [2] wears the straw hat of picture [1] on the beach of [3].'), 'The woman of image 1 wears the straw hat of image 2 on the beach of image 3.');
  assert.deepEqual(given.map(({ what }) => what), ['the straw hat', 'the beach']);
  // Two things of one picture, and a new picture that has none to change.
  const both = await gather({ base: 'new', most: 16, worded: true, uses: [{ picture: 1, source: hat, what: 'the hat' }, { picture: 1, source: hat, what: 'the bag' }] });
  assert.equal(both.named('the hat and the bag of [1]'), 'the hat and the bag of image 1 and image 2');
  assert.match(both.note, /^The images, in the order they are supplied:\nImage 1: the hat\.\nImage 2: the bag\.$/);
  // Nobody saw them: they go as they are, and nothing is said of them.
  const asSent = await gather({ most: 16, uses: [{ source: hat }, { source: beach }] });
  assert.deepEqual([asSent.note, asSent.images.map(({ buffer }) => buffer)], ['', [hat.buffer, beach.buffer]]);
});

test('no picture is left out: the last ones share a sheet when they are more than a model takes', async () => {
  for (let count = 1; count <= 24; count += 1) {
    for (let room = 1; room <= 16; room += 1) {
      const { alone, sheets } = shareOut(count, room);
      assert.equal(alone + sheets.reduce((sum, size) => sum + size, 0), count, `${count} in ${room}`);
      assert.ok(alone + sheets.length <= room && sheets.every((size) => size > 0), `${count} in ${room}`);
    }
  }
  const colors = ['#c00000', '#00c000', '#0000c0', '#c0c000', '#00c0c0'];
  const uses = await Promise.all(colors.map(async (color, index) => ({ picture: index + 1, source: await source(color), what: `thing ${index + 1}` })));
  const { images, note, named } = await gather({ base: 'new', most: 2, uses, worded: true });
  assert.equal(images.length, 2);
  assert.equal(named('[1], [2] and [5]'), 'image 1, image 2 (A) and image 2 (D)');
  assert.match(note, /Image 2: a sheet with 4 pictures, each one with its letter under it\. A, thing 2; B, thing 3; C, thing 4; D, thing 5\. The sheet and its letters are only for you: they are never drawn\.$/);
  const { width, height } = await sharp(images[1].buffer).metadata();
  assert.ok(Math.max(width, height) <= 2048);
  assert.ok((await colorAt(images[1].buffer, Math.round(width * 0.25), Math.round(height * 0.2)))[1] > 150, 'the second one is the first of the sheet');
});
