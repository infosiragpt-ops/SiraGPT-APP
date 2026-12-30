'use strict';

// Luis, 2026-12-24: he asked for an Excel, the phone's corrector sent «crea un
// excelente que pueda medir mis ingresos y gatos», and the chat drew a picture.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { meantWords, verbMeant } = require('../src/services/meant-words');
const { pictureRequest, pictureDoubt } = require('../src/services/media/media-request');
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

test('an order with its verb a slip away is asked about, and nobody\'s words change', () => {
  for (const [typed, verb] of [['geenra', 'genera'], ['ahz', 'haz'], ['jenera', 'genera'], ['divuja', 'dibuja'], ['crae', 'crea'], ['hzme', 'hazme'], ['ocupo', 'necesito'], ['asme', 'hazme'],
    ['crea', null], ['pina', null], ['busco', null], ['resume', null], ['constructor', null], ['', null]]) assert.equal(verbMeant(typed), verb, typed);

  for (const text of ['geenra una imagen de un gato', 'ahz un logo para mi tienda', 'divuja un gato en la luna', 'ocupo un logo para mi cafetería', 'buenas tardes crae un logo', 'hacé un afiche', 'crae seis imágenes de autos']) {
    assert.equal(meantWords(text), text);
    // Without the answer of the model nothing is drawn.
    assert.deepEqual([pictureDoubt(text), pictureRequest(text).asks], ['any', false], text);
  }
  // Price lists, addresses, compliments and what somebody else does.
  for (const text of ['Piña 3 soles, sandía 5 soles', 'Cra 15 # 93-60, Bogotá', 'Amé la portada, gracias', 'hase un par de días que no puedo dormir', 'ocupo una foto de stock en mi web, ¿me pueden cobrar?',
    'as a logo designer, I charge 50', 'Pedro hace una canción en 3 horas', 'repárame la ppt', 'tinta 5 litros, papel 3 cajas',
    // Words of their own, one letter away from an order.
    'dime una pintura famosa del renacimiento', 'dime un meme gracioso', 'creo un logo y no me gusta cómo queda', 'pinto una pared de azul y se ve oscura', 'name 5 famous logos',
    'hace un mes vendo stickers y casi nadie compra', 'hace 3 meses vendo stickers', 'hace unos días borré fotos de mi iphone, ¿se pueden recuperar?']) assert.equal(pictureDoubt(text), null, text);
});
