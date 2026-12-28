'use strict';

/** «Un logo sin fondo»: a new picture with nothing behind it, which no image model paints, comes out transparent. */
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { wantsNoBackground } = require('../src/services/media/image-cutout');
const { keyFor, onKey, takeOff, onPlain } = require('../src/services/media/image-background-key');
const { paintUntilRight, whatIsLeft, _inARow } = require('../src/services/media/picture-harness');
const { whoSees, picturesIn } = require('./helpers/picture-questions');

before(() => { for (const method of ['log', 'warn']) mock.method(console, method, () => {}); });
after(() => mock.restoreAll());

const SIDE = 400;
const draw = (background, mark) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIDE}" height="${SIDE}">${background}${mark}</svg>`)).png().toBuffer();
const flat = (colour) => `<rect width="${SIDE}" height="${SIDE}" fill="${colour}"/>`;
/** A ring: what is seen through its hole is background too. */
const ring = (colour) => `<circle cx="200" cy="200" r="110" fill="none" stroke="${colour}" stroke-width="50"/>`;
// The grey and white squares of «nothing here», painted.
const SQUARES = `${flat('#ffffff')}<defs><pattern id="p" width="40" height="40" patternUnits="userSpaceOnUse"><path fill="#cccccc" d="M0 0h20v20H0zM20 20h20v20H20z"/></pattern></defs><rect width="${SIDE}" height="${SIDE}" fill="url(#p)"/>`;
const at = async (buffer, x, y) => [...(await sharp(buffer).ensureAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())];
const MIDDLE = [200, 200];
const BAND = [200, 90];

test('it is read in the words of the request, and a bottomless pit has its background', () => {
  for (const words of [
    'crea un logo sin fondo para mi cafetería', 'un sticker de un gato con fondo transparente', 'un logo en png transparente', 'un logo para Andina, sin fondo, en azul',
    'un ícono de campana, el fondo que sea transparente', 'un gato en PNG con transparencia', 'a sticker of a dog without a background', 'A flat vector logo, centred, on a transparent background',
    'logo png transparente de un león', 'un dragón que no tenga fondo', 'un logo para mi bodega, no le pongas fondo',
  ]) assert.equal(wantsNoBackground(words), true, words);
  for (const words of [
    'dibuja un pozo sin fondo', 'un pozo que no tenga fondo', 'una foto del abismo sin fondo del mar', 'un gato sin fondo blanco', 'un logo que no tenga fondo blanco', 'una botella de vidrio transparente', 'un afiche de la pollada con fondo azul',
    'un letrero que diga "sin fondo"', 'isolated on a plain white background, no background objects', 'un logo para mi cafetería', '', undefined,
  ]) assert.equal(wantsNoBackground(words), false, String(words));
});

test('it is painted on a colour that is not in it, and the note says so to who paints', () => {
  assert.deepEqual(['un gato', 'un logo rosado', 'un unicornio rosa en un árbol', 'a pink flamingo on green grass'].map((words) => keyFor(words).name), ['magenta', 'green', 'cyan', 'cyan']);
  const words = onKey('A bakery logo on a transparent background.', keyFor('a logo'));
  assert.match(words, /^A bakery logo on a transparent background\.\n\n.*flat, uniform magenta background \(#FF00FF\).*Wherever the words above say transparent.*it is that magenta, and never a checkerboard/s);
});

test('the colour is taken off with its holes; a plain background that was painted instead, too; a scene is not', async () => {
  const key = keyFor('a ring');
  const bare = await takeOff(await draw(flat('#fb04f8'), ring('#1040c0')), key); // near it, as they paint it
  assert.deepEqual([(await at(bare, 5, 5))[3], (await at(bare, ...MIDDLE))[3], await at(bare, ...BAND)], [0, 0, [16, 64, 192, 255]]);
  assert.equal((await at(await takeOff(await draw(flat('#ffffff'), ring('#1040c0')), key), 5, 5))[3], 0);
  assert.equal(await takeOff(await draw(SQUARES, ring('#1040c0')), key), null);
  // Whoever looks at it sees a white mark, and a dark one.
  assert.deepEqual((await at(await onPlain(await takeOff(await draw(flat('#ff00ff'), ring('#ffffff')), key)), 5, 5)).slice(0, 3), [64, 64, 64]);
  assert.deepEqual((await at(await onPlain(bare), 5, 5)).slice(0, 3), [255, 255, 255]);
});

/** Paints each of these in order, and somebody says that the ring is there. */
async function run(paintings, more = {}) {
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
  const words = [];
  const ask = whoSees({ list: 'MUST a ring\nMUST a transparent background', look: '1: YES\n2: YES\n- ponle una sombra' });
  const key = keyFor('a ring');
  const result = await paintUntilRight({
    paint: async (said) => { words.push(said); return { images: [{ b64: paintings[words.length - 1].toString('base64') }] }; },
    repair: () => { throw new Error('it would have a background again'); },
    instruction: onKey('A ring.', key), request: 'un anillo sin fondo', ask, key, timeLeft: () => 300_000, ...more,
  });
  return { ...result, words, ask, picture: Buffer.from(result.images[0].b64, 'base64') };
}

test('it is delivered with nothing behind it, and whoever looks at it is told what the colour behind is', async () => {
  const { picture, words, left, next, ask } = await run([await draw(flat('#ff00ff'), ring('#ffffff'))]);
  assert.deepEqual([words.length, left, next, (await at(picture, ...MIDDLE))[3], await at(picture, ...BAND)], [1, [], ['Ponle una sombra'], 0, [255, 255, 255, 255]]);
  const look = ask.asked.find(({ kind }) => kind === 'look');
  assert.match(look.words, /They asked for it without a background\. It has none: the plain colour behind it is only there for you to see it, so it is never a NO nor BROKEN\./);
  assert.ok((await at(picturesIn(look.question)[0], 5, 5))[0] < 100, 'a white ring is not shown on white');
});

test('with painted squares behind, it is painted again from the start; what cannot be taken off is told, with the order that does it', async () => {
  const squares = await draw(SQUARES, ring('#1040c0'));
  const right = await run([squares, await draw(flat('#ff00ff'), ring('#1040c0'))]);
  assert.deepEqual([right.words.length, right.left, (await at(right.picture, 5, 5))[3]], [2, [], 0]);
  assert.match(right.words[1], /A first attempt was not right: its background was not one flat colour from edge to edge/);

  const never = await run([squares, squares]);
  assert.deepEqual([never.words.length, never.left.map(({ kind }) => kind)], [2, ['background']]);
  assert.deepEqual(whatIsLeft([never], 'un anillo sin fondo'), { said: 'Un detalle no quedó como pediste: el fondo no es transparente. Pídemelo y lo corrijo.', fix: 'Quítale el fondo' });
  assert.equal(whatIsLeft([await run([squares, squares], { request: 'a ring without a background', ask: null })], 'a ring without a background').fix, 'Remove the background', 'its pixels say it: nobody has to see it');
});
