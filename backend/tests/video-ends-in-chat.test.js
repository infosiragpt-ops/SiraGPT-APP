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
const { fal } = require('@fal-ai/client');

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
  h = await generateHttpApp();
  Object.assign(process.env, { PORT: new URL(h.origin).port, FAL_KEY: 'test-key', UPLOAD_DIR: uploads });
  h.prisma.apiUsage = { aggregate: async () => ({ _sum: { tokens: 0 } }), create: async () => ({}) };
  h.prisma.user.update = async () => ({ id: 'owner', plan: 'ENTERPRISE', apiUsage: 0 });
  h.prisma.aiModel.findUnique = async () => ({ name: 'veo-fast', displayName: 'Veo Fast', isActive: true, type: 'VIDEO' });
  h.prisma.aiModel.findMany = async () => [];
  h.app.get('/clip.mp4', (_req, res) => res.type('video/mp4').send(Buffer.alloc(2048, 7)));
  video = require('../src/routes/video');
  h.app.use('/api/video', video);
  const clip = { url: `${h.origin}/clip.mp4`, width: 1280, height: 720 };
  const answer = (requestId) => ({ requestId, data: { video: clip } });
  fal.subscribe = async (endpoint, { onEnqueue }) => {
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
});
after(async () => {
  await h.close();
  fs.rmSync(uploads, { recursive: true, force: true });
});
beforeEach(() => {
  h.db.rows.length = 0;
  video.INTERNAL.activeOperations.clear();
  provider = { paid: 0, followed: [], dropped: [], render: later(), silent: false };
});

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
