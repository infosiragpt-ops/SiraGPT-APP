'use strict';

// Every reader of a message, over what another writer made up and labelled
// without seeing the code. The ones it was wrong about when they were written
// were corrected afterwards, so this keeps what was gained; it does not measure
// how a new message is read. What is still read otherwise is named below.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { asksForAFile, formatAsked } = require('../src/services/file-request');
const { needsFreshWebContext } = require('../src/orchestration/web-search-tools');
const { readCodingRequest } = require('../src/services/agents/coding-request');
const { readNeeds } = require('../src/services/agents/request-needs');
const { readComputerRequest } = require('../src/services/computer/computer-request');
const { buildRequestBrief } = require('../src/services/request-brief');
const { contexts, messages: lines } = require('./fixtures/messages-read-blind.json');

const messages = lines.map(([text, asks, format, context]) => {
  const [person, answer, made] = contexts[context] || [];
  const history = person ? [{ role: 'user', content: person }, { role: 'assistant', content: answer }] : [];
  return { text, asks, format: format || null, history, made };
});
const wrong = (asks, isRight, accepted = []) => messages.filter((message) => asks.includes(message.asks) && !isRight(message)).map(({ text }) => text).filter((text) => !accepted.includes(text));

// They take it from the last answer: document-judge reads them (short-messages.test.js).
const OF_THE_LAST_ANSWER = ['quiero descargarlo', 'si', 'dale', 'sí por favor, pero que tenga portada', 'los dos', 'el primero', 'donde lo descargo'];

test('what asks for a file is read as one, in its format, and nothing else is', () => {
  assert.deepEqual(wrong(['file', 'several'], ({ text }) => asksForAFile(text), [...OF_THE_LAST_ANSWER, 'clona https://github.com/juanp/inventario.git y corre los tests']), []);
  assert.deepEqual(wrong(['file'], ({ text, format }) => !format || !asksForAFile(text) || [format, null].includes(formatAsked(text))), []);
  assert.deepEqual(wrong(['answer', 'search'], ({ text }) => !asksForAFile(text)), []);
});

test('«Entendí» names no file where an answer was asked for, and asks back only what is missing', () => {
  const brief = ({ text, history, made }) => buildRequestBrief({
    prompt: text, recentTurns: history.map((turn) => ({ ...turn, text: turn.content })), attachments: [],
    priorArtifact: made ? { filename: made, name: made, format: made.split('.').pop() } : null,
  });
  const FILES = ['document', 'spreadsheet', 'presentation', 'pdf', 'file'];
  assert.deepEqual(wrong(['answer'], (message) => { const { action, deliverable } = brief(message); return !['create', 'edit', 'deliver'].includes(action) || !FILES.includes(deliverable?.kind); }), []);
  assert.deepEqual(wrong(['file', 'answer', 'search', 'software', 'repository', 'run', 'picture', 'errand'], (message) => !brief(message).ambiguity?.ask), []);
});

test('the web is read before answering when the answer changes with time', () => {
  // The agent of the turn looks for the articles with its own tool. «dónde pago», «cómo lo veo»: nothing says that it changes.
  const accepted = ['me buscas 5 articulos cientificos sobre burnout en enfermeras de 2023 en adelante', 'facturas de luz vencidas donde pago', 'recibo de luz enel como lo veo', 'recibo de agua sedapal cuanto debo'];
  assert.deepEqual(wrong(['search'], ({ text, history }) => needsFreshWebContext(text, history) || readNeeds(text).search, accepted), []);
  // A price or tomorrow's weather is looked up although the writer expected an answer.
  const looked = ['cuanto cuesta power point', 'quiero un informe del clima de mañana', 'certificado de antecedentes policiales cuanto cuesta', 'presupuesto publico del peru 2025 cuanto es'];
  assert.deepEqual(wrong(['answer'], ({ text, history }) => !needsFreshWebContext(text, history), looked), []);
});

test('neither programming nor the cloud computer opens for something else', () => {
  assert.deepEqual(wrong(['file', 'answer'], ({ text }) => !readCodingRequest(text, {}).active), []);
  assert.deepEqual(wrong(['file', 'several', 'answer', 'search', 'software', 'repository', 'run', 'picture'], ({ text }) => readComputerRequest(text).live !== true, ['busca en internet los mejores celulares por menos de 1000 soles']), []);
});
