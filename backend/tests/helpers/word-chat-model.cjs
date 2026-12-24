'use strict';

// A small real Word, its pages, and a chat model with no native tools (it only
// writes text): shared by the tests of the Word editor.
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const { editWordDocument } = require('../../src/services/docx-engine');
const { createPromptedToolClient } = require('../../src/services/document-editor/prompted-tool-client');

const PART = 'word/document.xml';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const run = (text, rPr = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>') => `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (text, pPr = '') => `<w:p>${pPr}${run(text)}</w:p>`;
const row = (a, b) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(a)}</w:tc><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${p(b)}</w:tc></w:tr>`;
const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const PAGE = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>';
const SECTION = `<w:sectPr><w:footerReference w:type="default" r:id="rId9"/>${PAGE}<w:cols w:space="708"/></w:sectPr>`;
const DATA = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>${row('Título de la tesis', 'Gestión de la seguridad en una constructora de Sicuani, Cusco, 2026')}${row('Tesista', 'Rosa Quispe Mamani')}${row('Asesor', 'Mg. Luis Huamán Soto')}${row('Universidad', 'Universidad Andina del Cusco')}</w:tbl>`;
const THESIS = p('LEVANTAMIENTO DE OBSERVACIONES', '<w:pPr><w:jc w:val="center"/></w:pPr>') + DATA + p('Observación 1: precisar el problema.')
  + BREAK + p('Introducción') + p('Los accidentes detienen la obra. Ramírez (2021) estudió 40 empresas de Lima.');

function word(body = THESIS, section = SECTION) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>');
  zip.file('word/footer1.xml', `<?xml version="1.0"?><w:ftr ${W}><w:p>${run('Página ')}<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`);
  zip.file(PART, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}${section}</w:body></w:document>`);
  return zip.generate({ type: 'nodebuffer' });
}
const xml = (buffer) => new PizZip(buffer).file(PART).asText();

/** Pages of a file made of page and section breaks, as text. */
async function render(buffer) {
  const pages = xml(buffer).split(/<w:br w:type="page"\/>|<\/w:sectPr><\/w:pPr>/).reduce((out, part, i, all) => {
    // The text of the paragraph that carries a section break belongs to the page it closes.
    if (i && /<\/w:sectPr>$/.test(`${all[i - 1]}</w:sectPr>`) && all[i - 1].lastIndexOf('<w:sectPr>') > all[i - 1].lastIndexOf('</w:p>')) {
      const end = part.indexOf('</w:p>');
      out[i - 1] += part.slice(0, end);
      out.push(part.slice(end));
    } else out.push(part);
    return out;
  }, []);
  const pageTexts = pages.map((part) => [...part.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(' '));
  return { pages: pageTexts.length, text: pageTexts.join('\n'), pageTexts };
}

const block = (tool, args) => `\`\`\`tool_call\n${JSON.stringify({ tool, args })}\n\`\`\``;
/** A chat model with no native tools: it only writes text. `plain` is its bare client. */
function chatModel(reply) {
  const requests = [];
  const plain = { chat: { completions: { create: async (payload) => {
    requests.push(payload);
    const content = reply(payload.messages[0].content, requests.length);
    if (content instanceof Error) throw content;
    return { choices: [{ message: { content } }] };
  } } } };
  return { client: createPromptedToolClient(plain), plain, requests };
}
const cover = (data) => (system) => (/Reúnes los datos de la portada/.test(system) ? block('set_cover', data)
  : /Revisa una edición real de Word/.test(system) ? block('review_document_edit', { passed: true, issues: [], missing_information: [] }) : 'Listo.');
const edit = (buffer, instruction, model, options = {}) => editWordDocument({ buffer, filename: 'LEVANTAMIENTO DE OBSERVACIONES.docx', instruction,
  model: 'gpt-6-luna', client: model.client, render, ...options });

function onlyTheCoverWasAdded(original, edited) {
  const before = new PizZip(original);
  const after = new PizZip(edited);
  assert.deepEqual(Object.keys(after.files).sort(), Object.keys(before.files).sort());
  for (const name of Object.keys(before.files)) if (name !== PART) assert.deepEqual(after.file(name).asNodeBuffer(), before.file(name).asNodeBuffer(), name);
  const a = xml(original);
  const b = xml(edited);
  const at = a.indexOf('<w:body>') + '<w:body>'.length;
  assert.equal(b.slice(0, at), a.slice(0, at));
  const added = b.length - a.length;
  assert.equal(b.slice(at + added), a.slice(at), 'every byte after the cover is the original');
  return b.slice(at, at + added);
}

module.exports = { PART, p, run, row, BREAK, PAGE, SECTION, THESIS, word, xml, render, block, chatModel, cover, edit, onlyTheCoverWasAdded };
