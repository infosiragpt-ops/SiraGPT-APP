'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const F = require('./helpers/synthetic-word');
const { operationHistory } = require('../src/services/document-editor/operation-history');
const { parseWordComment: parse } = require('../src/services/document-editing/docx-comment-intent');
const { addWordComment } = require('../src/services/document-editing/docx-comment');

const operation = operationHistory(() => {});
const first = { number: 2, text: 'Comprobar cifras 001. A & B <3.' };
const other = { number: 3, text: 'Confirmar ubicación.' };
const source = () => F.word(F.p(F.run('Primero', '<w:b/>')) + F.p(F.run('Segundo', '<w:i/>')) + F.identifier);
const change = (bytes, name, fn) => {
  const zip = new PizZip(bytes);
  zip.file(name, fn(zip.file(name)?.asText() || ''));
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
};

test('requires a single unambiguous request and keeps quoted values verbatim', () => {
  assert.deepEqual(parse('En el Word, añade un comentario al párrafo 2: «Comprobar cifras 001. A & B <3.». No cambies el texto.'), first);
  assert.deepEqual(parse('Pon un comentario “Confirmar ubicación.” en el párrafo 3.'), other);
  assert.deepEqual(parse('Pon un comentario «Confirmar ubicación.» en el párrafo «Lugar».'),
    { paragraphText: 'Lugar', text: other.text });
  assert.deepEqual(parse('Inserta un comentario de revisión en el párrafo «Cambia A por B» que diga «Revisa la diapositiva 2».'),
    { paragraphText: 'Cambia A por B', text: 'Revisa la diapositiva 2' });
  for (const line of [
    'En el Word añade un comentario a todos los párrafos.',
    'Agrega un comentario al párrafo 0: «A».',
    'Agrega un comentario al párrafo 2 y al 3: «A».',
    'Agrega un comentario al párrafo 3 que diga «A» y reemplaza «A» por «B».',
    'Agrega un comentario de revisión en el encabezado 3.',
    'Agrega un comentario nativo al párrafo 2 que diga «A\u0002».',
    'Agrega un comentario nativo al párrafo 2 que diga «' + 'A'.repeat(1501) + '».',
    'Resuelve todos los comentarios nativos del Word.',
    'Quiero agregar un comentario nativo al Word sin especificar dónde.',
    'Escribe un comentario de revisión al margen de cada cambio.',
  ]) assert.ok(parse(line)?.error, line);
  for (const line of [
    'Agrega comentarios en la columna Observaciones de la tabla Word.',
    'Revisa los comentarios de Word sin editar el texto.',
    '¿Dónde agregarías un comentario en el archivo?',
    'Cambia «agrega un comentario al párrafo 2» por «cita».',
  ]) assert.equal(parse(line), null);
});

test('first and subsequent comments preserve every other part and each original body byte', async () => {
  const input = source(), hash = F.digest(input);
  const one = await addWordComment(input, first, operation);
  assert.equal(one.ok, true);
  const two = await addWordComment(one.buffer, other, operation);
  assert.equal(two.ok, true);
  assert.equal(F.digest(input), hash);
  const changed = (before, after) => {
    const a = new PizZip(before), b = new PizZip(after);
    assert.ok(Object.keys(a.files).every(file => b.files[file]));
    return Object.keys(b.files).filter(key =>
      !b.files[key].dir && !a.file(key)?.asNodeBuffer().equals(b.file(key).asNodeBuffer())).sort();
  };
  assert.deepEqual(changed(input, one.buffer),
    ['[Content_Types].xml', 'word/_rels/document.xml.rels', 'word/comments.xml', 'word/document.xml']);
  assert.deepEqual(changed(one.buffer, two.buffer), ['word/comments.xml', 'word/document.xml']);
  const result = F.inspect(two.buffer);
  assert.equal(result.nodes('commentRangeStart').length, 2);
  assert.equal(result.xml.replace(/<w:commentRange(?:Start|End) w:id="\d+"\/>|<w:r><w:commentReference w:id="\d+"\/><\/w:r>/g, ''),
    F.inspect(input).xml);
});

test('ambiguous, protected and structurally incompatible anchors do not create a copy', async () => {
  const complex = [
    F.p(F.run('X', '<w:vanish/>')),
    F.p('<w:ins w:id="1">' + F.run('Revisar') + '</w:ins>'),
    F.p('<w:fldSimple w:instr="PAGE">' + F.run('1') + '</w:fldSimple>'),
    F.p('<w:bookmarkStart w:id="10" w:name="Original"/>' + F.run('a') + '<w:bookmarkEnd w:id="10"/>'),
    F.table(), F.identifier,
  ];
  const existing = (await addWordComment(source(), first, operation)).buffer;
  const styled = F.word(F.p(F.run('X').replace('<w:rPr>', '<w:rPr><w:rStyle w:val="Inherited"/>')));
  const cases = [
    [change(styled, 'word/styles.xml', xml => xml.replace('</w:styles>',
      '<w:style w:type="character" w:styleId="Hidden"><w:rPr><w:webHidden/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Inherited"><w:basedOn w:val="Hidden"/></w:style></w:styles>')), first],
    [change(source(), 'word/styles.xml', xml => xml.replace('<w:style ', '<w:docDefaults><w:rPrDefault>' +
      '<w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults><w:style ')), first],
    [change(source(), '_rels/.rels', xml => xml.replace('word/document.xml', 'word/body.xml')), first],
    ...complex.map(body => [F.word(body), first]),
    [F.word(F.p(F.run('X')) + F.p(F.run('X'))), { paragraphText: 'X', text: first.text }],
    [F.word(F.p(F.run('X')), { settings: '<w:trackRevisions/>' }), first],
    [F.word(F.p(F.run('X')), { settings: '<w:documentProtection w:enforcement="1"/>' }), first],
    [change(source(), 'word/commentsExtended.xml', () => '<threads/>'), first],
    [change(existing, 'word/_rels/document.xml.rels', xml => xml.replace('Target="comments.xml"', 'TargetMode="External" Target="comments.xml"')), other],
    [change(existing, 'word/comments.xml', xml => xml.replace('w:id="0"', 'w:id="1"')), other],
    [change(existing, 'word/document.xml', xml => xml.replace('<w:commentReference w:id="0"/>', '')), other],
    [change(existing, '[Content_Types].xml', xml => xml.replace('comments+xml', 'wrong+xml')), other],
    [existing, { ...first, text: 'Distinto' }],
  ];
  for (const [i, [input, request]] of cases.entries()) {
    const hash = F.digest(input);
    const result = await addWordComment(input, request, operation);
    assert.equal(result.ok, false, String(i));
    assert.equal(result.buffer, undefined);
    assert.equal(F.digest(input), hash);
  }
});

test('rejects a body mutation or a missing anchor before publication', async () => {
  for (const [name, mutation] of [
    ['word/document.xml', xml => xml.replace('Primero', 'Ajeno')],
    ['word/document.xml', xml => xml.replace('<w:commentRangeEnd w:id="0"/>', '')],
    ['word/styles.xml', xml => xml.replace('Normal', 'Otro')],
    ['word/comments.xml', xml => xml.replace('Comprobar', 'Quitar')],
  ]) {
    const inject = async (...args) => {
      const result = await operation(...args);
      if (args[0] === 'add_word_comment') result.buffer = change(result.buffer, name, mutation);
      return result;
    };
    const result = await addWordComment(source(), first, inject);
    assert.equal(result.ok, false, name);
    assert.equal(result.buffer, undefined);
  }
});
