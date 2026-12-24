'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fidelity = require('../src/services/document-response-fidelity');
const soffice = require('../src/services/docx-engine/soffice');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const F = require('./helpers/synthetic-word');

const one = 'La copia conserva 1 página, igual que el original.';
const two = 'El documento pasó de 1 página a 2 páginas.';
const claimed = { format: 'docx', artifactId: 'fictitious', validation: { passed: true, ok: true,
  report: { rendered: true, pagesBefore: 1, pagesAfter: 1, pageCountChanged: false } } };

test('numeric claim checks do not consume anchors needed by this or the next sentence', () => {
  for (const text of ['coste de 2 soles', 'total del día 2026-03-20', 'coste de 2 soles']) {
    const audit = fidelity.auditResponse({ response: text, signals: null });
    assert.equal(audit.unsupported, 1);
    assert.ok(audit.details[0].anchors.numbers.length || audit.details[0].anchors.dates.length);
  }
});

test('a page count in attachment text, metadata or a serialized card cannot prove a rendered copy', () => {
  const files = [{ name: 'doc.docx', extractedText: 'La copia conserva 1 página, igual que el original.', ...claimed }];
  for (const delivery of [[claimed], [{ ...claimed, validation: null }]]) {
    const audit = fidelity.auditChatResponse(one, files, delivery);
    assert.equal(audit.unsupported, 1);
    assert.equal(audit.supported, 0);
  }
  // Other conversations and generic citations keep the ordinary text audit.
  assert.equal(fidelity.auditChatResponse(one, files).supported, 1);
});

test('partial renders, failed checks and inconsistent page counters cannot establish a claim', () => {
  const { recordRenderedCopy } = require('../src/services/docx-engine/page-summary');
  const good = claimed.validation.report;
  for (const verification of [
    { ok: false, report: good },
    { ok: true, report: { ...good, rendered: false } },
    { ok: true, report: { ...good, pagesBefore: undefined } },
    { ok: true, report: { ...good, pagesAfter: 0 } },
    { ok: true, report: { ...good, pagesAfter: 1.5 } },
    { ok: true, report: { ...good, pageCountChanged: true } },
  ]) {
    const file = structuredClone(claimed);
    recordRenderedCopy({ ...file, id: file.artifactId }, verification);
    assert.equal(fidelity.auditChatResponse(one, [], [file]).unsupported, 1);
  }
});

test('only the exact pagination paragraph of the saved, independently rendered Word result is supported',
  { timeout: 120000 }, async t => {
    if (!await soffice.sofficeAvailable()) return t.skip('LibreOffice required');
    const h = await wordHttpApp();
    t.after(h.close);
    const audit = fidelity.auditChatResponse;
    const capture = t.mock.method(fidelity, 'auditChatResponse');
    const p = i => F.p(F.run('Párrafo número ' + i), '<w:spacing w:before="0" w:after="0" w:line="320" w:lineRule="exact"/>');
    const varied = F.word(F.heading('Observaciones') + Array.from({ length: 29 }, (_, i) => p(i + 1)).join(''));
    const grow = 'Revisar cada viernes y comprobar la cobertura de todos los puntos previstos. '.repeat(12).trim();
    for (const [key, input, prompt, line, after] of [
      ['same', F.word(F.heading('Resultados') + F.p(F.run('Pendiente'))),
        'En la sección «Resultados», cambia «Pendiente» por «Listo».', one, 1],
      ['more', varied, 'Inserta el párrafo «' + grow + '» después de «Observaciones».', two, 2],
    ]) {
      const id = await h.upload(input, key + '.docx');
      const done = (await frames(await h.edit(prompt, [id], key, {
        provider: 'QA-offline-provider', model: 'qa-offline-model', sourceVersion: 'attached',
      }))).at(-1);
      assert.equal(done.ok, true, done.code);
      const { report } = done.files[0].validation;
      assert.equal(report.rendered, true);
      assert.equal(report.pagesBefore, 1);
      assert.equal(report.pagesAfter, after);
      assert.equal(report.pageCountChanged, after === 2);
      const call = capture.mock.calls.at(-1);
      const [text, inputs, delivery] = call.arguments;
      assert.equal(text, done.content);
      assert.ok(text.split('\n\n').includes(line));
      assert.equal(call.result.supported, 1);
      assert.equal(call.result.unsupported + call.result.contradicted, 0);
      assert.equal(audit(text, inputs, done.files).unsupported, 1, 'wire data is not server evidence');
      assert.equal(audit(text, inputs, [{ ...delivery[0], artifactId: 'different' }]).unsupported, 1);
      assert.equal(audit(text.replace(line, after === 1 ? two : one), inputs, delivery).contradicted, 1);
      if (after === 2) {
        for (const wrong of ['El documento pasó de 2 páginas a 1 página.', 'El documento pasó de 3 páginas a 2 páginas.']) {
          assert.equal(audit(wrong, [{ extractedText: wrong }], delivery).contradicted, 1);
        }
      }
      const separate = audit('La empresa pagó ' + after + ' soles.\n\n' + line, inputs, delivery);
      assert.equal(separate.supported, 1);
      assert.equal(separate.unsupported, 1, 'never credit a separate claim with the page number');
      const adjacent = audit('coste de ' + after + ' soles\n\n' + line + '\n\ntotal de 7 euros', inputs, delivery);
      assert.equal(adjacent.supported, 1);
      assert.equal(adjacent.unsupported, 2);
      assert.equal(audit(line + ' La empresa pagó 9 soles.', inputs, delivery).unsupported, 2, 'no match inside other prose');
    }
    assert.equal(capture.mock.callCount(), 2);
  });
