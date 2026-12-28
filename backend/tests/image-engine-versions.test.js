'use strict';

// Providers switch an image model off months after the next one: OpenAI ends
// GPT Image 2, the one that made every picture here, on 10 February 2027.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/services/media/image-engine');
const { listManifestModels, DEFAULT_ACTIVE_IMAGE_MODEL_NAMES } = require('../src/services/model-catalog-manifest');

const NEW = 'gpt-image-2.6-sunburst';
const OLD = 'gpt-image-2';
const key = process.env.OPENAI_API_KEY;
let asked; let answer;

beforeEach(() => {
  process.env.OPENAI_API_KEY = 'sk-test';
  asked = [];
  const work = async (body, options) => {
    asked.push(body.model);
    await answer?.(body, options);
    return { data: [{ b64_json: 'aW1hZ2U=' }] };
  };
  engine._internal.setOpenAIFactory(() => ({ images: { generate: work, edit: work } }));
});
afterEach(() => {
  engine._internal.resetTestSeams();
  answer = null;
  if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key;
});

const draw = (more = {}) => engine.generateImage({ prompt: 'a cat', model: OLD, ...more });
const change = (more = {}) => engine.editImage({ prompt: 'make it blue', imageBuffer: Buffer.from('img'), model: OLD, ...more });
/** What the new version says, while the old one works. */
const newSays = (error) => { answer = ({ model }) => { if (model === NEW) throw typeof error === 'function' ? error() : error; }; };
const failed = (status, message, more = {}) => Object.assign(new Error(message), { status, ...more });

test('each model that was or will be switched off has who answers for it, on its own API', () => {
  const now = {
    'gpt-image-2': NEW, 'gpt-image-1': NEW, 'gpt-image-1.5': NEW, 'gpt-image-1-mini': NEW, 'gpt-image-2-2026-04-21': NEW, 'dall-e-3': NEW, 'DALL-E-2': NEW,
    'gemini-2.5-flash-image': 'gemini-nano-banana-3', 'gemini-3.1-flash-image-preview': 'gemini-nano-banana-3', 'imagen-4.0-generate-001': 'gemini-nano-banana-3',
    'gemini-3-pro-image-preview': 'gemini-3-pro-image',
    'google/gemini-2.5-flash-image': 'google/gemini-nano-banana-2.1', 'google/gemini-3.1-flash-image-preview': 'google/gemini-nano-banana-2.1', 'google/imagen-3-0': 'google/gemini-nano-banana-2.1',
    'openai/gpt-image-2': `openai/${NEW}`, 'openai/dall-e-3': `openai/${NEW}`,
  };
  for (const [model, version] of Object.entries(now)) {
    assert.equal(engine.versionsOf(model)[0], version, model);
    const provider = model.includes('/') ? 'openrouter' : engine.resolveImageModelRoute(model).provider;
    for (const one of engine.versionsOf(model)) assert.equal(engine.resolveImageModelRoute(one).provider, provider, one);
  }
  for (const [model, before] of Object.entries({ [NEW]: OLD, [`openai/${NEW}`]: `openai/${OLD}`, 'gemini-nano-banana-3': 'gemini-3.1-flash-image', 'google/gemini-nano-banana-2.1': 'google/gemini-3.1-flash-image' })) {
    assert.deepEqual(engine.versionsOf(model), [model, before]);
  }
  for (const model of ['gpt-image-2.6-flare', 'gemini-3.1-flash-image', 'grok-2-image', 'fal-ai/flux/schnell', 'bytedance-seed/seedream-4.5', 'openai/gpt-5.4-image-2']) {
    assert.deepEqual(engine.versionsOf(model), [model], 'the one that was named');
  }
  assert.deepEqual(engine.versionsOf('openai/gpt-image-2', 'fal'), ['openai/gpt-image-2'], 'fal.ai has its own names');
});

test('the catalog only offers models that answer, and starts with the ones that will', () => {
  const names = listManifestModels({ type: 'IMAGE' }).map(({ name }) => name);
  for (const name of names) assert.ok(engine.versionsOf(name).includes(name), `${name} is gone`);
  assert.ok(DEFAULT_ACTIVE_IMAGE_MODEL_NAMES.has(NEW));
  for (const name of DEFAULT_ACTIVE_IMAGE_MODEL_NAMES) assert.ok(names.includes(name), name);
});

test('the new version draws and edits what was asked of the old one', async () => {
  for (const work of [draw, change]) {
    const { ok, model } = await work();
    assert.deepEqual([ok, model], [true, NEW]);
  }
  assert.deepEqual(asked, [NEW, NEW]);
});

test('an account that cannot use the new version yet keeps the old one, and asks again in an hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  for (const error of [failed(403, 'Your organization must be verified to use the model.'), failed(404, `The model '${NEW}' does not exist`), failed(400, 'The model has been deprecated', { code: 'model_not_found' }),
    failed(400, "Invalid value: 'high'.", { param: 'quality', code: 'invalid_value' }), failed(400, "Unknown parameter: 'mask'.")]) {
    asked = [];
    newSays(error);
    const { ok, model, attempts } = await draw();
    assert.deepEqual([ok, model, attempts.map((one) => one.ok)], [true, OLD, [true]], error.message);
    assert.equal((await change()).model, OLD);
    assert.deepEqual(asked, [NEW, OLD, OLD], 'nobody waits for it twice');
    t.mock.timers.tick(61 * 60_000);
    answer = null;
    assert.equal((await draw()).model, NEW);
    t.mock.timers.tick(61 * 60_000);
  }
});

test('a new version that does not answer in time leaves the work to the old one', async () => {
  answer = ({ model }, { signal }) => (model === NEW ? new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }) : null);
  assert.equal((await draw({ timeoutMs: 20 })).model, OLD);
  assert.equal((await draw({ timeoutMs: 20 })).model, OLD);
  assert.deepEqual(asked, [NEW, OLD, OLD]);
});

test('the new version has who takes over from it too, when nobody named it', async () => {
  newSays(failed(503, 'overloaded'));
  assert.equal((await draw({ model: NEW })).model, OLD);
  assert.equal((await change({ model: NEW })).model, OLD);
  const { ok, attempts } = await draw({ model: NEW, pinned: true });
  assert.deepEqual([ok, attempts[0].error], [false, 'overloaded']);
  assert.deepEqual(asked, [NEW, OLD, NEW, OLD, NEW]);
});

test('once the old one is switched off, what failed is the new one, and the old one is not asked again', async () => {
  answer = ({ model }) => { throw model === NEW ? failed(503, 'overloaded') : failed(404, `The model '${OLD}' has been deprecated`); };
  for (let i = 0; i < 2; i += 1) {
    const { attempts } = await draw();
    assert.deepEqual(attempts, [{ provider: 'openai', model: NEW, ok: false, error: 'overloaded' }]);
  }
  assert.deepEqual(asked, [NEW, OLD, NEW]);
  answer = null;
  assert.equal((await draw()).model, NEW);
});

test('what only happened this time does not send the new version away', async () => {
  for (const error of [failed(503, 'overloaded'), new Error('socket hang up')]) {
    asked = [];
    newSays(error);
    assert.equal((await draw()).model, OLD, error.message);
    assert.equal((await change()).model, OLD, error.message);
    assert.deepEqual(asked, [NEW, OLD, NEW, OLD]);
  }
});

test('what is about the request or the account is said at once', async () => {
  for (const error of [
    failed(429, 'Rate limit reached for images per minute'),
    failed(400, 'The prompt is too long.', { param: 'prompt', code: 'string_above_max_length' }),
    failed(400, 'Invalid image file or mode for image 1.', { param: 'image' }),
    failed(400, 'Your request was rejected as a result of our safety system.', { code: 'moderation_blocked' }),
    failed(401, 'Incorrect API key provided'),
    failed(429, 'You exceeded your current quota, please check your plan and billing details.', { code: 'insufficient_quota' }),
    failed(400, 'Billing hard limit has been reached', { code: 'billing_hard_limit_reached' }),
  ]) {
    asked = [];
    newSays(error);
    for (const work of [draw, change]) {
      const { ok, attempts } = await work();
      assert.equal(ok, false, error.message);
      assert.equal(attempts.at(-1).error, error.message);
    }
    assert.deepEqual(asked, [NEW, NEW], error.message);
  }
});

test('the model that the person names is the only one that answers, and its own failure is the one that is told', async () => {
  for (const work of [draw, change]) assert.equal((await work({ pinned: true })).model, OLD);
  answer = () => { throw failed(404, `The model '${OLD}' does not exist`); };
  const { ok, attempts } = await draw({ pinned: true });
  assert.deepEqual([ok, attempts.length, attempts[0].model], [false, 1, OLD]);
  assert.deepEqual(asked, [OLD, OLD, OLD]);
  assert.equal(engine.canEditImage({ model: 'dall-e-3' }), true, 'its new version edits');
  assert.equal(engine.canEditImage({ model: 'dall-e-3', pinned: true }), false);
});

test('the jobs of the API tell a refusal of the words from a failure', async () => {
  const jobs = require('../src/services/image-provider');
  for (const [message, code] of [['Your request was rejected as a result of our safety system.', 'MODERATED'], ['Rate limit reached', 'PROVIDER_ERROR']]) {
    answer = () => { throw failed(400, message, { code: 'content_policy_violation' }); };
    const result = await jobs.generate({ prompt: 'a cat', provider: 'openai', model: OLD });
    assert.deepEqual([result.ok, result.code, result.reason], [false, code, message]);
  }
});

test('Stop asks nobody else', async () => {
  const stop = new AbortController();
  newSays(() => { stop.abort(); return failed(503, 'overloaded'); });
  assert.equal((await draw({ signal: stop.signal })).code, 'ABORTED');
  assert.deepEqual(asked, [NEW]);
});

test('a change that touches little is planned less, only by a model that takes it, and never stops for it', async () => {
  const sent = [];
  let takes = true;
  engine._internal.setOpenAIFactory(() => ({ images: { edit: async (body) => {
    sent.push([body.model, body.complexity]);
    if (body.complexity && !takes) throw failed(400, "Unknown parameter: 'complexity'.", { param: 'complexity' });
    return { data: [{ b64_json: 'aW1hZ2U=' }] };
  } } }));
  assert.equal((await change({ touchesLittle: true })).model, NEW);
  assert.equal((await change()).model, NEW);
  assert.equal((await change({ touchesLittle: true, pinned: true })).model, OLD);
  takes = false;
  assert.equal((await change({ touchesLittle: true })).model, NEW, 'the new version still answers');
  assert.deepEqual(sent, [[NEW, 'low'], [NEW, undefined], [OLD, undefined], [NEW, 'low'], [NEW, undefined]]);
});

test('one slow answer does not send the new version away for an hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T12:00:00Z') });
  answer = ({ model }, { signal }) => (model === NEW ? new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }) : null);
  assert.equal((await draw({ timeoutMs: 20 })).model, OLD);
  answer = null;
  assert.equal((await draw()).model, OLD);
  t.mock.timers.tick(11 * 60_000);
  assert.equal((await draw()).model, NEW);
});
