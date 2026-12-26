'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { ART_DIRECTION, writePicturePrompts } = require('../src/services/media/picture-prompt');

const words = (start, count = 60) => `${start} ${Array.from({ length: count }, (_, index) => `detail${index}`).join(' ')}.`;
const BURGER = words('Photorealistic close-up of a burger for a menu,');
const says = (reply) => {
  const questions = [];
  return { questions, ask: async (question) => { questions.push(question); return reply; } };
};

test('a few words become the art direction of a studio', async () => {
  const model = says(BURGER);
  assert.deepEqual(await writePicturePrompts({ ask: model.ask, request: 'una hamburguesa' }), { pieces: [{ name: '', text: BURGER, prompt: BURGER }], alike: false, canvas: null, colours: null });
  const [{ system, user, temperature, maxTokens }] = model.questions;
  assert.ok(system.includes(ART_DIRECTION));
  assert.match(system, /CANVAS 3:2/); // nobody named a format: the model picks it
  assert.equal(user, '<request>\nuna hamburguesa\n</request>');
  assert.ok(temperature > 0 && maxTokens >= 1500);
});

test('it reads the conversation, the document and the format', async () => {
  const model = says(BURGER);
  await writePicturePrompts({
    ask: model.ask, request: 'una portada para este informe', canvas: 'vertical 1:1.41 (A4)', note: 'It is printed.',
    before: [{ role: 'USER', text: 'mi empresa vende café' }, { role: 'ASSISTANT', text: 'x'.repeat(900) }],
    documents: [{ name: 'informe.docx', text: 'Ventas de café en Cusco '.repeat(400) }],
  });
  const [{ system, user }] = model.questions;
  assert.doesNotMatch(system, /CANVAS/);
  assert.match(user, /Person: mi empresa vende café\nAssistant: x{500}…/);
  assert.match(user, /«informe\.docx» that they sent says:\nVentas de café/);
  assert.match(user, /The canvas: vertical 1:1\.41 \(A4\)\. It is printed\./);
  assert.ok(user.length < 6000);

  const vector = says(BURGER);
  await writePicturePrompts({ ask: vector.ask, request: 'un logo en svg', note: 'It is delivered as a vector.' });
  assert.match(vector.questions[0].user, /^It is delivered as a vector\./);
});

test('the canvas that suits the picture, when nobody named one', async () => {
  const ask = async () => `CANVAS 1500x600\n${BURGER}`;
  assert.deepEqual((await writePicturePrompts({ ask, request: 'un banner para mi Twitch' })).canvas, { name: '', width: 1500, height: 600, exact: true });
  assert.equal((await writePicturePrompts({ ask, request: 'x', canvas: 'vertical 9:16' })).canvas, null, 'the one of the person wins');
});

test('it knows the colours of what the picture is made with, and says which ones it may have', async () => {
  const logo = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#fff"/><circle cx="200" cy="200" r="100" fill="#E4002B"/></svg>')).png().toBuffer();
  const model = says(`COLOURS ONLY #E4002B red, white\nCANVAS 4:5\n${BURGER}`);
  const { pieces, colours, canvas } = await writePicturePrompts({ ask: model.ask, request: 'un afiche solo con los colores de mi logo', material: [logo] });
  assert.match(model.questions[0].user[0].text, /The colours measured in it: white #FFFFFF \(80 %\), red #E4002B \(20 %\)\./);
  assert.deepEqual([pieces[0].text, canvas.height, colours.only[0]], [BURGER, 5, { family: 'red', hex: '#E4002B' }]);
});

test('three options are three ideas that share nothing', async () => {
  const model = says('OPTIONS:\n1. **Taza** | Flat vector mark of a cup in one line.\n2. «Monograma» | A serif C with a coffee bean.\n3) Insignia | A round seal with two beans.');
  const { pieces, alike } = await writePicturePrompts({ ask: model.ask, request: '3 logos', count: 3 });
  assert.equal(alike, false);
  assert.deepEqual(pieces.map(({ name, prompt }) => [name, prompt]), [
    ['Taza', 'Flat vector mark of a cup in one line.'], ['Monograma', 'A serif C with a coffee bean.'], ['Insignia', 'A round seal with two beans.'],
  ]);
  assert.match(model.questions[0].user, /They want 3 pictures\./);
});

test('the pictures of a set carry what all of them share', async () => {
  const signs = ['Aries', 'Tauro', 'Géminis'];
  const { pieces, alike, canvas } = await writePicturePrompts({
    ask: async () => `CANVAS 4:5\nSET: Gold line art on deep navy,\nthe sign centred.\n${signs.map((sign, index) => `${index + 1}. ${sign} | The symbol of ${sign} and its constellation, with the word "${sign}".`).join('\n')}`,
    request: 'los signos del zodiaco',
  });
  assert.deepEqual([alike, pieces.map(({ name }) => name), canvas.height], [true, signs, 5]);
  assert.equal(pieces[2].prompt, 'Gold line art on deep navy, the sign centred.\n\nThe symbol of Géminis and its constellation, with the word "Géminis".');
  assert.equal(pieces[2].text, 'The symbol of Géminis and its constellation, with the word "Géminis".');
});

test('it knows which pictures of the conversation are drawn already', async () => {
  const model = says(BURGER);
  await writePicturePrompts({ ask: model.ask, request: 'dibuja las que faltan', before: [
    { role: 'USER', text: 'los 12 signos', pictures: [{ drawn: false, about: 'foto.jpg' }] },
    { role: 'ASSISTANT', text: 'Salieron 2 de 12.', pictures: [{ drawn: true, about: 'Aries' }, { drawn: true, about: 'Tauro' }] },
  ] });
  assert.match(model.questions[0].user, /Person: los 12 signos\nAssistant: \[drew «Aries», «Tauro»\] Salieron 2 de 12\./);
});

test('without an answer that can be painted, the rules write it', async () => {
  for (const reply of [null, '', 'NO', 'Claro, aquí tienes el prompt.', '<think>the person wants a burger that looks fresh']) {
    assert.deepEqual(await writePicturePrompts({ ask: async () => reply, request: 'una hamburguesa' }), { pieces: [], alike: false, canvas: null, colours: null }, String(reply));
  }
});
