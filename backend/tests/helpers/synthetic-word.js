'use strict';

// Synthetic office package. Keep the test oracle independent of the editor.
const PizZip = require('pizzip');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { DOMParser } = require('@xmldom/xmldom');

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = 'xmlns:w="' + WORD + '" xmlns:r="' + REL + '"';
const PART = 'word/document.xml';
const START = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const run = (s, props = '') => '<w:r><w:rPr><w:rFonts w:ascii="Liberation Serif"/><w:sz w:val="22"/>' + props +
  '</w:rPr><w:t xml:space="preserve">' + escape(s) + '</w:t></w:r>';
const p = (runs, props = '') => '<w:p><w:pPr><w:spacing w:after="80"/>' + props + '</w:pPr>' + runs + '</w:p>';
const center = '<w:jc w:val="center"/>';
const heading = (s) => p(run(s, '<w:b/>'), '<w:pStyle w:val="Heading1"/>' + center);
const cell = (s, i) => '<w:tc><w:tcPr><w:tcW w:w="2900" w:type="dxa"/><w:shd w:fill="' +
  (i ? 'FFFFFF' : 'DDEEFF') + '"/></w:tcPr>' + p(run(s, i ? '<w:color w:val="314058"/>' : '<w:b/>')) + '</w:tc>';
const defaultRows = [['Fase', 'Estado', 'Fecha'], ['Diagnóstico', 'Pendiente', '16/05/2027'],
  ['Capacitación', 'Programada', '17/05/2027'], ['Informe', 'Pendiente', '18/05/2027']];
function table(rows = defaultRows) {
  return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
    ['top', 'bottom', 'left', 'right', 'insideH', 'insideV'].map(k => '<w:' + k + ' w:val="single" w:sz="4"/>').join('') +
    '</w:tblBorders></w:tblPr><w:tblGrid>' + rows[0].map(() => '<w:gridCol w:w="2900"/>').join('') + '</w:tblGrid>' +
    rows.map((row, i) => '<w:tr>' + row.map(v => cell(v, i)).join('') + '</w:tr>').join('') + '</w:tbl>';
}

const identifier = p('<w:hyperlink r:id="link">' + run('ORCID de prueba 0000', '<w:u w:val="single"/><w:color w:val="007089"/>') + '</w:hyperlink>', center);
const author = p(run('Br. Alba ', '<w:b/><w:i/>') + run('Valle', '<w:b/><w:i/>'), center);
const advisor = heading('ASESORA') + p(run('Dra. Noa Vidal'), center);
const people = heading('AUTORA') + author + identifier + advisor;
const date = p(run('La fecha de inicio es el ') + run('15', '<w:b/>') + run(' de mayo de 2027', '<w:i/>') + run('. Continúa sin cambios.'));
const last = p('<w:bookmarkStart w:id="41" w:name="Conservar"/>' + run('Observación final & límites.') + '<w:bookmarkEnd w:id="41"/>');
const drawing = '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<wp:extent cx="150000" cy="150000"/><wp:docPr id="1" name="Sello"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
  '<pic:nvPicPr><pic:cNvPr id="1" name="sello.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="logo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="150000" cy="150000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
const rels = (rows) => START + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  rows.map(([id, type, target, external]) => '<Relationship Id="' + id + '" Type="' + REL + '/' + type + '" Target="' + target + '"' +
  (external ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>';

function word(body = people + date + table() + last, { pages = 1, settings = '', extras = {}, title = 'Proyecto Atlas' } = {}) {
  const zip = new PizZip();
  const add = (key, bytes) => zip.file(key, bytes, { date: new Date(2025, 5, 1) });
  const types = { document: 'document.main', styles: 'styles', settings: 'settings', header1: 'header', footer1: 'footer', numbering: 'numbering' };
  add('[Content_Types].xml', START + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
    Object.entries(types).map(([k, t]) => '<Override PartName="/word/' + k + '.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' + t + '+xml"/>').join('') + '</Types>');
  add('_rels/.rels', rels([['document', 'officeDocument', 'word/document.xml']]));
  add('word/_rels/document.xml.rels', rels([['link', 'hyperlink', 'https://example.invalid/identificador', true],
    ['logo', 'image', 'media/sello.png'], ['head', 'header', 'header1.xml'], ['foot', 'footer', 'footer1.xml'],
    ...['styles', 'settings', 'numbering'].map(t => [t, t, t + '.xml'])]));
  add('word/styles.xml', START + '<w:styles ' + NS + '><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/></w:pPr></w:style></w:styles>');
  add('word/numbering.xml', START + '<w:numbering ' + NS + '/>');
  add('word/settings.xml', START + '<w:settings ' + NS + '>' + settings + '</w:settings>');
  // Image relationships are scoped to the part using r:embed, even when
  // the same file is also referenced in the body.
  add('word/_rels/header1.xml.rels', rels([['logo', 'image', 'media/sello.png']]));
  add('word/header1.xml', START + '<w:hdr ' + NS + '>' + p(run('Registro sintético · ' + title) + drawing) + '</w:hdr>');
  add('word/footer1.xml', START + '<w:ftr ' + NS + '>' + p(run('Página ') + '<w:fldSimple w:instr="PAGE">' + run('1') + '</w:fldSimple>') + '</w:ftr>');
  add('word/media/sello.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  let extra = '';
  for (let n = 2; n <= pages; n++) {
    extra += p(run('Capítulo de prueba ' + n, '<w:b/>'), '<w:pageBreakBefore/>');
    for (let i = 0; i < 12; i++) extra += p(run('Bloque ' + n + '.' + (i + 1) + '. ') + run('Texto de prueba para comprobar la continuidad de las páginas y su numeración.', i % 2 ? '<w:i/>' : ''));
    if (n % 5 === 0) extra += table([['Código', 'Cantidad'], ['D-' + n, String(n * 4)]]);
  }
  add(PART, START + '<w:document ' + NS + '><w:body>' + heading(title) + body + extra +
    '<w:sectPr><w:headerReference w:type="default" r:id="head"/><w:footerReference w:type="default" r:id="foot"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>');
  for (const [key, bytes] of Object.entries(extras)) add(key, bytes);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function inspect(bytes) {
  const zip = new PizZip(bytes, { checkCRC32: true });
  const xml = zip.file(PART).asText();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const nodes = (name, root = doc) => Array.from(root.getElementsByTagNameNS(WORD, name));
  const text = (node) => nodes('t', node).map(t => t.textContent).join('');
  const paragraphs = nodes('p').map(text);
  const tables = nodes('tbl').map(t => nodes('tr', t).map(r => nodes('tc', r).map(text)));
  return { zip, xml, doc, nodes, text, paragraphs, tables };
}

function preserved(input, output, hash) {
  assert.equal(digest(input), hash, 'original changed');
  assert.notEqual(digest(output), hash, 'unchanged copy');
  const before = new PizZip(input);
  const after = inspect(output);
  const files = z => Object.keys(z.files).filter(k => !z.files[k].dir).sort();
  assert.deepEqual(files(after.zip), files(before));
  for (const k of files(before)) if (k !== PART) assert.deepEqual(after.zip.file(k).asNodeBuffer(), before.file(k).asNodeBuffer(), k);
  return after;
}

module.exports = { word, digest, inspect, preserved, p, run, center, heading, identifier, author, advisor, people, date, table, last, defaultRows, PART };
