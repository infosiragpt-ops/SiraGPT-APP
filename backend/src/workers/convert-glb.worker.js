'use strict';

/** The triangles of a 3D model as STL or as OBJ (services/media/glb.js). */

const { isMainThread, parentPort, workerData } = require('node:worker_threads');

const TYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const MOST = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** The numbers of an accessor, one after the other. */
function numbersOf({ model, binary }, index) {
  const { bufferView, byteOffset = 0, componentType, count, type, normalized } = model.accessors[index];
  const [Type, each] = [TYPES[componentType], SIZES[type]];
  const values = new Float64Array(count * each);
  if (bufferView === undefined) return values;
  const { byteOffset: start = 0, byteStride } = model.bufferViews[bufferView];
  const step = byteStride || Type.BYTES_PER_ELEMENT * each;
  const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  const read = `get${Type.name.replace('Array', '')}`;
  const most = normalized ? MOST[componentType] : 1;
  for (let i = 0; i < count; i += 1) for (let k = 0; k < each; k += 1) values[i * each + k] = view[read](start + byteOffset + i * step + k * Type.BYTES_PER_ELEMENT, true) / most;
  return values;
}

/** Each part with its points where they are seen, and its triangles. */
function solidOf(asked, { primitive, matrix: m }) {
  const own = numbersOf(asked, primitive.attributes.POSITION);
  const points = new Float64Array(own.length);
  for (let i = 0; i < own.length; i += 3) {
    const [x, y, z] = own.subarray(i, i + 3);
    for (let k = 0; k < 3; k += 1) points[i + k] = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
  }
  const triangles = primitive.indices === undefined ? Float64Array.from({ length: points.length / 3 }, (_, i) => i) : numbersOf(asked, primitive.indices);
  // What is turned inside out by where it is goes round the other way.
  const turned = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]) < 0;
  if (turned) for (let i = 0; i + 2 < triangles.length; i += 3) [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
  return { points, triangles };
}

function stlOf(asked) {
  const solids = asked.parts.map((part) => solidOf(asked, part));
  const count = solids.reduce((sum, { triangles }) => sum + Math.floor(triangles.length / 3), 0);
  const file = new DataView(new ArrayBuffer(84 + count * 50));
  file.setUint32(80, count, true);
  // In millimetres, with what is up in the model up on the printer.
  const at = (points, i) => [points[i * 3] * 1000, -points[i * 3 + 2] * 1000, points[i * 3 + 1] * 1000];
  let offset = 84;
  for (const { points, triangles } of solids) {
    for (let i = 0; i + 2 < triangles.length; i += 3) {
      const [a, b, c] = [at(points, triangles[i]), at(points, triangles[i + 1]), at(points, triangles[i + 2])];
      const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]];
      const look = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const long = Math.hypot(...look) || 1;
      [...look.map((value) => value / long), ...a, ...b, ...c].forEach((value, k) => file.setFloat32(offset + k * 4, value, true));
      offset += 50;
    }
  }
  return new Uint8Array(file.buffer);
}

/** Where a picture is read past its edge: at the edge, or in it again, straight or turned round. */
function within(way) {
  if (way === 33071) return (value) => Math.min(1, Math.max(0, value));
  if (way === 33648) return (value) => 1 - Math.abs(value - 2 * Math.floor(value / 2) - 1);
  return (value) => value - Math.floor(value);
}

/** The colour of each point of a part, from 0 to 1: its own, or that of the picture that covers it. */
function coloursOf(asked, { primitive }) {
  const { baseColorFactor = [1, 1, 1], baseColorTexture } = asked.model.materials?.[primitive.material]?.pbrMetallicRoughness || {};
  const shown = (value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
  const flat = baseColorFactor.slice(0, 3).map((value) => shown(value).toFixed(4));
  const skin = asked.skins.get(baseColorTexture?.index);
  const uv = skin && primitive.attributes[`TEXCOORD_${baseColorTexture.texCoord || 0}`];
  if (uv === undefined || !skin) return () => flat;
  const places = numbersOf(asked, uv);
  const { wrapS, wrapT } = asked.model.samplers?.[asked.model.textures[baseColorTexture.index].sampler] || {};
  const [across, down] = [within(wrapS), within(wrapT)];
  return (point) => {
    const x = Math.min(skin.width - 1, Math.floor(across(places[point * 2]) * skin.width));
    const y = Math.min(skin.height - 1, Math.floor(down(places[point * 2 + 1]) * skin.height));
    return [0, 1, 2].map((k) => (skin.data[(y * skin.width + x) * 3 + k] / 255).toFixed(4));
  };
}

function objOf(asked) {
  const lines = ['# SiraGPT', 'o model'];
  let before = 1;
  for (const part of asked.parts) {
    const { points, triangles } = solidOf(asked, part);
    const colour = coloursOf(asked, part);
    for (let i = 0; i < points.length; i += 3) lines.push(`v ${points[i].toFixed(6)} ${points[i + 1].toFixed(6)} ${points[i + 2].toFixed(6)} ${colour(i / 3).join(' ')}`);
    for (let i = 0; i + 2 < triangles.length; i += 3) lines.push(`f ${triangles[i] + before} ${triangles[i + 1] + before} ${triangles[i + 2] + before}`);
    before += points.length / 3;
  }
  return new TextEncoder().encode(`${lines.join('\n')}\n`);
}

if (!isMainThread && workerData?.model) {
  const file = { stl: stlOf, obj: objOf }[workerData.type](workerData);
  parentPort.postMessage(file, [file.buffer]);
}
