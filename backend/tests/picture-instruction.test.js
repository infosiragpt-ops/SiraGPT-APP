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
const NOTHING = { instruction: null, pieces: [], colours: null, canvas: null, part: null, place: null, split: null, given: null };
const RENDER = 'Rebuild the same black sneakers as a polished 3D render, a solid digital model in three-quarter view with studio light.';

test('the change is worded by a model that sees the picture', async () => {
  const model = says(`Instruction: ${RENDER}\n`);
  const written = await writePictureInstruction({ ask: model.ask, request: 'quiero que estas zapatillas estén en 3d', pictures: [await picture()] });
  assert.deepEqual(written, { ...NOTHING, instruction: RENDER });
  const { text, images } = parts(model.questions[0]);
  assert.equal(text, 'The colours of the picture, measured in it: black #111111 (100 %).\n\n<request>\nquiero que estas zapatillas estén en 3d\n</request>');
  assert.deepEqual(await sizeOf(images[0]), { width: 1024, height: 512, format: 'jpeg' });
});

test('it knows the marked zone, the other pictures and what was asked before', async () => {
  const model = says(RENDER);
  await writePictureInstruction({
    ask: model.ask,
    request: 'ahora con este logo',
    pictures: await Promise.all([picture(), picture(400, 400), picture(300, 300), picture(200, 200), picture(100, 100)]),
    names: ['zapatillas.jpg', '', 'mi «logo».png'],
    base: 1, sure: true,
    zone: { kind: 'box', x: 10, y: 20, width: 30, height: 40 },
    before: ['zapatillas negras', 'de color morado'],
  });
  const [{ system, user }] = model.questions;
  const { text, images } = parts(model.questions[0]);
  assert.match(text, /^Earlier requests of this chat:\n- zapatillas negras\n- de color morado\n/);
  assert.match(text, /marked a zone of picture 1: it starts at 10 % from the left and 20 % from the top, and is 30 % wide and 40 % high/);
  assert.match(text, /<request>\nahora con este logo\n<\/request>\n/);
  // Every one of them is seen, each after its number and the name of its file.
  assert.equal(images.length, 5);
  assert.deepEqual(user.filter(({ type }) => type === 'text').slice(1).map((part) => part.text), ['Picture 1 («zapatillas.jpg»)', 'Picture 2', 'Picture 3 («mi logo .png»)', 'Picture 4', 'Picture 5'].map((its) => `${its}, whose colours are black #111111 (100 %):`));
  assert.match(system, /Here it is BASE 1: the person chose it\./);
});

test('the colours that the picture may have, or must not have, are said apart', async () => {
  const model = says(`COLOURS ONLY #14234B navy blue, #FFFFFF white\n**COLOURS NOT** red\nONLY 10,10,20,20\n${RENDER}`);
  const written = await writePictureInstruction({ ask: model.ask, request: 'solo con los colores de mi logo, sin rojo', pictures: [await picture()] });
  assert.deepEqual(written, {
    ...NOTHING, instruction: RENDER, part: { only: [{ x: 10, y: 10, width: 20, height: 20 }] },
    colours: { only: [{ family: 'blue', hex: '#14234B' }, { family: 'white', hex: '#FFFFFF' }], not: [{ family: 'red', hex: null }], asked: ['#14234B', '#FFFFFF'], said: 'COLOURS ONLY #14234B navy blue, #FFFFFF white; COLOURS NOT red' },
  });
  assert.match(model.questions[0].system, /no tomes en cuenta estos colores/);
});

test('several pictures in one: which one changes, what each of the others gives and where the change is', async () => {
  const three = await Promise.all([picture(20, 20), picture(20, 20), picture(20, 20)]);
  const HAT = 'The woman of [2] now wears the straw hat of [1], tilted a little to the left, and everything else stays as it is.';
  const asked = (reply, more = {}) => writePictureInstruction({ ask: says(reply).ask, request: 'ponle a la segunda el sombrero de la primera', pictures: three, base: 1, ...more });
  const hat = await asked(`BASE 2\nUSE 1 30,0,40,30: the straw hat\nONLY 35,5,30,20\n${HAT}`);
  assert.deepEqual(hat, {
    ...NOTHING, instruction: HAT, part: { only: [{ x: 35, y: 5, width: 30, height: 20 }] },
    given: { base: 2, uses: [{ picture: 1, box: { x: 30, y: 0, width: 40, height: 30 }, what: 'the straw hat' }] },
  });
  // The one that the person pointed at is the one that changes, whatever a model says.
  assert.equal((await asked(`BASE 2\n${HAT}`, { base: 3, sure: true })).given.base, 3);
  // Without those lines the words still say which ones; without any mark, all of them go.
  assert.deepEqual((await asked(HAT)).given, { base: 1, uses: [{ picture: 2, box: null, what: '' }] });
  assert.deepEqual((await asked(RENDER)).given.uses.map(({ picture: number }) => number), [2, 3]);
  assert.deepEqual((await asked(`BASE 2\n${RENDER}`)).given, { base: 2, uses: [] }, 'the others give nothing');
  // A new picture with what they have: it has no part to keep, and the size that suits it unless the person said one.
  const together = 'BASE NEW\nCANVAS 1536x1024\nUSE 1: the grandmother\nUSE 3 10,10,50,80: the boy\nONLY 1,1,50,50\nThe grandmother of [1] and the boy of [3] sit side by side on one bench in a park at sunset.';
  const all = await asked(together);
  assert.deepEqual([all.given.base, all.given.uses.length, all.part, all.canvas], ['new', 2, null, { name: '', width: 1536, height: 1024, exact: true }]);
  assert.equal((await asked(together, { canvas: 'vertical 9:16' })).canvas, null);
});

test('several results of several pictures: each one is made from its own', async () => {
  const three = await Promise.all([picture(20, 20), picture(20, 20), picture(20, 20)]);
  const { pieces, given, instruction } = await writePictureInstruction({
    ask: says('USE 3: the red cap\nSET: The light stays.\n1. Papá | [1] ONLY 38,2,20,15 THING The same man now wears the red cap of [3].\n2. Mamá | [2] The same woman now wears the red cap of [3].').ask,
    request: 'ponle esta gorra a cada uno', pictures: three, base: 1,
  });
  assert.equal(instruction, null);
  assert.deepEqual(pieces.map(({ name, base, part, text, prompt }) => [name, base, part, text, prompt]), [
    ['Papá', 1, { only: [{ x: 38, y: 2, width: 20, height: 15, isThing: true }] }, 'The same man now wears the red cap of [3].', 'The light stays.\n\nThe same man now wears the red cap of [3].'],
    ['Mamá', 2, undefined, 'The same woman now wears the red cap of [3].', 'The light stays.\n\nThe same woman now wears the red cap of [3].'],
  ]);
  assert.deepEqual(given.uses, [{ picture: 3, box: null, what: 'the red cap' }]);
  // A new one that starts with its material is not a change of it.
  const posters = await writePictureInstruction({
    ask: says('BASE NEW\nOPTIONS\n1. Uno | [1] and [2] side by side over a blue sky.\n2. Dos | [3] is held by the man of [1] in a dark street.').ask, request: '2 afiches con estas fotos', pictures: three, base: 1,
  });
  assert.deepEqual([posters.given.base, posters.given.uses.length, posters.pieces.map((piece) => piece.base)], ['new', 3, [undefined, undefined]]);
  // One that does not say where anything comes from leaves nothing out.
  const plain = await writePictureInstruction({ ask: says(`OPTIONS\n1. Una | ${RENDER}\n2. Otra | ${RENDER}`).ask, request: '2 afiches con estas fotos', pictures: three, base: 1 });
  assert.deepEqual(plain.given.uses.map(({ picture: number }) => number), [2, 3]);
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
  // With what is in each box, or with the instruction in the same line.
  const named = part('ONLY 38,2,20,15 the hat | 10,70,20,20: its 2 shoes');
  assert.deepEqual([named.part, named.text.trim()], [{ only: [{ x: 38, y: 2, width: 20, height: 15 }, { x: 10, y: 70, width: 20, height: 20 }] }, RENDER]);
  assert.deepEqual(takePart(`KEEP (38, 2, 20, 15) ${RENDER}`), { part: { stays: [{ x: 38, y: 2, width: 20, height: 15 }] }, text: RENDER });
  // And whether it is something written or a thing, when it says so.
  const [hat, price] = [{ x: 38, y: 2, width: 20, height: 15, isThing: true }, { x: 10, y: 80, width: 30, height: 6, isThing: false }];
  for (const said of ['ONLY 38,2,20,15 THING | 10,80,30,6 TEXT', '**ONLY (38, 2, 20, 15) THING | (10, 80, 30, 6) TEXT**', 'ONLY THING 38,2,20,15 | TEXT 10,80,30,6', 'ONLY 38,2,20,15 (THING) the hat | 10,80,30,6 (TEXT): the price']) {
    const { part: found, text } = part(said);
    assert.deepEqual([found, text.trim()], [{ only: [hat, price] }, RENDER], said);
  }
  assert.deepEqual(part('ONLY 38,2,20,15 THING | 10,80,30,6').part.only.map(({ isThing }) => isThing), [true, undefined]);
  assert.deepEqual(takePart(`ONLY 10,80,30,6 TEXT ${RENDER}`), { part: { only: [price] }, text: RENDER });
  for (const reply of ['Only the hat changes: 3 stripes and 2 bows.', 'ONLY the hat', 'ONLY x=38 y=2 …', 'KEEP the cat', '']) assert.equal(takePart(reply).part, null, reply);
});

test('a number that may be of what the picture shows is one change, with its place', async () => {
  const pictures = [await picture(20, 20)];
  const word = async (more) => {
    const model = says(`ONLY 5,60,90,35\n${RENDER}`);
    const { part, instruction } = await writePictureInstruction({ ask: model.ask, request: 'quiero que tenga 4 fotos de peinados', pictures, count: 4, ...more });
    return { part, instruction, text: parts(model.questions[0]).text };
  };
  const open = await word({ mayBeOne: true });
  assert.deepEqual([open.instruction, open.part], [RENDER, { only: [{ x: 5, y: 60, width: 90, height: 35 }] }]);
  assert.match(open.text, /The number 4 in the request may be how many pictures they want, each one of its own, or say something of a single picture: how many things it shows/);
  const four = await word({});
  assert.equal(four.part, null, 'each of the four would have its own');
  assert.match(four.text, /They want 4 pictures\./);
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
