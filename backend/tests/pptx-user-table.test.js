'use strict';
require('./helpers/no-network'); // what has no double here never reaches a real service
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const PizZip = require('pizzip');
const { XMLValidator } = require('fast-xml-parser');

process.env.SIRAGPT_PPTX_DECK_DESIGNER = '0';
const { runAdvancedDocumentPipeline, buildPptxHtmlPreview } = require('../src/services/document-pipeline/advanced-document-pipeline');
const { reconcilePptxPlan } = require('../src/services/document-pipeline/pptx-prompt-contract');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-document-table-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const options = { format: 'pptx', outputDir: path.join(tmp, 'renders'), telemetryDir: path.join(tmp, 'qa') };
const data = [
  'Fuente: Estudio de prueba Ñ',
  '| Región | Pedidos | Reservas |',
  '| :--- | ---: | ---: |',
  '| Sur | 0 | -14 |',
  '| Norte y Este | 8.25 | 35 |',
  '| Centro | 29 | 23 |',
].join('\n');
const request = 'Crea una presentación sobre pedidos. Incluye un gráfico de columnas.';
const prompt = request + '\n' + data;

test('a supplied table becomes an editable chart with the source, categories and both series intact', async () => {
  const result = await runAdvancedDocumentPipeline({ ...options, prompt });
  assert.equal(result.validation.passed, true, JSON.stringify([result.validation.checks, result.plan.promptFidelity, result.plan.presentationBrief]));
  const slides = result.plan.slidePlan.slides;
  const charts = slides.filter(s => s.layout === 'chart');
  assert.equal(charts.length, 1);
  assert.equal(charts[0].chart.type, 'column');
  assert.equal(charts[0].chart.source, 'Estudio de prueba Ñ');
  assert.deepEqual(charts[0].chart.labels, ['Sur', 'Norte y Este', 'Centro']);
  const html = buildPptxHtmlPreview(result.plan, 'pedidos.pptx', result.validation);
  for (const cell of ['Norte y Este', '0', '-14', '8.25', '35', '29', '23']) assert.ok(html.includes('>' + cell + '<'), cell);
  const zip = new PizZip(result.buffer);
  const chart = zip.file('ppt/charts/chart1.xml').asText();
  assert.equal(XMLValidator.validate(chart), true);
  assert.match(chart, /<c:barDir val="col"/);
  const books = zip.file(/^ppt\/embeddings\/.*xlsx$/);
  assert.equal(books.length, 1);
  const book = new PizZip(books[0].asNodeBuffer());
  const sheet = book.file('xl/worksheets/sheet1.xml').asText();
  const shared = book.file('xl/sharedStrings.xml').asText();
  assert.equal(XMLValidator.validate(shared), true);
  for (const str of ['Pedidos', 'Reservas', 'Sur', 'Norte y Este', 'Centro']) assert.ok(shared.includes('>' + str + '<'), str);
  for (const [cell, value] of Object.entries({ B2: 0, C2: -14, B3: 8.25, C3: 35, B4: 29, C4: 23 })) {
    const at = sheet.match(new RegExp('<c [^>]*r="' + cell + '"[^>]*><v>([^<]*)</v>'));
    assert.equal(at?.[1], String(value), cell);
  }
  const telemetry = fs.readFileSync(result.telemetryPath, 'utf8');
  assert.doesNotMatch(telemetry, /Norte y Este|Estudio de prueba Ñ|Reservas|Pedidos/);
});

test('the chart survives condensation, even when the only other slide is a cover', () => {
  const body = Array.from({ length: 8 }, (_, i) => ({ title: 'Informe ' + i, layout: 'bullets', summary: 'Datos' }));
  const chart = { title: 'Resultados', layout: 'chart', chart: { source: 'Prueba', values: [0, 2] } };
  body.splice(2, 0, chart);
  for (const slideTarget of [2, 3, 4, 5, 6, 7]) {
    const source = { topic: 'Pedidos', slides: body };
    const plan = reconcilePptxPlan(source, { slideTarget });
    assert.equal(plan.slides.filter(s => s.chart).length, 1, 'target ' + slideTarget);
    assert.deepEqual(plan.slides.find(s => s.chart), chart);
    assert.deepEqual(reconcilePptxPlan(plan, { slideTarget }), plan);
  }
});

test('a missing table never creates fictional statistics or a chart-free delivery', async () => {
  await assert.rejects(runAdvancedDocumentPipeline({ ...options, prompt: request }), { code: 'E_PARAMS', pptxChartRequirement: true });
  assert.deepEqual(fs.readdirSync(options.outputDir), []);
});

test('table conversion is bounded, literal and does not reinterpret dubious values or category identities', () => {
  const { chartFromTable } = require('../src/services/document-pipeline/pptx-user-table');
  for (const [from, to] of [
    ['0 | -14', '0'], ['8.25', '8,25'], ['8.25', ''], ['8.25', '=B3+1'], ['8.25', '25%'],
    ['Centro', 'SUR'], ['Centro', '=1+1'], ['8.25', '00025'], ['8.25', '1234567890123456'],
    ['| Reservas |', '| PeDidos |'], ['Fuente:', 'Descripción:'], ['Centro', 'C\\|D'],
  ]) assert.throws(() => chartFromTable(prompt.replace(from, to)), { code: 'E_PARAMS' }, from + ' -> ' + to);
  assert.equal(chartFromTable(prompt.replace('Incluye', 'Sin')), null);
  assert.equal(chartFromTable(prompt.replace('columnas', 'columnas apiladas')), null);
  assert.equal(chartFromTable(prompt.replace('columnas', 'dispersión')), null);
  assert.equal(chartFromTable(prompt.replace('columnas', 'líneas')).chart.type, 'line');
  assert.throws(() => chartFromTable(prompt.replace('de columnas', 'circular')), { code: 'E_PARAMS' });
});

test('a chart caption or a different native type cannot satisfy a column chart request', () => {
  const { auditPptxPlan } = require('../src/services/document-pipeline/pptx-prompt-contract');
  const brief = { requiredItems: ['gráfico de columnas'], forbiddenItems: ['gráfico de líneas'] };
  for (const type of [null, 'column', 'line']) {
    const slide = { title: 'Gráfico de columnas', layout: type ? 'chart' : 'bullets', notes: 'Comparar resultados.' };
    if (type) slide.chart = { type, source: 'Ejemplo', values: [1, 2] };
    const audit = auditPptxPlan({ slides: [slide] }, brief);
    assert.equal(audit.checks.requiredItems, type === 'column');
    assert.equal(audit.checks.forbiddenItems, type !== 'line');
  }
});
