'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { buffer } = require('node:stream/consumers');
const { materializeArtifactSource, VERIFY_ARTIFACT_MAX_BYTES } = require('../src/services/agents/artifact-local-source');

const id = 'aabb331122449988';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = Buffer.from('fila de ejemplo\n'.repeat(12000));
const other = Buffer.from(bytes.toString().replaceAll('fila', 'dato'));
const proof = { passed: true, documentEdit: { sourceFileId: 'sample' }, outputSha256: hash(bytes) };

async function fixture(t) {
  const artifactDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-proof-'));
  const options = { id, artifactDir, ownerUserId: 'tester' };
  const base = { id, filename: 'Tabla.csv', storedRelPath: 'sample.csv', ownerUserId: 'tester',
    sizeBytes: bytes.length, validation: proof };
  const metadata = data => fs.writeFile(path.join(artifactDir, id + '.json'), JSON.stringify({ ...base, ...data }));
  const local = path.join(artifactDir, base.storedRelPath);
  await metadata();
  const temps = [];
  const create = fs.mkdtemp;
  t.mock.method(fs, 'mkdtemp', async (...args) => {
    const dir = await create(...args);
    if (path.basename(dir).startsWith('sira-edit-')) temps.push(dir);
    return dir;
  });
  const cleaned = async () => {
    for (const dir of temps) await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
  };
  t.after(async () => {
    try { await cleaned(); } finally { await fs.rm(artifactDir, { force: true, recursive: true }); }
  });
  const open = extra => materializeArtifactSource({ ...options, ...extra });
  return { local, metadata, open, cleaned, temps };
}

test('verified copy uses a private snapshot and streams the descriptor that received the verified bytes', async t => {
  const { local, open, cleaned } = await fixture(t);
  await fs.writeFile(local, bytes);
  const source = await open();
  assert.equal(source.ok, true);
  assert.equal(source.contentHash, hash(bytes));
  assert.notEqual(source.sourcePath, local);
  assert.equal(path.extname(source.sourcePath), '.csv');
  try {
    await fs.writeFile(local, other);
    assert.deepEqual(await fs.readFile(source.sourcePath), bytes);
    // Neither replacing the canonical source nor swapping a pathname between
    // verification and download may change the bytes sent on the descriptor.
    await fs.rename(source.sourcePath, source.sourcePath + '.first');
    await fs.writeFile(source.sourcePath, other);
    assert.deepEqual(await buffer(source.openStream(0, bytes.length - 1)), bytes);
  } finally {
    await source.cleanup();
    await source.cleanup();
  }
  await cleaned();
  assert.deepEqual(await fs.readFile(local), other);
  const mismatch = await open();
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.reason, 'DOCUMENT_VERSION_INVALID');
  assert.equal(mismatch.sourcePath, undefined);
});

test('damaged proof cannot become an ordinary delivery, and files without an edit marker keep the old contract', async t => {
  const { local, metadata, open, temps } = await fixture(t);
  await fs.writeFile(local, bytes);
  for (const version of [
    { validation: { ...proof, passed: false } }, { validation: { ...proof, documentEdit: null } },
    { validation: { ...proof, outputSha256: undefined } }, { validation: { ...proof, outputSha256: 'bad' } },
    { sizeBytes: 0 }, { sizeBytes: bytes.length - 1 }, { sizeBytes: bytes.length + 1 },
    { deletedAt: new Date() }, { id: 'other' },
  ]) {
    await metadata(version);
    assert.equal((await open()).status, 409);
  }
  const before = temps.length;
  await metadata({ sizeBytes: VERIFY_ARTIFACT_MAX_BYTES + 1 });
  assert.equal((await open()).status, 413);
  assert.equal((await open({ ownerUserId: 'other' })).status, 403);
  await metadata({ validation: { passed: true } });
  assert.equal((await open({ expectedEditHash: proof.outputSha256 })).status, 409);
  const legacy = await open();
  assert.equal(legacy.sourcePath, local);
  await legacy.cleanup();
  assert.equal(temps.length, before);
  assert.deepEqual(await fs.readFile(local), bytes);
});

test('storage streams are bounded, verified and cleaned on success, mismatch, cancellation or read failure', async t => {
  const { metadata, open, cleaned } = await fixture(t);
  await metadata({ storageRef: 'synthetic-object' });
  let calls = 0;
  const from = (stream, options = {}, contentLength) => open({ ...options,
    storage: { readStream: async () => { calls++; return { stream, contentLength }; } } });
  assert.equal((await from(null, { ownerUserId: 'other' })).status, 403);
  assert.equal(calls, 0);
  const ok = await from(Readable.from([bytes.subarray(0, 13), bytes.subarray(13)]));
  assert.equal(ok.ok, true);
  assert.equal(ok.fromR2, true);
  try { assert.deepEqual(await fs.readFile(ok.sourcePath), bytes); } finally { await ok.cleanup(); }
  for (const [chunks, size] of [[[other]], [[bytes.subarray(1)]], [[bytes, bytes]], [[bytes], 12]]) {
    const input = Readable.from(chunks);
    const result = await from(input, {}, size);
    assert.equal(result.status, 409);
    assert.equal(input.destroyed, true);
    assert.equal(result.sourcePath, undefined);
  }
  const failed = await from(Readable.from((async function* () { yield bytes.subarray(0, 5); throw new Error('test-private'); })()));
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify(failed), /test-private|sample\.csv/);
  const controller = new AbortController();
  const aborted = await from(Readable.from((async function* () {
    yield bytes.subarray(0, 5);
    controller.abort();
  })()), { signal: controller.signal });
  assert.equal(aborted.ok, false);
  await cleaned();
});

test('bounded temporary storage adapter is cleaned even when the stored document has changed', async t => {
  const { local, metadata, open } = await fixture(t);
  await metadata({ storageRef: 'synthetic-object' });
  const data = local + '.hydrated';
  await fs.writeFile(data, other);
  const response = await open({ storage: {
    toLocalTemp: async () => ({ path: data, cleanup: async () => fs.unlink(data) }),
  } });
  assert.equal(response.status, 409);
  await assert.rejects(fs.stat(data), { code: 'ENOENT' });
});
