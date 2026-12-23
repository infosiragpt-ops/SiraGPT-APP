'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createInMemoryIdempotencyStore } = require('../src/middleware/idempotency');
const {
  beginDocumentOperation,
  inspectDocumentOperation,
  buildDocumentReplayFrame,
} = require('../src/services/document-operation-idempotency');

function begin(store, overrides = {}) {
  return beginDocumentOperation({
    store,
    userId: 'user-1',
    route: 'doc.generate',
    key: 'edit-request-123',
    body: { prompt: 'cambia el título a 2027', format: 'docx' },
    ...overrides,
  });
}

test('concurrent document requests with the same key execute only once', async () => {
  const store = createInMemoryIdempotencyStore();
  const [first, duplicate] = await Promise.all([begin(store), begin(store)]);
  assert.equal(first.outcome, 'acquired');
  assert.equal(duplicate.outcome, 'in_progress');
  await first.fail();
});

test('a completed document operation replays the original SSE final contract without file bytes', async () => {
  const store = createInMemoryIdempotencyStore();
  const first = await begin(store);
  assert.equal(first.outcome, 'acquired');
  await first.complete({
    chatId: 'chat-1',
    assistantMessageId: 'message-1',
    content: 'Documento editado y validado.',
    format: 'docx',
    file: {
      id: 'artifact-1',
      filename: 'informe-editado.docx',
      format: 'docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 1200,
      downloadUrl: '/api/agent/artifact/artifact-1',
      dataUrl: 'data:application/octet-stream;base64,SECRET-BYTES',
    },
  });

  const replay = await begin(store);
  assert.equal(replay.outcome, 'replay');
  assert.equal(replay.result.file.downloadUrl, '/api/agent/artifact/artifact-1');
  assert.equal('dataUrl' in replay.result.file, false, 'idempotency storage must not duplicate document bytes');

  const frame = buildDocumentReplayFrame(replay.result);
  assert.deepEqual(Object.keys(frame).sort(), [
    'assistantMessage', 'content', 'file', 'format', 'replayed', 'type',
  ]);
  assert.equal(frame.type, 'final');
  assert.equal(frame.replayed, true);
  assert.equal(frame.content, 'Documento editado y validado.');
  assert.equal(frame.file.id, 'artifact-1');
  assert.equal(frame.format, 'docx');
  assert.equal(frame.assistantMessage.id, 'message-1');
});

test('idempotency keys are scoped by user/body and failed attempts are retryable', async () => {
  const store = createInMemoryIdempotencyStore();
  const first = await begin(store);
  assert.equal(first.outcome, 'acquired');

  const conflict = await begin(store, { body: { prompt: 'otra edición', format: 'docx' } });
  assert.equal(conflict.outcome, 'conflict');

  const otherUser = await begin(store, { userId: 'user-2' });
  assert.equal(otherUser.outcome, 'acquired', 'another user must have an independent key namespace');

  await first.fail();
  const retry = await begin(store);
  assert.equal(retry.outcome, 'acquired');
  await Promise.all([otherUser.fail(), retry.fail()]);
});

test('a data-URL-only artifact is never cached as a broken replay', async () => {
  const store = createInMemoryIdempotencyStore();
  const first = await begin(store);
  assert.equal(first.outcome, 'acquired');
  const cached = await first.complete({
    content: 'Documento generado.',
    format: 'docx',
    file: {
      filename: 'temporal.docx',
      format: 'docx',
      dataUrl: 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,AA==',
    },
  });
  assert.equal(cached, false, 'non-durable artifacts must release the key instead of caching an unusable replay');

  const retry = await begin(store);
  assert.equal(retry.outcome, 'acquired');
  await retry.fail();
});

test('a failed durable-store write releases the in-flight claim', async () => {
  const backing = createInMemoryIdempotencyStore();
  let rejectPut = true;
  const store = {
    ...backing,
    async putIfLease(...args) {
      if (rejectPut) return false;
      return backing.putIfLease(...args);
    },
  };
  const first = await begin(store);
  assert.equal(first.outcome, 'acquired');
  const stored = await first.complete({
    content: 'listo',
    file: { id: 'a1', downloadUrl: '/api/agent/artifact/a1', filename: 'a.docx' },
  });
  assert.equal(stored, false);

  const retry = await begin(store);
  assert.equal(retry.outcome, 'acquired');
  rejectPut = false;
  await retry.fail();
});

test('an expired lease holder cannot overwrite or release the newer retry', async () => {
  let clock = 1_000;
  const store = createInMemoryIdempotencyStore({ now: () => clock });
  const first = await begin(store, { lockMs: 50 });
  assert.equal(first.outcome, 'acquired');

  clock += 51;
  const second = await begin(store, { lockMs: 50 });
  assert.equal(second.outcome, 'acquired');

  const staleStored = await first.complete({
    content: 'resultado obsoleto',
    file: { id: 'old', downloadUrl: '/api/agent/artifact/old', filename: 'old.docx' },
  });
  assert.equal(staleStored, false);
  const stillRunning = await begin(store, { lockMs: 50 });
  assert.equal(stillRunning.outcome, 'in_progress', 'stale completion/release must preserve the newer lease');

  assert.equal(await second.complete({
    content: 'resultado nuevo',
    file: { id: 'new', downloadUrl: '/api/agent/artifact/new', filename: 'new.docx' },
  }), true);
  const replay = await begin(store, { lockMs: 50 });
  assert.equal(replay.outcome, 'replay');
  assert.equal(replay.result.file.id, 'new');
});

test('read-only inspection exposes a completed replay before quota admission', async () => {
  const store = createInMemoryIdempotencyStore();
  const first = await begin(store);
  await first.complete({
    content: 'listo',
    file: { id: 'replay-1', downloadUrl: '/api/agent/artifact/replay-1', filename: 'r.docx' },
  });
  const inspected = await inspectDocumentOperation({
    store,
    userId: 'user-1',
    route: 'doc.generate',
    key: 'edit-request-123',
    body: { prompt: 'cambia el título a 2027', format: 'docx' },
  });
  assert.equal(inspected.outcome, 'replay');
  assert.equal(inspected.result.file.id, 'replay-1');
});

test('unsafe idempotency keys are rejected before they can reach a response header', async () => {
  const store = createInMemoryIdempotencyStore();
  const result = await begin(store, { key: 'unsafe\r\nX-Injected: yes' });
  assert.equal(result.outcome, 'invalid_key');
  assert.equal(store._size(), 0);
});

test('document generation refuses an uncoordinated claim or one that disappeared between reads', async () => {
  for (const value of [{ acquired: true, uncoordinated: true }, { acquired: false, existing: null }]) {
    const op = await begin({ tryAcquire: async () => value });
    assert.equal(op.outcome, 'busy');
    assert.equal(op.complete, undefined);
  }
});

test('only an explicit document artifact id survives compact replay as an editable version', async () => {
  const url = '/api/agent/artifact/ba93d0527e876644?name=example.docx';
  for (const artifactId of ['ba93d0527e876644', null, undefined, 'invalid-id', 'abcde', 'a'.repeat(41), ['ba93d0527e876644']]) {
    const store = createInMemoryIdempotencyStore();
    const op = await begin(store);
    await op.complete({
      assistantMessageId: 'message',
      file: { type: 'doc', artifactId, url, filename: 'example.docx', format: 'docx' },
    });
    const replay = buildDocumentReplayFrame((await begin(store)).result);
    assert.equal(replay.file.type, 'doc');
    assert.equal(replay.file.artifactId, artifactId === 'ba93d0527e876644' ? artifactId : undefined);
    assert.deepEqual(replay.assistantMessage.files, [replay.file]);
    assert.equal(replay.file.url, url);
  }
});

test('a compact document set preserves its order and editable ids without inline or local data', async () => {
  const files = ['docx', 'xlsx'].map((format, index) => {
    const artifactId = 'fedcb' + index;
    return {
      type: 'doc', format, artifactId, url: '/api/agent/artifact/' + artifactId,
      filename: 'example.' + format, path: '/tmp/not-a-download', htmlPreview: 'private-fixture',
    };
  });
  const store = createInMemoryIdempotencyStore();
  const op = await begin(store);
  await op.complete({ content: 'Parcial', file: files[0], files, partial: true });
  const replay = buildDocumentReplayFrame((await begin(store)).result);
  assert.equal(replay.partial, true);
  assert.deepEqual(replay.files.map(f => f.artifactId), files.map(f => f.artifactId));
  assert.deepEqual(replay.file, replay.files[0]);
  assert.deepEqual(replay.files.map(f => f.url), files.map(f => f.url));
  assert.doesNotMatch(JSON.stringify(replay), /not-a-download|private-fixture/);
});

test('a sealed producer survives failure, expiry of the initial lease and loss of completion', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  for (const mode of ['abort', 'crash', 'lost_store']) {
    const store = createInMemoryIdempotencyStore();
    const first = await begin(store, { lockMs: 50, ttlSeconds: 60 });
    assert.equal(await first.sealForDispatch(), true);
    assert.equal(await first.sealForDispatch(), false);
    assert.equal((await begin(store)).outcome, 'in_progress');
    t.mock.timers.tick(51);
    if (mode === 'abort') await first.fail();
    if (mode === 'lost_store') {
      store.putIfLease = async () => false;
      assert.equal(await first.complete({ chatId: 'chat', assistantMessageId: 'answer' }), false);
    }
    const pending = await begin(store);
    assert.equal(pending.outcome, 'unconfirmed');
    assert.equal(pending.result, undefined);
    assert.equal((await begin(store, { body: { prompt: 'changed' } })).outcome, 'conflict');
    t.mock.timers.tick(60_001);
    const replacement = await begin(store);
    assert.equal(replacement.outcome, 'acquired');
    await first.fail();
    assert.equal((await begin(store)).outcome, 'in_progress', 'a stale producer cannot expose the replacement');
    await replacement.fail();
  }
});

test('a producer losing ownership before dispatch cannot renew another admission', async () => {
  let clock = 1_000;
  const store = createInMemoryIdempotencyStore({ now: () => clock });
  const stale = await begin(store, { lockMs: 50 });
  clock += 51;
  const next = await begin(store);
  assert.equal(await stale.sealForDispatch(), false);
  await stale.fail();
  assert.equal(await next.sealForDispatch(), true);
  assert.equal((await begin(store)).outcome, 'in_progress');
  await next.fail();
  assert.equal((await begin(store)).outcome, 'unconfirmed');
});
