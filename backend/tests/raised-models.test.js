'use strict';

/** Drawings of flat colours become clean shapes and closed solids, and a model becomes another one or another file. */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const sharp = require('sharp');
const { flatShapes, svgOf } = require('../src/services/media/flat-picture');
const { raiseDrawing } = require('../src/services/media/raised-shapes');
const { writeGlb, readGlb, changeGlb, convertGlb, sizeOf, partsOf } = require('../src/services/media/glb');

const NAVY = '#14234B';
const GOLD = '#FFC107';
const drawing = (inside, { width = 600, height = 600, paper = '#ffffff' } = {}) => sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${paper ? `<rect width="${width}" height="${height}" fill="${paper}"/>` : ''}${inside}</svg>`,
)).png().toBuffer();
/** A round badge with a gold star over it. */
const BADGE = `<circle cx="300" cy="300" r="220" fill="${NAVY}"/><path d="M300 150l45 100 108 11-81 73 23 107-95-55-95 55 23-107-81-73 108-11z" fill="${GOLD}"/>`;
const RING = `<path fill-rule="evenodd" fill="${NAVY}" d="M300 80a220 220 0 1 0 .1 0zM300 190a110 110 0 1 1-.1 0z"/>`;

/** The points and the faces of all the parts, one after another. */
function meshOf(glb) {
  const { model, binary } = readGlb(glb);
  const read = (at) => {
    const { bufferView, byteOffset = 0, componentType, count, type } = model.accessors[at];
    const view = model.bufferViews[bufferView];
    const Values = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[componentType];
    const start = (view.byteOffset || 0) + byteOffset;
    const length = count * { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    return new Values(binary.buffer.slice(binary.byteOffset + start, binary.byteOffset + start + length * Values.BYTES_PER_ELEMENT));
  };
  return model.meshes.flatMap(({ primitives }) => primitives).map(({ attributes, indices, material }) => ({
    position: read(attributes.POSITION), index: read(indices), material: model.materials[material],
  }));
}
/** Sides of a face that no other face shares: none in a closed solid. */
function openSides({ position, index }) {
  const key = (at) => [0, 1, 2].map((axis) => Math.round(position[at * 3 + axis] * 1e5)).join();
  const seen = new Map();
  for (let at = 0; at < index.length; at += 3) {
    for (let side = 0; side < 3; side += 1) {
      const [a, b] = [key(index[at + side]), key(index[at + ((side + 1) % 3)])];
      if (a !== b) seen.set(`${a}|${b}`, (seen.get(`${a}|${b}`) || 0) + 1);
    }
  }
  return [...seen].filter(([sides, times]) => { const [a, b] = sides.split('|'); return (seen.get(`${b}|${a}`) || 0) !== times; }).length;
}

test('a drawing of flat colours is read as shapes with their exact colours', async () => {
  const badge = await flatShapes(await drawing(BADGE), { paper: 'auto' });
  assert.deepEqual(badge.shapes.map(({ label }) => badge.colours[label]).sort(), [NAVY, GOLD].sort());
  const [below, above] = badge.shapes;
  assert.equal(badge.colours[below.label], NAVY);
  assert.equal(badge.colours[above.label], GOLD);
  assert.ok(above.level > below.level, 'the star is on the badge');
  const { data } = await sharp(Buffer.from(svgOf(badge))).flatten({ background: '#ffffff' }).raw().toBuffer({ resolveWithObject: true });
  const { data: asked } = await sharp(await drawing(BADGE)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let other = 0;
  for (let at = 0; at < asked.length; at += 3) if (Math.abs(asked[at] - data[at]) + Math.abs(asked[at + 1] - data[at + 1]) + Math.abs(asked[at + 2] - data[at + 2]) > 90) other += 1;
  assert.ok(other / (asked.length / 3) < 0.002, `${other} points are not as they were`);
});

test('a photo is no drawing', async () => {
  const [width, height] = [320, 240];
  const points = Buffer.alloc(width * height * 3);
  for (let at = 0; at < points.length; at += 1) points[at] = (Math.sin(at / 977) * 90 + Math.sin(at / 31) * 40 + ((at * 7919) % 61) + 110) | 0;
  assert.equal(await flatShapes(await sharp(points, { raw: { width, height, channels: 3 } }).png().toBuffer(), { paper: 'auto' }), null);
});

test('its shapes are raised into closed solids, each with its colour, and a hole stays a hole', async () => {
  const { glb, colours } = await raiseDrawing(await drawing(BADGE), { name: 'Insignia' });
  assert.deepEqual([...colours].sort(), [NAVY, GOLD].sort());
  const parts = meshOf(glb);
  assert.equal(parts.length, 2);
  for (const part of parts) assert.equal(openSides(part), 0);

  const ring = await raiseDrawing(await drawing(RING), { name: 'Anillo' });
  const [{ position }] = meshOf(ring.glb);
  const size = sizeOf(readGlb(ring.glb).model);
  let nearest = Infinity;
  for (let at = 0; at < position.length; at += 3) nearest = Math.min(nearest, Math.hypot(position[at], position[at + 1]));
  assert.ok(nearest > Math.max(...size) * 0.2, 'nothing fills the hole');
});

test('thicker is thicker, and an empty sheet gives nothing', async () => {
  const depthOf = async (depth) => sizeOf(readGlb((await raiseDrawing(await drawing(RING), { depth })).glb).model)[2];
  const [thin, usual, thick] = [await depthOf(0.5), await depthOf(1), await depthOf(2)];
  assert.ok(thin < usual && usual < thick, `${thin} ${usual} ${thick}`);
  assert.equal(await raiseDrawing(await drawing('')), null);
});

test('a model changes its size, its material and its colours, and keeps its shape', async () => {
  const { glb } = await raiseDrawing(await drawing(BADGE), { name: 'Insignia' });
  const changed = changeGlb(glb, { name: 'Insignia grande', size: 0.3, finish: 'metal', colours: [[NAVY, '#0F766E']] });
  const { model } = readGlb(changed);
  assert.ok(Math.abs(Math.max(...sizeOf(model)) - 0.3) < 1e-4);
  assert.ok(model.materials.every(({ pbrMetallicRoughness }) => pbrMetallicRoughness.metallicFactor === 1));
  const was = meshOf(glb).map(({ index }) => index.length);
  assert.deepEqual(meshOf(changed).map(({ index }) => index.length), was);
  const colours = (buffer) => readGlb(buffer).model.materials.map(({ pbrMetallicRoughness }) => pbrMetallicRoughness.baseColorFactor.map((value) => value.toFixed(3)).join());
  assert.notDeepEqual(colours(changed), colours(glb));
  assert.equal(colours(changed).filter((colour) => colours(glb).includes(colour)).length, 1, 'only one of the two changed');
  assert.throws(() => readGlb(Buffer.from('this is no model')), /./);
});

test('STL and OBJ have every face, with its size and its colours', async () => {
  const { glb } = await raiseDrawing(await drawing(BADGE), { name: 'Insignia' });
  const model = changeGlb(glb, { size: 0.2 });
  const faces = meshOf(model).reduce((sum, { index }) => sum + index.length / 3, 0);
  const stl = await convertGlb(model, 'stl');
  assert.equal(stl.length, 84 + stl.readUInt32LE(80) * 50);
  assert.equal(stl.readUInt32LE(80), faces);
  let [least, most] = [Infinity, -Infinity];
  for (let at = 84; at < stl.length; at += 50) for (let corner = 0; corner < 3; corner += 1) { const x = stl.readFloatLE(at + 12 + corner * 12); least = Math.min(least, x); most = Math.max(most, x); }
  assert.ok(Math.abs(most - least - 200) < 1, `a printer reads millimetres: ${most - least}`);
  const obj = (await convertGlb(model, 'obj')).toString();
  assert.equal(obj.match(/^f /gm).length, faces);
  assert.match(obj, /^v -?[\d.]+ -?[\d.]+ -?[\d.]+/m);
});

test('OBJ takes each colour from where the picture has it, also at its very edge', async () => {
  // Red, green / blue, white: a point at 1 is the last of them, not the first again.
  const buffer = await sharp(Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]), { raw: { width: 2, height: 2, channels: 3 } }).png().toBuffer();
  const face = { position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array([1, 0, 1, 1, 0, 1]), index: new Uint32Array([0, 1, 2]) };
  const glb = writeGlb([face], { picture: { buffer, mimeType: 'image/png' } });
  const colours = async (way) => (await convertGlb(Buffer.from(glb.toString('latin1').replaceAll('33071', way), 'latin1'), 'obj'))
    .toString().match(/^v .*$/gm).map((line) => line.split(' ').slice(4).map((part) => Math.round(Number(part))).join(''));
  assert.deepEqual(await colours('33071'), ['010', '111', '001']);
  assert.deepEqual(await colours('33648'), ['010', '111', '001'], 'turned round, the edge is the edge too');
  assert.deepEqual(await colours('10497'), ['100', '100', '100'], 'one that repeats begins again there');
});

test('a model of parts that are moved is measured as it is seen', () => {
  const face = { colour: NAVY, position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array(6), index: new Uint32Array([0, 1, 2]) };
  const { model } = readGlb(writeGlb([face], { size: 0.5 }));
  assert.ok(Math.abs(Math.max(...sizeOf(model)) - 0.5) < 1e-6);
  assert.equal(partsOf(model).length, 1);
});
