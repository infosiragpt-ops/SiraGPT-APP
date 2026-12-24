'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const PizZip = require('pizzip');
const { parseDocxPrecisionRequest: parse } = require('../src/services/document-editing/docx-precision-intent');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const F = require('./helpers/synthetic-word');

const change = 'Cambia solo la segunda aparición de «Pendiente» por «Listo».';
const fake = { model: 'qa-offline-model', provider: 'QA-offline-provider' };

function sample() {
  const body = ['Costa', 'Sierra', 'Selva'].map((label, i) => F.p(F.run(label + ': ') +
    F.run('Pendiente', i === 1 ? '<w:b/>' : '<w:i/>') + F.run('. Fin.') +
    (i === 1 ? '<w:r><w:footnoteReference w:id="1"/></w:r>' : ''))).join('');
  const zip = new PizZip(F.word(body));
  const relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes';
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';
  const append = (name, end, item) => zip.file(name, zip.file(name).asText().replace(end, item + end));
  append('[Content_Types].xml', '</Types>', '<Override PartName="/word/footnotes.xml" ContentType="' + type + '"/>');
  append('word/_rels/document.xml.rels', '</Relationships>', '<Relationship Id="notes" Type="' + relation + '" Target="footnotes.xml"/>');
  zip.file('word/footnotes.xml', '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:footnote w:id="1">' + F.p(F.run('Referencia sintética, página 7.')) + '</w:footnote></w:footnotes>');
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('Word binds an occurrence before the quote and never reads selectors inside the quote', () => {
  const expected = { needle: 'Pendiente', replacement: 'Listo', occurrence: 2 };
  for (const term of ['segunda aparición', 'segunda coincidencia', 'segunda ocurrencia', 'segunda mención',
    'segunda vez', 'aparición 2', 'ocurrencia número 2', 'coincidencia #2']) {
    assert.deepEqual(parse(change.replace('segunda aparición', term)), { edit: expected }, term);
  }
  assert.deepEqual(parse('En «Informe.docx», ' + change), { sourceFilename: 'Informe.docx', edit: expected });
  assert.deepEqual(parse('Cambia «Pendiente» por «Listo» en la aparición 2.'), { edit: expected });
  assert.deepEqual(parse('Cambia todas las apariciones de «Pendiente» por «Listo».'), {
    edit: { needle: 'Pendiente', replacement: 'Listo', all: true },
  });
  assert.deepEqual(parse('Reemplaza la cita «primera aparición» por «segunda aparición».'), {
    edit: { needle: 'primera aparición', replacement: 'segunda aparición' },
  });
  assert.deepEqual(parse('Cambia la segunda aparición de «A» por «B» en las notas al pie.'), {
    edit: { needle: 'A', replacement: 'B', occurrence: 2, scope: 'footnote' },
  });
  for (const term of ['aparición 0', 'segunda y tercera aparición', 'aparición 2 o 3',
    'penúltima aparición', 'aparición 1 a 3', 'aparición 9007199254740993']) {
    assert.equal(parse(change.replace('segunda aparición', term)).error.code, 'DOCX_EDIT_OCCURRENCE_REQUIRED', term);
  }
  assert.equal(parse('La segunda.'), null);
  assert.equal(parse('Explica cómo cambia la segunda aparición de «A» por «B».'), null);
});

test('Word HTTP selects one occurrence in the current copy and rejects a missing or conflicting occurrence offline', async t => {
  const provider = require('../src/services/ai/custom-provider-client');
  let lookups = 0;
  t.mock.method(provider, 'resolveCustomConnectionForTurn', async () => {
    lookups++; return { isCustom: true, connection: null };
  });
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const save = t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact');
  const original = sample();
  const id = await h.upload(original, 'Informe.docx');
  const send = async (key, line, pinned = false) => {
    const run = async () => frames(await h.edit(line, pinned ? [id] : [], key,
      pinned ? { ...fake, sourceVersion: 'attached' } : fake));
    const events = await run(); const done = events.at(-1);
    const counts = { ...h.counts };
    const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
    assert.equal(receipt.status, 200);
    assert.deepEqual((await receipt.json()).files, done.files);
    assert.deepEqual((await run()).at(-1).files, done.files);
    assert.deepEqual(h.counts, counts);
    return done;
  };
  const download = async (done, input) => {
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const { validation, downloadUrl } = done.files[0];
    assert.equal(validation.inputSha256, F.digest(input));
    assert.equal(validation.passed, true);
    const res = await h.api(downloadUrl);
    assert.equal(res.status, 200);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(validation.outputSha256, F.digest(bytes));
    F.preserved(input, bytes, F.digest(input));
    return bytes;
  };
  const first = await send('second', change, true);
  const copy = await download(first, original);
  const view = F.inspect(copy);
  assert.ok(view.paragraphs.includes('Sierra: Listo. Fin.'));
  assert.equal(view.xml.replace('Listo', 'Pendiente'), F.inspect(original).xml);
  assert.equal(first.files[0].validation.changedCount, 1);

  for (const [i, [line, code]] of [
    ['Cambia la segunda aparición de «Listo» por «Confirmado».', 'DOCX_EDIT_NOT_FOUND'],
    ['Cambia la aparición 0 de «Costa» por «Norte».', 'DOCX_EDIT_OCCURRENCE_REQUIRED'],
    ['Cambia la aparición número 99 de «Costa» por «Norte».', 'DOCX_EDIT_NOT_FOUND'],
    ['Cambia la aparición 7 de «Listo» por «Listo».', 'DOCX_EDIT_NOT_FOUND'],
    ['Cambia la aparición 1 de «Listo» por «Listo».', 'DOCX_EDIT_NO_CHANGE'],
    ['Cambia la primera aparición de «Listo» por «Listo».', 'NO_CHANGES_NEEDED'],
    ['Cambia «Pendiente» por «Confirmado».', 'DOCX_EDIT_AMBIGUOUS'],
    ['Cambia la segunda aparición de «Pendiente» por «Otra» en la primera aparición.', 'DOCX_EDIT_OCCURRENCE_REQUIRED'],
    ['Cambia todas las apariciones de «Pendiente» por «Otra» solo en la primera aparición.', 'DOCX_EDIT_OCCURRENCE_REQUIRED'],
  ].entries()) {
    const declined = await send('declined-' + i, line);
    assert.equal(declined.code, code, line);
    assert.deepEqual(declined.files, []);
  }
  assert.equal(save.mock.callCount(), 1);
  const second = await send('next', 'Cambia la aparición número 2 de «Pendiente» por «Aprobado».');
  const latest = F.inspect(await download(second, copy));
  assert.ok(latest.paragraphs.includes('Selva: Aprobado. Fin.'));
  assert.equal(latest.xml.replace('Aprobado', 'Pendiente'), view.xml);
  assert.equal(second.files[0].validation.documentEdit.parentArtifactId, first.files[0].artifactId);
  assert.equal(save.mock.callCount(), 2);
  assert.deepEqual(await download(first, original), copy);
  assert.equal(lookups, 0);
  assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), original);
});
