'use strict';

// A file is made when an order makes it. «presupuesto», «informe», «PDF» are
// also in what a person asks about, forbids, quotes or tells: «Para una prueba,
// recuerda estos datos: … presupuesto 120. Responde solo: Listo» came back as a
// document. Every reader that decides «a file» is asked here the same sentences.

const test = require('node:test');
const assert = require('node:assert/strict');

const { asksForAFile } = require('../src/services/file-request');
const { ordersRepositoryWork } = require('../src/services/agents/coding-request');
const { buildUniversalTaskContract } = require('../src/services/agents/universal-task-contract');
const { buildSemanticIntentAnalysis } = require('../src/services/agents/semantic-intent-router');
const { buildDocumentDeliveryPolicy } = require('../src/services/agents/document-delivery-policy');
const said = require('./fixtures/file-requests.json');

const contract = (message) => buildUniversalTaskContract({ rawUserRequest: message });
const routed = (message) => buildSemanticIntentAnalysis({ rawUserRequest: message, conversationHistory: [], files: [] }).intent;
const wrong = (messages, isRight) => messages.filter((message) => !isRight(message));

test('what orders a file, in any format or with a slip, is read as one', () => {
  assert.deepEqual(wrong(said.file, asksForAFile), []);
});

test('the words of a file that nobody orders are not', () => {
  assert.deepEqual(wrong(said.words, (message) => !asksForAFile(message)), []);
});

test('a task then demands no document, no tests and no format', () => {
  const demands = ({ required_extension: extension, required_tools: tools }) => [extension, ...tools.filter((tool) => /^(?:create_document|verify_artifact|run_tests)$/.test(tool))].filter(Boolean);
  // «answered»: a text that could be a file, and that is written in the chat when nobody says so.
  assert.deepEqual([...said.words, ...said.answered].map((message) => [message, demands(contract(message))]).filter(([, asked]) => asked.length), []);
  assert.deepEqual(wrong(said.words, (message) => buildDocumentDeliveryPolicy({ userRequest: message, goal: message }).mode !== 'doc_required'), []);
});

test('and the router leaves them in the chat', () => {
  assert.deepEqual([...said.words, ...said.answered].map((message) => [message, routed(message)]).filter(([, intent]) => /^(?:doc|ppt|agent_task)$/.test(intent)), []);
});

test('the words of Git and of long work count when they are ordered', () => {
  assert.deepEqual(wrong(said.repository, ordersRepositoryWork), []);
  assert.deepEqual(wrong(said.notRepository, (message) => !ordersRepositoryWork(message)), []);
  const isTask = (message) => routed(message) === 'agent_task';
  assert.deepEqual(wrong([...said.repository, ...said.longRun], isTask), []);
  assert.deepEqual(wrong([...said.notRepository, ...said.notLongRun], (message) => !isTask(message)), []);
});

test('a task that only names a document is asked for what it orders, no more', () => {
  const tools = (message) => contract(message).required_tools;
  assert.deepEqual(tools('Calcula con Python la media de 3, 5, 8 y 13'), ['finalize']);
  assert.ok(tools('Escribe una función en Python que ordene una lista y pruébala con tres casos').includes('run_tests'));
  assert.ok(tools('crea un word con esta información').includes('create_document'));
  assert.equal(contract('dame codigo python para ordenar una lista').required_extension, '.py');
});

test('typed all in capitals, or with spaces typed twice, it asks for the same', () => {
  const asks = ['Podría usted ser tan amable de ponerme en un exel los gastos del entierro', 'encuesta para imprimir, 15 preguntas sobre el comedor', 'solo me aceptan csv, pásame así estos productos: taza blanca 12'];
  const talks = ['No quiero un Word, solo dime la respuesta', '¿Qué diferencia hay entre un Word y un PDF?'];
  for (const said of [...asks, ...talks]) for (const typed of [said.toUpperCase(), said.replace(/ /g, '  ')]) assert.equal(asksForAFile(typed), asks.includes(said), typed);
});

test('asking what can be made is not asking for it', () => {
  for (const message of ['¿puedes crear presentaciones?', '¿Puedes hacer documentos de Word?', '¿sabes hacer hojas de cálculo?', 'Can you create spreadsheets?']) assert.equal(asksForAFile(message), false, message);
  for (const message of ['¿puedes crear una presentación de mi tesis?', '¿puedes hacer diapositivas sobre la célula?', 'can you make a PDF of this?']) assert.equal(asksForAFile(message), true, message);
});

test('code to paste is written in the chat, and there is nothing of it to test', () => {
  const { readNeeds } = require('../src/services/agents/request-needs');
  for (const message of ['Dame el código de un botón HTML rojo para pegarlo en mi web', 'Escribe un botón en HTML y CSS que diga Comprar', 'write a contact form in HTML']) {
    const { file, tests } = readNeeds(message);
    assert.deepEqual([asksForAFile(message), file, tests], [false, false, false], message);
  }
  const code = (order) => `${order}:\n\`\`\`python\ndef suma(a, b):\n    return a - b\n\`\`\``;
  assert.equal(readNeeds(code('Revisa este código y dime si está bien')).tests, false);
  assert.equal(readNeeds(code('Corrige este código')).tests, true);
  assert.equal(asksForAFile('Hazme la invitación a mi boda en HTML'), true);
});

test('a long text is read in linear time', () => {
  for (const piece of ['a word ', 'en un ', 'informe ', 'hazme un ', '«', 'presupuesto, ']) {
    const started = process.hrtime.bigint();
    asksForAFile(piece.repeat(20_000));
    ordersRepositoryWork(piece.repeat(20_000));
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 1500, `${JSON.stringify(piece)}: ${Math.round(ms)} ms`);
  }
});
