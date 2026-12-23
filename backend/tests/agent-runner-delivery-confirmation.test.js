'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runAgentRunnerForChat } = require('../src/services/agent-runner');

async function deliver({ fail = [], signal, stored = () => {}, memoryStore } = {}) {
  const events = [], names = ['informe.md', 'notas.md'];
  const actions = names.flatMap(name => {
    const path = 'outputs/' + name;
    return [
      ['write_file', { path, content: '# Datos ficticios\nVersión de prueba de ' + name }],
      ['read_file', { path }],
      ['render_preview', { path }],
    ];
  });
  let requests = 0;
  const client = { chat: { completions: { create: async () => {
    const action = actions[requests++];
    const message = action
      ? { role: 'assistant', content: null, tool_calls: [
        { type: 'function', id: 'tool-' + requests, function: { name: action[0], arguments: JSON.stringify(action[1]) } },
      ] } : { role: 'assistant', content: 'Ambos documentos disponibles.' };
    return { choices: [{ message }] };
  } } } };
  const run = await runAgentRunnerForChat({
    instruction: 'Crea dos documentos Markdown. Genera informe.md y notas.md.',
    userId: 'synthetic-user', chatId: 'synthetic-chat', client, signal,
    standaloneDocument: !memoryStore, memoryStore, driver: 'local', maxIterations: 10,
    saveArtifact: async ({ filename, base64 }) => {
      events.push({ type: 'save', filename });
      assert.match(Buffer.from(base64, 'base64').toString(), /Datos ficticios/);
      if (fail.includes(filename)) throw new Error('synthetic storage exception');
      await stored(filename);
      return { filename, id: filename, downloadUrl: '/fixture/' + filename };
    },
    onEvent: e => events.push(e),
  });
  return { run, events, requests };
}

test('a partial save cannot confirm both downloads or claim a completed turn', async () => {
  const { run, events } = await deliver({ fail: ['notas.md'] });
  assert.deepEqual(run.artifacts.map(a => a.filename), ['informe.md'], run.summary);
  assert.equal(run.ok, false);
  assert.equal(run.partial, true);
  assert.equal(run.stoppedReason, 'artifact_persistence_partial');
  assert.match(run.summary, /1 de 2/);
  assert.doesNotMatch(run.summary, /Ambos documentos|synthetic storage/);
  const outputs = events.findLast(e => e.type === 'outputs');
  assert.equal(outputs.count, 1);
  assert.deepEqual(outputs.names, ['informe.md']);
  assert.equal(outputs.label, 'Incompleto');
  assert.equal(events.some(e => e.type === 'final' && e.verified !== false), false);
  assert.ok(events.indexOf(outputs) > events.findLastIndex(e => e.type === 'save'));
});


test('a fully saved set is announced once and only after the last write', async () => {
  const { run, events } = await deliver();
  assert.equal(run.ok, true);
  assert.equal(run.artifacts.length, 2);
  assert.equal(run.summary, 'Ambos documentos disponibles.');
  const saves = events.filter(e => e.type === 'save');
  assert.equal(saves.length, 2);
  assert.equal(events.filter(e => e.type === 'outputs').length, 1);
  assert.equal(events.filter(e => e.type === 'final').length, 1);
  for (const e of events.filter(e => ['final', 'outputs'].includes(e.type))) {
    assert.ok(events.indexOf(e) > events.indexOf(saves.at(-1)));
  }
});

test('no positive completion events escape when every save fails', async () => {
  const { run, events } = await deliver({ fail: ['notas.md', 'informe.md'] });
  assert.equal(run.ok, false);
  assert.equal(run.stoppedReason, 'artifact_persistence_failed');
  assert.equal(run.artifacts.length, 0);
  assert.equal(events.some(e => e.label === 'Listo' || e.type === 'file_artifact'), false);
  assert.equal(events.findLast(e => e.type === 'outputs').count, 0);
  assert.doesNotMatch(JSON.stringify(events), /Ambos documentos|synthetic storage/);
});


const { persistOutputs } = require('../src/services/agent-runner/artifacts');
const pair = ['one', 'two'].map(key => ({ name: key + '.md', buffer: Buffer.from(key), valid: true }));

test('a stop during a save silences its late result and does not start the next write', async () => {
  const abort = new AbortController();
  const writes = [], events = [];
  await assert.rejects(() => persistOutputs({
    outputs: pair, signal: abort.signal,
    saveArtifact: ({ filename }) => {
      writes.push(filename);
      abort.abort();
      return { id: filename, filename, downloadUrl: '/fake/' + filename };
    },
    onEvent: e => events.push(e),
  }), { name: 'AbortError' });
  assert.deepEqual(writes, ['one.md']);
  assert.deepEqual(events, []);
});

test('a stop during indexing cannot publish a late file card', async () => {
  const abort = new AbortController();
  const writes = [], events = [];
  await assert.rejects(() => persistOutputs({
    outputs: pair, userId: 'synthetic-user', chatId: 'synthetic-chat', signal: abort.signal,
    saveArtifact: ({ filename }) => {
      writes.push(filename);
      return { id: filename, filename, downloadUrl: '/fake/' + filename };
    },
    prisma: { generatedArtifact: { upsert() { abort.abort(); } } },
    onEvent: e => events.push(e),
  }), { name: 'AbortError' });
  assert.deepEqual(writes, ['one.md']);
  assert.deepEqual(events, []);
});

test('a colliding persistence identity cannot confirm two different files', async () => {
  const events = [];
  const saved = await persistOutputs({
    outputs: pair, saveArtifact: ({ filename }) => ({ filename, id: 'one', downloadUrl: '/one' }),
    onEvent: e => events.push(e),
  });
  assert.deepEqual(saved.map(s => s.filename), ['one.md']);
  assert.equal(events.filter(e => e.type === 'file_artifact').length, 1);
  assert.equal(events.at(-1).reason, 'artifact_persistence_failed');
});

test('memory records only the confirmed downloads and cannot restore an erased turn', async t => {
  const episodes = [];
  const memory = require('../src/services/agent-runner/memory');
  const store = { recall: async () => [], persist: async item => { episodes.push(item); } };
  const persist = memory.persistEpisode;
  t.mock.method(memory, 'persistEpisode', args => persist({ ...args, store, env: { SIRAGPT_AGENT_MEMORY: '1' } }));
  const { run } = await deliver({ memoryStore: store, fail: ['notas.md'] });
  assert.equal(run.stoppedReason, 'artifact_persistence_partial');
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].userId, 'synthetic-user');
  assert.equal(episodes[0].chatId, 'synthetic-chat');
  const result = episodes[0].note.split('Resultado: ').at(-1);
  assert.match(result, /1 de 2/);
  assert.match(result, /Archivos: informe\.md/);
  assert.doesNotMatch(result, /Ambos documentos|notas\.md/);
  episodes.length = 0;
  await deliver({ memoryStore: store, stored: async filename => {
    if (filename === 'informe.md') await require('../src/services/memory/erasure').erase('synthetic-user', async () => {});
  } });
  assert.equal(episodes.length, 0);
});

const officeReady = require('node:child_process').spawnSync('python3', ['-I', '-B', '-c', [
  'import shutil,docx,openpyxl,PIL,lxml',
  'assert shutil.which("soffice") or shutil.which("libreoffice")',
  'assert all(shutil.which(tool) for tool in ("pdfinfo", "pdftoppm", "pdftotext"))',
].join('\n')], { stdio: 'ignore', timeout: 15_000 }).status === 0;

test('the document entry maps each confirmed file to its own editable artifact', {
  timeout: 120_000,
  skip: !officeReady && process.env.SIRA_TEST_LIBREOFFICE !== '1' && 'Se necesitan Python, python-docx, openpyxl, Pillow, lxml, LibreOffice y Poppler',
}, async t => {
  assert.ok(officeReady, 'Se solicitó la comprobación completa de Office y faltan sus herramientas');
  // Real local runner, Python, Office packages and verification. Scripted
  // chat completions and an in-process file store for this test only.
  const { runAgentRunnerForDocRoute } = require('../src/services/agent-runner');
  const taskTools = require('../src/services/agents/task-tools');
  const saved = new Map();
  t.mock.method(taskTools, 'saveArtifact', item => {
    const id = 'abcdea' + saved.size;
    saved.set(id, item);
    return { id, filename: item.filename, mime: item.mime, downloadUrl: '/api/agent/artifact/' + id };
  });
  const actions = [
    ['execute_python', { code: [
      'from docx import Document',
      'from openpyxl import Workbook',
      'doc=Document(); doc.add_heading("Gastos de oficina", level=1); doc.add_paragraph("Costo total 418")',
      'doc.save("/workspace/outputs/informe.docx")',
      'wb=Workbook(); ws=wb.active; ws.title="Detalle"',
      'ws.append(["Concepto", "Costo"]); ws.append(["Oficina",418])',
      'wb.save("/workspace/outputs/detalle.xlsx")',
    ].join('\n') }],
    ['inspect_document', { path: 'outputs/informe.docx' }],
    ['verify_visual', { after: 'outputs/informe.docx', checklist: ['Título y total'], expect: { contains: ['Costo total 418'] } }],
    ['inspect_document', { path: 'outputs/detalle.xlsx' }],
    ['verify_visual', { after: 'outputs/detalle.xlsx', checklist: ['Fila de costos'], expect: { cells: { 'Detalle!B2': 418 } } }],
  ];
  let calls = 0;
  const client = { chat: { completions: { create: async () => {
    const step = actions[calls++];
    const message = step ? { role: 'assistant', content: null,
      tool_calls: [{ id: 'office-' + calls, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }],
    } : { role: 'assistant', content: 'Informe y detalle disponibles.' };
    return { choices: [{ message }] };
  } } } };
  const delivery = await runAgentRunnerForDocRoute({
    userId: 'qa-doc-owner', chatId: 'qa-doc-chat', client, driver: 'local', standaloneDocument: true, maxIterations: 9,
    prompt: 'Crea un documento Word y un archivo Excel con los gastos de oficina y el total de 418.',
  });
  assert.ok(delivery, 'the runner must claim this document request');
  assert.equal(delivery.files?.length, 2, delivery.message || delivery.content);
  assert.equal(saved.size, 2);
  assert.deepEqual(delivery.file, delivery.files[0]);
  assert.deepEqual(delivery.files.map(f => f.filename).sort(), ['detalle.xlsx', 'informe.docx']);
  for (const file of delivery.files) {
    const stored = saved.get(file.artifactId);
    assert.equal(stored.ownerUserId, 'qa-doc-owner');
    assert.equal(stored.chatId, 'qa-doc-chat');
    assert.equal(stored.filename, file.filename);
    assert.equal(file.url, '/api/agent/artifact/' + file.artifactId);
    const read = require('node:child_process').spawnSync('python3', ['-I', '-B', '-c', [
      'from io import BytesIO',
      'import sys',
      'src=BytesIO(sys.stdin.buffer.read())',
      'if sys.argv[1]=="docx":',
      ' from docx import Document',
      ' assert Document(src).paragraphs[-1].text=="Costo total 418"',
      'else:',
      ' from openpyxl import load_workbook',
      ' assert load_workbook(src)["Detalle"]["B2"].value==418',
    ].join('\n'), file.format], { input: Buffer.from(stored.base64, 'base64'), timeout: 15_000 });
    assert.equal(read.status, 0, String(read.stderr));
  }
});

test('file pairs advance only on distinct completed targets, not oscillation, aliases or failed reads', () => {
  const { cutOscillatingToolPair } = require('../src/services/agent-runner/engine-3h60');
  function review(paths, { failed = -1, first = 'write_file', second = 'render_preview', mismatch = false } = {}) {
    const calls = paths.map((p, i) => {
      const name = i % 2 ? second : first;
      const args = { [name === 'verify_visual' ? 'after' : 'path']: p, description: 'step ' + i };
      return { function: { name, arguments: JSON.stringify(args) } };
    });
    const steps = calls.slice(0, -1).map(({ function: f }, i) =>
      ({ tool: f.name, args: JSON.parse(f.arguments), ok: failed !== i }));
    if (mismatch) steps[0].args.path = 'outputs/else.md';
    return cutOscillatingToolPair(calls, { steps }).cut;
  }
  const [a, b, c] = ['outputs/a.md', 'outputs/b.md', 'outputs/c.md'];
  assert.equal(review([a, a, b, b]), false);
  assert.equal(review([a, a, b, b, c]), false);
  assert.equal(review([a, a, b, b, c, c]), false);
  assert.equal(review([a, a, b, b], { first: 'inspect_document', second: 'verify_visual' }), false);
  assert.equal(review([a, a, b, b], { first: 'read_file' }), false);
  assert.equal(review([a, a, b, b], { failed: 1 }), true);
  assert.equal(review([a, a, b, b], { mismatch: true }), true);
  for (const paths of [[a, a, a, a], [a, a, b, b, a], [a, a, b, b, a, a], [a, a, b, c],
    [a, b, c, b], [a, a, './' + a, './' + a], [a, a, 'outputs/../b.md', 'outputs/../b.md']]) {
    assert.equal(review(paths), true, paths.join(' -> '));
  }
  assert.equal(review([a, a, b, b], { second: 'edit_file' }), true);
});
