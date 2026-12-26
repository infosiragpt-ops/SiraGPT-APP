'use strict';

/**
 * Pictures drawn from the chat (generate_image / edit_image). Nobody picks an
 * image model any more, so a provider without credit must not end the turn:
 * the next active model draws. And they follow /generate-image: the same plans
 * and the same price.
 */
process.env.NODE_ENV = 'test';
const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-picture-tools-'));
process.env.AGENT_ARTIFACT_DIR = artifacts;
after(() => fs.rmSync(artifacts, { recursive: true, force: true }));

const director = require('../src/services/media/image-rag-director');
director.directImagePrompt = async ({ prompt }) => ({ prompt });
director.directImageEditPrompt = async ({ editPrompt }) => ({ prompt: editPrompt });
const engine = require('../src/services/media/image-engine');
const { _resting } = require('../src/services/media/active-image-model');
const billing = require('../src/services/ai/billing-failover');
const { VISUAL_MEDIA_TOOLS } = require('../src/services/agents/visual-media-tools');

const run = (name, args, ctx) => VISUAL_MEDIA_TOOLS.find((tool) => tool.name === name).execute(args, ctx);
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const KEYS = ['OPENAI_API_KEY', 'FAL_KEY', 'FAL_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY'];
const CATALOG = [['fal-ai/flux/schnell', 'Fal'], ['gpt-image-2', 'OpenAI'], ['google/gemini-3.1-flash-image-preview', 'OpenRouter']]
  .map(([name, provider], index) => ({ id: `m${index}`, name, provider, type: 'IMAGE', isActive: true }));

const real = { generateImage: engine.generateImage, editImage: engine.editImage };
const saved = {};
let drawn;
let refuse;
beforeEach(() => {
  for (const key of KEYS) { saved[key] = process.env[key]; delete process.env[key]; }
  Object.assign(process.env, { FAL_KEY: 'test-fal', OPENAI_API_KEY: 'sk-test', OPENROUTER_API_KEY: 'sk-or-test' });
  _resting.clear();
  drawn = [];
  refuse = {};
  const attempt = (kind) => async ({ model, provider, pinned }) => {
    drawn.push(pinned ? [kind, model, 'only it'] : [kind, model]);
    const error = refuse[model];
    return error
      ? { ok: false, error, code: 'PROVIDER_ERROR', attempts: [{ provider, model, error }] }
      : { ok: true, images: [{ b64: PIXEL.toString('base64'), mime: 'image/png' }], provider: 'test', model, attempts: [] };
  };
  engine.generateImage = attempt('generate');
  engine.editImage = attempt('edit');
});
afterEach(() => {
  Object.assign(engine, real);
  billing.__resetForTests();
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
});

const context = (rest = {}) => ({
  userId: 'u1', chatId: 'c1', signal: new AbortController().signal, onEvent() {},
  prisma: { aiModel: { findMany: async () => rest.catalog || CATALOG, findFirst: async () => null } },
  ...rest,
});
const PHOTO = `data:image/png;base64,${PIXEL.toString('base64')}`;
const NO_CREDIT = '403 User is locked. Reason: Exhausted balance.';

test('the next active model draws when the first one has no credit, and the empty account rests', async () => {
  refuse['fal-ai/flux/schnell'] = NO_CREDIT;
  const result = await run('generate_image', { prompt: 'un gato' }, context());
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(drawn, [['generate', 'fal-ai/flux/schnell'], ['generate', 'gpt-image-2']]);
  assert.equal(result.model, 'gpt-image-2');
  drawn.length = 0;
  await run('generate_image', { prompt: 'otro gato' }, context());
  assert.deepEqual(drawn, [['generate', 'gpt-image-2']], 'the next picture does not try the empty account again');
});

test('the image model that the person names is the only one that draws and edits', async () => {
  await run('generate_image', { prompt: 'un gato', model: 'gpt-image-2' }, context());
  await run('edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }, context({ imageModel: 'gpt-image-2' }));
  assert.deepEqual(drawn, [['generate', 'gpt-image-2', 'only it'], ['edit', 'gpt-image-2', 'only it']]);
});

test('an edit goes to the next model that edits', async () => {
  refuse['gpt-image-2'] = '401 Incorrect API key provided';
  const result = await run('edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }, context());
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(drawn, [['edit', 'gpt-image-2'], ['edit', 'google/gemini-3.1-flash-image-preview']]);
});

test('a refusal of the words, a slow provider or a model that was named do not change the model', async () => {
  for (const [error, rest] of [
    ['400 Your request was rejected by the safety system', {}],
    ['The operation was aborted due to timeout', {}],
    [NO_CREDIT, { imageModel: 'fal-ai/flux/schnell' }],
  ]) {
    drawn.length = 0;
    refuse = { 'fal-ai/flux/schnell': error };
    const result = await run('generate_image', { prompt: 'un gato' }, context(rest));
    assert.equal(result.ok, false);
    assert.deepEqual(drawn, [['generate', 'fal-ai/flux/schnell', ...(rest.imageModel ? ['only it'] : [])]], error);
  }
});

test('when every account is refused the turn ends with an error, and none is asked twice', async () => {
  refuse = Object.fromEntries(CATALOG.map(({ name }) => [name, NO_CREDIT]));
  const result = await run('generate_image', { prompt: 'un gato' }, context());
  assert.equal(result.ok, false);
  assert.equal(drawn.length, 3);
});

test('without an active image model nothing is drawn and the person is told', async () => {
  const result = await run('generate_image', { prompt: 'un gato' }, context({ catalog: [] }));
  assert.equal(result.code, 'image_model_unavailable');
  assert.match(result.error, /No hay un modelo de imagen activo/);
  assert.deepEqual(drawn, []);
});

test('a plan without pictures draws none, and says which plan does', async () => {
  for (const [name, args] of [['generate_image', { prompt: 'un gato' }], ['edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }]]) {
    const result = await run(name, args, context({ paidMedia: false }));
    assert.equal(result.code, 'UPGRADE_REQUIRED');
    assert.match(result.error, /planes de pago/);
  }
  assert.deepEqual(drawn, []);
});

// A scheduled run or a sub-agent has no composer, and brings no plan with it.
test('a run that brings no plan draws and charges as its account', async () => {
  const quota = require('../src/services/plan-quota');
  const { recordApiUsage } = quota;
  const charges = [];
  quota.recordApiUsage = async ({ userId, model, tokens }) => { charges.push([userId, model, tokens]); return {}; };
  const headless = (plan) => {
    const ctx = context();
    Object.assign(ctx.prisma, { user: { findUnique: async () => ({ plan }) }, apiUsage: { create: async () => ({}) } });
    return ctx;
  };
  try {
    assert.equal((await run('generate_image', { prompt: 'un gato' }, headless('FREE'))).code, 'UPGRADE_REQUIRED');
    assert.deepEqual([drawn, charges], [[], []]);
    assert.equal((await run('generate_image', { prompt: 'un gato' }, headless('PRO_MAX'))).ok, true);
    assert.deepEqual(charges, [['u1', 'fal-ai/flux/schnell', 1000]]);
  } finally { quota.recordApiUsage = recordApiUsage; }
});

test('the person reads the cause in plain words; the error of the provider stays in the log', async () => {
  for (const [error, reason] of [
    ['402 Payment Required. Buy credits at https://openrouter.ai/settings/credits', /no tiene saldo ahora/],
    ['403 Your prompt was flagged by moderation', /reglas de contenido no permiten esta imagen/],
    ['500 upstream sk-secret', /no está respondiendo ahora/],
  ]) {
    refuse = { 'gpt-image-2': error };
    const result = await run('generate_image', { prompt: 'un gato' }, context({ catalog: CATALOG.slice(1, 2) }));
    assert.equal(result.ok, false);
    assert.match(result.error, reason);
    assert.doesNotMatch(JSON.stringify(result), /openrouter\.ai|sk-secret|\b(?:402|403|500)\b|elegido|No cambié/i, error);
    billing.__resetForTests();
    _resting.clear();
  }
});

test('a picture has the time it takes, and stops with its call', async () => {
  for (const name of ['generate_image', 'edit_image']) {
    const tool = VISUAL_MEDIA_TOOLS.find((one) => one.name === name);
    assert.ok(tool.timeoutMs >= 200_000 && tool.abortOnTimeout, name);
  }
  const call = new AbortController();
  let signal;
  engine.generateImage = async (job) => { ({ signal } = job); return { ok: false, code: 'ABORTED', error: 'aborted', attempts: [] }; };
  await run('generate_image', { prompt: 'un gato' }, context({ callSignal: call.signal }));
  assert.equal(signal, call.signal);
});

test('each delivered picture is charged once, to the model that drew it; a failed one is not', async () => {
  const charges = [];
  const chargePictures = async (charge) => { charges.push(charge); };
  refuse['fal-ai/flux/schnell'] = NO_CREDIT;
  await run('generate_image', { prompt: 'un gato' }, context({ chargePictures }));
  await run('edit_image', { instruction: 'ponle un sombrero', imageUrl: PHOTO }, context({ chargePictures }));
  assert.deepEqual(charges, [{ model: 'gpt-image-2', count: 1 }, { model: 'gpt-image-2', count: 1 }]);
  refuse = Object.fromEntries(CATALOG.map(({ name }) => [name, NO_CREDIT]));
  await run('generate_image', { prompt: 'un gato' }, context({ chargePictures }));
  assert.equal(charges.length, 2);
  // The picture is already saved: a usage row that fails does not take it back.
  refuse = {};
  _resting.clear();
  billing.__resetForTests();
  const result = await run('generate_image', { prompt: 'un gato' }, context({ chargePictures: async () => { throw new Error('db'); } }));
  assert.equal(result.ok, true);
});
