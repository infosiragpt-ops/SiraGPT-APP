'use strict';

/**
 * GLB, the file of a 3D model that every viewer, game engine and slicer opens:
 * written from the parts of a solid, changed in its finish, its size or its flat
 * colours without touching its shape, and given as STL or OBJ to print it or to
 * work on it.
 */

const sharp = require('sharp');
const { inThread } = require('../../utils/in-thread');

const MAGIC = 0x46546C67; // «glTF»
const JSON_CHUNK = 0x4E4F534A;
const BIN_CHUNK = 0x004E4942;
const FLOAT = 5126;
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const HERE = 'siragpt'; // the node put here above the others, that gives them all their size
const LONGEST_SKIN = 1024; // of a picture that covers it, when its colours go to each point
/** How it is packed so that nobody reads its points without a decoder. */
const PACKED = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression'];

const linear = (value) => { const v = value / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const colourOf = (hex) => [1, 3, 5].map((at) => linear(parseInt(hex.slice(at, at + 2), 16)));
const aligned = (length) => (length + 3) & ~3;

/** How light falls on it. */
const FINISHES = {
  matte: { metallicFactor: 0, roughnessFactor: 0.6 },
  glossy: { metallicFactor: 0, roughnessFactor: 0.16 },
  metal: { metallicFactor: 1, roughnessFactor: 0.28 },
};

/**
 * @param {Array<{ colour?: string, position: Float32Array, normal: Float32Array, uv: Float32Array, index: Uint32Array }>} parts
 * @param {{ name?: string, size?: number, finish?: keyof FINISHES, picture?: { buffer: Buffer, mimeType: string }|null }} [as]
 *   `size`: how long it is, in metres. `picture`: what covers it instead of its colours
 * @returns {Buffer}
 */
function writeGlb(parts, { name = 'Modelo', size = 0.2, finish = 'matte', picture = null } = {}) {
  const chunks = [];
  let length = 0;
  const views = [];
  const accessors = [];
  const add = (bytes, target) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    chunks.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), Buffer.alloc(aligned(bytes.byteLength) - bytes.byteLength));
    length += aligned(bytes.byteLength);
    return views.length - 1;
  };
  const accessor = (values, type, target) => {
    const each = SIZES[type];
    const ends = (pick, first) => Array.from({ length: each }, (_, k) => { let end = first; for (let i = k; i < values.length; i += each) end = pick(end, values[i]); return end; });
    accessors.push({
      bufferView: add(values, target), componentType: values instanceof Uint32Array ? 5125 : FLOAT, count: values.length / each, type,
      ...(type === 'VEC3' ? { min: ends(Math.min, Infinity), max: ends(Math.max, -Infinity) } : {}),
    });
    return accessors.length - 1;
  };
  const primitives = parts.map(({ position, normal, uv, index }, material) => ({
    attributes: { POSITION: accessor(position, 'VEC3', 34962), NORMAL: accessor(normal, 'VEC3', 34962), ...(picture ? { TEXCOORD_0: accessor(uv, 'VEC2', 34962) } : {}) },
    indices: accessor(index, 'SCALAR', 34963), material,
  }));
  const pbr = FINISHES[finish] || FINISHES.matte;
  const model = {
    asset: { version: '2.0', generator: 'SiraGPT' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name, scale: [size, size, size] }],
    meshes: [{ name, primitives }],
    ...(pbr === FINISHES.matte ? { extensionsUsed: ['KHR_materials_specular'] } : {}),
    materials: parts.map(({ colour = name }) => ({
      name: colour,
      // With less shine, a colour is seen as it is.
      ...(pbr === FINISHES.matte ? { extensions: { KHR_materials_specular: { specularFactor: 0.3 } } } : {}),
      pbrMetallicRoughness: { ...pbr, ...(picture ? { baseColorTexture: { index: 0 } } : { baseColorFactor: [...colourOf(colour), 1] }) },
    })),
    ...(picture ? { textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }], images: [{ mimeType: picture.mimeType, bufferView: add(picture.buffer) }] } : {}),
    accessors, bufferViews: views, buffers: [{ byteLength: length }],
  };
  return pack(model, Buffer.concat(chunks));
}

/** The two parts of the file in one. */
function pack(model, binary) {
  const text = Buffer.from(JSON.stringify(model));
  const json = Buffer.concat([text, Buffer.alloc(aligned(text.length) - text.length, ' ')]);
  const header = Buffer.alloc(20);
  [MAGIC, 2, 28 + json.length + binary.length, json.length, JSON_CHUNK].forEach((value, at) => header.writeUInt32LE(value, at * 4));
  const between = Buffer.alloc(8);
  between.writeUInt32LE(binary.length, 0);
  between.writeUInt32LE(BIN_CHUNK, 4);
  return Buffer.concat([header, json, between, binary]);
}

/**
 * What is in the file. Throws when it is not a whole GLB.
 * @returns {{ model: object, binary: Buffer }}
 */
function readGlb(buffer) {
  const whole = buffer.length > 28 && buffer.readUInt32LE(0) === MAGIC && buffer.readUInt32LE(4) === 2 && buffer.readUInt32LE(8) <= buffer.length;
  const length = whole ? buffer.readUInt32LE(12) : 0;
  if (!whole || buffer.readUInt32LE(16) !== JSON_CHUNK || 28 + length > buffer.length || buffer.readUInt32LE(24 + length) !== BIN_CHUNK) throw new Error('not a whole GLB');
  return { model: JSON.parse(buffer.toString('utf8', 20, 20 + length)), binary: buffer.subarray(28 + length, 28 + length + buffer.readUInt32LE(20 + length)) };
}

const times = (a, b) => Array.from({ length: 16 }, (_, at) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (at % 4)] * b[Math.floor(at / 4) * 4 + k], 0));
const STILL = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Where a node is, for what hangs from it. */
function matrixOf({ matrix, translation: [tx, ty, tz] = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: [sx, sy, sz] = [1, 1, 1] }) {
  return matrix || [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** Each part that is seen, with where it is. */
function partsOf(model) {
  const parts = [];
  const visit = (at, above, seen) => {
    const node = model.nodes?.[at];
    if (!node || seen.has(at)) return;
    const here = times(above, matrixOf(node));
    for (const primitive of model.meshes?.[node.mesh]?.primitives || []) if ((primitive.mode ?? 4) === 4) parts.push({ primitive, matrix: here });
    for (const child of node.children || []) visit(child, here, new Set([...seen, at]));
  };
  for (const root of model.scenes?.[model.scene || 0]?.nodes || []) visit(root, STILL, new Set());
  return parts;
}

const placed = ([x, y, z], m) => [0, 1, 2].map((k) => m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k]);

/** How large it is, in metres. */
function sizeOf(model) {
  const ends = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
  for (const { primitive, matrix } of partsOf(model)) {
    const { min, max } = model.accessors[primitive.attributes.POSITION];
    for (let corner = 0; corner < 8; corner += 1) {
      placed([0, 1, 2].map((k) => (corner & (1 << k) ? max : min)[k]), matrix).forEach((value, k) => { ends[k] = [Math.min(ends[k][0], value), Math.max(ends[k][1], value)]; });
    }
  }
  return ends.map(([from, to]) => Math.max(0, to - from));
}

/**
 * The same shape with another finish, another size or other flat colours.
 * @param {Buffer} buffer
 * @param {{ name?: string, size?: number, finish?: keyof FINISHES, colours?: Array<[string, string]> }} changes
 *   `size`: its longest side, in metres. `colours`: which one becomes which
 */
function changeGlb(buffer, { name, size, finish, colours = [] } = {}) {
  const { model, binary } = readGlb(buffer);
  for (const material of model.materials || []) {
    const own = material.pbrMetallicRoughness || (material.pbrMetallicRoughness = {});
    if (FINISHES[finish]) {
      Object.assign(own, FINISHES[finish]);
      delete own.metallicRoughnessTexture;
      if (material.extensions?.KHR_materials_specular && finish !== 'matte') delete material.extensions.KHR_materials_specular;
    }
    const [, to] = colours.find(([from]) => from.toUpperCase() === String(material.name).toUpperCase()) || [];
    if (to && own.baseColorFactor && !own.baseColorTexture) {
      material.name = to.toUpperCase();
      own.baseColorFactor = [...colourOf(to), 1];
    }
  }
  const scene = model.scenes[model.scene || 0];
  let top = scene.nodes.length === 1 && model.nodes[scene.nodes[0]]?.extras?.[HERE] ? model.nodes[scene.nodes[0]] : null;
  if (!top) {
    top = { children: scene.nodes, scale: [1, 1, 1], extras: { [HERE]: true } };
    model.nodes.push(top);
    scene.nodes = [model.nodes.length - 1];
  }
  if (name) top.name = name;
  if (size > 0) { const longest = Math.max(...sizeOf(model)); if (longest > 0) top.scale = top.scale.map((value) => (value * size) / longest); }
  return pack(model, binary);
}

/** The pictures that cover its parts, open, for each point to take its colour. */
async function skinsOf(model, binary) {
  const skins = new Map();
  for (const { pbrMetallicRoughness: { baseColorTexture } = {} } of model.materials || []) {
    if (!baseColorTexture || skins.has(baseColorTexture.index)) continue;
    const texture = model.textures[baseColorTexture.index];
    const { bufferView } = model.images[texture.extensions?.EXT_texture_webp?.source ?? texture.source];
    const { byteOffset = 0, byteLength } = model.bufferViews[bufferView];
    const { data, info } = await sharp(binary.subarray(byteOffset, byteOffset + byteLength)).toColourspace('srgb').removeAlpha() // eslint-disable-line no-await-in-loop
      .resize({ width: LONGEST_SKIN, height: LONGEST_SKIN, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
    skins.set(baseColorTexture.index, { data: new Uint8Array(data), width: info.width, height: info.height });
  }
  return skins;
}

/**
 * The model in another type of file: STL, with its size in millimetres and standing on
 * the bed of the printer, or OBJ, with the colour of each of its points.
 * @param {Buffer} buffer  a GLB
 * @param {'stl'|'obj'} type
 * @returns {Promise<Buffer>}
 */
async function convertGlb(buffer, type, { signal } = {}) {
  const { model, binary } = readGlb(buffer);
  if ((model.extensionsRequired || []).some((name) => PACKED.includes(name))) throw new Error('its points are packed');
  const skins = type === 'obj' ? await skinsOf(model, binary) : new Map();
  return Buffer.from(await inThread(require.resolve('../../workers/convert-glb.worker.js'), {
    model, parts: partsOf(model), binary: new Uint8Array(binary), skins, type,
  }, { signal, limitMs: 60_000, heapMb: 1024 }));
}

module.exports = { writeGlb, readGlb, changeGlb, convertGlb, sizeOf, partsOf, FINISHES };
