'use strict';
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const PizZip = require('pizzip');
const { verifyContentChanged } = require('../src/services/document-editing/edit-output-proof');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'word-presentation-'));
const instruction = 'Mejora el formato del Word conservando todo el contenido.';
const pairs = {};
before(() => {
  const helper = path.resolve(__dirname, '../src/services/agent-runner');
  execFileSync('python3', ['-B', '-c', `
import sys
sys.path.insert(0,sys.argv[1])
from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH
import sira_design as sd
for name in ['simple','header','existing','empty','two','style']:
    d=Document()
    d.add_paragraph('Informe territorial',style='Title')
    d.add_paragraph('Presupuesto preliminar',style='Heading 1')
    d.add_paragraph('Conservar este texto.')
    d.add_paragraph('Repetido.')
    d.add_paragraph('Repetido.')
    table=d.add_table(rows=3, cols=2)
    for row,data in zip(table.rows,[['Sede','Cantidad'],['Ilo','37'],['Lima','0']]):
        for cell,value in zip(row.cells,data):
            cell.text=value
    if name=='header': d.sections[0].header.paragraphs[0].text='Encabezado previo'
    if name=='existing': d.sections[0].footer.paragraphs[0].text='Pie previo'
    if name=='empty': d.sections[0].footer.paragraphs[0].alignment=WD_ALIGN_PARAGRAPH.CENTER
    if name=='two':
        d.add_section(WD_SECTION.NEW_PAGE)
        d.add_paragraph('Anexo primero',style='Heading 2')
    if name=='style':
        table.style='Table Grid'
        for p in d.paragraphs: p.runs[0].font.name='Garamond'
    d.save(name+'.docx')
    report=sd.restyle(name+'.docx',name+'-v2.docx')
    assert report['ok']
`, helper], { cwd: root, timeout: 30000 });
  for (const name of ['simple', 'header', 'existing', 'empty', 'two', 'style']) {
    pairs[name] = [name, name + '-v2'].map(stem => fs.readFileSync(path.join(root, stem + '.docx')));
  }
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

function review([original, candidate]) {
  return verifyContentChanged(original, candidate, 'docx', instruction, { redesign: true });
}
function altered(part, from, to, name = 'simple') {
  const [original, copy] = pairs[name];
  const archive = new PizZip(copy);
  const before = archive.file(part).asText();
  const after = before.replace(from, to);
  assert.notEqual(before, after, 'must change ' + part);
  archive.file(part, after);
  return [original, archive.generate({ type: 'nodebuffer' })];
}

test('the design helper may only apply presentation properties and restricted pagination', () => {
  for (const [kind, pair] of Object.entries(pairs)) {
    const proof = review(pair);
    assert.equal(proof.passed, true, kind + ': ' + proof.reason);
    assert.equal(proof.scope, 'word_presentation_only');
    assert.equal(verifyContentChanged(...pair, 'docx', 'Corrige la primera oración.').passed, false);
  }
});

const story = 'word/document.xml';
for (const [label, ...change] of [
  ['paragraph', story, 'Conservar', 'Sustituir'],
  ['repeated text', story, 'Repetido.', 'Segundo.'],
  ['whitespace', story, 'Conservar este', 'Conservar  este'],
  ['cell', story, '>37<', '>73<'],
  ['table structure', story, '<w:tcPr>', '<w:tcPr><w:gridSpan w:val="2"/>'],
  ['hidden text', story, '<w:rPr>', '<w:rPr><w:vanish/>'],
  ['breaks', story, '<w:sectPr ', '<w:sectPr w:rsidSect="00881122" '],
  ['page numbers', 'word/footer1.xml', 'NUMPAGES', 'DATE'],
  ['page text', 'word/footer1.xml', '>1<', '>55<'],
  ['existing footer', 'word/footer1.xml', 'Pie previo', 'Pie modificado', 'existing'],
  ['existing header', 'word/header1.xml', 'Encabezado previo', 'Nuevo encabezado', 'header'],
  ['numbering', 'word/numbering.xml', '<w:numFmt', '<w:numFmt w:custom="1"'],
  ['style inheritance', 'word/styles.xml', '<w:basedOn w:val="Normal"', '<w:basedOn w:val="Heading1"'],
  ['styling of hidden content', 'word/styles.xml', '<w:rPr>', '<w:rPr><w:vanish/>'],
  ['content type', '[Content_Types].xml', 'wordprocessingml.footer+xml', 'wordprocessingml.header+xml'],
  ['misdirected footer', 'word/_rels/document.xml.rels', 'Target="footer1.xml"', 'Target="footer2.xml"'],
  ['refers to different part', story, /w:footerReference w:type="default" r:id="rId\d+"/, 'w:footerReference w:type="default" r:id="rId900"'],
]) {
  test('rejects a redesign that also changes ' + label, () => {
    const proof = review(altered(...change));
    assert.equal(proof.passed, false);
  });
}

test('a repack or a previously absent resource cannot prove a redesign', () => {
  const [src, out] = pairs.simple;
  for (const data of [src, out]) {
    const zip = new PizZip(data);
    zip.file('word/media/unrelated.png', Buffer.from([1, 2]));
    assert.equal(review([src, zip.generate({ type: 'nodebuffer' })]).passed, false);
  }
  assert.equal(review([src, new PizZip(src).generate({ type: 'nodebuffer' })]).passed, false);
});

// JS generation followed by Python formatting used to discard empty
// relationship parts and rewrite unrelated metadata.
test('round trip a new report with a table, preserving even unused parts and the existing footer', async () => {
  const renderer = require('../src/services/document-pipeline/advanced-document-pipeline');
  const plan = renderer.buildPlan({
    format: 'docx', prompt: 'Crea un informe', template: 'business',
    suppliedContent: '# Visitas\n\n| Ciudad | Recuento |\n| --- | --- |\n| Lima | 0 |\n| Ilo | 37 |\n\nRegistro de prueba.',
  });
  const original = await renderer.INTERNAL.buildDocumentFile({ plan, outputDir: root });
  const report = JSON.parse(execFileSync('python3', ['-B', '-c', `
import sys,json
sys.path.insert(0,sys.argv[1])
import sira_design as sd
print(json.dumps(sd.restyle(sys.argv[2],'report-v2.docx')))
`, path.resolve(__dirname, '../src/services/agent-runner'), original.filename], {
    cwd: root, timeout: 30000, encoding: 'utf8',
  }));
  assert.equal(report.ok, true);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(fs.readFileSync(original.outputPath), original.buffer);
  const copy = fs.readFileSync(path.join(root, 'report-v2.docx'));
  assert.equal(review([original.buffer, copy]).passed, true);
  const before = new PizZip(original.buffer);
  const after = new PizZip(copy);
  assert.deepEqual(Object.keys(after.files).sort(), Object.keys(before.files).sort());
  for (const key of Object.keys(before.files)) {
    if (before.files[key].dir || [story, 'word/styles.xml'].includes(key)) continue;
    assert.deepEqual(after.file(key).asNodeBuffer(), before.file(key).asNodeBuffer(), key);
  }
});
