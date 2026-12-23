'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PizZip = require('pizzip');
const PptxGenJS = require('pptxgenjs');
const sharp = require('sharp');
const adapter = require('../src/services/document-editing/pptx-adapter');
const { tryGenerateSourcePreservingDocumentEdit } = require('../src/services/source-preserving-document-edit');

const image = (format, background = '#008040') =>
  sharp({ create: { width: 40, height: 30, channels: 3, background } }).toFormat(format).toBuffer();
const save = zip => zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
const slide = 'ppt/slides/slide2.xml';
const slideRels = 'ppt/slides/_rels/slide2.xml.rels';

async function deck(repeat = false) {
  const before = await image('png', '#cc0000');
  const pptx = new PptxGenJS();
  for (const n of [1, 2]) {
    const page = pptx.addSlide();
    page.addNotes('Nota de la diapositiva ' + n);
    page.addImage({ data: 'data:image/png;base64,' + before.toString('base64'), x: 1, y: 1, w: 2, h: 2 });
  }
  const zip = new PizZip(await pptx.write({ outputType: 'nodebuffer' }));
  // Reproduce producers that deduplicate media across slides and reuse a
  // single rId for multiple appearances on one slide (e.g. python-pptx).
  zip.file(slideRels, zip.file(slideRels).asText().replace('image-2-1.png', 'image-1-1.png'));
  zip.remove('ppt/media/image-2-1.png');
  if (repeat) {
    const text = zip.file(slide).asText();
    const extra = text.match(/<p:pic>[\s\S]*?<\/p:pic>/)[0]
      .replace(/cNvPr id="\d+"/, 'cNvPr id="91"').replace('x="914400"', 'x="4000000"');
    zip.file(slide, text.replace('</p:spTree>', extra + '</p:spTree>'));
  }
  return { buffer: save(zip), before };
}

for (const format of ['png', 'jpeg', 'recolor']) {
  test('only the selected occurrence changes across shared parts and rIds: ' + format, async () => {
    const { buffer, before } = await deck(true);
    const snapshot = Buffer.from(buffer);
    const bytes = await image(format === 'jpeg' ? 'jpeg' : 'png');
    const result = format === 'recolor'
      ? await adapter.recolorPptxImage({ buffer, imageIndex: 1, color: '#0066CC' })
      : await adapter.replacePptxImage({ buffer, imageIndex: 1, replacementBytes: bytes, replacementMime: 'image/' + format });
    const [other, edited, sibling] = adapter.listPptxImages(result.buffer);
    assert.ok(other.bytes.equals(before) && sibling.bytes.equals(before));
    assert.ok(!edited.bytes.equals(before));
    if (format !== 'recolor') assert.ok(edited.bytes.equals(bytes));
    assert.equal(result.checkPartName, edited.partName);
    assert.notEqual(sibling.relId, edited.relId);
    assert.equal(sibling.id, '91');
    const original = new PizZip(buffer), saved = new PizZip(result.buffer);
    for (const [name, file] of Object.entries(original.files)) {
      if (file.dir || [slide, slideRels, '[Content_Types].xml'].includes(name)) continue;
      assert.ok(saved.file(name).asNodeBuffer().equals(file.asNodeBuffer()), name);
    }
    assert.ok(buffer.equals(snapshot));
  });
}

test('protected picture, mismatched format, no change and ambiguous references fail closed', async () => {
  const { buffer, before } = await deck();
  const bytes = await image('png');
  const replace = (input, replacementBytes = bytes, replacementMime = 'image/png') =>
    adapter.replacePptxImage({ buffer: input, imageIndex: 1, replacementBytes, replacementMime });
  await assert.rejects(replace(buffer, bytes, 'image/jpeg'), /formato/);
  await assert.rejects(replace(buffer, before), /no ha cambiado/);
  const zip = new PizZip(buffer);
  zip.file(slide, zip.file(slide).asText().replace('<a:picLocks ', '<a:picLocks noSelect="1" '));
  await assert.rejects(replace(save(zip)), /protegida/);
  zip.file(slideRels, zip.file(slideRels).asText().replace('Id="rId2"', 'Id="rId1"'));
  await assert.rejects(replace(save(zip)), /ambiguas/);
});

test('source-preserving chat verifies a JPEG replacement on the correct slide and keeps the original', async t => {
  const { buffer, before } = await deck();
  const bytes = await image('jpeg');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-photo-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const files = [];
  function attach(name, mimeType, data) {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, data);
    files.push({ id: 'file-' + files.length, userId: 'qa', filename: name, originalName: name, mimeType,
      size: data.length, path: file });
  }
  attach('deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer);
  attach('verde.jpg', 'image/jpeg', bytes);
  const prompt = 'Reemplaza la imagen de la diapositiva 2 por la imagen adjunta.';
  const run = (request = prompt) => tryGenerateSourcePreservingDocumentEdit({
    prisma: {
      file: { findMany: async () => files },
      message: { findMany: async () => [] }, generatedArtifact: { findMany: async () => [] },
    },
    userId: 'qa', chatId: 'qa-chat', fileIds: files.map(f => f.id), prompt: request, displayPrompt: request,
  });
  const result = await run();
  assert.equal(result?.format, 'pptx', result?.message);
  assert.equal(result.validation.passed, true);
  const proof = result.validation.details.operationCriteria.find(c => c.id === 'pptx_image_replaced');
  assert.equal(proof?.passed, true);
  const [other, edited] = adapter.listPptxImages(fs.readFileSync(result.artifact.path));
  assert.ok(other.bytes.equals(before) && edited.bytes.equals(bytes));
  assert.equal(proof.details.partName, edited.partName);
  assert.ok(fs.readFileSync(files[0].path).equals(buffer));

  for (const ambiguous of [
    'Reemplaza la imagen 2 de la diapositiva 1 por la adjunta.',
    'Reemplaza la primera y segunda imagen de la diapositiva 1 por la adjunta.',
    'Reemplaza la imagen 0 de la diapositiva 2 por la adjunta.',
    'Reemplaza la imagen 1 y 2 de la diapositiva 2 por la adjunta.',
  ]) {
    const denied = await run(ambiguous);
    assert.equal(denied?.clarification, true, ambiguous + " " + JSON.stringify([denied?.content, denied?.message, denied?.format, denied?.ok]));
    assert.ok(!denied.artifact);
  }

  const { buffer: repeated } = await deck(true);
  fs.writeFileSync(files[0].path, repeated);
  files[0].size = repeated.length;
  for (const request of [
    'Reemplaza la segunda imagen de la diapositiva 2 por la imagen adjunta.',
    'En la segunda diapositiva reemplaza la imagen 2 por la adjunta.',
    'Replace the last picture on slide 2 with the attached image.',
  ]) {
    const selected = await run(request);
    assert.equal(selected?.format, 'pptx', selected?.content || request);
    assert.equal(selected.validation.passed, true);
    const images = adapter.listPptxImages(fs.readFileSync(selected.artifact.path));
    assert.deepEqual(images.map(img => img.bytes), [before, before, bytes]);
    assert.match(selected.content, /imagen 2 de la diapositiva 2/);
    assert.ok(fs.readFileSync(files[0].path).equals(repeated));
  }

  fs.writeFileSync(files[0].path, buffer);
  files[0].size = buffer.length;
  attach('otra.png', 'image/png', before);
  const ambiguous = await run();
  assert.equal(ambiguous.clarification, true);
  assert.match(ambiguous.content, /una sola imagen/);
  assert.ok(!ambiguous.artifact);
});
