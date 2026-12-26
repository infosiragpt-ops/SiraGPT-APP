'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWaitTimes } = require('../src/services/wait-times');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-times-'));
after(() => fs.rmSync(folder, { recursive: true, force: true }));

test('a job is told by the last ones like it, from the closest to the widest', () => {
  const times = createWaitTimes();
  assert.equal(times.expected(['image', 'new', 'gpt-image-2']), 35_000, 'what is usual, before any was measured');
  assert.equal(times.expected(['image', 'edit', 'gpt-image-2']), 45_000);
  assert.equal(times.expected(['never-seen']), 45_000);
  for (const seconds of [20, 22, 24, 60]) times.measured(['image', 'new', 'gpt-image-2'], seconds * 1000);
  // Three of every four end before what is said; a slow one does not decide.
  assert.equal(times.expected(['image', 'new', 'gpt-image-2']), 24_000);
  assert.equal(times.expected(['image', 'new', 'another-model']), 24_000, 'the wider name answers for one that is new');
  assert.equal(times.expected(['image', 'edit', 'gpt-image-2']), 24_000);
  for (const seconds of [50, 51, 52]) times.measured(['image', 'edit', 'gpt-image-2'], seconds * 1000);
  assert.equal(times.expected(['image', 'edit', 'gpt-image-2']), 52_000);
  assert.equal(times.expected(['image', 'new', 'gpt-image-2']), 24_000, 'one does not change the other');
  // It follows the provider when it gets faster.
  for (let i = 0; i < 20; i += 1) times.measured(['image', 'new', 'gpt-image-2'], 10_000);
  assert.equal(times.expected(['image', 'new', 'gpt-image-2']), 10_000);
});

test('twelve pictures teach what one takes, and one what twelve take', () => {
  const times = createWaitTimes();
  for (let i = 0; i < 3; i += 1) times.measured(['image', 'new'], 90_000, 3);
  assert.equal(times.expected(['image', 'new']), 30_000);
  assert.equal(times.expected(['image', 'new'], 4), 120_000);
});

test('a restart remembers, and a file cut in half only makes it learn again', async () => {
  const file = path.join(folder, 'uploads', '.wait-times.json');
  const times = createWaitTimes({ file });
  for (let i = 0; i < 3; i += 1) times.measured(['video', 'clip'], 95_000);
  await times.saved();
  assert.equal(createWaitTimes({ file }).expected(['video', 'clip']), 95_000);
  fs.writeFileSync(file, '{"video":[95');
  const again = createWaitTimes({ file });
  assert.equal(again.expected(['video', 'clip']), 120_000);
  again.measured(['video', 'clip'], 80_000);
  await again.saved();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { video: [80_000], 'video/clip': [80_000] });
});

test('it keeps the names in use and forgets the oldest', () => {
  const times = createWaitTimes();
  for (let i = 0; i < 3; i += 1) times.measured(['old'], 5_000);
  for (let i = 0; i < 400; i += 1) times.measured([`name-${i}`], 1_000);
  assert.equal(times.expected(['old']), 45_000);
});
