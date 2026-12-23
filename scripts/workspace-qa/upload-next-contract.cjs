'use strict';

// Offline transport contract, not a Next app or browser test. Run from the
// repo root with --require ./scripts/workspace-qa/loopback.cjs --test.
// Exercise the installed Next body clones and HTTP proxy with the actual
// middleware, matcher and rewrite. Never connect to the configured backend.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const ts = require('typescript');
const { getCloneableBody } = require('next/dist/server/body-streams');
const { proxyRequest } = require('next/dist/server/lib/router-utils/proxy-request');
const { defaultConfig } = require('next/dist/server/config-shared');
const { NextRequest } = require('next/server');
const { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig, getRewrittenUrl } =
  require('next/experimental/testing/server');
const request = require('./private-store.cjs').load('supertest');

function readSourceModules() {
  const previous = require.extensions['.ts'];
  try {
    // Do not depend on a built .next or stale .test-dist. All imports are
    // local and only this test process sees the temporary loader.
    require.extensions['.ts'] = (mod, filename) => {
      const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
      });
      mod._compile(outputText, filename);
    };
    return {
      edge: require('../../middleware.ts'),
      api: require('../../lib/api-base-url.ts').getNormalizedApiBaseUrl('/api'),
      ...require('../../lib/composer/upload-batching.ts'),
      ...require('../../lib/composer/chunked-upload.ts'),
    };
  } finally {
    if (previous) require.extensions['.ts'] = previous;
    else delete require.extensions['.ts'];
  }
}

const { edge, api, buildComposerUploadChunks, COMPOSER_UPLOAD_BATCH_LIMITS, shouldUseChunkedUpload, planChunks } =
  readSourceModules();
const MiB = 1024 ** 2;
const key = 'upload-00000000-0000-4000-8000-000000000000-1';
const upload = api + '/files/upload';
const chunked = upload + '/chunked/' + 'b'.repeat(32);
const receipt = upload + '/receipt?chatId=example-chat';
const pdf = (name, mib) => ({ name, size: mib * MiB, type: 'application/pdf' });
const medium = [pdf('uno.pdf', 4), pdf('dos.pdf', 4), pdf('tres.pdf', 3)];

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server;
}

async function setup(t) {
  const { default: config } = await import('../../next.config.mjs');
  const { middlewareClientMaxBodySize: limit, proxyTimeout } = { ...defaultConfig.experimental, ...config.experimental };
  assert.equal(api, '/api');
  // Each test makes one request at a time. On an intentionally oversized
  // control, finish our receiver once the clone ended and all forwarded bytes
  // arrived. The synthetic 422 only keeps the test from waiting for a timeout.
  let current;
  const receiver = await listen(t, (req, res) => {
    const state = current;
    const observed = {
      method: req.method, url: req.url, declared: Number(req.headers['content-length'] || 0),
      received: 0, ended: false, keyMatches: req.headers['idempotency-key'] === key,
    };
    function finish(status) {
      if (res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify(observed));
    }
    function check() {
      if (state?.closed && observed.received === state.forwarded && observed.received < observed.declared) finish(422);
    }
    if (state) state.check = check;
    req.on('data', chunk => { observed.received += chunk.length; check(); });
    req.on('end', () => { observed.ended = true; finish(200); });
    req.on('error', () => { if (!res.writableEnded) finish(500); });
  });
  const proxy = await listen(t, async (req, res) => {
    const state = { forwarded: 0, closed: false };
    current = state;
    try {
      const url = new URL(req.url, 'http://127.0.0.1:3000').href;
      const options = { url, nextConfig: config, headers: req.headers };
      assert.ok(unstable_doesMiddlewareMatch({ ...options, config: edge.config }));
      const body = getCloneableBody(req, limit);
      const init = { method: req.method, headers: req.headers };
      if (req.method !== 'GET') Object.assign(init, { body: Readable.toWeb(body.cloneBodyStream()), duplex: 'half' });
      const response = await edge.middleware(new NextRequest(url, init));
      assert.equal(response.headers.get('x-middleware-next'), '1');
      assert.match(response.headers.get('access-control-allow-headers'), /Idempotency-Key/i);
      await body.finalize();
      const routed = new URL(getRewrittenUrl(await unstable_getResponseFromNextConfig(options)));
      assert.equal(routed.hostname, '127.0.0.1');
      assert.equal(routed.pathname + routed.search, req.url);
      const target = {
        protocol: 'http:', hostname: '127.0.0.1', port: String(receiver.address().port),
        pathname: routed.pathname, query: Object.fromEntries(routed.searchParams),
      };
      const clone = body.cloneBodyStream();
      const pending = proxyRequest(req, res, target, undefined, clone, proxyTimeout);
      clone.on('data', chunk => { state.forwarded += chunk.length; });
      clone.once('end', () => { state.closed = true; state.check?.(); });
      await pending;
    } catch (error) {
      state.error = error;
      if (!res.headersSent) { res.writeHead(500); res.end(); }
    }
  });
  async function observe(server, operation, method, url) {
    current = undefined;
    const result = await operation(server).timeout({ deadline: 12000 });
    if (current?.error) throw current.error;
    const data = result.body;
    assert.equal(result.status, data.ended ? 200 : 422);
    assert.equal(data.method, method);
    assert.equal(data.url, url);
    if (method !== 'PUT') assert.equal(data.keyMatches, true);
    if (server === proxy) assert.equal(current.forwarded, data.received);
    t.diagnostic(JSON.stringify({ via: server === proxy ? 'Next helpers' : 'direct', ...data }));
    return data;
  }
  return { receiver, proxy, observe, limit };
}

const multipart = files => server => {
  const req = request(server).post(upload).set('Idempotency-Key', key);
  for (const file of files) req.attach('files', Buffer.alloc(file.size), { filename: file.name, contentType: file.type });
  return req.field('asyncProcessing', '1').field('uploadReceipt', '1').field('chatId', 'example-chat');
};
const piece = (url, bytes) => server => request(server).put(url).type('application/octet-stream').send(Buffer.alloc(bytes));

function complete(data) {
  assert.equal(data.received, data.declared, 'receiver must see every byte announced to the proxy');
  assert.equal(data.ended, true, 'receiver must see the HTTP message end');
}

test('legacy 11 MiB multipart and 16 MiB index expose the clone ceiling at an HTTP receiver', async t => {
  const { receiver, proxy, observe, limit } = await setup(t);
  t.diagnostic(JSON.stringify({ next: require('next/package.json').version, limit }));
  const put = chunked + '/0';
  for (const [send, method, url] of [[multipart(medium), 'POST', upload], [piece(put, 16 * MiB), 'PUT', put]]) {
    const control = await observe(receiver, send, method, url);
    complete(control);
    assert.ok(control.declared > limit);
    const clipped = await observe(proxy, send, method, url);
    assert.equal(clipped.declared, control.declared);
    assert.equal(clipped.ended, false);
    assert.ok(clipped.received > 0 && clipped.received <= limit);
  }
});

test('current composer batches, chunk plans, receipt and legacy subparts arrive complete', async t => {
  const { proxy, observe, limit } = await setup(t);
  const get = server => request(server).get(receipt).set('Idempotency-Key', key);
  complete(await observe(proxy, get, 'GET', receipt));
  const files = [...medium, pdf('grande.pdf', 11), { name: 'clase.mp3', type: 'audio/mpeg', size: 16 * MiB }];
  const plan = buildComposerUploadChunks(files, files.map((_, i) => i), {
    ...COMPOSER_UPLOAD_BATCH_LIMITS, isolate: shouldUseChunkedUpload,
  });
  assert.deepEqual(plan.flatMap(batch => batch.files), files);
  assert.deepEqual(plan.flatMap(batch => batch.temps), [0, 1, 2, 3, 4]);
  for (const batch of plan) {
    if (!batch.isolated) {
      const data = await observe(proxy, multipart(batch.files), 'POST', upload);
      complete(data);
      assert.ok(data.declared > batch.files.reduce((bytes, file) => bytes + file.size, 0));
      assert.ok(data.declared <= limit);
      continue;
    }
    assert.equal(batch.files.length, 1);
    const parts = planChunks(batch.files[0].size);
    assert.equal(parts.reduce((bytes, entry) => bytes + entry.bytes, 0), batch.files[0].size);
    for (const entry of parts) {
      const url = chunked + '/' + entry.index;
      const data = await observe(proxy, piece(url, entry.bytes), 'PUT', url);
      complete(data);
      assert.equal(data.received, entry.bytes);
    }
  }
  const url = chunked + '/0?part=1';
  complete(await observe(proxy, piece(url, 8 * MiB), 'PUT', url));
});
