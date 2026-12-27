'use strict';

// A message of thousands of repeated words or signs over the whole turn of
// /api/ai/generate. All of it is read on the thread that serves everyone: one of
// 80,000 characters («a a a a…») stopped the server for fifty seconds.
// In a file of its own: the helper owns the environment of the process.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

const LONG = 40_000;
const REPEATED = ['a.', 'a ', 'a\n', 'de ', 'no ', 'la imagen ', '“', '`', '[', '#'];
const MOST = 5_000; // milliseconds of the processor, not of the clock: it takes less than one thousand

test('a repetitive message takes the server no longer than any other of its length', async () => {
  const h = await generateHttpApp();
  const slow = [];
  try {
    for (const [index, unit] of REPEATED.entries()) {
      const prompt = `explica esto: a${unit.repeat(Math.ceil(LONG / unit.length)).slice(0, LONG)}fin, ¿qué te parece?`;
      const from = process.cpuUsage();
      const response = await h.generate(turn(`repetitive-${index}`, { prompt, webSearchMode: 'auto' }), undefined, AbortSignal.timeout(120_000));
      assert.equal(response.status, 200, unit);
      assert.match(await response.text(), /\[DONE\]/, unit);
      const { user, system } = process.cpuUsage(from);
      if ((user + system) / 1000 > MOST) slow.push([unit, Math.round((user + system) / 1000)]);
    }
  } finally {
    await h.close();
  }
  assert.deepEqual(slow, []);
});
