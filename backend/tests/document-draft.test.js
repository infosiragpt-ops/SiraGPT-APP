'use strict';
require('./helpers/no-network'); // what has no double here never reaches a real service
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const PizZip = require('pizzip');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-draft-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { prepareBlocks, normalizeTable, tableTarget } = require('../src/services/document-pipeline/report-blocks');
const { buildPlan, INTERNAL: { buildDocumentFile, expectedFor }, streamAdvancedDocumentPipeline, validateDocument } =
  require('../src/services/document-pipeline/advanced-document-pipeline');
const { parseCsv } = require('../src/utils/csv');

function request(format, overrides) {
  return { prompt: 'Un informe sobre logística con una tabla de destinos', format, template: 'business', ...overrides };
}
const observation = {
  headers: ['Sede', 'Día 1', 'Día 2'],
  rows: [['Tacna', 0, -8], ['Lima, "sur"', '005', '8.4']],
};
function planWithData(format) {
  const plan = buildPlan(request(format));
  plan.blocks = plan.sections.map((section, i) => ({
    section, paragraph: 'Hallazgo de prueba para la sección ' + section + '.',
    ...(i === tableTarget(plan) ? { table: observation } : {}),
  }));
  return plan;
}

test('only a requested data table prompts table extraction', () => {
  const plan = buildPlan(request('docx'));
  assert.equal(plan.sections[tableTarget(plan)], 'KPIs');
  for (const prompt of ['tabla de contenido', 'Crear un informe sin tablas', 'Texto libre', 'No incluyas tablas']) {
    assert.equal(tableTarget(buildPlan(request('docx', { prompt }))), -1);
  }
  for (const value of [[], {}, { ...observation, rows: [['X']] }, { ...observation, rows: [['X', null, 4]] }]) {
    assert.throws(() => normalizeTable(value), /invalid_report_/);
  }
  assert.deepEqual(normalizeTable(observation).rows[0], ['Tacna', '0', '-8']);
});

for (const format of ['docx', 'md', 'html', 'pdf', 'csv']) {
  test(format + ' keeps section table values and rejects loss where validated against input', async () => {
    const plan = planWithData(format);
    const { buffer } = await buildDocumentFile({ plan, outputDir: root });
    const expected = expectedFor(format, 'business', 'standard', plan);
    assert.equal(plan.draft, undefined);
    assert.equal(validateDocument({ format, buffer, expected }).passed, true);
    if (format === 'docx') {
      const zip = new PizZip(buffer);
      const xml = zip.file('word/document.xml').asText();
      assert.match(xml, /<w:tbl>/);
      assert.ok(xml.includes('Lima, &quot;sur&quot;') || xml.includes('Lima, "sur"'));
      zip.file('word/document.xml', xml.replace('>005<', '>006<'));
      const shifted = validateDocument({ format, buffer: zip.generate({ type: 'nodebuffer' }), expected });
      assert.equal(shifted.checks.table, true);
      assert.equal(shifted.checks.intactRows, false);
      assert.equal(shifted.passed, false);
      for (const value of ['Tacna', '0', '-8', '005', '8.4']) assert.ok(xml.includes('>' + value + '<'), value);
      zip.file('word/document.xml', xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, ''));
      const bad = validateDocument({ format, buffer: zip.generate({ type: 'nodebuffer' }), expected });
      assert.equal(bad.checks.table, false);
      assert.equal(bad.passed, false);
    } else if (format === 'csv') {
      assert.deepEqual(parseCsv(buffer.toString(), { headers: false }).rows, [
        observation.headers, ['Tacna', '0', '-8'], ['Lima, "sur"', '005', '8.4'],
      ]);
      const changed = Buffer.from(buffer.toString().replace('005', '006'));
      const bad = validateDocument({ format, buffer: changed, expected });
      assert.equal(bad.checks.intactRows, false);
      assert.equal(bad.passed, false);
    } else {
      const text = format === 'pdf'
        ? (await require('pdf-parse')(require('../src/utils/pdf-js-input').toPdfJsData(buffer))).text
        : buffer.toString();
      for (const value of ['Tacna', '-8', '005', '8.4']) assert.ok(text.includes(value), value);
      assert.doesNotMatch(text, /Plantilla para completar|Preview: OK|Integridad: OK|Validar estructura/);
    }
  });
}

test('a missing section becomes an explicit draft, without discarding other sections', () => {
  const plan = planWithData('docx');
  plan.blocks[1] = { _error: 'simulated unavailability' };
  prepareBlocks(plan);
  assert.equal(plan.draft, true);
  assert.match(plan.blocks[0].paragraph, /Hallazgo/);
  assert.deepEqual(plan.blocks[tableTarget(plan)].table, normalizeTable(observation));
  assert.doesNotMatch(JSON.stringify(plan.blocks), /unavailability|[Vv]alidaci[oó]n t[eé]cnica|puntuaci[oó]n/);
});

test('without a writer the chat and the document both identify the template', async () => {
  let event;
  for await (const current of streamAdvancedDocumentPipeline({ ...request('docx'), outputDir: root })) {
    if (current.type === 'final') event = current;
  }
  assert.equal(event.file.draft, true);
  assert.match(event.file.explanation, /Plantilla para completar/);
  assert.match(event.content, /plantilla editable/);
  const xml = new PizZip(Buffer.from(event.file.dataUrl.split(',')[1], 'base64')).file('word/document.xml').asText();
  assert.match(xml, /Plantilla para completar/);
  assert.match(xml, /<w:tbl>/);
  assert.doesNotMatch(xml, /Se desarrolla|aprobadas|jerarquía visual/);
});
