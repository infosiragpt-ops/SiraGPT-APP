'use strict';

/**
 * The harness of the pictures, measured. Nobody real is asked: who sees and who paints are wrong as often as each
 * test says (helpers/picture-studio.js), and what is judged is what the harness does with that. The rates are made up;
 * scripts/run-picture-eval.js measures a real model with the same bank.
 */
process.env.NODE_ENV = 'test';
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
// Whoever answers here does not look at the pixels: nothing has to be measured, cut out nor made smaller.
require('../src/services/media/picture-measures').measurePicture = async () => ({ blank: false, facts: [] });
require('../src/services/media/picture-material').takeFrom = async ({ buffer }) => ({ buffer, mimeType: 'image/png' });
require('../src/services/media/picture-instruction').smallCopy = async () => ({ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } });
const { loadBank, runEval, isEnough } = require('../scripts/run-picture-eval');
const { readChecks } = require('../src/services/media/picture-checks');
const { paintUntilRight, whatIsLeft, _inARow } = require('../src/services/media/picture-harness');
const { dice, whoReads, studio } = require('./helpers/picture-studio');

before(() => { for (const method of ['log', 'warn']) mock.method(console, method, () => {}); });
after(() => mock.restoreAll());

const LISTS = loadBank().map(({ list, request }) => ({ request, checks: readChecks(list.join('\n')) }));

/** What there really is in a picture of the bank. */
function truthOf(one, version, { items }) {
  const checks = readChecks(one.list.join('\n'));
  const wrong = new Set(typeof version.fails === 'number' ? [version.fails - 1] : []);
  const written = items.filter(({ text }) => text).map(({ text, in: [x, , width] }) => (x + width > 100 ? text.slice(0, -6) : text));
  const texts = new Map();
  checks.forEach((check, index) => {
    if (check.kind !== 'words') return;
    // The ones that are not another one of the list are what is there of this one.
    const own = written.find((text) => text === check.text) ?? (wrong.has(index) ? written.find((text) => !checks.some((other) => other.text === text)) : null) ?? null;
    texts.set(index, own);
  });
  const counts = new Map(checks.flatMap((check, index) => (check.kind === 'count' ? [[index, items.filter(({ what }) => what === check.what).reduce((all, { count = 1 }) => all + count, 0)]] : [])));
  return { checks, wrong, texts, counts, also: written.filter((text) => ![...texts.values()].includes(text)) };
}

test('whoever sees well finds every defect of the bank, and none in the pictures that are right', async () => {
  let shown;
  const result = await runEval({ ask: whoReads(() => shown), given: true, onPicture: (...picture) => { shown = truthOf(...picture); } });
  assert.deepEqual(result.pictures.filter(({ defect, faults }) => Boolean(defect) !== faults.length > 0), []);
  assert.deepEqual([result.found, result.alarms, result.unseen, result.pictures.length], [result.defects, 0, 0, result.defects + result.right]);
  assert.ok(result.defects >= 20 && Object.keys(result.by).length >= 10, 'of many kinds');
  // What is told is what is wrong, seen twice, and not something else of the same picture.
  for (const { defect, faults } of result.pictures.filter((one) => one.defect)) assert.ok(faults.length === 1 && faults[0].sure, `${defect}: ${JSON.stringify(faults)}`);
  // One that never answers finds nothing wrong in the right ones either.
  const nobody = await runEval({ ask: async () => null, bank: loadBank().slice(0, 3), given: true });
  assert.deepEqual([isEnough(result, 0.8), nobody.found, nobody.alarms, isEnough(nobody, 0.8)], [true, 0, 0, false]);
});

const AT_ONCE = 16;
/**
 * Many requests, painted until they are right.
 * @returns {Promise<{ first: number, right: number, worse: number, paintings: number, most: number, told: number, untold: number, slandered: number }>}
 *   for each request: whether the first painting was right, and the one that was delivered; whether it was worse than the first; how many
 *   there were. `told`, `untold`: it was wrong, and the person was told or not. `slandered`: it was right, and they were told that it was not.
 */
async function deliver({ rates, eyes = {}, many = 600, seed = 1, together = AT_ONCE, rests = false, blind = false }) {
  const sum = { first: 0, right: 0, worse: 0, paintings: 0, told: 0, untold: 0, slandered: 0 };
  let most = 0;
  Object.assign(_inARow, { inVain: 0, restUntil: 0 });
  const one = async (index) => {
    if (!rests) Object.assign(_inARow, { inVain: 0, restUntil: 0 });
    const { request, checks } = LISTS[index % LISTS.length];
    const its = studio({ checks, rates, eyes, random: dice(1000 * seed + index) });
    let first;
    const result = await paintUntilRight({
      paint: async (words, again) => { const picture = await its.paint(words, again); first ??= its.stateOf(picture).wrong.size; return picture; },
      repair: its.repair, instruction: request, request, ask: blind ? null : its.ask, checks, timeLeft: () => 300_000, most: 3,
    });
    const wrong = its.stateOf(result).wrong.size;
    const { said } = whatIsLeft([result], request);
    const paintings = its.paintings();
    most = Math.max(most, paintings);
    for (const [name, value] of Object.entries({ first: !first, right: !wrong, worse: wrong > first, paintings, told: wrong && said, untold: wrong && !said, slandered: !wrong && said })) sum[name] += typeof value === 'number' ? value : Number(Boolean(value));
  };
  let next = 0;
  await Promise.all(Array.from({ length: together }, async () => { while (next < many) { next += 1; await one(next - 1); } }));
  return { ...Object.fromEntries(Object.entries(sum).map(([name, value]) => [name, value / many])), most };
}
const USUAL = { words: 0.25, count: 0.3, must: 0.12, never: 0.05 };
const GOOD_EYES = { misses: 0.1, alarms: 0.04 };
const FEW_MISTAKES = { words: 0.03, count: 0.03, must: 0.02, never: 0 };

test('most of what comes out wrong is right when it is delivered, for about half a painting more', async () => {
  for (const seed of [1, 2, 3]) {
    const { first, right, worse, paintings, most, untold, slandered } = await deliver({ rates: USUAL, eyes: GOOD_EYES, seed });
    assert.ok(right > 0.87 && right - first > 0.27, `${first} → ${right}`);
    assert.ok(paintings < 1.65 && most <= 3, `${paintings} paintings`);
    assert.ok(worse < 0.01, `${worse} are worse than the first one`);
    // What is still wrong is told; it is not said of one that is right.
    assert.ok(untold < 0.09 && slandered < 0.01, `${untold} untold, ${slandered} slandered`);
  }
});

test('with somebody who sees well, nothing wrong is delivered in silence', async () => {
  const { right, worse, told, untold, slandered } = await deliver({ rates: USUAL });
  assert.deepEqual([worse, untold, slandered], [0, 0, 0]);
  assert.ok(right > 0.92 && right + told > 0.999, `${right} right`);
});

test('somebody who sees badly does no harm: neither who lets things go nor who is alarmed by what is right', async () => {
  const careless = await deliver({ rates: USUAL, eyes: { misses: 0.6, alarms: 0.02 } });
  assert.ok(careless.right > careless.first && careless.worse < 0.01 && careless.paintings < 1.35, JSON.stringify(careless));
  // Twice, and by itself, before a painting is paid for.
  const alarmed = await deliver({ rates: FEW_MISTAKES, eyes: { misses: 0.1, alarms: 0.25 } });
  assert.ok(alarmed.right > alarmed.first && alarmed.paintings < 1.45 && alarmed.slandered < 0.06, JSON.stringify(alarmed));
});

test('nobody pays without end for somebody who never finds anything right, nor for more than one without anybody who sees', async () => {
  const many = 80;
  const never = await deliver({ rates: { words: 0, count: 0, must: 0, never: 0 }, eyes: { alarms: 1 }, many, rests: true, together: 1 });
  assert.ok(never.right === 1 && Math.round(never.paintings * many) <= many + 10, `${never.paintings * many} paintings for ${many}`);
  const blind = await deliver({ rates: USUAL, blind: true });
  assert.deepEqual([blind.paintings, blind.right], [1, blind.first]);
});
