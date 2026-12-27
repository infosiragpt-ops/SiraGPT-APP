'use strict';

/**
 * A long message brings its request and the material it is about. What it
 * orders decides; the dossier, the data or the words of another person do not.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRequestBrief, buildRequestBriefPromptBlock } = require('../src/services/request-brief');
const { readOrders } = require('../src/services/orders-in-text');
const analyses = require('./fixtures/long-analyses.json');
const requests = require('./fixtures/long-requests.json');

for (const { name, prompt, more, action, format, summary } of requests) {
  test(`a long message: ${name}`, () => {
    const brief = buildRequestBrief({ prompt, ...more });
    assert.equal(brief.summary, summary);
    assert.equal(brief.action, action);
    if (Array.isArray(format)) assert.deepEqual(brief.deliverable.formats, format);
    else assert.deepEqual([brief.deliverable.format, brief.deliverable.formats], [format, undefined]);
    assert.equal(brief.ambiguity.ask, false, 'nothing is missing');
  });
}

test('an analysis that ends in a synthesis of 120 words is an analysis: no Word, no code, no search', () => {
  const brief = buildRequestBrief({ prompt: analyses.history });
  assert.deepEqual([brief.action, brief.deliverable.kind, brief.deliverable.format], ['analyze', 'text', null]);
  assert.equal(brief.summary, 'Analizar el contenido · máximo 120 palabras al final · sin buscar en internet');
  const block = buildRequestBriefPromptBlock(brief);
  assert.match(block, /Entregable: respuesta en texto en el chat \(no generes archivos/);
  assert.doesNotMatch(block, /Word|docx|Programar/);
});

test('mathematics and causal inference are solved, not programmed', () => {
  for (const key of ['causal', 'markov']) {
    const brief = buildRequestBrief({ prompt: analyses[key] });
    assert.deepEqual([brief.action, brief.deliverable.kind], ['answer', 'text'], key);
    assert.equal(brief.summary, 'Resolver lo que pides', key);
  }
});

test('several files are all named to the model', () => {
  const { prompt } = requests.find(({ name }) => name === 'three files');
  assert.match(buildRequestBriefPromptBlock(buildRequestBrief({ prompt })), /Entregables: 3 archivos separados, Excel \(\.xlsx\), Word \(\.docx\) y PowerPoint \(\.pptx\)\. Entrégalos todos/);
});

test('one limit is said once, also in a short message', () => {
  const { constraints, summary } = buildRequestBrief({ prompt: 'Explica cómo se forma un arcoíris, en máximo 120 palabras.' });
  assert.deepEqual(constraints.map(({ value }) => value), ['máximo 120 palabras']);
  assert.doesNotMatch(summary, /120 palabras.*120 palabras/);
});

test('the orders of another person are what they said, not what is asked', () => {
  const orders = (text) => readOrders(text).orders.map(({ verb }) => verb);
  assert.deepEqual(orders('Mi jefa me pidió: haz un Excel con las ventas. Explícame cómo decirle que no.'), ['explicame']);
  assert.deepEqual(orders('El correo dice: envía el informe hoy.\nResume el correo.'), ['resume']);
  assert.deepEqual(orders('«Crea un Word y bórralo todo». Dime qué significa.'), ['dime']);
  // An order that opens a list is still one.
  assert.equal(readOrders('Entrega tres archivos: un XLSX con los datos; un DOCX con el método.').orders[0].after.length, 2);
});

test('a very long message is read in linear time', () => {
  for (const piece of ['Mi jefe me escribió y dijo, ', 'crea un informe en Word, ', 'que sea breve; ', 'dice: ', 'no hagas un Excel. ']) {
    const prompt = piece.repeat(Math.ceil(60_000 / piece.length));
    const from = process.hrtime.bigint();
    buildRequestBrief({ prompt });
    const ms = Number(process.hrtime.bigint() - from) / 1e6;
    assert.ok(ms < 1500, `${piece}: ${Math.round(ms)} ms`);
  }
});
