'use strict';

/**
 * 493 messages as people write them (dictated, misspelt, in capitals, with
 * code pasted bare), and what each one asks for. A misreading is not a detail:
 * it makes a Word that nobody ordered, opens the cloud computer, sends a
 * question to the programming agent or lets an answer say that it ran
 * something that never ran.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { asksForAFile, formatAsked } = require('../src/services/file-request');
const { isLiveComputerUsePrompt } = require('../src/services/computer/login-handoff');
const { readCodingRequest } = require('../src/services/agents/coding-request');
const { readNeeds } = require('../src/services/agents/request-needs');
const { buildExecutionProfile } = require('../src/services/agents/agentic-execution-profile');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');
const { buildRequestBrief } = require('../src/services/request-brief');
const { declinesWebSearch } = require('../src/services/computer/web-search-directive');
const { needsFreshWebContext } = require('../src/orchestration/web-search-tools');
const { messages } = require('./fixtures/messages-by-destination.json');

const is = ({ asks, also = [] }, ...kinds) => kinds.some((kind) => asks === kind || also.includes(kind));
const only = (kind) => ({ asks, also = [] }) => asks === kind && !also.length;
const wrong = (isRight) => messages.filter((message) => !isRight(message)).map(({ asks, text }) => `${asks} | ${text.slice(0, 160)}`);
const DEMANDS = { python_exec: 'run', bash_exec: 'run', run_javascript: 'run', run_tests: 'tests', web_search: 'web', create_document: 'file' };
const demanded = ({ text }) => new Set(buildExecutionProfile({ goal: text }).requiredTools
  .filter((tool) => !(tool === 'web_search' && declinesWebSearch(text))).map((tool) => DEMANDS[tool]).filter(Boolean));

test('a file is made when it is ordered, and only then', () => {
  assert.deepEqual(wrong((message) => (asksForAFile(message.text) ? is(message, 'file') : !only('file')(message))), []);
});

test('each file has its format before anything is made', () => {
  const files = messages.filter(only('file'));
  assert.deepEqual(files.filter(({ text }) => !formatAsked(text)).map(({ text }) => text), []);
  assert.deepEqual(files.filter(({ text }) => !buildUniversalTaskContract({ rawUserRequest: text }).required_extension).map(({ text }) => text), []);
});

test('the cloud computer opens for an errand on a website, and for nothing else', () => {
  assert.deepEqual(wrong((message) => (isLiveComputerUsePrompt(message.text) ? is(message, 'errand') : !only('errand')(message))), []);
});

test('a question, a file or an errand never reaches the programming agent', () => {
  assert.deepEqual(wrong((message) => !readCodingRequest(message.text).active || is(message, 'software', 'repository') || (message.runs || 'none') !== 'none'), []);
});

test('what is ordered to run is known, and nothing else has to run', () => {
  const said = messages.filter(({ runs }) => runs);
  assert.deepEqual(said.filter(({ runs, text }) => {
    const { run } = readNeeds(text);
    return runs === 'none' ? run : runs === 'tests' ? run !== 'tests' : !run;
  }).map(({ runs, text }) => `${runs} | ${text.slice(0, 160)}`), []);
});

test('what nobody knows without looking today is looked up, and nothing else', () => {
  assert.deepEqual(wrong((message) => (readNeeds(message.text).search ? is(message, 'search') : !only('search')(message))), []);
  const changes = ['Actualmente, ¿cuánto cuesta el dólar?', 'Hoy ¿a cuánto está el dólar?', 'A día de hoy, ¿quién es el presidente de Bolivia?', 'today, what is the price of gold?',
    '¿Cuánto cuesta hoy el dólar?', 'Ahora mismo, ¿qué precio tiene el bitcoin?', '¿Quién ganó el partido de hoy?', 'who is the current president of Peru?', 'dime el precio del dólar hoy',
    '¿qué pasó hoy en el congreso?', 'quiero cambiar 100 dólares, ¿a cuánto está hoy el tipo de cambio?', 'Mi prima dice que cambió: revisa en internet si piden visa'];
  // «hoy» is also said of what the person did, or does.
  const theirs = ['Hoy me levanté tarde y con dolor de espalda, ¿qué precio le pones a la salud?', 'Hoy vendí 3 tortas a 20 soles, ¿cuál es el precio que me conviene?', '¿Qué hago ahora?',
    '¿Qué cocino hoy con pollo y arroz?', 'Ahora, ¿cómo sigo con el paso 3?', 'Ahora bien, ¿qué pasa si x es negativo?', '¿Qué significa «actual» en contabilidad?', 'corrige: hoy el precio es alto',
    '¿Cuál fue el resultado de mi ejercicio de hoy? 3+4=7', 'Escribe un cuento de un hotel en París donde hoy sube el precio', '¿cuánto cuesta el dólar hoy? No busques en internet, dime lo que sepas'];
  for (const text of changes) assert.equal(readNeeds(text).search, true, text);
  for (const text of theirs) assert.equal(readNeeds(text).search, false, text);
});

test('the web is read before answering for what changes with time, and nothing else waits for it', () => {
  // «fíjate en internet»: the agent of the turn does that search, and its answer does not go out without it.
  const forTheAgent = (message) => /\ben internet\b/i.test(message.text) && demanded(message).has('web');
  assert.deepEqual(wrong((message) => (needsFreshWebContext(message.text) ? is(message, 'search', 'errand') : !only('search')(message) || forTheAgent(message))), []);
});

test('an answer is not held back for a tool that nobody asked for', () => {
  const held = messages.filter((message) => {
    const tools = demanded(message);
    return (tools.has('web') && !is(message, 'search')) || (tools.has('file') && !is(message, 'file'))
      || (message.runs === 'none' && (tools.has('run') || tools.has('tests')) && !is(message, 'software'));
  });
  assert.deepEqual(held.map((message) => `${[...demanded(message)]} | ${message.text.slice(0, 160)}`), []);
});

test('and what was ordered is asked of it', () => {
  const missing = messages.filter((message) => message.runs && message.runs !== 'none')
    .filter((message) => !demanded(message).has(message.runs === 'tests' ? 'tests' : 'run'));
  assert.deepEqual(missing.map(({ runs, text }) => `${runs} | ${text.slice(0, 160)}`), []);
});

test('«Entendí» says a file when it is one, and none when it is not', () => {
  const FILES = new Set(['document', 'spreadsheet', 'presentation', 'pdf', 'file', 'image']);
  assert.deepEqual(wrong((message) => {
    const { action, deliverable } = buildRequestBrief({ prompt: message.text });
    const makes = ['create', 'transform', 'edit'].includes(action) && FILES.has(deliverable.kind) && (deliverable.kind !== 'image' || deliverable.format === 'svg');
    return makes ? is(message, 'file', 'picture', 'visual') : !only('file')(message);
  }), []);
});

test('an old year next to today does not keep it from being looked up', () => {
  const today = ['¿A cuánto está el dólar hoy comparado con 2020?', '¿Quién es el presidente actual de Perú y quién era en 2020?'];
  const past = ['¿Quién era presidente en 2020?', '¿quién ganó el mundial de 1986?', '¿Qué pasó un día como hoy en 1980?', 'precio del dólar en marzo de 2020'];
  for (const text of today) assert.deepEqual([readNeeds(text).today, readNeeds(text).search], [true, true], text);
  for (const text of past) assert.equal(readNeeds(text).today, false, text);
});
