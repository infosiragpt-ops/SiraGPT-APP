'use strict';

/** «Un logo sin fondo»: a new picture with nothing behind it, which no image model paints, comes out transparent, and stays so when it changes. */
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { wantsNoBackground, isWithoutBackground, getsBackground } = require('../src/services/media/image-cutout');
const { keyFor, pickKeyColor, onKey, takeOff, onPlain, isCutOut, putOnKey, withNewSides } = require('../src/services/media/image-background-key');
const { writePictureInstruction } = require('../src/services/media/picture-instruction');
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
    // As people write it.
    'un logo simple sinfondo', 'logo para mi negocio sim fondo', 'un gato en png trasparente', 'logo with no bg', 'un sticker de un perro sin nada detrás', 'quiero un logo de una llama, quítale el fondo',
    'un logo sin fondo blanco, transparente', 'a dog sticker, background removed',
    // It goes on with how the thing is.
    'crea un gato sin fondo sentado', 'una mariposa azul sin fondo volando', 'una silueta de llama sin fondo negra', 'un robot sin fondo de cuerpo entero', 'un logo de un león sin fondo ni sombras', 'una hamburguesa sin fondo realista',
    'un tatuaje de rosa sin fondo blanco y negro', 'un pollito sin fondo con gorro de chef', 'el sticker no debe tener fondo', 'una fresa, el fondo debe ser transparente', 'png of a dragon, transparent', 'un marco dorado con transparencia en png',
  ]) assert.equal(wantsNoBackground(words), true, words);
  for (const words of [
    'dibuja un pozo sin fondo', 'un pozo que no tenga fondo', 'una foto del abismo sin fondo del mar', 'un gato sin fondo blanco', 'un logo que no tenga fondo blanco', 'una botella de vidrio transparente', 'un afiche de la pollada con fondo azul',
    'un letrero que diga "sin fondo"', 'isolated on a plain white background, no background objects', 'un logo para mi cafetería', '', undefined,
    'una foto de comida sin fondo de cocina', 'un post sin fondo recargado', 'un retrato sin fondo tan oscuro', 'una foto en el parque sin fondo con gente', 'un diseño sin fondos aburridos', 'a street portrait without background crowds',
    'nada de fondo transparente, ponle un bosque', 'un auto, que no salga con fondo transparente', "don't use a transparent background, a cup of coffee", 'the logo should not have a transparent background', 'un hombre cayendo a un vacío sin fondo',
    'una cueva oscura sin fondo', 'a crystal ball, transparent glass, on a table', 'un paisaje sin fondo musical', 'no background clutter, a clean studio', 'un vaso transparente con jugo', 'no quiero que sea transparente',
  ]) assert.equal(wantsNoBackground(words), false, String(words));
});

test('of a request for several things, only the one that was said so has nothing behind it', () => {
  const [logo, card, cover, sticker] = ['A round logo of a cup', 'A business card with its data', 'The cover of a book', 'A sticker of a cup'];
  for (const [request, clear, not] of [
    ['un logo sin fondo y una tarjeta de presentación', [logo], [card]],
    ['una portada para mi libro y mi logo sin fondo', [logo], [cover]],
    ['un logo y un sticker sin fondo', [logo, sticker], []],
    ['un logo, una tarjeta y un sticker, todos sin fondo', [logo, card, sticker], []],
    ['un logo sin fondo', [logo, 'A cup of coffee'], []],
    ['un logo sin fondo y un menú', [logo], ['menú', 'The menu of a coffee shop']],
    ['un logo sin fondo para mi Instagram y un calendario', ['logo, foto de perfil de Instagram'], ['calendario']],
    ['un logo sin fondo para mi menú', [logo], []],
    ['una tarjeta y un logo', [], [logo, card]],
  ]) {
    for (const thing of clear) assert.equal(isWithoutBackground(request, thing), true, `${request}: ${thing}`);
    for (const thing of not) assert.equal(isWithoutBackground(request, thing), false, `${request}: ${thing}`);
  }
});

test('it is painted on a colour that is not in it, and the note says so to who paints', async () => {
  assert.deepEqual(['un gato', 'un logo rosado', 'un unicornio rosa en un árbol', 'a pink flamingo on green grass'].map((words) => keyFor(words).name), ['magenta', 'green', 'cyan', 'cyan']);
  // A colour that is said by its code, and all the others.
  assert.deepEqual(['un logo con el color #E6007E', 'un logo rosado con hojas verdes en celeste', 'a #0F2 leaf and a #F0F heart'].map((words) => keyFor(words).name), ['green', 'yellow', 'cyan']);
  // One that changes: neither the colours that it has, nor the ones that it will have.
  const green = await draw(flat('#ffffff'), ring('#10b030'));
  assert.deepEqual([(await pickKeyColor(green)).name, (await pickKeyColor(green, 'ahora en fucsia')).name], ['magenta', 'cyan']);
  const words = onKey('A bakery logo on a transparent background.', keyFor('a logo'));
  assert.match(words, /^A bakery logo on a transparent background\.\n\n.*flat, uniform magenta background \(#FF00FF\).*Wherever the words above say transparent.*it is that magenta, and never a checkerboard/s);
});

test('the colour is taken off with its holes; a plain background that was painted instead, too; a scene is not', async () => {
  const key = keyFor('a ring');
  const { picture: bare, clear } = await takeOff(await draw(flat('#fb04f8'), ring('#1040c0')), key); // near it, as they paint it
  assert.equal(clear, true);
  assert.deepEqual([(await at(bare, 5, 5))[3], (await at(bare, ...MIDDLE))[3], await at(bare, ...BAND)], [0, 0, [16, 64, 192, 255]]);
  assert.equal((await at((await takeOff(await draw(flat('#ffffff'), ring('#1040c0')), key)).picture, 5, 5))[3], 0);
  assert.deepEqual(await takeOff(await draw(SQUARES, ring('#1040c0')), key), { picture: null, clear: false });
  // Whoever looks at it sees a white mark, and a dark one.
  assert.deepEqual((await at(await onPlain((await takeOff(await draw(flat('#ff00ff'), ring('#ffffff')), key)).picture), 5, 5)).slice(0, 3), [64, 64, 64]);
  assert.deepEqual((await at(await onPlain(bare), 5, 5)).slice(0, 3), [255, 255, 255]);
});

test('its edge has the colour of the subject and none of the one behind; a shadow is a shadow, and the inside is not touched', async () => {
  const key = keyFor('a ring');
  const soft = await sharp(await draw(flat('#ff00ff'), `<ellipse cx="200" cy="350" rx="130" ry="22" fill="#000" opacity=".4" filter="url(#b)"/><defs><filter id="b"><feGaussianBlur stdDeviation="8"/></filter></defs>${ring('#10b030')}<circle cx="200" cy="90" r="9" fill="#e855c8"/>`)).blur(0.8).png().toBuffer();
  const { picture, clear } = await takeOff(soft, key);
  assert.equal(clear, true);
  const { data, info } = await sharp(picture).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let [partial, tinted] = [0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const y = Math.floor(i / 4 / info.width);
    if (y > 320 || (y > 70 && y < 110) || data[i + 3] < 13 || data[i + 3] > 242) continue;
    partial += 1;
    if (Math.min(data[i], data[i + 2]) - data[i + 1] > 20) tinted += 1;
  }
  assert.ok(partial > 500, `${partial} points are half there`);
  assert.equal(tinted, 0, 'none of them has magenta');
  const [red, , blue, alpha] = await at(picture, 200, 350);
  assert.ok(red < 40 && blue < 40 && alpha > 60 && alpha < 140, 'what the shadow darkens, on whatever it is put');
  assert.deepEqual(await at(picture, 200, 90), [232, 85, 200, 255], 'a pink dot inside of it stays');
});

/** How far a picture is from the one that it had to be, seen on white and on black: the mean of the points where `which` says so. */
async function farFrom(truth, picture, which) {
  const [was, is] = await Promise.all([truth, picture].map((buffer) => sharp(buffer).ensureAlpha().raw().toBuffer()));
  let [sum, all] = [0, 0];
  for (let i = 0; i < was.length; i += 4) {
    if (!which(was[i + 3], (i / 4) % SIDE, Math.floor(i / 4 / SIDE))) continue;
    all += 1;
    sum += Math.max(...[0, 255].flatMap((behind) => [0, 1, 2].map((c) => Math.abs((was[i + c] * was[i + 3] + behind * (255 - was[i + 3])) - (is[i + c] * is[i + 3] + behind * (255 - is[i + 3]))) / 255)));
  }
  return sum / all;
}

test('hair of any colour has none of the one behind, a photo keeps its points up to the edge, and glass lets what is behind be seen', async () => {
  const key = keyFor('a cat');
  const soft = (buffer) => sharp(buffer).blur(0.8).png().toBuffer();
  const strands = Array.from({ length: 70 }, (_, one) => { const turn = (one / 70) * 2 * Math.PI; return `M${200 + 78 * Math.cos(turn)} ${200 + 78 * Math.sin(turn)} L${200 + 170 * Math.cos(turn + 0.2)} ${200 + 170 * Math.sin(turn + 0.2)}`; }).join(' ');
  for (const colour of ['#3b2314', '#e0b15e', '#c4622d']) {
    const head = `<circle cx="200" cy="200" r="80" fill="${colour}"/><path d="${strands}" stroke="${colour}" stroke-width="1.6"/>`;
    const { picture } = await takeOff(await soft(await draw(flat(key.hex), head)), key); // eslint-disable-line no-await-in-loop
    const far = await farFrom(await soft(await draw('', head)), picture, (alpha) => alpha > 60 && alpha < 250); // eslint-disable-line no-await-in-loop
    assert.ok(far < 14, `${colour}: ${far}`);
  }

  // Every point of a photo is another colour: that is not some of what is behind.
  let seed = 7;
  const some = (from, to) => { seed = (seed * 16807) % 2147483647; return from + (seed % (to - from)); };
  const grain = Buffer.from(Array.from({ length: SIDE * SIDE }, () => { const light = some(-22, 22); return [150 + light, 104 + light, 72 + light]; }).flat());
  const photo = await sharp(grain, { raw: { width: SIDE, height: SIDE, channels: 3 } }).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SIDE}" height="${SIDE}"><rect x="60" y="60" width="280" height="280"/></svg>`), blend: 'dest-in' }]).png().toBuffer();
  const { picture: cut } = await takeOff(await sharp(photo).flatten({ background: key.hex }).png().toBuffer(), key);
  assert.ok(await farFrom(photo, cut, () => true) < 0.5);

  const glass = (behind) => draw(behind, '<path d="M130 70 H270 L250 330 H150 Z" fill="#cfe4f2" fill-opacity=".4" stroke="#3c5870" stroke-width="10"/>');
  const { picture: cup, clear } = await takeOff(await glass(flat(key.hex)), key);
  assert.equal(clear, true); // it is inside of something
  assert.ok(await farFrom(await glass(''), cup, (alpha, x, y) => x > 170 && x < 230 && y > 100 && y < 300) < 16);
});

test('what a painter leaves of its background is known, and what could be taken off is', async () => {
  const key = keyFor('a ring');
  for (const [name, behind] of [
    ['a gradient', '<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#ff00ff"/><stop offset="1" stop-color="#4b0082"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/>'],
    ['a frame', `${flat('#ffffff')}<rect x="24" y="24" width="352" height="352" fill="#ff00ff"/>`],
  ]) {
    const { picture, clear } = await takeOff(await draw(behind, ring('#10b030')), key);
    assert.deepEqual([clear, (await at(picture, 5, 5))[3]], [false, 0], name);
  }
});

test('white letters on a navy mark are both seen by whoever looks at it', async () => {
  const mark = await draw('', '<rect x="60" y="60" width="280" height="280" fill="#14234b"/><rect x="100" y="180" width="200" height="40" fill="#fff"/><rect x="100" y="345" width="200" height="40" fill="#fff"/>');
  assert.deepEqual((await at(await onPlain(mark), 5, 5)).slice(0, 3), [154, 154, 154]);
});

/** Paints each of these in order, and somebody says that the ring is there. */
async function run(paintings, more = {}) {
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
  const words = [];
  const ask = whoSees({ list: 'MUST a ring\nMUST a transparent background', look: '1: YES\n2: YES\n- ponle una sombra' });
  const key = keyFor('a ring');
  const result = await paintUntilRight({
    paint: async (said) => { words.push(said); return { images: [{ b64: paintings[words.length - 1].toString('base64') }] }; },
    repair: () => { throw new Error('nothing is wrong in a part of it'); },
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

// A mark of the person: a navy ring, a glass that is half there, and nothing behind them.
const MARK = `${ring('#14234b')}<rect x="180" y="180" width="40" height="40" fill="#ffffff" opacity=".5"/>`;

test('a mark with nothing behind it is told from a photo, a rounded window and an empty picture', async () => {
  const photo = await sharp(await draw(flat('#778899'), ring('#14234b'))).jpeg().toBuffer();
  const rounded = await draw('', '<rect width="400" height="400" rx="40" fill="#ddd"/>');
  assert.deepEqual(await Promise.all([await draw('', MARK), photo, rounded, await draw('', '')].map(isCutOut)), [true, false, false, false]);
});

test('its change is painted on a colour, keeps nothing behind it, and what did not change is as it was', async () => {
  const original = await draw('', MARK);
  const canvas = await putOnKey({ imageBuffer: original, width: SIDE, height: SIDE }, 'ponle una estrella dorada');
  assert.deepEqual([canvas.key.name, (await at(canvas.imageBuffer, 5, 5)).slice(0, 3)], ['magenta', [255, 0, 255]]);
  // The painter adds a star to the one that it was given.
  const star = await sharp(canvas.imageBuffer).composite([{ input: await draw('', '<path d="M200 5l12 26h27l-22 17 8 27-25-16-25 16 8-27-22-17h27z" fill="#d4a017"/>') }]).png().toBuffer();
  const said = [];
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
  const ask = whoSees({ list: 'MUST a gold star over the ring\nMUST the background stays transparent', look: '1: YES\nBROKEN: the background is plain white instead of transparent' });
  const result = await paintUntilRight({
    paint: async (words) => { said.push(words); return { images: [{ b64: star.toString('base64') }] }; }, instruction: 'Add a gold star.', key: canvas.key,
    request: 'ponle una estrella', original, ask, timeLeft: () => 300_000,
  });
  const picture = Buffer.from(result.images[0].b64, 'base64');
  assert.deepEqual([said.length, result.left], [1, []], 'what is behind it is said by its pixels, not by who sees it on a plain colour');
  const [was, is] = await Promise.all([original, picture].map((buffer) => sharp(buffer).ensureAlpha().raw().toBuffer()));
  const below = 4 * SIDE * 80;
  assert.ok(was.subarray(below).equals(is.subarray(below)), 'every point under the star, the glass too');
  assert.deepEqual([(await at(picture, 200, 40)).slice(0, 4), (await at(picture, 5, 5))[3]], [[212, 160, 23, 255], 0]);
  const [look] = ask.asked.filter(({ kind }) => kind === 'look');
  assert.doesNotMatch(look.words, /stays transparent/);
  const [before, after] = await Promise.all(picturesIn(look.question).map((one) => at(one, 5, 5)));
  assert.ok(before.every((v, c) => Math.abs(v - after[c]) < 6), 'both are seen on the same colour');
});

test('something wrong in a part of it is put right over the colour, and it still has nothing behind it', async () => {
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
  const wrong = await draw(flat('#ff00ff'), `${ring('#14234b')}<circle cx="60" cy="60" r="20" fill="#ff8800"/>`);
  const looks = ['1: YES\nBROKEN: a stray orange dot [10,10,10,10] «hay un punto suelto»', '1: YES'];
  const ask = whoSees({ list: 'MUST a ring', look: () => looks.shift(), closer: '1: an orange dot is there. YES' });
  const repairs = [];
  const result = await paintUntilRight({
    paint: async () => ({ images: [{ b64: wrong.toString('base64') }] }), instruction: 'A ring.', request: 'un anillo sin fondo', ask, key: keyFor('a ring'), timeLeft: () => 300_000,
    repair: async (picture, part) => { repairs.push({ corner: await at(picture, 5, 5), ...part }); return { images: [{ b64: (await draw(flat('#ff00ff'), ring('#14234b'))).toString('base64') }] }; },
  });
  assert.deepEqual([repairs.length, repairs[0]?.corner], [1, [255, 0, 255, 255]], 'who puts it right sees it on its colour');
  assert.match(repairs[0].words, /a stray orange dot[^]*It stays exactly that color from edge to edge/);
  const picture = Buffer.from(result.images[0].b64, 'base64');
  assert.deepEqual([(await at(picture, 60, 60))[3], (await at(picture, 5, 5))[3], await at(picture, ...BAND)], [0, 0, [20, 35, 75, 255]]);
});

test('whoever words the change says whether it gets a background; the words do when nobody says it', async () => {
  const mark = await draw('', MARK);
  const asked = [];
  const read = (reply, pictures = [mark]) => writePictureInstruction({ ask: async (question) => { asked.push(question); return reply; }, request: 'ponlo en una taza', pictures });
  const words = 'The ring printed on a white ceramic mug on a wooden table, seen from the front, with soft light.';
  assert.deepEqual([(await read(`BACKGROUND\n${words}`)).behind, (await read(`BACKGROUND\n${words}`)).instruction], [true, words]);
  assert.equal((await read(words)).behind, false);
  assert.equal('behind' in await read(null), false);
  assert.match(asked[0].system, /The picture has nothing behind it: .*start with the line BACKGROUND\./);
  assert.ok((await at(picturesIn({ user: asked[0].user })[0], 5, 5))[0] < 252, 'its white glass can be seen');
  await read(words, [await draw(flat('#778899'), ring('#14234b'))]);
  assert.doesNotMatch(asked.at(-1).system, /BACKGROUND/, 'a photo has its own');

  for (const change of ['ahora en azul', 'más grande', 'ponle una estrella en la esquina', 'escribe «Café en la playa» abajo', 'en 3d', 'make it blue', 'más grande y deja el fondo como está']) assert.equal(getsBackground(change), false, change);
  for (const change of ['ponle un fondo azul', 'ponlo en una taza', 'muéstralo en la pared de mi local', 'put it on a t-shirt', 'con un paisaje atrás']) assert.equal(getsBackground(change), true, change);
  // Whoever sees it knows better, and the words are never ignored when they name one.
  assert.deepEqual([getsBackground('ponle una estrella en la copa', false), getsBackground('hazlo tarjeta', true), getsBackground('ponle un fondo azul', false)], [false, true, true]);
});

test('on another canvas there is nothing to paint around it', async () => {
  const mark = await draw('', MARK);
  const sizeOf = async (buffer) => { const { width, height } = await sharp(buffer).metadata(); return [width, height]; };
  const story = await withNewSides(mark, { width: 1080, height: 1920, exact: true });
  const wide = await withNewSides(mark, { width: 16, height: 9 });
  assert.deepEqual([await sizeOf(story), (await at(story, 5, 5))[3], (await at(story, 540, 960 - 297))[3]], [[1080, 1920], 0, 255]);
  assert.deepEqual([await sizeOf(wide), await at(wide, 200 + 155, 90)], [[711, 400], [20, 35, 75, 255]]);
});
