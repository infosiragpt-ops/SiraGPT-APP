'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough, Readable } = require('node:stream');
const { once } = require('node:events');
const { wordHttpApp } = require('./helpers/word-http-app');
const { word, digest } = require('./helpers/synthetic-word');
const { MAX_BYTES } = require('../src/services/document-pipeline/original-file');

test('read a private original for a browser copy over loopback', { timeout: 60000 }, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  // Unrelated post-upload preview and indexing work must not outlive the
  // in-memory store or start an Office process in this HTTP read test.
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  t.mock.method(require('../src/services/document-intelligence'), 'analyzeFile', async () => null);
  const input = word();
  const checksum = digest(input);
  const id = await h.upload(input, 'Base.docx');
  const files = h.filesDb.files;
  const initial = files.get(id);
  const route = '/api/files/' + id + '/original';
  const read = init => h.api(route, init);

  await t.test('returns the exact package rather than extraction or a rendered preview', async () => {
    const res = await read();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.equal(res.headers.get('content-disposition'), 'attachment; filename="Base.docx"');
    assert.equal(res.headers.get('content-length'), String(input.length));
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(digest(Buffer.from(await res.arrayBuffer())), checksum);
    assert.equal(digest(fs.readFileSync(initial.path)), checksum);
    assert.deepEqual(h.counts, { engine: 0, usage: 0, quota: 0 });
    assert.equal(h.filesDb.versions.length, 0);
  });

  await t.test('rejects missing authentication, range reads, deleted, unknown and unowned records', async () => {
    assert.equal((await read({ headers: { authorization: '' } })).status, 401);
    assert.equal((await read({ headers: { range: 'bytes=0-20' } })).status, 416);
    assert.equal((await h.api('/api/files/temp-pending/original')).status, 400);
    assert.equal((await h.api('/api/files/' + id + '%2fextra/original')).status, 400);
    assert.equal((await h.api('/api/files/absent/original')).status, 404);
    for (const patch of [{ userId: 'other' }, { deletedAt: new Date() }]) {
      files.set(id, { ...initial, ...patch });
      const res = await read();
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { error: 'Document unavailable' });
    }
    files.set(id, initial);
  });

  await t.test('rejects stale sizes, a swapped path, a symlink and an unavailable object', async () => {
    for (const [patch, status] of [
      [{ size: 0 }, 409], [{ size: input.length + 1 }, 409], [{ size: MAX_BYTES + 1 }, 413],
      [{ path: path.join(h.root, 'other', initial.filename) }, 409],
      [{ path: 'r2:uploads/other/' + initial.filename }, 409],
      [{ filename: '../' + initial.filename }, 409],
    ]) {
      files.set(id, { ...initial, ...patch });
      const response = await read();
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { error: 'Document unavailable' });
    }
    const link = path.join(path.dirname(initial.path), 'alias.docx');
    fs.symlinkSync(initial.path, link);
    files.set(id, { ...initial, filename: path.basename(link), path: link });
    assert.equal((await read()).status, 503);
    fs.unlinkSync(link);
    assert.equal((await read()).status, 503);
    files.set(id, initial);
  });

  await t.test('checks the owner namespace and exact length even with a simulated remote stream', async tt => {
    const storage = require('../src/services/object-storage');
    const remote = storage.refFromKey(storage.uploadKey(initial.userId, initial.filename));
    let current, calls = 0;
    tt.mock.method(storage, 'readStream', async ref => {
      assert.equal(ref, remote);
      calls++;
      return current;
    });
    files.set(id, { ...initial, path: storage.refFromKey('uploads/other/' + initial.filename) });
    assert.equal((await read()).status, 409);
    assert.equal(calls, 0);
    files.set(id, { ...initial, path: remote });
    current = { stream: Readable.from([input]), contentLength: input.length + 1 };
    assert.equal((await read()).status, 409);
    assert.equal(current.stream.destroyed, true);
    for (const chunks of [[input.subarray(0, 8)], [input, Buffer.from([1])], [input.subarray(0, 1), input]]) {
      current = { stream: Readable.from(chunks), contentLength: input.length };
      // Withhold the last chunk. A broken source may close the HTTP
      // connection early, but must never return a successful full copy.
      let complete = false;
      try {
        const res = await read();
        if (res.ok) { await res.arrayBuffer(); complete = true; }
      } catch (error) { assert.match(error.message, /fetch failed|terminated/); }
      assert.equal(complete, false);
      assert.equal(current.stream.destroyed, true);
    }
    current = { stream: Readable.from([input.subarray(0, 42), input.subarray(42)]) };
    assert.equal(digest(Buffer.from(await (await read()).arrayBuffer())), checksum);
    await tt.test('releases a stalled source on disconnect', { timeout: 6000 }, async () => {
      const signal = new AbortController();
      const stream = new PassThrough();
      current = { stream };
      const stopped = once(stream, 'close').catch(() => []);
      stream.write(input.subarray(0, 12));
      const response = await read({ signal: signal.signal });
      assert.equal(response.status, 200);
      signal.abort();
      await stopped;
      assert.equal(stream.destroyed, true);
    });
    files.set(id, initial);
  });
  await t.test('only a confirmed POST reads and converts a live legacy source for the authenticated owner', async tt => {
    const legacy = require('../src/services/legacy-format-converter');
    const source = Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(504, 2)]);
    const record = { ...initial, filename: 'base.doc', path: path.join(path.dirname(initial.path), 'base.doc'),
      originalName: 'Notas.DOC', size: source.length };
    const reset = () => {
      fs.writeFileSync(record.path, source);
      files.set(id, record);
    };
    const post = (headers, signal) => h.api('/api/files/' + id + '/editable-copy',
      { method: 'POST', headers: { 'x-sira-office-copy': 'doc', ...headers }, signal });
    let entered, done;
    const mock = tt.mock.method(legacy, 'convertLegacyOffice', async (bytes, ext, { signal }) => {
      assert.deepEqual(bytes, source);
      assert.equal(ext, 'doc');
      if (entered) {
        entered.resolve(signal);
        await done.promise;
      }
      return input;
    });
    assert.equal((await post()).status, 415);
    reset();
    assert.equal((await post({ authorization: '' })).status, 401);
    assert.equal((await post({ 'x-sira-office-copy': 'ppt' })).status, 415);
    assert.equal((await post({ 'x-sira-office-copy': '' })).status, 400);
    assert.equal((await post({ range: 'bytes=0-5' })).status, 416);
    for (const patch of [{ userId: 'other' }, { deletedAt: new Date() }]) {
      files.set(id, { ...record, ...patch });
      assert.equal((await post()).status, 404);
    }
    reset();
    assert.deepEqual(Buffer.from(await (await read()).arrayBuffer()), source);
    assert.equal(mock.mock.callCount(), 0);
    const result = await post();
    assert.equal(result.status, 200);
    assert.match(result.headers.get('content-type'), /wordprocessingml/);
    assert.match(result.headers.get('content-disposition'), /Notas\.docx/);
    assert.match(result.headers.get('cache-control'), /no-store/);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), input);
    assert.equal(mock.mock.callCount(), 1);
    assert.equal(h.filesDb.versions.length, 0);
    for (const [modify, status] of [
      [() => files.delete(id), 404],
      [() => files.set(id, { ...record, userId: 'other' }), 404],
      [() => files.set(id, { ...record, originalName: 'Otro.doc' }), 409],
      [() => fs.writeFileSync(record.path, Buffer.alloc(record.size, 8)), 409],
    ]) {
      reset();
      entered = Promise.withResolvers();
      done = Promise.withResolvers();
      const pending = post();
      await entered.promise;
      assert.equal((await post()).status, 429);
      modify();
      done.resolve();
      const response = await pending;
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { error: 'Document unavailable' });
    }
    assert.equal(mock.mock.callCount(), 5);
    reset();
    const client = new AbortController();
    entered = Promise.withResolvers();
    done = Promise.withResolvers();
    const pending = post({}, client.signal);
    const owner = await entered.promise;
    const aborted = once(owner, 'abort');
    client.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await aborted;
    done.resolve();
    assert.deepEqual(fs.readFileSync(record.path), source);
    files.set(id, initial);
  });
  assert.equal(digest(fs.readFileSync(initial.path)), checksum);
});
