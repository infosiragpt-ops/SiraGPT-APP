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

test('spoken, with everything people say around it, it is still a change of what is there', () => {
  all('change', [
    'Hola, ¿qué tal? Quiero que me ayudes a cambiar la presentación a color rosado, por favor', 'ya, está bien, pero cámbialo a color rosado por favor', 'en teoría debería cambiar la PPT a color rosado',
    'Oye Sira, mira, la presentación está bien, pero quiero que la cambies a color rosado y que las letras sean más grandes', 'mejor ponlo en rosado, digamos, un rosado bonito', 'se supone que te pedí que lo cambies a rosado',
    'Ok, me gustó, pero ahora quiero que la pongas en color rosado porque la profesora pidió que sea de ese color', 'creo que se vería mejor en rosado', 'para mañana la necesito en rosado', 'tengo que exponer mañana, hazla más resumida', 'En lugar de blanco, el fondo rosado',
    'que el fondo sea rosado y las letras negras', 'por favor necesito que el diseño sea más profesional porque es para mi jefe', 'es para una exposición de 10 minutos, hazla más corta', 'puedes hacerlo más corto, digamos de unas 5 diapositivas',
    'en la segunda diapositiva pon una imagen', 'hazlo a todo color', 'dale más vida', 'Se puede cambiar a rosado?', 'Es posible que sea rosado?', 'Quiero que esa presentación me la des en PDF también',
  ]);
  assert.equal(read('quiero descargarla otra vez'), 'same');
  all('change?', ['es para una exposición de ciencias, hazla más corta', 'Está bien, pero le falta la parte de control, agrégala después de dirección por favor']);
});

test('what is refused is not asked for', () => {
  all('change', ['No me des otra presentación, solo cambia el color a rosado', 'No, no quiero otra PPT, quiero la misma PPT pero en color rosado', 'O sea, yo te pedí que cambies el color de la presentación a rosado, no que hagas otra presentación']);
  for (const prompt of ['no lo cambies', 'no cambies nada']) assert.deepEqual([readDocumentRequest(prompt, deck).want, readDocumentRequest(prompt, deck).sure], [null, false], prompt);
});

test('spoken, with its own topic, it is one more', () => {
  all('new', [
    'Ok, me gustó. Ahora quiero que me hagas una PPT pero de otro tema, de contabilidad', 'Muy bien, gracias. Ahora necesito que me ayudes con otra presentación que trate sobre los tipos de empresas', 'Dame una PPT de color rosado sobre el Día de la Madre',
    'Crea un documento en word sobre la importancia de cambiar los hábitos', 'Quiero una PPT que explique qué es la inteligencia emocional', 'Haz una presentación de cómo mejorar la comunicación en el equipo',
  ]);
  assert.equal(read('Ahora quiero que me hagas lo mismo pero de contabilidad'), 'new?');
  for (const topic of ['la falta de agua', 'la teoría de la relatividad', 'la realidad', 'el perdón', 'el momento lineal', 'el inicio de la vida', 'la vida', 'cómo exponer bien', 'la no violencia']) assert.equal(read(`dame una ppt de ${topic}`), 'new', topic);
});

test('a text to translate is the one of the message, unless the document is named', () => {
  for (const prompt of ['traduce hola al inglés', 'Traduce me gusta el fútbol al inglés']) assert.equal(readDocumentRequest(prompt, deck).about, false, prompt);
  all('change', ['tradúcela al inglés', 'traduce la presentación al inglés', 'traduce el título al inglés']);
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

test('a change that comes with something asked in words is a change', () => {
  const about = { 'change?': [
    'lee la presentación y cambia el fondo a rosado', 'analiza la ppt y corrige los errores', 'léela y hazla más corta', 'quiero que la leas y la cambies a rosado', '¿puedes leer la ppt y cambiar el fondo a rosado?', 'analiza la ppt y tradúcela al inglés',
    'dime si está bien y cambia el fondo a rosado', 'lee la presentación cambia el fondo a rosado', 'dime si falta algo y agrégalo', 'dime qué errores tiene y corrígelos', 'explícame la ppt y mejórala', 'revisa la ppt y corrige la ortografía', 'revísala y ponla en rosado',
    'quiero que cambies el fondo a rosado y me digas cómo quedó', 'cambia el fondo a rosado y dime cómo quedó', 'corrige los errores y explícame qué cambiaste', 'necesito que analices la ppt y que corrijas los errores', 'explícame la diapositiva 3 y cambia su título', 'read the presentation and change the background to pink',
  ], change: ['resúmela en 5 diapositivas', 'resúmela en cinco láminas'], 'words?': ['hazme un resumen y agrega ejemplos', 'explícame la ppt y agrega ejemplos', 'resúmela y tradúcela', 'revisa si hay errores', 'revisa la ortografía', 'resúmela en 3 puntos', 'resúmela en 3 puntos de la ppt'], words: [
    'dime si el fondo cambia a rosado', 'analiza la ppt y dime si el título cambia', 'dime si al final mejora el diseño', 'dime cuánto mejora la ppt si la pongo en rosado', 'tell me if the background changes to pink', 'revisa la ppt', 'revísala y dime qué falta',
    'necesito que la leas y me digas si está bien', 'verifica si está completa', '¿está bien?', '¿quedó bien?', 'léela en 5 minutos, la ppt',
    'analiza la ppt y recomienda cambios', 'analiza la ppt y dime qué mejorarías', 'lee la ppt y sugiere mejoras en el diseño', 'explícame cómo cambiar el fondo', 'dime cómo analizar la ppt y corregir los errores', 'explícame qué cambia si la pongo en rosado',
    'mejora el resumen', 'cuéntame cómo quedó y qué cambiaste', 'dame 3 mejoras para la ppt', 'lee la ppt y dime si está bien',
  ] };
  for (const [expected, prompts] of Object.entries(about)) all(expected, prompts);
});

test('how it looks is all that it says only when nothing else is asked', () => {
  const looks = (prompt) => readDocumentRequest(prompt, deck).looks;
  for (const prompt of ['ponla en rosado', 'ponla en #1E3A8A', 'la verdad ponla en rosado', 'en teoría debería cambiar la PPT a color rosado', 'al final ponla en rosado', 'agrega un fondo rosado', 'mejora el diseño y ponla en rosado', 'lee la presentación y cambia el fondo a rosado']) assert.equal(looks(prompt), true, prompt);
  for (const prompt of ['ponla en rosado y agrega la teoría', 'agrega la teoría en rosado', 'el final en rosado', 'ponla en rosado y complétala', 'hazla rosada y corrígela', 'hazla rosada y más completa', 'explícame la ppt y ponla en azul', 'make it blue and improve it']) assert.equal(looks(prompt), false, prompt);
});

test('another colour is all that it orders only when nothing else is asked', () => {
  const recolours = (prompt) => readDocumentRequest(prompt, deck).recolours;
  for (const prompt of ['ponla en rosado', 'ponlas todas rosadas', 'cambia el fondo de la segunda diapositiva a rosado', 'pon el fondo azul de mi marca', 'ponla en azul oscuro', 'cambia el fondo de las láminas a #1E3A8A', 'cambia el diseño a rosado', 'ponla rosada porfa que se vea bonita']) assert.equal(recolours(prompt), true, prompt);
  for (const prompt of ['ponlas rosadas y agrega la teoría', 'ponlas rosadas y ponle un índice', 'en azul y agrega animaciones', 'en rosado y en formato vertical', 'en rosado y con márgenes más grandes', 'ponla rosada y en mayúsculas', 'en azul con otra tipografía', 'en rosado y más profesional',
    'cámbiale el diseño y ponla en rosado', 'ponla en rosado y pásala a word', 'ponla en rosado y ponle fuentes APA', 'ponlas en rosado y más cortas', 'agrega ejemplos']) assert.equal(recolours(prompt), false, prompt);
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

test('a document that is talked about is not one that is asked for', () => {
  for (const prompt of ['no puedo abrir un pdf', 'te voy a mandar un pdf', 'te mando un word ahora', 'quiero que leas un pdf', 'voy a subir un excel', 'quiero firmar un pdf', 'estoy haciendo una ppt y no sé qué poner',
    'pasos para hacer una presentación', 'necesito pasar un pdf a word', 'tengo un pdf de la clase', 'me enviaron un excel de ventas', 'ya hice una ppt de la célula', 'quiero aprender excel financiero', 'enséñame a hacer una ppt']) {
    for (const document of [undefined, deck]) {
      const { want, another } = readDocumentRequest(prompt, document);
      assert.ok(want !== 'new' && want !== 'change' && !another, `${prompt}: ${want}`);
    }
  }
  for (const prompt of ['quiero hacer una ppt de la célula', 'tengo que hacer un informe de la célula en word', 'ayúdame a hacer una ppt de la célula', '¿me puedes mandar un pdf de la célula?', 'quiero que me hagas una ppt de la célula',
    'de la célula una ppt por favor', 'lo que quiero es una ppt de la célula', 'necesito urgente un word de la célula', 'mi jefe quiere un informe de la célula en pdf', 'hazme ahora por favor un word de la célula']) {
    assert.equal(read(prompt, {}), 'new', prompt);
  }
});

test('what has nothing to do with the presentation that is there leaves it alone', () => {
  for (const prompt of ['hazme una página web azul', 'crea una landing page', 'arregla mi código', 'cambia 100 euros a pesos', 'convierte 10 dólares a soles', 'corrige este texto: ola como estas', 'traduce lo siguiente: buenos días',
    'la ppt le gustó a mi jefe', 'quedó muy bien', 'borra la presentación', 'elimínala', 'cambia el modelo', 'mi jefe pidió la ppt para hoy', 'ya te mando el pdf', 'ahora te paso el word', 'convierte pdf a word', 'quiero convertir un pdf a word',
    'corrige un word', 'quiero editar un pdf', 'dame 5 títulos para mi tesis', 'dame más ejemplos', 'dame un color que combine con azul']) {
    const { want } = readDocumentRequest(prompt, deck);
    assert.ok(want === null || want === 'same', `${prompt}: ${want}`);
  }
  all('words', ['¿puedes generar archivos word?', '¿haces presentaciones?', '¿aceptas archivos pdf?', '¿qué es un pdf?', 'explícame qué es un excel', 'dame consejos para una ppt']);
  assert.equal(read('hazme una hoja de cálculo con mis gastos'), 'new');
  // And what sounds like it and is about the document.
  all('change', ['me gusta, pero más corta', 'está bien pero más corta', 'me encantó, ahora pásala a word', 'mi jefe la quiere en rosado', 'hazla para mi jefe', 'que la entienda un niño', 'agrega más ejemplos', 'dame 10 diapositivas',
    'edita el título', 'convierte la ppt a word', 'conviértela en un word', 'quita la imagen de la portada', 'dame más ejemplos en la lámina 3']);
  assert.equal(yesOrNo('hazlo mejor'), null);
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

test('«add a chart to it» and «una de las hojas» speak of the document that is there', () => {
  all('change?', ['add a chart to it']);
  // What is wrong with it is for whoever has the conversation to say; it is not one more.
  all('null?', ['una de las hojas está vacía', 'one of the slides is empty']);
  all('new?', ['hazme una de los incas']);
});
