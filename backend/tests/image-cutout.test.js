'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const {
  cutoutBackground,
  backgroundIntent,
  requiresAlpha,
  cutoutEligible,
} = require('../src/services/media/image-cutout');

async function makeSyntheticLogo({ format = 'png', gradient = false } = {}) {
  const width = 200;
  const height = 200;
  const raw = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const bg = gradient ? 242 - Math.round((y / height) * 14) : 246;
      const inOuter = x >= 44 && x <= 156 && y >= 44 && y <= 156;
      const inHole = x >= 82 && x <= 118 && y >= 82 && y <= 118;
      if (inOuter && !inHole) {
        raw[i] = 24;
        raw[i + 1] = 88;
        raw[i + 2] = 196;
        raw[i + 3] = 255;
      } else {
        raw[i] = bg;
        raw[i + 1] = bg;
        raw[i + 2] = bg;
        raw[i + 3] = 255;
      }
    }
  }
  const img = sharp(raw, { raw: { width, height, channels: 4 } });
  return format === 'jpeg' ? img.jpeg({ quality: 92 }).toBuffer() : img.png().toBuffer();
}

async function makeBusyPhoto() {
  const width = 160;
  const height = 160;
  const raw = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[i] = (x * 17 + y * 31) % 256;
      raw[i + 1] = (x * 43 + y * 13) % 256;
      raw[i + 2] = (x * 7 + y * 59) % 256;
      raw[i + 3] = 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

test('backgroundIntent distinguishes pure cutouts from replacements, compound edits, and questions', () => {
  assert.equal(backgroundIntent('quítale el fondo a esta imagen'), 'cutout');
  assert.equal(backgroundIntent('Remove the background from this logo please'), 'cutout');
  assert.equal(backgroundIntent('deja el fondo transparente sin tocar el logo'), 'cutout');
  assert.equal(requiresAlpha(backgroundIntent('quítale el fondo y ponlo más brillante')), true);
  assert.equal(backgroundIntent('quítale el fondo y ponlo más brillante'), 'transparent-edit');
  assert.equal(backgroundIntent('quita el fondo y pon un paisaje azul'), 'replace');
  for (const text of ['quita el fondo y ponlas en una playa', 'quítale el fondo y ponles un fondo azul', 'quita el fondo y agrega una playa',
    'quita el fondo y déjalas en una mesa', 'quita el fondo y que se vean en la ciudad', 'elimina el fondo y colócalo sobre una mesa',
    'quita el fondo y déjalo en blanco', 'remove the background and place them on a beach']) {
    assert.equal(backgroundIntent(text), 'replace', text);
  }
  for (const text of ['quita el fondo y ponle un sombrero en la cabeza', 'quita el fondo y hazlas moradas', 'quita el fondo y pon la marca en la esquina']) {
    assert.equal(backgroundIntent(text), 'transparent-edit', text);
  }
  assert.equal(backgroundIntent('quítale el fondo y déjalo en png'), 'cutout');
  assert.equal(backgroundIntent('que el fondo sea transparente y estén en 3d'), 'alpha');
  assert.equal(backgroundIntent('¿qué fondo le queda mejor?'), 'discuss');
  assert.equal(backgroundIntent('¿cómo quito el fondo de una imagen?'), 'discuss');
  assert.equal(backgroundIntent('no le quites el fondo'), 'discuss');
  assert.equal(backgroundIntent('cambia el cielo a rojo'), null);

  assert.equal(cutoutEligible({ intent: 'cutout', target: null, sourceCount: 1, count: 1, selection: null, mask: null, operation: 'edit' }), true);
  assert.equal(cutoutEligible({ intent: 'cutout', target: 'el fondo', sourceCount: 1, count: 1, selection: null, mask: null, operation: 'edit' }), true);
  assert.equal(cutoutEligible({ intent: 'cutout', target: null, sourceCount: 2, count: 1, selection: null, mask: null, operation: 'edit' }), false);
  assert.equal(cutoutEligible({ intent: 'cutout', target: null, sourceCount: 1, count: 1, selection: { x: 0, y: 0, width: 50, height: 50 }, mask: null, operation: 'edit' }), false);
  assert.equal(cutoutEligible({ intent: 'transparent-edit', target: null, sourceCount: 1, count: 1, selection: null, mask: null, operation: 'edit' }), false);
});

test('cutoutBackground removes plain and softly graded exteriors while preserving enclosed holes and foreground pixels', async () => {
  for (const cfg of [{ format: 'png', gradient: false }, { format: 'jpeg', gradient: true }]) {
    const src = await makeSyntheticLogo(cfg);
    const out = await cutoutBackground(src);
    assert.ok(Buffer.isBuffer(out), `expected PNG cutout for ${cfg.format}`);
    const decoded = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(decoded.info.width, 200);
    assert.equal(decoded.info.height, 200);
    const alphaAt = (x, y) => decoded.data[(y * 200 + x) * 4 + 3];
    // Exterior corner is transparent.
    assert.equal(alphaAt(4, 4), 0, `${cfg.format} corner should be transparent`);
    // Solid logo body stays completely opaque with original blue colour.
    assert.equal(alphaAt(60, 60), 255, `${cfg.format} logo pixel should stay opaque`);
    const p = (60 * 200 + 60) * 4;
    assert.ok(decoded.data[p + 2] > 160 && decoded.data[p] < 60, `${cfg.format} logo hue preserved`);
    // Enclosed hole inside closed ring is NOT falsely keyed out.
    assert.equal(alphaAt(100, 100), 255, `${cfg.format} enclosed interior must stay intact`);
  }
});

test('cutoutBackground returns null for busy photographs and honours AbortSignal', async () => {
  const busy = await makeBusyPhoto();
  assert.equal(await cutoutBackground(busy), null);

  const ac = new AbortController();
  ac.abort(new Error('cancelled'));
  const logo = await makeSyntheticLogo();
  await assert.rejects(() => cutoutBackground(logo, { signal: ac.signal }), /cancelled/);
});

test('edit_image executes local cutout without invoking a generative image provider and enforces paid plan', async () => {
  const engine = require('../src/services/media/image-engine');
  const origEdit = engine.editImage;
  const origGen = engine.generateImage;
  let providerCalls = 0;
  engine.editImage = async () => { providerCalls += 1; throw new Error('unexpected provider edit'); };
  engine.generateImage = async () => { providerCalls += 1; throw new Error('unexpected provider generate'); };
  try {
    const { VISUAL_MEDIA_TOOLS } = require('../src/services/agents/visual-media-tools');
    const editTool = VISUAL_MEDIA_TOOLS.find((t) => t.name === 'edit_image');
    const logo = await makeSyntheticLogo({ format: 'png' });
    const dataUrl = `data:image/png;base64,${logo.toString('base64')}`;
    const events = [];
    const res = await editTool.execute(
      { instruction: 'quítale el fondo a esta imagen', imageUrl: dataUrl },
      { userId: 'test-cutout-user', paidMedia: true, onEvent: (evt) => events.push(evt) },
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(providerCalls, 0);
    const artifactEvt = events.find((e) => e.type === 'file_artifact');
    assert.ok(artifactEvt, 'expected file_artifact event');

    // Free plan is still refused before cutout runs.
    const freeRes = await editTool.execute(
      { instruction: 'quítale el fondo a esta imagen', imageUrl: dataUrl },
      { userId: 'test-free-user', paidMedia: false, onEvent: () => {} },
    );
    assert.equal(freeRes.ok, false);
    assert.equal(freeRes.code, 'UPGRADE_REQUIRED');
    assert.equal(providerCalls, 0);
  } finally {
    engine.editImage = origEdit;
    engine.generateImage = origGen;
  }
});
