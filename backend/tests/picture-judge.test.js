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
  assert.match(attached.asked.user, /sent with this message:\n1\) sent by the person as «ejercicio\.png», with the text «Marca la alternativa correcta»/);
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

const CHART = { role: 'ASSISTANT', content: '**Ventas**', files: json([{ type: 'viz', format: 'mermaid', title: 'Ventas por mes', code: 'graph TD' }]) };

test('beside a chart the model says whether to change it, make another, or answer', async () => {
  for (const [reply, kind] of [['CHANGE', 'change'], ['ANOTHER', 'another'], ['DRAW', 'draw'], ['TEXT', 'words']]) {
    const { verdict, asked } = await turn('cámbiale el color a rojo', { messages: [CHART], reply });
    assert.deepEqual(verdict, { kind, pictureId: null, piece: 'viz' });
    assert.match(asked.user, /In view, in the last message: a chart or diagram «Ventas por mes», made by the assistant/);
    assert.match(asked.user, /Assistant: \[a chart or diagram «Ventas por mes»\]/);
    assert.match(asked.user, /One word \(CHANGE, ANOTHER, DRAW, BOTH, TEXT\):$/);
    // The two rules never say opposite things about a chart.
    assert.match(asked.system, /floor plan are not pictures either: they are CHANGE or ANOTHER\./);
  }
  assert.equal((await turn('cámbiale el color a rojo', { messages: [CHART], reply: 'EDIT' })).verdict, null);
  // A question is never an order to draw.
  const question = await turn('¿qué mes vendió más?', { messages: [CHART], reply: 'TEXT' });
  assert.match(question.asked.user, /One word \(CHANGE, ANOTHER, TEXT\):$/);
  assert.equal((await turn('gracias', { messages: [CHART] })).asked, null);
});

test('the newest of the two is in view: the picture or the chart', async () => {
  assert.equal((await turn('ahora en azul', { messages: [DREW, CHART], reply: 'EDIT' })).verdict.pictureId, 'poster');
  assert.equal((await turn('ahora en azul', { messages: [CHART, DREW], reply: 'CHANGE' })).verdict.piece, 'viz');
  // A picture attached, or replied to, is what the message is about; so is a new document.
  assert.doesNotMatch((await turn('ahora en azul', { messages: [CHART], attachedIds: ['exercise'] })).asked.user, /CHANGE/);
  assert.doesNotMatch((await turn('ahora en azul', { messages: [CHART, DREW], repliedId: 'poster' })).asked.user, /CHANGE/);
  assert.equal((await turn('ahora con estos', { messages: [CHART], attachedIds: ['report'], reply: 'CHANGE' })).verdict, null);
});

// «gracias» after a video was one more video, and it was paid for.
test('with the video tool on, the model says whether the words ask for a video, a picture or neither', async () => {
  const CLIP = { role: 'ASSISTANT', content: 'Video terminado: «un perro corriendo»', files: json([{ type: 'video', status: 'completed', prompt: 'un perro corriendo' }]) };
  for (const [prompt, reply, kind] of [['más lento', 'MAKE', 'make'], ['una portada para el video', 'DRAW', 'draw'], ['¿qué raza es?', 'TEXT', 'words']]) {
    const { verdict, asked } = await turn(prompt, { messages: [CLIP, DREW], reply, tool: 'video' });
    assert.deepEqual(verdict, { kind, pictureId: null });
    assert.match(asked.user, /Assistant: .*Video terminado: «un perro corriendo»/);
    assert.match(asked.user, /One word \(MAKE, DRAW, TEXT\):$/);
    assert.match(asked.system, /The video tool is on, so a scene that is only described is a video too/);
  }
  assert.equal((await turn('más lento', { messages: [CLIP], reply: 'EDIT', tool: 'video' })).verdict, null);
});

test('with the music or the voice tool on, «gracias» is not another song and «más alegre» is', async () => {
  const state = { steps: [], done: true, artifacts: [{ kind: 'music', brief: 'una canción triste sobre el mar' }] };
  const SONG = { role: 'ASSISTANT', content: `\`\`\`agent-task-state\n${json(state)}\n\`\`\`` };
  for (const [tool, about] of [['music', /make a song or draw[^]*The music tool is on, so a song that is only described is a song too/], ['speech', /make an audio with a voice or draw[^]*a text given with no order is there to be read/]]) {
    for (const [reply, kind] of [['MAKE', 'make'], ['TEXT', 'words'], ['DRAW', 'draw']]) {
      const { verdict, asked } = await turn('más alegre', { messages: [SONG], reply, tool });
      assert.deepEqual(verdict, { kind, pictureId: null });
      assert.match(asked.user, /Assistant: \[song «una canción triste sobre el mar»\]/);
      assert.match(asked.system, about);
    }
  }
  // A tool that does not exist is no tool.
  assert.doesNotMatch((await turn('ahora en azul', { messages: [DREW], reply: 'EDIT', tool: 'toString' })).asked.user, /MAKE/);
});

test('an edited question is read with what came before it', async () => {
  const query = [];
  const prisma = { chat: { findFirst: async () => ({ id: 'c1' }) }, message: { findMany: async (given) => { query.push(given); return []; } }, file: { findMany: async () => [] } };
  await judgePicture({ prisma, userId: 'u1', chatId: 'c1', prompt: 'dibuja algo', questionId: 'm7', ask: async () => 'TEXT' });
  await judgePicture({ prisma, userId: 'u1', chatId: 'c1', prompt: 'dibuja algo', ask: async () => 'TEXT' });
  assert.deepEqual(query.map(({ cursor, skip }) => [cursor, skip]), [[{ id: 'm7' }, 1], [undefined, undefined]]);
});

// Luis, 2026-12-25: «usa el logo que te pasé», in a chat without pictures.
test('a picture from before can be changed or used without having it in view', async () => {
  const { verdict, asked } = await turn('mejora la foto que te mandé ayer', { reply: 'EDIT' });
  assert.deepEqual(verdict, { kind: 'edit', pictureId: null });
  assert.match(asked.user, /One word \(DRAW, EDIT, BOTH, ABOUT, TEXT\):$/);
  assert.match(asked.system, /names a picture from before, that the app can find in the chats of the person/);
  assert.equal((await turn('crea una tarjeta con mi logo', { reply: 'DRAW' })).verdict.kind, 'draw');
  // Nothing is said of it in any other turn.
  assert.doesNotMatch((await turn('ponle un sombrero', { messages: [DREW], reply: 'EDIT' })).asked.system, /from before/);
  // To see one again there is nothing to ask.
  assert.equal((await turn('muéstrame el logo que te pasé', { messages: [DREW], reply: 'DRAW' })).asked, null);
});

// Luis, 2026-12-26: «debemos predecir todo lo que el usuario le pedirá».
test('with several pictures the model also says which ones, and the words complete it', async () => {
  const file = (fileId, prompt, title) => ({ type: 'image', url: `/uploads/images/${fileId}.png`, fileId, prompt, title });
  const messages = [
    { role: 'ASSISTANT', files: json([file('taza', 'tres logos de café', 'Taza'), file('grano', 'tres logos de café', 'Grano'), file('barco', 'tres logos de café', 'Barco')]) },
    { role: 'USER', content: 'dame tres logos' },
    { role: 'ASSISTANT', files: json([file('viejo', 'un logo de café')]) },
  ];
  const { asked } = await turn('ponle un sombrero', { messages, reply: 'EDIT 2' });
  assert.match(asked.user, /Assistant: \[picture 4\]\nPerson: dame tres logos\nAssistant: \[pictures 1, 2, 3\]/);
  assert.match(asked.user, /Pictures in view, in the last message:\n1\) .*«Taza · tres logos de café»\n2\) .*Grano.*\n3\) .*Barco.*\nOlder pictures of this chat, the newest first:\n4\) drawn by the assistant for «un logo de café»/);
  assert.match(asked.user, /One word \(DRAW, EDIT, JOIN, AGAIN, MOVE, BOTH, ABOUT, TEXT\) and its numbers:$/);
  for (const [prompt, reply, kind, ids] of [
    ['ponle un sombrero', 'EDIT 2', 'edit', ['grano']],
    ['en acuarela', 'EDIT ALL', 'edit', ['taza', 'grano', 'barco']],
    ['cambia el fondo', '**EDIT 1, 3**', 'edit', ['taza', 'barco']],
    ['ponle un sombrero a la segunda', 'EDIT', 'edit', ['grano']],
    // A small model counts badly; the words are plain.
    ['ponle un sombrero a la segunda', 'EDIT 1', 'edit', ['grano']],
    ['las dos últimas en azul', 'edit', 'edit', ['grano', 'barco']],
    ['pon el logo de la tercera en la primera', 'JOIN 1 3', 'join', ['taza', 'barco']],
    ['haz un collage', 'JOIN', 'join', ['taza', 'grano', 'barco']],
    ['vuelve a la de antes', 'AGAIN 4', 'again', ['viejo']],
    ['vuelve a la anterior', 'AGAIN', 'again', ['viejo']],
    ['me quedo con la tercera', 'AGAIN 3', 'again', ['barco']],
    ['anímala', 'MOVE 3', 'move', ['barco']],
    // Several pictures in one GIF go one after another.
    ['haz un gif con estas fotos', 'MOVE ALL', 'join', ['taza', 'grano', 'barco']],
    ['anímalas en un gif', 'MOVE ALL', 'move', ['taza', 'grano', 'barco']],
  ]) {
    const { verdict } = await turn(prompt, { messages, reply });
    assert.deepEqual(verdict, { kind, pictureId: ids[0], pictureIds: ids }, `${prompt}: ${reply}`);
  }
  // Nobody said which: the first one in view, as when there is only one.
  for (const reply of ['EDIT', 'EDIT 9']) assert.deepEqual((await turn('ahora en azul', { messages, reply })).verdict, { kind: 'edit', pictureId: 'taza' });
  // With one picture there is nothing to join or to go back to.
  const alone = await turn('anímala', { messages: [DREW], reply: 'MOVE' });
  assert.match(alone.asked.user, /One word \(DRAW, EDIT, MOVE, BOTH, ABOUT, TEXT\):$/);
  assert.doesNotMatch(alone.asked.system, /^(?:JOIN|AGAIN):|numbers of the pictures/m);
  assert.deepEqual(alone.verdict, { kind: 'move', pictureId: 'poster' });
});

test('the pictures sent are counted in the order they were sent, before those of the chat', async () => {
  const messages = [DREW];
  const both = await turn('pon el segundo en el primero', { messages, attachedIds: ['report', 'exercise'], reply: 'JOIN 2 1' });
  assert.match(both.asked.user, /1\) sent by the person as «ejercicio\.png».*\nOlder pictures.*\n2\) drawn by the assistant for «afiche de pollada»/);
  assert.deepEqual(both.verdict, { kind: 'join', pictureId: 'poster', pictureIds: ['poster', 'exercise'] });
});
