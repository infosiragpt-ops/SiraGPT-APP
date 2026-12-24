'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const PizZip = require('pizzip');
const { renderApp } = require('./helpers/research-render.cjs');

let root, server, fixture;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-sheet-qa-'));
  fixture = renderApp(root);
  server = fixture.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
beforeEach(() => {
  fixture.meta.length = 0;
  fixture.control.sheet = null;
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await fs.rm(root, { force: true, recursive: true });
});
let turn = 0;
async function post(prompt) {
  const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/doc/generate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ format: 'xlsx', chatId: 'alpha', prompt, idempotencyKey: 'book-' + ++turn }),
  });
  const frames = (await res.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
  assert.equal(res.status, 200);
  return frames.at(-1);
}
async function book(prompt) {
  const event = await post(prompt);
  assert.equal(event.type, 'final', JSON.stringify(fixture.meta));
  const { file } = event;
  assert.match(file.artifactId || '', /^[0-9a-f]{16}$/);
  assert.equal(file.url, '/api/agent/artifact/' + file.artifactId);
  const entry = fixture.saved.get(file.artifactId);
  const bytes = Buffer.from(entry.base64, 'base64');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const zip = new PizZip(bytes);
  const xml = zip.file('xl/worksheets/sheet1.xml').asText();
  const entries = Object.keys(zip.files);
  assert.match(file.htmlPreview, /<table>/i);
  assert.equal(file.metrics.checks.dataValidation, true);
  assert.equal(file.metrics.checks.xlsx_workbook, true);
  assert.equal(file.metrics.passed, true);
  assert.ok(entries.some(name => name.startsWith('xl/charts/')));
  assert.doesNotMatch(entries.join(' '), /externalLink|vbaProject/);
  assert.match(xml, /<dataValidation\b[^>]+showErrorMessage="1"/);
  assert.match(xml, /<pane\b/);
  assert.equal(fixture.meta.includes('asked-for-sections'), false);
  return { sheet: workbook.worksheets[0], workbook, event, xml, zip };
}

test('sample sales include monthly margin, percentage, totals, numeric validation and a clear provenance label', async () => {
  const { sheet, workbook, event } = await book('Crea un Excel de ejemplo de ventas mensuales, costos y margen bruto.');
  assert.match(event.content, /datos de ejemplo/i);
  assert.equal(sheet.getCell('A2').value, 'Ene');
  assert.equal(typeof sheet.getCell('B2').value, 'number');
  assert.equal(sheet.getCell('D2').formula, 'B2-C2');
  assert.match(sheet.getCell('E13').formula, /IF.*B13.*D13\/B13/);
  assert.match(sheet.getCell('E13').numFmt, /%/);
  assert.equal(sheet.getCell('C10').dataValidation.type, 'custom');
  assert.match(sheet.getCell('B2').dataValidation.formulae[0], /ISNUMBER\(B2\)/);
  const dash = workbook.getWorksheet('Dashboard');
  assert.match(dash.getCell('A2').text, /ejemplo/i);
  assert.equal(dash.getCell('B5').result, 200100);
  assert.match(dash.getCell('B5').formula, /^SUM\('.*'!B2:B13\)$/);
});

test('an inventory template keeps quantities empty until supplied and calculates stock value and reorder alerts', async () => {
  const { sheet, event, xml } = await book('Crea un Excel de inventario para una farmacia con stock y alertas.');
  assert.match(event.content, /plantilla/i);
  assert.equal(event.file.title, 'Inventario de farmacia');
  assert.doesNotMatch(xml, /Ventas|Satisfaccion|Costos|13700/);
  assert.match(sheet.getCell('A1').text, /Producto/);
  assert.equal(sheet.getCell('B2').value, null);
  assert.equal(sheet.getCell('B2').dataValidation.type, 'whole');
  assert.equal(sheet.getCell('B2').dataValidation.operator, 'greaterThanOrEqual');
  assert.match(sheet.getCell('E2').formula, /B2\*D2/);
  assert.match(sheet.getCell('F2').formula, /Reponer/);
});

test('a budget uses the entered amounts to compute available funds and handles a zero denominator', async () => {
  const { sheet, xml } = await book('Crea una hoja de cálculo de presupuesto familiar y gastos con ejemplo.');
  assert.match(xml, /Presupuesto/);
  assert.match(sheet.getCell('D2').formula, /B2-C2/);
  assert.match(sheet.getCell('E2').formula, /IF.*B2.*C2\/B2/);
});

test('the exact delimited table wins over generated data, preserving quotes, identifiers and formula-like text', async () => {
  const { sheet, xml, event } = await book('Crea Excel con estos datos y calcula el margen\n' +
    '~~~csv\nCódigo,Ventas,Costos,Detalle\n001,100,60,"Solar, escuela"\n002,0,40,=1+9\n003,55,23,=SUM(B2:B4)\n~~~');
  assert.match(event.content, /tabla (?:que compartiste|aportada)/i);
  assert.deepEqual(sheet.getRow(2).values.slice(1, 5), ['001', 100, 60, 'Solar, escuela']);
  assert.equal(sheet.getCell('D3').value, '=1+9');
  assert.equal(sheet.getCell('D4').value, '=SUM(B2:B4)');
  assert.equal(sheet.getCell('E2').formula, 'IF(COUNT(B2,C2)=2,B2-C2,"")');
  assert.equal(sheet.getCell('F3').formula.includes('B3=0'), true);
  assert.equal(sheet.getCell('E2').result, 40);
  assert.equal(sheet.getCell('E3').result, -40);
  assert.equal(sheet.getCell('F2').result, 0.4);
  assert.match(event.file.htmlPreview, /40\.0%/);
  assert.doesNotMatch(event.file.htmlPreview, /IF\(OR|IF\(COUNT/);
  assert.ok(event.file.htmlPreview.includes('=SUM(B2:B4)'));
  assert.equal(event.file.title, 'Análisis de márgenes');
  assert.doesNotMatch(xml, /<f>SUM\(B2:B4\)/);
  assert.deepEqual(fixture.meta, []);
});

test('a markdown table of text remains text and reports counts rather than invented numbers', async () => {
  const { sheet, workbook } = await book('Lleva esta tabla a Excel\n|Distrito|Escuela|\n|---|:---:|\n|Norte|San José|\n|Sur|La Paz|');
  assert.equal(sheet.getCell('A2').text, 'Norte');
  assert.equal(sheet.getCell('B3').text, 'La Paz');
  assert.match(workbook.getWorksheet('Dashboard').getCell('B5').formula, /COUNTA/);
  assert.deepEqual(fixture.meta, []);
});

test('model-produced strings do not become formulas, even in headers and notes, and sheet names are quoted', async () => {
  fixture.control.sheet = {
    sheetName: "O'Neil", headers: ['=1+1', 'Horas', 'Categoría', 'Unidades'],
    rows: [['=3+4', 2, '#DIV/0!', 12], ['Norte', 3, 'Plaza', 9], ['Sur', 1, 'Pabellón', 4]],
    numericColumns: [1, 3], currencyColumns: [],
    insights: [{ finding: '=2+2', interpretation: '=1+3' }],
  };
  const { sheet, xml, workbook, zip } = await book('Crea una hoja de ejemplo con horas de actividad cultural.');
  assert.equal(sheet.getCell('A2').value, '=3+4');
  assert.equal(sheet.getCell('C2').value, '#DIV/0!');
  assert.match(workbook.getWorksheet('Dashboard').getCell('B5').formula, /'O''Neil'!/);
  assert.doesNotMatch(xml, /<f>3\+4/);
  assert.match(zip.file('xl/charts/chart1.xml').asText(), /\$D\$2:\$D\$4/);
  assert.doesNotMatch(zip.file('xl/charts/chart1.xml').asText(), /\$C\$2:\$C\$4/);
  assert.equal(workbook.getWorksheet('Interpretación').getCell('A2').value, '=2+2');
});

test('malformed or ambiguous CSV is never silently replaced by an example workbook', async () => {
  const initial = fixture.saved.size;
  for (const text of ['A,B\nuno,1\ndos,2,3', 'A,a\n1,2\n3,4', 'A,B\n"truncado,1']) {
    const event = await post('Lleva a Excel esta tabla\n~~~csv\n' + text + '\n~~~');
    assert.equal(event?.type, 'error');
    assert.equal(fixture.saved.size, initial);
  }
});

test('TSV and semicolon files keep decimal commas, identifiers, blanks and genuine zeros distinct', async () => {
  for (const delimiter of ['\t', ';']) {
    const rows = [['ID', 'Importe'], ['1200045', '21,50'], ['00007', '0'], ['00321', '']].map(r => r.join(delimiter));
    const kind = delimiter === '\t' ? 'tsv' : 'csv';
    const { sheet, workbook } = await book('Crea Excel titulado "Informe de prueba"\n~~~' + kind + '\n' + rows.join('\n') + '\n~~~');
    assert.equal(sheet.getCell('A2').value, '1200045');
    assert.equal(sheet.getCell('B2').value, 21.5);
    assert.equal(sheet.getCell('B3').value, 0);
    assert.equal(sheet.getCell('B4').value, null);
    assert.equal(workbook.getWorksheet('Dashboard').getCell('B5').result, 21.5);
    assert.equal(workbook.getWorksheet('Dashboard').getCell('C5').result, 10.75);
    assert.equal(workbook.getWorksheet('Dashboard').getCell('A1').value, 'Informe de prueba');
  }
});

test('Excel shares the report reader for escaped pipes, literals and trailing blanks', async () => {
  const { sheet } = await book([
    'Crea un Excel con estos datos',
    '| Código | Sede | Unidades | Nota |',
    '|---|---|---:|---|',
    '| 005 | Uno \\| Dos | 0 | |',
    '| 006 | "Sur" | 37 | =3+4 |',
  ].join('\n'));
  assert.equal(sheet.getCell('A2').value, '005');
  assert.equal(sheet.getCell('B2').value, 'Uno | Dos');
  assert.equal(sheet.getCell('B3').value, '"Sur"');
  assert.equal(sheet.getCell('C2').value, 0);
  assert.equal(sheet.getCell('C3').value, 37);
  assert.equal(sheet.getCell('D2').value, null);
  assert.equal(sheet.getCell('D3').value, '=3+4');
  assert.equal(sheet.getCell('D3').formula, undefined);
});
