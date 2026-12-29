'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { measurePicture, newShare } = require('../src/services/media/picture-measures');
const { photo, withHat, repainted, clouds } = require('./helpers/repainted-picture');

const drawn = (inside, width = 640, height = 640) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${inside}</svg>`)).png().toBuffer();
const flat = (background, width = 640, height = 640) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const factsOf = async (picture, made) => (await measurePicture(await picture, made)).facts;
const SQUARES = '<defs><pattern id="p" width="32" height="32" patternUnits="userSpaceOnUse"><rect width="32" height="32" fill="#fff"/><rect width="16" height="16" fill="#ccc"/><rect x="16" y="16" width="16" height="16" fill="#ccc"/></pattern></defs><rect width="640" height="640" fill="url(#p)"/>';

test('one flat colour is empty, unless it is as small as nothing that a model paints', async () => {
  assert.deepEqual(await measurePicture(await flat('#000')), { blank: true, facts: ['the whole picture is one flat colour'] });
  assert.equal((await measurePicture(await flat('#fff', 64, 64))).blank, false);
  assert.equal((await measurePicture(await drawn('<rect width="640" height="640" fill="#fff"/><circle cx="320" cy="320" r="60" fill="#111"/>'))).blank, false, 'a logo is mostly paper');
});

test('the bands of a film are told from the margins of a design', async () => {
  const scene = await clouds(3, 640, 440).png().toBuffer();
  const film = await sharp({ create: { width: 640, height: 640, channels: 3, background: '#000' } }).composite([{ input: scene, left: 0, top: 100 }]).png().toBuffer();
  assert.match((await factsOf(film)).join(), /plain bands at the top and the bottom, 3\d % of it/);
  assert.match((await factsOf(sharp(film).rotate(90).png().toBuffer())).join(), /plain bands at the left and the right/);
  const poster = (margin) => clouds(3, 640 - 2 * margin, 640 - 2 * margin).extend({ top: margin, bottom: margin, left: margin, right: margin, background: '#fff' }).png().toBuffer();
  for (const margin of [100, 22]) assert.deepEqual(await factsOf(poster(margin)), [], `they go all around it: ${margin}`); // eslint-disable-line no-await-in-loop
  for (const picture of [photo, withHat]) assert.deepEqual(await factsOf(picture), []);
});

test('the bands that their picture already had are not something that came out wrong', async () => {
  const film = (seed, bars) => clouds(seed, 640, 640 - 2 * bars).extend({ top: bars, bottom: bars, background: '#000' }).png().toBuffer();
  const [had, made] = [await film(3, 90), await film(4, 88)];
  assert.deepEqual(await factsOf(made, { had }), [], 'a frame of a film, with a hat put on somebody');
  assert.match((await factsOf(made, { had: await clouds(3, 640, 640).png().toBuffer() })).join(), /plain bands at the top and the bottom/, 'theirs had none');
  assert.match((await factsOf(sharp(made).rotate(90).png().toBuffer(), { had })).join(), /plain bands at the left and the right/, 'nor at those sides');
});

test('a painted checkerboard is not transparency, and a chessboard is not a painted background', async () => {
  assert.match((await factsOf(drawn(`${SQUARES}<circle cx="320" cy="320" r="150" fill="#c02020"/>`))).join(), /painted checkerboard/);
  assert.deepEqual(await factsOf(drawn(SQUARES.replace(/#ccc/g, '#111'))), []);
  // A model paints them with soft edges and some noise.
  const noise = await sharp({ create: { width: 640, height: 640, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 3 } } }).png().toBuffer();
  const soft = await sharp(await drawn(SQUARES)).blur(0.8).composite([{ input: noise, blend: 'soft-light' }]).jpeg({ quality: 90 }).toBuffer();
  assert.match((await factsOf(soft)).join(), /painted checkerboard/);
});

test('a change that changed nothing is known by its pixels, also when all of it was painted again', async () => {
  const [before, after] = [await photo, await withHat];
  assert.match((await factsOf(repainted(before), { original: before })).join(), /nothing in the second image is new/);
  assert.deepEqual(await factsOf(repainted(after), { original: before }), []);
  assert.ok(await newShare(before, await repainted(after)) > 0.02);
  // Something as small as the pupil of an eye is something new.
  const { data, info } = await sharp(before).raw().toBuffer({ resolveWithObject: true });
  const dot = await sharp(data, { raw: info }).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${info.height}"><circle cx="300" cy="60" r="18" fill="#00ff00"/></svg>`) }]).png().toBuffer();
  assert.deepEqual(await factsOf(dot, { original: before }), []);
});
