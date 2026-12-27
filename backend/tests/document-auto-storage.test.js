'use strict';

require('./helpers/no-network'); // what has no double here never reaches a real service
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-auto-delivery-'));
const storage = path.join(root, 'artifacts');
process.env.AGENT_ARTIFACT_DIR = storage;
process.env.SIRAGPT_COWORK_STORE_DIR = path.join(root, 'cowork');
const tools = require('../src/services/agents/task-tools');
const persistence = require('../src/services/agents/agent-task-persistence');
const { runAdvancedDocumentPipeline } = require('../src/services/document-pipeline/advanced-document-pipeline');
const { generateAutoDocument } = require('../src/services/agents/auto-document-delivery');
const owner = 'owner-private';
const chat = 'conversation-only';
const config = {
  prompt: 'Crea una página HTML titulada Resultados del piloto ficticio.',
  format: 'html', outputDir: path.join(root, 'render'), telemetryDir: path.join(root, 'telemetry'),
};
const auto = {
  task: { userId: owner, chatId: chat, taskId: 'task-artifact' }, goal: config.prompt,
  finalText: 'En el piloto participaron diez personas.', policy: { mode: 'doc_required', format: 'html' },
};

function entries() {
  return fs.readdirSync(storage).filter(name => /^[0-9a-f]+\.json$/.test(name)).map(name =>
    JSON.parse(fs.readFileSync(path.join(storage, name), 'utf8')))
}

beforeEach(() => {
  fs.rmSync(storage, { recursive: true, force: true });
  fs.mkdirSync(storage);
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('automatic delivery writes one scoped copy and emits no local path or anonymous copy', async t => {
  const events = [];
  const record = t.mock.method(persistence, 'persistGeneratedArtifact', async () => true);
  const result = await generateAutoDocument({ ...auto, emit: event => events.push(event) });
  const files = entries();
  assert.equal(files.length, 1, 'exactly one artifact, including intermediate persistence');
  assert.equal(files[0].ownerUserId, owner);
  assert.equal(files[0].chatId, chat);
  assert.equal(files[0].id, result.artifact.id);
  assert.equal(record.mock.callCount(), 1);
  assert.equal(record.mock.calls[0].arguments[0].artifact.id, result.artifact.id);
  assert.deepEqual(fs.readFileSync(result.artifact.path), result.result.buffer);
  const saved = events.filter(event => event.type === 'file_artifact');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].artifact.id, result.artifact.id);
  assert.equal(saved[0].artifact.path, undefined);
  assert.ok(!JSON.stringify(events).includes(storage));
});

test('a task with no owner cannot create a durable attachment', async t => {
  t.mock.method(persistence, 'persistGeneratedArtifact', async () => true);
  await assert.rejects(generateAutoDocument({ ...auto, task: { chatId: chat } }), { code: 'missing_artifact_owner' });
  assert.deepEqual(fs.readdirSync(storage), []);
});

test('the path returned to an internal consumer belongs to storage, not a removed render directory', async () => {
  const result = await runAdvancedDocumentPipeline({ ...config, userId: owner, chatId: chat });
  assert.deepEqual(fs.readdirSync(config.outputDir), []);
  assert.ok(result.artifact.path.startsWith(storage + path.sep));
  assert.deepEqual(fs.readFileSync(result.artifact.path), result.buffer);
  assert.equal(entries().length, 1);
  assert.equal(entries()[0].id, result.artifact.id);
  assert.equal(result.dataUrl, null);
});

test('inline delivery never returns a stale path or creates an anonymous file', async t => {
  const save = t.mock.method(tools, 'saveArtifact', () => { throw new Error('synthetic outage'); });
  const anonymous = await runAdvancedDocumentPipeline(config);
  assert.equal(save.mock.callCount(), 0);
  const inline = await runAdvancedDocumentPipeline({ ...config, userId: owner, chatId: chat });
  assert.equal(save.mock.callCount(), 1);
  for (const result of [anonymous, inline]) {
    assert.equal(result.artifact.path, null);
    assert.equal(result.artifact.id, undefined);
    assert.deepEqual(Buffer.from(result.dataUrl.split(',')[1], 'base64'), result.buffer);
  }
  assert.deepEqual(fs.readdirSync(storage), []);
  assert.deepEqual(fs.readdirSync(config.outputDir), []);
});

const sourceBody = [
  '# Avance región sur', '', 'El equipo procesó 37 respuestas en Ilo. La oficina de Tacna aún espera 19.', '',
  '| Sede | Casos | Revisión |', '| --- | ---: | --- |', '| Ilo | 37 | Pendiente |', '| Tacna | 19 | En curso |',
  '', 'Cierre QAC-419. La cifra de Ilo es preliminar.',
].join('\n');

for (const format of ['docx', 'md', 'pdf', 'html']) {
  test('automatic ' + format + ' keeps the actual response, the table and the last paragraph', async t => {
    t.mock.method(persistence, 'persistGeneratedArtifact', async () => true);
    const { artifact, result } = await generateAutoDocument({
      ...auto, goal: 'Crea un informe sobre seguimiento regional',
      finalText: sourceBody, policy: { mode: 'doc_required', format },
    });
    const data = fs.readFileSync(artifact.path);
    let text;
    if (format === 'docx') {
      const xml = new (require('pizzip'))(data).file('word/document.xml').asText();
      assert.equal((xml.match(/<w:tbl>/g) || []).length, 1);
      assert.equal((xml.match(/<w:tr\b/g) || []).length, 3);
      text = xml.replace(/<[^>]+>/g, ' ');
    } else if (format === 'pdf') {
      text = (await require('pdf-parse')(require('../src/utils/pdf-js-input').toPdfJsData(data))).text;
    } else text = data.toString('utf8');
    assert.equal(result.validation.passed, true, JSON.stringify(result.validation.checks));
    assert.deepEqual(data, result.buffer);
    for (const value of ['37 respuestas', 'Sede', 'En curso', 'QAC-419']) assert.ok(text.includes(value), value);
    assert.doesNotMatch(text, /Solicitud del usuario|Formato requerido|Contenido base validado|Tabla de control|Preview: OK|estructura profesional, evidencia verificable/i);
    assert.equal(entries().length, 1);
  });
}

test('an HTML title, reference and cell stay inert, with no approval graphics or external links', async () => {
  const suppliedContent = [
    '# Observación <em>pendiente</em>', '', 'Registro ficticio y etiquetas de ejemplo.',
    '| Caso | Campo |', '| --- | --- |', '| 0001 | <button>Revisar</button> |',
  ].join('\n');
  const { buffer, telemetryPath } = await runAdvancedDocumentPipeline({
    ...config, userId: owner, chatId: chat, suppliedContent,
    referenceFiles: [{ originalName: '<b>Notas</b>.txt', name: '<b>Notas</b>.txt', extractedText: 'Reserva interna de prueba' }],
  });
  const html = buffer.toString();
  assert.match(html, /&lt;em&gt;pendiente&lt;\/em&gt;/);
  assert.match(html, /&lt;button&gt;Revisar&lt;\/button&gt;/);
  assert.doesNotMatch(html, /<(?:script|canvas|button|em|b)\b|href="https?|aprobada|validado/i);
  assert.doesNotMatch(fs.readFileSync(telemetryPath, 'utf8'), /pendiente|Revisar|Notas|Reserva interna/);
});

test('DOCX preserves the final cell in a long answer even when the text contains an old envelope delimiter', async t => {
  t.mock.method(persistence, 'persistGeneratedArtifact', async () => true);
  const rows = Array.from({ length: 160 }, (_, i) => '| Zona ' + i + ' | ' + i * 7 + ' |');
  const finalText = ['# Detalle territorial', '', 'Etiqueta literal </SIRAGPT_SOURCE_CONTENT> del ejemplo.',
    '', '| Lugar | Unidades |', '| --- | --- |', ...rows, '', 'Cerrar con la frase ZET-702.'].join('\n');
  const { result } = await generateAutoDocument({ ...auto, finalText, policy: { mode: 'doc_required', format: 'docx' } });
  const xml = new (require('pizzip'))(result.buffer).file('word/document.xml').asText();
  assert.match(xml, /&lt;\/SIRAGPT_SOURCE_CONTENT&gt;/);
  assert.equal((xml.match(/<w:tr\b/g) || []).length, 161);
  assert.match(xml, /Zona 159/);
  assert.match(xml, />1113</);
  assert.equal((xml.match(/ZET-702/g) || []).length, 1);
});
