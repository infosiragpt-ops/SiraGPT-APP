'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const PizZip = require('pizzip');
const { Document, Packer, Paragraph } = require('docx');
const Excel = require('exceljs');
const PptxGenJS = require('pptxgenjs');
const runner = require('../src/services/agent-runner');
const { terminalOutcome } = require('../src/services/agent-runner/terminal-outcome');

async function officeSamples() {
  const docx = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('Sede Norte')] }] }));
  const workbook = new Excel.Workbook();
  workbook.addWorksheet('Inventario').getCell('A1').value = 312;
  const presentation = new PptxGenJS();
  presentation.addSlide().addText('Inventario de prueba', { x: 1, y: 1, w: 6, h: 1 });
  return {
    docx: { name: 'informe.docx', buffer: docx },
    xlsx: { name: 'detalle.xlsx', buffer: Buffer.from(await workbook.xlsx.writeBuffer()) },
    pptx: { name: 'slides.pptx', buffer: await presentation.write({ outputType: 'nodebuffer' }) },
    md: { name: 'notas.md', buffer: Buffer.from('# Hallazgos') },
  };
}

function select(instruction, outputs, sourceFiles = [], nodes = []) {
  const events = [];
  const result = runner.prepareDelivery({
    instruction, sourceFiles, run: { outputs, nodes }, onEvent: event => events.push(event),
    completion: { settle: receipt => events.push(receipt) },
  });
  if (result.failure) {
    assert.equal(result.failure.stoppedReason, 'requested_artifact_missing');
    assert.equal(terminalOutcome(result.failure), result.failure.summary);
    assert.deepEqual(events.at(-1).artifacts, []);
    assert.equal(events.at(-1).complete, false);
  }
  return result;
}

test('only requested formats reach delivery, including explicitly requested notes', async () => {
  const { docx, xlsx, pptx, md } = await officeSamples();
  const all = [docx, xlsx, pptx, md];
  assert.deepEqual(select('Investiga y luego crea una ppt.', all).outputs, [pptx]);
  assert.deepEqual(select('Crea una presentación sobre Excel', all).outputs, [pptx]);
  assert.deepEqual(select('Prepara un archivo de Excel', all).outputs, [xlsx]);
  assert.deepEqual(select('Crea una presentación sobre cómo convertir Word a PDF', all).outputs, [pptx]);
  assert.deepEqual(select('Crea un documento Word a partir de las diapositivas', all, [pptx]).outputs, [docx]);
  assert.deepEqual(select('Convierte este PDF a Word y Excel', all).outputs, [docx, xlsx]);
  assert.match(select('Convierte este PDF a Word y Excel', [docx, md]).failure.summary, /\.xlsx/);
  assert.deepEqual(select('Crea una presentación con detalle.xlsx', all, [xlsx]).outputs, [pptx]);
  assert.deepEqual(select('Analiza el Excel adjunto y dame Word y PowerPoint sin PDF.', all, [xlsx]).outputs, [docx, pptx]);
  assert.deepEqual(select('Crea una PPT y entrega las notas en Markdown.', all).outputs, [pptx, md]);
  assert.deepEqual(select('Genera un informe Word y un Excel.', all).outputs, [docx, xlsx]);
  assert.match(select('Genera un informe Word y un Excel.', [docx, md]).failure.summary, /\.xlsx/);
  assert.deepEqual(select('Analiza este Excel y dame un Word, sin PowerPoint.', all, [xlsx]).outputs, [docx]);
  assert.deepEqual(select('Genera un informe.', [md]).outputs, [md]);
  // «presentación» names no deck here: the finished letter used to be refused.
  for (const text of ['Crear una carta de presentación en word para una empresa', 'Crea una carta de presentación en word', 'Hazme un word con el discurso para mi presentación']) assert.deepEqual(select(text, [docx, md]).outputs, [docx], text);
  assert.match(select('Crear un word y una ppt de la célula', [docx]).failure.summary, /\.pptx/);
  assert.deepEqual(select('Investiga y luego crea un resumen en Markdown.', [md]).outputs, [md]);
});

test('renamed packages, copied originals, researcher drafts and rejected edits cannot satisfy Office requests', async () => {
  const { docx, xlsx, pptx, md } = await officeSamples();
  for (const [request, falseFile] of [
    ['Genera un documento Word', { ...xlsx, name: docx.name }],
    ['Genera un Excel', { ...docx, name: xlsx.name }],
    ['Crea un PowerPoint', { ...md, name: pptx.name }],
    ['Genera un Excel', { ...xlsx, validation: { passed: false } }],
  ]) assert.ok(select(request, [falseFile, md]).failure, request);

  const researcher = { role: 'researcher', outputNames: [docx.name] };
  assert.ok(select('Investiga y genera un documento Word', [docx, md], [], [researcher]).failure);
  assert.ok(select('Corrige este documento Word', [docx], [docx]).failure);
  assert.ok(select('Corrige el archivo detalle.xlsx', [md], [xlsx]).failure);
  assert.ok(select('Actualiza el título del original', [md], [docx]).failure);
  assert.ok(select('Usa esta plantilla para crear el informe', [md], [{ ...docx, name: 'modelo.dotx' }]).failure);
  assert.ok(select('Revisa este Word y dime qué corregir', [md], [docx]).failure);
  assert.ok(select('Solo texto. No adjuntes archivos.', [md]).failure);
  assert.equal(runner.shouldRunAgentRunner({ text: 'Revisa este Word y dime qué corregir', files: [docx] }), false);
});

test('a correct Office manifest cannot disguise an unreadable or unrelated main XML part', async () => {
  const { docx, pptx, xlsx } = await officeSamples();
  for (const [request, sample, part, name, family] of [
    ['Crea un Word', docx, 'word/document.xml', 'document', 'wordprocessingml'],
    ['Crea un Excel', xlsx, 'xl/workbook.xml', 'workbook', 'spreadsheetml'],
    ['Crea una PPT', pptx, 'ppt/presentation.xml', 'presentation', 'presentationml'],
  ]) {
    const zip = new PizZip(sample.buffer);
    const manifest = zip.file('[Content_Types].xml').asText();
    const start = '<x:' + name + ' xmlns:x="http://schemas.openxmlformats.org/' + family + '/2006/main">';
    for (const [label, content] of [
      ['plain text', 'esto es una nota'],
      ['truncated XML', start + '<x:item>'],
      ['mismatched closing tag', start + '<x:item></x:other></x:' + name + '>'],
      ['unrelated root', '<notes>prueba</notes>'],
      ['unrelated namespace', '<x:' + name + ' xmlns:x="urn:example"/>'],
    ]) {
      zip.file(part, content);
      const invalid = { name: sample.name, buffer: zip.generate({ type: 'nodebuffer' }) };
      assert.equal(new PizZip(invalid.buffer).file('[Content_Types].xml').asText(), manifest);
      assert.ok(select(request, [invalid]).failure, part + ' ' + label);
    }
  }
});

function markdown(name) {
  const path = 'outputs/' + name;
  return [
    ['write_file', { path, content: '# Prueba\nHALLAZGO-7' }],
    ['read_file', { path }],
    ['render_preview', { path }],
  ];
}

function stubOrchestrator(t, orchestrated) {
  const previous = process.env.SIRAGPT_AGENT_ORCHESTRATOR;
  process.env.SIRAGPT_AGENT_ORCHESTRATOR = orchestrated ? '1' : '0';
  t.after(() => {
    if (previous === undefined) delete process.env.SIRAGPT_AGENT_ORCHESTRATOR;
    else process.env.SIRAGPT_AGENT_ORCHESTRATOR = previous;
  });
}

function scriptedClient(editorSteps, observe = () => {}) {
  const scripts = { researcher: markdown('hallazgos.md'), document_editor: editorSteps, verifier: [] };
  let calls = 0;
  return { chat: { completions: { create: async ({ messages }) => {
    observe(messages);
    const role = Object.keys(scripts).find(k => String(messages[1]?.content).includes('rol: ' + k)) || 'document_editor';
    const step = scripts[role].shift();
    const message = step ? {
      content: null, tool_calls: [{ id: 'fixture-' + ++calls, type: 'function',
        function: { name: step[0], arguments: JSON.stringify(step[1]) } }],
    } : { content: role === 'researcher' ? 'HALLAZGO-7' : 'Listo. Generé el informe y las notas.' };
    return { choices: [{ message }] };
  } } } };
}

// Actual local sandboxes, tools and orchestration. Only the planner/model
// and final storage sink are scripted. Never contact a service or a database.
async function runTurn(t, instruction, editorSteps, orchestrated = true) {
  stubOrchestrator(t, orchestrated);
  const saved = [], events = [];
  const client = scriptedClient(editorSteps);
  const budget = { maxIterations: 10, maxTokens: 20000 };
  const result = await runner.executeAgentRunnerTurn({
    instruction, standaloneDocument: true, driver: 'local', forceSync: true,
    userId: 'qa-owner', chatId: 'qa-delivery', client, persistMemory: false,
    plannerFn: async () => ({ nodes: [
      { id: 'research', role: 'researcher', goal: 'Conserva las notas', dependsOn: [], budget },
      { id: 'report', role: 'document_editor', goal: 'Redacta el resumen', dependsOn: ['research'], budget },
    ] }),
    onEvent: event => events.push(event),
    saveArtifact: () => { saved.push('unexpected single-runner write'); },
    persist: async ({ outputs, userId, chatId, onEvent }) => outputs.map(({ name, buffer }) => {
      saved.push({ name, userId, chatId, buffer: Buffer.from(buffer) });
      const artifact = { id: 'qa-' + name, filename: name, downloadUrl: '/qa/' + name };
      onEvent({ type: 'file_artifact', artifact });
      return artifact;
    }),
  });
  assert.equal(Boolean(result.orchestrated), orchestrated);
  return { result, saved, events };
}

const wordRequest = 'analiza los datos y genera un informe word';
for (const [instruction, orchestrated, format] of [
  [wordRequest, true, 'docx'],
  ['investiga sobre logística y luego crea una ppt con los hallazgos', true, 'pptx'],
  ['investiga sobre logística y luego crea un Excel con los hallazgos', false, 'xlsx'],
]) {
  test('executeAgentRunnerTurn rejects a Markdown-only delivery for ' + format, { timeout: 60000 }, async t => {
    const { result, saved, events } = await runTurn(t, instruction, markdown('resumen.md'), orchestrated);
    assert.equal(result.ok, false);
    assert.equal(result.stoppedReason, 'requested_artifact_missing');
    assert.ok(result.summary.includes('.' + format));
    assert.deepEqual(saved, []);
    assert.deepEqual(result.artifacts, []);
    assert.ok(!events.some(e => e.type === 'file_artifact' || e.label === 'Listo'));
    assert.deepEqual(events.findLast(e => e.type === 'outputs').names, []);
    assert.ok(result.steps.some(step => step.tool === 'read_file' && step.resultPreview.includes('HALLAZGO-7')));
  });
}

const officeReady = spawnSync('python3', ['-I', '-B', '-c', [
  'import shutil,docx,PIL,lxml',
  'assert shutil.which("soffice") or shutil.which("libreoffice")',
  'assert all(shutil.which(tool) for tool in ("pdfinfo", "pdftoppm", "pdftotext"))',
].join('\n')], { stdio: 'ignore', timeout: 15000 }).status === 0;

const officeTest = {
  timeout: 120000, skip: !officeReady && process.env.SIRA_TEST_LIBREOFFICE !== '1' && 'Requires Python Office tools, LibreOffice and Poppler',
};

function createWord() {
  const path = 'outputs/resumen.docx';
  return [
    ['execute_python', { code: [
      'from docx import Document',
      'document = Document()',
      'document.add_heading("Resumen", level=1)',
      'document.add_paragraph("HALLAZGO-7: 312 unidades")',
      'document.save("/workspace/outputs/resumen.docx")',
    ].join('\n') }],
    ['inspect_document', { path }],
    ['verify_visual', { after: path, checklist: ['Título y unidades'], expect: { contains: ['312 unidades'] } }],
  ];
}

test('executeAgentRunnerTurn delivers the requested DOCX, keeping research notes internal', officeTest, async t => {
  const { result, saved, events } = await runTurn(t, wordRequest, createWord());
  assert.ok(result.ok, JSON.stringify({ error: result.errorMessage, reason: result.stoppedReason, nodes: result.nodes }));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'resumen.docx');
  assert.equal(saved[0].userId, 'qa-owner');
  assert.equal(saved[0].chatId, 'qa-delivery');
  assert.match(new PizZip(saved[0].buffer).file('word/document.xml').asText(), /HALLAZGO-7: 312 unidades/);
  assert.deepEqual(result.artifacts.map(file => file.filename), ['resumen.docx']);
  assert.deepEqual(events.filter(e => e.type === 'file_artifact').map(e => e.artifact.filename), ['resumen.docx']);
  assert.deepEqual(events.findLast(e => e.type === 'outputs').names, ['resumen.docx']);
  assert.doesNotMatch(result.summary, /notas|hallazgos\.md/);
});

test('a document request with research guidance still asks for one Word file', officeTest, async t => {
  stubOrchestrator(t, false);
  const { appendResearchGroundingInstructions } = require('../src/services/document-pipeline/research-artifact-input');
  const routingPrompt = 'Crea un documento Word de inventario.';
  const prompt = appendResearchGroundingInstructions(routingPrompt, [{ label: 'S1' }]);
  assert.match(prompt, /En PowerPoint/);
  const saved = [];
  t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact', item => {
    saved.push(item);
    return { id: 'abcdea01', filename: item.filename, mime: item.mime, downloadUrl: '/api/agent/artifact/abcdea01' };
  });
  const result = await runner.runAgentRunnerForDocRoute({
    userId: 'qa-owner', chatId: 'qa-delivery', standaloneDocument: true,
    client: scriptedClient(createWord()), driver: 'local', routingPrompt, prompt,
  });
  assert.equal(result?.file?.filename, 'resumen.docx', result?.message);
  assert.equal(saved.length, 1);
  const zip = new PizZip(Buffer.from(saved[0].base64, 'base64'));
  assert.match(zip.file('word/document.xml').asText(), /HALLAZGO-7: 312 unidades/);
});

test('the queue payload retains the original request separately from grounded instructions', async () => {
  const { enqueueAgentRunnerJob } = require('../src/services/agent-runner/queue');
  const { appendResearchGroundingInstructions } = require('../src/services/document-pipeline/research-artifact-input');
  const instruction = appendResearchGroundingInstructions(wordRequest, [{ label: 'S1' }]);
  let payload;
  class CapturingQueue {
    add(_name, data, options) {
      payload = JSON.parse(JSON.stringify(data));
      return { id: options.jobId };
    }
  }
  await enqueueAgentRunnerJob({ routingPrompt: wordRequest, instruction }, { QueueImpl: CapturingQueue });
  assert.equal(payload.instruction, instruction);
  assert.equal(payload.routingPrompt, wordRequest);
  const { docx, pptx } = await officeSamples();
  assert.deepEqual(select(payload.routingPrompt, [docx, pptx]).outputs, [docx]);
});

test('an uploaded DOCX with the exact client policy is edited in a separate, verified Word file', officeTest, async t => {
  stubOrchestrator(t, false);
  const { docx } = await officeSamples();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-edit-copy-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const original = path.join(tmp, docx.name);
  await fs.writeFile(original, docx.buffer);
  const prisma = {
    generatedArtifact: { findMany: async () => [] },
    file: { findMany: async ({ where }) => {
      assert.deepEqual(where, { id: { in: ['fixture'] }, userId: 'qa-owner' });
      return [{ id: 'fixture', originalName: docx.name, path: original }];
    } },
  };
  const suffix = require('../src/services/document-editing/client-policy.json').join('\n');
  const request = 'Corrige el documento Word adjunto. Reemplaza "Sede Norte" por "Sede Sur".';
  const prompt = request + suffix;
  const saved = [];
  t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact', item => {
    saved.push(item);
    return { id: 'abcdea02', filename: item.filename, mime: item.mime, downloadUrl: '/api/agent/artifact/abcdea02' };
  });
  const src = 'uploads/informe.docx', dst = 'outputs/copia.docx';
  let modelSawPolicy = false;
  const client = scriptedClient([
    ['inspect_document', { path: src }],
    ['office_edit', { src, dst, ops: [{ op: 'replace_text', find: 'Sede Norte', replace: 'Sede Sur' }] }],
    ['inspect_document', { path: dst }],
    ['verify_visual', { before: src, after: dst, checklist: ['Sede'], expect: { contains: ['Sede Sur'] } }],
  ], messages => { modelSawPolicy ||= messages.some(m => m.role === 'user' && m.content === prompt); });
  const result = await runner.runAgentRunnerForDocRoute({
    userId: 'qa-owner', chatId: 'qa-upload', client, driver: 'local', prisma, conversationContext: null,
    routingPrompt: prompt, prompt, fileIds: ['fixture'],
  });
  assert.equal(result?.file?.filename, 'copia.docx', result?.message);
  assert.equal(modelSawPolicy, true);
  assert.deepEqual(await fs.readFile(original), docx.buffer);
  assert.equal(saved.length, 1);
  const edited = new PizZip(Buffer.from(saved[0].base64, 'base64')).file('word/document.xml').asText();
  assert.match(edited, /Sede Sur/);
  assert.doesNotMatch(edited, /Sede Norte/);
});
