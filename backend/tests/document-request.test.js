'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readDocumentRequest, convertedFormat, yesOrNo } = require('../src/services/document-request');

const deck = { files: [{ name: 'Gestion_administrativa.pptx', format: 'pptx' }] };
const read = (prompt, document = deck) => { const { want, sure } = readDocumentRequest(prompt, document); return `${want}${sure ? '' : '?'}`; };
const all = (expected, prompts) => { for (const prompt of prompts) assert.equal(read(prompt), expected, prompt); };

test('how it looks, how long it is or in what language is a change of the document that is there, however it is said', () => {
  all('change', [
    'cámbialo a color rosado', 'cámbiala a color rosado', 'cambia el color a rosado', 'ponlo de color rosado', 'hazlo rosado', 'lo quiero en color rosado',
    'que sea de color rosado', 'en rosado', 'rosado', 'la misma pero en rosado', 'ahora hazla en color rosado', 'dame la misma ppt en rosado', 'dámela en rosado',
    'quiero la ppt en color rosado', 'haz la ppt en color rosado', 'genera la ppt en color rosado', 'dame una ppt en color rosado', 'cambia la ppt a color rosado',
    'la quiero rosadita', 'puedes ponerla en color rosado?', '¿puedes cambiarla a rosado?', '¿me la cambias a rosado?', 'cambialo a color rozado porfavor', 'CAMBIALO A COLOR ROSADO',
    'dije que la ppt en rosado', 'me refiero a que la cambies a rosado', 'no, en rosado', 'make it pink', 'now in blue', 'ahora en azul', 'ponle fondo negro', 'letra más grande',
    'hazlo más corto', 'hazla de 5 diapositivas', 'que tenga 10 diapositivas', 'agrega más diapositivas', 'más texto', 'sin imágenes', 'ponle portada', 'hazla para niños',
    'tradúcelo al inglés', 'mejor en ingles', 'translate it to english', 'más profesional', 'mejórala', 'corrígelo', 'cambia el diseño',
    'ponle un logo', 'mejora la presentación', 'ahora en word', 'pásalo a pdf', 'mándamela en word', 'pásame el word', '¿me la puedes pasar en pdf?', 'hazla de nuevo pero en rosado',
    'ponla de color rosado', 'hazme la ppt de color rosado', 'dame la ppt de fondo rosado', 'ahora una de color azul', 'cambia el fondo de la portada a rosado', 'píntala de rosa', 'ponla de color café', 'ponlo en un excel',
    'conviértelo en una presentación', 'expórtalo a excel', 'guárdalo en pdf', 'quiero que sea de 5 láminas', 'hazme una ppt con más imágenes', 'dame una ppt más profesional', 'centra los títulos', 'numera las diapositivas',
  ]);
  all('change?', ['¿y en rosado?', '¿lo tienes en pdf?']);
});

test('an order with its own topic is one more document', () => {
  all('new', [
    'dame una ppt de marketing digital', 'hazme otra presentación sobre la fotosíntesis', 'crea un word con la historia del Perú', 'necesito un excel de mis gastos',
    'ahora una ppt sobre recursos humanos', 'haz un informe de ventas', 'una presentación de biología', '¿me das una ppt de la célula?',
  ]);
});

test('a topic is a topic, whatever its words mean elsewhere', () => {
  for (const topic of [
    'producción', 'productos lácteos', 'inclusión', 'mejora continua', 'metodología de la investigación', 'metabolismo', 'construcción', 'adaptación', 'creatividad', 'armas', 'armonía', 'danza', 'hacienda',
    'ordenadores', 'reducción de costos', 'aplicaciones móviles', 'cambio climático', 'mejora y adaptación', 'números', 'pasado y presente', 'la letra de cambio', 'el color en el arte', 'psicología del color',
    'los niños', 'estudiantes universitarios', 'la imagen corporativa', 'el inglés', 'el vino', 'café', 'rosas', 'la calidad', 'calidad total', 'presupuesto', 'clientes', 'el cuento infantil', 'el resumen ejecutivo',
    'la trata de personas', 'cuentas por cobrar', 'evaluación de desempeño', 'marketing y agrega imágenes', 'ventas y ponle un logo', 'ventas para niños en color azul',
  ]) for (const order of ['dame una ppt de', 'hazme un word sobre', 'crea una presentación acerca de', 'ppt de', 'otra presentación de']) assert.equal(read(`${order} ${topic}`), 'new', `${order} ${topic}`);
  all('new', ['hazme una ppt sobre Excel', 'diapositivas de la célula', '10 diapositivas de biología', 'hazme en un word la historia del Perú', 'lee el pdf y crea una ppt de los costos', 'make a ppt about climate change',
    'dame una ppt mejora continua', 'quiero una ppt de color rosado sobre gatos', 'dame una ppt rosada de marketing', 'haz un informe de mejora continua en word', 'otra ppt pero de producción']);
  all('new?', ['ahora hazme una de marketing digital', 'otra de ventas', 'hazme una de los incas', 'y una sobre el agua']);
  for (const prompt of ['dame más información de una de las etapas', 'elige una de las opciones']) assert.notEqual(readDocumentRequest(prompt, deck).want, 'new', prompt);
});

test('the name of the presentation that is there makes «una ppt» that one, when it only says how it has to look', () => {
  assert.equal(read('dame una ppt de la gestión administrativa pero en color rosado'), 'change');
  assert.equal(read('dame una ppt de la gestión administrativa pero en color rosado', {}), 'new');
  assert.equal(read('dame otra ppt de la gestión administrativa en color rosado'), 'new');
});

test('a summary or some questions asked for as a file are one more document, made of what is there', () => {
  for (const prompt of ['haz un resumen en word', 'resúmelo en word', 'dame 5 preguntas de la ppt en word', 'dame el resumen en pdf', 'escribe un guion en word']) {
    const { want, sure, from } = readDocumentRequest(prompt, deck);
    assert.deepEqual({ want, sure, from }, { want: 'new', sure: true, from: true }, prompt);
  }
  const { want, sure, own } = readDocumentRequest('haz un resumen de la fotosíntesis en word', deck);
  assert.deepEqual({ want, sure, own }, { want: 'new', sure: false, own: ['fotosintesis'] });
});

test('a question, a summary or an opinion is answered in words', () => {
  all('words', [
    '¿de qué trata?', 'explícame la diapositiva 3', 'hazme un resumen', 'resúmelo', '¿cuántas diapositivas tiene?', 'dame ideas para el título', '¿qué opinas?',
    'hazme 5 preguntas de la ppt', '¿de qué color es mejor?', 'cómo exporto esto a pdf', '¿me explicas la ppt?', '¿dónde está la ppt?', 'dime si está bien la diapositiva 2',
    'explícame cómo hacer una ppt de ventas', 'dime cómo hago una presentación', 'dame ideas para una ppt de marketing', '¿cómo hago una ppt de ventas?', 'escribe un guion para exponer la presentación',
  ]);
});

test('the same file is given again, and how it was before a change', () => {
  all('same', ['dame la ppt otra vez', 'pásame el archivo', 'mándame la presentación de nuevo', '¿me pasas la presentación?', 'no me llegó la ppt', 'no veo el archivo']);
  for (const prompt of ['vuelve a la versión anterior', 'déjala como estaba', 'deshaz el cambio', 'prefiero la primera versión']) {
    assert.deepEqual([read(prompt), readDocumentRequest(prompt, deck).before], ['same', true], prompt);
  }
  assert.deepEqual([read('vuelve a la anterior pero en azul'), readDocumentRequest('vuelve a la anterior pero en azul').before], ['change', true]);
});

test('what its words leave in doubt is left for who has the conversation', () => {
  for (const prompt of ['dame una ppt', 'otra', 'otra vez', 'sí', 'hazlo', 'eso no', 'no me gusta', 'cámbiale el color', 'agrega una diapositiva de costos', 'cambia el título a Ventas 2026',
    'le falta información de costos', 'agrégale conclusiones sobre el Perú', 'con ejemplos del Perú', 'no me gusta el azul']) {
    const { sure, about } = readDocumentRequest(prompt, deck);
    assert.deepEqual({ sure, about }, { sure: false, about: true }, prompt);
  }
  assert.equal(readDocumentRequest('cámbiale el color').lacks, 'colour');
});

test('what has nothing to do with a document is not about it', () => {
  for (const prompt of ['hola', 'gracias', 'gracias, quedó muy bien', 'genera una contraseña segura', 'quién ganó el mundial', 'cambia de tema', 'crea una imagen de un gato',
    'recuérdame mañana a las 9 pagar la luz', 'busca vuelos a cusco', 'háblame de la planificación', 'cuánto cuesta el plan pro', '¿y los costos?']) {
    assert.equal(readDocumentRequest(prompt, deck).about, false, prompt);
  }
});

test('the name of the file and the format it has to become are not its topic', () => {
  assert.equal(read('la de gestión en azul'), 'change');
  assert.deepEqual(readDocumentRequest('pasa la ppt a word').into, ['docx']);
  assert.equal(convertedFormat('pasa la ppt a word', deck.files), 'docx');
  assert.equal(convertedFormat('la ppt en azul', deck.files), null);
});

test('a short reply accepts or declines, whatever it comes with', () => {
  for (const prompt of ['sí', 'si', 'dale por favor', 'ok', 'claro que sí', 'por supuesto', 'adelante', 'hazlo', 'está bien', 'de acuerdo', 'sí, gracias']) assert.equal(yesOrNo(prompt), 'yes', prompt);
  for (const prompt of ['no', 'no gracias', 'mejor no', 'así está bien', 'ahora no', 'no hace falta']) assert.equal(yesOrNo(prompt), 'no', prompt);
  for (const prompt of ['hola', 'gracias', 'ok, gracias', 'sí, en rosado', 'la primera', 'sí, los dos']) assert.equal(yesOrNo(prompt), null, prompt);
});

test('a long message is read in a moment', () => {
  const long = `${'más importantes y otra vez la misma presentación en color rosado sin las '.repeat(400)}fin`;
  const started = process.hrtime.bigint();
  readDocumentRequest(long);
  yesOrNo('sí '.repeat(2000));
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 500);
});
