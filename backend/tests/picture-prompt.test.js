'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { ART_DIRECTION, writePicturePrompts, flawInPicture } = require('../src/services/media/picture-prompt');

const words = (start, count = 60) => `${start} ${Array.from({ length: count }, (_, index) => `detail${index}`).join(' ')}.`;
const BURGER = words('Photorealistic close-up of a burger for a menu,');
const says = (reply) => {
  const questions = [];
  return { questions, ask: async (question) => { questions.push(question); return reply; } };
};

test('a few words become the art direction of a studio', async () => {
  const model = says(BURGER);
  assert.deepEqual(await writePicturePrompts({ ask: model.ask, request: 'una hamburguesa' }), { prompts: [BURGER], canvas: null });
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

test('three pictures are three ideas', async () => {
  const ideas = [words('Flat vector mark,'), words('Monogram,'), words('Badge,')];
  const { prompts } = await writePicturePrompts({ ask: says(`Option 1: ${ideas[0]}\n---\n${ideas[1]}\n---\n${ideas[2]}\n---\n${words('One too many,')}`).ask, request: '3 logos', count: 3 });
  assert.deepEqual(prompts, ideas);
});

test('without an answer that can be painted, the rules write it', async () => {
  for (const reply of [null, '', 'NO', 'Claro, aquí tienes el prompt.', '<think>the person wants a burger that looks fresh']) {
    assert.deepEqual(await writePicturePrompts({ ask: async () => reply, request: 'una hamburguesa' }), { prompts: [], canvas: null }, String(reply));
  }
});

test('the picture is looked at before it is delivered', async () => {
  const result = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#335577' } }).png().toBuffer();
  const model = says('NO: the word «Cafetería» is misspelled as «Cafetría».');
  assert.equal(await flawInPicture({ ask: model.ask, request: 'un afiche que diga Cafetería', result }), 'the word «Cafetería» is misspelled as «Cafetría».');
  assert.deepEqual(model.questions[0].user.map(({ type }) => type), ['text', 'image_url']);
  for (const reply of ['YES', 'NO', null, 'Not bad at all.']) assert.equal(await flawInPicture({ ask: async () => reply, request: 'x', result }), null, String(reply));
});
