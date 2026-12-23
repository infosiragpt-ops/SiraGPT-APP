'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const PizZip = require('pizzip');
const runner = require('../src/services/agent-runner');
const { needsVerification } = require('../src/services/agent-runner/verify');
const { OFFICE_OPS } = require('../src/services/agent-runner/tools.office');

const python = code => spawnSync('python3', ['-I', '-B', '-c', code], { stdio: 'ignore', timeout: 15000 }).status === 0;
const available = python('import lxml,openpyxl');
const rendering = available && python([
  'import shutil,PIL',
  'assert shutil.which("soffice") or shutil.which("libreoffice")',
  'assert all(shutil.which(t) for t in ("pdfinfo", "pdftoppm", "pdftotext"))',
].join('\n'));
if (process.env.CI || process.env.SIRA_TEST_LIBREOFFICE === '1') assert.ok(available, 'Requires lxml and openpyxl');

test('add_sheet requires a fresh native inspection even when it is the only operation', () => {
  const dst = 'outputs/anexo.xlsx';
  const args = { src: 'uploads/origen.xlsx', dst, ops: [{ op: 'add_sheet', sheet: 'Anexo', values: [[7]] }] };
  assert.ok(OFFICE_OPS.includes('add_sheet'));
  const edit = { tool: 'office_edit', ok: true, args, resultPreview: JSON.stringify({ ok: true, dst }) };
  const inspected = { tool: 'inspect_document', ok: true, args: { path: dst } };
  const verified = { tool: 'verify_visual', ok: true, args: { after: dst } };
  assert.equal(needsVerification([inspected, edit, verified], { strict: true }).reason, 'missing_document_inspection');
  assert.equal(needsVerification([edit, inspected, verified], { strict: true }).needed, false);
});

test('add_sheet handles native workbook fixtures, invalid inputs and failed batches', { skip: !available }, () => {
  const result = spawnSync('python3', ['-I', '-B', path.join(__dirname, 'python', 'test_sira_add_sheet.py'), '-v'],
    { encoding: 'utf8', timeout: 90_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran [1-9]\d* tests/);
});

test('the upload route adds a tab, inspects it and verifies computed totals before delivering one XLSX copy', {
  timeout: 240_000,
  skip: !rendering && process.env.SIRA_TEST_LIBREOFFICE !== '1' && 'Requires LibreOffice, Poppler and Python Office tools',
}, async t => {
  const previous = process.env.SIRAGPT_AGENT_ORCHESTRATOR;
  process.env.SIRAGPT_AGENT_ORCHESTRATOR = '0';
  t.after(() => {
    if (previous === undefined) delete process.env.SIRAGPT_AGENT_ORCHESTRATOR;
    else process.env.SIRAGPT_AGENT_ORCHESTRATOR = previous;
  });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-sheet-upload-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const input = new ExcelJS.Workbook();
  input.addWorksheet('Ventas').addRows([['Zona', 'Unidades'], ['Norte', 4], ['Sur', 7]]);
  const original = path.join(tmp, 'ventas.xlsx');
  const source = Buffer.from(await input.xlsx.writeBuffer());
  await fs.writeFile(original, source);
  const prisma = {
    generatedArtifact: { findMany: async () => [] },
    file: { findMany: async ({ where }) => {
      assert.deepEqual(where, { id: { in: ['local-sheet'] }, userId: 'qa-owner' });
      return [{ id: 'local-sheet', originalName: 'ventas.xlsx', path: original }];
    } },
  };
  const saved = [];
  t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact', item => {
    saved.push(item);
    return { id: 'abcde002', filename: item.filename, mime: item.mime, downloadUrl: '/api/agent/artifact/abcde002' };
  });

  // Only the model, upload metadata and final storage are simulated. The route,
  // agent loop, local sandbox, OOXML writer and automated checks run normally.
  const src = 'uploads/ventas.xlsx', dst = 'outputs/informe.xlsx';
  const steps = [
    ['inspect_document', { path: src, sheet: 'Ventas', range: 'A1:B3' }],
    ['office_edit', { src, dst, ops: [
      { op: 'add_sheet', sheet: 'Resumen', values: [['Zona', 'Doble'], ['Norte', null], ['Sur', null]] },
      { op: 'fill_formula', sheet: 'Resumen', range: 'B2:B3', formula: '=Ventas!B2*2' },
    ] }],
    ['inspect_document', { path: dst, sheet: 'Resumen', range: 'A1:B3' }],
    ['verify_visual', { before: src, after: dst, checklist: ['Conservar ventas y verificar la hoja Resumen'],
      expect: { cells: { 'Ventas!B2': 4, 'Resumen!A2': 'Norte', 'Resumen!B2': 8, 'Resumen!B3': 14 },
        formulas: { 'Resumen!B2': '=Ventas!B2*2', 'Resumen!B3': '=Ventas!B3*2' } } }],
  ];
  const replies = [];
  let calls = 0;
  const client = { chat: { completions: { create: async ({ messages }) => {
    const latest = messages.at(-1);
    if (latest?.role === 'tool') replies.push(JSON.stringify(latest.content));
    const step = steps.shift();
    const message = !step ? { content: 'Añadí la hoja Resumen en informe.xlsx.' } : {
      content: null, tool_calls: [{ id: 'qa-sheet-' + ++calls, type: 'function',
        function: { name: step[0], arguments: JSON.stringify(step[1]) } }],
    };
    return { choices: [{ message }] };
  } } } };
  const request = 'Edita el Excel adjunto. Añade una hoja Resumen con las zonas y una fórmula para duplicar sus unidades de Ventas.';
  const prompt = request + require('../src/services/document-editing/client-policy.json').join('\n');
  const result = await runner.runAgentRunnerForDocRoute({
    prisma, userId: 'qa-owner', chatId: 'qa-sheet', disableMemory: true, driver: 'local',
    client, fileIds: ['local-sheet'], prompt, routingPrompt: prompt, conversationContext: null,
  });

  assert.equal(result?.file?.filename, 'informe.xlsx', result?.message);
  assert.equal(steps.length, 0);
  assert.match(replies[2], /=Ventas!B3\*2/);
  assert.match(replies[3], /VEREDICTO: VERIFICADO/);
  assert.deepEqual(await fs.readFile(original), source);
  assert.equal(saved.length, 1);
  const delivered = new ExcelJS.Workbook();
  const data = Buffer.from(saved[0].base64, 'base64');
  const output = new PizZip(data);
  assert.deepEqual(output.file('xl/worksheets/sheet1.xml').asNodeBuffer(),
    new PizZip(source).file('xl/worksheets/sheet1.xml').asNodeBuffer());
  assert.match(output.file('docProps/app.xml').asText(), /TitlesOfParts[\s\S]*size="2"[\s\S]*Resumen/);
  await delivered.xlsx.load(data);
  assert.deepEqual(delivered.worksheets.map(tab => tab.name), ['Ventas', 'Resumen']);
  assert.equal(delivered.getWorksheet('Ventas').getCell('B2').value, 4);
  assert.equal(delivered.getWorksheet('Resumen').getCell('A3').value, 'Sur');
  assert.equal(delivered.getWorksheet('Resumen').getCell('B3').formula, 'Ventas!B3*2');
});
