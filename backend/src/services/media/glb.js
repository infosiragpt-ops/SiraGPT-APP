'use strict';

/**
 * GLB, the file of a 3D model that every viewer, game engine and slicer opens:
 * written from the parts of a solid, read to know what is in it, and given as
 * STL or OBJ to print it or to work on it.
 */

const MAGIC = 0x46546C67; // «glTF»
const JSON_CHUNK = 0x4E4F534A;
const BIN_CHUNK = 0x004E4942;
const FLOAT = 5126;
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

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
  const text = Buffer.from(JSON.stringify(model));
  const json = Buffer.concat([text, Buffer.alloc(aligned(text.length) - text.length, ' ')]);
  const header = Buffer.alloc(20);
  [MAGIC, 2, 28 + json.length + length, json.length, JSON_CHUNK].forEach((value, at) => header.writeUInt32LE(value, at * 4));
  const binary = Buffer.alloc(8);
  binary.writeUInt32LE(length, 0);
  binary.writeUInt32LE(BIN_CHUNK, 4);
  return Buffer.concat([header, json, binary, ...chunks]);
}

module.exports = { writeGlb, FINISHES };
