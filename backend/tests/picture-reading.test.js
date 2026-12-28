'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { copyOf, readCopy, readTexts, changeIn, asTheirsSay, numbersNobodyGave } = require('../src/services/media/picture-reading');
const { whoSees, picturesIn } = require('./helpers/picture-questions');

const poster = () => sharp({ create: { width: 1000, height: 500, channels: 3, background: '#f7efdc' } }).png().toBuffer();
const BOX = { x: 10, y: 10, width: 60, height: 12 };
const copied = (...lines) => ({ read: lines.map((text) => ({ text, box: BOX })), counts: new Map() });
const dotted = (words) => words.split(' ').map((word) => [...word].join('·')).join('  ');
const wrongIn = (read) => read.map((one) => one && one.wrong.map(({ word, read: seen }) => `${word}→${seen}`));

test('what is written and how many there are is asked without saying what it had to be', async () => {
  const ask = whoSees({ copy: 'READ 10,10,60,12: MISTRUA 2027\nREAD 5,80,40,6: «Del 5 al 12»\nCOUNT 1: 4\nCOUNT 2: there are 12' });
  const three = { kind: 'count', count: 3, what: 'llamas', called: 'llamas' };
  const twelve = { kind: 'count', count: 12, what: 'candles', called: 'velas' };
  const { read, counts } = await copyOf({ ask, picture: await poster(), things: [three, twelve] });
  assert.deepEqual(read, [{ text: 'MISTRUA 2027', box: BOX }, { text: 'Del 5 al 12', box: { x: 5, y: 80, width: 40, height: 6 } }]);
  assert.deepEqual([counts.get(three), counts.get(twelve)], [4, 12]);
  const [{ words, question }] = ask.asked;
  assert.equal(words, 'Count these:\n1. llamas\n2. candles', 'neither the number nor the text');
  assert.equal((await sharp(picturesIn(question)[0]).metadata()).width, 1000);
  assert.equal(await copyOf({ ask: whoSees({ copy: "I'm sorry, I can't help with that." }), picture: await poster() }), null);
  assert.deepEqual(readCopy('**READ** 10,10,60,12: Hola\nNONE').read.map(({ text }) => text), ['Hola']);
  assert.deepEqual(readCopy('NONE'), { read: [], counts: new Map(), answered: true });
  const many = (said) => readCopy(`COUNT 1: ${said}`, [three]).counts.get(three);
  assert.deepEqual([
    '4', '4 (1 on the left, 3 on the right)', '1, 2, 3, 4', 'one at the left and three behind, 4', 'one by one: 2 and 2. TOTAL: 4', '**4** llamas',
    'four', '1 on the left, 3 on the right', '2 in front and 2 at the back', '3 large ones and 1 small one, 4 in all', '1, 2, 3, 4 → 4', '4: 1 on the left, 3 on the right',
  ].map(many), Array(12).fill(4));
  assert.deepEqual(['none', '0', '1 near the door, 1 on the sofa', '3, one of them behind'].map(many), [0, 0, 2, 3]);
  // The line of a text, as some write it.
  for (const line of [
    'Read 8,7,84,9: FERIA DE LIMA', '1. READ 8,7,84,9: FERIA DE LIMA', 'READ 8,7,84,9 – FERIA DE LIMA', 'READ x=8,y=7,width=84,height=9: FERIA DE LIMA', 'READ: FERIA DE LIMA [8,7,84,9]',
    'READ 0.08,0.07,0.84,0.09: FERIA DE LIMA', 'READ 8,7,84,9: "FERIA DE LIMA" (large red letters at the top)',
  ]) assert.deepEqual(readCopy(line).read.map(({ text, box }) => [text, Object.values(box).map(Math.round)]), [['FERIA DE LIMA', [8, 7, 84, 9]]], line);
});

test('a text is read again by itself, letter by letter, in its place of the picture', async () => {
  const ask = whoSees({ spell: `1: ${dotted('MISTRUA 2027')}` });
  const texts = [{ text: 'Mistura 2027', told: true }];
  const [one] = await readTexts({ ask, picture: await poster(), copy: copied('MISTRUA 2027'), texts });
  assert.deepEqual([one.wrong.map(({ word, read }) => [word, read]), one.box, one.sure], [[['Mistura', 'MISTRUA']], BOX, true]);
  assert.deepEqual(ask.asked.map(({ kind }) => kind), ['spell'], 'the two that did not know it agree');
  const { width, height } = await sharp(picturesIn(ask.asked[0].question)[0]).metadata();
  assert.ok(width / height > 3, 'only that part of it is seen');
  assert.doesNotMatch(ask.asked[0].words, /Mistura/);
});

test('one reading against the others is settled between the two words, and without an answer it is right', async () => {
  const read = async (says, { copy = copied('Mistura 2027'), told = true } = {}) => {
    const ask = whoSees(says);
    const [one] = await readTexts({ ask, picture: await poster(), copy, texts: [{ text: 'Mistura 2027', told }] });
    return [wrongIn([one])[0], one?.sure ?? null, ask.asked.map(({ kind }) => kind).join(' ')];
  };
  const spell = `1: ${dotted('Mistrua 2027')}`;
  // «A» is what was read and «B», what it had to say.
  assert.deepEqual(await read({ spell, which: '1: A' }), [['Mistura→Mistrua'], true, 'spell which']);
  assert.deepEqual(await read({ spell, which: '1. B' }), [null, null, 'spell which']);
  assert.deepEqual(await read({ spell, which: '1: NONE' }), [null, null, 'spell which']);
  assert.deepEqual(await read({ spell }), [null, null, 'spell which']);
  // Spelt right, against who copied all of it and who knew what it had to say.
  const right = `1: ${dotted('Mistura 2027')}`;
  assert.deepEqual(await read({ spell: right, which: '1: A' }, { copy: copied('Mistrua 2027'), told: false }), [['Mistura→Mistrua'], true, 'spell which']);
  assert.deepEqual(await read({ spell: right, which: '1: B' }, { copy: copied('Mistrua 2027'), told: false }), [null, null, 'spell which']);
  assert.deepEqual(await read({ spell: right }, { copy: copied('Mistrua 2027') }), [null, null, 'spell']);
  // A detail that cut the text says nothing against it.
  assert.deepEqual(await read({ spell: `1: ${dotted('2027')}` }), [null, null, 'spell']);
});

test('another sign before the same number is asked for by itself: «S/» is not known everywhere', async () => {
  const price = async (which) => {
    const ask = whoSees({ spell: `1: ${dotted('CEVICHE $ 25')}`, which });
    const [one] = await readTexts({ ask, picture: await poster(), copy: copied('CEVICHE $ 25'), texts: [{ text: 'Ceviche S/ 25', told: true }] });
    return [wrongIn([one])[0], ask.asked.map(({ kind }) => kind).join(' ')];
  };
  // Both readings said «$», and somebody is asked which of the two it is.
  assert.deepEqual(await price('1: B'), [null, 'spell which']);
  for (const which of ['1: A', null]) assert.deepEqual(await price(which), [['S/ 25→$ 25'], 'spell which']); // eslint-disable-line no-await-in-loop
});

test('the text that had to change is told as it is there, and not with the price of another dish', () => {
  const lines = (...all) => ({ read: all.map((text, index) => ({ text, box: { x: 10, y: 10 + index * 20, width: 60, height: 10 } })) });
  const menu = lines('CEVICHE S/ 25', 'JALEA S/ 32', 'CHAUFA S/ 25');
  const change = (one, there, theirs = menu, others = []) => {
    const its = changeIn(one, [one.text, ...others], there, theirs);
    return its && [wrongIn([its])[0].join(), its.box?.y ?? null, its.isAsItWas];
  };
  const dish = { text: 'Ceviche S/ 35', was: 'Ceviche S/ 25' };
  assert.deepEqual(change(dish, menu), ['S/ 35→S/ 25', 10, true], 'nobody changed it');
  assert.deepEqual(change(dish, lines('CEVICHE S/ 38', 'JALEA S/ 32', 'CHAUFA S/ 25')), ['S/ 35→S/ 38', 10, false]);
  assert.equal(change(dish, lines('CEVICHE S/ 35', 'JALEA S/ 32', 'CHAUFA S/ 25')), null);
  // Only the price: two dishes had it, and nobody can tell which of the two had to change.
  const price = { text: 'S/ 35', was: 'S/ 25' };
  assert.deepEqual(change(price, menu), ['S/ 35→S/ 25', null, true]);
  assert.equal(change(price, lines('CEVICHE S/ 35', 'JALEA S/ 32', 'CHAUFA S/ 25')), null);
  assert.deepEqual(change(price, lines('CEVICHE S/ 38', 'JALEA S/ 32', 'CHAUFA S/ 25')), ['S/ 35→S/ 38', 10, false], 'nor is it the 32 of the other one, that was there');
  assert.deepEqual(change({ text: 'Doña Rosita', was: 'Yolyta' }, lines('BODEGA YOLYTA'), lines('BODEGA YOLYTA')), ['Doña Rosita→YOLYTA', 10, true]);
  // Nobody could read theirs: what is seen in the result is the only thing that is known.
  assert.deepEqual([change(dish, menu, null), change(dish, lines('CEVICHE S/ 38'), null)], [['S/ 35→S/ 25', 10, true], null]);
});

test('a telephone that nobody typed is the one of their card, whatever the list says', async () => {
  /** `list`: what whoever wrote it copied from the card; `copy`, how somebody reads all of the card, and `spelt`, that line of it. */
  const settled = async (list, { request = 'crea un afiche con los datos de mi tarjeta', copy = ['MARÍA QUISPE', '987 654 321', 'maria.quispe@gmail.com'], spelt = null } = {}) => {
    const ask = whoSees({ copy: copy.map((line, index) => `READ 10,${10 + index * 20},60,12: ${line}`).join('\n'), spell: spelt && `1: ${dotted(spelt)}` });
    const checks = [{ kind: 'must', text: 'a poster' }, { kind: 'words', text: list }];
    const sent = [{ buffer: await poster(), what: 'the card' }];
    const both = await Promise.all([1, 2].map(() => asTheirsSay({ ask, checks, sent, request })));
    assert.ok(both.every((one) => one === checks), 'it is the same list');
    return [checks[1].text, ask.asked.map(({ kind }) => kind).join(' ')];
  };
  // The card is read once, for every format of a design.
  assert.deepEqual(await settled('Reservas 987 654 312', { spelt: '987 654 321' }), ['Reservas 987 654 321', 'copy spell']);
  assert.deepEqual(await settled('maria.quizpe@gmail.com', { spelt: 'maria.quispe@gmail.com' }), ['maria.quispe@gmail.com', 'copy spell']);
  assert.deepEqual(await settled('Reservas 987 654 321'), ['Reservas 987 654 321', 'copy']);
  // Both readings of the card have to agree, and what they typed is what they want.
  for (const spelt of ['987 654 312', null]) assert.deepEqual(await settled('Reservas 987 654 312', { spelt }), ['Reservas 987 654 312', 'copy spell']); // eslint-disable-line no-await-in-loop
  assert.deepEqual(await settled('Reservas 987 654 312', { request: 'un afiche con mi nuevo número, 987654312', spelt: '987 654 321' }), ['Reservas 987 654 312', '']);
  // Another telephone is not a slip, and nothing else is looked for in it.
  assert.deepEqual(await settled('Reservas 912 345 678'), ['Reservas 912 345 678', 'copy']);
  assert.deepEqual(await settled('Gran inauguración, sábado 14'), ['Gran inauguración, sábado 14', '']);
});

test('a text that is not there, and one that only who looked for it could read', async () => {
  const read = async ({ copy, told, box = null, spell = null, closer = true }) => {
    const [one] = await readTexts({ ask: whoSees({ spell }), picture: await poster(), copy, texts: [{ text: 'Gran remate', told, box }], closer });
    return one && [wrongIn([one])[0], one.sure];
  };
  const gone = ['Gran→null', 'remate→null'];
  assert.deepEqual(await read({ copy: copied('Otra cosa'), told: false }), [gone, true]);
  assert.deepEqual(await read({ copy: copied('Otra cosa'), told: null }), [gone, false]);
  assert.equal(await read({ copy: copied('Otra cosa'), told: true }), null, 'small print, or lettering that is drawn');
  assert.equal(await read({ copy: null, told: true }), null);
  assert.deepEqual(await read({ copy: null, told: false }), [[], false], 'nobody copied it');
  assert.equal(await read({ copy: null, told: false, box: BOX, spell: `1: ${dotted('GRAN REMATE')}` }), null);
  assert.deepEqual(await read({ copy: copied('GRAN REMTAE'), told: null, closer: false }), [['remate→REMTAE'], false], 'no time to look closer');
});

test('several texts are cut out and spelt in one question', async () => {
  const ask = whoSees({ spell: `1: ${dotted('GRAN REMATE')}\n2: ${dotted('SOLO HOI')}` });
  const texts = [{ text: 'Gran remate', told: true }, { text: 'Solo hoy', told: true }];
  const picture = await poster();
  const copy = { read: [{ text: 'GRAN REMATE', box: BOX }, { text: 'SOLO HOI', box: { ...BOX, y: 60 } }], counts: new Map() };
  assert.deepEqual(wrongIn(await readTexts({ ask, picture, copy, texts })), [null, ['hoy→HOI']]);
  assert.equal(picturesIn(ask.asked[0].question).length, 2);
});

test('a number that nobody gave is told from the ones of the request', () => {
  const madeUp = (known, ...lines) => numbersNobodyGave(lines.map((text) => ({ text })), known).map(({ text }) => text);
  // One digit is enough for an hour, a day or a price, and another thing with the same number does not give it.
  assert.deepEqual(madeUp('afiche de mi fiesta el 7 de marzo, mesa 4', '7 DE MARZO', '8:00 PM', 'DOMINGO 05 DE ABRIL', 'S/ 5', '7:00 PM', 'PASO 3', '2x1'), ['8:00 PM', 'DOMINGO 05 DE ABRIL', 'S/ 5', '7:00 PM']);
  assert.deepEqual(madeUp('del 14/03, S/ 1897, al 01 445 7788 y 987654321', '14.03.27', 'S/ 1 897.00', '(01) 445-7788', '+51 987 654 321', '14 DE MARZO', '45% DE DESCUENTO'), ['45% DE DESCUENTO']);
  const known = 'afiche de la pollada del 14 de febrero, S/ 25, al 987654321';
  const lines = [`14 DE FEBRERO ${new Date().getFullYear()}`, 'S/ 25.00', 'Cel. 987 654 321', 'Av. Los Olivos 482', 'Tel. (01) 455-7788', 'Mesa 4'].map((text) => ({ text }));
  assert.deepEqual(numbersNobodyGave(lines, known).map(({ text }) => text), ['Av. Los Olivos 482', 'Tel. (01) 455-7788']);
  // A telephone in two lines, or in other groups, and a row with three prices.
  assert.deepEqual(madeUp('reservas al 987654321, entradas de 150, 200 y 50 soles', 'RESERVAS 987 65', '43 21', '150 200 50', '150 200 60'), ['150 200 60']);
  assert.deepEqual(numbersNobodyGave(['5 PM', '6 PM', '7 PM'].map((text) => ({ text })), '', 2).length, 2);
  const hours = (request) => numbersNobodyGave(['5:00 PM', '17:00', '18:30'].map((text) => ({ text })), request).map(({ text }) => text);
  assert.deepEqual([hours('mi fiesta, sábado 5 pm'), hours('mi fiesta, sábado a las 5')], [['18:30'], ['18:30']]);
});
