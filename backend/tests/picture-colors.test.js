'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { paletteOf, takeColours, check, inExactColours, withExactColours, nameOf, coloursNote } = require('../src/services/media/picture-colors');

const svg = (body, { width = 800, height = 600 } = {}) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`)).png().toBuffer();
const LOGO = (paper = '#ffffff', red = '#E4002B', navy = '#14234B') => svg(`${paper ? `<rect width="800" height="600" fill="${paper}"/>` : ''}<circle cx="400" cy="250" r="110" fill="${red}"/><rect x="260" y="420" width="280" height="40" fill="${navy}"/>`);
/** The light of a photograph: every point is another one. */
const PHOTO = () => svg('<defs><linearGradient id="a" x2="1" y2="1"><stop offset="0" stop-color="#5a0a14"/><stop offset="1" stop-color="#ff6a7c"/></linearGradient></defs><rect width="800" height="600" fill="url(#a)"/>');
const at = async (buffer, x, y) => {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + info.channels)];
};

test('the colours of a picture with their exact code, from the most seen to the least', async () => {
  const palette = await paletteOf(await LOGO());
  assert.deepEqual(palette.map(({ es, en, hex }) => [es, en, hex]), [['blanco', 'white', '#FFFFFF'], ['rojo', 'red', '#E4002B'], ['azul marino', 'navy blue', '#14234B']]);
  assert.ok(palette[0].share > 0.85 && palette[2].share < 0.04, 'a small accent is one of its colours too');
  assert.deepEqual((await paletteOf(await LOGO(null))).map(({ hex }) => hex), ['#E4002B', '#14234B'], 'what is transparent has no colour');
  assert.deepEqual(await paletteOf(await sharp({ create: { width: 9, height: 9, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0 } } }).png().toBuffer()), []);
});

test('each colour has the name that people give it', () => {
  const called = (hex) => nameOf([1, 3, 5].map((from) => parseInt(hex.slice(from, from + 2), 16)));
  const names = {
    '#0000FF': 'azul', '#000080': 'azul marino', '#335577': 'azul grisáceo', '#87CEEB': 'celeste', '#800080': 'morado oscuro', '#8A2BE2': 'morado', '#FF1493': 'fucsia', '#FFC0CB': 'rosa pálido',
    '#DC143C': 'rojo', '#722F37': 'granate', '#FF7F50': 'coral', '#FFA500': 'naranja', '#FFD700': 'amarillo', '#808000': 'verde oliva', '#008000': 'verde', '#008080': 'verde azulado',
    '#8B4513': 'marrón', '#E3B48F': 'beige', '#F5F5DC': 'crema', '#FBF9F6': 'blanco', '#808080': 'gris', '#101010': 'negro',
  };
  for (const [hex, name] of Object.entries(names)) assert.equal(called(hex).es, name, hex);
  assert.deepEqual([called('#000088').family, called('#880088').family, called('#11EEDD').family, called('#C9A54B').family], ['blue', 'purple', 'turquoise', 'yellow']);
});

test('an answer about colours has the exact ones of the pictures of its message', async (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'colours-')), 'logo.png');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  fs.writeFileSync(file, await svg('<rect width="800" height="600" fill="#ffffff"/><circle cx="400" cy="300" r="190" fill="#E4002B"/>'));
  const files = [{ path: file, mimeType: 'image/png', name: 'mi logo.png' }, { path: '/gone.png', mimeType: 'image/png', name: 'otra.png' }, { path: file, mimeType: 'application/pdf', name: 'carta.pdf' }];
  for (const words of ['¿qué colores tiene mi logo?', 'dame la paleta', 'haz una web con los tonos de mi marca', 'what colours are these?', 'el código hex del rojo']) {
    assert.match(await coloursNote(files, words), /: «mi logo\.png»: white #FFFFFF \(7\d %\), red #E4002B \(2\d %\)\. An answer about the colours/, words);
  }
  for (const words of ['¿qué dice esta imagen?', 'recolecta los datos', 'marca la alternativa correcta']) assert.equal(await coloursNote(files, words), '', words);
  assert.equal(await coloursNote([], '¿qué colores tiene?'), '');
});

test('a picture that is kept in the object storage is measured too', async () => {
  const storage = require('../src/services/object-storage');
  const asked = [];
  storage.__setStorageForTests({ getObject: async (key) => { asked.push(key); return { Body: Readable.from([await LOGO()]) }; } });
  try {
    const note = await coloursNote([{ path: 'r2:uploads/p1/logo.png', mimeType: 'image/png', name: 'logo.png' }], '¿qué colores tiene mi logo?');
    assert.match(note, /«logo\.png»: white #FFFFFF/);
    assert.deepEqual(asked, ['uploads/p1/logo.png']);
  } finally {
    storage.__setStorageForTests(null);
  }
});

test('the colours that were asked for are read by their word or their code, in lines of their own', () => {
  const { colours, text } = takeColours('CANVAS 3:2\n**COLOURS ONLY** #1f62d6 blue, burgundy and #FFD90F\n- COLORS NOT: red | light grey\nA flat poster, colours that glow.');
  assert.deepEqual(colours.only, [{ family: 'blue', hex: '#1F62D6' }, { family: 'red', hex: null }, { family: 'yellow', hex: '#FFD90F' }]);
  assert.deepEqual(colours.not.map(({ family }) => family), ['red', 'grey']);
  assert.match(text, /^CANVAS 3:2\n\s+A flat poster, colours that glow\.$/);
  for (const reply of ['A poster in blue.', 'COLOURS ONLY', 'COLOURS NOT pretty ones', 'Colours only appear at night.', null]) assert.equal(takeColours(reply).colours, null, String(reply));
});

test('what a picture has and should not is measured; black, white and grey are nobody\'s fault', async () => {
  const logo = await LOGO();
  const read = async (line, buffer = logo) => { const { extra, plain } = await check(buffer, takeColours(line).colours); return [extra, plain]; };
  assert.deepEqual(await read('COLOURS ONLY blue'), [['red (8 %)'], []]);
  assert.deepEqual(await read('COLOURS ONLY blue, red'), [[], []]);
  assert.deepEqual(await read('COLOURS NOT red'), [['red (8 %)'], ['red (8 %)']]);
  assert.deepEqual(await read('COLOURS NOT white'), [['white (89 %)'], []]);
  assert.ok((await read('COLOURS ONLY black, white', await PHOTO()))[0].length > 0);
  // Between two names, it may be either of them.
  const all = (colour) => svg(`<rect width="800" height="600" fill="${colour}"/>`);
  const tomato = await all('#FF6347');
  assert.deepEqual([await read('COLOURS ONLY red', tomato), await read('COLOURS ONLY orange', tomato)], [[[], []], [[], []]]);
  // One that is ruled out by its code is that colour, not all of its family.
  const [red, other, blue, sky] = await Promise.all(['#E4002B', '#D6202F', '#1F62D6', '#7FC5F4'].map(all));
  const whole = [['red (100 %)'], ['red (100 %)']];
  for (const [line, buffer, expected] of [
    ['COLOURS ONLY #E4002B red\nCOLOURS NOT #D6202F red', red, [[], []]],
    ['COLOURS ONLY #E4002B red\nCOLOURS NOT #D6202F red', other, whole],
    ['COLOURS NOT #D6202F red\nThe wall is a clean red #E4002B.', red, [[], []]],
    ['COLOURS NOT red\nOnly the logo keeps its own red #E4002B.', red, [[], []]],
    ['COLOURS NOT red\nIt has no #E4002B.', red, whole],
    ['COLOURS NOT #1F62D6 blue', blue, [['blue (100 %)'], ['blue (100 %)']]],
    ['COLOURS NOT #1F62D6 blue', sky, [[], []]],
  ]) assert.deepEqual(await read(line, buffer), expected, line);
});

test('a colour that was given by its code is that one, and what is far from it stays', async () => {
  const words = 'A flat logo: its circle in #E4002B, the bar in #14234B, over plain white #FFFFFF.';
  const painted = await LOGO('#FBF9F6', '#D6202F', '#0C2A5E');
  const exact = await inExactColours(painted, words);
  assert.deepEqual([await at(exact, 10, 10), await at(exact, 400, 250), await at(exact, 400, 440)].map((point) => point.slice(0, 3)), [[255, 255, 255], [228, 0, 43], [20, 35, 75]]);
  assert.equal(await inExactColours(exact, words), null, 'it has them already');

  // Another red of the same design, and one that is not of the code.
  const two = await svg('<rect width="800" height="600" fill="#D6202F"/><rect width="300" height="600" fill="#2C9F4B"/>');
  const moved = await inExactColours(two, 'the wall in #E4002B');
  assert.deepEqual([(await at(moved, 600, 300)).slice(0, 3), (await at(moved, 100, 300)).slice(0, 3)], [[228, 0, 43], [44, 159, 75]]);

  const clear = await inExactColours(await LOGO(null, '#D6202F'), words);
  assert.deepEqual([(await at(clear, 5, 5))[3], (await at(clear, 400, 250)).slice(0, 3)], [0, [228, 0, 43]], 'without a background it goes on without one');
});

test('a code that is ruled out is never the goal, however it is said', async () => {
  const painted = await LOGO('#ffffff', '#D6202F');
  const goes = async (words, options) => (await inExactColours(painted, words, options)) !== null;
  for (const words of [
    'a flat red logo, but do not use #E4002B', 'un logo rojo, sin el #E4002B', 'logo rojo. No uses #14234B ni #E4002B', 'no uses #14234B, #E4002B',
    'evita el rojo #E4002B', 'a red logo, avoiding #E4002B', 'usa #C81E2D en vez de #E4002B y listo', 'any red instead of #E4002B',
  ]) {
    const exact = await inExactColours(painted, words);
    assert.notDeepEqual(exact && (await at(exact, 400, 250)).slice(0, 3), [228, 0, 43], words);
  }
  // The writer says it in a line of its own.
  assert.equal(await goes('the circle in a clean red #E4002B', { not: [{ family: 'red', hex: '#E4002B' }] }), false);
  for (const words of ['no uses #14234B, usa #E4002B', 'sin sombras, el círculo en #E4002B', 'the text must not be #E4002B. The circle is #E4002B']) assert.equal(await goes(words), true, words);
});

test('two codes that are alike stay two colours', async () => {
  const both = (one, other) => svg(`<rect width="800" height="600" fill="${one}"/><rect width="160" height="600" fill="${other}"/>`);
  const words = 'the wall in #D6202F, the door in #E4002B';
  assert.equal(await inExactColours(await both('#D6202F', '#E4002B'), words), null, 'they are right already');
  // One is right and holds what is its own while the other moves.
  const exact = await inExactColours(await both('#D6202F', '#E80A38'), words);
  assert.deepEqual([(await at(exact, 600, 300)).slice(0, 3), (await at(exact, 60, 300)).slice(0, 3)], [[214, 32, 47], [228, 0, 43]]);
});

test('a photograph keeps its light, and without a code nothing is touched', async () => {
  assert.equal(await inExactColours(await PHOTO(), 'a red dress, #C8323F'), null);
  assert.equal(await inExactColours(await LOGO(), 'a red circle'), null);
  assert.equal(await inExactColours(await LOGO(), 'the circle in #2C9F4B'), null, 'it was painted as another colour');
});

test('each picture of an answer gets them, and one that cannot be read stays as it is', async () => {
  const b64 = (buffer) => buffer.toString('base64');
  const bad = b64(Buffer.from('nothing'));
  const { images, model } = await withExactColours({ ok: true, model: 'm', images: [{ b64: b64(await LOGO('#ffffff', '#D6202F')), mime: 'image/png' }, { b64: bad }] }, 'red #E4002B');
  assert.deepEqual([model, (await at(Buffer.from(images[0].b64, 'base64'), 400, 250)).slice(0, 3), images[1].b64], ['m', [228, 0, 43], bad]);
  await assert.rejects(withExactColours({ images: [{ b64: b64(await LOGO('#ffffff', '#D6202F')) }] }, 'red #E4002B', { signal: AbortSignal.abort() }), { name: 'AbortError' });
});
