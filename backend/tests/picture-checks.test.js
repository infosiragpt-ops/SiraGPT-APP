'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { writeChecks, readChecks, inWords } = require('../src/services/media/picture-checks');

const brief = (checks) => checks.map(({ kind, text, count, what, called }) => (kind === 'count' ? `count ${count} ${what} «${called}»` : `${kind} ${text}`));

test('the list is read in the ways in which a model writes it', () => {
  const both = ['words Mistura 2027', 'words Del 5 al 12 de setiembre'];
  for (const [reply, expected] of [
    ['MUST a poster of a food fair in Lima\nWORDS "Mistura 2027"\nCOUNT 3 llamas «llamas»\nNEVER people', ['must a poster of a food fair in Lima', 'words Mistura 2027', 'count 3 llamas «llamas»', 'never people']],
    ['- **MUST** a brown dog\n* **WORDS:** «Mistura 2027»\n1. COUNT: 3 llamas\n2) NEVER people', ['must a brown dog', 'words Mistura 2027', 'count 3 llamas «llamas»', 'never people']],
    ['MUST:\n- a brown dog\n- a boy with a kite\nWORDS:\n- "Mistura 2027"\nNEVER:\n- people', ['must a brown dog', 'must a boy with a kite', 'words Mistura 2027', 'never people']],
    ['WORDS "Mistura 2027" and "Del 5 al 12 de setiembre"', both],
    ['WORDS "Mistura 2027" at the top in white letters', ['words Mistura 2027']],
    ['WORDS L\'Oréal', ["words L'Oréal"]],
    ['WORDS "新年快乐"\nWORDS "С Новым годом"\nWORDS "عيد مبارك"\nWORDS "Nada"\nMUST красная дверь', ['words 新年快乐', 'words С Новым годом', 'words عيد مبارك', 'words Nada', 'must красная дверь']],
    ['COUNT 3: llamas «llamas»', ['count 3 llamas «llamas»']],
    ['COUNT 3 llamas «llamas» in the front', ['count 3 llamas «llamas»']],
    ['MUST the hat of [2] is on the cat of [1]', ['must the hat is on the cat']],
    ['Here is the list:\nMUST a cat\nMUST a cat\nI hope it helps.', ['must a cat']],
    ['<think>MUST a dog</think>MUST a cat', ['must a cat']],
  ]) assert.deepEqual(brief(readChecks(reply)), expected, reply);
});

test('nothing that the list does not say has to be in the picture', () => {
  // Each of these would write words in a picture that nobody asked for.
  assert.deepEqual(brief(readChecks('WORDS\nMUST a brown dog')), ['must a brown dog']);
  assert.deepEqual(brief(readChecks('MUST a brown dog\nWORDS: none\nWORDS "none"\nNEVER: none\nNEVER nada.\nCOUNT: none')), ['must a brown dog']);
  for (const reply of ['COUNT 40 people «personas»', 'COUNT three llamas', 'YES', 'I cannot help with that.', '', null]) assert.deepEqual(readChecks(reply), [], String(reply));
});

test('when nobody writes it, what they gave to be written is looked at all the same', async () => {
  const alone = async (request, more) => brief(await writeChecks({ ask: async () => null, request, ...more }));
  assert.deepEqual(await alone('un logo que diga «Café Aurora»'), ['words Café Aurora']);
  for (const request of ['dibuja a mi perro "Luna" en la playa', 'un gato con el estilo de «Studio Ghibli»', 'una portada para el libro «Cien años de soledad», sin texto']) {
    assert.deepEqual(await alone(request), [], request);
  }
  // Also when it could not even be asked: a list that fails never ends the picture.
  for (const ask of [async () => { throw new Error('late'); }, () => { throw new Error('no connection'); }, null]) {
    assert.deepEqual(brief(await writeChecks({ ask, request: 'un letrero que diga "Abierto"' })), ['words Abierto']);
  }
  assert.deepEqual(await writeChecks({ ask: async () => 'MUST a hat', request: 'ponle un gorro', original: Buffer.from('not a picture') }), []);
});

test('an artist that is named is not on the list: whoever paints does not get the name either', async () => {
  let question;
  await writeChecks({ ask: async (asked) => { question = asked; return null; }, request: 'un retrato al estilo de Frida Kahlo', piece: 'a portrait in the style of Frida Kahlo', description: 'A portrait in the style of Frida Kahlo.' });
  assert.match(question.user, /<request>/);
  assert.doesNotMatch(question.user, /Kahlo/);
});

test('the texts that go in it stay as they are, and how many come or go is not how many there are in the end', async () => {
  let question;
  const ask = async (asked) => { question = asked; return 'MUST two more balloons\nCOUNT 2 balloons «globos»'; };
  await writeChecks({ ask, request: 'una carta que diga Ceviche al estilo de Doña Rosa', description: 'A menu that reads "Ceviche al estilo de Doña Rosa".' });
  assert.equal(question.user.match(/Ceviche al estilo de Doña Rosa/g).length, 2);
  const original = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#335577' } }).png().toBuffer();
  const kinds = async (request, more = { original }) => (await writeChecks({ ask, request, ...more })).map(({ kind }) => kind).join(' ');
  // With the three that it had, there are five.
  for (const request of ['agrega 2 globos', 'ponle 2 globos más', 'quita 2 globos', 'add 2 balloons', 'dos globos rojos más']) assert.equal(await kinds(request), 'must', request); // eslint-disable-line no-await-in-loop
  for (const request of ['hazla más grande y con 2 globos', 'que tenga 2 globos']) assert.equal(await kinds(request), 'must count', request); // eslint-disable-line no-await-in-loop
  assert.match(question.system, /how many there are of something in the end, with the ones that the picture already has/);
  assert.equal(await kinds('un parque con 2 globos y otros juegos', {}), 'must count', 'a new one has none before');
});

test('whoever writes the list knows the request, this one of several and the picture that changes, and no more', async () => {
  let question;
  const ask = async (asked) => { question = asked; return 'MUST the ram of Aries'; };
  await writeChecks({ ask, request: 'los 12 signos', piece: 'Aries: a golden ram', description: 'A golden ram in flat gouache.' });
  assert.match(question.user, /The description that the image model follows:\nA golden ram in flat gouache\.[\s\S]*The list is only for one of the things that they asked for: Aries: a golden ram[\s\S]*<request>\nlos 12 signos\n<\/request>/);
  assert.match(question.system, /is painting it/);
  assert.equal(question.rests, 'review', 'a list that is late does not silence the questions of the messages');
  const original = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#335577' } }).png().toBuffer();
  await writeChecks({ ask, request: 'ponle un gorro', original, whole: false });
  assert.deepEqual(question.user.map(({ type }) => type), ['text', 'image_url']);
  assert.match(question.system, /only the ones that the change writes or corrects/);
});

test('each point is said so that it can be told by itself', () => {
  const [must, count, words, never] = readChecks('MUST a red door\nCOUNT 3 llamas «llamas»\nWORDS "Hola"\nNEVER people').map(inWords);
  assert.deepEqual([must, count, words, never], ['a red door', 'llamas: 3, no more and no fewer', 'the words «Hola» are written in it and can be read', 'there is none of this in it: people']);
});
