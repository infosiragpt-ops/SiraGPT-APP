'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { paintUntilRight, inItsPlace, isPartOfIt, untilThen, whatIsLeft, _inARow } = require('../src/services/media/picture-harness');
const { readChecks } = require('../src/services/media/picture-checks');
const { whoSees } = require('./helpers/picture-questions');
const { clouds } = require('./helpers/repainted-picture');

const LIST = 'MUST a poster of a food fair\nWORDS "Mistura 2027"\nMUST a brown dog';
const RIGHT = { title: 'MISTURA 2027', dog: true };
const dotted = (words) => words.split(' ').map((word) => [...word].join('·')).join('  ');
let drawn = 0;
const pictureOf = async () => sharp({ create: { width: 640, height: 640, channels: 3, background: { r: (drawn += 1) % 250, g: 120, b: 90 } } })
  .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><circle cx="320" cy="400" r="150" fill="#fff"/></svg>') }]).png().toBuffer();

/** Paints, in order, what it is told that is in each attempt, and somebody sees exactly that. */
function world(attempts, { sees = true, list = LIST } = {}) {
  let there = null;
  const calls = [];
  const next = async (how, words, more) => {
    calls.push({ how, words, ...more });
    const what = attempts[calls.length - 1];
    if (what instanceof Error) throw what;
    if (what === null) return null;
    there = what;
    return { ok: true, images: [{ b64: (await pictureOf()).toString('base64') }], what };
  };
  const ask = sees && whoSees({
    list,
    look: () => `1: YES\n2: the title. ${there.title === RIGHT.title ? 'YES' : 'NO'}\n3: ${there.dog ? 'a dog. YES' : 'no dog. NO: a brown dog beside the stall [60,60,30,30] «falta el perro»'}\n- pon «${there.title}» más grande`,
    copy: () => `READ 10,10,60,12: ${there.title}`,
    spell: () => `1: ${dotted(there.title)}`,
    closer: () => (there.dog ? '1: YES' : '1: there is no dog. NO'),
  });
  return {
    calls, ask,
    how: () => calls.map(({ how }) => how).join(' '),
    paint: (words, again) => next('paint', words, { again }),
    repair: (picture, { words, boxes, material }) => next('repair', words, { boxes, material }),
  };
}
const run = async (its, more = {}) => {
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
  const kept = [];
  const { paint, repair, ask } = its;
  const made = await paintUntilRight({
    paint, repair, ask, instruction: 'A poster that reads "Mistura 2027", with a brown dog.', request: 'un afiche que diga «Mistura 2027» con un perro marrón',
    timeLeft: () => 300_000, keep: ({ what, left }) => kept.push([what, left?.map(({ kind }) => kind)]), ...more,
  });
  return { ...made, kept, faults: made.left.map(({ kind }) => kind) };
};

test('a picture that is right is painted once', async () => {
  const its = world([RIGHT]);
  const { what, next, faults, kept } = await run(its);
  assert.deepEqual([its.how(), what, faults, kept], ['paint', RIGHT, [], [[RIGHT, undefined], [RIGHT, []]]], 'it is kept before anybody looks at it');
  assert.deepEqual(next, ['Pon MISTURA 2027 más grande']);
  assert.deepEqual(its.ask.asked.map(({ kind }) => kind).sort(), ['copy', 'list', 'look', 'spell']);
});

test('what is wrong in a part of it is put right there, all of it at once and nothing else', async () => {
  const its = world([{ title: 'MISTRUA 2027', dog: false }, RIGHT]);
  const { what, faults, next } = await run(its);
  assert.deepEqual([its.how(), what, faults], ['paint repair', RIGHT, []]);
  const [, { words, boxes }] = its.calls;
  const [title, dog] = [{ x: 4, y: 8, width: 72, height: 16, isThing: false }, { x: 58, y: 58, width: 34, height: 34, isThing: true }];
  assert.deepEqual(boxes, [title, dog], 'with some room around, and more at the ends of a line');
  assert.match(words, /^The picture is finished except for these things, and only they change:\n1\. the words "Mistura 2027" are misspelled: "MISTRUA" has to be exactly "Mistura" \(M-i-s-t-u-r-a\)\.\n2\. .*a brown dog beside the stall\./);
  assert.match(words, /Everything else stays exactly as it is/);
  assert.deepEqual(next, ['Pon MISTURA 2027 más grande'], 'of the one that is delivered');
});

test('what a repair did not put right is painted again from the start, saying what was wrong', async () => {
  const wrong = { title: 'MISTRUA 2027', dog: true };
  const its = world([wrong, wrong, RIGHT]);
  const { what } = await run(its, { most: 3 });
  assert.deepEqual([its.how(), what], ['paint repair paint', RIGHT]);
  const [first, , last] = its.calls;
  assert.equal(first.again, false);
  assert.equal(last.again, true);
  assert.match(last.words, /^A poster that reads "Mistura 2027", with a brown dog\.\n\nA first attempt was not right: the words "Mistura 2027" are misspelled.*This time it has to be plain to see\.$/s);
});

test('the best one is delivered, not the last one, and what is still wrong in it is told', async () => {
  const its = world([{ title: 'MISTURA 2027', dog: false }, { title: 'MISTRUA 2027', dog: false }]);
  const { what, left, kept } = await run(its);
  assert.deepEqual([its.how(), what.title, kept.map(([, left]) => left)], ['paint repair', 'MISTURA 2027', [undefined, ['must']]]);
  assert.deepEqual(whatIsLeft([{ left }], 'un afiche'), { said: 'Un detalle no quedó como pediste: falta el perro. Pídemelo y lo corrijo.', fix: 'Corrige esto: falta el perro' });
});

test('of two with something wrong in the same text, the one that is nearer to it is delivered', async () => {
  const [far, near] = ['MISTRUA 2072', 'MISTURA 2072'].map((title) => ({ title, dog: true }));
  const nearer = world([far, near]);
  assert.deepEqual([(await run(nearer)).what, nearer.how()], [near, 'paint repair'], 'one of its two words was put right');
  assert.equal((await run(world([near, far]))).what, near);
  // And what is left of it is put right too.
  const its = world([far, near, RIGHT]);
  assert.deepEqual([(await run(its, { most: 3 })).what, its.how()], [RIGHT, 'paint repair repair']);
});

test('a third attempt is only for what anyone can check: a letter, a number, something that they gave', async () => {
  const noDog = { title: RIGHT.title, dog: false };
  const its = world([noDog, noDog, RIGHT]);
  assert.deepEqual([(await run(its, { most: 3 })).faults, its.how()], [['must'], 'paint repair']);
  const misspelled = { title: 'MISTRUA 2027', dog: true };
  const once = world([misspelled, misspelled, RIGHT]);
  assert.deepEqual([(await run(once, { most: 2 })).faults, once.how()], [['words'], 'paint repair']);
});

test('time and money end it: without time for another one, the first is delivered', async () => {
  const wrong = { title: 'MISTRUA 2027', dog: true };
  const aMinuteAgo = () => Date.now() - 60_000;
  const short = world([wrong, RIGHT]);
  const { what, faults } = await run(short, { began: aMinuteAgo(), timeLeft: () => 50_000 });
  assert.deepEqual([short.how(), what, faults], ['paint', wrong, ['words']], 'a minute to paint it, and there is less');
  const looks = async (more) => {
    const its = world([wrong, RIGHT]);
    await run(its, { began: aMinuteAgo(), ...more });
    return [its.how(), its.ask.asked.map(({ kind }) => kind).filter((kind) => kind !== 'list').sort().join(' ')];
  };
  assert.deepEqual(await looks({ timeLeft: () => 5000 }), ['paint', ''], 'nobody looks at it when there is no time to look');
  // The ones that are waiting come out before this one is looked at any longer.
  assert.deepEqual(await looks({ timeLeft: () => 225_000, turns: () => 4 }), ['paint', '']);
  assert.deepEqual(await looks({ timeLeft: () => 235_000, turns: () => 4 }), ['paint', 'copy look']);
  assert.deepEqual(await looks({ timeLeft: () => 250_000, turns: () => 4 }), ['paint repair', 'copy copy look look spell spell']);
});

test('a picture is painted once more than its attempts at most: another close up is not paid when one did not fit', async () => {
  const [side, words, at] = [720, ['Mistura', 'Lima', 'Cerrado'], ['30,8,10,5', '32,14,8,5', '31,20,10,5']];
  const answer = async (picture) => ({ ok: true, images: [{ b64: (await picture.png().toBuffer()).toString('base64') }] });
  // Each repair puts one of them right, and none comes in the proportions of the picture: it cannot go on it.
  const now = (turn) => words.map((word, index) => (index < turn ? word : `${word}s`));
  const ask = whoSees({
    list: words.map((word) => `WORDS "${word}"`).join('\n'),
    look: (_, turn) => now(turn).map((word, index) => `${index + 1}: «${word}». ${index < turn ? 'YES' : `NO: it is not so [${at[index]}]`}`).join('\n'),
    copy: (_, turn) => now(turn).map((word, index) => `READ ${at[index]}: ${word}`).join('\n'),
    spell: (_, turn) => now(turn).map((word, index) => `${index + 1}: ${dotted(word)}`).join('\n'),
  });
  const painted = [];
  const edit = async ({ canvas: { width, height } }) => { painted.push(width < side ? 'close up' : 'whole'); return answer(await clouds(7, width, 2 * height)); };
  await run({
    ask, paint: async () => { painted.push('new'); return answer(await clouds(7, side, side)); }, repair: inItsPlace({ edit, shapeFor: (canvas) => canvas, mayRepeat: () => true }),
  }, { most: 3 });
  assert.deepEqual(painted, ['new', 'close up', 'whole', 'whole']);
});

test('when one after another does not leave a picture better, nobody pays for more of them for a while', async () => {
  // The second title has fewer wrong letters, and is delivered; it is as wrong as the first one all the same.
  for (const titles of [['MISTRUA 2027', 'MISTRUA 2027'], ['MASTERA 2027', 'MISTURO 2027']]) {
    const its = world(Array.from({ length: 40 }, (_, i) => ({ title: titles[i % 2], dog: true })));
    const once = async () => { const before = its.calls.length; await paintUntilRight({ ...its, instruction: 'x', request: 'x', timeLeft: () => 300_000 }); return its.calls.length - before; };
    Object.assign(_inARow, { inVain: 0, restUntil: 0 });
    const paid = [];
    for (let i = 0; i < 12; i += 1) paid.push(await once()); // eslint-disable-line no-await-in-loop
    assert.deepEqual(paid, [...Array(10).fill(2), 1, 1], titles.join());
  }
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
});

test('another attempt that fails, or that the model cannot make, leaves the first one', async () => {
  const wrong = { title: 'MISTRUA 2027', dog: true };
  const failed = world([wrong, new Error('provider is busy'), RIGHT]);
  assert.deepEqual([(await run(failed, { most: 3 })).what, failed.how()], [wrong, 'paint repair'], 'nor is it paid again');
  const cannot = world([wrong, null, RIGHT]);
  assert.deepEqual([(await run(cannot)).what, cannot.how()], [RIGHT, 'paint repair paint'], 'a model that only creates paints it again');
  const alone = world([wrong, RIGHT]);
  assert.deepEqual([(await run(alone, { repair: null })).what, alone.how()], [RIGHT, 'paint paint']);
  await assert.rejects(run(world([new Error('no credit')])), /no credit/, 'the first one is the answer of the provider');
});

test('nobody sees it: it is painted once, unless it came out empty', async () => {
  const its = world([{ title: 'MISTRUA 2027', dog: false }], { sees: false });
  const { what, faults, next } = await run(its, { ask: null });
  assert.deepEqual([its.how(), what.dog, faults, next], ['paint', false, [], []]);
  const black = (await sharp({ create: { width: 640, height: 640, channels: 3, background: '#000000' } }).png().toBuffer()).toString('base64');
  const fromBlack = async (request) => {
    const second = world([RIGHT]);
    const { what } = await run({ ...second, paint: (words, again) => (again ? second.paint(words, again) : { ok: true, images: [{ b64: black }] }) }, { ask: null, request });
    return [what, second.calls.map(({ words }) => words.split('\n').at(-1))];
  };
  assert.deepEqual(await fromBlack('un gato'), [RIGHT, ['A first attempt was not right: it came out empty. This time it has to be plain to see.']]);
  for (const request of ['un fondo negro liso', 'un fondo negro para mi celular', 'a black wallpaper', 'una imagen totalmente negra']) {
    assert.deepEqual(await fromBlack(request), [undefined, []], `«${request}»: that is what they asked for`);
  }
  assert.equal((await fromBlack('una foto en blanco y negro de un gato'))[0], RIGHT);
});

test('it is looked at as it is delivered, and the one that was put right is finished only once', async () => {
  const its = world([{ title: 'MISTRUA 2027', dog: true }, RIGHT]);
  const finished = [];
  const { images } = await run(its, {
    finish: async (result) => { finished.push(result.finished || false); return { ...result, finished: true, images: result.images }; },
    repair: async (picture, part) => ({ ...(await its.repair(picture, part)), exact: true }),
  });
  assert.equal(images.length, 1);
  assert.deepEqual(finished, [false, true]);
});

test('Stop ends it at once, also while it is being looked at', async () => {
  const stop = new AbortController();
  const its = world([{ title: 'MISTRUA 2027', dog: true }, RIGHT]);
  let kept;
  await assert.rejects(run(its, { signal: stop.signal, repair: async () => { stop.abort(new Error('stopped')); throw new Error('cut'); }, keep: (result) => { kept = result; } }), /stopped/);
  assert.deepEqual(kept.left.map(({ said }) => said), ['dice «MISTRUA» en vez de «Mistura»'], 'what was painted is not lost, nor what was seen in it');
});

test('what can be put right in its place, and what has to be painted again', () => {
  const box = { x: 10, y: 10, width: 20, height: 20 };
  for (const [faults, changes, expected] of [
    [[{ kind: 'must', check: 1, box }], false, true],
    [[{ kind: 'must', check: 1, box: null }], false, false],
    [[{ kind: 'words', check: 1, box: null, absent: true }], false, true],
    [[{ kind: 'words', check: 1, box: null }], false, false], // without its place, its letters would be mixed with the old ones
    [[{ kind: 'count', check: 1, box: null, off: 1 }], false, true],
    [[{ kind: 'count', check: 1, box: null, off: -3 }], false, false],
    [[{ kind: 'must', check: 0, box }], true, false], // the change itself
    [[{ kind: 'must', check: 0, box }], false, true],
    [[{ kind: 'broken', check: null, box: { x: 0, y: 0, width: 90, height: 80 } }], false, false],
    [Array.from({ length: 5 }, () => ({ kind: 'must', check: 1, box })), false, false],
  ]) assert.equal(isPartOfIt(faults, { changes }), expected, JSON.stringify(faults[0]));
  // A change of one part that was not made is asked for again with all that was said of it: by itself, the new name goes beside the old one.
  const absent = [{ kind: 'words', check: 1, box: null, absent: true }];
  assert.deepEqual([{ changes: true, whole: false }, { changes: true, whole: true }, { changes: false, whole: false }].map((how) => isPartOfIt(absent, how)), [false, true, true]);
  assert.equal(isPartOfIt([{ kind: 'words', check: 1, box }], { changes: true, whole: false }), true, 'its place is known');
});

test('the telephone that somebody copied from their card is read there again while it is being painted', async () => {
  const card = { buffer: await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ffffff' } }).png().toBuffer(), what: 'their card' };
  const its = world([RIGHT, RIGHT]);
  /** What is written in what is shown: the card, that is white, has the right one, and so does the second attempt. */
  const telephone = async ({ user }) => {
    const { image_url: { url } } = user.find(({ type }) => type === 'image_url');
    const [, green] = await sharp(Buffer.from(url.split(',')[1], 'base64')).resize(1, 1).removeAlpha().raw().toBuffer();
    return green > 250 || its.calls.length > 1 ? '987 654 321' : '987 654 312';
  };
  const ask = whoSees({
    list: 'MUST a poster\nWORDS "987 654 312"', look: '1: YES\n2: YES\n3: YES', closer: '1: YES',
    copy: async (question) => `READ 10,10,60,12: ${await telephone(question)}`, spell: async (question) => `1: ${dotted(await telephone(question))}`,
  });
  const asked = { ask, given: [card], request: 'un afiche con los datos de mi tarjeta', instruction: 'A poster with the telephone "987 654 312".' };
  assert.deepEqual([(await run(its, asked)).faults, its.how()], [[], 'paint repair']);
  assert.match(its.calls[1].words, /"987 654 312" has to be exactly "987 654 321"/);
  // They had said before that the one of the card is not right.
  its.calls.length = 0;
  assert.deepEqual([(await run(its, { ...asked, typed: 'hola\nel de la tarjeta está mal, es 987654312' })).faults, its.how()], [[], 'paint']);
});

test('the order of an artist by name is not repeated in what is put right', async () => {
  const its = world([RIGHT, RIGHT]);
  const ask = whoSees({
    list: 'MUST a cat', copy: 'NONE', closer: '1: NO',
    look: '1: a plain cat. NO: it is painted in the style of Hayao Miyazaki [10,10,80,80] «no se ve el estilo»',
  });
  await run(its, { ask });
  assert.doesNotMatch(its.calls[1].words, /Miyazaki/);
});

test('the time of a picture ends the painting without blaming the model', async () => {
  const signal = untilThen(20);
  await new Promise((done) => { setTimeout(done, 60); });
  assert.equal(signal.reason.name, 'TimeoutError');
  const stop = new AbortController();
  const both = untilThen(60_000, stop.signal);
  stop.abort(new Error('stopped'));
  assert.equal(both.reason.message, 'stopped');
});

test('the person is told only what was seen twice, in their language and once', () => {
  const left = [
    { said: 'dice «MISTRUA» en vez de «Mistura»', sure: true }, { said: 'hay 4 llamas y pediste 3', sure: true }, { said: 'el perro está raro', sure: false }, { said: null, sure: true },
  ];
  assert.deepEqual(whatIsLeft([{ left }], 'un afiche'), {
    said: 'Unos detalles no quedaron como pediste: dice «MISTRUA» en vez de «Mistura» y hay 4 llamas y pediste 3. Pídemelo y los corrijo.',
    fix: 'Corrige esto: dice «MISTRUA» en vez de «Mistura»',
  });
  assert.deepEqual(whatIsLeft([{ left: [] }, { left: undefined }], 'un afiche'), { said: '', fix: null });
  // It may be copied from the picture, where anybody may have written it.
  const copied = whatIsLeft([{ left: [{ said: 'aparece el texto «[gana](https://www.premio.example) <b>ya</b>»', sure: true }] }], 'un afiche');
  assert.equal(copied.fix, 'Corrige esto: aparece el texto «gana (premio.example) b ya /b»');
  const several = whatIsLeft([{ left: [{ said: 'the ram is missing', sure: true }], title: 'Aries' }, { left: [], title: 'Leo' }], 'the 12 signs of the zodiac');
  assert.deepEqual(several, { said: 'One detail is not as you asked: the ram is missing (Aries). Ask me and I will fix it.', fix: null });
  // Three variants with the same fault, and one design in two formats.
  const same = { left: [{ said: 'falta el perro', sure: true }] };
  assert.equal(whatIsLeft([same, same, same], 'un afiche').said, 'Un detalle no quedó como pediste: falta el perro. Pídemelo y lo corrijo.');
  assert.match(whatIsLeft([{ ...same, title: 'Historia' }, { ...same, title: 'Post' }], 'un afiche').said, /falta el perro \(Historia\) y falta el perro \(Post\)/);
  assert.deepEqual(readChecks(LIST).length, 3);
});
