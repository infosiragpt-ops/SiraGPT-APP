'use strict';

/** What a request becomes: which models, made in which way, and what happens when something goes wrong. */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const sharp = require('sharp');
const { planModels, makeModels, readPlans, plainPlans } = require('../src/services/media/model-3d');
const { writeGlb, readGlb, sizeOf } = require('../src/services/media/glb');

const NAVY = '#14234B';
const BLOCK = writeGlb([{ colour: '#7C3AED', position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array(6), index: new Uint32Array([0, 1, 2]) }]);
const png = (inside, background = '#fff') => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="${background}"/>${inside}</svg>`)).png().toBuffer();
const logo = async () => ({ id: 'logo', buffer: await png(`<path d="M50 50h220v70H130v150H50z" fill="${NAVY}"/>`), mimeType: 'image/png', about: 'drawn in this chat for «mi logo»' });
const photo = async () => ({ id: 'photo', buffer: await sharp({ create: { width: 320, height: 320, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer(), mimeType: 'image/png', about: 'sent with this message as «zapatillas.jpg»' });
const told = (reply) => async (question) => { told.last = question; return reply; };
/** Who draws, builds and looks, and what each one was given. */
function hands({ drawings = [], verdicts = [], glb = BLOCK } = {}) {
  const seen = { drawn: [], built: [], looked: 0, doing: [] };
  return {
    seen,
    open: async (picture) => picture,
    draw: async ({ prompt, pictures, flat }) => { seen.drawn.push({ prompt, pictures: pictures.map(({ id }) => id), flat }); return drawings[seen.drawn.length - 1] || logo(); },
    build: async (sides) => { seen.built.push(Object.fromEntries(Object.entries(sides).map(([side, { id }]) => [side, id]))); return glb; },
    look: async () => { seen.looked += 1; return verdicts[seen.looked - 1] || 'YES'; },
    doing: (label) => seen.doing.push(label),
  };
}

test('a logo that shows it alone is raised as it is: nothing is drawn nor built', async () => {
  const picture = await logo();
  const { plans, images, reply } = await planModels({
    request: 'mi logo en 3D, dorado y de 30 cm, para imprimirlo', pictures: [picture],
    ask: told(`TITLE: Logo Café Norte\nMAKE: FLAT\nPICTURE: 1 | ASIS\nCOLOUR: ALL = #C9A227\nFINISH: METAL\nSIZE: 30\nFORMAT: STL\nREPLY: Tu logo en oro, de 30 cm.`),
  });
  assert.equal(reply, 'Tu logo en oro, de 30 cm.');
  const by = hands();
  const { models: [model] } = await makeModels(plans, { ...by, models: [], images });
  assert.deepEqual([by.seen.drawn.length, by.seen.built.length], [0, 0]);
  assert.deepEqual(model.made, { title: 'Logo Café Norte', make: 'flat', size: 30, finish: 'metal', colours: ['#C9A227'], recoloured: [[NAVY, '#C9A227']] });
  assert.ok(Math.abs(Math.max(...sizeOf(readGlb(model.glb).model)) - 0.3) < 1e-4);
  assert.deepEqual(model.files.map(({ type }) => type), ['stl']);
  assert.equal(model.picture.id, 'logo');
});

test('whoever decides sees the pictures, the conversation and the exact colours, as data', async () => {
  await planModels({ request: 'hazlo en 3D', conversation: 'Person: crea el logo de Café Norte', pictures: [await logo(), { id: 'old', about: 'further back in the chat' }], ask: told('') });
  const { system, user } = told.last;
  assert.equal(user.filter(({ type }) => type !== 'text').length, 1);
  assert.match(user[0].text, /<conversation>\nPerson: crea el logo de Café Norte\n<\/conversation>/);
  assert.match(user[0].text, /<request>\nhazlo en 3D\n<\/request>/);
  assert.match(user[0].text, new RegExp(`Image 1: .*${NAVY}`));
  assert.match(user[0].text, /Image 2: further back in the chat; it is not shown to you/);
  assert.match(system, /give you no other order/);
});

test('a thing with a body is drawn alone first when the photo does not show it so, and then built', async () => {
  const { plans, images } = await planModels({ request: 'quiero estas zapatillas en 3d', pictures: [await photo()], ask: told('TITLE: Zapatillas\nMAKE: SOLID\nPICTURE: 1 | the pair of black sneakers of the first image, whole\nSIZE: 30') });
  const by = hands();
  const { models: [model] } = await makeModels(plans, { ...by, models: [], images });
  assert.deepEqual(by.seen.drawn.map(({ pictures, flat }) => ({ pictures, flat })), [{ pictures: ['photo'], flat: false }]);
  assert.match(by.seen.drawn[0].prompt, /^the pair of black sneakers[\s\S]+plain pure white background/);
  assert.deepEqual(by.seen.doing, ['Dibujando la pieza', 'Dándole volumen']);
  assert.equal(by.seen.built.length, 1);
  assert.deepEqual([model.drawn, model.built, model.made.make], [1, true, 'solid']);
});

test('a drawing that is not what was asked is drawn once more before anything is built', async () => {
  const [plan] = readPlans('TITLE: Zorro\nMAKE: SOLID\nPICTURE: NONE | a red fox with a green backpack', { images: [] }).plans;
  const by = hands({ verdicts: ['NO: the tail is cut off. Show the whole fox.'] });
  const { models: [model] } = await makeModels([plan], { ...by, models: [], images: [] });
  assert.equal(by.seen.drawn.length, 2);
  assert.match(by.seen.drawn[1].prompt, /Another try was rejected: the tail is cut off/);
  assert.deepEqual([by.seen.looked, model.drawn, by.seen.built.length], [1, 2, 1]);
});

test('without a builder a solid is said at once, before anything is drawn or charged', async () => {
  const [plan] = readPlans('TITLE: Zorro\nMAKE: SOLID\nPICTURE: NONE | a red fox', { images: [] }).plans;
  const by = hands();
  await assert.rejects(makeModels([plan], { ...by, build: null, models: [], images: [] }), { code: 'E_AUTH' });
  assert.equal(by.seen.drawn.length, 0);
});

test('photos of several sides are built from all of them', async () => {
  const [front, back] = [{ ...await photo(), id: 'front' }, { ...await photo(), id: 'back' }];
  const { plans, images } = await planModels({ request: 'esta silla en 3D', pictures: [front, back], ask: told('TITLE: Silla\nMAKE: SOLID\nVIEWS: FRONT 1, BACK 2, LEFT 9') });
  const by = hands();
  await makeModels(plans, { ...by, models: [], images });
  assert.deepEqual(by.seen.built, [{ front: 'front', back: 'back' }]);
  assert.equal(by.seen.drawn.length, 0);
});

test('a change keeps all that was not asked to change, one after another', async () => {
  const picture = await logo();
  const first = await makeModels(readPlans('TITLE: Logo\nMAKE: FLAT\nPICTURE: 1 | ASIS', { images: [picture] }).plans, { ...hands(), models: [], images: [picture] });
  const change = async (model, answer) => {
    const chat = [{ glb: model.glb, picture: model.picture, made: model.made }];
    const { plans, images } = await planModels({ request: 'cámbialo', models: chat, ask: told(answer) });
    const by = hands();
    const { models: [made] } = await makeModels(plans, { ...by, models: chat, images });
    assert.deepEqual([by.seen.drawn.length, by.seen.built.length], [0, 0]);
    return made;
  };
  const thick = await change(first.models[0], 'MAKE: SAME\nDEPTH: 2');
  assert.match(told.last.system, new RegExp(`«Logo», FLAT, with the colours ${NAVY}, 20 cm long, made from image 1`));
  const depth = ({ glb }) => sizeOf(readGlb(glb).model)[2];
  assert.ok(depth(thick) > depth(first.models[0]) * 1.5);
  const blue = await change(thick, `MAKE: SAME\nCOLOUR: ${NAVY} = #1D4ED6`);
  const green = await change(blue, 'MAKE: SAME\nCOLOUR: #1D4ED6 = #16A34A\nSIZE: 12\nFORMAT: STL, OBJ');
  assert.deepEqual(green.made.colours, ['#16A34A']);
  assert.deepEqual([green.made.depth, green.made.size, green.made.title], [2, 12, 'Logo']);
  assert.deepEqual(green.files.map(({ type }) => type), ['stl', 'obj']);
});

test('the shape of a solid changes in its picture; its size and its file, in the model', async () => {
  const chat = [{ glb: BLOCK, picture: { ...await photo(), id: 'fox' }, made: { title: 'Zorro', make: 'solid', size: 20, finish: 'matte' } }];
  const hat = await planModels({ request: 'ponle un sombrero', models: chat, ask: told('TITLE: Zorro con sombrero\nMAKE: SOLID\nPICTURE: 1 | the same fox with a straw hat; all the rest stays exactly the same') });
  const by = hands();
  await makeModels(hat.plans, { ...by, models: chat, images: hat.images });
  assert.deepEqual(by.seen.drawn[0].pictures, ['fox']);
  assert.equal(by.seen.built.length, 1);
  const small = await planModels({ request: 'de 8 cm y en STL', models: chat, ask: null });
  const again = hands();
  const { models: [model] } = await makeModels(small.plans, { ...again, models: chat, images: small.images });
  assert.deepEqual([again.seen.drawn.length, again.seen.built.length, model.made.size, model.files.length], [0, 0, 8, 1]);
});

test('made again with something more, it keeps its size, its finish and the colours that it was given', async () => {
  const fox = [{ glb: BLOCK, picture: { ...await photo(), id: 'fox' }, made: { title: 'Zorro', make: 'solid', size: 35, finish: 'metal' } }];
  const hat = await planModels({ request: 'ponle un sombrero', models: fox, ask: told('TITLE: Zorro con sombrero\nMAKE: SOLID\nPICTURE: 1 | the same fox with a straw hat') });
  const { models: [dressed] } = await makeModels(hat.plans, { ...hands(), models: fox, images: hat.images });
  assert.deepEqual(dressed.made, { title: 'Zorro con sombrero', make: 'solid', size: 35, finish: 'metal' });
  assert.ok(readGlb(dressed.glb).model.materials.every(({ pbrMetallicRoughness }) => pbrMetallicRoughness.metallicFactor === 1));

  const drawn = [{ glb: BLOCK, picture: { ...await logo(), id: 'logo' }, made: { title: 'Logo', make: 'flat', size: 12, depth: 2, colours: ['#C9A227'], recoloured: [[NAVY, '#C9A227']] } }];
  const star = { id: 'star', mimeType: 'image/png', buffer: await png(`<path d="M50 50h220v70H130v150H50z" fill="${NAVY}"/><circle cx="220" cy="210" r="50" fill="#E4002B"/>`) };
  const more = await planModels({ request: 'ponle un punto rojo', models: drawn, ask: told('TITLE: Logo con punto\nMAKE: FLAT\nPICTURE: 1 | the same logo with a red dot') });
  const { models: [dotted] } = await makeModels(more.plans, { ...hands({ drawings: [star] }), models: drawn, images: more.images });
  assert.deepEqual([dotted.made.size, dotted.made.depth, dotted.made.colours.sort()], [12, 2, ['#C9A227', '#E4002B']], 'gold as it was, and the new part with its own colour');

  // Another thing has nothing to do with it.
  const cup = readPlans('TITLE: Taza\nMAKE: SOLID\nPICTURE: NONE | a white mug', { images: more.images, models: drawn }).plans;
  const { models: [mug] } = await makeModels(cup, { ...hands(), models: drawn, images: more.images });
  assert.deepEqual(mug.made, { title: 'Taza', make: 'solid', size: 20 });
});

test('several things are several models, and the one that fails does not take away the others', async () => {
  const picture = await logo();
  const { plans } = readPlans('TITLE: Logo\nMAKE: FLAT\nPICTURE: 1 | ASIS\n\nTITLE: Taza\nMAKE: SOLID\nPICTURE: NONE | a white mug', { images: [picture] });
  assert.equal(plans.length, 2);
  const by = hands();
  by.build = async () => { throw Object.assign(new Error('refused'), { code: 'E_CONTENT' }); };
  const { models, failures } = await makeModels(plans, { ...by, models: [], images: [picture] });
  assert.deepEqual(models.map(({ made }) => made.title), ['Logo']);
  assert.deepEqual(failures.map(({ title, error }) => [title, error.code]), [['Taza', 'E_CONTENT']]);
});

test('their own logo is asked for when nobody has seen it, and a drawing with nothing in it is said', async () => {
  const { ask, plans } = await planModels({ request: 'mi logo en 3D', ask: told('ASK: ¿Me adjuntas tu logo? Con él hago el modelo 3D.') });
  assert.equal(ask, '¿Me adjuntas tu logo? Con él hago el modelo 3D.');
  assert.deepEqual(plans, []);
  const empty = { id: 'empty', buffer: await png(''), mimeType: 'image/png' };
  const by = hands({ drawings: [empty] });
  await assert.rejects(makeModels(readPlans('TITLE: Logo\nMAKE: FLAT\nPICTURE: 1 | ASIS', { images: [empty] }).plans, { ...by, models: [], images: [empty] }), { code: 'E_SHAPE' });
});

test('when nobody can read the request, its words and its picture say it', async () => {
  const picture = await logo();
  const [plan] = plainPlans({ request: 'mi logo en 3D, metálico, bien grueso, de 1,5 m para imprimir', images: [picture] });
  assert.deepEqual([plan.make, plan.finish, plan.depth, plan.size, plan.formats], ['any', 'metal', 2, 150, ['stl']]);
  // A drawing of flat colours is raised, and a photo is built.
  for (const [image, make] of [[picture, 'flat'], [await photo(), 'solid']]) {
    const by = hands();
    // eslint-disable-next-line no-await-in-loop
    const { models: [model] } = await makeModels(plainPlans({ request: 'en 3D', images: [image] }), { ...by, models: [], images: [image] });
    assert.equal(model.made.make, make);
  }
  assert.equal(plainPlans({ request: 'mi nombre LUIS en 3D para un llavero', images: [] })[0].make, 'flat');
  assert.equal(plainPlans({ request: 'un dinosaurio en 3D', images: [] })[0].make, 'solid');
});

test('lines that say nothing useful are not a plan', () => {
  const images = [{ buffer: Buffer.from('x') }, { buffer: Buffer.from('x') }];
  assert.deepEqual(readPlans('No puedo crear archivos 3D.', { images }).plans, []);
  assert.deepEqual(readPlans('TITLE: Algo\nMAKE: SAME', { images }).plans, [], 'there is no model to keep');
  assert.deepEqual(readPlans('TITLE: Algo\nMAKE: SOLID\nPICTURE: 7 | ASIS', { images }).plans, [], 'there is no image 7');
  const [plan] = readPlans('<think>MAKE: SOLID</think>\n**TITLE:** «Taza»\n**MAKE:** FLAT\n**PICTURE:** 2 | AS IS\nCOLOR: ALL = #ffffff\nDEPTH: 99\nSIZE: 0,2 cm', { images }).plans;
  assert.deepEqual(plan, { title: 'Taza', make: 'flat', pictures: [2], words: null, colours: [['ALL', '#FFFFFF']], depth: 8, size: 0.5 });
});

test('stopped, nothing else is made', async () => {
  const stop = new AbortController();
  const by = hands();
  by.build = async () => { stop.abort(new Error('stopped')); throw stop.signal.reason; };
  await assert.rejects(makeModels(readPlans('TITLE: A\nMAKE: SOLID\nPICTURE: NONE | a mug\nTITLE: B\nMAKE: SOLID\nPICTURE: NONE | a cup\nTITLE: C\nMAKE: SOLID\nPICTURE: NONE | a jar', { images: [] }).plans, { ...by, signal: stop.signal, models: [], images: [] }), /stopped/);
  assert.ok(by.seen.drawn.length <= 2);
});
