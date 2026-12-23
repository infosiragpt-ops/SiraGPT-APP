'use strict';

const { test } = require('node:test');
const { once } = require('node:events');
const http = require('node:http');
const assert = require('node:assert/strict');
const express = require('express');
const gzip = require('node:zlib');
const { responseCompression } = require('../src/middleware/response-compression');
const { composeCompression } = require('../src/middleware/compose-middleware');
const { setSseHeaders } = require('../src/utils/sse-headers');

const first = 'data: {"step":"leyendo"}\n\n';
const final = 'data: [DONE]\n\n';

async function endpoint(t, setup, handler, options = {}) {
  const app = express();
  setup(app);
  app.get('/private', handler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const request = http.get({
    host: '127.0.0.1', port: server.address().port, path: '/private',
    headers: { Accept: '*/*', 'Accept-Encoding': 'gzip', ...options },
  });
  request.setTimeout(4000, () => request.destroy(new Error('First event never reached the reader')));
  const [response] = await once(request, 'response');
  return response;
}

for (const [name, setup, headers] of [
  ['plain type', app => app.use(responseCompression()), res => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
  }],
  ['coding terminal writeHead', app => app.use(responseCompression()), res => res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  })],
  ['mixed case with custom filter', app => composeCompression(app, { compressionOpts: { filter: () => true, threshold: 0 } }),
    res => res.type('Text/Event-Stream; Charset=UTF-8')],
  ['shared event writer without a compressor', () => {}, setSseHeaders],
]) {
  test('first step is readable before the server may finish: ' + name, { timeout: 8000 }, async t => {
    let finish;
    const response = await endpoint(t, setup, (req, res) => {
      headers(res);
      res.flushHeaders();
      res.write(first);
      // The server cannot send the last frame until the reader consumes
      // the first. A compressed preamble alone cannot pass this test.
      finish = () => res.end(final);
    }, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(response.headers['content-encoding'], undefined);
    assert.equal(response.headers['x-accel-buffering'], 'no');
    const cache = response.headers['cache-control'].split(/,\s*/);
    for (const flag of ['private', 'no-store', 'no-transform']) assert.ok(cache.includes(flag), flag);
    let data = '';
    let released = false;
    for await (const chunk of response) {
      data += chunk.toString('utf8');
      if (!released && data.includes('\n\n')) {
        assert.equal(data, first);
        assert.equal(response.complete, false);
        released = true;
        finish();
      }
    }
    assert.equal(data, first + final);
  });
}

test('control: a compressible JSON response retains gzip and its own cache policy', async t => {
  const payload = { key: 'mediciones'.repeat(2000) };
  const response = await endpoint(t, app => app.use(responseCompression()), (req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    res.json(payload);
  });
  assert.equal(response.headers['content-encoding'], 'gzip');
  assert.equal(response.headers['cache-control'], 'public, max-age=60');
  assert.equal(response.headers['x-accel-buffering'], undefined);
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.deepEqual(JSON.parse(gzip.gunzipSync(Buffer.concat(chunks)).toString()), payload);
});

test('MP4 with codecs skips compression even when a custom filter accepts all responses', async t => {
  const response = await endpoint(t, app => app.use(responseCompression({ filter: () => true })), (req, res) => {
    res.setHeader('Content-Type', 'video/mp4; codecs="avc1"');
    res.end(Buffer.alloc(4096, 42));
  });
  assert.equal(response.headers['content-encoding'], undefined);
  assert.equal(response.headers['x-accel-buffering'], undefined);
  response.resume();
  await once(response, 'end');
});

for (const type of ['application/octet-stream', 'application/zip', 'text/csv; charset=utf-8']) {
  test('an exact-size attachment retains its bytes, length and encoding: ' + type, async t => {
    const bytes = Buffer.from('Año,Resultado\n'.repeat(1024));
    const response = await endpoint(t, app => app.use(responseCompression({ filter: () => true })), (_req, res) => {
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Length', bytes.length);
      if (type.startsWith('text/')) res.setHeader('Content-Disposition', 'attachment; filename="report.csv"');
      res.end(bytes);
    });
    assert.equal(response.headers['content-encoding'], undefined);
    assert.equal(response.headers['content-length'], String(bytes.length));
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), bytes);
  });
}
