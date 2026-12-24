'use strict';

// The pictures of a conversation: which ones a message is about, and the ones
// that the chat drew with its own tool, which live in the text of the answer.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readChat, picturesForTurn, drawnPictureFile } = require('../src/services/media/chat-pictures');

const json = JSON.stringify;
const photo = (id, name, extractedText = '') => ({ id, type: 'image/png', mimeType: 'image/png', name, extractedText });
const paper = { id: 'notes', type: 'application/pdf', mimeType: 'application/pdf', name: 'notas.pdf' };
const drawnLink = '¡Lista!\n\n![Un sol](/api/agent/artifact/abcdef123456?name=image_1a2b3c4d.png)';

const chatOf = (messages, { owner = 'u1' } = {}) => ({
  chat: { findFirst: async ({ where }) => (where.id === 'c1' && where.userId === owner ? { id: 'c1' } : null) },
  // Newest first, as the query asks for them.
  message: { findMany: async ({ take }) => messages.slice(0, take).map((message) => ({ content: '', files: null, ...message })) },
});
const ask = (messages, prompt, turn = {}) => picturesForTurn(chatOf(messages), { userId: 'u1', chatId: 'c1', prompt, ...turn });

const DREW_A_CAT = { role: 'ASSISTANT', content: '/uploads/images/gato.png', files: json([{ type: 'image', url: '/uploads/images/gato.png', fileId: 'cat', prompt: 'dibuja un gato' }]) };
const SENT_AN_EXERCISE = { role: 'USER', content: 'resuelve', files: json([photo('exercise', 'ejercicio.png', 'Marca la alternativa correcta')]) };
const MIXED = [DREW_A_CAT, { role: 'USER', content: 'dibuja un gato' }, { role: 'ASSISTANT', content: 'La respuesta es B' }, SENT_AN_EXERCISE];

test('the owner\'s sentence and other ways to say it reach the picture that the person sent', async () => {
  for (const prompt of [
    'de la imagen qie te di cual es la respuesta correcta?', 'marca la alternativa correcta de la foto que te mande',
    'explain the picture i sent', 'resuelve el ejercicio de la foto', 'rpta de la imagen que te envie',
  ]) assert.deepEqual(await ask(MIXED, prompt), ['exercise'], prompt);
  assert.deepEqual(await ask(MIXED, 'que color tiene el gato de la imagen que creaste?'), ['cat']);
  assert.deepEqual((await ask(MIXED, 'compara las dos imágenes')).sort(), ['cat', 'exercise']);
});

test('a message about something else takes no picture with it', async () => {
  for (const prompt of ['cuanto es 2+2', 'hazme un chiste', 'gracias', 'crea un afiche con la foto de un volcan']) {
    assert.deepEqual(await ask(MIXED, prompt), [], prompt);
  }
  // «qué significa el logo de adidas» is not about the cat.
  assert.deepEqual(await ask(MIXED, 'que significa el logo de adidas'), []);
});

test('the verdict of the picked model decides without the words', async () => {
  assert.deepEqual(await ask(MIXED, '¿y la 3?', { intent: 'about' }), ['cat']);
  assert.deepEqual(await ask([SENT_AN_EXERCISE], 'hazlo por mí', { intent: 'about' }), ['exercise']);
  assert.deepEqual(await ask(MIXED, 'resume la clase y haz una portada como esa', { intent: 'both' }), ['cat']);
  assert.deepEqual(await ask([SENT_AN_EXERCISE], 'dime un chiste', { intent: 'words' }), []);
  // Six messages later a picture is out of view, unless the words name it.
  const later = [...Array(6).fill({ role: 'USER', content: 'hola' }), SENT_AN_EXERCISE];
  assert.deepEqual(await ask(later, 'resuélvelo', { intent: 'about' }), []);
  assert.deepEqual(await ask(later, 'resuelve el ejercicio de la foto', { intent: 'about' }), ['exercise']);
});

test('the chat drew an exercise and the next question is about it', async () => {
  const drewAnExercise = { role: 'ASSISTANT', content: 'x', files: json([{ type: 'image', url: '/uploads/images/e.png', fileId: 'quiz', prompt: 'un ejercicio de fracciones' }]) };
  assert.deepEqual(await ask([drewAnExercise, SENT_AN_EXERCISE], '¿cuál es la respuesta correcta?'), ['quiz']);
});

test('a picture drawn by the chat\'s own tool is found in the link of the answer', async () => {
  const messages = [{ role: 'ASSISTANT', content: drawnLink }, { role: 'USER', content: 'dibuja un sol' }];
  assert.deepEqual(await ask(messages, 'que color tiene el sol de la imagen que creaste?'), ['artifact:abcdef123456']);
  const [answer] = await readChat(chatOf(messages), { userId: 'u1', chatId: 'c1' });
  assert.deepEqual(answer.pictures, [{ id: 'artifact:abcdef123456', drawn: true, figure: false, about: '', text: '' }]);
  assert.equal(answer.text, '¡Lista! Un sol');
});

test('a chart made with code can be asked about, but a change to it is not for the image model', async () => {
  const chart = { role: 'ASSISTANT', content: 'Ventas de marzo\n\n![Ventas](/api/agent/artifact/fedcba654321?name=ventas_marzo.png)' };
  assert.deepEqual(await ask([chart], 'explica la imagen'), ['artifact:fedcba654321']);
  assert.deepEqual(await ask([chart], 'cambia el color de las barras a rojo', { intent: 'edit' }), []);
  assert.deepEqual(await ask([chart, SENT_AN_EXERCISE], 'hazlo por mí', { intent: 'about' }), ['exercise']);
});

test('the documents of the chat travel with every message and do not hide the picture; new files do', async () => {
  const messages = [SENT_AN_EXERCISE, { role: 'USER', content: 'resume', files: json([paper]) }];
  assert.deepEqual(await ask(messages, 'cual es la respuesta de la foto', { sent: ['notes'] }), ['exercise']);
  assert.deepEqual(await ask(messages, 'cual es la respuesta de la foto', { sent: ['just-attached'] }), []);
  assert.deepEqual(await ask(messages, 'que dice', { sent: ['exercise'], intent: 'about' }), [], 'it was sent again: nothing to look up');
  // «Explica la imagen 3» after a newer document is about that document.
  assert.deepEqual(await ask([{ role: 'USER', files: json([paper]) }, SENT_AN_EXERCISE], 'explica la imagen 3'), []);
});

test('a document attached now and a photo of the chat are read together when the message needs both', async () => {
  const stored = { contract: { originalName: 'contrato.pdf', mimeType: 'application/pdf' }, other: { originalName: 'otra.png', mimeType: 'image/png' } };
  const prisma = { ...chatOf([SENT_AN_EXERCISE]), file: { findMany: async ({ where }) => (where.userId === 'u1' ? where.id.in.filter((id) => stored[id]).map((id) => stored[id]) : []) } };
  const say = (prompt, turn) => picturesForTurn(prisma, { userId: 'u1', chatId: 'c1', prompt, ...turn });
  assert.deepEqual(await say('¿el muro de la foto cumple este contrato?', { intent: 'about', sent: ['contract'] }), ['exercise']);
  assert.deepEqual(await say('compara este contrato con la foto que te mandé', { sent: ['contract'] }), ['exercise']);
  // «Explica la imagen 3» can be one of the new document, and another picture is the one it asks about.
  assert.deepEqual(await say('explica la imagen 3', { sent: ['contract'] }), []);
  assert.deepEqual(await say('resume este contrato', { intent: 'words', sent: ['contract'] }), []);
  assert.deepEqual(await say('¿qué dice?', { intent: 'about', sent: ['other'] }), []);
  assert.deepEqual(await say('¿qué dice?', { intent: 'about', sent: ['contract', 'other'] }), []);
  assert.deepEqual(await say('¿qué dice?', { intent: 'about', sent: ['artifact:abcdef123456'] }), []);
});

test('nothing is read from the chat of somebody else, or from a broken one', async () => {
  const turn = { userId: 'u1', chatId: 'c1', prompt: 'explica la foto', intent: 'about' };
  assert.deepEqual(await picturesForTurn(chatOf(MIXED, { owner: 'u2' }), turn), []);
  assert.deepEqual(await picturesForTurn({ chat: { findFirst: async () => { throw new Error('down'); } }, message: { findMany: async () => [] } }, turn), []);
  assert.deepEqual(await picturesForTurn(chatOf([{ role: 'USER', files: 'no es json' }]), turn), []);
  assert.deepEqual(await readChat(null, turn), []);
});

let directory;
const previous = process.env.AGENT_ARTIFACT_DIR;
before(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pictures-'));
  process.env.AGENT_ARTIFACT_DIR = directory;
  const save = (id, metadata) => {
    fs.writeFileSync(path.join(directory, `${id}-dibujo.png`), 'png');
    fs.writeFileSync(path.join(directory, `${id}.json`), json({ id, ownerUserId: 'u1', filename: 'dibujo uno.png', mime: 'image/png', storedRelPath: `${id}-dibujo.png`, ...metadata }));
  };
  save('aaaaaa111111', {});
  save('bbbbbb222222', { ownerUserId: 'u2' });
  save('cccccc333333', { mime: 'application/pdf', filename: 'informe.pdf' });
  save('dddddd444444', { deletedAt: '2026-12-24T00:00:00Z' });
});
after(() => {
  if (previous === undefined) delete process.env.AGENT_ARTIFACT_DIR; else process.env.AGENT_ARTIFACT_DIR = previous;
  fs.rmSync(directory, { recursive: true, force: true });
});

test('a drawn picture opens like an attachment, for its owner only', () => {
  const file = drawnPictureFile('artifact:aaaaaa111111', 'u1');
  assert.equal(file.path, path.join(directory, 'aaaaaa111111-dibujo.png'));
  assert.deepEqual([file.id, file.mimeType, file.attachmentKind, file.url], ['artifact:aaaaaa111111', 'image/png', 'image', '/api/agent/artifact/aaaaaa111111?name=dibujo%20uno.png']);
  for (const [id, user] of [
    ['artifact:bbbbbb222222', 'u1'], ['artifact:cccccc333333', 'u1'], ['artifact:dddddd444444', 'u1'],
    ['artifact:ffffff999999', 'u1'], ['artifact:../../etc/passwd', 'u1'], ['aaaaaa111111', 'u1'], ['artifact:aaaaaa111111', null],
  ]) assert.equal(drawnPictureFile(id, user), null, id);
});
