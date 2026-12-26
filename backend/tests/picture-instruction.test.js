'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { writePictureInstruction, takeCanvas, takePart } = require('../src/services/media/picture-instruction');

const picture = (width = 2000, height = 1000, color = '#111111') =>
  sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
const says = (reply) => {
  const questions = [];
  return { questions, ask: async (question) => { questions.push(question); return reply; } };
};
const parts = ({ user }) => ({ text: user.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n'), images: user.filter(({ type }) => type === 'image_url') });
const sizeOf = async ({ image_url }) => {
  const { width, height, format } = await sharp(Buffer.from(image_url.url.split(',')[1], 'base64')).metadata();
  return { width, height, format };
};
const NOTHING = { instruction: null, pieces: [], canvas: null, part: null, place: null, split: null };
const RENDER = 'Rebuild the same black sneakers as a polished 3D render, a solid digital model in three-quarter view with studio light.';

test('the change is worded by a model that sees the picture', async () => {
  const model = says(`Instruction: ${RENDER}\n`);
  const written = await writePictureInstruction({ ask: model.ask, request: 'quiero que estas zapatillas estén en 3d', pictures: [await picture()] });
  assert.deepEqual(written, { ...NOTHING, instruction: RENDER });
  const { text, images } = parts(model.questions[0]);
  assert.equal(text, '<request>\nquiero que estas zapatillas estén en 3d\n</request>');
  assert.deepEqual(await sizeOf(images[0]), { width: 1024, height: 512, format: 'jpeg' });
});

test('it knows the marked zone, the other pictures and what was asked before', async () => {
  const model = says(RENDER);
  await writePictureInstruction({
    ask: model.ask,
    request: 'ahora con este logo',
    pictures: await Promise.all([picture(), picture(400, 400), picture(300, 300), picture(200, 200), picture(100, 100)]),
    zone: { kind: 'box', x: 10, y: 20, width: 30, height: 40 },
    before: ['zapatillas negras', 'de color morado'],
  });
  const { text, images } = parts(model.questions[0]);
  assert.match(text, /^Earlier requests of this chat:\n- zapatillas negras\n- de color morado\n/);
  assert.match(text, /starts at 10 % from the left and 20 % from the top, and is 30 % wide and 40 % high/);
  assert.match(text, /<request>\nahora con este logo\n<\/request>$/);
  assert.equal(images.length, 4);
});

test('it knows the new format and that nothing goes behind the subject', async () => {
  const model = says(RENDER);
  const edit = { ask: model.ask, request: 'vertical y en 3d', pictures: [await picture(10, 10)] };
  await writePictureInstruction({ ...edit, canvas: 'vertical 9:16 (historia)', cutOut: true });
  const { text } = parts(model.questions[0]);
  assert.match(text, /drawn on a new canvas: vertical 9:16 \(historia\)\./);
  assert.match(text, /delivered without a background/);
  // Nothing but the format was asked: its own instruction says it.
  assert.equal((await writePictureInstruction({ ...edit, ask: async () => 'FORMAT.' })).instruction, null);
});

test('the model gives the size of a place that the rules do not know, only when it may', async () => {
  const edit = { request: 'para la portada de mi Behance', pictures: [await picture(10, 10)], ask: async () => `CANVAS 1400x788\n${RENDER}` };
  assert.deepEqual(await writePictureInstruction({ ...edit, mayReshape: true }), {
    ...NOTHING, instruction: RENDER, canvas: { name: '', width: 1400, height: 788, exact: true },
  });
  assert.deepEqual(await writePictureInstruction(edit), { ...NOTHING, instruction: RENDER });

  assert.deepEqual(takeCanvas('**CANVAS 3:2**\nA photo').canvas, { name: '', width: 3, height: 2, exact: false });
  for (const reply of ['A photo of a canvas on an easel', 'CANVAS 40x1', 'CANVAS 90000x90000', '', null]) assert.equal(takeCanvas(reply).canvas, null, String(reply));
});

test('it says what changes, or who stays when the rest does', async () => {
  const pictures = [await picture(20, 20)];
  const asked = (reply, more = {}) => writePictureInstruction({ request: 'ponle un gorro', pictures, ...more, ask: async () => reply });
  const hat = await asked(`ONLY 38,2,20,15\n${RENDER}`);
  assert.deepEqual(hat, { ...NOTHING, instruction: RENDER, part: { only: [{ x: 38, y: 2, width: 20, height: 15 }] } });
  assert.deepEqual((await asked(`KEEP 4,2,60,97 | 70,20,20,50\n${RENDER}`)).part, { stays: [{ x: 4, y: 2, width: 60, height: 97 }, { x: 70, y: 20, width: 20, height: 50 }] });
  // In a new canvas, a marked zone or a cut-out there is nothing to put back.
  for (const more of [{ zone: { x: 1, y: 1, width: 9, height: 9 } }, { canvas: 'vertical 9:16' }, { cutOut: true }]) {
    assert.deepEqual(await asked(`ONLY 38,2,20,15\n${RENDER}`, more), { ...NOTHING, instruction: RENDER }, JSON.stringify(more));
  }
  assert.equal((await asked(`CANVAS 1400x788\nONLY 38,2,20,15\n${RENDER}`, { mayReshape: true })).part, null);
  assert.equal((await asked('ONLY 38,2,20,15\nFORMAT')).part, null, 'nothing was written');
  // For several pictures the place is not the same: it is found in each one.
  const each = await asked(`ONLY\n${RENDER}`, { pictures: [...pictures, ...pictures], each: true });
  assert.deepEqual([each.part, each.instruction], [{ only: [] }, RENDER]);
});

test('a place is understood as each model says it', () => {
  const part = (reply) => takePart(`${reply}\n${RENDER}`);
  for (const said of ['ONLY 38,2,20,15', '**ONLY 38%, 2%, 20%, 15%**', '- ONLY (38, 2, 20, 15)', 'ONLY 380,20,200,150']) {
    const { part: found, text } = part(said);
    assert.deepEqual(found, { only: [{ x: 38, y: 2, width: 20, height: 15 }] }, said);
    assert.equal(text.trim(), RENDER);
  }
  assert.deepEqual(part('ONLY [600, 500, 900, 950]').part, { only: [{ x: 60, y: 50, width: 30, height: 45 }] }, 'the opposite corner');
  assert.deepEqual(part('ONLY 90,90,30,30').part, { only: [{ x: 90, y: 90, width: 10, height: 10 }] }, 'nothing ends outside');
  assert.deepEqual(part('ONLY 10,20,30').part, { only: [] });
  for (const reply of ['Only the hat changes: 3 stripes and 2 bows.', 'ONLY the hat', 'ONLY x=38 y=2 …', 'KEEP the cat', '']) assert.equal(takePart(reply).part, null, reply);
});

test('one photo in three styles is three changes of the same photo', async () => {
  const styles = ['Nórdico | The same living room with light wood and white walls', 'Industrial | The same living room with exposed brick and black metal', 'Rústico | The same living room with stone and thick beams'];
  const model = says(`SET: The windows, the camera angle and the size of the room stay.\n${styles.map((style, index) => `${index + 1}. ${style}.`).join('\n')}`);
  const { pieces, instruction } = await writePictureInstruction({ ask: model.ask, request: 'mi sala en 3 estilos', count: 3, pictures: [await picture(10, 10)] });
  assert.equal(instruction, null);
  assert.deepEqual(pieces.map(({ name }) => name), ['Nórdico', 'Industrial', 'Rústico']);
  assert.equal(pieces[1].prompt, 'The windows, the camera angle and the size of the room stay.\n\nThe same living room with exposed brick and black metal.');
  assert.match(parts(model.questions[0]).text, /They want 3 pictures\./);
});

test('the same change to each picture is one instruction that serves for all', async () => {
  const model = says(`1. Una | ${RENDER}`);
  const pictures = await Promise.all(Array.from({ length: 6 }, () => picture(20, 20)));
  const { pieces, place } = await writePictureInstruction({ ask: model.ask, request: 'todas en 3d', pictures, each: true });
  assert.deepEqual([pieces, place], [[], null]);
  const { text, images } = parts(model.questions[0]);
  assert.match(text, /made to each of 6 pictures, one at a time; you see the first 4\./);
  assert.equal(images.length, 4);
  assert.doesNotMatch(model.questions[0].system, /PLACE GRID|SPLIT 3x1/);
});

test('pictures that are only put together or cut are not painted again', async () => {
  const two = await Promise.all([picture(20, 20), picture(20, 20)]);
  const asked = (reply, pictures = two, more = {}) => writePictureInstruction({ ask: says(reply).ask, request: 'x', pictures, ...more });
  assert.deepEqual(await asked('PLACE ROW\nTITLE: «Mi sala»\nLABELS: Antes | Después'), { ...NOTHING, place: { layout: 'row', title: 'Mi sala', labels: ['Antes', 'Después'] } });
  assert.deepEqual((await asked('**PLACE PAGES**')).place, { layout: 'pages', title: '', labels: [] });
  assert.deepEqual((await asked('SPLIT 3x1', two.slice(0, 1))).split, { columns: 3, rows: 1 });
  // Nothing to put together with one picture, nor to cut in a marked zone.
  assert.equal((await asked('PLACE ROW', two.slice(0, 1))).place, null);
  assert.equal((await asked('SPLIT 3x1', two.slice(0, 1), { zone: { x: 0, y: 0, width: 10, height: 10 } })).split, null);
  for (const reply of ['SPLIT 1x1', 'SPLIT 9x9']) assert.equal((await asked(reply, two.slice(0, 1))).split, null, reply);
});

test('a photo of a phone is looked at the right way up', async () => {
  const sideways = await sharp(await picture(800, 400)).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const model = says(RENDER);
  await writePictureInstruction({ ask: model.ask, request: 'en 3d', pictures: [sideways] });
  const { width, height } = await sizeOf(parts(model.questions[0]).images[0]);
  assert.deepEqual([width, height], [400, 800]);
});

test('Claude gets the picture in its own format', async () => {
  const { shortAnswer } = require('../src/services/ai/short-answer');
  const { createAnthropicStreamingClient } = require('../src/services/ai/first-party-chat-clients');
  let sent;
  const create = async (body) => { sent = body; return { content: [{ type: 'text', text: RENDER }] }; };
  const client = createAnthropicStreamingClient({ apiKey: 'key', sdkClient: { messages: { create } } });
  const ask = (question) => shortAnswer({ client, provider: 'Anthropic', model: 'claude', ...question });
  assert.equal((await writePictureInstruction({ ask, request: 'en 3d', pictures: [await picture(10, 10)] })).instruction, RENDER);
  assert.deepEqual(sent.messages[0].content.map(({ type }) => type), ['text', 'image']);
});

test('without an answer that can be drawn, nobody words it', async () => {
  const pictures = [await picture(10, 10)];
  for (const reply of [null, '', 'NO', 'No.', 'Claro, aquí está.', '<think>the person wants a render of the same sneakers in the studio']) {
    assert.equal((await writePictureInstruction({ ask: async () => reply, request: 'en 3d', pictures })).instruction, null, String(reply));
  }
  assert.equal((await writePictureInstruction({ ask: async () => `<think>a render</think>\n${RENDER}`, request: 'en 3d', pictures })).instruction, RENDER);
});
