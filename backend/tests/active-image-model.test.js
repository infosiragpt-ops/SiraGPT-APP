'use strict';

// Nobody picks an image model on screen any more: the words ask for a picture
// and the catalog decides who makes it.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { activeImageModel } = require('../src/services/media/active-image-model');
const billing = require('../src/services/ai/billing-failover');

const KEYS = { OpenAI: 'OPENAI_API_KEY', Fal: 'FAL_KEY', OpenRouter: 'OPENROUTER_API_KEY', xAI: 'XAI_API_KEY' };
const CLEARED = [...Object.values(KEYS), 'FAL_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'];
const ROWS = [
  { name: 'gpt-4o-mini', provider: 'OpenAI', type: 'TEXT' },
  { name: 'fal-ai/flux/schnell', provider: 'Fal', type: 'IMAGE' },
  { name: 'gpt-image-2', provider: 'OpenAI', type: 'IMAGE' },
  { name: 'google/gemini-3.1-flash-image-preview', provider: 'OpenRouter', type: 'IMAGE' },
  { name: 'grok-2-image', provider: 'xAI', type: 'IMAGE' },
].map((row, index) => ({ id: `m${index}`, isActive: true, ...row }));

const saved = {};
beforeEach(() => { for (const key of CLEARED) { saved[key] = process.env[key]; delete process.env[key]; } });
afterEach(() => { for (const key of CLEARED) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });

const connect = (...providers) => { for (const provider of providers) process.env[KEYS[provider]] = `test-${provider}-key-000000000000`; };
const pick = async (options = {}, rows = ROWS) => (await activeImageModel({ prisma: { aiModel: { findMany: async () => rows } }, ...options }))?.model ?? null;

test('a new picture gets the first active model of the catalog that is connected', async () => {
  connect('Fal', 'OpenAI', 'OpenRouter', 'xAI');
  assert.equal(await pick(), 'fal-ai/flux/schnell');
  delete process.env.FAL_KEY;
  assert.equal(await pick(), 'gpt-image-2');
});

test('a change to a picture gets one that edits, and a transparent background one that can make it', async () => {
  connect('Fal', 'OpenAI', 'OpenRouter', 'xAI');
  assert.equal(await pick({ editing: true }), 'gpt-image-2');
  assert.equal(await pick({ editing: true, background: 'transparent' }), 'gpt-image-2');
});

test('a provider without credit is skipped', async () => {
  connect('OpenAI', 'OpenRouter');
  billing.markOutOfCredit('OpenAI', Object.assign(new Error('insufficient_quota'), { status: 429 }));
  try {
    assert.equal(await pick(), 'google/gemini-3.1-flash-image-preview');
  } finally { billing.__resetForTests(); }
});

test('without a connected editor, a connected model still redraws the follow-up', async () => {
  connect('xAI');
  assert.equal(await pick(), 'grok-2-image');
  assert.equal(await pick({ editing: true }), 'grok-2-image');
});

test('with nothing connected the first one answers, so its own error names the cause', async () => {
  assert.equal(await pick(), 'fal-ai/flux/schnell');
  assert.equal(await pick({ editing: true }), 'gpt-image-2');
});

test('a catalog without image models has no answer', async () => {
  connect('OpenAI');
  assert.equal(await pick({}, []), null);
  assert.equal(await pick({}, ROWS.slice(0, 1)), null);
});
