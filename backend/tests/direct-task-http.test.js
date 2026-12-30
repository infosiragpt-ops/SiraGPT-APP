'use strict';

/**
 * A picture, a voice, a song, a web page, a chart, a calculation, a floor plan, a
 * mini app, a 3D model or an academic search belongs to its chat, not to the page that asked
 * for it. The real routes run here; the providers, the account and the database are
 * fixtures.
 */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
console.log = console.info = console.warn = console.error = () => {};
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const sharp = require('sharp');
let charged;
require('../src/services/plan-quota').recordApiUsage = async ({ userId, model, tokens }) => { charged.push([userId, model, tokens]); return {}; };
const director = require('../src/services/media/image-rag-director');
director.directImagePrompt = async ({ prompt }) => ({ prompt });
director.directImageEditPrompt = async ({ editPrompt }) => ({ prompt: editPrompt });
// The indexes: one batch, then what the test decides.
const SOURCE = { title: 'Energía solar rural', source: 'openalex', year: 2025, journal: 'Solar', doi: '10.1000/solar', url: 'https://papers.example.org/solar', abstract: 'Resumen largo.' };
const STATS = { totalCollected: 4, dedupedCount: 3, selectedCount: 1, elapsedMs: 1200 };
require('../src/services/searchBrain/agenticBatch').runAgenticBatch = async function* search({ signal, ...options }) {
  provider.asked.push(options);
  yield { type: 'start', query: options.query, providers: ['openalex'], topK: options.topK, target: options.target, batchSize: options.batchSize };
  yield { type: 'batch', provider: 'openalex', batchN: 1, unique: 4, received: 4, duplicates: 0, totalCollected: 4, target: options.target, sources: Array(8).fill(SOURCE) };
  yield { type: 'batch_error', provider: 'crossref', batchN: 2, totalCollected: 4, error: 'engine sk-secret-value said no' };
  await new Promise((resolve, reject) => {
    provider.finish = resolve;
    provider.fail = () => reject(new Error('engine sk-secret-value said no'));
    signal.addEventListener('abort', () => { provider.aborted += 1; reject(signal.reason); }, { once: true });
    if (provider.instant) resolve();
  });
  yield { type: 'systematic_review', certainty: { level: 'low' }, screeningDecisions: Array(400).fill(SOURCE) };
  yield { type: 'selected', topK: 1, rerankerWasUsed: true, sources: [SOURCE] };
  yield { type: 'summary', markdown: provider.report ?? '## Energía solar\n\nUn estudio.' };
  yield { type: 'done', stats: STATS };
};
const { generateHttpApp } = require('./helpers/generate-http-app');
const { publicTaskMetadata } = require('../src/services/agents/task-presentation');
const { whoSees } = require('./helpers/picture-questions');

const SOLID = require('../src/services/media/glb').writeGlb([{ colour: '#C2410C', position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array(6), index: new Uint32Array([0, 1, 2]) }]);
const PAGE = `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width"><title>Café</title><style>body{color:#111;background:#fff}@media(max-width:600px){main{padding:8px}}</style></head><body><header><nav><a href="#menu">Menú</a></nav></header><main><h1>Café Luna</h1><section id="menu"><h2>Menú</h2><p>${'Café de altura. '.repeat(60)}</p><button>Reservar</button></section></main><footer aria-label="Lugar">Lima</footer><script>document.querySelector('button').addEventListener('click', () => alert('Listo'))</script></body></html>`;
// What the model answers for each piece, in the shape its generator asks for.
const BARS = { format: 'chartjs', title: 'Ventas', explanation: 'Ventas de enero y febrero.',
  payload: { config: { type: 'bar', data: { labels: ['Enero', 'Febrero'], datasets: [{ label: 'Ventas', data: [10, 20] }] } } } };
const PIECES = {
  viz: BARS,
  math: { topic: 'algebra', explanation: 'Se suman los dos números.', python: '', answer_latex: '4' },
  plan: { project: { name: 'Casa Luna' }, title: 'PLANTA BAJA', scale: '1:75', site: { w: 6000, h: 4000 },
    walls: [{ kind: 'exterior', thickness: 250, path: [[0, 0], [6000, 0], [6000, 4000], [0, 4000], [0, 0]] }],
    rooms: [{ name: 'Sala', polygon: [[250, 250], [5750, 250], [5750, 3750], [250, 3750], [250, 250]] }] },
  artifact: { title: 'Calculadora', explanation: 'Suma dos números.', jsx: 'const App = () => <div>0</div>' },
};
/** Which 3D models a message asks for (media/model-3d.js), as the test says. */
function modelsAsked(messages) {
  provider.questions.push(messages.map(({ content }) => (typeof content === 'string' ? content : content[0].text)).join('\n'));
  return { choices: [{ finish_reason: 'stop', message: { content: provider.models } }] };
}
/** What whoever words and looks at a picture says of it, for the tests that decide it (helpers/picture-questions.js). */
const seen = async ([{ content: system }, { content: user }]) => ({ choices: [{ finish_reason: 'stop', message: { content: await provider.eyes({ system, user }) } }] });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, what, tries = 400) {
  for (let i = 0; i < tries; i += 1) {
    const value = await read();
    if (value) return value;
    await wait(10);
  }
  throw new Error(`never happened: ${what}`);
}

let h; let tasks; let direct; let store; let provider; let saves; let titles; let count = 0;
const drawnFiles = [];
before(async () => {
  h = await generateHttpApp(undefined, {
    // The model that the person picked, asked by the generators of pieces.
    completion: async (params, { signal }) => {
      // What a song or a voice takes from the chat (media/whole-request.js).
      if (/knows nothing of the chat/.test(params.messages[0].content)) {
        provider.questions.push(params.messages[1].content);
        await provider.reading;
        return { choices: [{ finish_reason: 'stop', message: { content: provider.whole } }] };
      }
      if (/how a real 3D model is made/.test(params.messages[0].content)) return modelsAsked(params.messages);
      if (provider.eyes) return seen(params.messages);
      // Which formats a picture is wanted in (media/format-judge.js).
      if (/is a canvas that their words may be about/.test(params.messages[0].content)) return { choices: [{ finish_reason: 'stop', message: { content: provider.formats } }] };
      provider.asked.push(params);
      await new Promise((resolve, reject) => {
        provider.finish = resolve;
        provider.fail = (status) => reject(Object.assign(new Error('engine sk-secret-value said no'), { status }));
        signal.addEventListener('abort', () => { provider.aborted += 1; reject(signal.reason); }, { once: true });
        if (provider.instant) resolve();
      });
      return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(provider.piece) } }] };
    },
  });
  tasks = require('../src/routes/agent-task').INTERNAL;
  direct = require('../src/services/agents/direct-task');
  store = require('../src/services/agents/task-store');

  // The chat's messages, with the filters the task store really sends.
  const chat = { id: 'chat-1', userId: 'owner', deletedAt: null, title: 'Nuevo chat' };
  const matches = (row, where) => Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (key === 'AND') return value.every((filter) => matches(row, filter));
    if (key === 'metadata') return isDeepStrictEqual(value.path ? row.metadata?.[value.path[0]] : row.metadata, value.equals);
    if (key === 'chat') return row.chatId === chat.id && matches(chat, value);
    if (key === 'messages') return h.db.rows.some((message) => message.chatId === row.id && matches(message, value.some));
    if (value?.in) return value.in.includes(row[key]);
    return (row[key] ?? null) === value;
  });
  Object.assign(h.prisma.message, {
    findMany: async ({ where, take, orderBy, cursor, skip = 0 }) => {
      const rows = orderBy?.timestamp === 'desc' ? h.db.rows.toReversed() : h.db.rows;
      const from = cursor ? rows.findIndex(({ id }) => id === cursor.id) : 0;
      return from < 0 ? [] : structuredClone(rows.slice(from).filter((row) => matches(row, where)).slice(skip, take && skip + take));
    },
    findFirst: async ({ where }) => structuredClone(h.db.rows.find((row) => matches(row, where)) || null),
    create: async ({ data }) => {
      const row = { deletedAt: null, timestamp: new Date(), ...structuredClone(data), id: data.id || `row-${count += 1}` };
      assert.ok(!h.db.rows.some(({ id }) => id === row.id), 'written once');
      h.db.rows.push(row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = h.db.rows.find((one) => matches(one, where));
      if (!row) throw Object.assign(new Error('missing'), { code: 'P2025' });
      await saves?.(row, data);
      return Object.assign(row, structuredClone(data));
    },
  });
  Object.assign(h.prisma.chat, {
    findFirst: async ({ where, include }) => (matches(chat, { id: where.id, userId: where.userId })
      ? { ...chat, ...(include?.messages ? { messages: structuredClone(h.db.rows) } : {}) } : null),
    findUnique: async ({ where }) => ({ ...chat, id: where.id, userId: where.id === chat.id ? 'owner' : 'other' }),
    update: async ({ data }) => { if (data.title) titles.push(data.title); return {}; },
  });
  h.prisma.$transaction = async (fn) => fn({ ...h.prisma, $transaction: undefined, $queryRaw: async () => [{ id: chat.id }] });
  require('../src/services/usage-service').recordUsage = async (userId, model) => { charged.push([userId, model]); };

  // The engines. Each one waits for the test and obeys its signal.
  const engine = (file) => async (input) => {
    provider.asked.push(input);
    await new Promise((resolve, reject) => {
      provider.finish = resolve;
      provider.each.push(resolve); // the pictures of a set are drawn at the same time
      provider.fail = (code) => reject(Object.assign(new Error('engine sk-secret-value said no'), { code }));
      input.signal.addEventListener('abort', () => { provider.aborted += 1; reject(input.signal.reason); }, { once: true });
      if (provider.instant) resolve();
    });
    return { audioPath: '/nowhere', audioUrl: `/uploads/audio/${file}`, filename: file, mime: 'audio/mpeg', format: 'mp3', sizeBytes: 9000, durationSeconds: 20 };
  };
  const ai = (name) => require(`../src/services/ai/${name}`);
  Object.assign(ai('elevenlabs-tts'), { isElevenLabsConfigured: () => true, generateSpeechFile: engine('voz.mp3') });
  Object.assign(ai('gemini-tts'), { isGeminiTtsConfigured: () => false });
  Object.assign(ai('voicestudio-client'), { isConfigured: () => false });
  Object.assign(ai('elevenlabs-music'), { isElevenLabsConfigured: () => true, generateMusicFile: engine('tema.mp3') });
  for (const [name, check] of [['suno-music', 'isSunoConfigured'], ['minimax-music', 'isMinimaxConfigured'],
    ['openrouter-music', 'isOpenRouterMusicConfigured'], ['lyria-music', 'isLyriaConfigured']]) ai(name)[check] = () => false;
  // The engine of pictures answers a refusal instead of throwing it.
  const images = require('../src/services/media/image-engine');
  const pixels = (await sharp({ create: { width: 64, height: 64, channels: 3, background: 'green' } }).png().toBuffer()).toString('base64');
  const drawn = engine('');
  const draw = async (spec) => {
    if (provider.says) return { ok: false, error: provider.says, code: 'PROVIDER_ERROR', attempts: [{ provider: 'openai', model: spec.model, error: provider.says }] };
    try { await drawn(spec); } catch (error) {
      spec.signal.throwIfAborted();
      return { ok: false, error: error.message, code: error.code, attempts: [] };
    }
    return { ok: true, images: Array.from({ length: spec.n || 1 }, () => ({ b64: pixels })), provider: 'openai', model: spec.model, attempts: [] };
  };
  Object.assign(images, { generateImage: draw, editImage: draw, canEditImage: () => true });
  Object.assign(require('../src/services/media/active-image-model'), {
    imageModelForTurn: async () => ({ model: 'gpt-image-2', provider: 'OpenAI' }), nextImageModel: async () => null,
    withActiveModel: async (options, make) => make('gpt-image-2'),
  });
  const built = engine('');
  Object.assign(require('../src/services/media/solid-from-picture'), {
    solidMaker: async () => (provider.withoutMaker ? null : {}),
    buildSolid: async (sides, { signal }) => { await built({ sides, signal }); return SOLID; },
  });
  // The eyes lent to a model that does not see pictures.
  require('../src/services/agent-runner').buildVisionLadderClient = () => ({ chat: { completions: { create: async ({ messages }) => {
    if (/how a real 3D model is made/.test(messages[0].content)) return modelsAsked(messages);
    if (provider.eyes) return seen(messages);
    provider.read.push(JSON.stringify(messages));
    return { choices: [{ message: { content: provider.read.length % 2 ? 'Turn the shoes into a 3D render.' : 'DONE' } }] };
  } } } });
  require('../src/services/model-sync-service').ensureStaticCatalogModels = async () => [];
  const { create } = h.prisma.file;
  h.prisma.file.create = async (input) => { if (/uploads.images/.test(input.data.path)) drawnFiles.push(input.data.path); return create(input); };
  h.control.reply = async ({ signal, fail, ...input }) => {
    provider.asked.push(input);
    await new Promise((resolve, reject) => {
      provider.finish = resolve;
      signal.addEventListener('abort', () => { provider.aborted += 1; reject(signal.reason); }, { once: true });
      if (provider.instant || provider.says) resolve();
    });
    const draft = provider.drafts?.shift();
    if (provider.says || draft === null) return fail({ message: provider.says || 'cortado', code: 'provider_credits', recovered: false });
    return `\`\`\`html\n${draft || PAGE}\n\`\`\``;
  };
});
after(async () => {
  await h.close();
  for (const file of drawnFiles) fs.rmSync(file, { force: true });
});
beforeEach(async () => {
  await direct.closeDirectTasks({ graceMs: 0 });
  h.db.rows.length = 0;
  [charged, titles, saves] = [[], [], null];
  provider = { asked: [], aborted: 0, read: [], each: [], questions: [] };
});

const requests = {
  // «background» already means the background of the picture there.
  image: ['/api/ai/generate-image', (goal) => ({ prompt: goal, operation: 'generate', background: undefined, asTask: true })],
  speech: ['/api/ai/generate-speech', (goal) => ({ text: goal, language: 'Spanish' })],
  music: ['/api/ai/generate-music', (goal) => ({ text: goal, durationSeconds: 20 })],
  webdev: ['/api/ai/generate-webdev', (goal) => ({ prompt: goal, provider: 'DeepSeek', model: 'deepseek-v4-flash' })],
  research: ['/api/search/agentic', (goal) => ({ query: goal, topK: 2, target: 24, batchSize: 8 })],
  ...Object.fromEntries(Object.keys(PIECES).map((kind) => [kind, [kind === 'math' ? '/api/math/solve' : `/api/${kind}/generate`,
    (goal) => ({ prompt: goal, provider: 'DeepSeek', model: 'deepseek-v4-flash' })]])),
};
const model3d = ['/api/ai/generate-3d', (goal) => ({ prompt: goal, chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' })];
async function launch(kind, fields = {}, goal = 'Buenos días, equipo.') {
  const [url, body] = requests[kind] || model3d;
  provider.piece ??= PIECES[kind];
  const res = await h.api(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatId: 'chat-1', background: true, idempotencyKey: `key-${count += 1}`, ...body(goal), ...fields }) });
  return { status: res.status, body: await res.json() };
}
const card = ({ content }) => JSON.parse(content.split('\n')[1]);
const question = () => h.db.rows.filter(({ role }) => role === 'USER');
const reply = () => h.db.rows.filter(({ role }) => role === 'ASSISTANT').at(-1);
const task = async (id) => (await h.api(`/api/agent/task/${id}`)).json();
const ended = (id) => until(async () => { const t = await task(id); return t.status !== 'running' && t; }, 'the end of the task');
const opened = async () => (await (await h.api('/api/chats/chat-1')).json()).chat.messages.at(-1);
const stop = async (id) => (await h.api(`/api/agent/task/${id}/cancel`, { method: 'POST' })).json();

for (const [kind, running, finished] of [
  ['image', 'Creando la imagen', 'Imagen lista'],
  ['speech', 'Generando audio', 'Audio generado'],
  ['music', 'Componiendo música', 'Música generada'],
  ['webdev', 'Creando la página web', 'Página web creada'],
  ['viz', 'Dibujando el gráfico', 'Gráfico listo'],
  ['math', 'Resolviendo el cálculo', 'Cálculo resuelto'],
  ['plan', 'Dibujando el plano', 'Plano listo'],
  ['artifact', 'Creando la mini app', 'Mini app lista'],
  ['research', 'Buscando en índices académicos', 'Investigación completada'],
]) {
  test(`${kind}: the answer is made in the chat while nobody waits for it`, async () => {
    const { status, body } = await launch(kind);
    assert.equal(status, 202);
    // At once: the question and the card that says what is being made.
    assert.deepEqual(h.db.rows.map(({ id, role }) => [id, role]), [[body.userMessageId, 'USER'], [body.assistantMessageId, 'ASSISTANT']]);
    assert.equal(question()[0].content, 'Buenos días, equipo.');
    assert.equal(reply().content, body.content);
    assert.deepEqual(card(reply()).steps.map(({ label, status: s }) => [label, s]), [[running, 'running']]);
    assert.equal(reply().metadata.status, 'running');
    assert.equal((await task(body.taskId)).status, 'running');
    assert.deepEqual(charged, []);

    // Saved first, announced after: a page that hears the end finds the reply.
    let seen;
    saves = (row) => { if (row.role === 'ASSISTANT') seen = store.getTaskSnapshotForUser(body.taskId, 'owner').status; };
    await until(() => provider.finish, 'the engine at work');
    provider.finish();
    const end = await ended(body.taskId);
    assert.equal(seen, 'running');
    assert.equal(end.status, 'completed');
    assert.deepEqual(end.streamState.steps.map(({ label, status: s }) => [label, s]), [[finished, 'done']]);
    assert.equal(reply().metadata.status, 'completed');
    // What a person who opens the chat later receives.
    const later = await opened();
    assert.equal(reply().metadata.kind, kind);
    const [file] = JSON.parse(later.files || '[]');
    if (kind === 'image') {
      assert.equal(later.content, file.url);
      assert.deepEqual([file.type, file.prompt, file.operation, file.version, file.width], ['image', 'Buenos días, equipo.', 'generate', 1, 64]);
    } else if (kind === 'webdev') assert.match(later.content, /^```html\n<!doctype html>[^]*Café Luna/);
    else if (kind === 'math') assert.match(later.content, /Se suman los dos números\.[^]*\$\$\n?4/);
    else if (kind === 'viz') assert.deepEqual([later.content, file], ['**Ventas**\n\nVentas de enero y febrero.', { type: 'viz', format: 'chartjs', title: 'Ventas', explanation: BARS.explanation, config: BARS.payload.config }]);
    else if (kind === 'plan') {
      assert.match(later.content, /^\*\*PLANTA BAJA\*\*: 1 ambiente, escala 1:75\. Puedes descargarlo en DXF/);
      assert.match(file.svg, /<svg[^]*Sala/);
      assert.match(file.dxf, /EOF/);
    } else if (kind === 'artifact') assert.deepEqual(file, { type: 'artifact', runtime: 'react', ...PIECES.artifact });
    else if (kind === 'research') assert.equal(later.content, '## Energía solar\n\nUn estudio.');
    else {
      const [artifact] = card(later).artifacts;
      assert.deepEqual([artifact.kind, artifact.category, artifact.format], [kind, 'audio', 'mp3']);
      assert.match(artifact.model, /ElevenLabs/); // the engine the person chose is named in its player
    }
    // A search asks no model of the person: it leaves no usage.
    await until(() => (kind === 'research' ? titles : charged).length, 'the usage');
    assert.equal(charged.length, kind === 'research' ? 0 : 1);
    assert.equal(titles.length, 1);
    assert.equal(h.db.rows.length, 2);
  });
}

test('the card says from the start when it began and how long the last ones like it took', async (t) => {
  const { waitTimes } = require('../src/services/wait-times');
  const learned = t.mock.method(waitTimes, 'measured');
  t.mock.method(waitTimes, 'expected', (names, units = 1) => 1000 * names.length * units);
  const named = { image: ['new', 'gpt-image-2'], music: ['Suno V4', '20s'], webdev: ['deepseek-v4-flash'], viz: ['deepseek-v4-flash'] };
  for (const kind of Object.keys(requests)) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [], questions: [] };
    learned.mock.resetCalls();
    const before = Date.now();
    const { body } = await launch(kind);
    await until(() => provider.finish, 'the engine at work');
    const { wait: said } = card(await opened());
    assert.ok(said.startedAt >= before && said.startedAt <= Date.now(), kind);
    assert.ok(said.expectedMs > 0, kind);
    assert.deepEqual((await task(body.taskId)).streamState.wait, said, 'the page that follows it reads the same');
    provider.finish();
    await ended(body.taskId);
    const [[names, ms, units]] = learned.mock.calls.map((call) => call.arguments);
    assert.equal(names[0], kind);
    if (named[kind]) assert.deepEqual(names.slice(1, 1 + named[kind].length), named[kind]);
    assert.ok(ms > 0 && units === 1, kind);
  }

  // Nine pictures are three turns of the engine: what they took is worth three.
  h.db.rows.length = 0;
  provider = { asked: [], aborted: 0, read: [], each: [], questions: [], instant: true };
  learned.mock.resetCalls();
  const { body } = await launch('image', { imageCount: 9 }, 'nueve logos de una cafetería');
  await ended(body.taskId);
  assert.deepEqual(learned.mock.calls.map((call) => call.arguments[2]), [3]);

  // The first ones that come out say how long the whole takes.
  h.db.rows.length = 0;
  provider = { asked: [], aborted: 0, read: [], each: [], questions: [] };
  const nine = await launch('image', { imageCount: 9 }, 'nueve logos de una cafetería');
  await until(() => provider.each.length === 4, 'the first four at work');
  const { wait: guessed } = (await task(nine.body.taskId)).streamState;
  assert.equal(guessed.expectedMs % 3000, 0);
  await wait(50);
  provider.each[0]();
  const told = await until(async () => {
    const { wait: now } = (await task(nine.body.taskId)).streamState;
    return now.expectedMs !== guessed.expectedMs && now;
  }, 'the time that the first one says');
  assert.equal(told.startedAt, guessed.startedAt);
  assert.ok(told.expectedMs >= 150 && told.expectedMs < guessed.expectedMs, `${told.expectedMs}`);
  await stop(nine.body.taskId);
  await ended(nine.body.taskId);

  // One that fails, is stopped or comes out in part teaches nothing.
  learned.mock.resetCalls();
  h.db.rows.length = 0;
  provider = { asked: [], aborted: 0, read: [], each: [], questions: [] };
  const half = await launch('image', { imageCount: 2 }, 'dos logos de una cafetería');
  await until(() => provider.each.length === 2, 'both at work');
  provider.each[0]();
  provider.fail();
  await ended(half.body.taskId);
  assert.equal(JSON.parse(reply().files).length, 1);
  provider = { asked: [], aborted: 0, read: [], each: [], questions: [] };
  const failing = await launch('speech');
  await until(() => provider.fail, 'the engine at work');
  provider.fail('API_ERROR');
  await ended(failing.body.taskId);
  provider.finish = null;
  const stopped = await launch('speech');
  await until(() => provider.finish, 'the engine at work');
  await stop(stopped.body.taskId);
  await ended(stopped.body.taskId);
  assert.equal(learned.mock.callCount(), 0);
});

test('Stop reaches the engine at once, from any page, and the chat says so', async () => {
  for (const kind of Object.keys(requests)) {
    h.db.rows.length = 0;
    provider.aborted = 0;
    const { body } = await launch(kind);
    await until(() => provider.finish, 'the engine at work');
    assert.equal((await stop(body.taskId)).ok, true);
    assert.equal(provider.aborted, 1, kind);
    await until(() => reply().metadata.status === 'cancelled', 'the closed card');
    assert.equal((await task(body.taskId)).status, 'cancelled');
    assert.equal(card(reply()).done, true);
    assert.deepEqual(card(reply()).artifacts, []);
    assert.equal(h.db.rows.length, 2);
    provider.finish = null;
  }
  assert.deepEqual(charged, []);
});

test('a Stop that arrives while the finished answer is being saved changes nothing', async () => {
  const { body } = await launch('speech');
  let open;
  saves = () => new Promise((resolve) => { open = resolve; });
  await until(() => provider.finish, 'the engine at work');
  provider.finish();
  await until(() => open, 'the answer being saved');
  assert.equal((await stop(body.taskId)).already, true);
  open();
  assert.equal((await ended(body.taskId)).status, 'completed');
  assert.equal(reply().metadata.status, 'completed');
  await until(() => charged.length === 1, 'the usage');
});

test('a failure says what happened without naming a company, and is never charged', async () => {
  for (const [kind, code, text] of [
    ['speech', 'API_ERROR', /No se pudo generar el audio/],
    ['speech', 'VOICESTUDIO_BUSY', /Sira Voz está ocupado/],
    ['music', 'INSUFFICIENT_CREDITS', /créditos suficientes/],
    ['music', 'MODEL_NOT_FOUND', /modelo de música elegido no está disponible/],
    ['music', 'PROMPT_REJECTED', /No se pudo generar la música/],
  ]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [] };
    const { body } = await launch(kind);
    await until(() => provider.fail, 'the engine at work');
    provider.fail(code);
    const end = await ended(body.taskId);
    assert.equal(end.status, 'error', code);
    assert.match(end.streamState.error, text);
    assert.match(card(reply()).error, text);
    assert.doesNotMatch(JSON.stringify([end, reply()]), /sk-secret-value|said no/);
  }
  assert.deepEqual(charged, []);
});

test('web page: when the chosen model cannot answer, its own words are the reply', async () => {
  provider.says = 'DeepSeek V4 Flash no pudo responder: se quedó sin saldo. No cambié de modelo.';
  const { body } = await launch('webdev');
  assert.equal((await ended(body.taskId)).status, 'error');
  assert.equal((await opened()).content, provider.says);
  assert.equal(reply().metadata.status, 'error');
  assert.deepEqual(charged, []);
});

// A picture that is already in the chat.
async function shown(width = 82, height = 31) {
  const file = path.join(h.root, 'generated-shoes.png');
  fs.writeFileSync(file, await sharp({ create: { width, height, channels: 3, background: 'red' } }).png().toBuffer());
  const { id } = await h.prisma.file.create({ data: { userId: 'owner', originalName: 'zapatillas', filename: 'generated-shoes.png', mimeType: 'image/png', size: 150, path: file, deletedAt: null } });
  say('USER', 'dibuja unas zapatillas');
  say('ASSISTANT', '/uploads/images/generated-shoes.png', [{ type: 'image', url: '/uploads/images/generated-shoes.png', fileId: id, prompt: 'unas zapatillas', operation: 'generate' }]);
  return id;
}

test('web page: what has to match a picture gets its exact colours', async () => {
  provider.instant = true;
  const { body } = await launch('webdev', { files: [await shown()] }, 'una web para mi tienda, como esta imagen');
  assert.equal((await ended(body.taskId)).status, 'completed');
  assert.match(h.generations.at(-1).context, /como esta imagen\\n\\nThe colours of the pictures, measured in them: «zapatillas»: red #FF0000 \(100 %\)\. What has to match/);
  assert.match(h.generations.at(-1).context, /"type":"image_url"/);
  assert.doesNotMatch(h.generations.at(-1).context, /no text could be read/, 'a picture is looked at, not read');
});

test('web page: it is made of its files and of what the chat says, also when it is corrected', async () => {
  const sent = (originalName, fields) => h.prisma.file.create({ data: { userId: 'owner', originalName, filename: originalName, mimeType: 'application/octet-stream', size: 150, path: path.join(h.root, originalName), extractedText: null, deletedAt: null, ...fields } });
  const { id } = await sent('carta.xlsx', { processingStage: 'extracting' });
  const plan = await sent('plano.dwg');
  setTimeout(() => h.prisma.file.update({ where: { id }, data: { processingStage: 'ready', extractedText: 'Plato;Precio\nTacu tacu de la casa;38 soles la porción' } }), 50);
  say('USER', 'Abrimos de martes a domingo.');
  say('ASSISTANT', 'Entendido.');
  provider = { ...provider, instant: true, drafts: [PAGE.replace(/<script>.*<\/script>/, ''), PAGE] };
  const goal = 'crea una web con los datos de este Excel y ese horario';
  const { body } = await launch('webdev', { files: [id, plan.id] }, goal);
  assert.equal((await ended(body.taskId)).status, 'completed');
  assert.equal(provider.asked.length, 2);
  for (const { context } of provider.asked) {
    assert.match(context, /PERSON: Abrimos de martes a domingo\.[^]*\[file «carta\.xlsx»\][^]*Tacu tacu de la casa;38[^]*\[file «plano\.dwg»\][^]*\(no text could be read from it\)[^]*REQUEST:/);
    assert.equal(context.split(goal).length, 2, 'the request is there once');
  }
});

test('image: a change shows the picture it starts from, and keeps the request that draws it again', async () => {
  const fileId = await shown();
  const edit = { fileId, operation: 'edit', replyToImage: true, chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' };
  const { status, body } = await launch('image', edit, 'quiero que estas zapatillas estén en 3d');
  assert.equal(status, 202);
  const picture = { aspectRatio: '82:31', imageCount: 1, sourceUrl: '/uploads/images/generated-shoes.png',
    request: { prompt: 'quiero que estas zapatillas estén en 3d', fileId, operation: 'edit', replyToImage: true } };
  // A page that opens the chat meanwhile receives the same as the one that asked.
  assert.deepEqual(body.metadata, { picture, kind: 'image' });
  assert.deepEqual((await opened()).metadata.picture, picture);
  assert.equal((await opened()).metadata.status, 'running');
  await until(() => provider.finish, 'the engine at work');
  // The model that words it reads what was said before, not the request twice.
  assert.match(provider.read[0], /dibuja unas zapatillas/);
  assert.equal(provider.read[0].split('quiero que estas zapatillas').length, 2);
  assert.match(provider.asked[0].prompt, /3D render/);
  provider.finish();
  await ended(body.taskId);
  const later = await opened();
  const [file] = JSON.parse(later.files);
  assert.deepEqual([file.parentFileId, file.version, file.operation], [fileId, 2, 'edit']);
  assert.deepEqual(later.metadata.picture, picture);
  await until(() => charged.length, 'the usage');
  assert.deepEqual(charged, [['owner', 'gpt-image-2', 1000]]);
});

test('image: the card shows the formats that the person wants, not every one that the words name', async () => {
  const FLYER = 'crea un flyer para mi pollería, WhatsApp y Facebook Don Pepe';
  const launched = async (formats) => {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [], questions: [], instant: true, formats };
    const { status, body } = await launch('image', { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' }, FLYER);
    assert.equal(status, 202);
    assert.equal((await ended(body.taskId)).status, 'completed');
    return { card: body.metadata.picture, saved: (await opened()).metadata.picture.imageCount, made: JSON.parse((await opened()).files).map(({ formatLabel }) => formatLabel) };
  };
  const flyer = await launched('1');
  assert.deepEqual([flyer.card.label, flyer.card.imageCount, flyer.card.formats, flyer.saved, flyer.made], ['volante · 1748 × 2480', 1, undefined, 1, ['volante · 1748 × 2480']]);
  // Without an answer, the ones that the words name.
  const both = await launched('');
  assert.deepEqual([both.card.imageCount, both.card.formats.map(({ label }) => label), both.saved, both.made], [3, both.made, 3, ['volante · 1748 × 2480', 'WhatsApp · 1080 × 1920', 'Facebook · 1080 × 1350']]);
});

test('image: every picture of a set is seen as soon as it is ready, and a Stop leaves the ones there are', async () => {
  const { body } = await launch('image', { imageCount: 3, aspectRatio: '16:9' }, 'tres gatos');
  await until(() => provider.each.length === 3, 'the three at work');
  const frames = async () => (await task(body.taskId)).streamState.pictures;
  assert.deepEqual((await frames()).map(({ aspectRatio, url }) => [aspectRatio, url]), Array(3).fill(['16:9', undefined]));
  provider.each[1]();
  const [, ready] = await until(async () => { const seen = await frames(); return seen[1].url && seen; }, 'the second one');
  assert.match(ready.url, /\/uploads\/images\/generated-/);
  // Whoever reads the events of the task sees the same.
  const { events } = await (await h.api(`/api/agent/task/${body.taskId}/events?sinceSeq=0`)).json();
  assert.equal(events.filter(({ type }) => type === 'pictures').at(-1).pictures[1].url, ready.url);

  assert.equal((await stop(body.taskId)).ok, true);
  await until(() => reply().metadata.status === 'cancelled', 'the closed answer');
  const later = await opened();
  assert.equal(later.content, 'Salieron 1 de 3. Pídeme las que faltan y las dibujo.');
  assert.deepEqual(JSON.parse(later.files).map(({ url, index, count }) => [url, index, count]), [[ready.url, 1, 1]]);
  await until(() => charged.length, 'the usage');
  assert.deepEqual(charged, [['owner', 'gpt-image-2', 1000]], 'only what was drawn');
});

// The ball is not in the first one, wherever it is looked for.
const withoutTheBall = (then = 'YES') => whoSees({
  write: 'A photorealistic cat on a rug beside a red ball, in soft window light, with a calm wall behind it and shallow depth of field.', list: 'MUST a cat\nMUST a red ball',
  look: (question, before) => (before && then === 'YES' ? '1: YES\n2: YES\n- que la pelota sea azul' : '1: YES\n2: no ball. NO: a red ball beside the cat [60,60,20,20] «falta la pelota»'),
  closer: '1: there is none. NO',
});
const seesPictures = { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' };

test('image: what is missing in it is put in its place before the person sees it, and the wait says so', async () => {
  provider.eyes = withoutTheBall();
  const { body } = await launch('image', seesPictures, 'un gato con una pelota roja');
  await until(() => provider.each.length === 1, 'the engine at work');
  const usual = (await task(body.taskId)).streamState.wait.expectedMs;
  provider.each[0]();
  await until(() => provider.each.length === 2, 'the ball being painted');
  assert.match(provider.asked[1].prompt, /^The picture is finished except for this, and only this changes:\n.*a red ball beside the cat\./);
  assert.equal((await task(body.taskId)).streamState.wait.expectedMs, 2 * usual);
  provider.each[1]();
  assert.equal((await ended(body.taskId)).status, 'completed');
  const later = await opened();
  const [file, ...more] = JSON.parse(later.files);
  assert.deepEqual([later.content, file.next, more.length], [file.url, ['Que la pelota sea azul'], 0]);
  await until(() => charged.length, 'the usage');
  assert.deepEqual(charged, [['owner', 'gpt-image-2', 1000]], 'one picture is charged');
});

test('image: what is still wrong in the best one is told, and the first button puts it right', async () => {
  Object.assign(provider, { eyes: withoutTheBall('NO'), instant: true });
  const { body } = await launch('image', seesPictures, 'un gato con una pelota roja');
  assert.equal((await ended(body.taskId)).status, 'completed');
  const later = await opened();
  assert.equal(later.content, 'Un detalle no quedó como pediste: falta la pelota. Pídemelo y lo corrijo.');
  assert.deepEqual(JSON.parse(later.files)[0].next.slice(0, 1), ['Corrige esto: falta la pelota']);
  assert.equal(provider.asked.length, 2);
});

test('image: a Stop while it is being put right leaves the one that there is', async () => {
  provider.eyes = withoutTheBall();
  const { body } = await launch('image', seesPictures, 'un gato con una pelota roja');
  await until(() => provider.each.length === 1, 'the engine at work');
  provider.each[0]();
  await until(() => provider.each.length === 2, 'the ball being painted');
  assert.equal((await stop(body.taskId)).ok, true);
  await until(() => reply().metadata.status === 'cancelled', 'the closed answer');
  const later = await opened();
  assert.equal(later.content, 'Un detalle no quedó como pediste: falta la pelota. Pídemelo y lo corrijo.');
  assert.equal(JSON.parse(later.files).length, 1);
  await until(() => charged.length, 'the usage');
  assert.deepEqual(charged, [['owner', 'gpt-image-2', 1000]]);
});

test('image: one that is slow to be saved does not take away the others when they press Stop', async () => {
  const { body } = await launch('image', { imageCount: 3 }, 'tres gatos');
  await until(() => provider.each.length === 3, 'the three at work');
  provider.each[1]();
  await until(async () => (await task(body.taskId)).streamState.pictures[1].url, 'the second one ready');
  const { create } = h.prisma.file;
  let free;
  const slow = new Promise((resolve) => { free = resolve; });
  let saving = false;
  h.prisma.file.create = async (input) => { saving = true; await slow; return create(input); };
  try {
    provider.each[2]();
    await until(() => saving, 'the third one being saved');
    assert.equal((await stop(body.taskId)).ok, true);
    await until(() => reply().metadata.status === 'cancelled', 'the closed answer', 900);
    const later = await opened();
    assert.deepEqual([JSON.parse(later.files).length, later.content], [1, 'Salieron 1 de 3. Pídeme las que faltan y las dibujo.']);
  } finally {
    h.prisma.file.create = create;
    free();
  }
});

test('image: one that is painted and takes a few seconds to be written, as in 4K, is not lost with a Stop', async () => {
  provider.eyes = withoutTheBall();
  const { create } = h.prisma.file;
  h.prisma.file.create = async (input) => { await wait(2300); return create(input); };
  try {
    const { body } = await launch('image', seesPictures, 'un gato con una pelota roja');
    await until(() => provider.each.length === 1, 'the engine at work');
    provider.each[0]();
    await until(() => provider.each.length === 2, 'the ball being painted');
    assert.equal((await stop(body.taskId)).ok, true);
    await until(() => reply().metadata.status === 'cancelled', 'the closed answer', 900);
    assert.equal(JSON.parse((await opened()).files).length, 1);
  } finally { h.prisma.file.create = create; }
});

test('image: the one that is wrong is painted again only when the ones that wait for it have time too', async () => {
  const now = Date.now;
  let later = 0;
  Date.now = () => now() + later;
  try {
    for (const [seconds, paintings] of [[60, 3], [200, 2]]) {
      later = 0;
      Object.assign(provider, { each: [], asked: [], eyes: whoSees({
        write: 'A photorealistic cat on a rug beside a red ball, in soft window light, with a calm wall behind it and shallow depth of field.', list: 'MUST a red ball',
        look: (question, before) => (before ? '1: YES\n2: YES' : '1: no ball. NO: a red ball [60,60,20,20] «falta la pelota»'), closer: '1: there is none. NO',
      }) });
      const { body } = await launch('image', seesPictures, 'un gato con una pelota roja, para historia de Instagram y para portada de Facebook');
      for (let done = 0; done < paintings; done += 1) {
        await until(() => provider.each.length > done, `painting ${done + 1} of ${paintings}, of ${seconds} s each`);
        later += seconds * 1000;
        provider.each[done]();
      }
      assert.equal((await ended(body.taskId)).status, 'completed');
      assert.deepEqual([provider.each.length, JSON.parse((await opened()).files).length], [paintings, 2], `${seconds} s each`);
    }
  } finally { Date.now = now; }
});

test('3D model: it is drawn, built and kept in its chat, and what is asked next changes that same one', async () => {
  Object.assign(provider, { instant: true, models: 'TITLE: Zorro con mochila\nMAKE: SOLID\nPICTURE: NONE | a red fox with a green backpack\nSIZE: 25\nFORMAT: STL\nREPLY: Aquí está tu zorro, listo para imprimir.' });
  const { status, body } = await launch('model3d', {}, 'un zorro con mochila en 3D para imprimir');
  assert.equal(status, 202);
  assert.deepEqual([body.metadata.kind, card(body).steps[0].label], ['model3d', 'Modelando en 3D']);
  assert.equal((await ended(body.taskId)).status, 'completed');
  const later = await opened();
  assert.equal(later.content, 'Aquí está tu zorro, listo para imprimir.');
  const [model, print] = JSON.parse(later.files);
  assert.deepEqual([model.type, model.title, model.name, model.mimeType, model.made], ['model3d', 'Zorro con mochila', 'zorro-con-mochila.glb', 'model/gltf-binary', { make: 'solid', size: 25 }]);
  assert.match(model.url, /^\/uploads\/images\/generated-.*\.glb$/);
  assert.ok(model.pictureId && model.posterUrl, 'the picture that it was built from is kept');
  assert.deepEqual([print.type, print.name], ['document', 'zorro-con-mochila.stl']);
  assert.deepEqual(provider.asked.map((job) => (job.sides ? 'build' : 'draw')), ['draw', 'build']);
  await until(() => charged.length, 'the usage');
  assert.deepEqual(charged, [['owner', 'model-3d', 2000]]);

  // The menu of the viewer gives it in the other types of file, only to its owner.
  const file = (path) => h.api(`/api/ai/generate-3d/${path}`);
  const obj = await file(`${model.fileId}/obj`);
  assert.deepEqual([obj.status, obj.headers.get('content-disposition')], [200, 'attachment; filename="zorro-con-mochila.obj"']);
  assert.match(await obj.text(), /^v /m);
  assert.deepEqual([(await file('another/stl')).status, (await file(`${model.fileId}/exe`)).status], [404, 400]);

  provider.models = 'MAKE: SAME\nSIZE: 10\nREPLY: Ahora mide 10 cm.';
  const next = await launch('model3d', {}, 'que mida 10 cm');
  await ended(next.body.taskId);
  assert.match(provider.questions.at(-1), /There is a 3D model in the chat:\n«Zorro con mochila», SOLID, 25 cm long, made from image 1/);
  const [smaller] = JSON.parse((await opened()).files);
  assert.deepEqual([smaller.title, smaller.made.size, smaller.pictureId], ['Zorro con mochila', 10, model.pictureId]);
  assert.equal(provider.asked.length, 2, 'nothing is drawn nor built again');
  assert.equal(charged.length, 1);
});

/** A picture of the chat with a shape in it. */
async function shownDrawing() {
  const fileId = await shown();
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#fff"/><path d="M40 40h200v50H100v70H40z" fill="#14234B"/></svg>')).png().toFile(path.join(h.root, 'generated-shoes.png'));
  return fileId;
}

test('3D model: the picture that is replied to is raised as it is, and made again it is the same request', async () => {
  const fileId = await shownDrawing();
  Object.assign(provider, { instant: true, models: 'TITLE: Zapatillas\nMAKE: FLAT\nPICTURE: 1 | ASIS\nFORMAT: STL\nREPLY: Tus zapatillas en relieve.\n\nTITLE: Taza\nMAKE: SOLID\nPICTURE: NONE | a white mug' });
  provider.withoutMaker = false;
  const { body } = await launch('model3d', { repliedId: fileId, fileIds: [fileId] }, 'esta en 3D y una taza en 3D');
  assert.equal(body.metadata.request.repliedId, fileId);
  await until(() => provider.asked.length, 'the mug being drawn');
  await ended(body.taskId);
  assert.match(provider.questions.at(-1), /Image 1: the one that the person is replying to, drawn in this chat for «unas zapatillas»/);
  assert.doesNotMatch(provider.questions.at(-1), /Image 2:/, 'it came with the message too, and is one picture');
  const question = h.db.rows.findLast(({ role }) => role === 'USER');
  assert.deepEqual(JSON.parse(question.files).map(({ fileId: id, url }) => [id, url]), [[fileId, '/uploads/images/generated-shoes.png']], 'its question shows it from where it is');
  const first = await opened();
  const made = JSON.parse(first.files).filter(({ type }) => type === 'model3d');
  assert.deepEqual(made.map(({ title }) => title), ['Zapatillas', 'Taza']);
  assert.equal(made[0].pictureId, fileId, 'the same picture is not kept twice');
  assert.equal(made[1].made.make, 'solid');

  // Drawn again from its question: it says the same again, and the question is not written twice.
  const again = await launch('model3d', { repliedId: fileId, userMessageId: body.userMessageId }, 'esta en 3D y una taza en 3D');
  assert.equal(again.body.userMessageId, body.userMessageId);
  await ended(again.body.taskId);
  assert.match(provider.questions.at(-1), /Image 1: the one that the person is replying to/);
  assert.doesNotMatch(provider.questions.at(-1), /There is a 3D model in the chat|There are \d+ 3D models/);
});

test('3D model: what cannot be made is named beside what could', async () => {
  const fileId = await shownDrawing();
  Object.assign(provider, { instant: true, withoutMaker: true, models: 'TITLE: Zapatillas\nMAKE: FLAT\nPICTURE: 1 | ASIS\nREPLY: Tus zapatillas en relieve.\n\nTITLE: Taza\nMAKE: SOLID\nPICTURE: NONE | a white mug' });
  const { body } = await launch('model3d', { repliedId: fileId }, 'esta en 3D y una taza en 3D');
  await ended(body.taskId);
  const { content, files } = await opened();
  assert.match(content, /^Tus zapatillas en relieve\.\n\nFaltó «Taza»\. No pude crear el modelo 3D: el servicio que les da volumen/);
  assert.equal(JSON.parse(files).length, 1);
  await until(() => titles.length, 'the end');
  assert.deepEqual(charged, [], 'a drawing that is raised here costs nothing');
});

test('3D model: what is missing is asked for, and what cannot be made is said before it is drawn', async () => {
  Object.assign(provider, { instant: true, models: 'ASK: ¿Me adjuntas tu logo? Con él hago el modelo.' });
  const asked = await launch('model3d', {}, 'mi logo en 3D');
  await ended(asked.body.taskId);
  const later = await opened();
  assert.deepEqual([later.content, JSON.parse(later.files || '[]')], ['¿Me adjuntas tu logo? Con él hago el modelo.', []]);

  Object.assign(provider, { withoutMaker: true, models: 'TITLE: Zorro\nMAKE: SOLID\nPICTURE: NONE | a red fox' });
  const refused = await launch('model3d', {}, 'un zorro en 3D');
  const end = await ended(refused.body.taskId);
  assert.notEqual(end.status, 'completed');
  assert.match(JSON.stringify(await opened()), /el servicio que les da volumen a las cosas no está disponible/);
  assert.deepEqual([provider.asked.length, charged.length], [0, 0]);
});

test('image: an earlier one comes back as it was, without drawing or charging', async () => {
  const fileId = await shown();
  say('USER', 'en azul');
  say('ASSISTANT', '/uploads/images/blue.png', [{ type: 'image', url: '/uploads/images/blue.png', fileId: 'blue', prompt: 'en azul', operation: 'edit' }]);
  const { status, body } = await launch('image', { fileId, operation: 'again' }, 'vuelve a la anterior');
  assert.equal(status, 202);
  // Its card is the picture, not a place where one is being drawn.
  assert.deepEqual([body.metadata.picture.url, body.metadata.picture.sourceUrl], ['/uploads/images/generated-shoes.png', undefined]);
  assert.equal((await ended(body.taskId)).status, 'completed');
  const later = await opened();
  const [file] = JSON.parse(later.files);
  assert.match(later.content, /Lo que pidas ahora será sobre esta imagen/);
  assert.deepEqual([file.type, file.fileId, file.url, file.prompt, file.width, file.height], ['image', fileId, '/uploads/images/generated-shoes.png', 'unas zapatillas', 82, 31]);
  assert.deepEqual([provider.asked.length, charged], [0, []]);
  const lost = await launch('image', { fileId: 'nobody', operation: 'again' }, 'vuelve a la anterior');
  assert.deepEqual([lost.status, lost.body.code], [400, 'image_source_required']);
});

test('image: drawn again from its own question, without writing it twice', async () => {
  const row = say('USER', 'un gato astronauta');
  provider.instant = true;
  const { body } = await launch('image', { userMessageId: row.id }, 'un gato astronauta');
  assert.equal(body.userMessageId, row.id);
  await ended(body.taskId);
  assert.deepEqual(h.db.rows.map(({ id, role }) => [id, role]), [[row.id, 'USER'], [body.assistantMessageId, 'ASSISTANT']]);
});

test('image: what was painted over a zone is not kept, only where it is', async () => {
  const fileId = await shown(80, 40);
  const mask = await sharp({ create: { width: 80, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
    .composite([{ input: Buffer.from('<svg width="20" height="20"><rect width="20" height="20"/></svg>'), left: 40, top: 10, blend: 'dest-out' }]).png().toBuffer();
  const { body } = await launch('image', { fileId, operation: 'edit', maskDataUrl: `data:image/png;base64,${mask.toString('base64')}`, userText: 'ponle un lazo' }, 'ponle un lazo. Solo en la zona marcada.');
  const { request } = body.metadata.picture;
  assert.equal(question().at(-1).content, 'ponle un lazo');
  assert.equal(request.maskDataUrl, undefined);
  assert.deepEqual([request.prompt, request.userText], ['ponle un lazo. Solo en la zona marcada.', 'ponle un lazo']);
  assert.deepEqual(request.selection, { x: 50, y: 25, width: 25, height: 50 });
  await stop(body.taskId);
});

test('image: a failure names the model and why, without the text of its provider', async () => {
  for (const [message, content] of [
    ['insufficient_quota: engine sk-secret-value said no', /no pudo generar la imagen: su proveedor no tiene saldo ahora/],
    ['engine sk-secret-value said no', /No se pudo crear la imagen/],
  ]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [], says: message };
    const { body } = await launch('image');
    const end = await ended(body.taskId);
    assert.equal(end.status, 'error');
    assert.match(reply().content, content);
    assert.equal(reply().metadata.picture.request.prompt, 'Buenos días, equipo.');
    assert.doesNotMatch(JSON.stringify([end, reply()]), /sk-secret-value|said no/);
  }
  assert.deepEqual(charged, []);
});

test('research: whoever opens the chat sees how far it is, and later its report with every source', async () => {
  const { body } = await launch('research', {}, 'dame 2 artículos sobre energía solar');
  await until(() => provider.finish, 'the indexes at work');
  assert.deepEqual(provider.asked[0], { query: 'dame 2 artículos sobre energía solar', topK: 2, target: 24, batchSize: 8,
    providers: undefined, language: undefined, discipline: undefined, resolveDois: undefined, mailto: undefined });
  const steps = async (since) => (await (await h.api(`/api/agent/task/${body.taskId}/events?sinceSeq=${since}`)).json())
    .events.filter(({ type }) => type === 'research').map(({ seq, step }) => ({ seq, ...step }));
  const [start, batch, failed, ...rest] = await steps(0);
  assert.deepEqual(rest, []);
  assert.deepEqual([start.type, start.query, start.topK], ['start', 'dame 2 artículos sobre energía solar', 2]);
  assert.deepEqual([batch.provider, batch.totalCollected, batch.sources.length], ['openalex', 4, 5]);
  const { abstract, ...shownSource } = SOURCE;
  assert.deepEqual(batch.sources[0], shownSource);
  assert.deepEqual([failed.provider, failed.error], ['crossref', 'No se pudo completar esta etapa.']);
  provider.finish();
  await ended(body.taskId);
  // Only what came after what was already read.
  const after = await steps(failed.seq);
  assert.deepEqual(after.map(({ type }) => type), ['systematic_review', 'selected', 'summary']);
  assert.deepEqual([after[0].certainty.level, after[0].screeningDecisions, after[2].markdown], ['low', undefined, undefined]);
  const { metadata } = await opened();
  assert.deepEqual([metadata.kind, metadata.displayGoal, metadata.request], ['research', 'dame 2 artículos sobre energía solar', { topK: 2, target: 24, batchSize: 8 }]);
  assert.deepEqual([metadata.selectedSources, metadata.stats], [[SOURCE], STATS]);
});

test('research: «5 artículos más sobre eso» looks for the topic of the chat, without the ones already given', async () => {
  const given = [{ doi: '10.1000/a', title: 'El sol' }];
  h.db.rows.push(
    { id: 'q-0', chatId: 'chat-1', role: 'USER', content: 'dame 2 artículos sobre energía solar', files: null, metadata: {}, timestamp: new Date(Date.now() - 60_000) },
    { id: 'a-0', chatId: 'chat-1', role: 'ASSISTANT', content: '## Energía solar', files: null, metadata: { selectedSources: given }, timestamp: new Date(Date.now() - 50_000) },
  );
  const goal = 'dame 5 artículos más sobre eso';
  const { status, body } = await launch('research', { topic: '5 artículos sobre energía solar', others: true }, goal);
  assert.equal(status, 202);
  await until(() => provider.asked.length, 'the search');
  assert.deepEqual([provider.asked[0].query, provider.asked[0].given], ['5 artículos sobre energía solar', given]);
  // The chat keeps the words of the person, and what was asked for it to be made again.
  assert.equal(question().at(-1).content, goal);
  assert.deepEqual(reply().metadata.request, { topK: 2, target: 24, batchSize: 8, topic: '5 artículos sobre energía solar', others: true });
  await stop(body.taskId);
  // What leaves is what is checked.
  for (const [topic, goes] of [['artículos de persona@correo.example', 400], ['a'.repeat(501), 400]]) {
    assert.equal((await launch('research', { topic })).status, goes);
  }
});

test('research: without a report there is no answer, and nobody reads the cause', async () => {
  for (const end of [() => provider.fail(), () => { provider.report = ' '; provider.finish(); }]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [] };
    const { body } = await launch('research');
    await until(() => provider.finish, 'the indexes at work');
    end();
    const closed = await ended(body.taskId);
    assert.deepEqual([closed.status, closed.streamState.errorCode], ['error', 'E_RESEARCH']);
    assert.match(card(reply()).error, /No se pudo completar la búsqueda académica/);
    assert.deepEqual([reply().metadata.request, reply().metadata.selectedSources], [{ topK: 2, target: 24, batchSize: 8 }, undefined]);
    assert.doesNotMatch(JSON.stringify([closed, reply()]), /sk-secret-value|said no/);
  }
});

test('a reply that its chat could not keep is never called finished', async () => {
  for (const kind of ['research', 'image']) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [] };
    let refused = 0;
    saves = (row, data) => { if (data.metadata.status === 'completed') { refused += 1; throw new Error('database sk-secret-value'); } };
    const { body } = await launch(kind);
    await until(() => provider.finish, 'the work');
    provider.finish();
    const closed = await ended(body.taskId);
    assert.deepEqual([refused, closed.status, closed.streamState.errorCode], [1, 'error', 'E_MESSAGE_PERSISTENCE']);
    assert.match(card(reply()).error, /No se pudo confirmar el guardado/);
    assert.ok(reply().metadata.request || reply().metadata.picture, 'it can be asked for again');
    assert.deepEqual([charged, titles], [[], []]);
    assert.doesNotMatch(JSON.stringify([closed, reply()]), /sk-secret-value/);
  }
});

test('research: a private address never reaches an index', async () => {
  const { status, body } = await launch('research', {}, 'artículos de persona@correo.example');
  assert.equal(status, 400);
  assert.match(body.error, /Quita direcciones, enlaces y datos privados/);
  assert.equal(h.db.rows.length + provider.asked.length, 0);
});

// A message that is already in the chat.
const say = (role, content, files = null) => {
  const row = { id: `said-${count += 1}`, chatId: 'chat-1', role, content, files: files && JSON.stringify(files), deletedAt: null, metadata: null, timestamp: new Date() };
  h.db.rows.push(row);
  return row;
};
const asked = () => provider.asked.at(-1).messages.at(-1).content;
async function make(kind, goal, fields) {
  provider.instant = true;
  const { body } = await launch(kind, fields, goal);
  await ended(body.taskId);
  return body;
}

test('a chart is made from what the chat says, and «cámbiale el color» changes that same chart', async () => {
  say('USER', 'En enero vendí 10 y en febrero 20.\nEl resto del año, nada.');
  say('ASSISTANT', 'Entendido.');
  await make('viz', 'haz un gráfico con esos datos');
  assert.match(asked(), /PERSON: En enero vendí 10 y en febrero 20\.\nEl resto del año, nada\.\n\nASSISTANT: Entendido\./);
  assert.match(asked(), /REQUEST:\nhaz un gráfico con esos datos\n/);
  assert.doesNotMatch(asked(), /IN VIEW/);
  assert.equal(asked().split('haz un gráfico con esos datos').length, 2, 'the question is not part of what was said before it');

  provider.piece = { ...BARS, title: 'Ventas en rojo' };
  await make('viz', 'cámbiale el color a rojo');
  assert.ok(asked().includes(`THE CHART OR DIAGRAM IN VIEW (the JSON you answered for it):\n${JSON.stringify(BARS)}`));
  assert.match(asked(), /only what was asked changes/);
  assert.equal(JSON.parse(reply().files)[0].title, 'Ventas en rojo');
  assert.equal(h.db.rows.length, 6, 'the first chart is still there');

  // Another kind of thing takes the data of the chart, not its form.
  await make('artifact', 'conviértelo en una calculadora');
  assert.match(asked(), /THE CHART OR DIAGRAM IN VIEW \(its data\):/);
  assert.doesNotMatch(asked(), /only what was asked changes/);
});

test('a question about a chart is answered by the chat with its data', async () => {
  say('USER', 'haz un gráfico de mis ventas');
  const { payload, ...chart } = BARS;
  say('ASSISTANT', '**Ventas**', [{ type: 'viz', ...chart, ...payload }]);
  provider.instant = true;
  const res = await h.generate({ model: 'deepseek-v4-flash', provider: 'DeepSeek', streamId: 'about', idempotencyKey: 'about', chatId: 'chat-1', prompt: '¿qué mes vendió más?' });
  await res.text();
  const { context } = h.generations.at(-1);
  assert.match(context, /chart or diagram «Ventas», made in this answer/);
  assert.match(context, /\[10,20\]/);
  assert.doesNotMatch(context, /Attached file: undefined/);
});

test('a question that is sent again is answered with what came before it', async () => {
  say('USER', 'En enero vendí 10.');
  say('ASSISTANT', 'Entendido.');
  const again = say('USER', 'hazlo en líneas');
  say('ASSISTANT', 'Una respuesta que ya no está en la página.', [{ type: 'viz', format: 'mermaid', title: 'Otra', code: 'graph TD' }]).deletedAt = new Date();
  await make('viz', 'hazlo en líneas', { regenerate: true, userMessageId: again.id });
  assert.match(asked(), /CONVERSATION SO FAR[^]*PERSON: En enero vendí 10\.\n\nASSISTANT: Entendido\.\n\nREQUEST:\nhazlo en líneas\n/);
  assert.doesNotMatch(asked(), /IN VIEW|PERSON: hazlo en líneas/);
  assert.equal(question().filter(({ content }) => content === 'hazlo en líneas').length, 1);
});

test('when the chosen model cannot make it, the reply names that model and why, and nothing is charged', async () => {
  for (const [kind, status, why] of [['viz', 402, /DeepSeek V4 Flash no pudo responder: .*saldo/], ['plan', 401, /DeepSeek V4 Flash no pudo responder/], ['math', 500, /DeepSeek V4 Flash no pudo responder/]]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, read: [], each: [] };
    const { body } = await launch(kind);
    await until(() => provider.fail, 'the model at work');
    provider.fail(status);
    assert.equal((await ended(body.taskId)).status, 'error', kind);
    assert.match(reply().content, why);
    assert.doesNotMatch(JSON.stringify(reply()), /sk-secret-value|said no/);
    assert.equal(provider.asked.length, 1, 'asked once, and to nobody else');
  }
  // An answer that draws nothing is not delivered as if it did.
  for (const [kind, piece] of [['viz', { ...BARS, payload: {} }], ['plan', { ...PIECES.plan, walls: [] }], ['artifact', { ...PIECES.artifact, jsx: '<div/>' }]]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, instant: true, piece };
    const { body } = await launch(kind);
    assert.equal((await ended(body.taskId)).status, 'error', kind);
    assert.match(reply().content, /formato inválido/);
    assert.equal(reply().files ?? null, null);
  }
  assert.deepEqual(charged, []);
});

test('a page opened before this version is told to reload, and nothing is asked or saved', async () => {
  for (const kind of Object.keys(PIECES)) {
    const { status, body } = await launch(kind, { background: undefined });
    assert.deepEqual([status, body.code], [409, 'page_outdated']);
    assert.match(body.error, /Recarga la página/);
  }
  assert.equal(h.db.rows.length + provider.asked.length, 0);
});

test('the page of plans has no chat: it waits for its drawing', async () => {
  Object.assign(provider, { instant: true, piece: PIECES.plan });
  const draw = () => h.post('/api/plan/generate', { brief: 'Una casa de un ambiente', model: 'deepseek-v4-flash' });
  const res = await draw();
  const { plan, dxf } = await res.json();
  assert.deepEqual([res.status, plan.title, h.db.rows.length], [200, 'PLANTA BAJA', 0]);
  assert.match(dxf, /EOF/);
  provider.piece = { ...PIECES.plan, walls: [] };
  const failed = await draw();
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /formato inválido/);
});

test('web page: the model that wrote it corrects it, and a correction that fails leaves the first version', async () => {
  const draft = PAGE.replace(/<script>.*<\/script>/, '').replace('Café Luna', 'Primera versión');
  for (const [drafts, title] of [[[draft, PAGE], /Café Luna/], [[draft, null], /Primera versión/], [[draft, '<p>roto</p>'], /Primera versión/]]) {
    h.db.rows.length = 0;
    provider = { asked: [], aborted: 0, instant: true, drafts };
    const { body } = await launch('webdev');
    assert.equal((await ended(body.taskId)).status, 'completed');
    assert.match(reply().content, title);
    assert.equal(provider.asked.length, 2);
    assert.match(provider.asked[1].context, /Primera versión[^]*missing_script|missing_script[^]*Primera versión/);
  }
});

test('a server that restarts closes the card instead of leaving it working for ever', async () => {
  const { body } = await launch('music');
  await until(() => provider.finish, 'the engine at work');
  await direct.closeDirectTasks({ graceMs: 5 });
  assert.equal(provider.aborted, 1);
  assert.equal((await task(body.taskId)).status, 'error');
  assert.match(card(reply()).error, /El servidor se reinició antes de terminar/);
  assert.deepEqual(charged, []);

  // What is almost ready is let finish.
  h.db.rows.length = 0;
  provider = { asked: [], aborted: 0, read: [], each: [] };
  const second = await launch('music');
  await until(() => provider.finish, 'the engine at work');
  setTimeout(() => provider.finish(), 30);
  await direct.closeDirectTasks({ graceMs: 2000 });
  assert.equal((await task(second.body.taskId)).status, 'completed');
});

test('the same request sent twice makes one answer', async () => {
  const [one, two] = await Promise.all([
    launch('speech', { idempotencyKey: 'twice' }), launch('speech', { idempotencyKey: 'twice' }),
  ]);
  assert.deepEqual([one.status, two.status], [202, 202]);
  assert.equal(one.body.taskId, two.body.taskId);
  assert.equal(one.body.assistantMessageId, two.body.assistantMessageId);
  await until(() => provider.finish, 'the engine at work');
  assert.equal(provider.asked.length, 1);
  assert.equal(h.db.rows.length, 2);
  // Another text with the same key is not the same request.
  const other = await launch('speech', { idempotencyKey: 'twice' }, 'Otro texto.');
  assert.equal(other.status, 409);
  provider.finish();
  await ended(one.body.taskId);
  await until(() => charged.length === 1, 'the usage');
});

test('a request that cannot start leaves nothing in the chat, and says so again if repeated', async () => {
  h.db.chats.delete('chat-2');
  for (const kind of ['speech', 'webdev']) {
    for (let i = 0; i < 2; i += 1) {
      const { status, body } = await launch(kind, { chatId: 'chat-2', idempotencyKey: `gone-${kind}` });
      assert.equal(status, 404, kind);
      assert.equal(body.taskId, undefined);
    }
  }
  assert.equal(h.db.rows.length, 0);
  assert.equal(provider.asked.length, 0);
  // A refusal gives its place back.
  provider.instant = true;
  for (let i = 0; i < 6; i += 1) {
    const { status, body } = await launch('speech');
    assert.equal(status, 202);
    await ended(body.taskId);
  }
});

test('three at once for each person: the fourth waits its turn, and Stop frees a place', async () => {
  const three = [];
  for (const kind of ['speech', 'music', 'webdev']) three.push((await launch(kind)).body.taskId);
  await until(() => provider.asked.length === 3, 'the three engines at work');
  const fourth = await launch('speech');
  assert.deepEqual([fourth.status, fourth.body.code], [429, 'inflight_cap']);
  assert.match(fourth.body.error, /[a-z]/);
  assert.equal(h.db.rows.length, 6, 'nothing of the fourth is left in the chat');
  assert.equal((await stop(three.shift())).ok, true);
  const again = await launch('speech');
  assert.equal(again.status, 202);
  for (const id of [...three, again.body.taskId]) await stop(id);
});

for (const [kind, chosen] of [
  ['speech', { language: 'Spanish', voiceId: 'v-1', stability: 40, voiceSettings: { stability: 0.4 } }],
  ['music', { durationSeconds: 20, style: 'Cumbia' }],
  ['webdev'],
]) test(`${kind}: a question already in the chat is asked again where it is, and the card keeps what was chosen`, async () => {
  h.db.rows.push({ id: 'asked', chatId: 'chat-1', role: 'USER', content: 'Buenas tardes, equipo.', deletedAt: null, files: null,
    metadata: { source: 'agent-task-user', taskId: 'an-old-task', fileIds: [] }, timestamp: new Date() });
  provider.instant = true;
  const { status, body } = await launch(kind, { ...chosen, regenerate: true, userMessageId: 'asked' }, 'Buenas tardes, equipo.');
  assert.equal(status, 202);
  assert.equal(body.userMessageId, 'asked');
  assert.equal(body.metadata.kind, kind);
  await ended(body.taskId);
  assert.deepEqual(h.db.rows.map(({ id, role }) => [id, role]), [['asked', 'USER'], [body.assistantMessageId, 'ASSISTANT']]);
  assert.equal(question()[0].content, 'Buenas tardes, equipo.');
  assert.match(JSON.stringify(provider.asked[0]), /Buenas tardes, equipo\./);
  assert.deepEqual(publicTaskMetadata(h.db.rows[1].metadata).request, chosen);
});

// Luis, 2026-12-25: «no puede perder el contexto de nuestro hilo de conversación».
test('a change of a song is made from all that was asked for it, and each one remembers it', async () => {
  const model = { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' };
  const sing = async (goal, whole = null) => {
    provider.whole = whole;
    const { body } = await launch('music', model, goal);
    assert.equal((await ended(body.taskId)).status, 'completed');
    return [provider.asked.at(-1).prompt, card(reply()).artifacts[0]];
  };
  provider.instant = true;
  const [first] = await sing('crea una canción triste sobre el mar');
  assert.match(first, /^crea una canción triste sobre el mar/);
  assert.deepEqual(provider.questions, [], 'nothing was said before');

  const [second, happier] = await sing('más alegre', 'AGAIN\nUna canción alegre sobre el mar, en español.');
  assert.match(second, /^Una canción alegre sobre el mar, en español\./);
  // The chat keeps the person's own words, and the song all that it was asked to be.
  assert.deepEqual([question().at(-1).content, happier.brief], ['más alegre', 'Una canción alegre sobre el mar, en español.']);
  assert.match(provider.questions[0], /\[song: «crea una canción triste sobre el mar»\]/);
  assert.equal(provider.questions[0].split('más alegre').length, 2, 'its own question is not what was said before');

  // «más alegre» twice in a row, and with a model that says nothing.
  const [third] = await sing('más alegre', 'no lo sé');
  assert.match(third, /^Una canción alegre sobre el mar, en español\.\nmás alegre/);
  assert.match(provider.questions[1], /\[song: «Una canción alegre sobre el mar, en español\.»\]/);

  // The question of the second one, edited: it is read with what came before it.
  const [, , , , edited] = h.db.rows;
  provider.whole = 'AGAIN\nUna canción muy alegre sobre el mar.';
  const { body } = await launch('music', { ...model, userMessageId: edited.id }, 'mucho más alegre');
  await ended(body.taskId);
  assert.match(provider.asked.at(-1).prompt, /^Una canción muy alegre sobre el mar\./);
  assert.equal(provider.questions[2].includes('mucho más alegre'), true);
});

test('a new work follows the notes of how they like it, and says what was kept this time', async (t) => {
  const styles = require('../src/services/style-notes');
  process.env.SIRAGPT_USER_SKILLS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'styles-'));
  t.after(() => {
    fs.rmSync(process.env.SIRAGPT_USER_SKILLS_DIR, { recursive: true, force: true });
    delete process.env.SIRAGPT_USER_SKILLS_DIR;
  });
  for (const [kind, note] of [['music', 'Voz de mujer.'], ['charts', 'Barras azul marino #14234B.'], ['web', 'Fondo oscuro.']]) {
    await styles.keepStyle({ userId: 'owner', kind, add: [note] });
  }
  const learned = [];
  const noted = { kind: 'music', skill: 'mi-estilo-canciones', title: 'Mi estilo de canciones', notes: ['Siempre en bachata.'] };
  t.mock.method(styles, 'learn', async ({ kind, asked, goesOn }) => {
    learned.push([kind, asked, await goesOn]);
    return /^siempre/.test(asked) ? noted : null;
  });
  provider.instant = true;
  const model = { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' };
  const make = async (kind, goal, fields) => {
    const { body } = await launch(kind, fields, goal);
    assert.equal((await ended(body.taskId)).status, 'completed');
    return opened();
  };

  provider.whole = 'NEW\nUna bachata sobre el mar, con voz de mujer.';
  const song = await make('music', 'siempre en bachata: una canción sobre el mar', model);
  assert.match(provider.questions[0], /<notes>\n- Voz de mujer\.\n<\/notes>/, 'also when nothing was said before');
  assert.match(provider.asked.at(-1).prompt, /^Una bachata sobre el mar, con voz de mujer\./);
  assert.deepEqual(song.metadata.styleNoted, { title: noted.title, notes: noted.notes }, 'the page can say it');

  provider.whole = 'AGAIN\nUna bachata alegre sobre el mar, con voz de mujer.';
  assert.equal((await make('music', 'más alegre', model)).metadata.styleNoted, undefined);

  await make('viz', 'un gráfico de barras de las ventas de enero, 10, y febrero, 20');
  const chart = JSON.stringify(provider.asked.at(-1).messages);
  assert.match(chart, /- Barras azul marino #14234B\./);
  assert.doesNotMatch(chart, /They are for a new one/);
  await make('viz', 'cámbiale el color a rojo');
  assert.match(JSON.stringify(provider.asked.at(-1).messages), /They are for a new one: a change keeps what the last one already is/);

  await make('webdev', 'una página para mi café');
  assert.match(h.generations.at(-1).context, /- Fondo oscuro\./);
  provider.piece = PIECES.math;
  await make('math', 'cuánto es 2 + 2');
  assert.deepEqual(learned, [
    ['music', 'siempre en bachata: una canción sobre el mar', false],
    ['music', 'más alegre', true],
    ['charts', 'un gráfico de barras de las ventas de enero, 10, y febrero, 20', false],
    ['charts', 'cámbiale el color a rojo', true],
    ['web', 'una página para mi café', undefined],
    [undefined, 'cuánto es 2 + 2', false],
  ]);
});

test('a voice says what it is told to say, never the order, and takes as long as that', async (t) => {
  const learned = t.mock.method(require('../src/services/wait-times').waitTimes, 'measured');
  provider.instant = true;
  const hears = async (goal, fields = {}) => {
    const { body } = await launch('speech', fields, goal);
    assert.equal((await ended(body.taskId)).status, 'completed');
    return provider.asked.at(-1).text;
  };
  assert.equal(await hears('crea un audio que diga: Hola a todos'), 'Hola a todos');
  provider.whole = 'AGAIN\nHello everyone';
  const model = { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' };
  assert.equal(await hears('ahora en inglés', model), 'Hello everyone');
  assert.match(provider.questions[0], /\[audio: «Hola a todos»\]/);
  // A text to be read is read as it is, and nobody is asked about it.
  assert.equal(await hears('Hola, bienvenidos a mi canal.', model), 'Hola, bienvenidos a mi canal.');
  assert.equal(provider.questions.length, 1);
  provider.whole = `AGAIN\n${'Había una vez un faro. '.repeat(110)}`;
  await hears('ahora en francés', model);
  assert.deepEqual(learned.mock.calls.map((call) => call.arguments[2]), [1, 1, 1, 3]);
});

test('Stop while the request is being read asks no engine for it', async () => {
  provider.instant = true;
  await ended((await launch('music', {}, 'crea una canción sobre el mar')).body.taskId);
  let read;
  provider.reading = new Promise((resolve) => { read = resolve; });
  provider.whole = 'AGAIN\nUna canción alegre sobre el mar.';
  const { body } = await launch('music', { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' }, 'más alegre');
  await until(() => provider.questions.length, 'the question');
  assert.equal((await stop(body.taskId)).ok, true);
  read();
  await until(() => reply().metadata.status === 'cancelled', 'the closed card');
  await wait(30);
  assert.equal(provider.asked.length, 1);
});

test('the engine receives the whole text', async () => {
  const text = `${'Una frase larga que se lee en voz alta. '.repeat(110)}Fin.`;
  provider.instant = true;
  const { body } = await launch('speech', {}, text);
  await ended(body.taskId);
  assert.equal(provider.asked[0].text, text);
  assert.equal(question()[0].content, text);
});

test('a page of an earlier version still gets the finished answer in the same request', async () => {
  provider.instant = true;
  for (const kind of ['speech', 'music']) {
    const { status, body } = await launch(kind, { background: undefined, idempotencyKey: undefined });
    assert.equal(status, 200, kind);
    assert.equal(body.taskId, undefined);
    assert.equal(body.artifact.kind, kind);
    assert.match(body.content, /^```agent-task-state/);
  }
  const [url, fields] = requests.webdev;
  const res = await h.post(url, { ...fields('Una página para mi café'), chatId: 'chat-1' });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /Café Luna/);
  assert.match(text, /data: \[DONE\]/);
});
