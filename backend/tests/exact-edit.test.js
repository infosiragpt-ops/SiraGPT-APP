'use strict';

// A change by words touches nothing else, whatever the model paints again.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { editExactly, isWritten, closeUp, marginsFor, _closeUps } = require('../src/services/media/exact-edit');
const { WIDTH, HEIGHT, HAT, LINES, CAT, svg, clouds, drawn, photo, withHat, repainted, pixels, near, same, written } = require('./helpers/repainted-picture');

const answer = async (picture) => ({ images: [{ b64: (await picture).toString('base64') }], model: 'painter' });
const anySize = (canvas) => canvas;
async function edit(options) {
  const views = [];
  const paint = async (view) => { views.push(view); return options.paint(view, views.length); };
  const result = await editExactly({ picture: await photo, shapeFor: anySize, mayRepeat: false, ...options, paint });
  return { result, views, before: await pixels(await photo), after: await pixels(Buffer.from(result.images[0].b64, 'base64')) };
}

test('only what was asked for changes: the rest keeps every byte', async () => {
  const { result, views, before, after } = await edit({ part: { only: HAT }, paint: async () => answer(repainted(await withHat)) });
  assert.deepEqual([result.exact, result.model, views.length], [true, 'painter', 1]);
  assert.deepEqual([after.width, after.height], [WIDTH, HEIGHT]);
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14), `the hat is there: ${after.at(450, 150)}`);
  assert.deepEqual(after.at(800, 90), before.at(800, 90), 'what nobody asked for is not');
  assert.deepEqual(after.at(380, 340), before.at(380, 340), 'the eyes are the same ones');
  assert.ok(same(before, after) > 0.93, `${same(before, after)} of it is the original`);
});

test('without knowing where, whatever changed is found', async () => {
  const { result, before, after } = await edit({ part: { only: [] }, paint: async () => answer(repainted(await withHat)) });
  assert.equal(result.exact, true);
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14));
  assert.ok(near(after.at(800, 90), [32, 160, 64], 20), 'nobody said that the ball was not part of it');
  assert.ok(same(before, after) > 0.9);
});

test('a slight change of colour is seen too', async () => {
  const eyes = drawn(LINES + CAT.replaceAll('#3f8f3f', '#3f6f9f') + '<circle cx="800" cy="90" r="30" fill="#c02020"/>');
  const { before, after } = await edit({ part: { only: [{ x: 37, y: 40, width: 26, height: 12 }] }, paint: async () => answer(repainted(await eyes)) });
  for (const x of [365, 535]) assert.ok(near(after.at(x, 320), [63, 111, 159], 18), `the eye is blue: ${after.at(x, 320)}`);
  assert.deepEqual(after.at(450, 410), before.at(450, 410));
  assert.ok(same(before, after) > 0.95);
});

test('whoever says where it is may be wrong: the change is taken from where it is', async () => {
  for (const only of [[{ x: 52, y: 20, width: 22, height: 14 }], [{ x: 5, y: 70, width: 20, height: 20 }]]) {
    const { result, before, after } = await edit({ part: { only }, paint: async () => answer(repainted(await withHat)) });
    assert.equal(result.exact, true);
    assert.ok(near(after.at(450, 150), [31, 95, 208], 14), `${JSON.stringify(only)}: ${after.at(450, 150)}`);
    assert.ok(same(before, after) > 0.9);
  }
});

test('a picture that came smaller to make room for a frame or a band keeps it', async () => {
  const smaller = async (left, right, top, bottom) => sharp(await photo)
    .resize(WIDTH - left - right, HEIGHT - top - bottom, { fit: 'fill' }).extend({ left, right, top, bottom, background: '#ffffff' }).png().toBuffer();
  const frame = await smaller(36, 36, 28, 28);
  for (const only of [[], [{ x: 0, y: 0, width: 100, height: 100 }]]) {
    const { result } = await edit({ part: { only }, paint: async () => answer(repainted(frame)) });
    assert.equal(result.exact, undefined, JSON.stringify(only));
  }
  const band = await smaller(0, 0, 0, 80);
  const { after } = await edit({ part: { only: [{ x: 0, y: 84, width: 100, height: 16 }] }, paint: async () => answer(repainted(band)) });
  assert.ok(after.at(450, 660).every((v) => v > 225), `the band is there: ${after.at(450, 660)}`);

  // The same by accident, with a change in its place: the picture is the one of the person.
  const zoomed = await sharp(await withHat).resize(678, 527, { fit: 'fill' }).extend({ left: 21, right: 21, top: 16, bottom: 17, extendWith: 'mirror' }).png().toBuffer();
  const hat = await edit({ part: { only: HAT }, paint: async () => answer(repainted(zoomed)) });
  assert.equal(hat.result.exact, true);
  assert.ok(near(hat.after.at(450, 150), [31, 95, 208], 14));
  assert.ok(same(hat.before, hat.after) > 0.93);
});

test('asked for a second time, the zone is taken as it came', async () => {
  const lighter = sharp(await photo).linear(1.02, 2).png().toBuffer();
  const { views, before, after } = await edit({ part: { only: HAT }, trust: true, mayRepeat: true, paint: async () => answer(repainted(await lighter, { x: 0, y: 0, gain: [1, 1, 1], shift: [0, 0, 0] })) });
  assert.deepEqual([views.length, views[0].note], [1, '']);
  let moved = 0;
  for (let x = 380; x < 540; x += 10) for (let y = 70; y < 200; y += 10) if (before.at(x, y).join() !== after.at(x, y).join()) moved += 1;
  assert.ok(moved > 120, `${moved} of 208 points come from the new picture`);
  assert.deepEqual(after.at(800, 600), before.at(800, 600));
});

/** How far a zone of two pictures is from being the same, in levels of 255. */
async function apart(zone, ...pictures) {
  const [a, b] = await Promise.all(pictures.map(async (picture) => pixels(await sharp(picture).extract(zone).png().toBuffer())));
  return a.data.reduce((sum, v, i) => sum + Math.abs(v - b.data[i]), 0) / a.data.length;
}

test('a line that is written again has no strokes of the old one', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const line = { x: 90, y: 640, tall: 20 };
  const reads = (word, more) => sharp(dark).composite([{ input: svg(written(word, { ...line, ...more })) }]).png().toBuffer();
  const [picture, wanted] = [await reads('0312401230412034'), await reads('0312430124012034', { wide: 1.01 })];
  const only = [{ x: 9, y: 87.7, width: 34.7, height: 4.9 }];
  const zone = { left: 65, top: 491, width: 250, height: 27 };
  const left = async (more) => {
    const { result } = await edit({ picture, part: { only }, ...more, paint: async () => answer(repainted(wanted, { softer: 1 })) });
    assert.equal(result.exact, true);
    const made = Buffer.from(result.images[0].b64, 'base64');
    assert.deepEqual((await pixels(made)).at(800, 300), (await pixels(picture)).at(800, 300));
    return apart(zone, made, wanted);
  };
  assert.ok(await left({ inOnePiece: true }) < 2);
  assert.ok(await left({}) > 6, 'point by point, the letters that only moved a little are of both lines');
  for (const words of ['Change the title to "Mistura 2027"', 'cambia «Mistrua» por «Mistura»', 'Write “Abierto” on the sign']) assert.equal(isWritten(words), true, words);
  for (const words of ['Put a red hat on the cat', "Make the dog's collar 5\" wide"]) assert.equal(isWritten(words), false, words);
});

test('of a loose zone, only the line that is written again: the photo around it stays, and so does the small print that it cuts', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const reads = (word, price, more) => sharp(dark).composite([{ input: svg(written(word, { x: 90, y: 630, tall: 24, ...more }) + written('01234012340123', { x: 92, y: 654 + price, tall: 11 })) }]).png().toBuffer();
  const [picture, wanted] = [await reads('0312401230412', 0), await reads('0312430124012', 1.5, { wide: 1.01 })];
  // From well above the title down to the first rows of the small print.
  const { result } = await edit({ picture, part: { only: [{ x: 9, y: 78, width: 34, height: 14.2 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  assert.equal(result.exact, true);
  const made = Buffer.from(result.images[0].b64, 'base64');
  assert.ok(await apart({ left: 65, top: 483, width: 245, height: 24 }, made, wanted) < 3, 'the title');
  assert.equal(await apart({ left: 65, top: 440, width: 245, height: 28 }, made, picture), 0, 'the photo above it');
  assert.ok(await apart({ left: 65, top: 513, width: 140, height: 12 }, made, picture) < 0.5, 'the small print');
});

test('a small line right below the title and longer than it comes from one of the two, never half and half', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const reads = (word, wide) => sharp(dark).composite([{ input: svg(written(word, { x: 90, y: 630, tall: 24 }) + written('01234'.repeat(11), { x: 92, y: 650, tall: 11, wide })) }]).png().toBuffer();
  // Whoever painted left a little more room between its letters: at the end of the line they are half a letter away.
  const [picture, wanted] = [await reads('0312401230412', 1), await reads('0312430124012', 1.02)];
  const { result } = await edit({ picture, part: { only: [{ x: 9, y: 78, width: 34, height: 15.5 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  assert.equal(result.exact, true);
  const made = Buffer.from(result.images[0].b64, 'base64');
  // Below the title, and well out of its zone.
  const isNew = await Promise.all([140, 200, 260, 330, 400, 480].map(async (left) => await apart({ left, top: 508, width: 50, height: 15 }, made, picture) > 6));
  assert.equal(new Set(isNew).size, 1, `new: ${isNew}`);
  assert.ok(await apart({ left: 65, top: 483, width: 245, height: 24 }, made, picture) > 15, 'the title is another one');
});

test('a face right beside the title stays as it was, although it was drawn again a little different', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const face = (moved) => `<g transform="translate(${461 + moved} 392)"><ellipse rx="62" ry="84" fill="#d9a07c"/><path d="M-62 -30 Q0 -120 62 -30 L62 -60 Q0 -140 -62 -60 Z" fill="#3a2214"/>
    ${[-24, 24].map((x) => `<ellipse cx="${x}" cy="${-14 + moved}" rx="11" ry="7" fill="#fff"/><circle cx="${x + moved}" cy="${-14 + moved}" r="5" fill="#241208"/>`).join('')}
    <path d="M-22 ${44 + moved} Q0 ${58 + 3 * moved} 22 ${44 + moved}" stroke="#8f2f2f" stroke-width="6" fill="none"/></g>`;
  const reads = (word, moved) => sharp(dark).composite([{ input: svg(written(word, { x: 90, y: 400, tall: 24 }) + face(moved)) }]).png().toBuffer();
  const [picture, wanted] = [await reads('0312401230412', 0), await reads('0312430124012', 3)];
  // A box with room around the title, that ends in the middle of an eye.
  const { result } = await edit({ picture, part: { only: [{ x: 8, y: 51.7, width: 40.5, height: 7.4 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  assert.equal(result.exact, true);
  const made = Buffer.from(result.images[0].b64, 'base64');
  assert.ok(await apart({ left: 325, top: 248, width: 90, height: 130 }, made, picture) < 0.3, 'the face');
  assert.ok(await apart({ left: 68, top: 298, width: 238, height: 26 }, made, picture) > 15, 'the title is another one');
});

test('on a gradient in another light, a line lands where it was painted', async () => {
  const [width, height] = [1200, 800];
  const poster = (word, wide) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe9c7"/><stop offset="1" stop-color="#f6b26b"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>${written(word, { x: 160, y: 160, tall: 32, wide, ink: '#2b160c' })}</svg>`)).removeAlpha().png().toBuffer();
  const [picture, wanted] = [await poster('0312401230412034', 1), await poster('0312430124012034', 1.01)];
  const lighter = await sharp(await sharp(wanted).resize(width + 4, height + 3, { fit: 'fill' }).toBuffer()).extract({ left: 2, top: 2, width, height }).modulate({ brightness: 1.01 }).png().toBuffer();
  const { result } = await edit({ picture, part: { only: [{ x: 11, y: 14, width: 43, height: 8 }] }, inOnePiece: true, paint: async () => answer(lighter) });
  assert.equal(result.exact, true);
  assert.ok(await apart({ left: 140, top: 110, width: 520, height: 68 }, Buffer.from(result.images[0].b64, 'base64'), wanted) < 8);
});

test('another background, and who was in front stays as they were', async () => {
  const beach = clouds(99, WIDTH, HEIGHT).linear([0.4, 0.8, 1.2], [0, 20, 60]).png().toBuffer()
    .then((base) => sharp(base).composite([{ input: svg(CAT.replace('#c05050', '#d07070')) }]).removeAlpha().png().toBuffer());
  const { result, before, after } = await edit({ part: { stays: [{ x: 22, y: 20, width: 56, height: 60 }] }, paint: async () => answer(repainted(await beach)) });
  assert.equal(result.exact, true);
  const sea = await pixels(await beach);
  for (const [x, y] of [[60, 60], [850, 640], [120, 400]]) assert.ok(near(after.at(x, y), sea.at(x, y), 24), `new at ${x},${y}: ${after.at(x, y)}, not ${sea.at(x, y)}`);
  for (const [x, y] of [[450, 300], [380, 320], [520, 340], [450, 410], [330, 420]]) assert.deepEqual(after.at(x, y), before.at(x, y), `the same at ${x},${y}`);
});

test('who had to stay and was not right comes as it is painted the second time', async () => {
  const made = await answer(repainted(await withHat));
  const { result, views } = await edit({ part: { stays: HAT }, trust: true, paint: async () => made });
  assert.deepEqual([result === made, views.length], [true, 1]);
});

test('in a new light, who stays takes it with every detail', async () => {
  const dusk = clouds(99, WIDTH, HEIGHT).linear([0.4, 0.8, 1.2], [0, 20, 60]).png().toBuffer()
    .then((base) => sharp(base).composite([{ input: svg(CAT) }]).removeAlpha().png().toBuffer());
  const { result, before, after } = await edit({
    part: { stays: [{ x: 22, y: 20, width: 56, height: 60 }] }, paint: async () => answer(repainted(await dusk, { gain: [1, 0.92, 0.8], shift: [34, 0, -14] })),
  });
  assert.equal(result.exact, true);
  const [r, , b] = before.at(450, 300);
  const [red, , blue] = after.at(450, 300);
  assert.ok(red > r + 18 && blue < b - 12, `warmer: ${before.at(450, 300)} → ${after.at(450, 300)}`);
});

test('a new light reaches the last row of who fills the picture down to its edge', async () => {
  const dusk = clouds(99, WIDTH, HEIGHT).linear([0.4, 0.8, 1.2], [0, 20, 60]).png().toBuffer()
    .then((base) => sharp(base).composite([{ input: svg(CAT) }]).removeAlpha().png().toBuffer());
  const portrait = async (picture) => sharp(await picture).extract({ left: 250, top: 60, width: 220, height: 270 }).resize(770, 945).png().toBuffer();
  const [picture, scene] = [await portrait(photo), await portrait(dusk)];
  const result = await editExactly({
    picture, part: { stays: [{ x: 0, y: 28, width: 100, height: 72 }] }, shapeFor: anySize, mayRepeat: false,
    paint: async () => answer(repainted(scene, { gain: [1, 0.92, 0.8], shift: [34, 0, -14] })),
  });
  assert.equal(result.exact, true);
  const [before, after] = [await pixels(picture), await pixels(Buffer.from(result.images[0].b64, 'base64'))];
  for (const y of [520, 640, 690]) assert.ok(after.at(300, y)[0] > before.at(300, y)[0] + 18, `at ${y}: ${before.at(300, y)} → ${after.at(300, y)}`);
});

test('a small part of a large picture is painted close up, at its real size', async () => {
  const [large, hat] = await Promise.all([photo, withHat].map(async (picture) => sharp(await picture).resize(2700, 2100).png().toBuffer()));
  const views = [];
  const only = [{ x: 41, y: 9, width: 18, height: 20 }];
  const at = closeUp(only, { width: 2700, height: 2100 });
  const result = await editExactly({
    picture: large, part: { only }, shapeFor: anySize,
    paint: async (view) => { views.push(view); return answer(repainted(await sharp(hat).extract(at).toBuffer(), { softer: 1 })); },
  });
  assert.equal(views.length, 1);
  assert.deepEqual(views[0].canvas, { width: at.width, height: at.height });
  assert.ok(at.width * at.height < 0.2 * 2700 * 2100);
  assert.match(views[0].note, /^The first image is a part of a larger picture, seen close up: it goes from \d+ % to \d+ % of its width/);
  const [before, after] = [await pixels(large), await pixels(Buffer.from(result.images[0].b64, 'base64'))];
  assert.deepEqual([result.exact, after.width, after.height], [true, 2700, 2100]);
  assert.ok(near(after.at(450, 150), [31, 95, 208], 12));
  assert.ok(same(before, after) > 0.95);
});

test('what does not fit close up is painted whole, and what does not fit whole is delivered as it came', async () => {
  const other = await clouds(1234, WIDTH, HEIGHT).png().toBuffer();
  const second = await edit({ part: { only: HAT }, mayRepeat: true, paint: async (view, turn) => answer(turn === 1 ? sharp(other).resize(view.canvas.width, view.canvas.height, { fit: 'fill' }).png().toBuffer() : repainted(await withHat)) });
  assert.deepEqual([second.views.length, second.result.exact, second.views[1].note], [2, true, '']);
  const { result, views } = await edit({ part: { only: HAT }, paint: async () => answer(other) });
  assert.deepEqual([views.length, result.exact, result.images[0].b64], [1, undefined, other.toString('base64')]);
});

test('what is painted beyond a close up, in its margins, does not come back cut', async () => {
  const [large, hat] = await Promise.all([photo, withHat].map(async (picture) => sharp(await picture).resize(2700, 2100).png().toBuffer()));
  const only = [{ x: 41, y: 40, width: 18, height: 5 }];
  const at = closeUp(only, { width: 2700, height: 2100 });
  const margin = (at.width - at.height) / 2;
  const bar = (from, to) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${at.width}" height="${at.width}"><rect x="450" y="${from}" width="160" height="${to - from}" fill="#1f5fd0"/></svg>`);
  const ask = async (from, to) => {
    const views = [];
    const result = await editExactly({
      picture: large, part: { only }, shapeFor: () => ({ width: 1, height: 1 }),
      paint: async (view) => {
        views.push(view.canvas);
        return views.length > 1 ? answer(sharp(await repainted(hat)).extend({ top: 300, bottom: 300, extendWith: 'mirror' }).png().toBuffer())
          : answer(sharp(view.imageBuffer).composite([{ input: bar(from, to) }]).png().toBuffer());
      },
    });
    return [views.length, result.exact];
  };
  assert.deepEqual(await ask(margin + 120, margin + 320), [1, true], 'all of it is inside');
  assert.deepEqual(await ask(margin - 60, margin + 240), [2, true], 'it goes on above the part: the whole picture is painted');
});

test('after three close ups that did not fit, the whole picture is painted at once for a while', async () => {
  const other = await clouds(1234, WIDTH, HEIGHT).png().toBuffer();
  const ask = (more) => edit({ part: { only: HAT }, mayRepeat: true, ...more, paint: async (view) => answer(sharp(other).resize(view.canvas.width, view.canvas.height, { fit: 'fill' }).png().toBuffer()) });
  Object.assign(_closeUps, { missed: 2, restUntil: 0 });
  assert.equal((await ask()).views.length, 2);
  assert.equal((await ask()).views.length, 1);
  assert.equal((await ask({ inOnePiece: true })).views.length, 2, 'small letters are another thing, and are counted apart');
  Object.assign(_closeUps, { missed: 0, restUntil: 0 });
});

test('the zone that the person marked is seen close up the second time too', async () => {
  const mask = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: '#ffffff' } })
    .composite([{ input: { create: { width: 158, height: 123, channels: 4, background: '#000000' } }, left: 288, top: 45, blend: 'dest-out' }]).png().toBuffer();
  const { views } = await edit({ part: { only: HAT }, mask, trust: true, mayRepeat: true, paint: async (view) => answer(view.imageBuffer) });
  assert.match(views[0].note, /seen close up/);
});

test('a photo in black and white is one too', async () => {
  const grey = (picture) => sharp(picture).greyscale().png().toBuffer();
  const picture = await grey(await photo);
  const result = await editExactly({ picture, part: { only: HAT }, shapeFor: anySize, mayRepeat: false, paint: async () => answer(repainted(await grey(await withHat), { gain: [1, 1, 1], shift: [3, 3, 3] })) });
  const [before, after] = [await pixels(await sharp(picture).toColourspace('srgb').toBuffer()), await pixels(Buffer.from(result.images[0].b64, 'base64'))];
  assert.equal(result.exact, true);
  assert.ok(same(before, after) > 0.93, `${same(before, after)}`);
});

test('for a model with its own proportions the picture is framed, and comes back with its own', async () => {
  const hat = await withHat;
  const { result, views, before, after } = await edit({
    part: { only: HAT }, shapeFor: () => ({ width: 1, height: 1 }),
    paint: async ({ canvas }) => answer(repainted(await sharp(hat).extend({ top: 80, bottom: 80, extendWith: 'mirror' }).toBuffer().then((framed) => { assert.deepEqual(canvas, { width: WIDTH, height: WIDTH }); return framed; }))),
  });
  assert.deepEqual([views.length, result.exact, after.width, after.height], [1, true, WIDTH, HEIGHT]);
  assert.ok(near(after.at(450, 150), [31, 95, 208], 14));
  assert.ok(same(before, after) > 0.93);
  assert.deepEqual(marginsFor({ width: 1600, height: 900 }, { width: 16, height: 9 }), { left: 0, right: 0, top: 0, bottom: 0 });
});

test('a small picture, or one with transparency, is painted as it always was', async () => {
  const small = await sharp(await photo).resize(300).png().toBuffer();
  const clear = await sharp(await photo).ensureAlpha(0.5).png().toBuffer();
  for (const picture of [small, clear]) {
    const views = [];
    const made = await answer(repainted(await withHat));
    const result = await editExactly({ picture, part: { only: HAT }, shapeFor: anySize, paint: async (view) => { views.push(view); return made; } });
    assert.equal(result, made);
    assert.deepEqual(views, [{ imageBuffer: picture, note: '' }]);
  }
});

test('Stop ends it, and what a provider says is heard as it is', async () => {
  const stop = new AbortController();
  const stopped = editExactly({ picture: await photo, part: { only: HAT }, shapeFor: anySize, mayRepeat: false, signal: stop.signal, paint: async () => { stop.abort(new Error('stopped')); return answer(repainted(await withHat)); } });
  await assert.rejects(stopped, /stopped/);
  await assert.rejects(editExactly({ picture: await photo, part: { only: HAT }, shapeFor: anySize, paint: async () => { throw new Error('no credit'); } }), /no credit/);
});
