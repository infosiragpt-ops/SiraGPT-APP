'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/services/media/image-engine');

const { _internal, paintedShape } = engine;
const KEYS = { OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'AIza-test', FAL_KEY: 'fal-test', XAI_API_KEY: 'xai-test', OPENROUTER_API_KEY: 'or-test' };
const saved = Object.fromEntries(Object.keys(KEYS).map((key) => [key, process.env[key]]));
Object.assign(process.env, KEYS);
afterEach(() => _internal.resetTestSeams());
process.on('exit', () => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });

const PIXEL = 'aW1hZ2U=';
const THUMBNAIL = { width: 1280, height: 720 };
const POST = { width: 1080, height: 1350 };
const COVER = { width: 1584, height: 396 };

/** What each provider is asked for when the engine draws on this canvas. */
async function asked(model, canvas, { provider, quality = '2K', n = 1 } = {}) {
  const sent = [];
  const pictures = (count) => ({ data: Array.from({ length: count || 1 }, () => ({ b64_json: PIXEL })) });
  _internal.setOpenAIFactory(() => ({
    images: { generate: async (body) => { sent.push(body); return pictures(body.n); } },
    chat: { completions: { create: async (body) => { sent.push(body); return { choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${PIXEL}` } }] } }] }; } } },
  }));
  _internal.setGoogleGenAIFactory(() => ({ models: {
    generateContent: async (body) => { sent.push(body); return { candidates: [{ content: { parts: [{ inlineData: { data: PIXEL, mimeType: 'image/png' } }] } }] }; },
    generateImages: async (body) => { sent.push(body); return { generatedImages: [{ image: { imageBytes: PIXEL } }] }; },
  } }));
  _internal.setFalFactory(() => ({ subscribe: async (_endpoint, { input }) => { sent.push(input); return { data: { images: [{ url: `data:image/png;base64,${PIXEL}` }] } }; } }));
  const result = await engine.generateImage({ prompt: 'a cat', model, provider, canvas, aspectRatio: '1:1', quality, n, failover: false });
  assert.ok(result.ok, `${model}: ${result.error}`);
  return sent;
}

test('OpenAI paints the exact shape; the older models, one of their three', async () => {
  const [thumbnail] = await asked('gpt-image-2', THUMBNAIL);
  const [width, height] = thumbnail.size.split('x').map(Number);
  assert.ok(width % 16 === 0 && height % 16 === 0 && Math.abs(width / height - 16 / 9) < 0.01, thumbnail.size);
  const [finest] = await asked('gpt-image-2', THUMBNAIL, { quality: '4K' });
  assert.ok(Number(finest.size.split('x')[0]) >= 2400, finest.size);
  assert.equal((await asked('gpt-image-1', THUMBNAIL))[0].size, '1536x1024');
  assert.equal((await asked('dall-e-3', POST))[0].size, '1024x1024');
});

test('Google gets the ratio and the size in its own words', async () => {
  const [flash] = await asked('gemini-3.1-flash-image', POST);
  assert.deepEqual(flash.config.imageConfig, { aspectRatio: '4:5', imageSize: '2K' });
  const [strip] = await asked('gemini-3.1-flash-image', COVER, { quality: '4K' });
  assert.deepEqual(strip.config.imageConfig, { aspectRatio: '4:1', imageSize: '4K' });
  const [imagen] = await asked('imagen-4.0-generate-001', POST);
  assert.equal(imagen.config.aspectRatio, '3:4');
});

test('FLUX gets pixels, Grok a ratio', async () => {
  const [flux] = await asked('fal-ai/flux-pro/v1.1', POST);
  assert.ok(flux.image_size.width % 32 === 0 && Math.abs(flux.image_size.width / flux.image_size.height - 0.8) < 0.03, JSON.stringify(flux.image_size));
  assert.equal((await asked('fal-ai/flux-pro/v1.1', THUMBNAIL))[0].image_size, 'landscape_16_9');
});

test('the shape that will be painted, for what is delivered of it', () => {
  const shape = (provider, model, canvas) => { const { width, height } = paintedShape({ provider, model, canvas }); return Math.round(width / height * 100) / 100; };
  assert.equal(shape('openai', 'gpt-image-2', THUMBNAIL), 1.78);
  assert.equal(shape('openai', 'gpt-image-2', COVER), 3);
  assert.equal(shape('openai', 'gpt-image-1', THUMBNAIL), 1.5);
  assert.equal(shape('gemini', 'gemini-3.1-flash-image', COVER), 4);
  assert.equal(shape('gemini', 'imagen-4.0-generate-001', POST), 0.75);
  assert.equal(shape('fal', 'fal-ai/flux-pro/v1.1', POST), 0.8);
  assert.equal(shape(undefined, 'gemini-2.5-flash-image', POST), 0.8, 'the provider of the model');
});

test('a set of pictures is painted at the same time when the provider makes one each time', async () => {
  let together = 0;
  let most = 0;
  _internal.setOpenAIFactory(() => ({ images: { generate: async ({ n }) => {
    if (n > 1) throw Object.assign(new Error("Invalid value: 'n'. Only n=1 is supported"), { status: 400 });
    together += 1;
    most = Math.max(most, together);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    together -= 1;
    return { data: [{ b64_json: PIXEL }] };
  } } }));
  const { images } = await engine.generateImage({ prompt: 'logos', model: 'gpt-image-2', provider: 'openai', aspectRatio: '1:1', n: 3, failover: false });
  assert.equal(images.length, 3);
  assert.ok(most > 1, 'one after another');
});
