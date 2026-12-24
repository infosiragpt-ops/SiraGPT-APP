'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const F = require('./helpers/synthetic-word');
const { verifyEditedDocx, diffCount } = require('../src/services/docx-engine/verify');
const { verifyContentChanged } = require('../src/services/document-editing/edit-output-proof');
const { createDocxSession } = require('../src/services/docx-engine/session');

function patch(input, mutate) {
  const zip = new PizZip(input);
  const before = zip.file(F.PART).asText();
  const after = mutate(before);
  assert.notEqual(after, before);
  zip.file(F.PART, after);
  return zip.generate({ type: 'nodebuffer' });
}
const verify = (originalBuffer, editedBuffer, options) => verifyEditedDocx({
  originalBuffer, editedBuffer, changedParts: [F.PART], ...options,
});
const paragraph = n => F.p(F.run('Bloque de control ' + n, n % 2 ? '<w:b/>' : '<w:i/>'));
const document40 = F.word(Array.from({ length: 39 }, (_, i) => paragraph(i)).join(''));
const truncated = patch(document40, s => s.slice(0, s.indexOf(paragraph(1))) + s.slice(s.lastIndexOf('<w:sectPr>')));

test('reopened Word must reject truncation even when a requested value survives and pages are unchanged', async () => {
  assert.equal(F.inspect(document40).paragraphs.length, 40);
  assert.equal(F.inspect(truncated).paragraphs.length, 2);
  const result = await verify(document40, truncated, {
    expectedValues: ['Bloque de control 0'],
    originalRender: async () => ({ pages: 1, text: 'Bloque de control 0' }),
    render: async () => ({ pages: 1, text: 'Bloque de control 0' }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.report.preservationError, 'paragraph_loss');
});

test('AgentRunner output guard rejects office package truncation', () => {
  const result = verifyContentChanged(document40, truncated, 'docx');
  assert.equal(result.passed, false);
  assert.equal(result.reason, 'paragraph_loss');
});

test('compare every section including intermediate page margins and breaks', async () => {
  const mid = '<w:sectPr><w:pgMar w:left="1122"/></w:sectPr>';
  const input = F.word(F.p(F.run('Fin de la primera sección'), mid) + paragraph(2));
  const corrupted = patch(input, s => s.replace('1122', '1123'));
  assert.equal((await verify(input, corrupted)).ok, false);
  assert.equal(verifyContentChanged(input, corrupted, 'docx').passed, false);
});

test('above four million comparisons a disjoint 2100 × 2100 diff has 2100 changes, never zero', () => {
  const before = Array.from({ length: 2100 }, (_, i) => 'Antes ' + i);
  const after = before.map((_, i) => 'Después ' + i);
  assert.equal(diffCount(before, after).changed, 2100);
  assert.equal(diffCount(before, before.slice(0, 5).concat(['Inserción'], before.slice(5))).changed, 1);
});

test('a dense diff beyond the budget is inconclusive and blocks both verifiers', async () => {
  const repeated = Array(2100).fill(paragraph(3)).join('');
  const original = F.word(paragraph(0) + repeated + paragraph(1));
  const modified = F.word(paragraph(2) + repeated + paragraph(4));
  const result = await verify(original, modified);
  assert.equal(result.ok, false);
  assert.equal(result.report.preservationError, 'incomplete_diff');
  assert.equal(verifyContentChanged(original, modified, 'docx').passed, false);
});

test('the word table keeps grid, properties, original styling, unaffected cells and content outside the target', async () => {
  const input = F.word(F.table() + F.last);
  const originalHash = F.digest(input);
  const session = createDocxSession(input);
  session.apply('set_cell', { cell: 't0.r1.c1', text: 'Completado' });
  const output = session.save();
  const doc = F.preserved(input, output, originalHash);
  assert.equal(doc.xml, F.inspect(input).xml.replace('Pendiente', 'Completado'));
  for (const mutate of [
    s => s.replace('FFFFFF', 'EAEAEA'), s => s.replace('2900', '2901'),
    s => s.replace('w:val="single"', 'w:val="double"'),
    s => s.replace('<w:tr>', '<w:tr><w:trPr><w:cantSplit/></w:trPr>'),
  ]) {
    const result = await verify(input, patch(output, mutate));
    assert.equal(result.ok, false);
    assert.equal(result.report.tableChanged, true);
  }
});

const { editWordDocument } = require('../src/services/docx-engine');
const { bodySectPr } = require('../src/services/docx-engine/verify');
const { requestTouchesPageSetup } = require('../src/services/docx-engine/agent');
const edit = (buffer, instruction) => editWordDocument({ buffer, instruction, render: null, client: null });
const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const numbered = (format = 'decimal') => F.word([1, 2, 3].map(n => F.p(F.run('Acción ' + n),
  '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="6"/></w:numPr>')).join('') + F.last, { extras: {
  'word/numbering.xml': '<w:numbering xmlns:w="' + wordNs + '"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="' + format +
    '"/><w:lvlText w:val="' + (format === 'bullet' ? '•' : '%1.') + '"/></w:lvl></w:abstractNum><w:num w:numId="6"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
} });

test('no same-page reordering, missing list level, paragraph loss after insertion or distant deletions', async () => {
  const list = numbered();
  const large = F.word(Array.from({ length: 2100 }, (_, i) => paragraph(i)).join(''));
  const small = F.word(paragraph(0) + paragraph(1) + paragraph(2) + F.last);
  for (const [input, mutation] of [
    [small, s => s.replace(paragraph(0) + paragraph(1), paragraph(1) + paragraph(0))],
    [large, s => s.replace(paragraph(2066), '')],
    [list, s => s.replace('w:ilvl w:val="0"', 'w:ilvl w:val="1"')],
    [list, s => s.replace('w:numId w:val="6"', 'w:numId w:val="7"')],
    [small, s => s.replace(paragraph(0), paragraph(8) + paragraph(0)).replace(paragraph(2), '')],
    [small, s => s.replace(paragraph(0), paragraph(8) + paragraph(0)).replace(paragraph(2), '').replace(F.last, '')],
  ]) {
    const out = patch(input, mutation);
    assert.equal((await verify(input, out)).ok, false);
    assert.equal(verifyContentChanged(input, out, 'docx').passed, false);
  }
});

test('sections are compared semantically and the final section includes nested revision data', async () => {
  const input = F.word(paragraph(1));
  const order = patch(input, s => s.replace('w:w="11906" w:h="16838"', 'w:h="16838" w:w="11906"')
    .replace('Bloque de control 1', 'Nuevo texto'));
  assert.equal((await verify(input, order)).ok, true);
  const nested = patch(input, s => s.replace('</w:sectPr>', '<w:sectPrChange w:id="1"><w:sectPr><w:pgMar w:top="1"/></w:sectPr></w:sectPrChange></w:sectPr>'));
  assert.match(bodySectPr(F.inspect(nested).xml), /<\/w:sectPrChange><\/w:sectPr>$/);
  assert.equal((await verify(input, nested)).ok, false);
  assert.equal(requestTouchesPageSetup('Agrega una columna a la tabla de una carta'), false);
  assert.equal(requestTouchesPageSetup('Conserva los márgenes y agrega la columna Estado'), false);
  assert.equal(requestTouchesPageSetup('Inserta un salto de sección después del índice'), true);
});

test('an explicit unique paragraph removal is authorized by the original and exact remaining body only', async () => {
  const input = F.word(paragraph(0) + paragraph(1) + F.last);
  const hash = F.digest(input);
  const request = 'Elimina el párrafo «Bloque de control 1». Conserva el resto.';
  const out = await edit(input, request);
  assert.ok(out.ok, out.message);
  assert.equal(F.preserved(input, out.buffer, hash).xml, F.inspect(input).xml.replace(paragraph(1), ''));
  assert.equal(verifyContentChanged(input, out.buffer, 'docx', request).passed, true);
  assert.equal(verifyContentChanged(input, out.buffer, 'docx', 'Elimina el párrafo «Bloque de control 0».').passed, false);
  assert.equal(verifyContentChanged(input, patch(out.buffer, s => s.replace(paragraph(0), '')), 'docx', request).passed, false);
  assert.equal((await edit(F.word(paragraph(1) + paragraph(1) + F.last), request)).ok, false);
  assert.equal((await edit(input, 'Elimina el párrafo «Observación final & límites.».')).ok, false);
});

test('requested section break preserves setup, text and layout outside the boundary', async () => {
  const input = F.word(paragraph(0) + paragraph(1) + F.last);
  const hash = F.digest(input);
  const out = await edit(input, 'Inserta un salto de sección de página siguiente después del párrafo «Bloque de control 0».');
  assert.ok(out.ok, out.message);
  const after = F.preserved(input, out.buffer, hash);
  assert.deepEqual(after.paragraphs, F.inspect(input).paragraphs);
  assert.equal(after.nodes('sectPr').length, 2);
  assert.equal(after.nodes('type', after.nodes('p')[1])[0].getAttribute('w:val'), 'nextPage');
  assert.equal(after.xml.replace(/<w:sectPr>.*?<\/w:sectPr>/, ''), F.inspect(input).xml);
  assert.equal((await verify(input, out.buffer)).ok, false);
});

test('direct single bullet list can become automatic decimal numbering without changing old definitions or other content', async () => {
  const input = numbered('bullet');
  const hash = F.digest(input);
  const result = await edit(input, 'Convierte las viñetas en una lista numerada. Conserva el resto.');
  assert.ok(result.ok, result.message);
  const after = F.inspect(result.buffer);
  const before = F.inspect(input);
  assert.equal(hash, F.digest(input));
  assert.equal(after.xml.replace(/w:numId w:val="7"/g, 'w:numId w:val="6"'), before.xml);
  assert.equal(after.nodes('numId').length, 3);
  const numbering = after.zip.file('word/numbering.xml').asText();
  assert.match(numbering, /w:numFmt w:val="decimal"/);
  assert.match(numbering, /w:numFmt w:val="bullet"/);
  assert.match(numbering, /w:num w:numId="7"/);
  for (const key of Object.keys(before.zip.files)) if (![F.PART, 'word/numbering.xml'].includes(key))
    assert.deepEqual(after.zip.file(key).asNodeBuffer(), before.zip.file(key).asNodeBuffer());
  assert.equal((await verify(input, result.buffer)).ok, false);
});

test('automatic list label is resolved to the correct item, never confused with the literal text of a different point', async () => {
  const input = numbered();
  const edited = patch(input, s => s.replace('Acción 2', 'Nuevo'));
  for (const [claim, ok] of [['2. Nuevo', true], ['3. Nuevo', false], ['2. No figura', false]]) {
    const result = await verify(input, edited, { expectedValues: [claim] });
    assert.equal(result.ok, ok, claim);
  }
  const bullets = numbered('bullet');
  assert.equal((await verify(bullets, patch(bullets, s => s.replace('Acción 2', 'Nuevo')), { expectedValues: ['2. Nuevo'] })).ok, false);
});

test('field on a large page remains editable and no run outside it changes', async () => {
  const original = F.word(Array.from({ length: 300 }, (_, i) => paragraph(i)).join('') + F.last);
  const result = await edit(original, 'Cambia «control 263» por «control especial» en el párrafo que contiene «Bloque de control 263».');
  assert.equal(result.ok, true, result.message);
  assert.equal(F.preserved(original, result.buffer, F.digest(original)).xml, F.inspect(original).xml.replace('control 263', 'control especial'));
});
