const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const streamCache = require('../src/services/stream-cache');

beforeEach(async () => { await streamCache._reset(); });

test('stream cache replaces content when a corrected SSE frame arrives', async () => {
  const handle = await streamCache.start('user-1', 'chat-1');
  handle.append('respuesta debil');
  handle.replace('respuesta corregida');
  handle.complete();

  const snapshot = await streamCache.resume('user-1', 'chat-1');
  assert.equal(snapshot.status, 'done');
  assert.equal(snapshot.content, 'respuesta corregida');
});
