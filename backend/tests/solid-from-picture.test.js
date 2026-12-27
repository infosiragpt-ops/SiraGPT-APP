'use strict';

/** A thing with a body is built by the makers of the provider: which one, with what, and what is said when none can. */

const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const sharp = require('sharp');
const { buildSolid, framed, solidMaker } = require('../src/services/media/solid-from-picture');
const { writeGlb, readGlb } = require('../src/services/media/glb');
const { FAL_API_KEY_ENV_CANDIDATES } = require('../src/services/fal/fal-auth');

const GLB = writeGlb([{ colour: '#7C3AED', position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array(6), index: new Uint32Array([0, 1, 2]) }]);
const cup = () => sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" shape-rendering="crispEdges"><rect width="400" height="300" fill="#fff"/><rect x="250" y="60" width="90" height="180" fill="#7C3AED"/></svg>')).png().toBuffer();
const refusal = (status, detail) => Object.assign(new Error(detail || `status ${status}`), { name: 'ApiError', status, body: { detail } });

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** A provider whose makers answer as each test says. */
function provider(answers) {
  const calls = [];
  const cancelled = [];
  globalThis.fetch = async (url) => (String(url).startsWith('https://files.example/') ? new Response(String(url).endsWith('broken.glb') ? Buffer.from('nothing') : GLB) : realFetch(url));
  return {
    calls, cancelled, sent: [],
    storage: { async upload(blob) { this.sent = [...(this.sent || []), blob.type]; return `https://files.example/picture-${this.sent.length}`; } },
    queue: { async cancel(endpoint, { requestId }) { cancelled.push([endpoint, requestId]); } },
    async subscribe(endpoint, { input, onEnqueue }) {
      calls.push({ endpoint, input });
      onEnqueue?.(`request-${calls.length}`);
      const answer = answers[calls.length - 1];
      if (answer instanceof Error) throw answer;
      return answer === 'never' ? new Promise(() => {}) : { data: { model_glb: { url: `https://files.example/${answer}` } } };
    },
  };
}

test('one picture is built by the first maker, and by the other when it is down', async () => {
  const fal = provider([refusal(503, 'no machine is free'), 'model.glb']);
  let told = 0;
  const glb = await buildSolid({ front: { buffer: await cup() } }, { fal, another: () => { told += 1; } });
  assert.equal(told, 1, 'that another one builds it is not kept quiet');
  assert.ok(readGlb(glb).model.meshes.length);
  assert.deepEqual(fal.calls.map(({ endpoint }) => endpoint), ['fal-ai/trellis-2', 'fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d']);
  assert.equal(fal.calls[0].input.image_url, 'https://files.example/picture-1');
  assert.equal(fal.calls[1].input.input_image_url, 'https://files.example/picture-1', 'the picture is sent once');
});

test('an answer that is no model is no model', async () => {
  const fal = provider(['broken.glb', 'broken.glb']);
  await assert.rejects(buildSolid({ front: { buffer: await cup() } }, { fal }), { code: 'E_PROVIDER' });
  assert.equal(fal.calls.length, 2);
});

test('several sides go to the maker that reads them all', async () => {
  const fal = provider(['model.glb']);
  const picture = { buffer: await cup() };
  await buildSolid({ front: picture, back: picture, left: picture }, { fal });
  assert.equal(fal.calls[0].endpoint, 'fal-ai/hunyuan-3d/v3.1/pro/image-to-3d');
  assert.deepEqual(Object.keys(fal.calls[0].input).sort(), ['back_image_url', 'enable_pbr', 'input_image_url', 'left_image_url']);
  // With that one down, no other builds it from the front alone.
  const down = provider([refusal(503, 'no machine is free'), 'model.glb']);
  await assert.rejects(buildSolid({ front: picture, back: picture }, { fal: down }), { code: 'E_PROVIDER', several: true });
  assert.equal(down.calls.length, 1);
});

test('what another maker cannot cure goes back at once, with its code', async () => {
  for (const [status, code] of [[401, 'E_AUTH'], [403, 'E_AUTH'], [402, 'E_QUOTA'], [422, 'E_CONTENT']]) {
    const fal = provider([refusal(status, status === 402 ? 'Exhausted balance' : undefined)]);
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(buildSolid({ front: { buffer: await cup() } }, { fal }), (error) => { assert.equal(error.code, code, `${status}: ${error.code}`); return true; });
    assert.equal(fal.calls.length, 1, `${status} is asked once`);
  }
});

test('stopped, the provider does not go on with it', async () => {
  const fal = provider(['never']);
  const stop = new AbortController();
  const building = buildSolid({ front: { buffer: await cup() } }, { fal, signal: stop.signal });
  setTimeout(() => stop.abort(new Error('stopped')), 300);
  await assert.rejects(building, /stopped/);
  assert.deepEqual(fal.cancelled, [['fal-ai/trellis-2', 'request-1']]);
  assert.equal(fal.calls.length, 1);
});

test('the thing is sent alone, whole and in the middle', async () => {
  const { buffer, mimeType } = await framed(await cup());
  assert.equal(mimeType, 'image/png');
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, info.height);
  const seen = [];
  for (let at = 0; at < info.width * info.height; at += 1) if (data[at * 4 + 3] > 128) seen.push([at % info.width, Math.floor(at / info.width)]);
  const [left, right] = [Math.min(...seen.map(([x]) => x)), info.width - 1 - Math.max(...seen.map(([x]) => x))];
  assert.ok(Math.abs(left - right) <= 2, `${left} ${right}`);
  const top = seen.reduce((least, [, y]) => Math.min(least, y), Infinity);
  assert.ok(top > 0 && top < info.height * 0.15);
});

test('without a connected provider there is no maker', async (t) => {
  for (const name of FAL_API_KEY_ENV_CANDIDATES) {
    const value = process.env[name];
    if (value === undefined) continue;
    delete process.env[name];
    t.after(() => { process.env[name] = value; });
  }
  assert.equal(await solidMaker({ prisma: { systemSettings: { findFirst: async () => null, findUnique: async () => null, findMany: async () => [] } } }), null);
});
