'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { PDFDocument } = require('pdf-lib');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const F = require('./helpers/synthetic-word');
const { documentPdf } = require('./helpers/synthetic-pdf.cjs');

// Real local upload, DOCX editor, turn, artifact routes and bytes. The account,
// relational store, remote object adapter and PDF converter are test doubles.
test('DOCX download and preview admit only the verified bytes on disk and in object storage', async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  const { saveArtifact } = require('../src/services/agents/task-tools');
  // Use the real PDF service before installing the DOCX conversion double.
  await t.test('native PDF verifies even on a warm cache and recovers when the exact bytes return', async () => {
    const bytes = await documentPdf();
    const proof = F.digest(bytes);
    const previous = Buffer.from(bytes);
    assert.match(previous.subarray(0, 8).toString(), /^%PDF-1\.\d$/);
    previous[7] = previous[7] === 54 ? 55 : 54; // Different PDF minor version, same length.
    const item = saveArtifact({ ownerUserId: 'owner', chatId: 'chat-1', filename: 'Notas.pdf',
      base64: bytes.toString('base64'), validation: {
        passed: true, inputSha256: F.digest(previous), outputSha256: proof,
        documentEdit: { sourceFileId: 'pdf-1', sourceFilename: 'Entrada.pdf', parentArtifactId: null },
      } });
    const dir = process.env.AGENT_ARTIFACT_DIR;
    const meta = JSON.parse(fs.readFileSync(path.join(dir, item.id + '.json')));
    const binary = path.join(dir, meta.storedRelPath);
    const cache = require('../src/services/document-pipeline/preview-pdf-service').CACHE_DIR;
    const url = '/api/agent/artifact/' + item.id + '/preview.pdf';
    const read = async () => {
      const response = await h.api(url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-preview-native-pdf'), '1');
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    };
    await read();
    const entries = () => fs.readdirSync(cache).filter(name => name.includes(proof));
    const warm = entries();
    assert.equal(warm.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(cache, warm[0])), bytes);
    await read();
    assert.deepEqual(entries(), warm);
    fs.writeFileSync(binary, previous);
    for (const endpoint of [url, item.downloadUrl]) {
      const response = await h.api(endpoint);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, 'DOCUMENT_VERSION_INVALID');
    }
    assert.deepEqual(fs.readFileSync(binary), previous);
    fs.writeFileSync(binary, bytes);
    await read();
  });
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const original = F.word(F.p(F.run('Plazo de prueba: 30 días.', '<w:b/>')));
  const id = await h.upload(original, 'Informe.docx');
  const key = 'download-proof';
  const done = (await frames(await h.edit('Agrega un comentario nativo al párrafo 2 que diga «Verificar plazo».',
    [id], key, { provider: 'QA-offline', model: 'offline', sourceVersion: 'attached' }))).at(-1);
  assert.equal(done.ok, true, done.content);
  const file = done.files[0];
  assert.equal(file.validation.documentEdit.sourceFileId, id);
  const proof = file.validation.outputSha256;
  const dir = process.env.AGENT_ARTIFACT_DIR;
  const sidecar = path.join(dir, file.artifactId + '.json');
  const raw = fs.readFileSync(sidecar);
  const meta = JSON.parse(raw);
  const binary = path.join(dir, meta.storedRelPath);
  const verified = fs.readFileSync(binary);
  assert.equal(F.digest(verified), proof);
  assert.notEqual(F.digest(original), proof);
  assert.equal(F.inspect(verified).nodes('commentReference').length, 1);
  const history = () => h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
  const preview = () => h.api('/api/agent/artifact/' + file.artifactId + '/preview.pdf');
  const dataPreview = () => h.api('/api/agent/artifact/' + file.artifactId + '/preview.data');
  const download = (range, method) => h.api(file.downloadUrl, { method, headers: range ? { Range: range } : {} });
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const pdfPath = path.join(h.root, 'converted.pdf');
  fs.writeFileSync(pdfPath, Buffer.from(await pdf.save()));
  let converted = 0;
  let converterDown = false;
  let previewSource;
  t.mock.method(require('../src/services/document-pipeline/preview-pdf-service'), 'getOrCreatePdfPreview',
    async ({ sourcePath, cacheKey }) => {
      assert.notEqual(sourcePath, binary);
      assert.equal(F.digest(fs.readFileSync(sourcePath)), proof);
      assert.ok(cacheKey.includes(proof));
      previewSource = sourcePath;
      if (converterDown) throw new Error('converter not available');
      converted++;
      return pdfPath;
    });
  const good = async () => {
    const res = await download();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.match(res.headers.get('content-disposition'), /^attachment/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), verified);
    const head = await download(undefined, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), verified.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const range = await download('bytes=2-12');
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), 'bytes 2-12/' + verified.length);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), verified.subarray(2, 13));
    const missed = await download('bytes=' + verified.length + '-');
    assert.equal(missed.status, 416);
    await missed.arrayBuffer();
    const rendered = await preview();
    assert.equal(rendered.status, 200);
    assert.equal(rendered.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await rendered.arrayBuffer()), fs.readFileSync(pdfPath));
    assert.equal(fs.existsSync(previewSource), false);
  };
  const refused = async (status = 409, code = 'DOCUMENT_VERSION_INVALID') => {
    const before = converted;
    for (const get of [download, () => download('bytes=2-12'), preview, dataPreview]) {
      const err = await get();
      assert.equal(err.status, status);
      assert.equal(err.headers.has('content-disposition'), false);
      const body = await err.json();
      assert.equal(body.code, code);
      assert.match(body.error, /copia/i);
      assert.doesNotMatch(JSON.stringify(body), /Verificar|Informe|storage|[a-f0-9]{64}|\.docx/);
    }
    assert.equal(converted, before);
    assert.deepEqual((await (await history()).json()).files, done.files);
  };
  await good();
  converterDown = true;
  const unavailable = await preview();
  assert.equal(unavailable.status, 409);
  const conversion = await unavailable.json();
  assert.equal(conversion.error, 'preview unavailable');
  assert.equal(conversion.code, undefined);
  assert.equal(fs.existsSync(previewSource), false);
  converterDown = false;
  fs.writeFileSync(binary, original);
  await refused();
  assert.deepEqual(fs.readFileSync(binary), original);
  fs.writeFileSync(binary, verified);
  const oldOwner = JSON.stringify({ ...meta, ownerUserId: 'other' });
  fs.writeFileSync(sidecar, oldOwner);
  for (const get of [preview, download]) {
    const res = await get();
    assert.equal(res.status, 403);
    await res.arrayBuffer();
  }
  fs.writeFileSync(sidecar, raw);

  // Move the body outside the artifact directory. A legacy filename-prefix
  // match in the same folder would otherwise never exercise the remote path.
  const held = path.join(h.root, 'held.docx');
  fs.renameSync(binary, held);
  await refused(404, 'DOCUMENT_VERSION_UNAVAILABLE');
  let data = verified;
  const storage = t.mock.method(require('../src/services/object-storage'), 'readStream', async ref => {
    assert.equal(ref, 'synthetic-object');
    return { stream: Readable.from([data.subarray(0, 25), data.subarray(25)]) };
  });
  fs.writeFileSync(sidecar, JSON.stringify({ ...meta, storageRef: 'synthetic-object' }));
  try {
    await good();
    data = original;
    await refused();
    assert.equal(storage.mock.callCount(), 9);
  } finally {
    fs.writeFileSync(sidecar, raw);
    fs.renameSync(held, binary);
  }
  assert.equal(converted, 2);
  assert.deepEqual(fs.readFileSync(binary), verified);

  // The legacy chat editor and the harness persisted lineage before they
  // emitted SHA-256 receipts. Check the real storage id, never just the name.
  const edit = { sourceFileId: id, sourceFilename: 'Informe.docx', parentArtifactId: null };
  const sourceChecks = { source_preserved: true, non_empty: true, bytes_changed: true };
  for (const kind of ['source_preserving_operation_edit', 'source_preserving_append', 'agent_artifact']) {
    const agent = kind === 'agent_artifact';
    const validation = agent ? { ok: true, passed: true, documentEdit: edit } :
      { passed: true, format: 'docx', checks: sourceChecks, details: { editMode: kind, sizeBytes: verified.length }, documentEdit: edit };
    const item = saveArtifact({ ownerUserId: 'owner', chatId: 'chat-1', filename: kind + '.docx',
      base64: verified.toString('base64'), validation, ...(agent ? { category: kind } : {}) });
    const side = path.join(dir, item.id + '.json');
    const saved = fs.readFileSync(side);
    const record = JSON.parse(saved);
    const source = path.join(dir, record.storedRelPath);
    const expectedId = require('node:crypto').createHash('sha1').update('owner:chat-1:').update(record.filename)
      .update(verified).digest('hex').slice(0, 16);
    assert.equal(item.id, expectedId);
    const response = await h.api(item.downloadUrl);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), verified);
    assert.deepEqual(fs.readFileSync(side), saved);
    const deny = async () => {
      const rejected = await h.api(item.downloadUrl);
      assert.equal(rejected.status, 409);
      assert.equal((await rejected.json()).code, 'DOCUMENT_VERSION_INVALID');
    };
    for (const damaged of [{ inputSha256: proof }, { inputSha256: null }, { outputSha256: '' },
      { outputSha256: null }, { outputSha256: 'damaged' }]) {
      fs.writeFileSync(side, JSON.stringify({ ...record, validation: { ...validation, ...damaged } }));
      await deny();
    }
    fs.writeFileSync(side, saved);
    const changed = Buffer.from(verified);
    changed[changed.length - 1] ^= 1;
    fs.writeFileSync(source, changed);
    await deny();
    assert.deepEqual(fs.readFileSync(source), changed);
  }
  const legacy = saveArtifact({ filename: 'Antes.docx', ownerUserId: 'owner', chatId: 'chat-1',
    base64: original.toString('base64'), validation: { passed: true } });
  const old = await h.api(legacy.downloadUrl);
  assert.equal(old.status, 200);
  assert.deepEqual(Buffer.from(await old.arrayBuffer()), original);
  assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), original);
  assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 1 });
});
