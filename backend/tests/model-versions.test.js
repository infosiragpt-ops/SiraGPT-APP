'use strict';

// OpenAI ends GPT-4o, GPT-4o mini and GPT-4.1 on 14 January 2027 and Google
// ended Gemini 2.5 on 1 December 2026: a hundred files name them.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const OpenAI = require('openai');
const versions = require('../src/services/ai/model-versions');
const { wrapOpenAIChatClient } = require('../src/services/ai/openai-sampling-params');
const { failureCauseFor, buildFailureMessage } = require('../src/services/ai/billing-failover');
const { guardedRetryOptions, isPermissionDenial } = require('../src/services/ai/request-retry-check');
const { makeGeminiJudge, makeGeminiCorefJudge } = require('../src/services/agents/intent-triage-judge');
const { defaultLlmTurn } = require('../src/services/codex/llm-turn');

const HOST = 'api.openai.com';
let server; let asked; let says; let original;

before(async () => {
  original = OpenAI.OpenAI.prototype.makeRequest;
  versions.installModelVersions();
  server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (part) => { text += part; });
    req.on('end', () => {
      const body = JSON.parse(text);
      asked.push(body);
      const [status, answer] = says?.(body) || [200, { choices: [{ message: { content: body.model } }] }];
      if (status === 'stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const content of answer) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(status === 200 ? answer : { error: answer }));
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
});
after(() => {
  OpenAI.OpenAI.prototype.makeRequest = original;
  server.close();
});
beforeEach(() => { asked = []; says = null; versions.forget(); });

/** A client of the real SDK whose provider is the server of this test. */
const client = (host = HOST) => new OpenAI({
  apiKey: 'test', baseURL: `https://${host}/v1`, maxRetries: 0,
  fetch: (_url, init) => fetch(`http://127.0.0.1:${server.address().port}/`, init),
});
const say = async (body, one = client()) => (await one.chat.completions.create({ messages: [{ role: 'user', content: 'hola' }], ...body })).choices[0].message.content;
const models = () => asked.map(({ model }) => model);
const refuses = (model, status, answer) => { says = (body) => (body.model === model ? [status, answer] : null); };
const missing = (model) => ({ message: `The model \`${model}\` does not exist or you do not have access to it.`, code: 'model_not_found' });

test('each retired model has who answers for it, at its own provider', () => {
  const next = {
    [HOST]: {
      'gpt-4o-mini': 'gpt-6-luna', 'gpt-4o': 'gpt-6-luna', 'gpt-4o-2024-08-06': 'gpt-6-luna', 'gpt-4.1': 'gpt-6-luna', 'gpt-4.1-mini': 'gpt-6-luna',
      'gpt-3.5-turbo': 'gpt-6-luna', 'gpt-3.5-turbo-16k': 'gpt-6-luna', 'gpt-5-mini': 'gpt-6-luna', 'o3-mini': 'gpt-6-luna',
      'gpt-4o-mini-search-preview-2025-03-11': 'gpt-5-search-api',
      'gpt-4': 'gpt-6-sol', 'gpt-4-turbo': 'gpt-6-sol', 'gpt-4-1106-preview': 'gpt-6-sol', 'gpt-5': 'gpt-6-sol', o1: 'gpt-6-sol', o3: 'gpt-6-sol',
    },
    'generativelanguage.googleapis.com': {
      'gemini-2.5-flash': 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite': 'gemini-3.5-flash-lite', 'gemini-2.0-flash': 'gemini-3.5-flash-lite',
      'gemini-2.5-pro': 'gemini-3.8-flash', 'gemini-2.5-flash-preview-tts': 'gemini-3.8-flash-tts',
    },
    'api.deepseek.com': { 'deepseek-chat': 'deepseek-v4-flash', 'deepseek-reasoner': 'deepseek-v4-flash' },
    'api.cerebras.ai': { 'llama3.1-8b': 'gpt-oss-120b', 'llama-3.3-70b': 'gpt-oss-120b' },
    'openrouter.ai': {
      'openai/gpt-4o-mini': 'openai/gpt-6-luna', 'google/gemini-2.5-pro': 'google/gemini-3.8-flash', 'deepseek/deepseek-chat': 'deepseek/deepseek-v4-flash',
    },
  };
  for (const [host, table] of Object.entries(next)) {
    for (const [model, version] of Object.entries(table)) assert.deepEqual(versions.versionsOf(model, host), [version, model]);
  }
  const alive = ['gpt-6-luna', 'gpt-6-sol', 'gpt-5.5', 'gpt-4o-transcribe', 'gpt-4o-mini-tts', 'text-embedding-3-small', 'whisper-1'];
  for (const model of alive) assert.deepEqual(versions.versionsOf(model, HOST), [model]);
  assert.deepEqual(versions.versionsOf('gemini-2.5-flash-image', 'generativelanguage.googleapis.com'), ['gemini-2.5-flash-image'], 'the image engine has its own');
  assert.deepEqual(versions.versionsOf('gpt-4o-mini', 'my-gateway.example'), ['gpt-4o-mini'], 'a gateway has its own names');
});

test('a call that names a retired model is answered, in the words that its next version takes', async () => {
  assert.equal(await say({ model: 'gpt-4o-mini', temperature: 0.2, max_tokens: 60, response_format: { type: 'json_object' } }), 'gpt-6-luna');
  const [{ messages, ...body }] = asked;
  assert.deepEqual(body, { model: 'gpt-6-luna', max_completion_tokens: 60, reasoning_effort: 'none', response_format: { type: 'json_object' } });
  assert.equal(messages.length, 1);
  assert.equal(await say({ model: 'deepseek-chat', temperature: 0.2, max_tokens: 60 }, client('api.deepseek.com')), 'deepseek-v4-flash');
  assert.deepEqual([asked[1].temperature, asked[1].max_tokens], [0.2, 60]);
  assert.equal(await say({ model: 'gpt-6-luna' }), 'gpt-6-luna');
});

test('who answered at once does not think first in the room of a short answer, unless it was made to think', async () => {
  const sent = async (model, host, more = {}) => {
    asked = [];
    await say({ model, max_tokens: 60, ...more }, client(host));
    const [{ thinking, reasoning, reasoning_effort: effort }] = asked;
    return JSON.parse(JSON.stringify({ thinking, reasoning, effort }));
  };
  assert.deepEqual(await sent('deepseek-chat', 'api.deepseek.com'), { thinking: { type: 'disabled' } });
  assert.deepEqual(await sent('deepseek-reasoner', 'api.deepseek.com'), {});
  assert.deepEqual(await sent('deepseek-chat', 'api.deepseek.com', { thinking: { type: 'enabled' } }), { thinking: { type: 'enabled' } });
  assert.deepEqual(await sent('gpt-4o-mini', HOST), { effort: 'none' });
  assert.deepEqual(await sent('o3-mini', HOST), {});
  assert.deepEqual(await sent('gpt-5-mini', HOST, { reasoning_effort: 'low' }), { effort: 'low' });
  for (const model of ['openai/gpt-4o-mini', 'deepseek/deepseek-chat', 'google/gemini-2.5-flash']) assert.deepEqual(await sent(model, 'openrouter.ai'), { reasoning: { effort: 'none' } }, model);
  assert.deepEqual(await sent('deepseek/deepseek-reasoner', 'openrouter.ai'), {});
});

test('an answer that is written little by little, and the raw one, come the same', async () => {
  says = () => ['stream', ['ho', 'la']];
  let text = '';
  for await (const part of await client().chat.completions.create({ model: 'gpt-4o', messages: [], stream: true })) text += part.choices[0].delta.content;
  assert.equal(text, 'hola');
  says = null;
  const { data, response } = await client().chat.completions.create({ model: 'gpt-4o', messages: [] }).withResponse();
  assert.deepEqual([data.choices[0].message.content, response.status], ['gpt-6-luna', 200]);
  assert.deepEqual(models(), ['gpt-6-luna', 'gpt-6-luna']);
});

test('while the named model lives, it answers when the next one cannot, and nobody asks that one again for an hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T12:00:00Z') });
  refuses('gpt-6-luna', 404, missing('gpt-6-luna'));
  assert.equal(await say({ model: 'gpt-4o-mini', temperature: 0.2, max_tokens: 60 }), 'gpt-4o-mini');
  assert.deepEqual([asked[1].temperature, asked[1].max_tokens, asked[1].reasoning_effort], [0.2, 60, undefined], 'as it was written');
  assert.equal(await say({ model: 'gpt-4o-mini' }), 'gpt-4o-mini');
  assert.deepEqual(models(), ['gpt-6-luna', 'gpt-4o-mini', 'gpt-4o-mini']);
  t.mock.timers.tick(61 * 60_000);
  says = null;
  assert.equal(await say({ model: 'gpt-4o-mini' }), 'gpt-6-luna');
  // What only happened once does not send it away.
  for (const [status, message] of [[429, 'Rate limit reached'], [500, 'server error'], [400, "Unsupported parameter: 'logprobs'"]]) {
    asked = [];
    refuses('gpt-6-luna', status, { message });
    assert.equal(await say({ model: 'gpt-4o-mini' }), 'gpt-4o-mini');
    assert.equal(await say({ model: 'gpt-4o-mini' }), 'gpt-4o-mini');
    assert.deepEqual(models(), ['gpt-6-luna', 'gpt-4o-mini', 'gpt-6-luna', 'gpt-4o-mini'], message);
  }
});

test('what a person wrote is not sent again to the version before without asking again', async () => {
  const ask = (allowed) => client().chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hola' }] }, guardedRetryOptions({}, allowed));
  refuses('gpt-6-luna', 503, { message: 'overloaded' });
  assert.equal((await ask(async () => true)).choices[0].message.content, 'gpt-4o-mini');
  assert.deepEqual(models(), ['gpt-6-luna', 'gpt-4o-mini']);
  asked = [];
  // The person turned the memory off meanwhile.
  await assert.rejects(ask(async () => false), (err) => isPermissionDenial(err) && err.code === 'LLM_FAILOVER_DENIED');
  assert.deepEqual(models(), ['gpt-6-luna']);
});

test('the key, the credit and Stop end both', async () => {
  for (const [status, answer] of [[401, { message: 'Incorrect API key provided' }], [429, { message: 'You exceeded your current quota', code: 'insufficient_quota' }]]) {
    asked = [];
    refuses('gpt-6-luna', status, answer);
    await assert.rejects(say({ model: 'gpt-4o-mini' }), { status });
    assert.deepEqual(models(), ['gpt-6-luna']);
  }
  asked = [];
  const stop = new AbortController();
  says = () => { stop.abort(); return [500, { message: 'late' }]; };
  await assert.rejects(client().chat.completions.create({ model: 'gpt-4o-mini', messages: [] }, { signal: stop.signal }), /abort/i);
  assert.deepEqual(models(), ['gpt-6-luna']);
});

test('once the provider switches it off, only the next one is asked, and its own failure is the one that is told', async () => {
  says = ({ model }) => (model === 'gpt-4o-mini' ? [404, missing(model)] : [503, { message: 'overloaded' }]);
  await assert.rejects(say({ model: 'gpt-4o-mini' }), { status: 503 });
  assert.equal(versions.isRetired('gpt-4o-mini'), true);
  says = null;
  asked = [];
  assert.equal(await say({ model: 'gpt-4o-mini' }), 'gpt-6-luna');
  refuses('gpt-6-luna', 503, { message: 'overloaded' });
  await assert.rejects(say({ model: 'gpt-4o-mini' }), { status: 503 });
  assert.deepEqual(models(), ['gpt-6-luna', 'gpt-6-luna']);
});

test('a model that another provider no longer has is told the same way', () => {
  const says = (status, message, code) => failureCauseFor(Object.assign(new Error(message), { status, code }));
  assert.equal(says(404, '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-sonnet-4-5"}}'), 'gone');
  assert.equal(says(400, 'Model Not Exist'), 'gone');
  assert.equal(says(404, 'models/gemini-2.5-pro is not found for API version v1main'), 'gone');
  assert.equal(says(404, 'This model models/gemini-2.5-pro is no longer available. Please update your code to use a newer model.'), 'gone');
  assert.equal(says(404, 'No endpoints found for x-ai/grok-4.'), 'gone');
  assert.notEqual(says(404, 'File not found: file-123'), 'gone');
  assert.equal(says(401, 'Incorrect API key provided'), 'auth');
});

test('a model that this account may just not have is not called retired', async () => {
  const picked = (model) => versions.asPicked(model, () => say({ model })).catch((err) => err);
  for (const model of ['gpt-6-sol', 'gpt-5.5']) {
    refuses(model, 404, missing(model));
    assert.equal(failureCauseFor(await picked(model)), 'forbidden', model);
    assert.equal(versions.isRetired(model), false, 'the picker goes on offering it');
  }
  refuses('gpt-4.1', 404, missing('gpt-4.1'));
  assert.equal(failureCauseFor(await picked('gpt-4.1')), 'gone');
  assert.equal(versions.isRetired('gpt-4.1'), true);
  versions.forget(); // with another key it is asked again
  assert.equal(versions.isRetired('gpt-4.1'), false);
  assert.equal(failureCauseFor(Object.assign(new Error('Model llama-3.3-70b does not exist or you do not have access to it.'), { status: 404 })), 'gone');
});

test('the model that the person picked is never changed for another: they are told that it is gone', async () => {
  const picked = wrapOpenAIChatClient(client(), { provider: 'OpenAI' });
  const turn = (work) => versions.asPicked('gpt-4o', work);
  assert.equal(await turn(() => say({ model: 'gpt-4o' }, picked)), 'gpt-4o');
  assert.equal(await versions.asPicked('openai/gpt-4o', () => say({ model: 'gpt-4o' }, picked)), 'gpt-4o', 'its name without the vendor');
  // What SiraGPT itself asks in that turn has who answers for it.
  assert.equal(await turn(() => say({ model: 'gpt-4o-mini' }, picked)), 'gpt-6-luna');
  refuses('gpt-4o', 404, missing('gpt-4o'));
  const failure = await turn(() => say({ model: 'gpt-4o' }, picked)).catch((err) => err);
  assert.equal(failureCauseFor(failure), 'gone');
  assert.equal(buildFailureMessage({ modelLabel: 'GPT-4o', reason: 'gone' }), 'GPT-4o ya no está disponible: su proveedor lo retiró. No cambié de modelo; elige otro en el selector.');
  assert.equal(versions.isRetired('gpt-4o'), true, 'the picker does not offer it');
  assert.equal(versions.isRetired('gpt-6-luna'), false);
});

test('a coding run, that works outside of the request, keeps the model that the person picked', async (t) => {
  const env = { NODE_ENV: 'test', OPENAI_API_KEY: 'test' };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    asked.push(body);
    if (body.stream) return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  });
  const { text } = await defaultLlmTurn({ messages: [{ role: 'user', content: 'hola' }], tools: [], model: 'gpt-4o', env });
  assert.equal(text, 'ok');
  assert.deepEqual([...new Set(models())], ['gpt-4o']);
});

test('what a message asks for and what «eso» means are read with the version that answers today', async () => {
  const urls = [];
  const fetchImpl = async (url, { body }) => {
    urls.push(url.match(/models\/([^:]+)/)[1]);
    const { generationConfig } = JSON.parse(body);
    assert.ok(generationConfig.maxOutputTokens >= 1024, 'room for what it thinks first');
    if (/3\.5/.test(url)) return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"action":"ask","question":"¿Cuál?","resolvesTo":"el informe","confidence":0.9}' }] } }] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  assert.deepEqual(await makeGeminiJudge({ apiKey: 'k', fetchImpl })({ prompt: 'hazlo' }), { action: 'ask', question: '¿Cuál?' });
  assert.deepEqual(await makeGeminiCorefJudge({ apiKey: 'k', fetchImpl })({ anaphor: 'eso', prompt: 'resume eso' }), { resolvesTo: 'el informe', confidence: 0.9 });
  assert.deepEqual(urls, ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']);
});
