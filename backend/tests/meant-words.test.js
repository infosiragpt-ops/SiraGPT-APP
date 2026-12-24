'use strict';

// Luis, 2026-12-24: he asked for an Excel, the phone's corrector sent «crea un
// excelente que pueda medir mis ingresos y gatos», and the chat drew a picture.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { meantWords } = require('../src/services/meant-words');
const { pictureRequest } = require('../src/services/media/media-request');
const { shouldRunAgentRunner } = require('../src/services/agent-runner');
const { buildRequestBrief } = require('../src/services/request-brief');

const LITERAL = 'crea un excelente que pueda medir mis ingresos y gatos';

test('the sentence of the screenshot is a spreadsheet for the document agent, never a picture', () => {
  assert.equal(meantWords(LITERAL), 'crea un excel que pueda medir mis ingresos y gastos');
  assert.equal(pictureRequest(LITERAL).asks, false);
  assert.equal(shouldRunAgentRunner({ text: LITERAL }), true);
  assert.equal(buildRequestBrief({ prompt: LITERAL }).deliverable.format, 'xlsx');
});

test('what the corrector or the thumb changed is read as it was meant', () => {
  for (const [said, meant] of [
    ['Créame un excelente para mis ventas', 'Créame un excel para mis ventas'],
    ['hazme un excelente', 'hazme un excel'],
    ['pásalo a excelente por favor', 'pásalo a excel por favor'],
    ['un cuadro en excelente', 'un cuadro en excel'],
    ['make me an excellent that tracks my expenses', 'make me an excel that tracks my expenses'],
    ['crea un exel de ventas', 'crea un excel de ventas'],
    ['haz un wrod sobre la célula', 'haz un word sobre la célula'],
    ['una presentación en power pint', 'una presentación en powerpoint'],
    ['control de gatos e ingresos', 'control de gastos e ingresos'],
    ['gatos mensuales', 'gastos mensuales'],
  ]) assert.equal(meantWords(said), meant);
});

test('an excellent summary and real cats stay as they are', () => {
  for (const said of [
    'haz un excelente resumen de la clase', 'crea un excelente informe', 'saqué un excelente en mi examen',
    'quiero un excelente trabajo de investigación', 'crea un excelente y creativo logo', 'en excelente calidad',
    'Excelente. Crea un informe', 'mis gatos comen mucho', 'una imagen de gatos y perros', 'compras de gatos',
    'un logo con dos gatos', 'cell phone', '', 'hola', 'mi Excel y mi PowerPoint', 'un Power Point',
    // praise after a comma, a state, a name, a cup and the cats of a shelter
    'haz un excelente, claro y breve resumen', 'make an excellent, persuasive cover letter', 'mi casa está en excelente para vender',
    'un informe de Exel Logistics', 'un informe de la empresa exel', 'crea un word sobre el kero inca', 'dibuja un kero',
    'crea un excel de compras, gatos y perros', 'crea un excel para mi refugio: gatos, ventas y donaciones', 'crea un excel de gatos y gastos',
  ]) assert.equal(meantWords(said), said);
  for (const [said, meant] of [['kero un resumen', 'quiero un resumen'], ['hola kero una ppt', 'hola quiero una ppt'], ['crea un excelente, que sume mis gastos', 'crea un excel, que sume mis gastos']]) assert.equal(meantWords(said), meant);
  assert.equal(meantWords(null), '');
});
