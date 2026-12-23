'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { regexDecision } = require('../src/services/ai-product-os/semantic-intent-router');
const { buildRequestBrief } = require('../src/services/request-brief');
const { triageIntent } = require('../src/services/agents/intent-triage');
const { buildSystemPrompt } = require('../src/services/master-prompt');

test('semantic router regexDecision routes "crea un burro" directly to image_generation', () => {
  for (const prompt of ['crea un burro', 'dibuja un gato espacial', 'hazme un león rojo']) {
    const decision = regexDecision(prompt);
    assert.equal(decision.intent_primary, 'image_generation', `expected image_generation for "${prompt}"`);
  }
  assert.notEqual(regexDecision('crea un word sobre burros').intent_primary, 'image_generation');
  assert.notEqual(regexDecision('crea un juego de burros').intent_primary, 'image_generation');
});

test('request-brief asks clarifying questions for unintelligible or vague creation prompts', () => {
  const garbled = buildRequestBrief({ prompt: 'asdfghj' });
  assert.equal(garbled.ambiguity.ask, true);
  assert.ok(garbled.ambiguity.question);
  assert.ok(garbled.ambiguity.reasons.includes('unintelligible'));

  const vague = buildRequestBrief({ prompt: 'crea algo de marketing' });
  assert.equal(vague.ambiguity.ask, true);
  assert.ok(vague.ambiguity.question);
  assert.ok(vague.ambiguity.reasons.includes('vague_deliverable'));

  const clear = buildRequestBrief({ prompt: 'crea un informe en Word sobre gestión administrativa' });
  assert.equal(clear.ambiguity.ask, false);
});

test('intent-triage asks immediately for unintelligible prompts and vague creation without acting blindly', async () => {
  const garbled = await triageIntent({
    analysis: { contract: { ambiguity_score: 0.2 } },
    prompt: 'asdfghj',
    recentTurns: [],
  });
  assert.equal(garbled.action, 'ask');
  assert.equal(garbled.reason, 'unintelligible_prompt');

  const vague = await triageIntent({
    analysis: { request_intelligence: { ambiguity_score: 0.6 } },
    prompt: 'crea algo de marketing',
    recentTurns: [],
  });
  assert.equal(vague.action, 'ask');
  assert.match(vague.reason, /generic_action/);

  const greeting = await triageIntent({
    analysis: { request_intelligence: { ambiguity_score: 0.85 } },
    prompt: 'hola',
    recentTurns: [],
  });
  assert.equal(greeting.action, 'execute');
});

test('master-prompt forbids raw <svg> drawings for animals/scenes and instructs asking on unclear prompts', () => {
  const out = buildSystemPrompt({ language: 'es', userMessage: 'crea un burro' });
  assert.match(out.system, /NEVER draw animals, characters, scenes/i);
  assert.match(out.system, /DO NOT guess or act blindly|Ask when the user's intent is genuinely unclear/i);
});
