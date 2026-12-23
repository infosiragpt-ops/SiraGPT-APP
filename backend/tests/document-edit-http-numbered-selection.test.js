'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const PizZip = require('pizzip');
const Pptx = require('pptxgenjs');
const { JSDOM } = require('jsdom');
const { parseDocxPrecisionRequest } = require('../src/services/document-editing/docx-precision-intent');
const { parseSlideText } = require('../src/services/document-editing/slide-text-intent');
const { parseContextRequest } = require('../src/services/docx-engine/context-request');
const { localWordInstruction } = require('../src/services/document-editor/chat-document-editor');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const F = require('./helpers/synthetic-word');

const section = 'En la sección «Resultados», ';
const slide = 'En la diapositiva 2, ';
const change = 'cambia solo la 2.ª aparición de «Lima» por «Quito».';
const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

test('numeric aliases count occurrences, never alter quoted titles, labels, numerals or replacements', () => {
  const from = 'Acta n.º 002, 2.ª aparición de S.A.';
  const value = '2ª mención, n.º 012';
  const title = 'Anexo 2.ª aparición';
  for (const term of ['2ª aparición', '2.ª aparición', '2ª mención', '2.ª ocurrencia', 'ocurrencia 2',
    'aparición n.º 2', 'aparición número 2', 'coincidencia #2', 'mención nº 2', 'aparición n° 2']) {
    const line = change.replace('2.ª aparición', term).replace('Lima', from).replace('Quito', value);
    assert.deepEqual(parseDocxPrecisionRequest(line).edit, { needle: from, replacement: value, occurrence: 2 }, term);
    assert.deepEqual(parseSlideText(slide + line), { needle: from, replacement: value, occurrence: 2, slide: 2 }, term);
    assert.deepEqual(parseContextRequest(section.replace('Resultados', title) + line), [
      { kind: 'sectionReplace', section: title, occurrence: 2, from, value },
    ], term);
  }
  assert.equal(parseContextRequest('Cambia la aparición 10 de «A» por «B» en la sección «C».')[0].occurrence, 10);
  assert.equal(parseSlideText(slide + 'cambia la 2.ª imagen de «Lima» por «Quito».'), null);
  assert.equal(parseContextRequest('¿Puedes cambiar la 2.ª aparición de «A» por «B» en la sección «C»?'), null);
  assert.equal(localWordInstruction('La 2.ª.', { includeRejections: true }), false);
  for (const term of ['0ª aparición', 'aparición 0', '2.ª y la 3ª aparición', '2ª mención 3', 'aparición número 11']) {
    const line = section + change.replace('2.ª aparición', term);
    assert.equal(parseContextRequest(line), null, term);
    assert.equal(localWordInstruction(line), false, term);
    assert.equal(localWordInstruction(line, { includeRejections: true }), true, term);
  }
});

async function deck() {
  const pptx = new Pptx();
  for (let n = 1; n <= 2; n++) {
    const target = pptx.addSlide();
    target.addText([{ text: 'Lima', options: { italic: true } }, { text: ' / ' },
      { text: 'Lima', options: { bold: true } }], { x: 1, y: 1, w: 4, h: 1 });
    target.addNotes('Lima, nota de prueba ' + n);
  }
  return Buffer.from(await pptx.write({ outputType: 'nodebuffer' }));
}

// Multipart upload, real editor, HTTP stream, receipt, replay and file download.
// Session and database are synthetic. A provider lookup would have no result.
test('two native copies honor a numeric selection within a section and a slide without consulting a provider', async t => {
  let lookups = 0;
  t.mock.method(require('../src/services/ai/custom-provider-client'), 'resolveCustomConnectionForTurn', async () => {
    lookups++; return { isCustom: true, connection: null };
  });
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const save = t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact');
  const line = F.p(F.run('Lima / ', '<w:i/>') + F.run('Lima', '<w:b/>'));
  const docx = F.word(F.heading('Resultados') + line + F.heading('Conclusiones') + line);
  const pptx = await deck();
  for (const [kind, bytes, prefix, type] of [['docx', docx, section], ['pptx', pptx, slide, mime]]) {
    const id = await h.upload(bytes, 'Sintético.' + kind, type);
    const edit = async (key, text, attached = false) => {
      const token = kind + '-' + key;
      const run = () => h.edit(prefix + text, attached ? [id] : [], token, {
        provider: 'QA-offline-provider', model: 'qa-offline-model', ...(attached ? { sourceVersion: 'attached' } : {}),
      });
      const result = (await frames(await run())).at(-1);
      const counts = { ...h.counts };
      const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': token } });
      assert.equal(receipt.status, 200);
      assert.deepEqual((await receipt.json()).files, result.files);
      assert.deepEqual((await frames(await run())).at(-1).files, result.files);
      assert.deepEqual(h.counts, counts);
      return result;
    };
    const out = await edit('second', change, true);
    assert.equal(out.ok, true, out.content);
    assert.equal(out.files.length, 1);
    const { downloadUrl, validation } = out.files[0];
    const response = await h.api(downloadUrl);
    assert.equal(response.status, 200);
    const copy = Buffer.from(await response.arrayBuffer());
    assert.equal(validation.inputSha256, F.digest(bytes));
    assert.equal(validation.outputSha256, F.digest(copy));
    if (kind === 'docx') {
      assert.equal(F.preserved(bytes, copy, F.digest(bytes)).xml, F.inspect(bytes).xml
        .replace(line, F.p(F.run('Lima / ', '<w:i/>') + F.run('Quito', '<w:b/>'))));
    } else {
      const original = new PizZip(bytes);
      const current = new PizZip(copy);
      const part = 'ppt/slides/slide2.xml';
      assert.deepEqual(Object.keys(current.files).sort(), Object.keys(original.files).sort());
      for (const name of Object.keys(original.files)) if (!original.files[name].dir && name !== part)
        assert.deepEqual(current.file(name).asNodeBuffer(), original.file(name).asNodeBuffer(), name);
      const read = zip => new JSDOM(zip.file(part).asText(), { contentType: 'application/xml' }).window.document.documentElement;
      const expected = read(original);
      const text = [...expected.getElementsByTagNameNS('*', 't')].filter(node => node.textContent === 'Lima');
      assert.equal(text.length, 2);
      text[1].textContent = 'Quito';
      assert.ok(expected.isEqualNode(read(current)));
    }
    for (const [i, invalid] of [
      change.replace('Lima', 'Quito').replace('por «Quito»', 'por «Final»'),
      change.replace('2.ª aparición', 'aparición 0'),
      change.replace('2.ª aparición', '2.ª y la 3ª aparición'),
      change.replace('2.ª aparición', '2ª mención 3'),
      change.replace('«Quito».', '«Quito» en la primera aparición.'),
    ].entries()) {
      const refused = await edit('declined-' + i, invalid);
      assert.equal(refused.files.length, 0, invalid);
      assert.equal(refused.ok, false, invalid);
      assert.equal(refused.code, 'NEEDS_INPUT', invalid);
    }
    assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), bytes);
  }
  assert.equal(lookups, 0);
  assert.equal(save.mock.callCount(), 2);
});
