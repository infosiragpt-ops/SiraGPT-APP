'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { writePictureInstruction, missingFromPicture, takeCanvas } = require('../src/services/media/picture-instruction');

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
const RENDER = 'Rebuild the same black sneakers as a polished 3D render, a solid digital model in three-quarter view with studio light.';

test('the change is worded by a model that sees the picture', async () => {
  const model = says(`Instruction: ${RENDER}\n`);
  const written = await writePictureInstruction({ ask: model.ask, request: 'quiero que estas zapatillas estén en 3d', pictures: [await picture()] });
  assert.deepEqual(written, { instruction: RENDER, canvas: null });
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
    instruction: RENDER, canvas: { name: '', width: 1400, height: 788, exact: true },
  });
  assert.deepEqual(await writePictureInstruction(edit), { instruction: RENDER, canvas: null });

  assert.deepEqual(takeCanvas('**CANVAS 3:2**\nA photo').canvas, { name: '', width: 3, height: 2, exact: false });
  for (const reply of ['A photo of a canvas on an easel', 'CANVAS 40x1', 'CANVAS 90000x90000', '', null]) assert.equal(takeCanvas(reply).canvas, null, String(reply));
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

test('the result is compared with the original', async () => {
  const [original, result] = [await picture(), await picture(500, 500, '#eeeeee')];
  const compare = (reply) => {
    const model = says(reply);
    return missingFromPicture({ ask: model.ask, request: 'en 3d', original, result }).then((missing) => ({ missing, question: model.questions[0] }));
  };
  const { missing, question } = await compare('NO: the sneakers still look like the same photograph.');
  assert.equal(missing, 'the sneakers still look like the same photograph.');
  assert.deepEqual(await Promise.all(parts(question).images.map(sizeOf)), [
    { width: 1024, height: 512, format: 'jpeg' },
    { width: 500, height: 500, format: 'jpeg' },
  ]);
  // Only a plain «no, this is missing» asks for another picture.
  for (const reply of ['YES', 'Yes, the render is there.', 'NO', null, 'Not sure', 'Nothing is missing: it is a render.']) {
    assert.equal((await compare(reply)).missing, null, String(reply));
  }
});
