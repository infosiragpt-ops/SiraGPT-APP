'use strict';

/**
 * «Crea un cuento y dibújalo»: words and a picture in one answer. The real
 * /api/ai/generate and its tool loop run here; the text model, the image
 * provider, the account and the database are local fixtures.
 */
process.env.NODE_ENV = 'test';
// Direct writes to stdout corrupt the framing of the test runner.
process.env.LOG_LEVEL = 'silent';
console.log = console.info = console.warn = () => {};
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-in-answer-'));
process.env.AGENT_ARTIFACT_DIR = artifacts;
let charged;
require('../src/services/plan-quota').recordApiUsage = async ({ model, tokens }) => { charged.push([model, tokens]); return {}; };
const director = require('../src/services/media/image-rag-director');
director.directImagePrompt = async ({ prompt }) => ({ prompt });
director.directImageEditPrompt = async ({ editPrompt }) => ({ prompt: editPrompt });
const engine = require('../src/services/media/image-engine');
const reactAgent = require('../src/services/react-agent');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

let h; let script; let asked; let drawn; let refusal; let read; let count = 0;
const says = (message) => ({ choices: [{ message: { role: 'assistant', content: null, ...message }, finish_reason: 'stop' }] });
before(async () => {
  h = await generateHttpApp(() => {}, {
    completion: async (request) => {
      if (!request.tools) return says({ content: typeof read === 'function' ? read(request.messages[0].content) : read });
      asked.push(request);
      const step = script.length > 1 ? script.shift() : script[0];
      if (step instanceof Error) throw step;
      const [name, args] = step;
      return says({ tool_calls: [{ id: `call_${asked.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    },
  });
  process.env.OPENAI_API_KEY = 'sk-test'; // the image provider and the lent eyes: both are stubs
  h.prisma.aiModel.findMany = async () => [{ id: 'm1', name: 'gpt-image-2', displayName: 'GPT Image 2', provider: 'OpenAI', type: 'IMAGE', isActive: true }];
  h.prisma.aiModel.findFirst = async () => null;
  const pixel = (await sharp({ create: { width: 64, height: 64, channels: 3, background: 'green' } }).png().toBuffer()).toString('base64');
  const result = ({ model, n = 1 }) => refusal || { ok: true, images: Array.from({ length: n }, () => ({ b64: pixel, mime: 'image/png' })), provider: 'test', model, attempts: [] };
  engine.generateImage = async (job) => { drawn.push(['new', job.n]); return result(job); };
  engine.editImage = async (job) => { drawn.push(['change', (await sharp(job.imageBuffer).metadata()).width]); return result(job); };
  h.control.reply = async ({ send }) => { send('Había una vez una luna.'); return 'Había una vez una luna.'; };
});
after(async () => { await h.close(); fs.rmSync(artifacts, { recursive: true, force: true }); });
beforeEach(() => {
  h.db.rows.length = 0;
  [script, asked, drawn, charged, refusal, read] = [[], [], [], [], null, 'ok'];
});

// A picture is told apart by its width.
async function picture(role, content, width, extractedText = '') {
  const originalName = `imagen-${width}.png`;
  const file = path.join(h.root, originalName);
  fs.writeFileSync(file, await sharp({ create: { width, height: 32, channels: 3, background: 'red' } }).png().toBuffer());
  const { id } = await h.prisma.file.create({ data: { userId: 'owner', originalName, filename: originalName, mimeType: 'image/png', size: 150, path: file, extractedText, processingStage: 'ready', deletedAt: null } });
  say(role, content, JSON.stringify([role === 'USER' ? { id, name: originalName, type: 'image/png' } : { type: 'image', url: `/uploads/images/${originalName}`, fileId: id, prompt: 'un gato' }]));
}
const say = (role, content, files = null) => h.db.rows.push({ id: `row-${count += 1}`, chatId: 'chat-1', role, content, files, metadata: {}, timestamp: new Date() });
async function answer(prompt, fields = {}) {
  const res = await h.generate(turn(`answer-${count += 1}`, { prompt, webSearchMode: 'auto', pictureIntent: 'both', ...fields }));
  assert.equal(res.status, 200, await res.text());
  await res.text().catch(() => {});
  const { content } = h.db.rows.filter(({ role }) => role === 'ASSISTANT').at(-1);
  return { content, cards: new Set(content.match(/\/api\/agent\/artifact\/[0-9a-f]+/g)).size };
}
const TALE = ['finalize', { answer: 'Había una vez un dragón que cuidaba el bosque.' }];

test('a new picture is new, drawn once and charged once, whatever the chat already has', async () => {
  say('USER', 'dibuja un gato');
  await picture('ASSISTANT', '/uploads/images/imagen-40.png', 40);
  script = [['generate_image', { prompt: 'Portada de una clase de biología' }], ['finalize', { answer: 'Resumen de la clase.' }]];
  const { content, cards } = await answer('resume la clase y haz una imagen de portada');
  assert.deepEqual(drawn, [['new', 1]]);
  assert.deepEqual(charged, [['gpt-image-2', 1000]]);
  assert.equal(cards, 1);
  assert.match(content, /Resumen de la clase\.$/);
});

test('several pictures come from one request', async () => {
  script = [['generate_image', { prompt: 'Volcán en erupción', count: 3 }], ['finalize', { answer: 'Ruge la montaña.' }]];
  const { content, cards } = await answer('escribe un poema corto sobre el volcán y haz 3 imágenes de un volcán en erupción');
  assert.deepEqual(drawn, [['new', 3]]);
  assert.deepEqual(charged, [['gpt-image-2', 3000]]);
  assert.equal(cards, 3);
  assert.match(content, /Ruge la montaña\.$/);
});

test('a change is made on the picture that the message is about', async () => {
  await picture('USER', 'resuelve', 40, '2+2');
  say('ASSISTANT', '4');
  say('USER', 'dibuja un gato');
  await picture('ASSISTANT', '/uploads/images/imagen-50.png', 50);
  script = [['edit_image', { instruction: 'ponle un marco dorado a la imagen anterior' }], ['finalize', { answer: 'Se ve un gato.' }]];
  const { cards } = await answer('dime qué ves en la imagen anterior y ponle un marco dorado');
  assert.deepEqual(drawn, [['change', 50]]);
  assert.equal(cards, 1);
});

test('a picture of another chat is what the drawing of the answer is made with', async (t) => {
  await picture('USER', 'este es mi logo', 70);
  const [{ files }] = h.db.rows.splice(0);
  const [findMany, query] = [h.prisma.chat.findMany, h.prisma.$queryRawUnsafe];
  t.after(() => Object.assign(h.prisma, { $queryRawUnsafe: query }) && Object.assign(h.prisma.chat, { findMany }));
  h.prisma.chat.findMany = async () => [{ id: 'chat-1' }, { id: 'shop' }];
  h.prisma.$queryRawUnsafe = async (sql) => (/JOIN "chats"/.test(sql) && /"files"/.test(sql)
    ? [{ chatId: 'shop', chatTitle: 'Tienda', role: 'USER', content: 'este es mi logo', files, timestamp: new Date(Date.now() - 86_400_000) }] : []);
  script = [['generate_image', { prompt: 'Publicación para una zapatería' }], ['finalize', { answer: 'Zapatos con historia.' }]];
  const { content, cards } = await answer('escribe un post sobre mi zapatería y haz una imagen con el logo que te pasé');
  assert.deepEqual(drawn, [['change', 70]]);
  assert.equal(cards, 1);
  assert.match(content, /Zapatos con historia\.$/);
});

test('the words are delivered when the picture is not, with the reason', async () => {
  script = [TALE];
  let { content } = await answer('crea un cuento y dibújalo');
  assert.deepEqual(drawn, []);
  assert.equal(content.split('```\n\n').at(-1), 'Había una vez un dragón que cuidaba el bosque.\n\nNo pude crear la imagen esta vez.');

  refusal = { ok: false, code: 'E_PROVIDER', error: 'No se pudo crear la imagen.', attempts: [{ provider: 'openrouter', model: 'gpt-image-2', error: '402 This request requires more credits, or fewer max_tokens. To increase, visit https://openrouter.ai/settings/credits' }] };
  script = [['generate_image', { prompt: 'Un dragón' }], TALE];
  ({ content } = await answer('crea un cuento y dibújalo'));
  assert.match(content, /bosque\.\n\n.*no pudo generar la imagen: su proveedor no tiene saldo ahora\. Inténtalo más tarde\.$/);
  // Nor does the model read whose account it is, or where to pay.
  const told = asked.flatMap(({ messages }) => messages).filter(({ role }) => role === 'tool').map((message) => message.content).join('\n');
  assert.match(told, /no tiene saldo ahora/);
  assert.doesNotMatch(content + told, /openrouter|max_tokens|settings\/credits/i);
  assert.deepEqual(charged, []);
});

test('a picture already drawn stays when the next step fails', async () => {
  const down = Object.assign(new Error('Service unavailable'), { status: 503 });
  script = [['generate_image', { prompt: 'La luna sobre un pueblo' }], down];
  const { content, cards } = await answer('escribe un cuento sobre la luna y haz una imagen de portada');
  assert.deepEqual(drawn, [['new', 1]]);
  assert.equal(cards, 1);
  assert.match(content, /Había una vez una luna\.$/);
});

test('a model without eyes receives what the photo shows', async () => {
  await picture('USER', 'mira', 40);
  say('ASSISTANT', 'Veo un ejercicio.');
  read = 'Un tren recorre 240 km en 3 horas. ¿Cuál es su velocidad media?';
  script = [['generate_image', { prompt: 'Un tren y su recorrido' }], ['finalize', { answer: '80 km/h.' }]];
  await answer('resuelve el ejercicio de la foto y haz un dibujo que lo explique');
  const given = JSON.stringify(asked[0].messages);
  assert.match(given, /Un tren recorre 240 km en 3 horas/);
  assert.doesNotMatch(given, /image_url/);
  assert.deepEqual(drawn, [['new', 1]], 'the exercise is not painted over');
});

test('a 3D model asked for with the page closed is made and goes with the answer', async (t) => {
  const solid = require('../src/services/media/solid-from-picture');
  const glb = require('../src/services/media/glb').writeGlb([{ colour: '#C2410C', position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array(6), index: new Uint32Array([0, 1, 2]) }]);
  Object.assign(solid, { solidMaker: async () => ({}), buildSolid: async () => glb });
  const plans = [];
  read = (system) => {
    if (!/how a real 3D model is made/.test(system)) return /MODEL/.test(system) ? 'MODEL' : 'YES';
    plans.push(system);
    return 'TITLE: Zorro\nMAKE: SOLID\nPICTURE: NONE | a red fox\nREPLY: Tu zorro en 3D.';
  };
  // It takes minutes: the turn waits for it.
  const { run } = reactAgent;
  let longest;
  t.mock.method(reactAgent, 'run', (client, options) => { longest = options.maxRuntimeMs; return run(client, options); });
  script = [['create_3d_model', { request: 'un zorro en 3D' }], ['finalize', { answer: 'Listo: tu zorro, para girarlo y descargarlo.' }]];
  const { content } = await answer('un zorro en 3D', { pictureIntent: 'ask' });
  assert.ok(asked[0].tools.some(({ function: { name } }) => name === 'create_3d_model'));
  assert.ok(longest >= 15 * 60_000, longest);
  assert.equal(plans.length, 1);
  assert.match(content, /Listo: tu zorro/);
  const { files } = h.db.rows.filter(({ role }) => role === 'ASSISTANT').at(-1);
  const [model] = typeof files === 'string' ? JSON.parse(files) : files;
  assert.deepEqual([model.type, model.title, model.made.make], ['model3d', 'Zorro', 'solid']);
  assert.deepEqual(charged.filter(([name]) => name === 'model-3d'), [['model-3d', 2000]]);
  assert.deepEqual(drawn, [['new', 1]]);
});
