#!/usr/bin/env node
'use strict';

/**
 * Whether who looks at the pictures sees what is wrong in them (services/media/picture-review.js).
 *
 * The pictures of the bank are drawn here, each one right and then with one thing that is not: a letter, a
 * number, one more of something, a thing that is missing. So what has to be found is known, and nobody
 * pays for a painting. A model that finds fault with the right ones makes the person wait for nothing; one
 * that lets the others go delivers them.
 *
 *   node scripts/run-picture-eval.js [--model=gpt-6-luna] [--json] [--min=0.8]
 *
 * It asks a real model, with the keys of the environment: the one of the chat that is named or, without one, the
 * one that sees for those that do not. With --min it ends in 1 when fewer defects are found, or when more than
 * one right picture in ten is taken for wrong. tests/picture-eval.test.js runs the same bank with nobody real.
 */

const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { writeChecks, readChecks } = require('../src/services/media/picture-checks');
const { lookAtPicture } = require('../src/services/media/picture-review');
const { measurePicture } = require('../src/services/media/picture-measures');

const BANK = path.join(__dirname, '..', 'tests', 'fixtures', 'picture-eval.json');
const SIDE = 1000;
const IN_A_ROW = 5;
const AT_ONCE = 3;
const MOST_ALARMS = 0.1;
// Each one in a square of 100.
const SHAPES = {
  circle: 'M50 2A48 48 0 1 1 49.9 2Z',
  square: 'M4 4H96V96H4Z',
  triangle: 'M50 4 96 96H4Z',
  star: 'M50 2 61 37H98L68 59 79 95 50 73 21 95 32 59 2 37H39Z',
  heart: 'M50 92C-20 44 14 2 50 28 86 2 120 44 50 92Z',
  tree: 'M50 2 88 44H70L94 78H58V98H42V78H6L30 44H12Z',
  house: 'M50 6 96 46H84V96H60V66H40V96H16V46H4Z',
  fish: 'M4 50C24 14 62 18 76 44L98 22V78L76 56C62 82 24 86 4 50Z',
  boat: 'M10 62H90L74 90H26ZM46 10V56H14ZM54 18V56H84Z',
};

const loadBank = (file = BANK) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** What is drawn for a request: as it has to be, or with one of the things that can go wrong. */
function sceneOf({ right, background }, { change = {}, add = [], background: other } = {}) {
  const items = right.map((item, index) => (change[index] === null ? null : { ...item, ...change[index] }));
  return { background: other || background || '#f4efe6', items: [...items.filter(Boolean), ...add] };
}

const escaped = (text) => text.replace(/[&<>]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[sign]));
function drawItem({ text, shape, fill = '#1c1c1c', count = 1, in: box }) {
  const [x, y, width, height] = box.map((value) => (value * SIDE) / 100);
  if (text) {
    const size = Math.min(height * 0.9, width / (0.7 * text.length));
    return `<text x="${x + width / 2}" y="${y + height / 2 + size * 0.35}" font-size="${size}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="700" text-anchor="middle" fill="${fill}">${escaped(text)}</text>`;
  }
  const columns = Math.min(count, IN_A_ROW);
  const rows = Math.ceil(count / columns);
  const cell = Math.min(width / columns, height / rows);
  return Array.from({ length: count }, (_, index) => {
    const [left, top] = [x + (width - cell * columns) / 2 + cell * (index % columns), y + (height - cell * rows) / 2 + cell * Math.floor(index / columns)];
    return `<path transform="translate(${left + cell * 0.08} ${top + cell * 0.08}) scale(${(cell * 0.84) / 100})" fill="${fill}" d="${SHAPES[shape]}"/>`;
  }).join('');
}
const drawScene = ({ background, items }) => sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIDE}" height="${SIDE}"><rect width="${SIDE}" height="${SIDE}" fill="${background}"/>${items.map(drawItem).join('')}</svg>`,
)).png().toBuffer();

/**
 * @param {{ ask: Function, bank?: object[], given?: boolean, onPicture?: (one: object, version: object, scene: object) => void }} run
 *   `ask`: who sees. `given`: the list of each request is the one of the bank and not the one that `ask` writes. `onPicture`: is told of
 *   each picture before it is looked at; then they are looked at one by one
 * @returns {Promise<{ pictures: object[], defects: number, found: number, right: number, alarms: number, unseen: number, by: object }>}
 */
async function runEval({ ask, bank = loadBank(), given = false, onPicture = null }) {
  const jobs = bank.flatMap((one) => [{}, ...one.wrong].map((version) => ({ one, version, scene: sceneOf(one, version) })));
  for (const job of jobs) job.drawn = drawScene(job.scene);
  const pictures = [];
  const lists = new Map();
  const listOf = (one) => {
    if (!lists.has(one)) lists.set(one, given ? readChecks(one.list.join('\n')) : writeChecks({ ask, request: one.request }));
    return lists.get(one);
  };
  const lookAt = async ({ one, version, scene, drawn }, index) => {
    const picture = await drawn;
    onPicture?.(one, version, scene);
    const { seen, faults } = await lookAtPicture({
      ask, request: one.request, result: picture, checks: await listOf(one), instruction: '', measured: (await measurePicture(picture)).facts,
    });
    pictures[index] = { request: one.request, defect: version.defect || null, seen, faults: faults.map(({ kind, wrong, sure }) => ({ kind, wrong, sure })) };
  };
  let next = 0;
  await Promise.all(Array.from({ length: onPicture ? 1 : AT_ONCE }, async () => {
    while (next < jobs.length) { const index = next; next += 1; await lookAt(jobs[index], index); }
  }));
  const seen = pictures.filter((one) => one.seen);
  const wrong = seen.filter(({ defect }) => defect);
  const right = seen.filter(({ defect }) => !defect);
  const by = {};
  for (const { defect, faults } of wrong) {
    by[defect] ??= { found: 0, of: 0 };
    by[defect].of += 1;
    if (faults.length) by[defect].found += 1;
  }
  return {
    pictures, by, defects: wrong.length, found: wrong.filter(({ faults }) => faults.length).length,
    right: right.length, alarms: right.filter(({ faults }) => faults.length).length, unseen: pictures.length - seen.length,
  };
}

/** Whether it finds enough. A defect of a picture that nobody looked at was not found. */
const isEnough = ({ pictures, found, right, alarms }, min) => found >= min * pictures.filter(({ defect }) => defect).length && alarms <= MOST_ALARMS * right;

async function main() {
  const options = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')).map(([name, value = true]) => [name, value]));
  const { pictureReaderOf } = require('../src/services/ai/short-answer');
  const runner = require('../src/services/agents/agent-task-runner');
  // A model that does not see is not replaced here: it would be another one that is measured.
  const runtime = options.model ? runner.resolveAgentRuntimeClient(runner.normalizeAgentRuntimeModel(String(options.model)), { pinned: true }) : null;
  if (runtime && !require('../src/services/ai/vision-runtime').modelSupportsVision(runtime.provider, runtime.model)) throw new Error(`${options.model} does not see pictures`);
  if (runtime && !runtime.client) throw new Error(`there is no key for ${options.model} in the environment`);
  const ask = pictureReaderOf(runtime);
  if (!ask) throw new Error('nobody sees: there is no key of a model that sees pictures in the environment');
  const result = await runEval({ ask });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Found ${result.found} of ${result.defects} defects; ${result.alarms} of ${result.right} right pictures taken for wrong; ${result.unseen} without an answer.`);
    for (const [defect, { found, of }] of Object.entries(result.by)) console.log(`  ${defect}: ${found}/${of}`);
    for (const { request, defect, faults } of result.pictures.filter((one) => one.seen && Boolean(one.defect) !== one.faults.length > 0)) {
      console.log(`  ${defect ? `not found (${defect})` : `false alarm (${faults[0].wrong})`}: ${request}`);
    }
  }
  if (options.min && !isEnough(result, Number(options.min))) process.exitCode = 1;
}

if (require.main === module) main().then(() => process.exit(), (error) => { console.error(error.message); process.exit(2); });

module.exports = { loadBank, sceneOf, drawScene, runEval, isEnough };
