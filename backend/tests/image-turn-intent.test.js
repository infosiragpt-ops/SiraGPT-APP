'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const intent = require('../src/services/media/image-turn-intent');
const { classifyImageRequest } = require('../src/services/agents/media-intent');
const { resolveImageOperation } = require('../src/services/media/image-input-selection');
const engine = require('../src/services/media/image-engine');
const key = require('../src/services/media/image-background-key');
const { readNewFormat, wholeRatio } = require('../src/services/media/picture-format');

// The exact message from the report (typo included).
const REPORTED = 'quiero que sea rectángulo par aportada de Facebook';

test('the reported message keeps the picture and asks for a Facebook cover', () => {
  assert.equal(intent.continuesRecentImage(REPORTED), true);
  const { name, width, height } = readNewFormat(REPORTED);
  assert.deepEqual([name, width, height], ['portada de Facebook', 1640, 624]);
  assert.equal(resolveImageOperation({ prompt: REPORTED, hasRecentImage: true, imageComposer: true }), 'edit');
  assert.equal(classifyImageRequest(REPORTED, { hasRecentImage: true }).operation, 'edit'); // chat with no tool
});

test('words about the current picture continue it', () => {
  for (const prompt of ['cambia el texto a HOLA', 'hazlo más profesional', 'me gusta pero el título en blanco', 'portada de facebook',
    'mejora', 'otra versión', 'quiero que el logo esté al centro', 'agrega mi número 999888777', 'el fondo blanco', 'quiero un fondo azul',
    'hazme un banner para facebook', 'más grande', 'traduce todo al inglés', 'dibuja un rectángulo rojo alrededor del logo',
    'crea un banner con esta imagen', 'en formato historia', 'make it wider', 'pon un botón que diga Contáctanos', 'pon el flyer horizontal', 'no quiero un flyer, quiero una historia', 'hazlo de 80x120']) {
    assert.equal(intent.continuesRecentImage(prompt), true, prompt);
  }
});

test('a new subject is a new picture', () => {
  for (const prompt of ['ahora un perro en la playa', 'crea un logo de una cafetería', 'un gato astronauta', 'genera una imagen de un carro',
    'crea otra imagen de una ciudad', 'quiero una foto de un león', 'paisaje de montañas al atardecer', 'haz un banner de zapatos', 'a cat on the moon',
    // Its size is of that piece, and no change of the picture that there is.
    'banner 3x6 para mi taquería', 'menú para mi local', '4x6 flyer for my bar', 'una lona de 3x2 metros para mi taller']) {
    assert.equal(intent.continuesRecentImage(prompt), false, prompt);
    assert.equal(resolveImageOperation({ prompt, hasRecentImage: true, imageComposer: true }), 'generate', prompt);
  }
});

test('a picture described by itself is new even next to another one', () => {
  for (const prompt of ['crea un icono para una app de comida', 'en estilo anime dibuja un gato', 'crea la imagen de un perro en la nieve',
    'hazme un logo minimalista para una cafetería', 'dibuja la torre Eiffel de noche', 'crea un cartel que diga "Se vende"', 'imagen de un perro en la playa',
    'crea la imagen de un colegio al amanecer', 'para mi cafetería necesito un logo minimalista']) {
    assert.equal(resolveImageOperation({ prompt, hasRecentImage: true, imageComposer: true }), 'generate', prompt);
  }
  // The picture that is already there still takes the changes.
  for (const prompt of ['ponle un sombrero', 'haz la imagen más grande', 'cambia el color del logo', 'mejora la foto', 'la misma imagen pero de noche']) {
    assert.equal(resolveImageOperation({ prompt, hasRecentImage: true, imageComposer: true }), 'edit', prompt);
  }
});

test('a rectangle is a format only when it describes the picture', () => {
  assert.equal(wholeRatio(readNewFormat('hazlo rectangular')), '16:9');
  assert.equal(wholeRatio(readNewFormat('para historia de instagram')), '9:16');
  for (const prompt of ['pon un rectángulo rojo', 'dibuja un rectángulo alrededor del logo', 'cambia el color',
    'cambia esto a azul\n\nZona marcada por el usuario: desde la izquierda 10 %, desde arriba 10 %, ancho 40 %, alto 40 %.']) {
    assert.equal(readNewFormat(prompt), null, prompt);
  }
});

test('every size of GPT Image respects the published limits and the exact ratio', () => {
  const { gptImageSize } = engine._internal;
  const shapes = [[16, 9], [9, 16], [4, 3], [3, 4], [3, 2], [4, 5], [21, 9], [820, 312], [1500, 500], [1, 1], [3024, 4032], [6000, 4000]];
  for (const model of ['gpt-image-2', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare']) for (const quality of [undefined, '512px', '1K', '2K', '4K']) {
    for (const [w, h] of shapes) {
      const [width, height] = gptImageSize({ width: w, height: h }, quality, model).split('x').map(Number);
      const said = `${model} ${quality} ${w}:${h} → ${width}x${height}`;
      assert.ok(width % 16 === 0 && height % 16 === 0, said);
      assert.ok(width * height >= 655360 && width * height <= 8294400 && Math.max(width, height) <= 3840, said);
      assert.ok(Math.max(width, height) <= 3 * Math.min(width, height), said);
      assert.ok(Math.abs(Math.log(width / height / (w / h))) < 0.02, said);
    }
  }
});

async function withOpenAIEdit(onEdit, run) {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-test';
  engine._internal.setOpenAIFactory(() => ({ images: { edit: onEdit, generate: onEdit } }));
  try { await run(); } finally {
    engine._internal.setOpenAIFactory(null);
    if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous;
  }
}
const square = (color, size) => sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer();
const spec = async () => ({ model: 'gpt-image-2', provider: 'openai', prompt: 'quita el fondo', imageBuffer: await square('#2040c0', 64), background: 'transparent' });

test('remove background: a model whose API refuses transparency still returns a real cut-out', async () => {
  const calls = [];
  await withOpenAIEdit(async (payload) => {
    calls.push(payload);
    if (payload.background) throw Object.assign(new Error('Transparent background is not supported for this model.'), { status: 400 });
    const hex = payload.prompt.match(/#[0-9A-F]{6}/)[0];
    const bytes = await sharp(await square(hex, 64)).composite([{ input: await square('#2040c0', 24) }]).png().toBuffer();
    return { data: [{ b64_json: bytes.toString('base64') }] };
  }, async () => {
    const result = await engine.editImage(await spec());
    assert.equal(result.ok, true, result.error);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((call) => call.model), ['gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst']); // never another model
    const { data } = await sharp(Buffer.from(result.images[0].b64, 'base64')).raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 0);
    const center = (32 * 64 + 32) * 4;
    assert.deepEqual([...data.subarray(center, center + 4)], [0x20, 0x40, 0xc0, 255]);
  });
});

test('remove background: an opaque answer is never delivered as transparent', async () => {
  await withOpenAIEdit(async (payload) => {
    if (payload.background) throw Object.assign(new Error('Transparent background is not supported for this model.'), { status: 400 });
    return { data: [{ b64_json: (await square('#808080', 64)).toString('base64') }] };
  }, async () => {
    assert.equal((await engine.editImage(await spec())).ok, false);
  });
});

test('the key color avoids the colors of the picture', async () => {
  assert.notEqual((await key.pickKeyColor(await square('#ff00ff', 32))).name, 'magenta');
  assert.notEqual((await key.pickKeyColor(await square('#00ff00', 32))).name, 'green');
});
