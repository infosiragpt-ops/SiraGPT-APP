'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PizZip = require('pizzip');
const { Document, ImageRun, Paragraph, Header, Footer, Packer } = require('docx');
const sharp = require('sharp');
const adapter = require('../src/services/document-editing/docx-image-adapter');
const { INTERNAL, tryGenerateSourcePreservingDocumentEdit } = require('../src/services/source-preserving-document-edit');

const raster = (format, background = '#009955') =>
  sharp({ create: { width: 24, height: 20, channels: 3, background } }).toFormat(format).toBuffer();
const doc = 'word/document.xml';
const rels = 'word/_rels/document.xml.rels';
const save = zip => zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });

async function fixture() {
  const red = await raster('png', '#cc1122');
  const image = name => new Paragraph({ children: [new ImageRun({
    type: 'png', data: red, transformation: { width: 49, height: 25 },
    altText: { title: name, description: name, name },
  })] });
  const input = await Packer.toBuffer(new Document({ sections: [{
    headers: { default: new Header({ children: [image('H1'), image('H2')] }) },
    footers: { default: new Footer({ children: [image('F1'), image('F2')] }) },
    children: [new Paragraph('Control'), image('A'), image('B')],
  }] }));
  return { input, red };
}

for (const [kind, index] of [['png', 0], ['jpeg', 3], ['recolor', 4]]) {
  test('isolates one ' + kind + ' across reused drawing ids, rIds and media in Word stories', async () => {
    const { input, red } = await fixture();
    const original = Buffer.from(input);
    const before = adapter.listDocxImages(input);
    assert.deepEqual(before.map(image => image.altText), ['A', 'B', 'H1', 'H2', 'F1', 'F2']);
    assert.equal(new Set(before.map(image => image.partName)).size, 1);
    assert.equal(before[0].relId, before[1].relId);
    assert.equal(before[2].relId, before[4].relId);
    const replacementBytes = await raster(kind === 'jpeg' ? kind : 'png');
    const result = kind === 'recolor'
      ? await adapter.recolorDocxImage({ buffer: input, imageIndex: index, color: '#0044CC' })
      : adapter.replaceDocxImage({ buffer: input, imageIndex: index, replacementBytes, replacementMime: 'image/' + kind });
    const after = adapter.listDocxImages(result.buffer);
    assert.equal(after.length, before.length);
    for (const [i, photo] of after.entries()) {
      assert.equal(photo.altText, before[i].altText);
      assert.equal(photo.scope, before[i].scope);
      assert.equal(photo.widthMm, before[i].widthMm);
      assert.equal(photo.heightMm, before[i].heightMm);
      if (i !== index) {
        assert.ok(photo.bytes.equals(red));
        assert.equal(photo.relId, before[i].relId);
      } else {
        assert.notEqual(photo.relId, before[i].relId);
        assert.equal(photo.partName, result.newPartName);
        assert.ok(!photo.bytes.equals(red));
        if (kind !== 'recolor') assert.ok(photo.bytes.equals(replacementBytes));
      }
    }
    const source = new PizZip(input), output = new PizZip(result.buffer);
    for (const [name, file] of Object.entries(source.files)) {
      if (file.dir || [before[index].part, before[index].relsPath, '[Content_Types].xml'].includes(name)) continue;
      assert.ok(output.file(name).asNodeBuffer().equals(file.asNodeBuffer()), name);
    }
    assert.ok(input.equals(original));
  });
}

test('clarifies ambiguous scope, impossible or multiple ordinals and multiple new assets', async () => {
  const { input } = await fixture();
  const image = { buffer: await raster('png'), mimeType: 'image/png' };
  const images = adapter.listDocxImages(input);
  const resolve = text => INTERNAL.resolveImageEditTargetIndex(images, text);
  assert.equal(resolve('segunda imagen del encabezado'), 3);
  assert.equal(resolve('última foto del pie de página'), 5);
  assert.equal(resolve('figura 2 del cuerpo'), 1);
  for (const requestText of [
    'Reemplaza la imagen del encabezado', 'Reemplaza la imagen del pie de página',
    'Reemplaza la imagen 3 del encabezado', 'Reemplaza la imagen 0',
    'Reemplaza la primera y segunda imagen', 'Reemplaza la imagen 1 y 2',
    'Reemplaza la primera imagen del encabezado y pie de página', 'Reemplaza la foto de la primera página',
  ]) {
    const answer = await INTERNAL.runDocxImageEditFlow({
      input, imageEdit: { kind: 'replace_image' }, requestText, assetFiles: [image],
    });
    assert.equal(answer.clarification, true, requestText);
    assert.equal(answer.buffer, undefined);
  }
  const answer = await INTERNAL.runDocxImageEditFlow({
    input, imageEdit: { kind: 'replace_image' }, requestText: 'Reemplaza la primera imagen', assetFiles: [image, image],
  });
  assert.match(answer.message, /una sola imagen/);
  assert.equal(answer.buffer, undefined);
});

test('the final proof follows the selected drawing, even when an orphan still has the expected bytes', async () => {
  const { input } = await fixture();
  const edited = await INTERNAL.runDocxImageEditFlow({
    input, imageEdit: { kind: 'replace_image' }, requestText: 'Reemplaza la segunda imagen del cuerpo',
    assetFiles: [{ buffer: await raster('png'), mimeType: 'image/png' }],
  });
  assert.ok(edited.buffer, edited.message);
  const verify = bytes => INTERNAL.validateDocxOperationCriteria(bytes, edited.operations, { beforeBuffer: input });
  assert.equal(verify(edited.buffer).passed, true);
  const zip = new PizZip(edited.buffer);
  zip.file(doc, new PizZip(input).file(doc).asText());
  assert.ok(zip.file(edited.operations[0].checkPartName));
  assert.equal(verify(save(zip)).passed, false);
});

test('chat rejects unchanged, mislabeled and truncated bitmap payloads without a result', async () => {
  const { input, red } = await fixture();
  const green = await raster('png');
  for (const [buffer, mimeType] of [[red, 'image/png'], [green, 'image/jpeg'], [green.subarray(0, 32), 'image/png']]) {
    const answer = await INTERNAL.runDocxImageEditFlow({
      input, imageEdit: { kind: 'replace_image' }, requestText: 'Reemplaza la primera imagen', assetFiles: [{ buffer, mimeType }],
    });
    assert.equal(answer.clarification, true);
    assert.equal(answer.buffer, undefined);
  }
});

test('protected Word settings and duplicate relationship ids fail before a replacement', async () => {
  const { input } = await fixture();
  const original = Buffer.from(input);
  const png = await raster('png');
  const replace = zip => adapter.replaceDocxImage({ buffer: save(zip), imageIndex: 0, replacementBytes: png, replacementMime: 'image/png' });
  for (const guard of ['<w:trackRevisions/>', '<w:documentProtection w:enforcement="1"/>']) {
    const zip = new PizZip(input);
    const settings = 'word/settings.xml';
    zip.file(settings, zip.file(settings).asText().replace('</w:settings>', guard + '</w:settings>'));
    assert.throws(() => replace(zip));
  }
  const ambiguous = new PizZip(input);
  ambiguous.file(rels, ambiguous.file(rels).asText().replace('Id="rId2"', 'Id="rId1"'));
  assert.throws(() => replace(ambiguous), /ambiguas/);
  assert.ok(input.equals(original));
});

test('source-preserving chat saves only the second header photo and checks the actual attached JPEG', async t => {
  const { input, red } = await fixture();
  const jpg = await raster('jpeg');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-photos-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  function file(id, filename, mimeType, data) {
    const source = path.join(tmp, filename);
    fs.writeFileSync(source, data);
    return { id, userId: 'qa', filename, originalName: filename, path: source, mimeType, size: data.length };
  }
  const files = [
    file('doc', 'qa.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', input),
    file('asset', 'qa.jpg', 'image/jpeg', jpg),
  ];
  const prompt = 'Reemplaza la segunda imagen del encabezado por la imagen adjunta.';
  const result = await tryGenerateSourcePreservingDocumentEdit({
    prisma: {
      file: { findMany: async () => files },
      message: { findMany: async () => [] }, generatedArtifact: { findMany: async () => [] },
    },
    userId: 'qa', chatId: 'qa-chat', fileIds: ['doc', 'asset'], prompt, displayPrompt: prompt,
  });
  assert.equal(result?.format, 'docx', result?.message);
  assert.equal(result.validation.passed, true);
  const proof = result.validation.details.operationCriteria.find(check => check.id === 'image_replaced');
  assert.equal(proof?.passed, true);
  const images = adapter.listDocxImages(fs.readFileSync(result.artifact.path));
  assert.equal(images[3].altText, 'H2');
  assert.ok(images.every((image, index) => image.bytes.equals(index === 3 ? jpg : red)));
  assert.ok(fs.readFileSync(files[0].path).equals(input));
});
