'use strict';

// Nobody picks an image model on screen any more: the words ask for a picture
// and the catalog decides who makes it.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { activeImageModel, imageModelForTurn, nextImageModel, _resting } = require('../src/services/media/active-image-model');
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
beforeEach(() => { _resting.clear(); for (const key of CLEARED) { saved[key] = process.env[key]; delete process.env[key]; } });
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

const refused = (error) => ({ ok: false, error, attempts: [{ error }] });
const options = (rest = {}) => ({ prisma: { aiModel: { findMany: async () => ROWS } }, ...rest });
const SCHNELL = { model: 'fal-ai/flux/schnell', provider: 'Fal' };

test('the provider without credit, key or permission gives way to the next one, and rests', async () => {
  connect('Fal', 'OpenAI', 'OpenRouter');
  try {
    assert.equal((await nextImageModel(SCHNELL, refused('403 User is locked. Reason: Exhausted balance.'), options())).model, 'gpt-image-2');
    assert.equal(await pick(), 'gpt-image-2');
    assert.equal((await nextImageModel({ model: 'gpt-image-2', provider: 'OpenAI' }, refused('401 Incorrect API key provided'), options({ editing: true }))).model, 'google/gemini-3.1-flash-image-preview');
    assert.equal(await nextImageModel({ model: 'google/gemini-3.1-flash-image-preview', provider: 'OpenRouter' }, refused('402 Insufficient credits'), options()), null, 'nobody is left');
  } finally { billing.__resetForTests(); }
});

test('another model does not cure a slow provider or a refusal of the words', async () => {
  connect('Fal', 'OpenAI');
  for (const error of ['The operation was aborted due to timeout', '400 rejected by the safety system', '403 The input was flagged by moderation', '500 Internal error', '429 Too many requests']) {
    assert.equal(await nextImageModel(SCHNELL, refused(error), options()), null, error);
  }
  assert.equal(await pick(), 'fal-ai/flux/schnell');
});

test('a model that its provider retired gives way to the next one', async () => {
  for (const error of ['404 The model `flux/schnell` does not exist', '400 This model has been deprecated and is no longer available', '404 No endpoints found for this model']) {
    _resting.clear();
    connect('Fal', 'OpenAI');
    assert.equal((await nextImageModel(SCHNELL, refused(error), options())).model, 'gpt-image-2', error);
    assert.equal(await pick(), 'gpt-image-2', 'the next picture goes straight to it');
  }
});

test('a balance too small for a picture gives way to the next model, and the chat keeps its provider', async () => {
  connect('OpenRouter', 'OpenAI');
  const low = refused('402 This request requires more credits, or fewer max_tokens. You requested up to 32768 tokens, but can only afford 3200.');
  assert.equal((await nextImageModel({ model: 'google/gemini-3.1-flash-image-preview', provider: 'OpenRouter' }, low, options())).model, 'gpt-image-2');
  assert.equal(billing.isOutOfCredit('openrouter'), false);
});

test('an unreachable catalog has no model instead of an error', async () => {
  const sync = require('../src/services/model-sync-service');
  const { ensureStaticCatalogModels } = sync;
  sync.ensureStaticCatalogModels = async () => { throw new Error('db'); };
  try {
    assert.equal(await imageModelForTurn({ prisma: { aiModel: { findMany: async () => [] } } }), null);
  } finally { sync.ensureStaticCatalogModels = ensureStaticCatalogModels; }
});
