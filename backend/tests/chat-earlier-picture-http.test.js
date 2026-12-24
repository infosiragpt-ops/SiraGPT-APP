'use strict';

// Luis, 2026-12-23: after an exercise in a picture, «de la imagen qie te di
// cual es la respuesta correcta?» has to be answered from that picture. The
// real /api/ai/generate runs here; the model, the account and the database are
// local fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

test('a question about an earlier picture reaches the chosen model with that picture', async (t) => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test'; // a text-only model is lent eyes (the client is a stub)
  h.control.reply = async ({ send }) => { send('La respuesta correcta es B.'); return 'La respuesta correcta es B.'; };
  let count = 0;
  const ask = async (prompt, files) => {
    const res = await h.generate(turn(`picture-${count += 1}`, { prompt, webSearchMode: 'auto', ...(files ? { files } : {}) }));
    assert.equal(res.status, 200, await res.text());
    await res.text().catch(() => {});
    return h.generations.at(-1).files;
  };
  // Already read when it was uploaded, so no turn runs OCR.
  const picture = async (originalName, color, extractedText) => {
    const file = path.join(h.root, originalName);
    fs.writeFileSync(file, await sharp({ create: { width: 48, height: 32, channels: 3, background: color } }).png().toBuffer());
    return (await h.prisma.file.create({ data: { userId: 'owner', originalName, filename: originalName, mimeType: 'image/png', size: 150, path: file, extractedText, processingStage: 'ready', deletedAt: null } })).id;
  };
  const exercise = await picture('ejercicio.png', 'red', 'Marca la alternativa correcta: a) 4 b) 8 c) 16 d) ninguna de las anteriores');
  assert.deepEqual(await ask('resuelve', [exercise]), ['ejercicio.png']);

  // The chat then draws another picture, saved the way /generate-image does.
  const drawn = await picture('dibujo.png', 'blue', 'Un gato azul sentado frente a una ventana, sin texto en la escena');
  const row = (role, content, files) => h.db.rows.push({ id: `row-${count += 1}`, chatId: 'chat-1', role, content, files, metadata: {}, timestamp: new Date() });
  row('USER', 'dibuja un gato', null);
  row('ASSISTANT', '/uploads/images/gato.png', JSON.stringify([{ type: 'image', url: '/uploads/images/gato.png', fileId: drawn, prompt: 'dibuja un gato' }]));

  assert.deepEqual(await ask('de la imagen qie te di cual es la respuesta correcta?'), ['ejercicio.png']);
  assert.deepEqual(await ask('resuelve el ejercicio de la imagen'), ['ejercicio.png']);
  assert.deepEqual(await ask('que color tiene el gato de la imagen que creaste?'), ['dibujo.png']);
  assert.deepEqual(await ask('q dice la imgen'), ['dibujo.png']);
  assert.deepEqual((await ask('compara las dos imágenes')).sort(), ['dibujo.png', 'ejercicio.png']);
  // Any other message leaves both alone, and none is saved as an attachment of the question.
  assert.deepEqual(await ask('cuanto es 2+2'), []);
  assert.deepEqual(h.db.rows.filter((message) => message.role === 'USER' && message.files).map((message) => message.content), ['resuelve']);
});
