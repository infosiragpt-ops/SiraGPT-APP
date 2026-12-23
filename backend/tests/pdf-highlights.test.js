'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument, StandardFonts, PDFDict, PDFName, PDFHexString, PDFArray, degrees } = require('pdf-lib');
const editor = require('../src/services/source-preserving-document-edit');
const { validateEditedPdf } = require('../src/services/doc-agent/pdf-output-validation');

const instruction = 'Resalta en verde la segunda aparición de «Meta de ventas» en la página 2 del PDF y añade el comentario «Revisar la cifra 🧭».';
const file = { id: 'f', userId: 'u', originalName: 'Plan.pdf', filename: 'Plan.pdf', mimeType: 'application/pdf' };
const key = PDFName.of;

async function plan({ rotate = 0, protect, x = 56 } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const cover = pdf.addPage([405, 660]);
  cover.drawText('Meta de ventas', { font, x: 34, y: 400, size: 12 });
  const page = pdf.addPage([480, 680]);
  page.setCropBox(20, 30, 436, 600);
  page.setRotation(degrees(rotate));
  page.drawText('Control', { font, x: 45, y: 240, size: 16 });
  page.drawText('Meta de ventas  /  Meta de ventas', { font, x, y: 351, size: 16 });
  if (protect) pdf.catalog.set(key(protect), key('Fixture'));
  return Buffer.from(await pdf.save());
}

async function throughChat(t, input, prompt = instruction) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-mark-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, file.filename);
  await fs.writeFile(source, input);
  const prisma = {
    file: { async findMany() { return [{ ...file, path: source, size: input.length }]; } },
    generatedArtifact: { async findMany() { return []; } },
    message: { async findMany() { return []; } },
  };
  const result = await editor.tryGenerateSourcePreservingDocumentEdit({
    prisma, userId: 'u', chatId: 'chat-1', fileIds: [file.id], prompt, displayPrompt: prompt,
  });
  assert.ok((await fs.readFile(source)).equals(input));
  return result;
}

async function marked(t, input, prompt) {
  const result = await throughChat(t, input, prompt);
  assert.equal(result?.format, 'pdf');
  assert.equal(result?.clarification, undefined, result?.message);
  assert.equal(result.validation?.passed, true);
  assert.match(result.file.filename, /resaltado\.pdf$/);
  return fs.readFile(result.artifact.path);
}

test('a readable, byte-different output alone does not prove that the requested phrase was marked', async () => {
  const source = await plan();
  const changed = Buffer.concat([source, Buffer.from('\n% Added a comment\n')]);
  const proof = await validateEditedPdf({ originalBuffer: source, editedBuffer: changed, instruction });
  assert.equal(proof.ok, false);
});

test('quoted commands and comments cannot become page operations', () => {
  for (const request of [instruction, 'En el PDF resalta «Borra la página 1» en azul.',
    'Resalta «Meta de ventas» con el comentario «Gira la página 1» en la página 2.']) {
    assert.equal(editor.parsePdfEditRequest(request)?.kind, 'pdf_highlight');
    assert.equal(editor.isSourcePreservingEditRequest(request, [file]), true);
  }
  assert.equal(editor.isSourcePreservingEditRequest('Resalta «Mayo» en la página 2 del PDF.', ['f']), true);
  for (const request of ['Resume el informe y resalta sus tres conclusiones.', '¿Cómo resalto una frase en PDF?', 'No resaltes «Enero».']) {
    assert.equal(editor.parsePdfEditRequest(request), null);
  }
});

for (const rotate of [0, 90, 180, 270]) {
  test('chat writes only the second phrase of the second page with native geometry at ' + rotate, async t => {
    const source = await plan({ rotate });
    const output = await marked(t, source, instruction);
    const after = await PDFDocument.load(output);
    const page = after.getPage(1);
    assert.equal(page.getRotation().angle, rotate);
    assert.equal(after.getPage(0).node.Annots()?.size() || 0, 0);
    assert.equal(page.node.Annots().size(), 1);
    const annotation = page.node.Annots().lookup(0, PDFDict);
    assert.equal(annotation.lookup(key('Subtype')), key('Highlight'));
    assert.equal(annotation.get(key('P')), page.ref);
    assert.equal(annotation.lookup(key('Contents'), PDFHexString).decodeText(), 'Revisar la cifra 🧭');
    assert.deepEqual(annotation.lookup(key('C'), PDFArray).asArray().map(Number), [.17, .85, .51]);
    const [x, y, right, top] = annotation.lookup(key('Rect'), PDFArray).asArray().map(Number);
    const font = await after.embedFont(StandardFonts.Helvetica);
    const start = 56 + font.widthOfTextAtSize('Meta de ventas  /  ', 16);
    assert.ok(Math.abs(x - start) < 1 && Math.abs(right - start - font.widthOfTextAtSize('Meta de ventas', 16)) < 1, [x, right, start].join(','));
    assert.ok(y < 351 && y > 344 && top > 360 && top < 369);
    const proof = await validateEditedPdf({ originalBuffer: source, editedBuffer: output, instruction });
    assert.equal(proof.reason, 'pdf_highlight_verified');
    assert.equal(proof.ok, true);
  });
}

test('missing, ambiguous, clipped, unsupported or conflicting requests never write a partial result', async t => {
  const source = await plan();
  for (const [input, prompt] of [
    [source, 'Resalta «Meta de ventas» en el PDF.'],
    [source, instruction.replace('segunda', 'quinta')],
    [source, 'Resalta la séptima frase «Control» en la página 2 del PDF.'],
    [source, instruction.replace('Meta de ventas', 'Falta')],
    [source, instruction.replace('verde', 'rojo')],
    [source, instruction + ' También borra la página 1.'],
    [await plan({ protect: 'Perms' }), instruction],
    [await plan({ protect: 'OpenAction' }), instruction],
    [await plan({ x: 343 }), instruction],
  ]) {
    const result = await throughChat(t, input, prompt);
    assert.equal(result?.clarification, true, prompt);
    assert.equal(result?.artifact, null);
    assert.equal(result?.file, null);
    assert.equal(result.validation.passed, false);
  }
});


test('proof rejects the correct mark on the wrong phrase, missing note, wrong color, and a changed appearance', async t => {
  const source = await plan();
  const output = await marked(t, source, instruction);
  for (const request of [instruction.replace('segunda', 'primera'), instruction.replace('verde', 'azul'),
    instruction.replace('Revisar la cifra 🧭', 'Diferente')]) {
    assert.equal((await validateEditedPdf({ originalBuffer: source, editedBuffer: output, instruction: request })).ok, false);
  }
  for (const change of ['appearance', 'unrelated', 'invisible']) {
    const copy = await PDFDocument.load(output, { updateMetadata: false });
    const item = copy.getPage(1).node.Annots().lookup(0, PDFDict);
    if (change === 'appearance') item.delete(key('AP'));
    if (change === 'unrelated') copy.getPage(0).drawText('unplanned', { x: 48, y: 290 });
    if (change === 'invisible') item.set(key('F'), copy.context.obj(2));
    const editedBuffer = Buffer.from(await copy.save());
    const proof = await validateEditedPdf({ originalBuffer: source, editedBuffer, instruction });
    assert.equal(proof.ok, false, change);
  }
});

test('all is explicit, re-highlighting is refused and another mark preserves the first', async t => {
  const input = await plan();
  const every = await marked(t, input, 'Resalta todas las apariciones de «Meta de ventas» en el PDF.');
  const after = await PDFDocument.load(every);
  assert.deepEqual(after.getPages().map(page => page.node.Annots().size()), [1, 2]);
  const duplicate = await throughChat(t, every);
  assert.equal(duplicate.clarification, true);
  const extra = await marked(t, every, 'Highlight "Control" on page 2 in blue.');
  const all = await PDFDocument.load(extra);
  assert.deepEqual(all.getPages().map(page => page.node.Annots().size()), [1, 3]);
});

test('an exact PDF request cannot borrow history or start a planner for a missing input', async () => {
  const forbidden = () => { throw new Error('must not invoke another service'); };
  const prisma = { file: { findMany: async () => [] }, message: { findMany: forbidden },
    generatedArtifact: { findMany: forbidden } };
  for (const fileIds of [['missing'], [], ['one', 'two']]) {
    const response = await editor.tryGenerateSourcePreservingDocumentEdit({
      prisma, userId: 'u', chatId: 'c', fileIds, prompt: instruction, llm: { client: forbidden },
    });
    assert.equal(response?.clarification, true);
    assert.equal(response?.artifact, null);
    assert.equal(response?.validation?.passed, false);
  }
});
