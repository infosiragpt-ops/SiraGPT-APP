'use strict';

const { test, beforeEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { shortAnswer, leastEffort, pictureReaderOf, visionReader, _resting } = require('../src/services/ai/short-answer');

beforeEach(() => _resting.clear());
// The deadline alone does not keep a process alive.
let open;
before(() => { open = setInterval(() => {}, 1000); });
after(() => clearInterval(open));

function client(create) {
  const calls = [];
  return { calls, chat: { completions: { create: (payload, options) => { calls.push({ payload, options }); return create(payload, options); } } } };
}
const says = (content) => async () => ({ choices: [{ message: { content } }] });
const ask = (model, rest = {}) => shortAnswer({ client: model, provider: 'OpenAI', model: 'gpt-6-luna', system: 's', user: 'u', ...rest });

test('one short call to the picked model, without reasoning', async () => {
  const model = client(says('TEXT'));
  assert.equal(await ask(model), 'TEXT');
  const [{ payload, options }] = model.calls;
  assert.equal(payload.model, 'gpt-6-luna');
  assert.equal(payload.reasoning_effort, 'none');
  assert.equal(payload.stream, false);
  assert.deepEqual(payload.messages.map(({ role }) => role), ['system', 'user']);
  assert.equal(options.maxRetries, 0);
});

test('each provider gets its own way to say «do not think»', () => {
  assert.deepEqual(leastEffort('OpenAI', 'gpt-6-luna'), { reasoning_effort: 'none' });
  for (const model of ['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-flash', 'deepseek/deepseek-v4-pro']) assert.deepEqual(leastEffort('DeepSeek', model), { thinking: { type: 'disabled' } }, model);
  assert.deepEqual(leastEffort('Groq', 'llama-3.3-70b-versatile'), {});
});

test('a model that fails or is late rests for ten minutes; the rule answers meanwhile', async () => {
  let time = 1000;
  const now = () => time;
  const broken = client(async () => { throw new Error('503'); });
  assert.equal(await ask(broken, { now }), null);
  assert.equal(await ask(broken, { now }), null);
  assert.equal(broken.calls.length, 1, 'it is not asked again while it rests');
  assert.equal(await ask(client(says('EDIT')), { now, model: 'gpt-6-sol' }), 'EDIT', 'another model is asked');
  time += 11 * 60_000;
  assert.equal(await ask(client(says('EDIT')), { now }), 'EDIT');

  const slow = client((_payload, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
  assert.equal(await ask(slow, { timeoutMs: 20, model: 'gpt-6-slow' }), null);
  assert.equal(_resting.has('OpenAI:gpt-6-slow'), true);
});

test('a message that the person stopped says nothing about the model', async () => {
  const stop = new AbortController();
  const waiting = client((_payload, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
  const answer = ask(waiting, { signal: stop.signal });
  stop.abort();
  assert.equal(await answer, null);
  assert.equal(_resting.size, 0);
  assert.equal(await ask(waiting, { signal: stop.signal }), null);
  assert.equal(waiting.calls.length, 1);
});

test('nor does a message that the provider refuses', async () => {
  for (const status of [400, 413, 422]) {
    assert.equal(await ask(client(async () => { throw Object.assign(new Error('Content Exists Risk'), { status }); })), null);
    assert.equal(await ask(client(says('EDIT'))), 'EDIT', `${status}: the next person is served`);
  }
});

test('an empty reply is no answer', async () => {
  for (const reply of ['', '   ', null, undefined]) assert.equal(await ask(client(says(reply))), null);
  assert.equal(_resting.size, 0);
});

test('a model that is late with a picture still answers words', async () => {
  const slow = client(async () => { throw new Error('timeout'); });
  assert.equal(await ask(slow, { user: [{ type: 'text', text: 'u' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AA==' } }] }), null);
  const words = client(says('TEXT'));
  assert.equal(await ask(words), 'TEXT');
  assert.deepEqual(Array.isArray(slow.calls[0].payload.messages[1].content), true);
});

test('the model of the turn looks at the pictures when it sees; one that only reads text does not', async () => {
  const sees = client(says('YES'));
  assert.equal(await pictureReaderOf({ client: sees, provider: 'OpenAI', model: 'gpt-6-luna' })({ system: 's', user: [{ type: 'text', text: 'u' }] }), 'YES');
  assert.equal(sees.calls[0].payload.model, 'gpt-6-luna');

  // Without a connection that sees there is nobody to ask, and theirs is not asked in vain.
  const reads = client(says('YES'));
  for (const runtime of [{ client: reads, provider: 'DeepSeek', model: 'deepseek-v4-pro' }, { client: null, provider: 'OpenAI', model: 'gpt-6-luna' }, null]) assert.equal(pictureReaderOf(runtime), null);
  assert.equal(reads.calls.length, 0);
});

// DeepSeek thinks by default, and its thoughts took the whole room of a short
// answer: pictures were delivered without anybody having looked at them.
test('whoever looks for a model that does not see does not think either, and a late one leaves time for the next', async () => {
  const { createVisionClient, resetVisionDemotions } = require('../src/services/agent-runner/multimodal/vision-ladder');
  resetVisionDemotions();
  const eyes = (answers) => {
    const asked = [];
    const candidates = [{ provider: 'DeepSeek', model: 'deepseek-flash' }, { provider: 'Gemini', model: 'gemini-3.5-flash' }];
    return { asked, client: createVisionClient(candidates, { createClient: ({ provider }) => ({ chat: { completions: { create: async (payload, options) => {
      asked.push([provider, payload]);
      return answers[provider](payload, options);
    } } } }) }) };
  };
  const question = { system: 's', user: [{ type: 'text', text: 'u' }] };
  const quick = eyes({ DeepSeek: says('YES') });
  assert.equal(await visionReader(undefined, quick.client)({ ...question, timeoutMs: 15_000 }), 'YES');
  assert.deepEqual([quick.asked.length, quick.asked[0][1].thinking], [1, { type: 'disabled' }]);

  // One that is late, or that only thought, is followed by the next.
  const late = (_payload, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('Request was aborted.')), { once: true }); });
  const slow = eyes({ DeepSeek: late, Gemini: says('NO: x') });
  assert.equal(await visionReader(undefined, { chat: { completions: { create: (payload, options, rest) => slow.client.chat.completions.create(payload, options, { ...rest, eachMs: 20 }) } } })({ ...question, timeoutMs: 15_000 }), 'NO: x');
  const empty = eyes({ DeepSeek: says('  '), Gemini: says('YES') });
  assert.equal(await visionReader(undefined, empty.client)({ ...question, timeoutMs: 15_000 }), 'YES');

  // A field of ours that it does not know is not a picture that it cannot see.
  const strict = eyes({ DeepSeek: async (payload) => { if (payload.thinking) throw Object.assign(new Error('Unknown parameter: thinking'), { status: 400 }); return says('YES')(); } });
  assert.equal(await visionReader(undefined, strict.client)({ ...question, timeoutMs: 15_000 }), 'YES');
  assert.deepEqual(strict.asked.map(([provider, { thinking }]) => [provider, Boolean(thinking)]), [['DeepSeek', true], ['DeepSeek', false]]);
});
