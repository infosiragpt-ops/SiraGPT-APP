'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const reactAgent = require('../src/services/react-agent');

const PICTURE = { type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(400_000)}`, detail: 'high' } };

test('the pictures of the turn travel with the question and never end up in what is stored', async () => {
  const requests = [];
  const snapshots = [];
  const answers = [
    { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
    { content: 'La respuesta correcta es la b.' },
  ];
  const openai = { chat: { completions: { create: async (request) => {
    requests.push(structuredClone(request));
    return { choices: [{ message: { role: 'assistant', content: null, ...answers[Math.min(requests.length, answers.length) - 1] }, finish_reason: 'stop' }] };
  } } } };
  await reactAgent.run(openai, {
    query: '¿cuál es la respuesta correcta?', images: [PICTURE], model: 'gpt-4o-mini', maxSteps: 3,
    tools: [{ name: 'lookup', description: 'busca', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }],
    onCheckpoint: (snapshot) => { snapshots.push(JSON.stringify(snapshot)); },
  });
  assert.equal(requests.length >= 2, true);
  for (const request of requests) {
    const question = request.messages.find(({ role }) => role === 'user');
    assert.deepEqual(question.content, [{ type: 'text', text: '¿cuál es la respuesta correcta?' }, PICTURE], 'still there after a tool ran');
  }
  for (const snapshot of snapshots) assert.doesNotMatch(snapshot, /base64/);
});

test('a question without pictures is plain text', async () => {
  let sent;
  const openai = { chat: { completions: { create: async (request) => { sent = request; return { choices: [{ message: { role: 'assistant', content: 'Hola.' }, finish_reason: 'stop' }] }; } } } };
  await reactAgent.run(openai, { query: 'hola', model: 'gpt-4o-mini', maxSteps: 1, tools: [] });
  assert.equal(sent.messages.find(({ role }) => role === 'user').content, 'hola');
});
