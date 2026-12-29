'use strict';

// A change by words touches nothing else, whatever the model paints again.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { editExactly, isWritten, closeUp, marginsFor, _closeUps } = require('../src/services/media/exact-edit');
const { takePart } = require('../src/services/media/picture-instruction');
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
});

test('it is about words when whoever wrote the instruction says so and, when nobody did, when there are words in quotes', () => {
  const [text, thing, unknown] = [false, true, undefined].map((isThing) => ({ x: 1, y: 2, width: 3, height: 4, ...(isThing === undefined ? {} : { isThing }) }));
  const [said, plain] = ['A red mug on the shelf. The sign «MENÚ» stays as it is.', 'The price is larger.'];
  assert.deepEqual([[text], [thing, text], [text, unknown]].map((only) => isWritten({ only }, plain)), [true, true, true]);
  assert.deepEqual([[thing], [thing, unknown]].map((only) => isWritten({ only }, said)), [false, false]);
  assert.deepEqual([{ only: [unknown] }, { only: [] }, { stays: [unknown] }].flatMap((part) => [isWritten(part, said), isWritten(part, plain)]), [true, false, true, false, true, false]);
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

test('a line is put right although whoever looked said it lower, over another one that only moved', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const reads = (word, moved) => sharp(dark).composite([{ input: svg(written(word, { x: 90, y: 630, tall: 24 }) + written('01234'.repeat(8), { x: 92, y: 656 + moved, tall: 11 })) }]).png().toBuffer();
  const [picture, wanted] = [await reads('0312401230412', 0), await reads('0312430124012', 1.5)];
  for (const lower of [0.8, 1.2]) { // of its height
    const { result } = await edit({ picture, part: { only: [{ x: 8, y: (604 + 26 * lower) / 7, width: 38, height: 4 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) }); // eslint-disable-line no-await-in-loop
    assert.equal(result.exact, true);
    const made = Buffer.from(result.images[0].b64, 'base64');
    const [old, right] = await Promise.all([picture, wanted].map((other) => apart({ left: 65, top: 483, width: 245, height: 24 }, made, other))); // eslint-disable-line no-await-in-loop
    assert.ok(old > 12 && right < old / 2, `${lower} lower: ${old.toFixed(1)} from the wrong title, ${right.toFixed(1)} from the right one`);
  }
});

test('what was missing comes wherever it is, and the small line below the one that is put right is not broken', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const reads = (word, { moved = 0, wide = 1, date = '' } = {}) => sharp(dark).composite([{
    input: svg(written(word, { x: 90, y: 330, tall: 24, wide }) + written('01234'.repeat(8), { x: 92, y: 354 + moved, tall: 11, wide }) + (date && written(date, { x: 420, y: 640, tall: 20 }))),
  }]).png().toBuffer();
  const [picture, wanted] = [await reads('0312401230412'), await reads('0312430124012', { moved: 2, wide: 1.02, date: '4321043210' })];
  const { result, views } = await edit({ picture, part: { only: [{ x: 8, y: 41.4, width: 38, height: 8 }] }, elsewhere: true, inOnePiece: true, mayRepeat: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  assert.deepEqual([result.exact, views.length, views[0].note], [true, 1, ''], 'it is seen whole');
  const made = Buffer.from(result.images[0].b64, 'base64');
  const [title, small, date] = [{ left: 65, top: 243, width: 260, height: 23 }, { left: 65, top: 274, width: 350, height: 12 }, { left: 332, top: 494, width: 220, height: 20 }];
  for (const [zone, name] of [[title, 'the title'], [date, 'the date']]) {
    const [old, right] = [await apart(zone, made, picture), await apart(zone, made, wanted)]; // eslint-disable-line no-await-in-loop
    assert.ok(old > 12 && right < old / 2, `${name}: ${old.toFixed(1)} from the old one, ${right.toFixed(1)} from the right one`);
  }
  assert.ok(await apart(small, made, picture) < 0.5, 'the small line keeps its letters');
});

/** The box of a title as the loop gives it, with its room, or said some lines lower. */
const boxOf = (lower = 0) => ({ x: 6, y: (606 + 24 * lower) / 7 - 2, width: 38, height: 24 / 7 + 4 });
/** Puts a title right on a dark photo, and says how far each of the two lines ends from the picture before and from the wanted one. */
async function titleAndSmall({ before, wanted, only }) {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const [picture, right] = await Promise.all([before, wanted].map((inside) => sharp(dark).composite([{ input: svg(inside) }]).png().toBuffer()));
  const { result } = await edit({ picture, part: { only: [only] }, inOnePiece: true, paint: async () => answer(repainted(right, { softer: 1 })) });
  assert.equal(result.exact, true);
  const made = Buffer.from(result.images[0].b64, 'base64');
  const from = (zone) => Promise.all([picture, right].map((other) => apart(zone, made, other)));
  return { title: await from({ left: 69, top: 474, width: 230, height: 32 }), small: await from({ left: 70, top: 510, width: 317, height: 12 }) };
}
const small = (down = 0, aside = 0) => written('01234'.repeat(8), { x: 92 + aside, y: 650 + down, tall: 11 });

test('in a picture full of hard edges that moved a little, a line is still taken whole', async () => {
  const tiles = (moved) => Array.from({ length: 15 * 9 }, (_, i) => [i % 15, Math.floor(i / 15)]).filter(([x, y]) => (x + y) % 2)
    .map(([x, y]) => `<rect x="${x * 60 + (y % 2 ? moved : -moved)}" y="${y * 60 + (x % 2 ? moved : -moved)}" width="60" height="60" fill="#e8e4da"/>`).join('');
  // Much taller than the line, which they join with what is above and below it.
  const bars = (moved) => Array.from({ length: 23 * 3 }, (_, i) => [i % 23, Math.floor(i / 23)])
    .map(([x, y]) => `<rect x="${20 + x * 36 + (x % 2 ? moved : -moved)}" y="${182 + y * 176 + (y % 2 ? moved : -moved)}" width="18" height="150" fill="#e8e4da"/>`).join('');
  for (const edges of [tiles, bars]) {
    const reads = (word, moved) => edges(moved) + written(word, { x: 90, y: 630, tall: 24, ink: '#777' });
    const { title: [old, right] } = await titleAndSmall({ before: reads('0312401230412', 0), wanted: reads('0312430124012', 1.5), only: boxOf() }); // eslint-disable-line no-await-in-loop
    assert.ok(right < old / 5, `${old.toFixed(1)} from the wrong title, ${right.toFixed(1)} from the right one`);
  }
});

test('the line below only moved, and keeps its letters although the zone reaches them', async () => {
  for (const [moved, to] of [[1.2, 91.6], [0.9, 92]]) {
    const { title: [old, right], small: [apartFromBefore] } = await titleAndSmall({ // eslint-disable-line no-await-in-loop
      before: written('0312401230412', { x: 90, y: 630, tall: 24 }) + small(), wanted: written('0312430124012', { x: 90, y: 630, tall: 24 }) + small(moved), only: { ...boxOf(), height: to - boxOf().y },
    });
    assert.ok(old > 12 && right < old / 2, `the title: ${old.toFixed(1)} from the wrong one, ${right.toFixed(1)} from the right one`);
    assert.ok(apartFromBefore < 1, `the small line: ${apartFromBefore.toFixed(1)}`);
  }
});

test('an accent that was missing brings its whole line, also when whoever looked said it a line lower', async () => {
  const word = (more, accent = '') => written('0312401230412', { x: 90, y: 630, tall: 24, ...more }) + accent;
  for (const lower of [0, 1]) {
    const { title: [old, right] } = await titleAndSmall({ // eslint-disable-line no-await-in-loop
      before: word() + small(6), wanted: word({ x: 91.5, y: 631, wide: 1.004 }, '<path d="M221 600 l7 -6" stroke="#fff" stroke-width="3.6"/>') + small(7.2, 1.2), only: boxOf(lower),
    });
    assert.ok(old > 12 && right < old / 4, `${lower} lower: ${old.toFixed(1)} from the line without it, ${right.toFixed(1)} from the right one`);
  }
});

test('a letter is put right by itself, although the line beside it came with a slip that is larger', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  for (const down of [34, -34]) {
    const reads = (word, telephone) => sharp(dark).composite([{ input: svg(written(word, { x: 90, y: 400, tall: 22 }) + written(telephone, { x: 90, y: 400 + down, tall: 22 })) }]).png().toBuffer();
    const [picture, wanted] = [await reads('0312401230412', '4321043210432'), await reads('0312401230012', '4322143410432')]; // eslint-disable-line no-await-in-loop
    const { result } = await edit({ picture, part: { only: [{ x: 8, y: 53.4, width: 32, height: 4.6 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) }); // eslint-disable-line no-await-in-loop
    assert.equal(result.exact, true);
    const made = Buffer.from(result.images[0].b64, 'base64');
    const line = (y) => ({ left: 68, top: Math.round((y - 25) * 0.8), width: 214, height: 23 });
    const [old, right] = await Promise.all([picture, wanted].map((other) => apart(line(400), made, other))); // eslint-disable-line no-await-in-loop
    assert.ok(right < old / 2, `the line: ${old.toFixed(2)} from the one with the wrong letter, ${right.toFixed(2)} from the right one`);
    assert.equal(await apart(line(400 + down), made, picture), 0, 'the telephone beside it keeps its numbers'); // eslint-disable-line no-await-in-loop
  }
});

test('a line lands in its place, although the title over it came in larger letters and lower', async () => {
  const ground = await clouds(7, WIDTH, HEIGHT).linear(0.4, 0).png().toBuffer();
  const flyer = (inside) => sharp(ground).composite([{ input: svg(inside) }]).removeAlpha().png().toBuffer();
  const [title, line] = [{ x: 90, y: 330, tall: 72 }, { x: 90, y: 400, tall: 22 }];
  const picture = await flyer(written('03124012', title) + written('0312401230412034', line));
  const wanted = await flyer(written('03124012', { x: 100, y: 340, tall: 80, wide: 0.95 }) + written('0312430124012034', { ...line, wide: 1.01 }));
  const { result } = await edit({ picture, part: { only: [{ x: 9, y: 53.2, width: 38.2, height: 4.8 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  assert.equal(result.exact, true);
  const made = Buffer.from(result.images[0].b64, 'base64');
  assert.ok(await apart({ left: 65, top: 298, width: 280, height: 26 }, made, wanted) < 18, 'the line is the new one');
  assert.ok(await apart({ left: 65, top: 200, width: 520, height: 70 }, made, picture) < 0.5, 'the title is the one that they had');
});

test('the accents of a line go with it, although whoever looked said it a little lower', async () => {
  const accent = (x) => `<path d="M${x} 367 l9 -7" stroke="#fff" stroke-width="4"/>`;
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const reads = (word, x) => sharp(dark).composite([{ input: svg(written(word, { x: 90, y: 400, tall: 24 }) + accent(x)) }]).png().toBuffer();
  // A letter was missing before the one with the accent: it goes a letter further.
  const [picture, wanted] = [await reads('031240230412', 226), await reads('0312401230412', 248)];
  const { result } = await edit({ picture, part: { only: [{ x: 8, y: 54.6, width: 36, height: 4.6 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  assert.equal(result.exact, true);
  const made = Buffer.from(result.images[0].b64, 'base64');
  const [old, right] = await Promise.all([picture, wanted].map((other) => apart({ left: 176, top: 284, width: 34, height: 13 }, made, other)));
  assert.ok(right < old / 4, `${old.toFixed(1)} from where it was, ${right.toFixed(1)} from where it goes`);
});

test('the ends of a small line right over the title, that only moved, are not taken for its accents', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  const flyer = (title, off) => sharp(dark).composite([{ input: svg(written(title, { x: 90, y: 330, tall: 72, wide: 1 - off / 150 })
    + [[0, 1, -off], [1, 14, 0], [14, 16, off]].map(([from, to, by]) => written('0312401230412034'.slice(from, to), { x: 200 + from * 19.8 + by, y: 248, tall: 22 })).join('')) }]).png().toBuffer();
  const [picture, wanted] = [await flyer('0312401', 0), await flyer('03124012', 3)];
  const { result } = await edit({ picture, part: { only: [{ x: 8, y: 35.9, width: 62, height: 12.3, isThing: false }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) });
  const made = Buffer.from(result.images[0].b64, 'base64');
  assert.ok(await apart({ left: 428, top: 206, width: 44, height: 58 }, made, wanted) < 5, 'the letter that was missing is there');
  assert.ok(await apart({ left: 150, top: 179, width: 293, height: 20 }, made, picture) < 2, 'the small line is the one that they had, also at its ends');
});

test('a new thing that was painted beside its place comes whole, although the instruction names words that stay', async () => {
  const mug = '<rect x="380" y="420" width="120" height="150" rx="14" fill="#c23b2e"/><path d="M500 455 q70 0 70 45 t-70 45" stroke="#c23b2e" stroke-width="18" fill="none"/>';
  const shelves = [150, 290, 575].map((y) => `<rect y="${y}" width="900" height="14" fill="#e8d9b8"/>`).join('');
  const sign = written('0312401230412', { x: 90, y: 100, tall: 30 });
  const dark = await sharp(await photo).linear(0.5, 0).png().toBuffer();
  const [picture, wanted] = await Promise.all([shelves + sign, shelves + sign + mug].map((inside) => sharp(dark).composite([{ input: svg(inside) }]).png().toBuffer()));
  for (const y of [37.2, 52, 72, 82.6]) { // the place of the mug is from 60 to 81.4
    const { part, text } = takePart(`ONLY 41,${y},23,17 THING\nAdd a red mug on the shelf, in the middle. The sign "MENÚ DEL DÍA" stays exactly as it is.`);
    const { result } = await edit({ picture, part, inOnePiece: isWritten(part, text), paint: async () => answer(repainted(wanted, { softer: 1 })) }); // eslint-disable-line no-await-in-loop
    assert.equal(result.exact, true, `at ${y}`);
    const made = await pixels(Buffer.from(result.images[0].b64, 'base64')); // eslint-disable-line no-await-in-loop
    for (const [x, at] of [[395, 435], [440, 495], [485, 555], [569, 500]]) assert.ok(near(made.at(x, at), [194, 59, 46], 14), `said at ${y}, the mug is not at ${x},${at}: ${made.at(x, at)}`);
  }
});

/** Blades of grass, always the same ones, each of them where it was or a little to one side, with something on it. */
function field(moved, more = '') {
  let state = 11;
  const next = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
  const grass = Array.from({ length: 1500 }, () => {
    const [x, y, lean, light, aside, up] = [900 * next(), 700 * next(), 14 * next() - 7, next(), next() - 0.5, next() - 0.5];
    return `<path d="M${x + moved * aside} ${y + moved * up} l${lean} -26" stroke="rgb(${60 + 60 * light},${100 + 90 * light},${40 + 40 * light})" stroke-width="3"/>`;
  }).join('');
  return sharp(svg(`<rect width="900" height="700" fill="#5c8a3c"/>${grass}${more}`)).removeAlpha().png().toBuffer();
}

test('grass that is drawn again a little different does not come with the shade that is put on it', async () => {
  const [picture, wanted] = await Promise.all([field(0), field(12, '<ellipse cx="640" cy="470" rx="130" ry="90" fill="#10240c" fill-opacity="0.3"/>')]);
  const { result } = await edit({ picture, part: { only: [{ x: 54, y: 52, width: 34, height: 31 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { x: 3, y: -2 })) });
  assert.equal(result.exact, true);
  const [before, after] = await Promise.all([picture, Buffer.from(result.images[0].b64, 'base64')].map(pixels));
  let [shaded, out] = [0, 0];
  for (let i = 0; i < before.data.length; i += 3) {
    if (before.data[i] === after.data[i] && before.data[i + 1] === after.data[i + 1] && before.data[i + 2] === after.data[i + 2]) continue;
    const [x, y] = [((i / 3) % WIDTH) * (900 / WIDTH), Math.floor(i / 3 / WIDTH) * (900 / WIDTH)];
    if (Math.hypot((x - 640) / 155, (y - 470) / 115) < 1) shaded += 1; else out += 1;
  }
  const part = (many) => many / (WIDTH * HEIGHT);
  assert.ok(part(shaded) > 0.055 && part(out) < 0.005, `${part(shaded)} of the picture is the shade, and ${part(out)} is something else`);
});

test('a thing that changes a little comes alone, without another one below or above it that changed much', async () => {
  const dark = await sharp(await photo).linear(0.4, 0).png().toBuffer();
  for (const [y, tall] of [[325, 90], [70, 105]]) {
    const reads = (cushion, lamp) => sharp(dark).composite([{ input: svg(`<rect x="110" y="200" width="210" height="90" fill="${cushion}"/><rect x="120" y="${y}" width="190" height="${tall}" fill="${lamp}"/>`) }]).png().toBuffer();
    const [picture, wanted] = [await reads('#8a3030', '#c09040'), await reads('#8a4438', '#4090c0')]; // eslint-disable-line no-await-in-loop
    const { result } = await edit({ picture, part: { only: [{ x: 8, y: 26, width: 32, height: 18 }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) }); // eslint-disable-line no-await-in-loop
    assert.equal(result.exact, true, `the other one at ${y}`);
    const made = await pixels(Buffer.from(result.images[0].b64, 'base64')); // eslint-disable-line no-await-in-loop
    assert.ok(near(made.at(215, 245), [138, 68, 56], 6), `the cushion is as they asked for it: ${made.at(215, 245)}`);
    assert.deepEqual(made.at(215, y + tall / 2), [192, 144, 64], 'and the lamp as it was');
  }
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

test('a side that the repaint left out by a few points stays as it was, and by many it is not taken for exact', async () => {
  const ball = (colour) => `<circle cx="800" cy="300" r="42" fill="${colour}"/>`;
  const [picture, green] = await Promise.all([field(0, ball('#c02020')), field(0, ball('#2040c0'))]);
  // It came moved to the right: what the picture has at that side was never painted.
  const short = (by) => sharp(green).extract({ left: 0, top: 0, width: WIDTH - by, height: HEIGHT }).toBuffer().then((part) => sharp(part).extend({ left: by, extendWith: 'copy' }).png().toBuffer());
  const marked = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: '#ffffff' } })
    .composite([{ input: { create: { width: 124, height: 124, channels: 4, background: '#ffffff' } }, left: 596, top: 178, blend: 'dest-out' }]).png().toBuffer();
  // A zone that reaches that side, around the ball.
  const part = { only: [{ x: 83, y: 32, width: 17, height: 22, isThing: true }] };
  const before = await pixels(picture);
  for (const more of [{}, { mask: marked }]) {
    const { result } = await edit({ picture, part, inOnePiece: !more.mask, ...more, paint: async () => answer(short(9)) }); // eslint-disable-line no-await-in-loop
    assert.equal(result.exact, true);
    const after = await pixels(Buffer.from(result.images[0].b64, 'base64')); // eslint-disable-line no-await-in-loop
    assert.ok(near(after.at(800, 300), [32, 64, 192], 14), `the ball is blue: ${after.at(800, 300)}`);
    let repeated = 0;
    for (let y = 230; y < 370; y += 2) for (const x of [891, 894, 897]) if (before.at(x, y).join() !== after.at(x, y).join()) repeated += 1;
    assert.equal(repeated, 0, `${more.mask ? 'marked' : 'said'}: points beside that side that are not the ones of the picture`);
  }
  // Another one, that lost there more than a few points of a narrow zone: the new ball would come cut, beside what is left of the old one.
  const cut = await sharp(await drawn(LINES + CAT + '<circle cx="872" cy="90" r="24" fill="#20a040"/>')).extract({ left: 0, top: 0, width: WIDTH - 26, height: HEIGHT }).toBuffer();
  const { result } = await edit({
    picture: await drawn(LINES + CAT + '<circle cx="872" cy="90" r="24" fill="#c02020"/>'), part: { only: [{ x: 93, y: 7, width: 7, height: 12, isThing: true }] }, inOnePiece: true,
    paint: async () => answer(sharp(cut).extend({ left: 26, extendWith: 'copy' }).png().toBuffer()),
  });
  assert.equal(result.exact, undefined);
});

test('a thing is taken whole, and not as the letters of a line, also when nobody said that it is one', async () => {
  // A brush that stood there, and now lies: it is as long and as low as a line, and where both touch it goes on into something taller.
  const brush = (x, y, turn) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect x="-150" y="-5" width="300" height="10" fill="#9098a8"/><rect x="-60" y="-14" width="120" height="28" rx="10" fill="#e87ab0"/></g>`;
  const dark = await sharp(await photo).linear(0.5, 0).png().toBuffer();
  const reads = (...place) => sharp(dark).composite([{ input: svg(brush(...place)) }]).png().toBuffer();
  const wanted = await reads(320, 400, 0);
  for (const place of [[250, 240, 80], [220, 260, 60]]) {
    const picture = await reads(...place); // eslint-disable-line no-await-in-loop
    for (const known of [{ isThing: true }, {}]) {
      const { result } = await edit({ picture, part: { only: [{ x: 16.5, y: 52, width: 38, height: 10.5, ...known }] }, inOnePiece: true, paint: async () => answer(repainted(wanted, { softer: 1 })) }); // eslint-disable-line no-await-in-loop
      assert.equal(result.exact, true);
      const [made, right] = await Promise.all([Buffer.from(result.images[0].b64, 'base64'), wanted].map(pixels)); // eslint-disable-line no-await-in-loop
      const missing = Array.from({ length: 30 }, (_, i) => 175 + 10 * i).filter((x) => !near(made.at(x, 400), right.at(x, 400), 16));
      assert.deepEqual(missing, [], `from ${place}, ${known.isThing ? 'known' : 'not known'}: it is not there at`);
    }
  }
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
