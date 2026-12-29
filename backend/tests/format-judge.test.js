'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { judgeFormats } = require('../src/services/media/format-judge');
const { formatReadings, readFormat, readNewFormat } = require('../src/services/media/picture-format');

let models = 0;
/** The answer of the model that the person chose, and what it was asked. */
async function judged(text, reply, { editing = false, ...rest } = {}) {
  const asked = [];
  const create = async ({ messages }) => {
    asked.push({ system: messages[0].content, user: messages[1].content });
    if (reply instanceof Error) throw reply;
    return { choices: [{ message: { content: reply } }] };
  };
  const readings = formatReadings(text, editing ? (part) => readNewFormat(part, { width: 1200, height: 800 }) : readFormat);
  // A model that failed rests: each question has its own.
  const runtime = { provider: 'OpenAI', model: `judge-${models += 1}`, client: { chat: { completions: { create } } } };
  return { answer: await judgeFormats({ runtime, text, readings, editing, ...rest }), asked };
}
const picks = async (...question) => (await judged(...question)).answer;

const FLYER = 'crea un flyer para mi pollería, WhatsApp y Facebook Don Pepe';

test('the canvases that the message may be about are numbered, with their size', async () => {
  const { answer, asked: [{ system, user }] } = await judged(FLYER, '1 3');
  assert.deepEqual(answer, [0, 2]);
  assert.match(system, /\n1\. vertical[^\n]*\(volante\), 14\.8 × 21 cm\n2\. vertical 9:16 \(WhatsApp\), 1080 × 1920 px\n3\. vertical 4:5 \(Facebook\), 1080 × 1350 px\n/);
  assert.match(system, /\n0\. None of them: the message says no canvas\.\n/);
  assert.equal(user, `<message>\n${FLYER}\n</message>`);
  // A shape has the name of its piece, and a piece its own.
  const listed = async (text) => (await judged(text, '1')).asked[0].system.match(/^\d\. .*$/gm).slice(0, -1);
  assert.deepEqual(await listed('crea un flyer para mi pollería y en 9:16'), ['1. vertical 1:1.42 (volante), 14.8 × 21 cm', '2. vertical 9:16 (volante)']);
  assert.deepEqual(await listed('crea dos fotos de perfil, una para Instagram y otra para WhatsApp'), ['1. square 1:1 (foto de perfil)', '2. square 1:1 (foto de perfil de Instagram, foto de perfil de WhatsApp), 1080 × 1080 px', '3. vertical 4:5 (Instagram), 1080 × 1350 px', '4. vertical 9:16 (WhatsApp), 1080 × 1920 px']);
  const change = await judged('ponle un sombrero y un cartel que diga hola', '0', { editing: true });
  assert.deepEqual(change.answer, []);
  assert.match(change.asked[0].system, /\n1\. vertical[^\n]*\(afiche\)[^\n]*\n0\. None of them: the picture keeps the canvas that it has\.\n/);
});

test('an answer is the canvases that it chooses, and not the numbers of its reasons', async () => {
  for (const [reply, expected] of [['1', [0]], ['1 3', [0, 2]], ['3, 1', [0, 2]], ['Both: 1 y 3', [0, 2]], ['«1 3»', [0, 2]], ['[1, 3]', [0, 2]], ['- 1\n- 3', [0, 2]], ['* 1\n* 3', [0, 2]], ['**1**', [0]], ['`1 3`', [0, 2]], ['3 3', [2]], ['La opción 1', [0]], ['Option 1 and Option 3', [0, 2]],
    // With its name, in one line or on each.
    ['1. vertical 5:7 (volante)', [0]], ['1. volante\n3. Facebook', [0, 2]], ['- 1 (volante)\n- 3 (post de Facebook)', [0, 2]], ['1 volante\n3 post de Facebook', [0, 2]], ['1: volante, 3: post de Facebook', [0, 2]], ['1. vertical 9:16 (WhatsApp), 1080 × 1920 px', [0]],
    // Why, and which ones not.
    ['1\n\nBecause 2 is how to call them.', [0]], ['1\n2 is not asked for', [0]], ['1 3 (2 is how to call them)', [0, 2]], ['1 — just the flyer', [0]], ['2 y 3 son datos de contacto.\n\n1', [0]], ['1. sí\n2. no\n3. no', [0]], ['1 sí, 2 no, 3 no', [0]], ['1. volante: sí\n2. WhatsApp: no\n3. Facebook: no', [0]], ['1. ✅\n2. ❌\n3. ❌', [0]],
    ['<think>2 is a phone, 3 a post</think>\n1 3', [0, 2]], ['<think>\n1 2\n</think>\n3', [2]], ['0', []], ['0. Ninguno', []], ['0. None of them: the message says no canvas.', []],
    // What says more than which ones is not guessed: the rules decide.
    ['1, no 2 ni 3', null], ['1 (the flyer). 2 and 3 are how to call them', null], ['1 porque 2 es una oferta', null], ['Not 2, not 3: 1', null], ['1 o 2', null], ['1 en lugar de 2', null], ['1: yes, 2: contact, 3: contact', null], ['Aquí tienes 3 ideas para tu flyer', null], ['No 1', null],
    ['Todas menos la 2', null], ['All except 2 and 3', null], ['Exclude 2 and 3', null], ['Datos de contacto: 2 y 3', null], ['Los 3', null], ['All 3', null], ['Son 2: 1 y 3', null], ['1: in the scene', null], ['1. El volante no es lo que pide', null],
    ['1. Volante: sí\n2. WhatsApp: es un dato de contacto\n3. Facebook: es un dato de contacto', null], ['1. volante - yes\n2. WhatsApp - no (contact)\n3. Facebook - no (contact)', null], ['1 es el volante; 2 es el WhatsApp del negocio; 3 es el Facebook del negocio', null],
    ['2x1', null], ['7', null], ['<think>1 2', null], ['The flyer', null], ['', null], [new Error('no'), null]]) {
    assert.deepEqual(await picks(FLYER, reply), expected, String(reply));
  }
  // The 4 of «A4» is no fourth canvas.
  const SHEET = 'necesito un afiche en A4 para mi bar, una historia y un post con mi logo';
  for (const reply of ['1 2 3', '1. A4\n2. historia\n3. publicación', '1. A4, 2. historia, 3. publicación', '1 (A4), 2 (historia), 3 (publicación)']) assert.deepEqual(await picks(SHEET, reply), [0, 1, 2], reply);
  const started = process.cpuUsage();
  for (const long of [`${'1'.repeat(20000)} ${'because '.repeat(2000)}`, '1 y '.repeat(5000), '1. no '.repeat(3000), '('.repeat(9000), 'a '.repeat(9000), '1\n'.repeat(9000)]) await picks(FLYER, long);
  assert.ok(process.cpuUsage(started).user < 1_000_000);
});

test('nobody is asked when nothing is open, and without a model the rules decide', async () => {
  const clear = await judged('crea un flyer para mi bar', '0');
  assert.deepEqual([clear.answer, clear.asked], [null, []]);
  const readings = formatReadings(FLYER, readFormat);
  for (const runtime of [null, undefined, { provider: 'OpenAI', model: 'x' }]) assert.equal(await judgeFormats({ runtime, text: FLYER, readings }), null);
});

test('several pictures are never fewer for being of several formats', async () => {
  // «3 imágenes, 2 verticales y 1 horizontal» would be two: they stay the three that the words say.
  assert.equal(await picks('crea 3 imágenes, 2 verticales y 1 horizontal', '1 2', { count: 3 }), null);
  assert.deepEqual(await picks('crea 2 imágenes, 1 vertical y 1 horizontal', '1 2', { count: 2 }), [0, 1]);
  assert.deepEqual(await picks('crea 4 flyers para mi bar, cervezas 2x1', '1', { count: 4 }), [0]);
});
