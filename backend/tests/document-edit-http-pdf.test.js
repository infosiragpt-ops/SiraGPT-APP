'use strict';

// Express, multipart, PDF annotation, inspection, artifact storage, receipts
// and downloads are real. The local harness replaces account, database and
// metering, leaves chat providers unconfigured and denies external requests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { PDFDocument, PDFDict, PDFName, PDFHexString } = require('pdf-lib');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const { documentPdf, prompt, assertMarked } = require('./helpers/synthetic-pdf.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const first = 'Resalta en verde «Meta de ventas» en la página 1 del PDF con el comentario «Confirmado».';
const ambiguous = 'Resalta «Meta de ventas» en el PDF.';
const original = { sourceVersion: 'attached' };

async function download(h, file) {
  const response = await h.api(file.downloadUrl);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/pdf/);
  return Buffer.from(await response.arrayBuffer());
}

test('active chat route marks only the selected text and recovers the receipt without re-editing', { timeout: 60000 }, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  const input = await documentPdf();
  const id = await h.upload(input, 'Ventas.pdf', 'application/pdf');
  const response = await h.edit(prompt, [id], 'highlight', original);
  const events = await frames(response);
  const done = events.at(-1);
  assert.equal(done.ok, true, done.content);
  assert.equal(done.files.length, 1);
  const file = done.files[0];
  const bytes = await download(h, file);
  await assertMarked(bytes);
  assert.equal(file.validation.passed, true);
  assert.equal(file.validation.inputSha256, hash(input));
  assert.equal(file.validation.outputSha256, hash(bytes));
  assert.equal(file.validation.documentEdit.sourceFileId, id);
  assert.deepEqual(await fs.readFile(h.filesDb.files.get(id).path), input);
  assert.deepEqual(h.db.rows.map(row => row.role), ['USER', 'ASSISTANT']);
  const trace = JSON.stringify(h.db.rows[1].agentMetadata.activityTrace);
  assert.match(trace, /Resaltando la frase en una copia/);
  assert.match(trace, /Verificando texto, página y resaltado/);
  assert.doesNotMatch(trace, /Meta de ventas|julio|Ventas\.pdf|Procesando el documento/);
  const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': 'highlight' } });
  assert.equal(receipt.status, 200);
  assert.deepEqual((await receipt.json()).files, done.files);
  const replay = (await frames(await h.edit(prompt, [id], 'highlight', original))).at(-1);
  assert.equal(replay.assistantMessageId, done.assistantMessageId);
  assert.deepEqual(h.db.rows.map(row => row.role), ['USER', 'ASSISTANT']);
  assert.equal(h.counts.engine, 1);
  assert.equal(h.counts.quota, 1);

  await t.test('three real operations report starts and results with the same ids', () => {
    const sent = events.filter(e => e.type === 'stage' && e.step);
    const calls = sent.filter(e => e.step === 'tool_call');
    assert.deepEqual(calls.map(e => e.tool), ['open', 'pdf_highlight', 'pdf_verify']);
    assert.equal(new Set(calls.map(e => e.callId)).size, 3);
    assert.deepEqual(sent.filter(e => e.step === 'tool_result' && e.ok).map(e => e.callId), calls.map(e => e.callId));
    assert.doesNotMatch(JSON.stringify(sent), /Meta de ventas|julio|Ventas\.pdf/);
  });

  await t.test('a second version adds one annotation to an existing copy without losing the old one', async () => {
    const next = (await frames(await h.edit(first, ['artifact:' + file.artifactId], 'second'))).at(-1);
    assert.equal(next.ok, true, next.content);
    assert.equal(next.files.length, 1);
    const child = next.files[0];
    assert.equal(child.validation.inputSha256, hash(bytes));
    assert.equal(child.validation.documentEdit.parentArtifactId, file.artifactId);
    assert.equal(child.validation.documentEdit.sourceFileId, id);
    const output = await PDFDocument.load(await download(h, child));
    for (const [idx, comment] of ['Confirmado', 'Revisión de julio'].entries()) {
      const marks = output.getPage(idx).node.Annots();
      assert.equal(marks.size(), 1);
      assert.equal(marks.lookup(0, PDFDict).lookup(PDFName.of('Contents'), PDFHexString).decodeText(), comment);
    }
    assert.deepEqual(await download(h, file), bytes);
    assert.deepEqual(await fs.readFile(h.filesDb.files.get(id).path), input);
    assert.equal(h.counts.quota, 2);
    assert.equal(h.counts.engine, 2);
    assert.equal(h.db.rows.length, 4);
  });

  await t.test('rejects another chat, missing references, mixed selections and blocked permissions before editing', async () => {
    const before = { ...h.counts };
    h.db.chats.add('other-chat');
    for (const [index, [ids, options, status]] of [
      [[id], { permission: 'read' }, 403],
      [[id], { permission: 'protected' }, 403],
      [['artifact:' + file.artifactId], { chatId: 'other-chat' }, 409],
      [['missing'], original, 409],
      [[id, 'missing'], original, 409],
      [[id, 'artifact:' + file.artifactId], original, 409],
    ].entries()) {
      const res = await h.edit(prompt, ids, 'deny-' + index, options);
      assert.equal(res.status, status, String(index));
      await res.arrayBuffer();
    }
    assert.deepEqual(h.counts, before);
    assert.equal(h.db.rows.length, 4);
  });

  await t.test('ambiguity, absent text, overlap and unsupported requests deliver no artifact or model fallback', async () => {
    for (const [index, [text, source]] of [
      [ambiguous, id],
      ['Resalta «No existe» en el PDF', id],
      [prompt, 'artifact:' + file.artifactId],
      ['Resalta «Meta de ventas» en la página 1 y elimina la 2 del PDF', id],
    ].entries()) {
      const bad = (await frames(await h.edit(text, [source], 'uncertain-' + index, original))).at(-1);
      assert.equal(bad.ok, false, String(index));
      assert.equal(bad.code, 'PDF_HIGHLIGHT_UNRESOLVED');
      assert.deepEqual(bad.files, []);
      assert.equal(JSON.parse(h.db.rows.at(-1).files || '[]').length, 0);
    }
    assert.deepEqual(await download(h, file), bytes);
    assert.deepEqual(await fs.readFile(h.filesDb.files.get(id).path), input);
  });
});
