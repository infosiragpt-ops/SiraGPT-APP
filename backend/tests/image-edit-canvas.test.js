'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { prepareEditCanvas, finishEditCanvas, paintSides, canvasSize } = require('../src/services/media/image-edit-canvas');
const { WIDTH, HEIGHT, svg, clouds, photo, withHat, repainted, pixels, near } = require('./helpers/repainted-picture');
const png = (width, height, background) => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

test('reframe expands to the exact requested ratio and retains every original pixel', async () => {
  const original = await png(8, 4, '#d02070ff');
  const canvas = await prepareEditCanvas({ imageBuffer: original, operation: 'reframe', aspectRatio: '3:4' });
  assert.equal(canvas.width / canvas.height, 3 / 4);
  assert.ok(canvas.width >= 8 && canvas.height >= 4);
  const output = await finishEditCanvas(await png(6, 9, '#1040ffff'), canvas);
  const left = Math.floor((canvas.width - 8) / 2); const top = Math.floor((canvas.height - 4) / 2);
  const kept = await sharp(output).extract({ left, top, width: 8, height: 4 }).raw().toBuffer();
  assert.deepEqual(kept, await sharp(original).raw().toBuffer());
  const firstPixel = (await sharp(output).raw().toBuffer()).subarray(0, 4);
  assert.deepEqual([...firstPixel], [16, 64, 255, 255]);
});

test('region edits cannot change any pixel outside the selected box', async () => {
  const original = await png(4, 4, '#ff0000ff');
  const canvas = await prepareEditCanvas({ imageBuffer: original, selection: { x: 0, y: 0, width: 50, height: 50 } });
  const out = await finishEditCanvas(await png(4, 4, '#0000ffff'), canvas);
  const pixels = await sharp(out).raw().toBuffer();
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const expected = x < 2 && y < 2 ? [0, 0, 255, 255] : [255, 0, 0, 255];
    assert.deepEqual([...pixels.subarray((y * 4 + x) * 4, (y * 4 + x + 1) * 4)], expected);
  }
  assert.equal((await sharp(canvas.maskBuffer).metadata()).hasAlpha, true);
});

test('real PNG masks use transparency for edits and preserve opaque areas', async () => {
  const original = await png(4, 4, '#20d060ff');
  const mask = await sharp(await png(4, 4, '#ffffffff')).composite([{ input: await png(2, 2, '#ffffffff'), left: 1, top: 1, blend: 'dest-out' }]).png().toBuffer();
  const canvas = await prepareEditCanvas({ imageBuffer: original, maskDataUrl: `data:image/png;base64,${mask.toString('base64')}` });
  const out = await finishEditCanvas(await png(4, 4, '#000000ff'), canvas);
  assert.deepEqual(await sharp(out).extract({ left: 1, top: 1, width: 2, height: 2 }).raw().toBuffer(), await sharp(await png(2, 2, '#000000ff')).raw().toBuffer());
  assert.deepEqual(await sharp(out).extract({ left: 0, top: 0, width: 1, height: 4 }).raw().toBuffer(), await sharp(original).extract({ left: 0, top: 0, width: 1, height: 4 }).raw().toBuffer());
});

test('an edit without a mask keeps the shape of the picture and the detail that was painted', async () => {
  const canvas = await prepareEditCanvas({ imageBuffer: await png(800, 450, '#ff0000ff') });
  const sizeAfter = async (width, height) => {
    const { width: w, height: h } = await sharp(await finishEditCanvas(await png(width, height, '#0000ffff'), canvas)).metadata();
    return [w, h];
  };
  assert.deepEqual(await sizeAfter(1536, 864), [1536, 864]);
  assert.deepEqual(await sizeAfter(400, 225), [800, 450]);
  // A square answer is cut to the shape of the picture, not squashed into it.
  const halves = await sharp(await png(900, 900, '#0000ffff')).composite([{ input: await png(900, 100, '#ffffffff'), left: 0, top: 0 }]).png().toBuffer();
  const [first] = (await sharp(await finishEditCanvas(halves, canvas)).raw().toBuffer()).subarray(0, 1);
  assert.equal(first, 0, 'what was above the picture is gone');
});

test('invalid masks, empty masks and excessive canvases fail before generation', async () => {
  const original = await png(4, 4, '#ff0000ff');
  for (const mask of [await png(2, 2, '#00000000'), await png(4, 4, '#ffffffff')]) {
    await assert.rejects(prepareEditCanvas({ imageBuffer: original, maskDataUrl: `data:image/png;base64,${mask.toString('base64')}` }), { code: 'E_PARAMS' });
  }
  await assert.rejects(prepareEditCanvas({ imageBuffer: original, selection: { x: 110, y: 0, width: 10, height: 10 } }), { code: 'E_PARAMS' });
  assert.throws(() => canvasSize(10000, 10000, '9:16'), { code: 'E_PARAMS' });
});

// ── What was painted meets the picture without a line ───────────────────────

const TOP = 130;
const HIGH = 300;
/** The middle of the picture, as the person has it, on a canvas with a new side above and another below. */
const taller = photo.then(async (whole) => {
  const person = await sharp(whole).extract({ left: 0, top: TOP, width: WIDTH, height: HIGH }).png().toBuffer();
  return prepareEditCanvas({ imageBuffer: person, operation: 'reframe', aspectRatio: '9:7' });
});
const SCALE = WIDTH / 900; // the points of `at` are said on a sheet of 900 × 700
// On both sides of each line: the lines, the edge of the cat, the clouds.
const BESIDE = [TOP - 6, TOP - 2, TOP + 2, TOP + HIGH - 3, TOP + HIGH + 2, TOP + HIGH + 6].flatMap((y) => [60, 200, 330, 450, 560, 700, 840].map((x) => [x, y / SCALE]));
const apart = (a, b, points) => points.reduce((sum, [x, y]) => sum + Math.max(...a.at(x, y).map((v, k) => Math.abs(v - b.at(x, y)[k]))), 0) / points.length;

test('the new sides of a photo go on from it: the place, the light and the lines', async () => {
  const canvas = await taller;
  assert.deepEqual([canvas.width, canvas.height], [WIDTH, HEIGHT]);
  const whole = await pixels(await photo);
  const joined = await pixels(await finishEditCanvas(await repainted(await photo, { x: 6, y: -5 }), canvas));
  assert.ok(apart(joined, whole, BESIDE) < 7, `${apart(joined, whole, BESIDE)} levels from what is really there`);
  assert.ok(near(joined.at(450, 60), whole.at(450, 60), 14) && near(joined.at(120, 680), whole.at(120, 680), 14), 'far from it too');
  for (const [x, y] of [[450, 300], [380, 320], [20, 300], [880, 400]]) assert.deepEqual(joined.at(x, y), whole.at(x, y), 'the photo is the one of the person');
});

test('painted larger or in another place, the photo goes there: nothing is made up at the edges', async () => {
  const canvas = await taller;
  const [wide, high] = [Math.round(WIDTH * 1.16), Math.round(HEIGHT * 1.16)];
  const closer = await sharp(await sharp(await photo).resize(wide, high, { fit: 'fill' }).toBuffer()).extract({ left: 30, top: 60, width: WIDTH, height: HEIGHT }).png().toBuffer();
  const whole = await pixels(closer);
  const joined = await pixels(await finishEditCanvas(await repainted(closer, { x: 0, y: 0 }), canvas));
  const everywhere = [40, 200, 360, 520, 680].flatMap((y) => [30, 190, 330, 450, 600, 760, 870].map((x) => [x, y]));
  assert.ok(apart(joined, whole, everywhere) < 7, `${apart(joined, whole, everywhere)} levels from what was painted`);
});

test('when another picture comes with the new sides it is asked for once more, and never half of each', async () => {
  const canvas = await taller;
  const answer = async (picture) => ({ images: [{ b64: (await picture).toString('base64') }], model: 'painter' });
  const other = clouds(41, WIDTH, HEIGHT).linear(1.4, -60).png().toBuffer();
  const ask = async (answers, mayRepeat) => {
    const views = [];
    const result = await paintSides({ canvas, shapeFor: (size) => size, mayRepeat: () => mayRepeat, paint: async (view) => { views.push(view); return answer(answers[views.length - 1]); } });
    return { result, views, picture: await pixels(Buffer.from(result.images[0].b64, 'base64')) };
  };
  const second = await ask([other, repainted(await photo)], true);
  assert.deepEqual([second.views.length, second.result.exact, second.result.model], [2, true, 'painter']);
  assert.match(second.views[1].note, /stays exactly where it is/);
  const whole = await pixels(await photo);
  assert.deepEqual(second.picture.at(450, 300), whole.at(450, 300));
  for (const [answers, mayRepeat, times] of [[[other], false, 1], [[other, other], true, 2]]) {
    const { views, picture } = await ask(answers, mayRepeat);
    const came = await pixels(await other);
    assert.equal(views.length, times);
    assert.ok([[450, 300], [450, 40], [100, 650]].every(([x, y]) => near(picture.at(x, y), came.at(x, y), 3)), 'all of it is the one that came');
  }
});

test('a model with its own proportions paints more, and what is delivered has the ones of the format', async () => {
  const canvas = await taller;
  let seen;
  const result = await paintSides({
    canvas, shapeFor: () => ({ width: 3, height: 2 }),
    paint: async (view) => {
      seen = view;
      const all = await sharp(await photo).extend({ left: 60, right: 60, extendWith: 'mirror' }).png().toBuffer();
      return { images: [{ b64: (await repainted(all)).toString('base64') }] };
    },
  });
  const shape = async (buffer) => { const { width, height } = await sharp(buffer).metadata(); return [width, height]; };
  assert.deepEqual([await shape(seen.imageBuffer), await shape(seen.maskBuffer), seen.canvas], [[840, 560], [840, 560], { width: 840, height: 560 }]);
  assert.deepEqual([await shape(Buffer.from(result.images[0].b64, 'base64')), result.exact], [[WIDTH, HEIGHT], true]);
  assert.ok(apart(await pixels(Buffer.from(result.images[0].b64, 'base64')), await pixels(await photo), BESIDE) < 7);
});

test('in a marked zone only what changed changes, and its edge is not seen', async () => {
  const canvas = await prepareEditCanvas({ imageBuffer: await photo, selection: { x: 36, y: 4, width: 30, height: 40 } });
  const before = await pixels(await photo);
  const after = await pixels(await finishEditCanvas(await repainted(await withHat), canvas));
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14), `the hat is there: ${after.at(450, 150)}`);
  // Inside of the zone, beside its edges, where the model moved and lit everything a little.
  for (const [x, y] of [[332, 60], [585, 60], [332, 250], [585, 300], [450, 300]]) assert.deepEqual(after.at(x, y), before.at(x, y), `${x},${y}`);
  for (const [x, y] of [[800, 90], [100, 500], [320, 200], [600, 200]]) assert.deepEqual(after.at(x, y), before.at(x, y), `outside of it, ${x},${y}`);
});

test('what the strokes of the brush surround is marked too', async () => {
  const strokes = svg('<g stroke="#000" stroke-width="40" fill="none"><path d="M360 60 H560 M360 130 H560 M360 200 H560 M380 60 V200 M540 60 V200"/></g>');
  const mask = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: '#ffffffff' } }).composite([{ input: strokes, blend: 'dest-out' }]).png().toBuffer();
  const canvas = await prepareEditCanvas({ imageBuffer: await photo, maskDataUrl: `data:image/png;base64,${mask.toString('base64')}` });
  const alpha = await sharp(canvas.maskBuffer).extractChannel('alpha').raw().toBuffer();
  const kept = (x, y) => alpha[Math.round(y * SCALE) * WIDTH + Math.round(x * SCALE)] === 255;
  assert.deepEqual([kept(450, 95), kept(450, 165), kept(450, 130), kept(300, 130), kept(450, 300)], [false, false, false, true, true]);
  // An open stroke surrounds nothing.
  const open = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: '#ffffffff' } })
    .composite([{ input: svg('<path d="M360 60 V200 H560 V60" stroke="#000" stroke-width="20" fill="none"/>'), blend: 'dest-out' }]).png().toBuffer();
  const other = await prepareEditCanvas({ imageBuffer: await photo, maskDataUrl: `data:image/png;base64,${open.toString('base64')}` });
  const second = await sharp(other.maskBuffer).extractChannel('alpha').raw().toBuffer();
  assert.equal(second[Math.round(120 * SCALE) * WIDTH + Math.round(450 * SCALE)], 255);
});
