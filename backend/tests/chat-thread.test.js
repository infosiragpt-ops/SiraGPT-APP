'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AGENT_ARTIFACT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-thread-'));
const { deliveriesOf, describe, deliveryNotes, answerWords, threadMessages, oneMessagePerTurn, leavesSomethingOpen, answersTheChat } = require('../src/services/chat-thread');
const { saveArtifact } = require('../src/services/agents/task-tools');
const { planCompaction, buildTranscript, extractiveSummary, estimateRowTokens } = require('../src/services/conversation-compactor');

const ME = { userId: 'owner', chatId: 'c1' };
const answer = (content, files) => ({ role: 'ASSISTANT', content, files: files ? JSON.stringify(files) : null });
const person = (content, files) => ({ role: 'USER', content, files: files ? JSON.stringify(files) : null });
const state = (artifacts, words = '') => `\`\`\`agent-task-state\n${JSON.stringify({ meta: { goal: 'x'.repeat(5000) }, steps: [], artifacts, done: true })}\n\`\`\`\n${words}`;

test('what an answer made is known, whoever made it and however it was stored', () => {
  const deck = { artifactId: 'abc123abc123', filename: 'Ventas.pptx', format: 'pptx' };
  assert.deepEqual(deliveriesOf(answer('Listo.', [{ type: 'doc', ...deck }])).map(describe), ['la presentación «Ventas.pptx»']);
  // A task keeps its files in its state, and the same one is told once.
  assert.deepEqual(deliveriesOf(answer(state([{ id: 'abc123abc123', filename: 'Ventas.pptx', format: 'pptx' }]), [{ type: 'doc', ...deck }])).length, 1);
  assert.deepEqual(deliveriesOf(answer('/uploads/images/gato.png', [{ type: 'image', url: '/uploads/images/gato.png', prompt: 'un gato' }])).map(describe), ['la imagen, para «un gato»']);
  assert.deepEqual(deliveriesOf(answer('Va.', [{ type: 'video', url: '/v.mp4', status: 'processing' }])), []);
  // «más lento» says nothing of a video: what it was asked to be does. «¿De qué trataba la canción?» is asked in the chat.
  assert.deepEqual(deliveriesOf(answer('Video terminado', [{ type: 'video', status: 'completed', filename: 'v.mp4', prompt: 'más lento', brief: 'Un gato que camina despacio' }])).map(describe), ['el video «v.mp4», para «Un gato que camina despacio»']);
  assert.deepEqual(deliveriesOf(answer(state([{ id: 'abc123abc124', filename: 'cancion.mp3', format: 'mp3', kind: 'music', brief: 'Una canción triste sobre el mar' }]))).map(describe), ['el audio «cancion.mp3», para «Una canción triste sobre el mar»']);
  assert.deepEqual(deliveriesOf(person('mira', [{ type: 'doc', ...deck }])), []);
});

test('an answer is its words: never the state of its task nor the address of a picture', () => {
  assert.equal(answerWords(answer(state([], 'La presentación está lista.'))), 'La presentación está lista.');
  assert.equal(answerWords(answer('![gato](/uploads/images/gato.png)')), '');
  assert.equal(answerWords(answer('/uploads/images/gato.png')), '');
});

test('the message after a document carries what it says now, for the model that reads the chat', async () => {
  const { id, filename } = saveArtifact({ base64: Buffer.from('La gestión administrativa planifica y controla.').toString('base64'), filename: 'notas.txt', mime: 'text/plain', ownerUserId: ME.userId, chatId: ME.chatId });
  const rows = [person('dame un archivo de la gestión administrativa'), answer('Listo.', [{ type: 'doc', artifactId: id, filename, format: 'txt' }]), person('¿qué dice?')];
  const [, note] = await deliveryNotes({ ...ME, messages: rows });
  assert.match(note, /Entregó:\n- el archivo «notas\.txt»\. Lo que dice:\nLa gestión administrativa planifica y controla\./);
  const thread = await threadMessages({ ...ME, messages: rows });
  assert.deepEqual(thread.map(({ role }) => role), ['user', 'assistant', 'user']);
  assert.match(thread[2].content, /planifica y controla[\s\S]*¿qué dice\?$/);
  // Nobody else reads it.
  const [, other] = await deliveryNotes({ userId: 'someone', chatId: 'c1', messages: rows });
  assert.doesNotMatch(other, /planifica y controla/);
});

test('what the person sent is told by name, and no speaker talks twice in a row', async () => {
  const thread = await threadMessages({ ...ME, messages: [person('resume esto', [{ id: 'f1', name: 'tesis.docx' }]), person('y hazlo corto'), answer('Resumen.')] });
  assert.deepEqual(thread, [{ role: 'user', content: 'resume esto\n\n[Envió: «tesis.docx»]\n\ny hazlo corto' }, { role: 'assistant', content: 'Resumen.' }]);
  assert.deepEqual(oneMessagePerTurn([{ role: 'user', content: 'a' }, { role: 'user', content: [{ type: 'image_url' }] }]), [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image_url' }] }]);
});

test('whether the person ever sent a file in the chat', async () => {
  const { sentFiles } = require('../src/services/chat-thread');
  const chat = (files) => ({ message: { findMany: async ({ where }) => (where.chat.userId === 'owner' && where.role === 'USER' ? files.map((list) => ({ files: list && JSON.stringify(list) })) : []) } });
  assert.equal(await sentFiles(chat([[], [{ id: 'f1', name: 'tesis.docx' }]]), ME), true);
  assert.equal(await sentFiles(chat([[], []]), ME), false);
  assert.equal(await sentFiles(chat([[{ id: 'f1', name: 'tesis.docx' }]]), { userId: 'someone', chatId: 'c1' }), false);
});

test('an answer that asks or offers leaves something open, and one that only tells does not', () => {
  for (const said of ['¿La hago en rosado?', 'Si quieres, te la paso a PDF.', 'También puedo agregar notas del orador.', 'Dime qué color prefieres.', 'Confírmame el título.', 'Let me know if you want another one.']) {
    assert.equal(leavesSomethingOpen(said), true, said);
  }
  for (const said of ['El atlas confirma el valor de 71.', 'Listo: preparé la presentación.', `¿Qué es? ${'Es un proceso largo. '.repeat(40)}`]) assert.equal(leavesSomethingOpen(said), false, said);
});

test('«sí» is an answer only when there was something to answer, in the chat of that person', async () => {
  const chat = (last) => ({ message: { findMany: async ({ where }) => (where.chat.userId === 'owner' ? [last] : []) } });
  const asks = (last, prompt, who = ME) => answersTheChat(chat(last), { ...who, prompt });
  assert.equal(await asks(answer('Listo. ¿La hago en rosado?'), 'sí'), true);
  assert.equal(await asks(answer('Listo. ¿La hago en rosado?'), 'no, gracias'), true);
  assert.equal(await asks(answer('Listo.'), 'sí'), false);
  assert.equal(await asks(answer('Listo. ¿La hago en rosado?'), 'hola'), false);
  assert.equal(await asks(answer('Listo. ¿La hago en rosado?'), 'sí', { userId: 'someone', chatId: 'c1' }), false);
});

test('a long chat keeps what was made, and the state of a task takes none of its room', () => {
  const made = answer(state([{ id: 'abc123abc123', filename: 'Ventas.pptx', format: 'pptx' }], 'Preparé la presentación.'));
  assert.ok(estimateRowTokens(made) < 200);
  const rows = Array.from({ length: 12 }, () => [person('sigue'), made]).flat();
  assert.equal(planCompaction({ model: 'gpt-6-luna', rows }).reason, 'fits');
  const transcript = buildTranscript(rows.slice(0, 2));
  assert.match(transcript, /Preparé la presentación\.\n {2}↳ entregó la presentación «Ventas\.pptx»/);
  assert.doesNotMatch(transcript, /agent-task-state|xxxx/);
  assert.match(extractiveSummary(rows), /## Archivos y entregables\n- la presentación «Ventas\.pptx»\n## Último estado\nPreparé la presentación\./);
});
