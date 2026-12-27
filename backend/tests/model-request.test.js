'use strict';

/** A real 3D model is told apart from a picture that only looks so, from a chart and from a question. */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { speaksOf3d, orders3d, alsoOrders3d } = require('../src/services/media/model-request');
const { pictureDoubt } = require('../src/services/media/media-request');
const { judgePicture } = require('../src/services/media/picture-judge');
const { detectMediaIntents, buildMediaIntentsHint } = require('../src/services/agents/media-intent');

const ORDERS = [
  'genera esta imagen en 3D', 'quiero que generes esta imagen en 3D', 'quiero que estas zapatillas estén en 3d', 'convierte mi logo en 3D', 'hazlo en 3D', 'pásalo a 3D',
  'crea un modelo 3D de una taza', 'un zorro con mochila en 3D', 'modelo 3d de un dinosaurio', 'mi nombre en 3D para un llavero', 'quiero imprimir mi logo en 3D', 'dámelo en STL', 'en STL',
  'dame el archivo GLB', 'quiero verlo en realidad aumentada', 'haz una figura 3D de mi perro', 'haz mi logo en letras 3D doradas', 'conviértela en un objeto 3D', 'conviérteme en 3D',
  'escanea esta foto a 3D', 'turn this into a 3D model', 'make a 3D model of a fox', '¿me lo puedes hacer en 3D?', '¿puedes convertir esta foto en 3D?', 'ponlo en tercera dimensión',
  'quiero esta foto en tres dimensiones', 'convierte la imagen en un STL para imprimir', 'I want my logo in 3D', 'haz a mi hija como muñeca en 3-D',
];
const NOT_PLAIN = [
  'una ilustración estilo 3D de un gato', 'un render 3D de mi casa', 'ícono 3D de una campana', 'gráfico de barras en 3D', 'plano de mi casa en 3D', '¿qué es un modelo 3D?', '¿cómo imprimo en 3D?',
  'película en 3D', 'diseña una caja de 10x5x3 cm con tapa para imprimir en 3D', 'haz una molécula de cafeína en 3D', 'una imagen en 3D de un perro', 'crea una imagen 3D de un gato', 'video 3D de mi logo girando',
  'grafica la función z=x^2+y^2 en 3D', 'explica la integral y grafícala en 3D', 'dame ideas para imprimir en 3d', 'recomiéndame una impresora 3D', 'pon mi logo en 3D en la presentación', 'no lo quiero en 3D', 'código de three.js para un cubo 3D', 'dibujo animado 3D de un niño',
];

test('the words order a 3D model, or leave it to whoever reads the message', () => {
  for (const said of ORDERS) assert.deepEqual([speaksOf3d(said), orders3d(said)], [true, true], said);
  for (const said of NOT_PLAIN) assert.deepEqual([speaksOf3d(said), orders3d(said)], [true, false], said);
  for (const said of ['dibuja un gato', 'el objeto más caro', 'crea un modelo de negocio', 'object oriented']) assert.equal(orders3d(said), false, said);
  // It is asked, whatever is in view; only a question is not an order.
  for (const said of ORDERS) for (const inView of ['picture', true, false]) assert.equal(pictureDoubt(said, { inView }), 'any', said);
  assert.equal(pictureDoubt('¿qué es un modelo 3D?', { inView: 'picture' }), 'answer');
  assert.equal(pictureDoubt('¿qué es un modelo 3D?'), null);
});

test('a very long message is read at once', () => {
  const started = Date.now();
  for (const long of [`${'en 3D '.repeat(20_000)}`, `${'modelo de la '.repeat(20_000)}3D`, `${'"'.repeat(60_000)}3D`]) { orders3d(long); speaksOf3d(long); pictureDoubt(long, { inView: true }); }
  assert.ok(Date.now() - started < 1500);
});

const MODEL = { type: 'model3d', fileId: 'g1', title: 'Zorro', url: '/uploads/images/generated-1.glb', name: 'zorro.glb', mimeType: 'model/gltf-binary', made: { make: 'solid', size: 20, finish: 'matte' }, pictureId: 'p1', posterUrl: '/uploads/images/p1.png' };
const PICTURE = { type: 'image', fileId: 'p1', id: 'p1', url: '/uploads/images/p1.png', name: 'zorro.png', prompt: 'un zorro' };
const DRAWN = { role: 'ASSISTANT', content: PICTURE.url, files: JSON.stringify([PICTURE]) };
const BUILT = { role: 'ASSISTANT', content: 'Aquí está tu zorro.', files: JSON.stringify([MODEL]), metadata: { kind: 'model3d' } };
async function judge(prompt, last, answer) {
  let asked = null;
  const verdict = await judgePicture({
    prisma: {
      chat: { findFirst: async () => ({ id: 'c' }) }, message: { findMany: async () => [last] },
      file: { findMany: async ({ where }) => where.id.in.map((id) => ({ id, originalName: `${id}.png`, mimeType: 'image/png', extractedText: '' })) },
    },
    userId: 'u', chatId: 'c', prompt, ask: async (question) => { asked = question; return answer; },
  });
  return { verdict, asked };
}

test('with a picture in view the model of the turn can say that it is a 3D model', async () => {
  const { verdict, asked } = await judge('genera esta imagen en 3D', DRAWN, 'MODEL');
  assert.deepEqual([verdict.kind, verdict.pictureId], ['model3d', 'p1']);
  assert.match(asked.system, /MODEL: the person wants a real 3D model/);
  assert.match(asked.system, /BOTH: .*A 3D model beside something in words is this too/);
  // Without words of 3D it is not even offered.
  // One from another chat, in 3D, is not only shown.
  assert.match((await judge('dame en 3D el logo que hicimos ayer', DRAWN, 'MODEL')).asked.system, /from before[^]*In 3D it is MODEL/);
  const plain = await judge('ponle un sombrero', DRAWN, 'EDIT');
  assert.doesNotMatch(plain.asked.system, /MODEL:/);
  assert.equal(plain.verdict.kind, 'edit');
});

test('with a 3D model in view «ahora en rojo» changes it, and «un gato en 3D» is another one', async () => {
  const change = await judge('ahora en rojo', BUILT, 'CHANGE');
  assert.deepEqual([change.verdict.kind, change.verdict.piece], ['change', 'model3d']);
  assert.match(change.asked.system, /CHANGE: the 3D model in view has to change/);
  assert.equal((await judge('ahora un gato en 3D', BUILT, 'MODEL')).verdict.kind, 'model3d');
});

test('the chat is told to make the model, also beside something written', () => {
  const tools = (text, picture) => detectMediaIntents(text, { picture }).map(({ tool, confidence }) => [tool, confidence]);
  assert.deepEqual(tools('hazlo en 3D', 'model3d'), [['create_3d_model', 'high']]);
  assert.deepEqual(tools('escribe la descripción de la taza y hazla en 3D para imprimir', 'both'), [['create_3d_model', 'high']]);
  for (const said of ['resume la historia del café y hazme la taza en 3D', 'explícame el corazón, dame el modelo 3D', 'dame ideas de llaveros y luego modela uno en 3D']) assert.equal(alsoOrders3d(said), true, said);
  for (const said of ['resume la clase y haz una imagen en 3D de portada', 'explica la integral y grafícala en 3D', 'escribe un poema']) assert.equal(alsoOrders3d(said), false, said);
  assert.deepEqual(tools('escribe un cuento y haz una ilustración estilo 3D', 'both').map(([tool]) => tool), ['generate_image']);
  assert.match(buildMediaIntentsHint(detectMediaIntents('hazlo en 3D', { picture: 'model3d' })), /`create_3d_model`[^]*un modelo 3D|un modelo 3D[^]*`create_3d_model`/);
});
