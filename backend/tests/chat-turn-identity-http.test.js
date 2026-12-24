'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

// Express, authentication, admission and replay run locally. The model,
// storage and attachments are fixtures. Count provider calls independently.
test('generation, retry and Stop use one lossless, bounded turn identity', async t => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  h.control.reply = async ({ send }) => { send('Hola.'); return 'Hola.'; };
  const greeting = turn('bounds', { prompt: 'Hola', webSearchMode: 'auto' });
  const boundary = '🔵'.repeat(100);
  const invalid = [boundary + 'x', 'k'.repeat(201), '\ud800', 'ab\u0000cd', 'ab\ncd', {}, ['id'], 42, '  '];
  for (const field of ['idempotencyKey', 'streamId']) {
    for (const value of invalid) {
      const response = await h.generate({ ...greeting, [field]: value });
      const result = await response.text();
      assert.equal(response.status, 400, field + ': ' + JSON.stringify(value).slice(0, 28));
      assert.ok(!result.includes('data: '));
      assert.equal(h.generations.length, 0);
      const stop = await h.post('/api/ai/stop-stream', { ...greeting, scope: 'chat', [field]: value });
      assert.equal(stop.status, 400);
      assert.equal((await stop.json()).error, 'invalid_stream_target');
    }
  }
  // The boundary value must survive byte for byte, including the final
  // supplementary character. Leading/trailing whitespace is not part of it.
  const input = { ...greeting, idempotencyKey: ' ' + boundary + ' ', streamId: boundary };
  const first = await h.generate(input);
  assert.equal(first.status, 200);
  const frames = (await first.text()).split('\n');
  assert.ok(frames.includes('data: [DONE]'));
  const cursor = frames.find(line => line.startsWith('id: '))?.slice(4);
  assert.ok(cursor);
  const replay = await h.generate({ ...input, idempotencyKey: boundary }, cursor);
  assert.equal(replay.status, 200);
  assert.match(await replay.text(), /"content":"Hola\."/);
  assert.equal(h.generations.length, 1);
  const stop = await h.post('/api/ai/stop-stream', { ...input, scope: 'chat' });
  assert.equal(stop.status, 200);
  assert.equal((await stop.json()).stopped, false);
  assert.deepEqual(h.unexpected, []);
});

test('document edits only accept keys usable for their GET receipt, including stream fallback', async t => {
  const h = await generateHttpApp();
  t.after(() => h.close());
  for (const key of ['nota dos', 'nota🔵', 'nota\u0000dos', 'nota'.repeat(51), ['id'], 24]) {
    for (const extra of [{ idempotencyKey: key }, { idempotencyKey: undefined, streamId: key }]) {
      const response = await h.edit('Reemplaza X por Y', ['file1'], 'test', extra);
      assert.equal(response.status, 400, JSON.stringify(key).slice(0, 24));
      const failure = await response.json();
      assert.ok(failure.errors?.length);
    }
  }
  assert.equal(h.generations.length, 0);
  assert.deepEqual(h.unexpected, []);
});
