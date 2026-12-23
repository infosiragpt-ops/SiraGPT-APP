'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTurnCoordinator } = require('../src/services/ai/turn-coordination');

test('a local generator is distinct from a configured but unavailable coordinator', async () => {
  const claim = connect => createTurnCoordinator({ connect }).claim('key', 'fingerprint', 'stream');
  assert.deepEqual(await claim(async () => null), { outcome: 'local' });
  assert.deepEqual(await claim(async () => { throw Error('unreachable'); }), { outcome: 'unavailable' });
  assert.deepEqual(await claim(async () => ({ eval: async () => undefined })), { outcome: 'unavailable' });
  assert.deepEqual(await claim(async () => ({ eval: async () => { throw Error('lost reply'); } })), { outcome: 'unavailable' });
});

test('no early release or second seal can allow a delayed acknowledgement to dispatch', async () => {
  const sent = Promise.withResolvers();
  let calls = 0;
  const { claim } = createTurnCoordinator({ connect: async () => ({
    eval() {
      calls++;
      return calls === 1 ? 'acquired' : calls === 2 ? sent.promise : 1;
    },
  }) });
  const run = await claim('scope', 'request', 'stream');
  const pending = run.seal();
  assert.equal(await run.seal(), false);
  await Promise.all([run.close(), run.close()]);
  sent.resolve(1);
  assert.equal(await pending, false);
  assert.equal(calls, 3);
});
