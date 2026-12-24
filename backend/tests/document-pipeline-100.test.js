const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('node:crypto');
const os = require('node:os');
const RUN_DIR = require('node:fs').mkdtempSync(path.join(process.env.SIRA_QA_OUTPUT || os.tmpdir(), 'sira-document-bank-'));
const FILES_DIR = path.join(RUN_DIR, 'files');
const RENDER_DIR = path.join(RUN_DIR, 'renders');
const TELEMETRY_DIR = path.join(RUN_DIR, 'telemetry');
const JSON_REPORT = path.join(RUN_DIR, 'results.json');
const MARKDOWN_REPORT = path.join(RUN_DIR, 'report.md');
// Set before loading the store. Never replace checked-in reports or another
// test process's files. Use unique synthetic ownership even inside the fixture.
process.env.AGENT_ARTIFACT_DIR = FILES_DIR;

const {
  MIN_QUALITY_SCORE,
  MIN_TECHNICAL_SCORE,
  PIPELINE_VERSION,
  ROLES,
  runAdvancedDocumentPipeline,
} = require('../src/services/document-pipeline/advanced-document-pipeline');

const CASES = [
  ...[
    'word simple',
    'word academico extenso con apa 7',
    'tesis con portada indice referencias y anexos',
    'informe con tablas complejas',
    'contrato legal con clausulas',
    'reporte con anexos tecnicos',
    'documento con imagen institucional',
    'documento bilingue espanol ingles',
    'documento con indice automatico',
    'documento con citas y referencias',
    'documento con caracteres especiales ninos gestion y analisis',
    'documento en espanol profesional',
    'documento en ingles executive summary',
    'documento largo de investigacion',
    'documento con tabla grande',
    'documento de contenido mixto',
    'documento con archivos de referencia descritos',
    'documento de estres alta complejidad',
    'documento educativo con rubrica',
    'documento empresarial premium',
  ].map((objective, index) => ({
    id: `DOCX-${String(index + 1).padStart(3, '0')}`,
    format: 'docx',
    template: index % 5 === 4 ? 'legal' : index % 3 === 0 ? 'business' : 'academic',
    complexity: index >= 7 ? 'high' : 'standard',
    objective,
  })),
  ...[
    'excel con formulas',
    'excel dashboard ejecutivo',
    'excel multiples hojas',
    'excel con graficos',
    'excel con formato condicional',
    'excel con validaciones de datos',
    'excel con filtros y paneles congelados',
    'excel matriz academica',
    'excel kpi financiero',
    'excel base literaria',
    'excel analisis cronbach simulado',
    'excel spearman estructura',
    'excel ventas mensual',
    'excel control de calidad',
    'excel tablero tesis',
    'excel inventario profesional',
    'excel pipeline multiagente',
    'excel estres con formulas y charts',
    'excel interpretacion automatica',
    'excel reporte final descargable',
  ].map((objective, index) => ({
    id: `XLSX-${String(index + 1).padStart(3, '0')}`,
    format: 'xlsx',
    template: index % 2 === 0 ? 'business' : 'academic',
    complexity: index >= 10 ? 'high' : 'standard',
    objective,
  })),
  ...[
    'powerpoint ejecutivo',
    'powerpoint academico',
    'powerpoint con imagenes',
    'powerpoint con graficos',
    'powerpoint con notas del presentador',
    'powerpoint de tesis',
    'powerpoint pitch comercial',
    'powerpoint reporte financiero',
    'powerpoint educativo',
    'powerpoint legal resumido',
    'powerpoint tecnologia ia',
    'powerpoint propuesta premium',
    'powerpoint roadmap producto',
    'powerpoint con agenda',
    'powerpoint conclusiones',
    'powerpoint analisis mercado',
    'powerpoint arquitectura conceptual',
    'powerpoint estres de ocho slides',
    'powerpoint multiagente',
    'powerpoint entrega final',
  ].map((objective, index) => ({
    id: `PPTX-${String(index + 1).padStart(3, '0')}`,
    format: 'pptx',
    template: index % 3 === 0 ? 'business' : index % 3 === 1 ? 'academic' : 'premium',
    complexity: index >= 8 ? 'high' : 'standard',
    objective,
  })),
  ...[
    'pdf informe complejo',
    'pdf academico con secciones',
    'pdf empresarial con tabla de control',
    'pdf legal profesional',
    'pdf educativo',
    'pdf reporte de investigacion',
    'pdf con caracteres especiales',
    'pdf bilingue',
    'pdf extenso de dos paginas',
    'pdf de supervision qa',
    'pdf con metadatos',
    'pdf entrega descargable',
  ].map((objective, index) => ({
    id: `PDF-${String(index + 1).padStart(3, '0')}`,
    format: 'pdf',
    template: index % 4 === 3 ? 'legal' : index % 2 === 0 ? 'business' : 'academic',
    complexity: index >= 4 ? 'high' : 'standard',
    objective,
  })),
  ...[
    'html semantico',
    'html con tabla',
    'html con enlace',
    'html reporte ejecutivo',
    'html academico',
    'html educativo',
    'html legal',
    'html dashboard',
    'html documento largo',
    'html validacion visual',
  ].map((objective, index) => ({
    id: `HTML-${String(index + 1).padStart(3, '0')}`,
    format: 'html',
    template: index % 2 === 0 ? 'business' : 'academic',
    complexity: index >= 5 ? 'high' : 'standard',
    objective,
  })),
  ...[
    'markdown estructurado',
    'markdown con tabla',
    'markdown con enlace',
    'markdown academico',
    'markdown empresarial',
    'markdown educativo',
    'markdown legal',
    'markdown largo',
    'markdown anexos',
    'markdown qa',
  ].map((objective, index) => ({
    id: `MD-${String(index + 1).padStart(3, '0')}`,
    format: 'md',
    template: index % 2 === 0 ? 'academic' : 'premium',
    complexity: index >= 5 ? 'high' : 'standard',
    objective,
  })),
  ...[
    'csv valido simple',
    'csv matriz academica',
    'csv dashboard source',
    'csv con caracteres especiales',
    'csv estructura reporte',
    'csv alta complejidad',
    'csv entrega final',
    'csv regresion de validacion',
  ].map((objective, index) => ({
    id: `CSV-${String(index + 1).padStart(3, '0')}`,
    format: 'csv',
    template: index % 2 === 0 ? 'business' : 'academic',
    complexity: index >= 4 ? 'high' : 'standard',
    objective,
  })),
];

function assertFormatSpecific(result) {
  const { format, checks } = result.validation;
  if (format === 'docx') {
    assert.equal(checks.documentXml, true);
    // This corpus asks for tables. A conditional check can be true even
    // with no native table, so inspect the stored bytes as well.
    const main = new (require('pizzip'))(result.buffer).file('word/document.xml').asText();
    assert.match(main, /<w:tbl\b/);
    assert.doesNotMatch(main, /Se desarrolla [^<]*estructura profesional|aprobadas|Score mínimo/);
    assert.equal(checks.table, true);
    assert.equal(checks.headerFooter, true);
  } else if (format === 'xlsx') {
    assert.equal(checks.formulas, true);
    assert.equal(checks.charts, true);
    assert.equal(checks.conditionalFormatting, true);
    assert.equal(checks.dataValidation, true);
  } else if (format === 'pptx') {
    assert.equal(checks.slides, true);
    assert.equal(checks.charts, true);
    assert.equal(checks.media, true);
    assert.equal(checks.notes, true);
  } else if (format === 'pdf') {
    assert.equal(checks.header, true);
    assert.equal(checks.eof, true);
    assert.equal(checks.minPages, true);
  } else if (format === 'html') {
    assert.equal(checks.structure, true);
    assert.equal(checks.table, true);
    assert.equal(checks.links, true);
  } else if (format === 'md') {
    assert.equal(checks.structure, true);
    assert.equal(checks.table, true);
    assert.equal(checks.links, true);
  } else if (format === 'csv') {
    assert.equal(checks.header, true);
    assert.equal(checks.rows, true);
    assert.equal(checks.table, true);
  }
}

function mdCell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .slice(0, 240);
}

function renderReport({ startedAt, finishedAt, durationMs, rows, jsonReport }) {
  const passed = rows.filter((row) => row.result === 'PASS').length;
  const avgTechnical = Math.round(rows.reduce((sum, row) => sum + row.technicalScore, 0) / rows.length);
  const avgQuality = Math.round(rows.reduce((sum, row) => sum + row.qualityScore, 0) / rows.length);
  const avgOverall = Math.round(rows.reduce((sum, row) => sum + row.overallScore, 0) / rows.length);
  const byFormat = rows.reduce((acc, row) => {
    acc[row.format] = (acc[row.format] || 0) + 1;
    return acc;
  }, {});
  const table = rows.map((row) => (
    `| ${mdCell(row.id)} | ${mdCell(row.format)} | ${mdCell(row.complexity)} | ${mdCell(row.objective)} | ${mdCell(path.relative(RUN_DIR, row.filePath))} | ${mdCell(row.validations)} | ${row.result} | ${row.technicalScore}/${row.qualityScore}/${row.overallScore} | ${mdCell(row.observations)} |`
  )).join('\n');

  return `# Local document generation report

This run exercises the renderer and the private file store directly with synthetic data. It checks the returned file, owner, conversation, byte count and digest after removal of the temporary render directory.

| Run | Value |
| --- | --- |
| Version | ${PIPELINE_VERSION} |
| Started | ${startedAt} |
| Finished | ${finishedAt} |
| Duration | ${durationMs} ms |
| Passed | ${passed} / ${rows.length} |
| Technical threshold / mean | ${MIN_TECHNICAL_SCORE} / ${avgTechnical} |
| Quality threshold / mean | ${MIN_QUALITY_SCORE} / ${avgQuality} |
| Overall mean | ${avgOverall} |
| Results | ${path.relative(RUN_DIR, jsonReport)} |

| Format | Cases |
|---|---:|
${Object.entries(byFormat).map(([format, count]) => `| ${format} | ${count} |`).join('\n')}

## Commands To Reproduce

\`\`\`bash
node -c backend/src/services/document-pipeline/advanced-document-pipeline.js
node -c backend/src/routes/doc.js
node --test backend/tests/document-pipeline-100.test.js
\`\`\`

## Detailed Results

| ID | Type | Complexity | Objective | Generated file | Validations applied | Result | Scores T/Q/O | Observations |
|---|---|---|---|---|---|---|---|---|
${table}

## Scope

The scores describe the pipeline's internal checks. The run does not measure editorial quality, compatibility in a desktop office suite, external research, browser behavior or authenticated delivery through the deployment.
`;
}

test('advanced document pipeline generates and validates 100 real files', async () => {
  assert.equal(CASES.length, 100);
  const startedAt = new Date().toISOString();
  const started = Date.now();
  console.log('Document bank', RUN_DIR);
  await fs.mkdir(FILES_DIR, { recursive: true });
  await fs.mkdir(TELEMETRY_DIR, { recursive: true });

  const rows = [];
  for (const testCase of CASES) {
    // A chart needs actual observations. The no-input rejection is exercised
    // separately in pptx-user-table.test.js.
    const prompt = testCase.id === 'PPTX-004'
      ? 'Crea un PowerPoint sobre actividad regional. Incluye un gráfico de columnas.\nFuente: Ejemplo ficticio\n| Zona | Pedidos |\n| --- | ---: |\n| Sur | 0 |\n| Norte | 17 |\n| Centro | 12 |'
      : `Crear ${testCase.format} profesional: ${testCase.objective}. Incluir estructura premium, tablas cuando aplique, elementos visuales, validacion tecnica y entrega descargable. Caso ${testCase.id}.`;
    const result = await runAdvancedDocumentPipeline({
      prompt,
      format: testCase.format,
      template: testCase.template,
      complexity: testCase.complexity,
      outputDir: RENDER_DIR,
      userId: 'document-fixture',
      chatId: testCase.id,
      telemetryDir: TELEMETRY_DIR,
      maxRepairAttempts: 1,
    });

    assert.equal(result.plan.format, testCase.format, testCase.id);
    if (testCase.id === 'PPTX-004') {
      assert.deepEqual(result.plan.slidePlan.slides.find(slide => slide.chart)?.chart?.values, [0, 17, 12]);
      const zip = new (require('pizzip'))(result.buffer);
      assert.ok(zip.file('ppt/charts/chart1.xml'));
      assert.equal(zip.file(/^ppt\/embeddings\/.*\.xlsx$/).length, 1);
    }
    assert.ok(result.artifact.path?.startsWith(FILES_DIR + path.sep), 'must return the stored copy');
    const stored = await fs.readFile(result.artifact.path);
    assert.deepEqual(stored, result.buffer);
    assert.equal(crypto.createHash('sha256').update(stored).digest('hex'), result.artifact.sha256);
    assert.equal(result.artifact.size, stored.length);
    const receipt = JSON.parse(await fs.readFile(path.join(FILES_DIR, result.artifact.id + '.json'), 'utf8'));
    assert.equal(receipt.ownerUserId, 'document-fixture');
    assert.equal(receipt.chatId, testCase.id);
    assert.deepEqual(await fs.readdir(RENDER_DIR), []);
    assert.equal(result.validation.passed, true, `${testCase.id} should pass validation`);
    assert.ok(result.artifact.size > 250, `${testCase.id} should generate non-empty file`);
    assert.ok(/^[a-f0-9]{64}$/.test(result.artifact.sha256), `${testCase.id} should have sha256`);
    assert.ok(result.validation.technicalScore >= MIN_TECHNICAL_SCORE, `${testCase.id} technical score`);
    assert.ok(result.validation.qualityScore >= MIN_QUALITY_SCORE, `${testCase.id} quality score`);
    assert.deepEqual(result.roles, ROLES, `${testCase.id} should expose all pipeline roles`);
    assert.ok(result.events.some((event) => event.role === 'supervision' && event.status === 'complete'), `${testCase.id} supervised`);
    assert.ok(result.telemetryPath, `${testCase.id} telemetry path`);
    const diagnostic = JSON.parse(await fs.readFile(result.telemetryPath, 'utf8'));
    assert.equal(diagnostic.plan.format, testCase.format);
    assert.equal(diagnostic.validation.passed, true);
    assert.equal(diagnostic.artifact.size, result.buffer.length);
    for (const field of ['title', 'userRequest', 'researchQuery', 'blocks', 'slidePlan', 'draft', 'sourceContent']) {
      assert.equal(field in diagnostic.plan, false, testCase.id + ': private ' + field);
    }
    assert.equal('filename' in diagnostic.artifact, false);
    assert.equal('path' in diagnostic.artifact, false);
    assert.ok(diagnostic.events.every(event => !('message' in event)));
    assertFormatSpecific(result);

    rows.push({
      id: testCase.id,
      format: result.plan.format,
      complexity: result.plan.complexity,
      objective: testCase.objective,
      filePath: result.artifact.path,
      filename: result.artifact.filename,
      size: result.artifact.size,
      sha256: result.artifact.sha256,
      technicalScore: result.validation.technicalScore,
      qualityScore: result.validation.qualityScore,
      overallScore: result.validation.overallScore,
      validations: Object.entries(result.validation.checks).filter(([, ok]) => ok).map(([name]) => name).join(', '),
      result: result.validation.passed ? 'PASS' : 'FAIL',
      observations: `${result.events.length} events, ${result.attempts.length} attempt(s)`,
    });
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Date.now() - started;
  const report = {
    pipelineVersion: PIPELINE_VERSION,
    startedAt,
    finishedAt,
    durationMs,
    thresholds: { technical: MIN_TECHNICAL_SCORE, quality: MIN_QUALITY_SCORE },
    totals: {
      tests: rows.length,
      passed: rows.filter((row) => row.result === 'PASS').length,
    },
    rows,
  };
  await fs.mkdir(path.dirname(JSON_REPORT), { recursive: true });
  await fs.writeFile(JSON_REPORT, JSON.stringify(report, null, 2), 'utf8');
  await fs.writeFile(MARKDOWN_REPORT, renderReport({ startedAt, finishedAt, durationMs, rows, jsonReport: JSON_REPORT }), 'utf8');

  assert.equal(report.totals.passed, 100);
  if (process.env.SIRA_QA_OUTPUT) {
    const reader = path.resolve(__dirname, '../../scripts/workspace-qa/check-documents.py');
    const readback = require('node:child_process').execFileSync('python3', ['-B', reader, RUN_DIR], {
      encoding: 'utf8', timeout: 120_000,
    });
    const summary = JSON.parse(readback);
    assert.deepEqual(summary.failures, []);
    assert.equal(Object.values(summary.opened).reduce((count, n) => count + n, 0), 100);
    console.log('Independent readers', readback.trim());
  }
});
