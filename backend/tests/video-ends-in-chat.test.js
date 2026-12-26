'use strict';

/**
 * A video goes on in the cloud: it ends in its chat with no page open, and a
 * restart goes on with the same paid render. The real /api/ai and /api/video
 * routes run here; the provider, the account and the database are fixtures.
 */
process.env.NODE_ENV = 'test';
// Direct writes to stdout corrupt the framing of the test runner.
process.env.LOG_LEVEL = 'silent';
for (const level of ['log', 'info', 'warn', 'debug', 'error']) console[level] = () => {};
delete process.env.REDIS_URL;
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const sharp = require('sharp');
const { fal } = require('@fal-ai/client');

const noFfmpeg = spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg is not installed';
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'video-chat-'));
require('../src/services/model-sync-service').ensureStaticCatalogModels = async () => [];
const { generateHttpApp } = require('./helpers/generate-http-app');

const LOST = 'El servidor se reinició mientras se creaba el video. Pídelo otra vez.';
let h; let video; let provider;
const until = async (ready, what) => {
  for (let i = 0; i < 200; i += 1) {
    const value = await ready();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never: ${what}`);
};
/** A promise the test settles when the provider would. */
const later = () => {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { done: resolve, fail: reject }; });
  return Object.assign(promise, settle);
};

before(async () => {
  h = await generateHttpApp(undefined, {
    // The picked model says what the video has to be, with what the chat says (media/whole-request.js).
    completion: async ({ messages }) => {
      provider.questions.push(messages[1].content);
      return { choices: [{ finish_reason: 'stop', message: { content: provider.whole } }] };
    },
  });
  Object.assign(process.env, { PORT: new URL(h.origin).port, FAL_KEY: 'test-key', UPLOAD_DIR: uploads });
  h.prisma.apiUsage = { aggregate: async () => ({ _sum: { tokens: 0 } }), create: async () => ({}) };
  h.prisma.user.update = async () => ({ id: 'owner', plan: 'ENTERPRISE', apiUsage: 0 });
  h.prisma.aiModel.findUnique = async () => ({ name: 'veo-fast', displayName: 'Veo Fast', isActive: true, type: 'VIDEO' });
  h.prisma.aiModel.findMany = async () => [];
  h.app.get('/clip.mp4', (_req, res) => res.type('video/mp4').send(provider.clip));
  video = require('../src/routes/video');
  h.app.use('/api/video', video);
  const clip = { url: `${h.origin}/clip.mp4`, width: 1280, height: 720 };
  const answer = (requestId) => ({ requestId, data: { video: clip } });
  fal.subscribe = async (endpoint, { input, onEnqueue }) => {
    provider.inputs?.push(input);
    const id = `request-${provider.paid += 1}`;
    if (!provider.silent) onEnqueue?.(id);
    await provider.render;
    return answer(id);
  };
  // Every fal.config() makes another client: the property itself is replaced.
  Object.defineProperty(fal, 'queue', { value: {
    subscribeToStatus: async (endpoint, { requestId }) => {
      provider.followed.push(requestId);
      await provider.render;
    },
    result: async (endpoint, { requestId }) => answer(requestId),
    cancel: async (endpoint, { requestId }) => { provider.dropped.push(requestId); },
  } });
  Object.defineProperty(fal, 'storage', { value: { upload: async () => 'https://provider.test/photo.png' } });
});
after(async () => {
  await h.close();
  fs.rmSync(uploads, { recursive: true, force: true });
});
beforeEach(() => {
  h.db.rows.length = 0;
  video.INTERNAL.activeOperations.clear();
  provider = { paid: 0, followed: [], dropped: [], render: later(), silent: false, clip: Buffer.alloc(2048, 7), inputs: [], questions: [], whole: null };
});

/** A real one second clip, taller than wide. */
const realClip = () => {
  const file = path.join(uploads, 'real.mp4');
  if (!fs.existsSync(file)) {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=360x640:rate=24:duration=1', '-pix_fmt', 'yuv420p', file]);
  }
  return fs.readFileSync(file);
};
/** The picture that a line shows, read from its file. */
const drawn = async ({ url }) => {
  const file = path.join(__dirname, '../uploads/images', path.basename(url));
  const { format, pages, width, pageHeight } = await sharp(file, { animated: true }).metadata();
  fs.unlinkSync(file);
  return { format, moves: pages > 6, width, height: pageHeight };
};

const post = async (url, body = {}) => {
  const res = await h.api(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const ask = async (fields = {}) => {
  const { status, body } = await post('/api/ai/generate-video', { prompt: 'un gato en la playa', chatId: 'chat-1', model: 'veo-fast', duration: 8, ...fields });
  assert.equal(status, 200, JSON.stringify(body));
  return body.operationId;
};
const status = async (operation, chatId) => {
  const res = await h.api(`/api/ai/video-status/${operation}${chatId ? `?chatId=${chatId}` : ''}`, {});
  return { code: res.status, ...(await res.json()) };
};
/** What the chat shows, read from the database: nobody has the page open. */
const line = (chatId = 'chat-1') => {
  const row = h.db.rows.filter((item) => item.role === 'ASSISTANT' && item.chatId === chatId).at(-1);
  return row && { text: row.content, ...JSON.parse(row.files)[0] };
};
const lineIs = (state, chatId) => until(() => line(chatId)?.status === state && line(chatId), state);
/** The backend starts again: what it was waiting for never comes back, and it only has what the chat keeps. */
const restart = () => {
  video.INTERNAL.activeOperations.clear();
  provider.render = later();
};

test('the video ends in its chat with no page open, and is paid once', async () => {
  const operation = await ask();
  assert.equal(line().status, 'processing');
  assert.equal(line().text, 'Creando video: «un gato en la playa»');
  provider.render.done();
  const ended = await lineIs('completed');
  assert.equal(ended.text, 'Video terminado: «un gato en la playa»');
  assert.equal(ended.operationId, operation);
  assert.equal(ended.video_url, `/video/watch/${ended.filename}`);
  assert.equal(ended.resolution, '1280x720');
  assert.ok(ended.enhanced_prompt, 'the next clip continues from it');
  assert.ok(fs.existsSync(path.join(uploads, 'videos', ended.filename)));
  assert.equal(provider.paid, 1);
  assert.equal((await status(operation)).status, 'completed');
});

test('the line of a video says when it began and what the last ones like it took, and only a whole one teaches the next', async (t) => {
  const { waitTimes } = require('../src/services/wait-times');
  const learned = t.mock.method(waitTimes, 'measured');
  t.mock.method(waitTimes, 'expected', (names, units) => 60_000 * units);
  const before = Date.now();
  await ask({ target_duration: 24 });
  const { wait } = line();
  assert.ok(wait.startedAt >= before && wait.startedAt <= Date.now());
  assert.equal(wait.expectedMs, 180_000, 'three clips, one after another');
  h.db.rows.length = 0;
  await ask({ target_duration: 300 });
  assert.equal(line().wait.expectedMs, 720_000, 'twelve is the most it makes');
  h.db.rows.length = 0;
  await ask();
  provider.render.fail(Object.assign(new Error('invalid input'), { status: 422 }));
  await lineIs('failed');
  provider.render = later();
  h.db.rows.length = 0;
  provider.inputs = [];
  await ask({ target_duration: 24 });
  await until(() => provider.inputs.length === 1, 'the first scene');
  const first = provider.render;
  provider.render = later();
  first.done();
  await until(() => provider.inputs.length === 2, 'the second scene');
  provider.render.fail(new Error('no more scenes'));
  assert.equal((await lineIs('completed')).duration, '8s');
  provider.render = later();
  h.db.rows.length = 0;
  await ask({ duration: 4 });
  provider.render.done();
  await lineIs('completed');
  assert.deepEqual(learned.mock.calls.map(({ arguments: [names, , clips] }) => [names, clips]), [[['video', 'clip', 'fal-ai/veo3/fast', '720p', '4s'], 1]]);
});

test('a video that fails says why in its chat with no page open', async () => {
  await ask();
  provider.render.fail(Object.assign(new Error('invalid input'), { status: 422 }));
  const ended = await lineIs('failed');
  assert.match(ended.text, /^No se pudo crear el video «un gato en la playa»\. \S/);
  assert.equal(ended.errorDetails.code, 'fal_invalid_video_request');
});

test('a render that ended before its line was written still ends in the chat', async () => {
  provider.render.fail(Object.assign(new Error('invalid input'), { status: 422 }));
  provider.render.catch(() => {});
  await ask();
  await lineIs('failed');
});

test('after a restart the same paid render goes on', async () => {
  const operation = await ask();
  await until(() => line().renderRequest, 'the request is kept');
  restart();
  assert.equal((await status(operation, 'chat-1')).status, 'processing');
  await status(operation, 'chat-1'); // a second page follows the same one
  provider.render.done();
  const ended = await lineIs('completed');
  assert.equal(provider.paid, 1);
  assert.deepEqual(provider.followed, ['request-1']);
  assert.ok(fs.existsSync(path.join(uploads, 'videos', ended.filename)));
  assert.equal(ended.resolution, '1280x720');
  assert.equal(ended.originalPrompt, 'un gato en la playa');
});

test('after a restart a video already in its place is shown, and one nobody can follow says so', async () => {
  const operation = await ask();
  const { filename } = line();
  fs.mkdirSync(path.join(uploads, 'videos'), { recursive: true });
  fs.writeFileSync(path.join(uploads, 'videos', filename), 'clip');
  restart();
  assert.equal((await status(operation)).status, 'completed');
  assert.equal(line().status, 'completed');

  h.db.rows.length = 0;
  provider.silent = true; // the server stopped before the provider answered
  const lost = await ask();
  restart();
  const answer = await status(lost);
  assert.equal(answer.status, 'failed');
  assert.equal(line().error, LOST);
  assert.equal(provider.followed.length, 0);
});

test('a render the provider forgot ends with the truth', async () => {
  const operation = await ask();
  await until(() => line().renderRequest, 'the request is kept');
  restart();
  await status(operation);
  provider.render.fail(Object.assign(new Error('Not Found'), { status: 404 }));
  assert.equal((await lineIs('failed')).error, LOST);
});

test('Stop drops the render at the provider and stays stopped, before and after a restart', async () => {
  for (const restarted of [false, true]) {
    h.db.rows.length = 0;
    provider = { paid: 0, followed: [], dropped: [], render: later(), silent: false };
    const operation = await ask();
    await until(() => line().renderRequest, 'the request is kept');
    if (restarted) restart();
    const { status: code, body } = await post(`/api/ai/video-cancel/${operation}`);
    assert.deepEqual([code, body.status], [200, 'cancelled']);
    assert.deepEqual(provider.dropped, ['request-1']);
    assert.equal(line().status, 'cancelled');
    provider.render.done();
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(line().status, 'cancelled');
    assert.equal(line().text, 'Video detenido: «un gato en la playa»');
    assert.equal((await status(operation)).status, 'cancelled');
  }
});

test('a copied chat shows the video of the first one and never follows or stops it', async () => {
  const operation = await ask();
  await until(() => line().renderRequest, 'the request is kept');
  const copy = { ...h.db.rows.at(-1), id: 'copied', chatId: 'chat-2' };
  h.db.chats.add('chat-2');
  h.db.rows.push(copy);
  restart();
  assert.equal((await status(operation, 'chat-2')).code, 404);
  assert.equal((await post(`/api/video/cancel/${operation}?chatId=chat-2`)).status, 404);
  assert.deepEqual([provider.followed, provider.dropped], [[], []]);

  await status(operation, 'chat-1');
  provider.render.done();
  await lineIs('completed');
  restart();
  assert.equal((await status(operation, 'chat-2')).status, 'completed');
  assert.equal(line('chat-2').status, 'completed');
});

test('no end is shorter than the start, so a page never prefers its old copy', async () => {
  for (const end of ['completed', 'failed', 'cancelled']) {
    h.db.rows.length = 0;
    const operation = await ask();
    const { text } = line();
    if (end === 'completed') provider.render.done();
    if (end === 'failed') provider.render.fail(Object.assign(new Error('x'), { status: 422 }));
    if (end === 'cancelled') await post(`/api/ai/video-cancel/${operation}`);
    assert.ok((await lineIs(end)).text.length > text.length, end);
    provider.render = later();
  }
});

test('nobody reads or stops the render of another person', async () => {
  const operation = await ask();
  video.INTERNAL.activeOperations.get(operation).userId = 'someone-else';
  h.db.rows.length = 0;
  assert.equal((await status(operation)).code, 403);
  assert.equal((await post(`/api/ai/video-cancel/${operation}`)).status, 403);
  assert.deepEqual(provider.dropped, []);
  assert.equal((await status('veo3_unknown')).code, 404);
});

test('«anímala en un gif» ends as an animated GIF, which is a picture of the chat', { skip: noFfmpeg }, async () => {
  provider.clip = realClip();
  const operation = await ask({ prompt: 'anímala en un gif' });
  provider.render.done();
  const ended = await lineIs('completed');
  assert.equal(ended.type, 'image');
  assert.equal(ended.text, ended.url);
  assert.deepEqual([ended.name, ended.mimeType, ended.width, ended.height, ended.operationId], ['animacion.gif', 'image/gif', 270, 480, operation]);
  assert.deepEqual(await drawn(ended), { format: 'gif', moves: true, width: 270, height: 480 });
  assert.equal(provider.paid, 1);
  assert.equal((await status(operation)).result.picture.url, ended.url);
  restart();
  assert.equal((await status(operation)).url, ended.url);
});

test('«pásalo a gif» after a video makes it from that one, without paying another', { skip: noFfmpeg }, async () => {
  provider.clip = realClip();
  await ask();
  provider.render.done();
  const clip = await lineIs('completed');
  await ask({ prompt: 'pásalo a gif porfa' });
  const gif = await until(() => line().type === 'image' && line(), 'the GIF');
  assert.deepEqual([gif.status, gif.originalPrompt, gif.filename], ['completed', 'pásalo a gif porfa', clip.filename]);
  assert.equal((await drawn(gif)).moves, true);
  assert.equal(provider.paid, 1);

  // Something else about it is another video, and so is one of another thing.
  for (const prompt of ['pásalo a gif pero más lento', 'hazme un gif de un perro']) {
    provider.render = later();
    provider.render.done();
    await ask({ prompt });
    const other = await until(() => line().originalPrompt === prompt && line().status === 'completed' && line(), prompt);
    await drawn(other);
  }
  assert.equal(provider.paid, 3);
});

// Luis, 2026-12-25: «no puede perder el contexto de nuestro hilo de conversación». «más lento» made a video about nothing.
test('«más lento» is the same video slower, and each change starts from the last one', async () => {
  const talk = { chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash', chosen: [] };
  const film = async (prompt, whole, fields = {}) => {
    provider.whole = whole;
    provider.render = later();
    provider.render.done();
    await ask({ prompt, ...talk, ...fields });
    await until(() => line().originalPrompt === prompt && line().status === 'completed', prompt);
    return provider.inputs.at(-1);
  };
  const first = await film('un gato en la playa', null, { aspect_ratio: '16:9' });
  assert.match(first.prompt, /un gato en la playa/);
  assert.deepEqual(provider.questions, []);

  // The page says 9:16, but nobody chose it for this one: it keeps the shape of the last video.
  const slower = await film('más lento', 'AGAIN\nUn video de un gato que camina despacio por la playa.', { aspect_ratio: '9:16' });
  assert.match(slower.prompt, /^Un video de un gato que camina despacio por la playa\./);
  assert.equal(slower.aspect_ratio, '16:9');
  assert.match(provider.questions[0], /\[video: «un gato en la playa»\]/);
  assert.equal(line().text, 'Video terminado: «más lento»');

  const night = await film('ahora de noche', 'no sé', { aspect_ratio: '9:16' });
  assert.match(night.prompt, /un gato que camina despacio por la playa\.\s+ahora de noche/i);
  assert.match(provider.questions[1], /\[video: «Un video de un gato que camina despacio por la playa\.»\]/);

  // Another one takes nothing from them, not even their look.
  const train = await film('ahora un tren cruzando los Andes', 'NEW\nUn video de un tren que cruza los Andes.', { aspect_ratio: '9:16' });
  assert.match(train.prompt, /^Un video de un tren que cruza los Andes\./);
  assert.doesNotMatch(train.prompt, /gato|playa|previous shot/);
  assert.equal(train.aspect_ratio, '9:16');
});

test('«conviértela en gif» with a photo makes the photo move, also after a video of something else', { skip: noFfmpeg }, async () => {
  provider.clip = realClip();
  await ask();
  provider.render.done();
  const clip = await lineIs('completed');
  const photo = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'red' } }).png().toBuffer();
  provider.render = later();
  provider.render.done();
  await ask({ prompt: 'conviértela en gif', image_urls: [`data:image/png;base64,${photo.toString('base64')}`] });
  const gif = await until(() => line().type === 'image' && line(), 'the GIF');
  await drawn(gif);
  assert.notEqual(gif.filename, clip.filename);
  assert.equal(provider.paid, 2);
  assert.match(JSON.stringify(provider.inputs.at(-1)), /provider\.test\/photo\.png/);
  assert.doesNotMatch(provider.inputs.at(-1).prompt, /gato|playa/);

  // Said again with nothing beside it, it is that GIF's own video.
  provider.whole = null;
  await ask({ prompt: 'pásalo a gif' });
  await until(() => line().originalPrompt === 'pásalo a gif' && line().status !== 'processing', 'the same one');
  if (line().type === 'image') await drawn(line());
  assert.equal(provider.paid, 3);
});

test('the part of a video that is wanted as a GIF is read as it is said', () => {
  const { partOf } = require('../src/services/media/video-gif');
  const { anotherPart, gifOfVideo } = require('../src/services/media/gif-request');
  const parts = {
    'haz un gif de este video': [0, Infinity], 'un gif de los primeros cinco segundos': [0, 5], 'gif de los primeros 3s': [0, 3], 'un gif corto de 2 segundos': [0, 2],
    'haz un gif del 5 al 8': [5, 3], 'un gif del segundo cinco al ocho': [5, 3], 'gif del 0:05 al 0:12': [5, 7], 'gif del minuto 1 al 1:10': [60, 10], 'gif del minuto 1': [60, Infinity],
    'gif desde el segundo 10': [10, Infinity], 'gif de los últimos 4 segundos': [86, 4], 'gif de los últimos segundos': [85, 5], 'gif del final': [85, 5], 'gif del inicio': [0, 5],
    'gif from second 5 to 8': [5, 3], 'gif of the last three seconds': [87, 3],
  };
  for (const [text, [start, seconds]] of Object.entries(parts)) {
    assert.deepEqual([partOf(text, 90), gifOfVideo(text)], [{ start, seconds }, true], text);
  }
  for (const text of ['mejor del 5 al 8', 'desde el 10', 'que dure cuatro segundos', 'mejor el final', 'empieza en el segundo 20']) assert.equal(anotherPart(text), true, text);
  for (const text of ['dame 3 más', 'mejor 5', 'resume el minuto 3', '¿qué dice en el segundo 5?', 'transcribe del minuto 1 al 3', 'más corto', 'gracias']) assert.equal(anotherPart(text), false, text);
});

test('«haz un gif de este video» is made from the file of the person, and then of another part of it', { skip: noFfmpeg }, async () => {
  const clip = path.join(uploads, 'own.mp4');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error',
    ...['red', 'lime', 'blue'].flatMap((color) => ['-f', 'lavfi', '-i', `color=${color}:size=160x90:rate=12:duration=1`]),
    '-filter_complex', '[0][1][2]concat=n=3:v=1', '-pix_fmt', 'yuv420p', clip]);
  const files = [
    { id: 'own-video', userId: 'owner', mimeType: 'video/mp4', originalName: 'Mi viaje.mp4', filename: 'own.mp4', path: clip },
    { id: 'only-sound', userId: 'owner', mimeType: 'audio/ogg', originalName: 'Clase 3.audio.ogg', filename: 'sound.ogg', path: clip },
    { id: 'of-another', userId: 'other', mimeType: 'video/mp4', originalName: 'Ajeno.mp4', filename: 'own.mp4', path: clip },
  ];
  const mine = ({ where }) => files.filter((file) => file.userId === where.userId && (where.id.in || [where.id]).includes(file.id));
  h.prisma.file.findMany = async (query) => mine(query);
  h.prisma.file.findFirst = async (query) => mine(query)[0] || null;
  h.prisma.documentAnalysis.findMany = async ({ where }) => (where.fileId.in.includes('only-sound')
    ? [{ metadata: { clientExtracted: { tier: 'opus', sourceName: 'Clase 3.mp4', sourceSize: 200e6, sourceType: 'video/mp4' } } }] : []);
  const color = async ({ url }) => {
    const file = path.join(__dirname, '../uploads/images', path.basename(url));
    const { channels } = await sharp(file).stats();
    fs.unlinkSync(file);
    return ['red', 'lime', 'blue'][channels.slice(0, 3).findIndex(({ mean }) => mean > 200)];
  };

  await ask({ prompt: 'haz un gif del segundo 1 al 2 de este video', files: ['own-video'] });
  const gif = await until(() => line().type === 'image' && line(), 'the GIF');
  assert.deepEqual([await color(gif), gif.ownVideo, gif.width, gif.height, gif.modelDisplayName], ['lime', 'own-video', 160, 90, undefined]);
  await ask({ prompt: 'mejor del segundo 2 al 3' });
  assert.equal(await color(await until(() => line().originalPrompt?.startsWith('mejor') && line().type === 'image' && line(), 'the other part')), 'blue');
  assert.equal(h.db.rows.filter(({ role }) => role === 'USER').at(-1).files, undefined, 'the video was not sent again');

  // It needs no model, and a clip that has to be made does.
  const { findUnique } = h.prisma.aiModel;
  h.prisma.aiModel.findUnique = async () => null;
  for (const [model, status] of [[undefined, 400], ['veo-fast', 403]]) {
    await ask({ prompt: 'haz un gif del segundo 0 al 1 de este video', files: ['own-video'], model });
    assert.equal(await color(await until(() => line().originalPrompt?.includes('segundo 0') && line().type === 'image' && line(), 'the GIF without a model')), 'red');
    h.db.rows.length = 0;
    for (const prompt of ['un gif de un gato que salta', 'haz un gif de este video', 'mejor del 5 al 8']) {
      assert.equal((await post('/api/ai/generate-video', { prompt, model, chatId: 'chat-1' })).status, status, prompt);
    }
  }
  h.prisma.aiModel.findUnique = findUnique;

  await ask({ prompt: 'un gif del segundo 30 al 35', files: ['own-video'] });
  assert.equal((await lineIs('failed')).error, 'El video dura 3 s. Di qué parte quieres en GIF.');
  await ask({ prompt: 'pásalo a gif', files: ['only-sound'] });
  assert.match((await until(() => line().originalPrompt === 'pásalo a gif' && line().status === 'failed' && line(), 'the reason')).error, /solo se subió el audio/);
  assert.deepEqual([provider.paid, provider.questions], [0, []]);
  assert.equal((await post('/api/ai/generate-video', { prompt: 'haz un gif de este video', model: 'veo-fast', chatId: 'chat-1', files: ['of-another'] })).status, 422);
  Object.assign(h.prisma.file, { findMany: async () => [], findFirst: async () => null });
});

test('a GIF that is changed is given as a GIF again', { skip: noFfmpeg }, async () => {
  provider.clip = realClip();
  provider.render.done();
  await ask({ prompt: 'hazme un gif de un gato que salta' });
  await drawn(await until(() => line().type === 'image' && line(), 'the first GIF'));
  provider.whole = 'AGAIN\nUn GIF de un gato que salta despacio.';
  await ask({ prompt: 'más lento', chatProvider: 'DeepSeek', chatModel: 'deepseek-v4-flash' });
  const slower = await until(() => line().originalPrompt === 'más lento' && line().status === 'completed' && line(), 'the second one');
  assert.match(provider.questions[0], /\[animated GIF: «hazme un gif de un gato que salta»\]/);
  assert.equal(slower.type, 'image');
  assert.equal((await drawn(slower)).moves, true);
  assert.equal(slower.audio, false);
  assert.equal(provider.paid, 2);
});

test('a GIF that cannot be made says so, or gives the video that was paid', async () => {
  await ask({ prompt: 'un gato en un gif' }); // the clip of the provider is no video
  provider.render.done();
  const ended = await lineIs('completed');
  assert.deepEqual([ended.type, ended.text], ['video', 'Video terminado: «un gato en un gif»']);
  await ask({ prompt: 'dámelo en gif' });
  assert.equal((await lineIs('failed')).error, 'No se pudo convertir el video en GIF. Inténtalo de nuevo.');
  assert.equal(provider.paid, 1);
});

test('a restart while the GIF is made goes on from the same video', { skip: noFfmpeg }, async () => {
  const operation = await ask({ prompt: 'anímala en gif' });
  fs.mkdirSync(path.join(uploads, 'videos'), { recursive: true });
  fs.writeFileSync(path.join(uploads, 'videos', line().filename), realClip());
  restart();
  await Promise.all([status(operation), status(operation)]);
  const gif = await lineIs('completed');
  assert.equal(gif.type, 'image');
  assert.equal((await drawn(gif)).moves, true);
  assert.equal(provider.followed.length, 0);
});
