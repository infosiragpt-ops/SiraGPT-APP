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
  assert.doesNotMatch(h.generations.at(-1).context, /measured in their pixels/);
  assert.deepEqual(await ask('que color tiene el gato de la imagen que creaste?'), ['dibujo.png']);
  assert.match(h.generations.at(-1).context, /measured in their pixels[^:]*: «dibujo\.png»: blue #0000FF \(100 %\)\. An answer about the colours/);
  assert.deepEqual(await ask('q dice la imgen'), ['dibujo.png']);
  assert.deepEqual((await ask('compara las dos imágenes')).sort(), ['dibujo.png', 'ejercicio.png']);
  // Any other message leaves both alone, and none is saved as an attachment of the question.
  assert.deepEqual(await ask('cuanto es 2+2'), []);
  assert.deepEqual(h.db.rows.filter((message) => message.role === 'USER' && message.files).map((message) => message.content), ['resuelve']);
});

// The model the person picked says what an unclear message wants. Its verdict
// travels with the message, so «hazlo por mí» is answered from the exercise.
test('the verdict of the chosen model brings the picture, or leaves it', async (t) => {
  const asked = [];
  let verdict = 'ABOUT';
  const h = await generateHttpApp(() => {}, {
    completion: async (request) => { asked.push(request); return { choices: [{ message: { content: verdict }, finish_reason: 'stop' }] }; },
  });
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test';
  h.control.reply = async ({ send }) => { send('Listo.'); return 'Listo.'; };
  let count = 0;
  const say = async (prompt, fields = {}) => {
    const before = h.generations.length;
    const res = await h.generate(turn(`verdict-${count += 1}`, { prompt, webSearchMode: 'auto', ...fields }));
    assert.equal(res.status, 200, await res.text());
    await res.text().catch(() => {});
    return h.generations[before] || { files: [] };
  };
  const picture = async (originalName, extractedText, userId = 'owner') => {
    const file = path.join(h.root, originalName);
    fs.writeFileSync(file, await sharp({ create: { width: 48, height: 32, channels: 3, background: 'red' } }).png().toBuffer());
    return (await h.prisma.file.create({ data: { userId, originalName, filename: originalName, mimeType: 'image/png', size: 150, path: file, extractedText, processingStage: 'ready', deletedAt: null } })).id;
  };
  const intent = async (body) => {
    const res = await h.api('/api/ai/intent/picture', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: 'chat-1', provider: 'DeepSeek', model: 'deepseek-v4-flash', ...body }) });
    return [res.status, await res.json()];
  };
  // Back to the exercise and its answer: six messages later a picture is out of view.
  const rewind = () => { while (h.db.rows.length > 2) h.db.rows.pop(); };
  const exercise = await picture('ejercicio.png', 'Marca la alternativa correcta: a) 4 b) 8 c) 16 d) ninguna de las anteriores');
  await say('resuelve', { files: [exercise] });
  assert.deepEqual(h.db.rows.map(({ role }) => role), ['USER', 'ASSISTANT']);

  assert.deepEqual((await say('hazlo por mi', { pictureIntent: 'about' })).files, ['ejercicio.png']);
  asked.length = 0;
  assert.deepEqual((await say('explica la foto', { pictureIntent: 'words' })).files, []);
  assert.doesNotMatch(JSON.stringify(asked), /image_url/, 'nor does the picture reach the loop');
  // The picture is recovered for the answer, never saved with the question.
  assert.deepEqual(h.db.rows.filter((message) => message.role === 'USER' && message.files).map((message) => message.content), ['resuelve']);
  // The history says that it was sent, not that it is attached there. This model has no eyes: it is told what it shows.
  assert.match((await say('hazlo por mi', { pictureIntent: 'about' })).context, /Imagen enviada «ejercicio\.png»: lo que se ve en ella va con el último mensaje/);
  assert.match((await say('dime un chiste')).context, /Imagen enviada «ejercicio\.png»: aquí solo queda su nombre/);

  assert.deepEqual(await intent({ prompt: 'hazlo por mi' }), [200, { kind: null, pictureId: null }], 'out of view');
  rewind();
  asked.length = 0;
  assert.deepEqual(await intent({ prompt: 'hazlo por mi' }), [200, { kind: 'about', pictureId: exercise }]);
  assert.equal(asked[0].model, 'deepseek-v4-flash', 'the model of the conversation decides, no other');
  assert.match(JSON.stringify(asked[0].messages), /sent by the person as «ejercicio\.png», with the text «Marca la alternativa correcta/);
  verdict = 'EDIT';
  assert.deepEqual(await intent({ prompt: 'ponle la respuesta correcta' }), [200, { kind: 'edit', pictureId: exercise }]);
  // Nothing to decide, no model to ask, or a question that cannot be drawn.
  asked.length = 0;
  assert.deepEqual(await intent({ prompt: '¿cuál es la capital del Perú?', chatId: 'chat-2' }), [200, { kind: null, pictureId: null }]);
  assert.deepEqual(await intent({ prompt: 'hazlo por mi', provider: 'OpenAI', model: 'gpt-6-luna' }), [200, { kind: null, pictureId: null }]);
  assert.equal(asked.length, 0);
  assert.deepEqual(await intent({ prompt: '¿cuál es la respuesta correcta?' }), [200, { kind: null, pictureId: null }]);
  assert.equal((await intent({ prompt: '  ' }))[0], 400);
  // The picture of another account is neither described nor returned.
  asked.length = 0;
  const foreign = await picture('ajena.png', 'secreto', 'somebody');
  const [, answer] = await intent({ prompt: 'hazlo por mi', repliedId: foreign, attachedIds: [foreign] });
  assert.notEqual(answer.pictureId, foreign);
  assert.doesNotMatch(JSON.stringify(asked), /ajena|secreto/);

  // «Regenerar» does not pass through the composer: the route asks by itself.
  verdict = 'ABOUT';
  asked.length = 0;
  rewind();
  h.db.rows.push({ id: 'again', chatId: 'chat-1', role: 'USER', content: 'hazlo por mi', files: null, metadata: {}, timestamp: new Date() });
  assert.deepEqual((await say('hazlo por mi', { regenerate: true })).files, ['ejercicio.png']);
  const judged = () => asked.filter((request) => /<message>/.test(JSON.stringify(request.messages))).length;
  assert.equal(judged(), 1);
  // Nor does a message queued in a chat that nobody has open.
  rewind();
  assert.deepEqual((await say('hazlo por mi', { pictureIntent: 'ask' })).files, ['ejercicio.png']);
  assert.equal(judged(), 2);
  rewind();
  assert.deepEqual((await say('hazlo por mi')).files, [], 'any other turn is not asked again');
  assert.equal(judged(), 2);
});

// A message that waited in a chat nobody has open is read and answered here.
test('to go back to an earlier picture shows it with the answer, and the next message is about it', async (t) => {
  let verdict = 'AGAIN 2';
  const h = await generateHttpApp(() => {}, { completion: async () => ({ choices: [{ message: { content: verdict }, finish_reason: 'stop' }] }) });
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test';
  h.control.reply = async ({ send }) => { send('Aquí está de nuevo.'); return 'Aquí está de nuevo.'; };
  const say = async (prompt, id) => {
    const res = await h.generate(turn(id, { prompt, pictureIntent: 'ask', webSearchMode: 'auto' }));
    assert.equal(res.status, 200);
    const frames = (await res.text()).split('\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)));
    return { shown: frames.find(({ type }) => type === 'answer_pictures')?.files, seen: h.generations.at(-1).files };
  };
  const ids = [];
  for (const [index, name] of ['rojo.png', 'azul.png'].entries()) {
    const file = path.join(h.root, name);
    fs.writeFileSync(file, await sharp({ create: { width: 48, height: 32, channels: 3, background: 'red' } }).png().toBuffer());
    const { id } = await h.prisma.file.create({ data: { userId: 'owner', originalName: name, filename: name, mimeType: 'image/png', size: 150, path: file, extractedText: '', processingStage: 'ready', deletedAt: null } });
    ids.push(id);
    for (const [role, files] of [['USER', null], ['ASSISTANT', JSON.stringify([{ type: 'image', url: `/uploads/images/${name}`, fileId: id, prompt: `un gato ${name}` }])]]) {
      h.db.rows.push({ id: `row-${index}-${role}`, chatId: 'chat-1', role, content: role === 'USER' ? 'dibuja' : `/uploads/images/${name}`, files, metadata: {}, timestamp: new Date() });
    }
  }
  const { shown } = await say('vuelve a la primera', 'again-1');
  assert.deepEqual(shown.map(({ fileId, width, prompt }) => [fileId, width, prompt]), [[ids[0], 48, 'un gato rojo.png']]);
  assert.deepEqual(JSON.parse(h.db.rows.at(-1).files).map(({ fileId }) => fileId), [ids[0]]);
  verdict = 'ABOUT';
  assert.deepEqual((await say('¿qué color tiene?', 'again-2')).seen, ['rojo.png']);
});

test('a picture drawn inside an answer is seen again when the next message is about it', async (t) => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test';
  const directory = path.join(h.root, 'drawn');
  const previous = process.env.AGENT_ARTIFACT_DIR;
  process.env.AGENT_ARTIFACT_DIR = directory;
  t.after(() => { if (previous === undefined) delete process.env.AGENT_ARTIFACT_DIR; else process.env.AGENT_ARTIFACT_DIR = previous; });
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'abcdef123456-sol.png'), await sharp({ create: { width: 48, height: 32, channels: 3, background: 'orange' } }).png().toBuffer());
  fs.writeFileSync(path.join(directory, 'abcdef123456.json'), JSON.stringify({ id: 'abcdef123456', ownerUserId: 'owner', filename: 'sol.png', mime: 'image/png', storedRelPath: 'abcdef123456-sol.png' }));
  h.control.reply = async ({ send }) => { send('Naranja.'); return 'Naranja.'; };
  const row = (role, content) => h.db.rows.push({ id: `drawn-${h.db.rows.length}`, chatId: 'chat-1', role, content, files: null, metadata: {}, timestamp: new Date() });
  row('USER', 'crea un cuento sobre el sol y dibújalo');
  row('ASSISTANT', 'Había una vez un sol.\n\n![Un sol](/api/agent/artifact/abcdef123456?name=sol.png)');
  const res = await h.generate(turn('drawn', { prompt: '¿de qué color es el sol de la imagen que creaste?', webSearchMode: 'auto' }));
  assert.equal(res.status, 200, await res.text());
  await res.text().catch(() => {});
  assert.deepEqual(h.generations.at(-1).files, ['sol.png']);
  assert.equal(h.db.rows.some((message) => message.role === 'USER' && message.files), false);
});

test('a question that needs the photo and a long document of the chat gets both', async (t) => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test';
  h.control.reply = async ({ send }) => { send('No cumple.'); return 'No cumple.'; };
  const add = async (originalName, mimeType, extractedText, bytes) => {
    const file = path.join(h.root, originalName);
    fs.writeFileSync(file, bytes);
    return (await h.prisma.file.create({ data: { userId: 'owner', originalName, filename: originalName, mimeType, size: bytes.length, path: file, extractedText, processingStage: 'ready', deletedAt: null } })).id;
  };
  const parts = Array.from({ length: 1200 }, (_, i) => `Apartado ${i + 1}. Descripción general de los trabajos previos, el cronograma de la obra y las partidas del presupuesto número ${i + 1}.`);
  parts.splice(700, 0, 'CLÁUSULA 77. Color del muro: el muro exterior debe ser VERDE y medir tres metros de alto.');
  const text = parts.join('\n');
  const report = await add('informe.txt', 'text/plain', text, Buffer.from(text));
  const photo = await add('muro.png', 'image/png', 'muro rojo', await sharp({ create: { width: 48, height: 32, channels: 3, background: 'red' } }).png().toBuffer());
  let count = 0;
  const say = async (prompt, fields) => {
    const res = await h.generate(turn(`both-${count += 1}`, { prompt, webSearchMode: 'auto', ...fields }));
    assert.equal(res.status, 200, await res.text());
    await res.text().catch(() => {});
    return h.generations.at(-1);
  };
  await say('mira la foto del muro', { files: [photo] });
  const answered = await say('¿el muro de la foto cumple con la cláusula 77 del informe sobre el color del muro?', { files: [report], pictureIntent: 'about' });
  assert.deepEqual([...answered.files].sort(), ['informe.txt', 'muro.png']);
  assert.match(answered.context, /debe ser VERDE/);
});

// Luis, 2026-12-24: beside a poster, «agrega la web www.mitienda.com abajo» was
// refused with «La programación no está habilitada para esta cuenta».
test('words of programming about a picture are answered, never refused', async (t) => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.CODEX_AGENT_V2 = '1';
  h.control.reply = async ({ send }) => { send('Se lee bien.'); return 'Se lee bien.'; };
  let count = 0;
  const say = async (prompt, fields = {}) => {
    const res = await h.generate(turn(`code-${count += 1}`, { prompt, webSearchMode: 'auto', workspaceMode: undefined, ...fields }));
    const text = await res.text();
    return res.status === 200 ? 'answered' : JSON.parse(text).error;
  };
  const file = path.join(h.root, 'afiche.png');
  fs.writeFileSync(file, await sharp({ create: { width: 48, height: 32, channels: 3, background: 'red' } }).png().toBuffer());
  const poster = (await h.prisma.file.create({ data: { userId: 'owner', originalName: 'afiche.png', filename: 'afiche.png', mimeType: 'image/png', size: 150, path: file, extractedText: 'TIENDA ROSITA', processingStage: 'ready', deletedAt: null } })).id;
  const chat = (...rows) => { h.db.rows.splice(0, h.db.rows.length, ...rows.map(([role, content, files], index) => ({ id: `r${count}-${index}`, chatId: 'chat-1', role, content, files: files || null, metadata: {}, timestamp: new Date(Date.now() - 1000 * (rows.length - index)) }))); };
  const drawn = () => chat(['USER', 'dibuja un afiche'], ['ASSISTANT', '/uploads/images/afiche.png', JSON.stringify([{ type: 'image', url: '/uploads/images/afiche.png', fileId: poster, prompt: 'dibuja un afiche' }])]);

  for (const prompt of ['revisa si la web de abajo se lee bien', 'cambia el nombre de la app', 'agrega el logo de github']) {
    drawn();
    assert.equal(await say(prompt, { pictureIntent: 'about' }), 'answered', prompt);
    drawn(); // no verdict: an older tab, or a model that did not answer
    assert.equal(await say(prompt, { codingWorkspace: true }), 'answered', prompt);
    chat(['USER', 'hola'], ['ASSISTANT', 'Hola.']);
    assert.equal(await say(prompt, { files: [poster] }), 'answered', `${prompt}, with the picture attached`);
  }
  // Without a project nothing is refused: the chat answers, also an account that may not program.
  chat(['USER', 'hola'], ['ASSISTANT', 'Hola.']);
  assert.equal(await say('cambia el nombre de la app'), 'answered');
  drawn();
  assert.equal(await say('cambia el nombre de la app', { pictureIntent: 'words' }), 'answered');
  // With Coding open, it says why it does not program.
  assert.equal(await say('crea una pagina web para mi tienda', { workspaceMode: 'coding' }), 'coding_forbidden');
});
