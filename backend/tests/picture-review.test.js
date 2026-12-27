'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { reviewPicture, betterPicture, wordsIn, usuallyNext } = require('../src/services/media/picture-review');

const picture = (width = 1600, height = 800, background = '#335577') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const review = async (reply, { request = 'una tarjeta de Navidad de una niña en bicicleta', ...more } = {}) => {
  let question;
  const said = await reviewPicture({ ask: async (asked) => { question = asked; return reply; }, request, result: await picture(500, 500), ...more });
  return { ...said, question };
};
const sizes = ({ user }) => Promise.all(user.filter(({ type }) => type === 'image_url')
  .map(async ({ image_url: { url } }) => { const { width, height } = await sharp(Buffer.from(url.split(',')[1], 'base64')).metadata(); return [width, height]; }));

test('a picture is looked at once: what is wrong in it, and what will be asked of it', async () => {
  const { wrong, next, question } = await review('NO: the word «Mañana» is cut off at the left.\n- «Quita el texto».\n- hazla para estado de WhatsApp\n- que la niña salude con la mano\n- y otra más');
  assert.equal(wrong, 'the word «Mañana» is cut off at the left.');
  assert.deepEqual(next, ['Quita el texto', 'Hazla para estado de WhatsApp', 'Que la niña salude con la mano']);
  assert.match(question.user[0].text, /<request>\nuna tarjeta de Navidad/);
  assert.deepEqual(await sizes(question), [[500, 500]]);
});

test('a change is compared with the picture that it changes', async () => {
  const { wrong, question } = await review('NO: the sneakers still look like the same photograph.', { request: 'en 3d', original: await picture() });
  assert.equal(wrong, 'the sneakers still look like the same photograph.');
  assert.match(question.system, /^The first image is a picture and the second/);
  assert.deepEqual(await sizes(question), [[1024, 512], [500, 500]]);
});

test('its colours are measured: who sees it has the last word, and with nobody only what cannot be anything else', async () => {
  const half = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#1F62D6"/><rect width="60" height="400" fill="#DC1F26"/><rect x="60" width="60" height="400" fill="#E3B48F"/></svg>')).png().toBuffer();
  const { takeColours } = require('../src/services/media/picture-colors');
  const { colours } = takeColours('COLOURS ONLY blue, white\nCOLOURS NOT red');
  const seen = await review('NO: the band is red and it has to be blue.', { result: half, colours });
  assert.equal(seen.wrong, 'the band is red and it has to be blue.');
  assert.match(seen.question.user[0].text, /They said which colours it may have: COLOURS ONLY blue, white; COLOURS NOT red\. These were measured in the result: blue \(70 %\), .*It has .*red \(15 %\).*, which should not be there/);
  assert.equal((await review('YES', { result: half, colours })).wrong, null, 'a red apple may be there');
  assert.doesNotMatch((await review('YES', { colours })).question.user[0].text, /should not be there/);

  const alone = (its) => reviewPicture({ ask: null, request: 'x', result: half, colours: its });
  assert.deepEqual(await alone(colours), { wrong: 'It has red (15 %), which must not be in it.', next: [] });
  assert.equal((await alone(takeColours('COLOURS NOT brown, orange').colours)).wrong, null, 'it may be skin');
  assert.equal((await alone(null)).wrong, null);
});

test('only a plain «no, this is wrong» asks for another picture', async () => {
  for (const reply of ['YES', 'Yes, the render is there.', 'NO', null, 'Not sure', 'Not bad at all.', 'Nothing is missing: it is a render.', '<think>NO: the hand is wrong</think>YES']) {
    assert.equal((await review(reply)).wrong, null, String(reply));
  }
});

test('a fault that can be put right on the same picture is told from one that cannot', async () => {
  const fixed = await review('FIX: the word «Mañana» lacks its tilde.\n- hazla de noche');
  assert.deepEqual([fixed.wrong, fixed.fix, fixed.next], ['the word «Mañana» lacks its tilde.', true, ['Hazla de noche']]);
  assert.equal((await review('NO: there are two girls.')).fix, false);
  assert.equal((await review('FIX')).wrong, null);
  assert.equal((await review('FIX: «Pollada» is misspelled.')).wrong, '«Pollada» is misspelled.', 'its first quote stays');
});

test('a large picture is also seen close up, and its words are read against the ones that were meant', async () => {
  const words = wordsIn('A poster. The title "Gran Pollada" at the top, «Sábado 3 pm» below, and “Gran Pollada” once. Call it «the supplied picture». A frame of "—".');
  assert.deepEqual(words, ['Gran Pollada', 'Sábado 3 pm']);
  const { question } = await review('YES', { result: await picture(2000, 1000), words });
  assert.deepEqual(await sizes(question), Array.from({ length: 5 }, () => [1024, 512]));
  assert.match(question.system, /The last four images are parts of that same picture/);
  assert.match(question.user[0].text, /meant for it: «Gran Pollada», «Sábado 3 pm»\./);
  // A change is compared whole with what it changes.
  const { question: change } = await review('YES', { result: await picture(2000, 1000), original: await picture(2000, 1000), words });
  assert.equal((await sizes(change)).length, 2);
  assert.doesNotMatch(change.user[0].text, /meant for it/);
});

test('of two pictures with faults, whoever sees them says which one goes; the second when nobody can', async () => {
  const pictures = [await picture(500, 500), await picture(600, 600)];
  for (const [reply, goes] of [['1', 0], ['Picture 1.', 0], ['2', 1], ['**2**', 1], ['12', 1], [null, 1], ['either', 1]]) {
    let question;
    assert.equal(await betterPicture({ ask: async (asked) => { question = asked; return reply; }, request: 'x', pictures }), goes, String(reply));
    assert.deepEqual(await sizes(question), [[500, 500], [600, 600]]);
  }
});

test('what is foreseen is an order that fits in a button', async () => {
  const long = '- hazla en un formato que se pueda imprimir en una hoja de tamaño grande para la pared';
  assert.deepEqual((await review(`YES\n\n1. **Ponle nieve**\n${long}\n• ponle nieve.\n• Ponle nieve\n- hazla de noche`)).next, ['Ponle nieve', 'Hazla de noche']);
  assert.deepEqual((await review('YES')).next, []);
});

test('a picture that nobody looked at gets what is usually asked of its kind', () => {
  assert.deepEqual(usuallyNext('un logo para mi cafetería'), ['Dámelo sin fondo', 'Muéstralo en una tarjeta de presentación', 'Prueba con otros colores']);
  assert.deepEqual(usuallyNext('a logo for my bakery')[0], 'Remove the background');
  // Not what the request already has.
  assert.deepEqual(usuallyNext('afiche de la pollada para historia de Instagram, en PDF'), ['Prueba con otros colores', 'Hazlo más llamativo']);
  // A change goes by what is changed.
  assert.deepEqual(usuallyNext('ahora en azul', { of: 'un logo para mi cafetería' })[0], 'Dámelo sin fondo');
  assert.deepEqual(usuallyNext('quítale el fondo', { cutOut: true })[0], 'Ponle un fondo blanco');
});
