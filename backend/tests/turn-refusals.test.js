'use strict';

/** A message that is refused always says why, in words for its person, and its code reaches the log. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { sayWhy, withReason } = require('../src/services/turn-refusals');
const { buildRequestLogger } = require('../src/middleware/request-logger');
const { rejectInvalidTurn } = require('../src/middleware/turn-identity');

const isASentence = (text) => /^[«A-ZÁÉÍÓÚÑ¿].{10,}[.»]$/u.test(text) && !/[_{}]|\b(?:is required|not found|unavailable|forbidden)\b/i.test(text);

function refuse(status, body) {
  const sent = [];
  const res = Object.assign(new EventEmitter(), { statusCode: status, locals: {}, json: (said) => { sent.push(said); return res; } });
  sayWhy({}, res, () => {});
  res.json(body);
  return { said: sent[0], noted: res.locals.refusal };
}

test('the refusals that only carried a code or English say their reason in Spanish', () => {
  for (const [status, body] of [
    [400, { error: 'invalid_composer_permission' }],
    [400, { error: 'public_web_grounding_query_required', message: 'Public web grounding requires a current-message query.' }],
    [400, { error: 'public_web_grounding_stream_id_required', message: 'Public web grounding requires a stable stream id.' }],
    [400, { error: 'public_web_grounding_requires_context_free_turn', message: 'Public web grounding cannot be combined with chat history or private files.' }],
    [404, { error: 'Chat not found' }],
    [400, { error: 'Prompt rejected due to security policy', code: 'security.prompt_injection', confidence: 0.9 }],
    [429, { error: 'Rate limit exceeded: 60 requests / 60000ms', code: 'filter.rate_limit', filter: 'rate-limit' }],
    [400, { error: 'invalid_replay_request' }],
    [403, { error: 'stream_resume_forbidden', message: 'This stream cursor does not belong to the current user and chat.' }],
    [503, { error: 'stream_resume_unavailable' }],
    [410, { error: 'stream_resume_expired' }],
  ]) {
    const { said, noted } = refuse(status, body);
    assert.equal(isASentence(said.message), true, `${JSON.stringify(body)} → ${said.message}`);
    assert.equal(said.error, body.error); // what other readers look at does not change
    assert.deepEqual(noted, { status, code: said.code, message: said.message });
  }
});

test('what is missing from a message is named, and nothing of it is sent back', async () => {
  const { body } = require('express-validator');
  const run = async (sent) => {
    const req = { body: sent, headers: {}, cookies: {}, params: {}, query: {} };
    for (const check of ['model', 'prompt', 'provider']) await body(check).trim().notEmpty().withMessage(`${check} is required`).run(req);
    let answer;
    const res = { statusCode: 200, locals: {}, status(code) { this.statusCode = code; return this; }, json(said) { answer = said; return this; } };
    sayWhy(req, res, () => {});
    rejectInvalidTurn(req, res, () => {});
    return { status: res.statusCode, ...answer };
  };
  const empty = await run({ model: 'gpt-6-luna', provider: 'OpenAI', prompt: '   ' });
  assert.deepEqual([empty.status, empty.code, empty.message], [400, 'invalid_request', 'Escribe un mensaje para enviarlo.']);
  const noModel = await run({ model: '', provider: 'OpenAI', prompt: 'mi secreto' });
  assert.equal(noModel.message, 'Elige un modelo para responder.');
  assert.doesNotMatch(JSON.stringify(noModel), /mi secreto/);
  assert.equal(isASentence(withReason({ errors: [{ path: 'permission', msg: 'Invalid value' }] }).message), true);
});

test('a reason that was already said stays as it is', () => {
  const coding = { error: 'repository_required', message: 'Comparte la URL del repositorio o pega el código que quieres revisar en este chat.' };
  assert.equal(refuse(409, coding).said.message, coding.message);
  const quota = { error: 'quota_exceeded', message: 'Te quedaste sin créditos.', upgradeRequired: true, code: 'quota_exceeded' };
  assert.deepEqual(refuse(429, quota).said, quota);
  assert.deepEqual(refuse(500, { error: 'No se pudo completar la respuesta. Vuelve a intentarlo.', code: 'provider_error' }).noted,
    { status: 500, code: 'provider_error', message: null });
});

test('an answer is not touched', () => {
  const { said, noted } = refuse(200, { error: 'Chat not found' });
  assert.deepEqual([said, noted], [{ error: 'Chat not found' }, undefined]);
});

test('the log of the request has the code, never the words', () => {
  const lines = [];
  const log = buildRequestLogger({ logger: (line) => lines.push(line) });
  const { summarizeJson } = require('../src/services/observability/live-logs/classify');
  const res = Object.assign(new EventEmitter(), { statusCode: 200, locals: {}, json() { return res; }, status(code) { res.statusCode = code; return res; } });
  log({ method: 'POST', originalUrl: '/api/ai/generate', headers: {} }, res, () => {});
  sayWhy({}, res, () => {});
  res.status(409).json({ error: 'repository_required', message: 'Comparte la URL del repositorio.' });
  res.emit('finish');
  assert.equal(lines[0].refusal, 'repository_required');
  assert.doesNotMatch(JSON.stringify(lines[0]), /Comparte/);
  if (summarizeJson) assert.match(summarizeJson(lines[0]), /→ 409 .*· repository_required/);
});
