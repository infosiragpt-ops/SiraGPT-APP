'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('./helpers/synthetic-word');
const { editWordDocument } = require('../src/services/docx-engine');
const soffice = require('../src/services/docx-engine/soffice');

const prompt = 'Inserta el párrafo «Revisar cada viernes.» después de «Observaciones».';
const src = F.word(F.heading('Observaciones') + F.p(F.run('Párrafo conservado')) + F.last);
const checksum = F.digest(src);
const original = 'Proyecto Atlas Observaciones Párrafo conservado Cierre';
const after = original.replace('Observaciones', 'Observaciones Revisar cada viernes.');
const view = pageTexts => ({ pages: pageTexts.length, pageTexts, text: pageTexts.join('\n') });

test('reject cropped, reordered, blank and incomplete renders even if the new sentence is visible', async () => {
  for (const [before, changed] of [
    [view([original]), view([after.replace('Párrafo conservado', '')])],
    [view([original]), view([after, ''])],
    [view([original]), view([after, 'Texto extra'])],
    [view([original]), { pages: 2, text: after, pageTexts: [after] }],
    [view([original]), view([after.replace('Párrafo conservado Cierre', 'Cierre'), 'Párrafo conservado'])],
    [view([original, 'Resto']), view([after + ' Resto'])],
  ]) {
    const r = await editWordDocument({ buffer: src, instruction: prompt,
      render: async b => b === src ? before : changed });
    assert.equal(r.ok, false, JSON.stringify(changed));
    assert.match(r.message, /páginas|contenido visible/i);
    assert.equal(r.buffer, undefined);
    assert.equal(F.digest(src), checksum);
  }
});

test('an explicit format operation must not hide existing rendered text', async () => {
  const r = await editWordDocument({ buffer: src, instruction: 'Pon en negrita «Observaciones».',
    render: async b => view([b === src ? original : 'Proyecto Atlas Observaciones']) });
  assert.equal(r.ok, false);
  assert.equal(r.verification.report.renderedContentChanged, true);
  assert.equal(F.digest(src), checksum);
});

test('a real paragraph grows onto a second page without losing original text or styles', { timeout: 40000 }, async t => {
  if (!await soffice.sofficeAvailable()) {
    if (process.env.SIRAGPT_REQUIRE_OFFICE_RENDER === '1') {
      assert.fail('SIRAGPT_REQUIRE_OFFICE_RENDER=1: LibreOffice (soffice) is required and must not skip');
    }
    return t.skip('LibreOffice required');
  }
  const p = i => F.p(F.run('Párrafo número ' + i), '<w:spacing w:before="0" w:after="0" w:line="320" w:lineRule="exact"/>');
  const input = F.word(F.heading('Observaciones') + Array.from({ length: 29 }, (_, i) => p(i+1)).join(''));
  const hash = F.digest(input);
  const value = 'Revisar cada viernes y comprobar la cobertura de todos los puntos previstos. '.repeat(12).trim();
  const out = await editWordDocument({ buffer: input, instruction: prompt.replace('Revisar cada viernes.', value) });
  assert.equal(out.ok, true, out.message);
  const report = out.verification.report;
  assert.equal(report.pagesBefore, 1);
  assert.equal(report.pagesAfter, 2);
  assert.equal(report.renderedContentVerified, true);
  assert.equal(report.pageCountChanged, true);
  const result = F.preserved(input, out.buffer, hash);
  const paragraphs = result.paragraphs.slice();
  assert.deepEqual(paragraphs.splice(2,1), [value]);
  assert.deepEqual(paragraphs, F.inspect(input).paragraphs);
});
