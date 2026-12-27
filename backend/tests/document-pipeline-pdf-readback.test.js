'use strict';

require('./helpers/no-network'); // what has no double here never reaches a real service

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const { inspectPdf } = require('../src/services/doc-agent/pdf-output-validation');
const { validatePdfRender } = require('../src/services/agents/pdf-render-validator');
const { runAdvancedDocumentPipeline } = require('../src/services/document-pipeline/advanced-document-pipeline');
const { matchesPdfText, verifyPdfText } = require('../src/services/document-pipeline/report-pdf');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'converted-pdf-test-'));
after(() => fs.rmSync(root, { force: true, recursive: true }));
const render = (suppliedContent, options) => runAdvancedDocumentPipeline({
  format: 'pdf', prompt: 'Crea el PDF del informe con estos datos', suppliedContent,
  outputDir: root, storeByCaller: true, maxRepairAttempts: 0, ...options,
});
const material = [
  '# Evolución de la presión', '## Cálculo de Δτ',
  'Año 2026. Nº 37. S/ 10 · € 5. Tasa de ocupación ↑.',
  'La compresión Δτ se mide en μs. Ω ≈ ∑ ρ √ ξ ≤ 35. Тест Україна.',
  '', '## La muestra', '- Eficiencia ≥ 92 %', '- Margen del 5 %',
  '', '| Equipo | Registro α | Registro β |', '|---|---:|---:|',
  '| Puno | 005 | 0 |', '| Sur | 4,25 | 2 |',
  '', '~~~js', '    const radio = "α";', '~~~', '',
  'Referencia NIM-7230',
].join('\n');

test('PDF readback compares text, Greek, Cyrillic, code and cell order before delivery', async () => {
  const { plan, buffer, validation } = await render(material);
  assert.equal(validation.passed, true);
  assert.equal(validation.checks.intactBody, true);
  assert.equal(validation.pdfRender.intactBody, true);
  assert.equal(JSON.stringify(validation.pdfRender).includes('NIM-7230'), false);
  const pages = await inspectPdf(buffer, { withText: true });
  const text = pages.flatMap(p => p.items.map(i => i.text)).join(' ');
  for (const token of ['Evolución', 'Тест', 'Δτ', '≤', 'NIM-7230', '005', '4,25']) assert.ok(text.includes(token), token);
  assert.ok(matchesPdfText(plan, text));
  assert.ok(!matchesPdfText(plan, text.replace('005', '5')));
  assert.ok(!matchesPdfText(plan, text.replace('4,25', '4,52')));
  assert.ok(!matchesPdfText(plan, text.replace('≤', '≥')));
  assert.ok(!matchesPdfText(plan, text + '145'));
  assert.ok(!matchesPdfText(plan, 'Ajeno ' + text));
  for (const page of pages) {
    for (const item of page.items) {
      assert.ok(item.x >= 45 && item.x < page.width - 40);
      assert.ok(item.y >= 40 && item.y < page.height - 40);
    }
  }
});

test('a mixed-language answer with an astral symbol survives a second, independent extraction', async () => {
  const { buffer, plan, validation } = await render('# Mensaje\nEl equipo 😊 recibe un saludo.');
  const pages = await inspectPdf(buffer, { withText: true });
  const text = pages.flatMap(p => p.items.map(i => i.text)).join(' ');
  assert.match(text, /😊/);
  assert.equal(validation.checks.intactBody, true);
  assert.ok(await verifyPdfText(plan, buffer, text.replace('😊', '\uf60a')));
  assert.ok(!await verifyPdfText({ ...plan, sourceContent: plan.sourceContent.replace('😊', '😃') }, buffer, text));
});

test('an unsupported code point cannot disappear from the delivered file', async () => {
  await assert.rejects(render('# Ficha\nRegistro \u{10ffff} NIM-9321'), error =>
    error.code === 'E_PARAMS' && error.validation?.checks?.intactBody === false
      && error.validation?.pdfRender?.reason === 'text_mismatch');
  assert.deepEqual(fs.readdirSync(root), []);
});

test('a valid PDF with an injected amount is rejected before storage', async t => {
  const original = PDFDocument.prototype.text;
  let replaced = 0;
  t.mock.method(PDFDocument.prototype, 'text', function (text, ...rest) {
    if (typeof text === 'string' && text.includes('S/ 10')) {
      text = text.replace('S/ 10', 'S/ 19');
      replaced++;
    }
    return original.call(this, text, ...rest);
  });
  await assert.rejects(render(material), error => error.code === 'E_PARAMS'
    && error.validation?.checks?.intactBody === false
    && error.validation?.pdfRender?.pages > 0
    && error.validation?.pdfRender?.reason === 'text_mismatch');
  assert.equal(replaced, 1);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('a failed verification callback does not silently approve or log extracted content', async () => {
  const { buffer } = await render(material);
  for (const verifyText of [() => false, async text => { throw new Error(text); }]) {
    const result = await validatePdfRender({ buffer, verifyText });
    assert.equal(result.ok, false);
    assert.equal(result.intactBody, false);
    assert.equal(result.reason, 'text_mismatch');
    assert.ok(!JSON.stringify(result).includes('NIM-7230'));
  }
});

test('PDF keeps labelled values from wide tables and complete rows across page breaks', async () => {
  const wide = ['# Registro', '| A | B | C | D | E | F | G | H | I |',
    '|---|---|---|---|---|---|---|---|---|', '| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |'].join('\n');
  const result = await render(wide);
  assert.equal(result.validation.checks.intactBody, true);
  const pages = await inspectPdf(result.buffer, { withText: true });
  const output = pages[0].items.map(i => i.text).join(' ');
  assert.match(output, /I · 9/);
  const rows = Array.from({ length: 124 }, (_, i) => '| Equipo ' + (1000 + i) + ' | ' + (3100 + i) + ' |');
  const many = await render(['# Sedes', '| Grupo | Total |', '|---|---|', ...rows, '', 'Cierre 701.'].join('\n'));
  assert.equal(many.validation.pdfRender.intactBody, true);
  assert.ok(many.validation.pdfRender.pages > 2);
  const sheets = await inspectPdf(many.buffer, { withText: true });
  const text = sheets.map(page => page.items.map(i => i.text).join(' ')).join('\n\n');
  for (const page of sheets) {
    if (page.items.some(i => i.text.startsWith('Equipo'))) {
      assert.ok(page.items.some(i => i.text === 'Grupo'));
      assert.ok(page.items.some(i => i.text === 'Total'));
    }
  }
  assert.ok(matchesPdfText(many.plan, text));
  assert.ok(!matchesPdfText(many.plan, text.replace('\n\nGrupo Total', '\n\nGrupo Importe')));
  assert.ok(!matchesPdfText(many.plan, text.replace('Equipo 1002', 'Grupo Total Equipo 1002')));
  assert.equal((text.match(/Equipo /g) || []).length, 124);
  assert.match(text, /Cierre 701\./);
});

test('a template finishing with blank rows does not absorb the heading of the next page', async () => {
  const result = await render(undefined, {
    prompt: 'Crea un informe académico con una tabla', template: 'academic', complexity: 'standard',
  });
  assert.equal(result.plan.draft, true);
  assert.ok(result.plan.blocks.some(b => b.table?.rows.every(row => row.every(v => v === ''))));
  assert.ok(result.validation.pdfRender.pages > 1);
  assert.equal(result.validation.checks.intactBody, true);
});
