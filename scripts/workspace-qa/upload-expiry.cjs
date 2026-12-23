'use strict';

// Exercise the actual composer and file-backed upload store. Transport,
// localStorage, the clock and File rows are synthetic, with no HTTP or DB.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { File } = require('node:buffer');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const store = require('../../backend/src/services/chunked-upload-store');

function readEngine() {
  // Same isolated TS source loader as upload-next-contract.cjs. The QA
  // harness can run before .test-dist or .next exists.
  const previous = require.extensions['.ts'];
  try {
    require.extensions['.ts'] = (mod, filename) => {
      const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
      });
      mod._compile(outputText, filename);
    };
    return {
      ...require('../../lib/composer/resumable-upload.ts'),
      runUploadQueue: require('../../lib/composer/upload-scheduler.ts').runUploadQueue,
    };
  } finally {
    if (previous) require.extensions['.ts'] = previous;
    else delete require.extensions['.ts'];
  }
}

const engine = readEngine();
const MiB = 1024 * 1024;
const hour = 3600_000;
const content = Buffer.alloc(8 * MiB + 17, 0x37);
content[4 * MiB] = 0x91;
content[8 * MiB] = 0x28;
const selected = () => new File([content], 'informe.csv', { type: 'text/csv', lastModified: 1700000000000 });
const pause = { name: 'ChunkedUploadPausedError' };
const unconfirmed = { name: 'ChunkedUploadUnconfirmedError', needsCopyConfirmation: true, status: 404 };

function fixture(t) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-upload-expiry-'));
  t.after(() => fs.rmSync(userDir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const memory = new Map();
  const storage = {
    getItem: k => memory.get(k) ?? null,
    setItem: (k, v) => memory.set(k, v),
    removeItem: k => memory.delete(k),
  };
  const resumeStore = (client = engine) => client.createLocalResumeStore({ storage: () => storage, now: () => Date.now() });
  const calls = [];
  const rows = new Map();
  const job = uploadId => ({ userDir, uploadId });
  const checkCompleted = async file => rows.get(file.id)?.path === file.path;
  async function finalize(file) {
    const fileId = 'file-' + (rows.size + 1);
    rows.set(fileId, file);
    return { fileId };
  }
  const offline = () => { throw new engine.ChunkedUploadHttpError(0, 'offline'); };
  const transport = ({ failBefore, loseReply, afterCommit, beforeInit, beforePut, beforeStatus } = {}) => ({
    async init(input) {
      calls.push('init');
      if (beforeInit) await beforeInit();
      return store.initChunkedUpload({ userDir, ...input, maxBytes: content.length });
    },
    async putChunk({ uploadId, index, body }) {
      if (beforePut) await beforePut(index);
      if (failBefore === index) return offline();
      await store.writeChunk({ ...job(uploadId), index, buffer: Buffer.from(await body.arrayBuffer()) });
      calls.push('put:' + index);
    },
    async status(uploadId, _signal, proof) {
      if (beforeStatus) await beforeStatus();
      const label = proof ? 'verified-get:' : 'get:';
      try {
        const status = await store.getChunkedUploadStatus({ ...job(uploadId), verification: proof ? { checkCompleted } : undefined });
        calls.push(label + status.state);
        return status;
      } catch (error) {
        calls.push(label + error.status);
        throw new engine.ChunkedUploadHttpError(error.status, error.message, { code: error.code });
      }
    },
    async complete(uploadId, _signal, expectedSha256) {
      const result = await store.completeChunkedUpload({
        ...job(uploadId), finalize, verification: expectedSha256 ? { expectedSha256, checkCompleted } : undefined,
      });
      calls.push((expectedSha256 ? 'verified-' : '') + (result.replayed ? 'replay' : 'complete'));
      // The file and its row have committed before the connection disappears.
      afterCommit?.();
      if (loseReply) return offline();
      return result;
    },
    async abort(uploadId) {
      calls.push('delete');
      await store.abortChunkedUpload(job(uploadId));
    },
  });
  const run = (options = {}) => (options.client || engine).runResumableUpload({
    file: selected(), transport: transport(options), chunkBytes: 4 * MiB, parallel: 1,
    resumeStore: resumeStore(options.client), resumeScope: options.scope || 'synthetic-owner',
    signal: options.signal, createAnotherCopy: options.createAnotherCopy,
    wait: options.wait, timing: { maxPauseMs: options.wait ? 10_000 : 0 },
  });
  function saved() {
    const raw = JSON.parse(memory.get(engine.RESUME_STORAGE_KEY) || '{}');
    const keys = Object.keys(raw);
    assert.equal(keys.length, 1);
    const record = resumeStore().get(keys[0]);
    assert.ok(record, 'there must be a live reference after a pause');
    return { key: keys[0], ...record };
  }
  function checkFile(count = 1) {
    assert.equal(rows.size, count, 'one file per explicit upload');
    assert.equal(fs.readdirSync(userDir).filter(f => f.startsWith('files-')).length, count);
    for (const row of rows.values()) assert.ok(fs.readFileSync(row.path).equals(content));
    assert.ok(!calls.includes('delete'));
  }
  async function sweepCompleted() {
    assert.equal(await store.sweepStaleChunkedUploads(userDir, { now: Date.now() }), 1);
    checkFile();
  }
  async function seedLegacy() {
    const file = selected();
    const session = await store.initChunkedUpload({
      userDir, name: file.name, size: file.size, mimeType: file.type, chunkSize: 16 * MiB, maxBytes: content.length,
    });
    await store.writeChunk({ ...job(session.uploadId), index: 0, buffer: content });
    await store.completeChunkedUpload({ ...job(session.uploadId), finalize });
    resumeStore().set(engine.fingerprintFile(file), {
      uploadId: session.uploadId, size: file.size, chunkSize: session.chunkSize, totalChunks: session.totalChunks, savedAt: Date.now(),
    });
  }
  return { calls, rows, saved, run, checkFile, seedLegacy, sweepCompleted, job, advance: hours => t.mock.timers.tick(hours * hour) };
}

test('an early reattach after a lost completion response replays the verified file exactly once', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ loseReply: true }), pause);
  assert.match(f.saved().key, /^v2:/);
  f.advance(0.75);
  const result = await f.run();
  assert.equal(result.contentVerified, true);
  assert.equal(result.completedFileId, 'file-1');
  assert.deepEqual(f.calls, ['init', 'put:0', 'put:1', 'put:2', 'complete', 'verified-get:completed', 'verified-replay']);
  f.checkFile();
});

for (const legacy of [false, true]) {
  test((legacy ? 'v1 unknown outcome' : 'v2 lost completion response') + ' pauses on a swept receipt, even after another reload', async t => {
    const f = fixture(t);
    if (legacy) await f.seedLegacy();
    else await assert.rejects(f.run({ loseReply: true }), pause);
    const original = f.saved();
    assert.equal(original.key.startsWith('v2:'), !legacy);
    assert.equal(original.closePending, legacy ? undefined : true);
    f.advance(1.5); // The completion receipt lives one hour. The local reference lives 47.
    await f.sweepCompleted();
    for (let attempt = 0; attempt < 2; attempt++) {
      f.calls.length = 0;
      await assert.rejects(f.run(), unconfirmed);
      assert.deepEqual(f.calls, ['verified-get:404'], 'no init, completion attempt or delete after uncertain outcome');
      assert.equal(f.saved().uploadId, original.uploadId);
      f.checkFile();
    }
  });
}

test('an unfinished v2 session missing before any complete may restart once', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ failBefore: 1 }), pause);
  const original = f.saved();
  assert.match(original.key, /^v2:/);
  assert.ok(!original.closePending);
  assert.deepEqual(f.calls, ['init', 'put:0']);
  assert.equal(f.rows.size, 0);
  // The server loses only the staged bytes. The user did not press Stop.
  await store.abortChunkedUpload(f.job(original.uploadId));
  f.advance(1.5);
  f.calls.length = 0;
  const file = await f.run();
  assert.equal(file.completedFileId, 'file-1');
  assert.deepEqual(f.calls, ['verified-get:404', 'init', 'put:0', 'put:1', 'put:2', 'complete']);
  f.checkFile();
});

test('newly confirmed bytes keep a partial upload reachable beyond 47 hours from init', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ failBefore: 1 }), pause);
  const original = f.saved();
  f.advance(46);
  await assert.rejects(f.run({ failBefore: 2 }), pause);
  assert.equal(f.saved().uploadId, original.uploadId);
  assert.deepEqual(f.calls, ['init', 'put:0', 'verified-get:uploading', 'put:1']);
  f.advance(1.5);
  const server = await store.getChunkedUploadStatus(f.job(original.uploadId));
  assert.deepEqual(server.received, [0, 1]);
  assert.equal(Date.parse(server.expiresAt) - Date.now(), 46.5 * hour);
  assert.equal(f.saved().uploadId, original.uploadId, 'the refreshed reference is still live');
  const file = await f.run();
  assert.equal(file.contentVerified, true);
  assert.deepEqual(f.calls, ['init', 'put:0', 'verified-get:uploading', 'put:1', 'verified-get:uploading', 'put:2', 'verified-complete']);
  f.checkFile();
});

test('only explicit acceptance after a lost receipt creates another copy', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ loseReply: true }), pause);
  f.advance(1.5);
  await f.sweepCompleted();
  await assert.rejects(f.run(), unconfirmed);
  f.checkFile();
  f.calls.length = 0;
  const copy = await f.run({ createAnotherCopy: true });
  assert.equal(copy.completedFileId, 'file-2');
  assert.deepEqual(f.calls, ['init', 'put:0', 'put:1', 'put:2', 'complete']);
  f.checkFile(2);
});

test('consulting a receipt without confirming any new bytes does not renew its lifetime', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ failBefore: 1 }), pause);
  const original = f.saved();
  const status = () => store.getChunkedUploadStatus(f.job(original.uploadId));
  const server = await status();
  f.advance(46);
  await assert.rejects(f.run({ failBefore: 1 }), pause);
  assert.deepEqual(f.calls, ['init', 'put:0', 'verified-get:uploading']);
  assert.equal(f.saved().savedAt, original.savedAt);
  assert.deepEqual(await status(), server);
  assert.equal(f.rows.size, 0);
});

for (const phase of ['complete', 'backoff']) {
  test('Stop during ' + phase + ' after an accepted close preserves the receipt without resubmission', async t => {
    const f = fixture(t);
    const controller = new AbortController();
    const stop = () => {
      controller.abort();
      controller.signal.throwIfAborted();
    };
    await assert.rejects(f.run({
      signal: controller.signal,
      ...(phase === 'complete' ? { afterCommit: stop } : { loseReply: true, wait: stop }),
    }), { name: 'AbortError' });
    assert.equal(f.saved().closePending, true);
    assert.deepEqual(f.calls, ['init', 'put:0', 'put:1', 'put:2', 'complete']);
    f.checkFile();
    const result = await f.run();
    assert.equal(result.completedFileId, 'file-1');
    assert.equal(result.contentVerified, true);
    assert.deepEqual(f.calls.slice(5), ['verified-get:completed', 'verified-replay']);
    f.checkFile();
  });
}

test('queue cancellation wins when a non-cooperative transport still resolves a late close response', async t => {
  const f = fixture(t);
  let pending;
  const queue = engine.runUploadQueue([{
    id: 'one',
    run(signal) {
      pending = f.run({
        signal,
        // The row has committed. Simulate cancelling the queue between the
        // server sending the response and the client returning its result.
        afterCommit: () => queue.cancel('one'),
      });
      return pending;
    },
  }]);
  assert.deepEqual(await queue.done, [{ id: 'one', status: 'cancelled' }]);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(f.saved().closePending, true);
  assert.deepEqual(f.calls, ['init', 'put:0', 'put:1', 'put:2', 'complete']);
  assert.equal((await f.run()).completedFileId, 'file-1');
  assert.deepEqual(f.calls.slice(5), ['verified-get:completed', 'verified-replay']);
  f.checkFile();
});

// A tab has its own module state, while the origin shares storage and Web
// Locks. Reload only the composer modules, then restore the first tab's cache.
function secondTab() {
  const dir = path.resolve(__dirname, '../../lib/composer') + path.sep;
  const initial = Object.entries(require.cache).filter(([id]) => id.startsWith(dir));
  for (const [id] of initial) delete require.cache[id];
  try {
    const client = readEngine();
    assert.notEqual(client.runResumableUpload, engine.runResumableUpload);
    return client;
  } finally {
    for (const [id, mod] of initial) require.cache[id] = mod;
  }
}

function webLocks(t, enabled = true) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const held = new Set();
  const requests = [];
  const locks = {
    async request(key, options, callback) {
      const busy = held.has(key);
      requests.push({ key, options, busy });
      if (busy) return callback(null);
      held.add(key);
      try { return await callback({ name: key, mode: 'exclusive' }); }
      finally { held.delete(key); }
    },
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: enabled ? { locks } : {} });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
    assert.equal(held.size, 0);
    for (const { key, options } of requests) {
      assert.equal(options.mode, 'exclusive');
      assert.equal(options.ifAvailable, true);
      assert.match(key, /^sira:upload:(?:v2:[0-9a-f]{64}|receipt:[0-9a-f]{32})$/);
    }
  });
  return requests;
}

async function overlap(start, during) {
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const first = start(() => { enter(true); return gate; });
  try {
    assert.equal(await Promise.race([entered, first]), true, 'first upload reached the barrier');
    await during();
  } finally {
    release();
    await first;
  }
}

for (const acrossTabs of [true, false]) {
  const label = acrossTabs ? 'another tab' : 'the same tab without Web Locks';
  test('duplicate in ' + label + ' pauses before the first init reply, then can recover', { timeout: 30_000 }, async t => {
    const requests = webLocks(t, acrossTabs);
    const f = fixture(t);
    const client = acrossTabs ? secondTab() : engine;
    await overlap(
      hold => assert.rejects(f.run({ beforeInit: hold, loseReply: true }), pause),
      async () => {
        await assert.rejects(f.run({ client }), pause);
        assert.deepEqual(f.calls, ['init']);
        if (acrossTabs) assert.ok(requests.some(r => r.busy && r.key.startsWith('sira:upload:v2:')));
      },
    );
    assert.equal(f.saved().closePending, true);
    const result = await f.run({ client });
    assert.equal(result.completedFileId, 'file-1');
    assert.deepEqual(f.calls, ['init', 'put:0', 'put:1', 'put:2', 'complete', 'verified-get:completed', 'verified-replay']);
    f.checkFile();
  });
}

test('a second tab cannot join or cancel a partial upload that the first tab still owns', { timeout: 30_000 }, async t => {
  webLocks(t);
  const f = fixture(t);
  const client = secondTab();
  await overlap(
    hold => f.run({ beforePut: index => index === 1 ? hold() : undefined }),
    async () => {
      const saved = f.saved();
      await assert.rejects(f.run({ client }), pause);
      assert.deepEqual(f.calls, ['init', 'put:0'], 'no GET, second init or DELETE');
      assert.deepEqual(f.saved(), saved);
    },
  );
  assert.deepEqual(f.calls, ['init', 'put:0', 'put:1', 'put:2', 'complete']);
  f.checkFile();
});

test('the same bytes can travel to other chats independently', { timeout: 30_000 }, async t => {
  const requests = webLocks(t);
  const f = fixture(t);
  const client = secondTab();
  await overlap(
    hold => f.run({ beforeInit: hold }),
    async () => {
      const other = await f.run({ client, scope: 'other-chat' });
      assert.equal(other.completedFileId, 'file-1');
      assert.equal(new Set(requests.filter(r => r.key.startsWith('sira:upload:v2:')).map(r => r.key)).size, 2);
      f.checkFile();
    },
  );
  f.checkFile(2);
});

test('two scopes reaching the same v1 receipt cannot both enter recovery', { timeout: 30_000 }, async t => {
  const requests = webLocks(t);
  const f = fixture(t);
  const client = secondTab();
  await f.seedLegacy();
  await overlap(
    hold => f.run({ beforeStatus: hold }),
    async () => {
      await assert.rejects(f.run({ client, scope: 'other-chat' }), pause);
      assert.ok(requests.some(r => r.busy && r.key.startsWith('sira:upload:receipt:')));
      assert.deepEqual(f.calls, [], 'the other tab did not access the receipt');
    },
  );
  assert.deepEqual(f.calls, ['verified-get:completed', 'verified-replay']);
  f.checkFile();
});
