'use strict';

/**
 * Once the chat had a file, attached or generated earlier, the document agent
 * took every message with a work verb: after one Word, «hazme un chiste» or
 * «genera una contraseña» ran as an edit of it (78 of these 79 did), and
 * «hazme 5 preguntas de este pdf» could only end with a new file or an error.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { shouldRunAgentRunner, isCreateDocumentRequest } = require('../src/services/agent-runner');
const { worksOnFile } = require('../src/services/agent-runner/file-work');
const { buildRequestBrief, routingHints } = require('../src/services/request-brief');

const list = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const file = (name, mimeType) => [{ id: 'f1', name, originalName: name, mimeType }];
const ATTACHED = {
  docx: file('tesis.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
  pdf: file('clase.pdf', 'application/pdf'),
  xlsx: file('gastos.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
};
const wrong = (texts, expected, turn) => texts.filter((text) => shouldRunAgentRunner({ text, ...turn }) !== expected);

const NOT_ABOUT_A_FILE = list(`
  hazme un chiste
  crea un cuento
  genera una contraseña segura
  hazme 5 preguntas de historia
  hazme un resumen de la segunda guerra mundial
  genera una tabla de multiplicar
  crea una receta de ceviche
  hazme un plan de estudio
  crea una lista de compras
  crea un correo para mi jefe
  hazme una carta de amor
  arma un equipo de futbol con jugadores peruanos
  make me a joke
  create a password
  crea un acrostico con mi nombre
  hazme el favor de explicarme la celula
  genera un usuario y contraseña
  ponme un ejemplo
  ponme musica
  cambia de tema
  cambia mi contraseña
  agrega una reunión mañana a las 9
  agrega un evento a mi calendario
  borra mis recuerdos
  pon una alarma a las 7
  hazme un cuadro comparativo de la mitosis y la meiosis
  hazme otro chiste
  hazme 10 preguntas de opcion multiple y pon las respuestas al final
  ¿por qué cambia el clima?
  que genera el calentamiento global
  ¿quién crea las leyes?
  explicame como se genera la energia
  explicame a fondo la fotosintesis
  que es un arma biologica
  que es el fondo monetario internacional
  ¿el agua cambia de color con la temperatura?
  hazme la tarea de matematicas
`);

const ABOUT_THE_FILE = list(`
  hazme una lámina más sobre costos
  crea una portada
  genera otra con menos láminas
  hazme una versión más corta
  crea una version en ingles
  genera el capítulo 2
  crea la introducción
  hazme las conclusiones
  agrega una conclusión
  genera el índice
  cambia el color a azul
  ponle un título
  genera una hoja con el resumen
  crea una tabla en la hoja 2
  hazme una grafica con esos datos
  corrige la ortografía
  corrige la ortografia y dime que cambiaste
  donde dice 2025 pon 2026
  como titulo pon Ventas
  hazme otra
  hazme uno igual pero para mi hermano
  hazme otra copia
  genera el pdf
  arma la tabla de gastos del documento
  añade 3 preguntas
  hazme un resumen y agrégalo al final
  crea un resumen al final del documento
  genera 5 preguntas en la última lámina
  crea un fondo azul
  cambia el titulo y hazme un resumen
`);

test('after a generated file, an ordinary request stays in the chat', () => {
  for (const priorArtifactFormat of ['docx', 'pptx', 'xlsx', 'pdf', 'png']) {
    assert.deepEqual(wrong(NOT_ABOUT_A_FILE, false, { hasPriorArtifacts: true, priorArtifactFormat }), [], priorArtifactFormat);
  }
});

test('a change to that file, a part of it or another one like it still reaches the document agent', () => {
  for (const priorArtifactFormat of ['docx', 'pptx', 'xlsx', 'pdf']) {
    assert.deepEqual(wrong(ABOUT_THE_FILE, true, { hasPriorArtifacts: true, priorArtifactFormat }), [], priorArtifactFormat);
  }
});

test('words asked about an attached document are answered in the chat', () => {
  const words = list(`
    hazme 5 preguntas de este pdf
    hazme 10 preguntas de opcion multiple sobre el documento
    hazme 10 preguntas basadas en el documento
    hazme un resumen
    hazme un resumen del documento
    hazme un resumen de este word
    hazme un resumen de lo que dice en la página 3
    hazme un resumen de la tabla que esta en la pagina 3
    genera un cuestionario de este archivo
    genera 20 preguntas a partir del word
    crea un mapa conceptual de esto
    crea tarjetas de estudio
    crea un ejemplo con los datos del excel
    genera un titulo para mi tesis
    hazme una explicacion de lo que dice en el documento
    hazme 10 preguntas y pon las respuestas al final
    make a summary of this document
    create 5 questions about the pdf
    que genera el calentamiento global segun el pdf
    ¿cómo cambia la temperatura según el documento?
    ¿quién crea las leyes?
  `);
  for (const [name, files] of Object.entries(ATTACHED)) assert.deepEqual(wrong(words, false, { files, fileIds: ['f1'] }), [], name);
  assert.deepEqual(wrong(words, false, {}), [], 'and they make no file when none is attached');
});

test('changing the attached document, or making a file from it, still reaches the document agent', () => {
  const work = list(`
    ponle una portada
    corrige la ortografia y dime que cambiaste
    crea un indice
    genera las conclusiones
    crea una tabla en word
    elimina la pagina 3
    hazme un informe de este documento
    crea una lista en la ultima pagina
    hazme un resumen y agrégalo al final
    hazme una version en ingles del documento
    cambia el titulo y hazme un resumen
    hazme un resumen en word
    hazme un resumen del documento en pdf
    genera 5 preguntas en un word
    crea un pdf con las preguntas del word
    crea unas diapositivas con el resumen de este pdf
    hazme una presentacion de este documento
    quiero que crea un word con el resumen
  `);
  for (const [name, files] of Object.entries(ATTACHED)) assert.deepEqual(wrong(work, true, { files, fileIds: ['f1'] }), [], name);
});

test('the file they name is what to read, unless they ask for the answer in it', () => {
  for (const text of ['hazme un resumen del documento', 'hazme un guion para la presentación', 'genera preguntas de la ppt', 'que genera el calentamiento segun el pdf']) assert.equal(isCreateDocumentRequest(text), false, text);
  for (const text of ['hazme un resumen en word', 'crea un word con el resumen del pdf', 'hazme un documento con 10 preguntas', 'genera el documento', 'crea la presentación del documento']) assert.equal(isCreateDocumentRequest(text), true, text);
});

test('a drawing goes into an attached Office file; from a PDF it is drawn in the chat', () => {
  assert.equal(worksOnFile('crea una tabla con los autores', { attached: true, format: 'docx' }), true);
  assert.equal(worksOnFile('crea una tabla con los autores', { attached: true, format: null }), false);
  assert.equal(worksOnFile('genera una formula para sumar los gastos', { format: 'xlsx' }), true);
  assert.equal(worksOnFile('genera una formula para sumar los gastos', { format: 'pptx' }), false);
});

test('«cambia de tema» is not a new theme for the generated deck', () => {
  const read = (prompt) => routingHints(buildRequestBrief({
    prompt,
    history: [{ role: 'user', content: 'crea una ppt de la célula' }, { role: 'assistant', content: 'Listo, aquí tienes tu presentación.' }],
    attachments: [],
    priorArtifact: { id: 'a1', filename: 'celula.pptx', format: 'pptx' },
  }));
  assert.equal(Boolean(read('cambia de tema').editsGeneratedOfficeFile), false);
  assert.equal(Boolean(read('cambia el tema a uno oscuro').editsGeneratedOfficeFile), true);
});

test('reading a long message takes no time', () => {
  const started = process.hrtime.bigint();
  for (const text of ['se se se me '.repeat(3000), 'hazme un resumen '.repeat(2000), 'al final de la '.repeat(3000), 'que se cambia '.repeat(3000), '¿'.repeat(20000), 'hazme una '.repeat(3000)]) {
    worksOnFile(text, { attached: true });
    isCreateDocumentRequest(text);
  }
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 3000);
});
