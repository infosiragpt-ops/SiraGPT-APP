'use strict';

// Luis, 2026-12-23: «el usuario nunca tuvo intención de pedir una imagen». The
// words alone cannot tell every case, so the model the person picked says what
// the message wants; the rule stays for what is obvious and as the way out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { judgePicture, readWord } = require('../src/services/media/picture-judge');

const json = JSON.stringify;
const FILES = [
  { id: 'exercise', originalName: 'ejercicio.png', mimeType: 'image/png', extractedText: 'Marca la\nalternativa correcta' },
  { id: 'report', originalName: 'informe.pdf', mimeType: 'application/pdf', extractedText: 'Ventas de marzo' },
  { id: 'stranger', originalName: 'ajena.png', mimeType: 'image/png', extractedText: '', userId: 'u2' },
];
const DREW = { role: 'ASSISTANT', content: '/uploads/images/a.png', files: json([{ type: 'image', url: '/uploads/images/a.png', fileId: 'poster', prompt: 'afiche de pollada' }]) };
const SENT = { role: 'USER', content: 'resuelve', files: json([{ id: 'exercise', type: 'image/png', name: 'ejercicio.png' }]) };

function turn(prompt, { messages = [], reply = 'TEXT', ...rest } = {}) {
  const asked = [];
  const prisma = {
    chat: { findFirst: async () => ({ id: 'c1' }) },
    message: { findMany: async () => messages.map((message) => ({ content: '', files: null, ...message })) },
    file: { findMany: async ({ where }) => FILES.filter((file) => where.id.in.includes(file.id) && (file.userId || 'u1') === where.userId) },
  };
  return judgePicture({ prisma, userId: 'u1', chatId: 'c1', prompt, ask: async (question) => { asked.push(question); return reply; }, ...rest })
    .then((verdict) => ({ verdict, asked: asked[0] || null }));
}

test('over a picture the model says whether to change it, draw, or answer', async () => {
  for (const [reply, kind] of [['EDIT', 'edit'], ['DRAW', 'draw'], ['BOTH', 'both'], ['ABOUT', 'about'], ['TEXT', 'words']]) {
    const { verdict, asked } = await turn('escribe feliz dia mama arriba', { messages: [DREW], reply });
    assert.deepEqual(verdict, { kind, pictureId: 'poster' });
    assert.match(asked.user, /Picture in view, in the last message: drawn by the assistant for «afiche de pollada»/);
    assert.match(asked.user, /<message>\nescribe feliz dia mama arriba\n<\/message>/);
  }
});

test('without a picture in view there is nothing to change or to answer about', async () => {
  const { asked } = await turn('hazme algo bonito para el cumpleaños de mi mama', { reply: 'DRAW' });
  assert.match(asked.user, /One word \(DRAW, BOTH, TEXT\):$/);
  assert.doesNotMatch(asked.system, /^(?:EDIT|ABOUT):/m);
});

test('a plain question over a picture can never be drawn', async () => {
  const { verdict, asked } = await turn('¿cuál es la respuesta correcta?', { messages: [SENT], reply: 'ABOUT' });
  assert.match(asked.user, /One word \(ABOUT, TEXT\):$/);
  assert.doesNotMatch(asked.system, /^DRAW:/m);
  assert.deepEqual(verdict, { kind: 'about', pictureId: 'exercise' });
  assert.equal((await turn('¿cuál es la respuesta correcta?', { messages: [SENT], reply: 'DRAW' })).verdict, null);
});

test('what is clear without a picture is not asked, and neither is a document', async () => {
  for (const prompt of ['¿cuál es la capital del Perú?', 'explícame la fotosíntesis', 'crea un excelente que pueda medir mis ingresos y gatos', 'haz una ppt del agua', 'gracias']) {
    const { verdict, asked } = await turn(prompt, { reply: 'DRAW' });
    assert.deepEqual([verdict, asked], [null, null], prompt);
  }
  assert.equal((await turn('resume el informe en word', { messages: [DREW], reply: 'EDIT' })).asked, null);
});

test('the picture is the one replied to, else the one attached, else the latest of the chat', async () => {
  const messages = [DREW, SENT];
  assert.equal((await turn('hazlo por mi', { messages, reply: 'ABOUT', repliedId: 'exercise' })).verdict.pictureId, 'exercise');
  const attached = await turn('hazlo por mi', { messages: [DREW], reply: 'ABOUT', attachedIds: ['exercise'] });
  assert.equal(attached.verdict.pictureId, 'exercise');
  assert.match(attached.asked.user, /sent with this message: sent by the person as «ejercicio\.png», with the text «Marca la alternativa correcta»/);
  assert.equal((await turn('hazlo por mi', { messages, reply: 'ABOUT' })).verdict.pictureId, 'poster');
  // A picture of another account is not shown to the model.
  assert.doesNotMatch((await turn('hazlo por mi', { messages, reply: 'ABOUT', attachedIds: ['stranger'] })).asked.user, /ajena/);
});

test('a document sent with the message is named, one that was already in the chat is not', async () => {
  const withReport = await turn('resúmelo', { messages: [DREW], attachedIds: ['report'] });
  assert.match(withReport.asked.user, /Files sent with the message: «informe\.pdf»/);
  assert.equal(withReport.verdict.kind, 'words');
  const known = [DREW, { role: 'USER', content: 'mira', files: json([{ id: 'report', type: 'application/pdf', name: 'informe.pdf' }]) }];
  assert.doesNotMatch((await turn('resúmelo', { messages: known, attachedIds: ['report'] })).asked.user, /Files sent with the message/);
});

test('when an answer is made again, its own question is not part of the conversation', async () => {
  const messages = [{ role: 'USER', content: 'ahora en   azul' }, DREW];
  const { verdict, asked } = await turn('ahora en azul', { messages, reply: 'EDIT' });
  assert.equal(verdict.pictureId, 'poster');
  assert.doesNotMatch(asked.user, /Person: ahora en azul/);
});

test('no answer, a sentence or two words leave the decision to the rule', async () => {
  for (const reply of [null, '', 'No estoy seguro', 'EDIT or DRAW', 'IMAGE']) {
    assert.equal((await turn('ahora en azul', { messages: [DREW], reply })).verdict, null, String(reply));
  }
  const all = ['DRAW', 'EDIT', 'BOTH', 'ABOUT', 'TEXT'];
  for (const [reply, word] of [['EDIT', 'EDIT'], ['edit.', 'EDIT'], ['**EDIT**', 'EDIT'], ['<think>DRAW? no</think>\nEDIT', 'EDIT'], ['The answer is EDIT.', 'EDIT'], ['please edit the text', null], ['<think>EDIT', null]]) {
    assert.equal(readWord(reply, all), word, reply);
  }
});
