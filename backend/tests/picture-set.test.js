'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LARGEST_SET, readSet, inLanes, inTurns, turnsOf, whatIsMissing } = require('../src/services/media/picture-set');

test('one paragraph is one picture; a list is a set of at most twelve', () => {
  assert.equal(readSet('Photorealistic close-up of a burger. 1. is not a list.'), null);
  assert.equal(readSet('SET: everything in gold'), null);
  const many = readSet(`SET: gold\n${Array.from({ length: 20 }, (_, index) => `${index + 1}. Pieza ${index + 1} | what the picture number ${index + 1} shows`).join('\n')}`);
  assert.equal(many.pieces.length, LARGEST_SET);
  // A name that is a whole sentence is not a name.
  const [{ name, text }] = readSet('OPTIONS\n1. a warm watercolour of a cup of coffee by the window').pieces;
  assert.deepEqual([name, text], ['', 'a warm watercolour of a cup of coffee by the window']);
});

test('a few at a time, in order, and one that fails does not end the others', async () => {
  let working = 0; let most = 0; const started = [];
  const ends = await inLanes([1, 2, 3, 4, 5, 6], async (job) => {
    started.push(job);
    working += 1; most = Math.max(most, working);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    working -= 1;
    if (job === 3) throw new Error('refused');
    return job * 10;
  }, 2);
  assert.deepEqual([most, started], [2, [1, 2, 3, 4, 5, 6]]);
  assert.deepEqual(ends.map(({ value, error }) => value ?? error.message), [10, 20, 'refused', 40, 50, 60]);
});

test('how many turns a set takes: four at once, and one that is painted again after itself', () => {
  const some = (count, more = {}) => Array.from({ length: count }, () => ({ ...more }));
  assert.deepEqual([0, 1, 4, 5].map((count) => turnsOf(some(count))), [0, 1, 1, 2]);
  assert.equal(turnsOf([{ leads: true }, ...some(4)]), 2, 'the others follow the first');
  assert.equal(turnsOf([{ again: 1 }]), 2);
  assert.equal(turnsOf([{ again: 2 }, ...some(3)]), 3);
  assert.equal(turnsOf(some(4, { again: 1 })), 2);
  assert.equal(turnsOf([{ leads: true, again: 1 }, ...some(3)]), 3);
});

test('a busy provider gets each picture once: the ones still to be sent wait for as long as it says', async () => {
  const busy = (message = '429 Too Many Requests') => Object.assign(new Error(message), { status: 429 });
  let clock = 0; const waits = []; const sent = [];
  const inTurn = inTurns({ until: 200_000, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  const draw = (name, error) => inTurn(async () => { sent.push(name); if (error) throw error; return name; });
  assert.equal(await draw('one'), 'one');
  await assert.rejects(draw('two', busy('Rate limit reached. Try again in 35 seconds')), /35 seconds/);
  assert.equal(await draw('three'), 'three');
  await assert.rejects(draw('four', busy()), /429/);
  assert.equal(await draw('five'), 'five');
  await assert.rejects(draw('six', new Error('refused')), /refused/);
  assert.equal(await draw('seven'), 'seven');
  assert.deepEqual([waits, sent], [[35_000, 20_000], ['one', 'two', 'three', 'four', 'five', 'six', 'seven']]);
  // Without time for them, they say it at once.
  clock = 160_000;
  await assert.rejects(draw('eight', busy()), /429/);
  await assert.rejects(draw('nine'), /429/);
  assert.deepEqual([sent.at(-1), waits.length], ['eight', 2]);
});

test('an answer that is not whole says what is missing', () => {
  assert.equal(whatIsMissing({ ready: 12, asked: 12, names: [] }), null);
  assert.equal(whatIsMissing({ ready: 10, asked: 12, names: ['Libra', 'Piscis'] }), 'Salieron 10 de 12: faltan Libra y Piscis. Pídeme las que faltan y las dibujo.');
  assert.equal(whatIsMissing({ ready: 2, asked: 3, names: ['Insignia'] }), 'Salieron 2 de 3: falta Insignia. Pídeme la que falta y la dibujo.');
  assert.equal(whatIsMissing({ ready: 2, asked: 3, names: [''] }), 'Salieron 2 de 3. Pídeme la que falta y la dibujo.');
  assert.equal(whatIsMissing({ ready: 12, asked: 20, names: [] }), 'Van las primeras 12 de 20. Pídeme las que faltan y sigo.');
});
