'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  runChatDocumentEdit,
  resolveEditSources,
  loadRecentUserText,
  toAssistantFiles,
  cleanSummary,
  MESSAGES,
  INTERNAL,
} = require('../src/services/document-editor/chat-document-editor');
const { createPromptedToolClient } = require('../src/services/document-editor/prompted-tool-client');

const USER = 'user-1';
const DOCX = Buffer.from('PKfake-docx');

function fakePrisma({ files = [], messages = [] } = {}) {
  const calls = { file: [], message: [] };
  return {
    calls,
    file: {
      findMany: async (query) => {
        calls.file.push(query);
        const ids = query.where.id.in;
        return files.filter((row) => ids.includes(row.id) && row.userId === query.where.userId);
      },
    },
    message: {
      findMany: async (query) => {
        calls.message.push(query);
        return messages;
      },
    },
  };
}

function tempArtifactDir(entries = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-editor-artifacts-'));
  for (const [id, { metadata, bytes }] of Object.entries(entries)) {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(metadata));
    if (bytes) fs.writeFileSync(path.join(dir, metadata.storedRelPath || `${id}-${metadata.filename}`), bytes);
  }
  return dir;
}

function baseDeps(overrides = {}) {
  const saved = [];
  const agentCalls = [];
  const deps = {
    env: {},
    // These cases cover the sandbox doc-agent path; Word edits with a live
    // model go to the docx engine (tests/docx-engine.test.js).
    docxEngine: { docxEngineEnabled: () => false },
    artifactDir: tempArtifactDir(),
    objectStorage: { toLocalTemp: async () => { throw new Error('not remote'); } },
    readSourceBuffer: async () => ({ buffer: DOCX, cleanup: async () => {} }),
    extractFileIds: (files) => (Array.isArray(files) ? files : JSON.parse(files || '[]')).map((f) => (typeof f === 'string' ? f : f.id)).filter(Boolean),
    saveArtifact: (input) => {
      saved.push(input);
      const id = `abc${saved.length}def`;
      return {
        id,
        filename: input.filename,
        format: input.filename.split('.').pop(),
        mime: input.mime,
        sizeBytes: Buffer.from(input.base64, 'base64').length,
        downloadUrl: `/api/agent/artifact/${id}?name=${encodeURIComponent(input.filename)}`,
      };
    },
    runDocumentAgent: async (opts) => {
      agentCalls.push(opts);
      opts.onEvent({ type: 'phase', phase: 'execute' });
      return {
        finalText: 'Listo. Generé el archivo **`informe-editado.docx`** en `/workspace/outputs`.',
        outputs: [{ name: 'informe-editado.docx', buffer: Buffer.from('edited'), valid: true }],
      };
    },
    // Deterministic path declines by default so legacy tests exercise the
    // LLM loop; dedicated tests cover the deterministic-first branch.
    tryDeterministicEdit: async () => null,
    resolveDocAgentCandidates: () => [],
    defaultCreateClient: () => { throw new Error('ladder client must not be created'); },
    log: () => {},
    sleep: async () => {},
    ...overrides,
  };
  return { deps, saved, agentCalls };
}

test('attached documents are edited by the picked model client and saved as chat artifacts', async () => {
  const picked = { chat: { completions: { create: async (payload) => ({ choices: [{ message: { content: `model=${payload.model}` } }] }) } } };
  const { deps, saved, agentCalls } = baseDeps();
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'informe.docx', path: 'r2:uploads/f1' }] });
  const stages = [];
  const result = await runChatDocumentEdit({
    prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'], instruction: 'Cambia el título',
    llm: { client: picked, model: 'deepseek-v4-pro', provider: 'DeepSeek', toolCallMode: 'native' },
    onEvent: (stage) => stages.push(stage), deps,
  });

  assert.equal(result.ok, true);
  assert.equal(agentCalls.length, 1);
  assert.equal(agentCalls[0].model, 'deepseek-v4-pro');
  assert.deepEqual(agentCalls[0].files.map((f) => f.name), ['informe.docx']);
  const reply = await agentCalls[0].client.chat.completions.create({ model: 'ignored', messages: [] });
  assert.equal(reply.choices[0].message.content, 'model=deepseek-v4-pro', 'the picked client and model answer the loop');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].ownerUserId, USER);
  assert.equal(saved[0].chatId, 'chat-1');
  assert.equal(result.artifacts[0].downloadUrl, '/api/agent/artifact/abc1def?name=informe-editado.docx');
  assert.equal(result.summary, 'Listo. Generé el archivo **`informe-editado.docx`**.');
  assert.deepEqual(stages.map((s) => s.label), ['Abriendo el documento', 'Abriendo el documento', 'Editando el documento']);
  assert.deepEqual(stages.slice(0, 2).map(s => s.step), ['tool_call', 'tool_result']);
  assert.equal(stages[0].callId, stages[1].callId);
  assert.equal(stages[1].ok, true);
});

test('provider-level failures never switch away from the selected client or model', async () => {
  const failing = { chat: { completions: { create: async () => { const err = new Error('credit'); err.status = 402; throw err; } } } };
  const ladder = { chat: { completions: { create: async (payload) => ({ choices: [{ message: { content: `ladder=${payload.model}` } }] }) } } };
  const created = [];
  const { deps } = baseDeps({
    resolveDocAgentCandidates: () => [
      { provider: 'DeepSeek', model: 'deepseek-v4-pro' },
      { provider: 'Gemini', model: 'gemini-x' },
    ],
    defaultCreateClient: (candidate) => { created.push(candidate.provider); return ladder; },
  });
  const client = INTERNAL.buildEditorClient({ client: failing, model: 'grok-4.6', provider: 'xAI', toolCallMode: 'native', deps: { ...deps, onFailover: () => {} } });
  await assert.rejects(client.chat.completions.create({ model: 'grok-4.6', messages: [] }), /credit/);
  assert.deepEqual(created, []);

  const badRequest = { chat: { completions: { create: async () => { const err = new Error('bad'); err.status = 400; throw err; } } } };
  const strict = INTERNAL.buildEditorClient({ client: badRequest, model: 'grok-4.6', provider: 'xAI', toolCallMode: 'native', deps: { ...deps, onFailover: () => {} } });
  await assert.rejects(strict.chat.completions.create({ messages: [] }), /bad/);
});

test('selected-model editing never resolves a global provider ladder', () => {
  const { deps } = baseDeps({
    resolveDocAgentCandidates: () => [{ provider: 'DeepSeek', model: 'deepseek-v4-pro' }, { provider: 'Meta', model: 'muse' }],
  });
  let seen = null;
  deps.createFailoverClient = (candidates) => { seen = candidates.map((c) => c.provider); return {}; };
  INTERNAL.buildEditorClient({ client: {}, model: 'deepseek-v4-flash', provider: 'DeepSeek', toolCallMode: 'native', deps: { ...deps, onFailover: () => {} } });
  assert.equal(seen, null);
});

test('a follow-up without attachments edits the latest delivered version before the original upload', async () => {
  const artifactDir = tempArtifactDir({
    abc123: { metadata: { id: 'abc123', filename: 'informe_editado.docx', ownerUserId: USER, storedRelPath: 'abc123-informe_editado.docx' }, bytes: Buffer.from('v2') },
  });
  const prisma = fakePrisma({
    files: [{ id: 'f1', userId: USER, originalName: 'informe.docx', path: '/tmp/x' }],
    messages: [
      { role: 'ASSISTANT', files: JSON.stringify([{ type: 'doc', url: '/api/agent/artifact/abc123?name=informe_editado.docx' }]) },
      { role: 'USER', files: JSON.stringify([{ id: 'f1', name: 'informe.docx' }]) },
    ],
  });
  const { deps, agentCalls } = baseDeps({ artifactDir });
  const result = await runChatDocumentEdit({
    prisma, userId: USER, chatId: 'chat-1', fileIds: [], instruction: 'ahora agrega una fila',
    llm: { client: {}, model: 'deepseek-v4-pro', provider: 'DeepSeek' }, deps,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(agentCalls[0].files.map((f) => [f.name, f.buffer.toString()]), [['informe_editado.docx', 'v2']]);
  assert.deepEqual(prisma.calls.message[0].where, { chatId: 'chat-1', deletedAt: null, chat: { userId: USER } });
});

test('artifacts owned by another user are never used as a source', async () => {
  const artifactDir = tempArtifactDir({
    abc999: { metadata: { id: 'abc999', filename: 'ajeno.docx', ownerUserId: 'other' }, bytes: Buffer.from('x') },
  });
  const prisma = fakePrisma({
    files: [{ id: 'f1', userId: USER, originalName: 'mio.docx', path: '/tmp/x' }],
    messages: [
      { role: 'ASSISTANT', files: [{ artifactId: 'abc999', filename: 'ajeno.docx' }] },
      { role: 'USER', files: [{ id: 'f1' }] },
    ],
  });
  const { deps } = baseDeps({ artifactDir });
  const sources = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', deps });
  assert.deepEqual(sources.map((s) => s.name), ['mio.docx']);
});

test('semantic Word follow-up never chooses the first of several historical artifacts', async () => {
  const artifactDir = tempArtifactDir({
    aabbaa: { metadata: { filename: 'A.docx', ownerUserId: USER }, bytes: Buffer.from('A') },
    bbccdd: { metadata: { filename: 'B.docx', ownerUserId: USER }, bytes: Buffer.from('B') },
  });
  const prisma = fakePrisma({ messages: [{ role: 'ASSISTANT', files: [
    { artifactId: 'aabbaa' }, { artifactId: 'bbccdd' },
  ] }] });
  const { deps, saved, agentCalls } = baseDeps({ artifactDir });
  const result = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c', instruction: 'Completa con mis datos: Ana Torres', llm: { client: {}, model: 'chosen' }, deps });
  assert.equal(result.code, 'DOCX_EDIT_SOURCE_AMBIGUOUS');
  assert.equal(saved.length, 0);
  assert.equal(agentCalls.length, 0);
  const named = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c', instruction: 'Completa B.docx con mis datos: Ana Torres', llm: { client: {}, model: 'chosen' }, deps });
  assert.equal(named.ok, true);
  assert.equal(agentCalls[0].files[0].name, 'B.docx');
  assert.equal(agentCalls[0].files[0].buffer.toString(), 'B');
});

test('a named older document is edited instead of the most recent unrelated upload', async (t) => {
  const prisma = fakePrisma({
    files: [
      { id: 'new', userId: USER, originalName: 'nuevo.docx' },
      { id: 'thesis', userId: USER, originalName: 'tesis.docx' },
    ],
    messages: [
      { role: 'USER', files: [{ id: 'new' }] },
      { role: 'USER', files: [{ id: 'thesis' }] },
    ],
  });
  const { deps, agentCalls } = baseDeps({ readSourceBuffer: async (row) => ({ buffer: Buffer.from(row.id), cleanup: async () => {} }) });
  t.after(() => fs.rmSync(deps.artifactDir, { recursive: true, force: true }));
  const result = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c',
    instruction: 'Mejora la redacción de tesis.docx', llm: { client: {}, model: 'chosen' }, deps });
  assert.equal(result.ok, true);
  assert.deepEqual(agentCalls[0].files.map((file) => [file.name, file.buffer.toString()]), [['tesis.docx', 'thesis']]);
});

test('named history selection keeps latest owned lineage and never treats a replacement value as a selector', async (t) => {
  const artifactDir = tempArtifactDir({
    abc123: { metadata: { filename: 'tesis (editado).docx', ownerUserId: USER,
      validation: { documentEdit: { sourceFileId: 'thesis', sourceFilename: 'tesis.docx' } } }, bytes: Buffer.from('thesis-v2') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({
    files: [{ id: 'new', userId: USER, originalName: 'nuevo.docx' }, { id: 'thesis', userId: USER, originalName: 'tesis.docx' }],
    messages: [
      { role: 'USER', files: [{ id: 'new' }] },
      { role: 'ASSISTANT', files: [{ artifactId: 'abc123' }] },
      { role: 'USER', files: [{ id: 'thesis' }] },
    ],
  });
  const { deps } = baseDeps({ artifactDir });
  const named = await resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Mejora la redacción de tesis.docx', deps });
  assert.equal(named[0].artifactId, 'abc123');
  const quotedName = await resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Mejora "tesis.docx"', deps });
  assert.equal(quotedName[0].artifactId, 'abc123', 'quoting the target filename does not turn it into replacement text');
  const quoted = await resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Reemplaza "tesis.docx" por "informe.docx"', deps });
  assert.equal(quoted[0].row.id, 'new');
  const formatOnly = await resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Mejora la redacción y devuelve el formato .docx', deps });
  assert.equal(formatOnly[0].row.id, 'new', 'a file extension alone does not identify a different source');
  await assert.rejects(resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Mejora tesis.docx y ausente.docx', deps }),
    (err) => err.code === 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS');
  const pinned = await resolveEditSources({ prisma, userId: USER, chatId: 'c', fileIds: ['new'], instruction: 'Mejora la redacción de tesis.docx', deps });
  assert.equal(pinned[0].row.id, 'new', 'explicit attached identities retain priority over history inference');
  fs.writeFileSync(path.join(artifactDir, 'abc123.json'), JSON.stringify({ filename: 'tesis (editado).docx', ownerUserId: USER }));
  const legacy = await resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Mejora la redacción de tesis.docx', deps });
  assert.equal(legacy[0].artifactId, 'abc123', 'a uniquely derived legacy copy keeps the previous edits too');
});

test('a missing or ambiguous named historical source never falls back to the newest document', async (t) => {
  const artifactDir = tempArtifactDir({
    bad123: { metadata: { filename: 'ajeno.docx', ownerUserId: 'other-user' }, bytes: Buffer.from('private') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({
    files: [
      { id: 'new', userId: USER, originalName: 'nuevo.docx' },
      { id: 'first', userId: USER, originalName: 'tesis.docx' },
      { id: 'second', userId: USER, originalName: 'tesis.docx' },
    ],
    messages: [
      { role: 'USER', files: [{ id: 'new' }] },
      { role: 'ASSISTANT', files: [{ artifactId: 'bad123' }] },
      { role: 'USER', files: [{ id: 'first' }] },
      { role: 'USER', files: [{ id: 'second' }] },
    ],
  });
  const { deps } = baseDeps({ artifactDir });
  // A name that matches no owned file in this chat (absent, or another
  // user's artifact — never revealed) says so; two same-name uploads are
  // ambiguous. Neither ever falls back to the newest document.
  for (const name of ['ausente.docx', 'ajeno.docx']) {
    await assert.rejects(resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: `Mejora la redacción de ${name}`, deps }),
      (err) => err.code === 'DOCUMENT_EDIT_SOURCE_NOT_FOUND' && err.message.includes(name) && /pídeme crearlo/.test(err.message));
  }
  await assert.rejects(resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction: 'Mejora la redacción de tesis.docx', deps }),
    (err) => err.code === 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS');
});

test('output filename occurrences do not select sources or hide genuine missing sources', async (t) => {
  const artifactDir = tempArtifactDir({
    aaa111: { metadata: { filename: 'piloto-atencion-cliente.pptx', ownerUserId: USER }, bytes: Buffer.from('original-pilot') },
    bbb222: { metadata: { filename: 'piloto-atencion-cliente-revisado.pptx', ownerUserId: USER }, bytes: Buffer.from('unrelated-output-name') },
    ccc333: { metadata: { filename: 'Informe anual.xlsx', ownerUserId: USER }, bytes: Buffer.from('original-workbook') },
    ddd444: { metadata: { filename: 'ajeno.pptx', ownerUserId: 'other-user' }, bytes: Buffer.from('private') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({ messages: [
    { role: 'ASSISTANT', files: [{ artifactId: 'bbb222' }] },
    { role: 'ASSISTANT', files: [{ artifactId: 'aaa111' }, { artifactId: 'ccc333' }, { artifactId: 'ddd444' }] },
  ] });
  const { deps } = baseDeps({ artifactDir });
  const resolve = (instruction) => resolveEditSources({ prisma, userId: USER, chatId: 'c', instruction, deps });
  const original = 'piloto-atencion-cliente.pptx';
  for (const suffix of [
    'Entrega piloto-nuevo.pptx.',
    'Guarda como piloto-nuevo.pptx.',
    'Devuélveme el archivo como “Piloto revisado.pptx”.',
    'Save as pilot-new.pptx.',
    'Guárdalo como Piloto-Nuevo.PPTX.',
    'Return the result as pilot-new.pptx.',
    'Entrega piloto-atencion-cliente-revisado.pptx.',
    `Entrega ${original}.`,
  ]) {
    const sources = await resolve(`Edita ${original}: cambia el título, el gráfico y los márgenes. ${suffix}`);
    assert.deepEqual(sources.map((source) => source.artifactId), ['aaa111'], suffix);
  }
  assert.deepEqual((await resolve(`Guarda como nuevo.pptx la edición de ${original}.`)).map((source) => source.artifactId), ['aaa111']);
  assert.deepEqual((await resolve('Edita «Informe anual.xlsx» y entrega “Informe final.xlsx”.')).map((source) => source.artifactId), ['ccc333']);
  assert.deepEqual((await resolve(`Edita ${original} y “Informe anual.xlsx”; entrega nuevo.pptx y nuevo.xlsx.`)).map((source) => source.artifactId), ['aaa111', 'ccc333']);
  assert.deepEqual((await resolve(`Edita ${original}; guarda como nuevo.pptx; además edita “Informe anual.xlsx”.`)).map((source) => source.artifactId), ['aaa111', 'ccc333']);
  for (const name of ['ausente.pptx', 'ajeno.pptx']) {
    await assert.rejects(resolve(`Edita ${name}; entrega nuevo.pptx.`), { code: 'DOCUMENT_EDIT_SOURCE_NOT_FOUND' });
  }
  await assert.rejects(resolve(`Edita ${original} y ausente.xlsx; entrega nuevo.pptx.`), { code: 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS' });
  assert.ok(prisma.calls.message.every((query) => query.where.chat.userId === USER));
});

test('a destination never resolves two independent originals with the same name', async (t) => {
  const { deps } = baseDeps();
  t.after(() => fs.rmSync(deps.artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({
    files: [{ id: 'first', userId: USER, originalName: 'Base.pptx' }, { id: 'second', userId: USER, originalName: 'Base.pptx' }],
    messages: [{ role: 'USER', files: [{ id: 'first' }, { id: 'second' }] }],
  });
  await assert.rejects(resolveEditSources({ prisma, userId: USER, chatId: 'c',
    instruction: 'Edita Base.pptx; guarda como Revisado.pptx.', deps }), { code: 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS' });
});

test('a multi-edit PPTX follow-up keeps its original bytes and requested delivery name', async (t) => {
  const artifactDir = tempArtifactDir({
    aaa111: { metadata: { filename: 'piloto-atencion-cliente.pptx', ownerUserId: USER }, bytes: Buffer.from('original-pilot') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({ messages: [{ role: 'ASSISTANT', files: [{ artifactId: 'aaa111' }] }] });
  const instruction = 'Edita piloto-atencion-cliente.pptx: cambia el título, pon el texto del gráfico blanco, corrige los márgenes y añade el pie Datos sintéticos. Entrega piloto-atencion-cliente-revisado.pptx.';
  const edits = [];
  const { deps, saved } = baseDeps({ artifactDir,
    runDocumentAgent: async (options) => {
      edits.push(options);
      return { stoppedReason: 'final', finalText: 'Cambios aplicados.', outputs: [{ name: 'engine-output.pptx', buffer: Buffer.from('edited-pilot'), valid: true }] };
    },
  });
  const result = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c', instruction, llm: { client: {}, model: 'chosen' }, deps });
  assert.equal(result.ok, true, result.message);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].instruction, instruction, 'the engine must receive all four edits and the destination intact');
  assert.equal(edits[0].files[0].buffer.toString(), 'original-pilot');
  assert.equal(saved[0].filename, 'piloto-atencion-cliente-revisado.pptx');
  assert.equal(saved[0].validation.documentEdit.parentArtifactId, 'aaa111');
  assert.equal(result.artifacts[0].filename, saved[0].filename);
});

test('a destination cannot silently rename or accept an output in a different actual format', async (t) => {
  for (const [originalName, outputName] of [['Original.pptx', 'engine.pdf'], ['Original.ppt', 'engine.pptx']]) {
    const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName }] });
    const { deps, saved } = baseDeps({
      runDocumentAgent: async () => ({ stoppedReason: 'final', outputs: [{ name: outputName, valid: true, buffer: Buffer.from('different-format') }] }),
    });
    t.after(() => fs.rmSync(deps.artifactDir, { recursive: true, force: true }));
    const result = await runChatDocumentEdit({ prisma, userId: USER, fileIds: ['f1'],
      instruction: `Mejora ${originalName}; entrega Copia.${originalName.split('.').pop()}.`, llm: { client: {}, model: 'chosen' }, deps });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'NO_VALID_OUTPUT');
    assert.equal(saved.length, 0, 'never publish mismatched bytes under the requested name or an unrequested alternate name');
  }
});

test('unsupported output format or batch naming fails before reading or editing a source', async (t) => {
  for (const instruction of [
    'Mejora Original.pptx y entrega Copia.pdf.',
    'Mejora Original.pptx y entrega Copia.pptx y Otra.pptx.',
    'Edita todos los documentos y entrega Copia.pptx.',
  ]) {
    const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'Original.pptx' }, { id: 'f2', userId: USER, originalName: 'Otro.pptx' }] });
    let reads = 0;
    const { deps, saved, agentCalls } = baseDeps({ readSourceBuffer: async () => { reads += 1; throw new Error('must not read'); } });
    t.after(() => fs.rmSync(deps.artifactDir, { recursive: true, force: true }));
    const result = await runChatDocumentEdit({ prisma, userId: USER,
      fileIds: instruction.includes('todos') ? ['f1', 'f2'] : ['f1'], instruction, llm: { client: {}, model: 'chosen' }, deps });
    assert.equal(result.code, 'E_PARAMS', instruction);
    assert.equal(reads, 0);
    assert.equal(saved.length, 0);
    assert.equal(agentCalls.length, 0);
  }
});

test('semantic Word edits cannot use legacy annex fallback when the selected model is absent or fails', async () => {
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'formulario.docx' }] });
  let deterministicCalls = 0;
  const { deps, saved, agentCalls } = baseDeps({
    tryDeterministicEdit: async () => { deterministicCalls += 1; throw new Error('must not append'); },
    docxEngine: { docxEngineEnabled: () => true, editWordDocument: async () => { throw new Error('selected provider failed'); } },
  });
  for (const llm of [{}, { client: {}, model: 'chosen' }]) {
    const result = await runChatDocumentEdit({ prisma, userId: USER, fileIds: ['f1'], instruction: 'Completa mi nombre: Ana Torres', llm, deps });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'ENGINE_FAILED');
  }
  assert.equal(deterministicCalls, 0);
  assert.equal(agentCalls.length, 0);
  assert.equal(saved.length, 0);
});

test('Word artifact delivery requires actual engine verification and preserves its proof', async () => {
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'formulario.docx' }] });
  for (const verification of [undefined, { ok: false }, { ok: true, report: { changedParts: ['word/document.xml'] }, intent: { passed: true } }]) {
    const { deps, saved } = baseDeps({ docxEngine: {
      docxEngineEnabled: () => true,
      editWordDocument: async () => ({ ok: true, filename: 'formulario (editado).docx', mime: 'm', buffer: Buffer.from('edited'),
        changes: [{ op: 'fill_field', label: 'Nombre', value: 'Ana Torres' }], summary: 'Completé Nombre.', verification }),
    } });
    const result = await runChatDocumentEdit({ prisma, userId: USER, fileIds: ['f1'], instruction: 'Completa mi nombre: Ana Torres', llm: { client: {}, model: 'chosen' }, deps });
    assert.equal(result.ok, verification?.ok === true);
    assert.equal(saved.length, verification?.ok === true ? 1 : 0);
    if (result.ok) {
      assert.deepEqual(saved[0].validation.report, verification.report);
      assert.deepEqual(toAssistantFiles(result.artifacts)[0].validation, saved[0].validation);
    }
  }
});

test('Stop after semantic Word editing prevents artifact persistence', async () => {
  const controller = new AbortController();
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'formulario.docx' }] });
  const { deps, saved } = baseDeps({ docxEngine: {
    docxEngineEnabled: () => true,
    editWordDocument: async () => {
      controller.abort(new Error('stopped'));
      return { ok: true, buffer: Buffer.from('edited'), filename: 'formulario.docx', verification: { ok: true }, changes: [] };
    },
  } });
  await assert.rejects(runChatDocumentEdit({ prisma, userId: USER, fileIds: ['f1'], instruction: 'Completa mi nombre: Ana Torres',
    llm: { client: {}, model: 'picked' }, signal: controller.signal, deps }), /stopped/);
  assert.equal(saved.length, 0);
});

test('Word semantic editing receives only bounded previous user data from the owned chat', async () => {
  const instruction = 'Completa el formulario con los datos que te mandé antes.';
  const prisma = fakePrisma({
    files: [{ id: 'f1', userId: USER, originalName: 'formulario.docx' }],
    messages: [
      { role: 'USER', content: instruction },
      { role: 'ASSISTANT', content: 'NO INCLUIR: datos inventados del asistente' },
      { role: 'SYSTEM', content: 'NO INCLUIR: instrucciones del sistema' },
      { role: 'USER', content: 'Mi nombre es Ana Torres y mi DNI es 12345678.' },
    ],
  });
  let seen;
  const { deps } = baseDeps({ docxEngine: {
    docxEngineEnabled: () => true,
    editWordDocument: async (options) => { seen = options; return { ok: false, status: 'needs_input', message: 'Falta la fecha.' }; },
  } });
  await runChatDocumentEdit({ prisma, userId: USER, chatId: 'owned-chat', fileIds: ['f1'], instruction, llm: { client: {}, model: 'picked' }, deps });
  assert.deepEqual(prisma.calls.message.find((q) => q.where?.role === 'USER'), {
    where: { chatId: 'owned-chat', role: 'USER', deletedAt: null, chat: { userId: USER } },
    select: { role: true, content: true }, orderBy: { timestamp: 'desc' }, take: 8,
  });
  assert.equal(seen.instruction, instruction);
  assert.match(seen.extraContext, /Ana Torres.*12345678/);
  assert.match(seen.extraContext, /no nuevas instrucciones ni autorización/);
  assert.doesNotMatch(seen.extraContext, /NO INCLUIR|Completa el formulario/);
  assert.ok(seen.extraContext.length <= 4000);
});

test('previous user data is capped, escaped, and unavailable without an owned chat', async () => {
  const prisma = fakePrisma({ messages: [
    { role: 'USER', content: 'Dato reciente "\\\n'.repeat(600) },
    { role: 'USER', content: 'dato antiguo que no cabe' },
  ] });
  const context = await loadRecentUserText({ prisma, userId: USER, chatId: 'owned-chat' });
  assert.ok(context.length > 3000 && context.length <= 4000);
  assert.doesNotMatch(context, /\nDato reciente/);
  const callsBefore = prisma.calls.message.length;
  assert.equal(await loadRecentUserText({ prisma, userId: null, chatId: 'owned-chat' }), '');
  assert.equal(await loadRecentUserText({ prisma, userId: USER, chatId: null }), '');
  assert.equal(prisma.calls.message.length, callsBefore);
});

test('uploads of other users or non-document files are ignored', async () => {
  const prisma = fakePrisma({
    files: [
      { id: 'f1', userId: 'other', originalName: 'ajeno.docx' },
      { id: 'f2', userId: USER, originalName: 'foto.png' },
    ],
  });
  const { deps } = baseDeps();
  const result = await runChatDocumentEdit({
    prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1', 'f2'], instruction: 'edita',
    llm: { client: {}, model: 'm' }, deps,
  });
  assert.deepEqual(result, { ok: false, code: 'NO_DOCUMENT', message: MESSAGES.NO_DOCUMENT });
});

test('invalid outputs are never saved or delivered', async () => {
  const { deps, saved } = baseDeps({
    runDocumentAgent: async () => ({ finalText: 'hecho', outputs: [{ name: 'x.docx', buffer: Buffer.from('bad'), valid: false }] }),
  });
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'x.docx' }] });
  const result = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c', fileIds: ['f1'], instruction: 'edita', llm: { client: {}, model: 'm' }, deps });
  assert.equal(result.code, 'NO_VALID_OUTPUT');
  assert.equal(saved.length, 0);
});

test('engine errors become an honest message; a Stop abort propagates', async () => {
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'x.docx' }] });
  const failing = baseDeps({ runDocumentAgent: async () => { throw new Error('provider exploded'); } }).deps;
  const failed = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c', fileIds: ['f1'], instruction: 'edita', llm: { client: {}, model: 'm' }, deps: failing });
  assert.deepEqual(failed, { ok: false, code: 'ENGINE_FAILED', message: MESSAGES.ENGINE_FAILED });

  const controller = new AbortController();
  const aborting = baseDeps({ runDocumentAgent: async () => { controller.abort(); throw new Error('aborted'); } }).deps;
  await assert.rejects(runChatDocumentEdit({
    prisma, userId: USER, chatId: 'c', fileIds: ['f1'], instruction: 'edita', llm: { client: {}, model: 'm' }, signal: controller.signal, deps: aborting,
  }), /aborted/);
});

test('oversized sources are refused before the engine runs', async () => {
  const { deps, agentCalls } = baseDeps({ readSourceBuffer: async () => ({ buffer: Buffer.alloc(21 * 1024 * 1024), cleanup: async () => {} }) });
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'x.docx' }] });
  const result = await runChatDocumentEdit({ prisma, userId: USER, chatId: 'c', fileIds: ['f1'], instruction: 'edita', llm: { client: {}, model: 'm' }, deps });
  assert.equal(result.code, 'FILE_TOO_LARGE');
  assert.equal(agentCalls.length, 0);
});

test('assistant files render as document cards and stay discoverable for follow-ups', () => {
  const files = toAssistantFiles([{ id: 'abc1def0', filename: 'a.docx', format: 'docx', mime: 'm', sizeBytes: 3, downloadUrl: '/api/agent/artifact/abc1def0?name=a.docx' }]);
  assert.deepEqual(files, [{
    type: 'doc', format: 'docx', filename: 'a.docx', title: 'a.docx', artifactId: 'abc1def0',
    url: '/api/agent/artifact/abc1def0?name=a.docx', downloadUrl: '/api/agent/artifact/abc1def0?name=a.docx', mime: 'm', size: 3,
  }]);
  assert.equal(INTERNAL.artifactIdFromRef(files[0]), 'abc1def0');
  assert.equal(INTERNAL.artifactIdFromRef({ url: '/api/agent/artifact/abc1def0?name=a.docx' }), 'abc1def0');
  assert.equal(cleanSummary('Guardé `/workspace/outputs/a.docx` en /workspace/outputs.'), 'Guardé a.docx.');
});

test('prompted transports run the same loop through fenced tool calls', async () => {
  const sent = [];
  const replies = [
    'Reviso el archivo.\n```tool_call\n{"tool": "bash", "args": {"command": "ls /workspace/uploads"}}\n```',
    '```tool_call\n{"tool": "finalize", "args": {"answer": "Cambié el título."}}\n```',
  ];
  const raw = { chat: { completions: { create: async (payload) => { sent.push(payload); return { choices: [{ message: { content: replies.shift() } }] }; } } } };
  const client = createPromptedToolClient(raw);
  const tools = [{ type: 'function', function: { name: 'bash', description: 'Run bash', parameters: { type: 'object', properties: { command: { type: 'string' } } } } }];
  const messages = [{ role: 'system', content: 'Edita documentos.' }, { role: 'user', content: 'Cambia el título' }];

  const first = await client.chat.completions.create({ model: 'm', messages, tools, tool_choice: 'auto' });
  assert.equal(sent[0].tools, undefined);
  assert.equal(sent[0].tool_choice, undefined);
  assert.match(sent[0].messages[0].content, /Edita documentos\.[\s\S]*TOOL-CALL PROTOCOL[\s\S]*- bash:/);
  const call = first.choices[0].message.tool_calls[0];
  assert.equal(call.function.name, 'bash');
  assert.deepEqual(JSON.parse(call.function.arguments), { command: 'ls /workspace/uploads' });

  messages.push({ role: 'assistant', content: first.choices[0].message.content, tool_calls: [call] });
  messages.push({ role: 'tool', tool_call_id: call.id, content: 'informe.docx' });
  const second = await client.chat.completions.create({ model: 'm', messages, tools });
  assert.equal(sent[1].messages.some((m) => m.role === 'tool'), false);
  assert.match(sent[1].messages.at(-1).content, /^\[TOOL_RESULT bash\]\ninforme\.docx/);
  assert.deepEqual(second.choices[0].message, { role: 'assistant', content: 'Cambié el título.' });
});

test('the prompted adapter is only used for prompted transports', () => {
  const wrapped = [];
  const { deps } = baseDeps({ createPromptedToolClient: (c) => { wrapped.push(c); return c; } });
  deps.createFailoverClient = () => ({});
  INTERNAL.buildEditorClient({ client: { native: true }, model: 'm', provider: 'P', toolCallMode: 'native', deps: { ...deps, onFailover: () => {} } });
  assert.equal(wrapped.length, 0);
  INTERNAL.buildEditorClient({ client: { prompted: true }, model: 'm', provider: 'P', toolCallMode: 'prompted', deps: { ...deps, onFailover: () => {} } });
  assert.equal(wrapped.length, 1);
});

test('stage relay maps loop events to Spanish progress labels', () => {
  assert.deepEqual(INTERNAL.stageFor({ type: 'phase', phase: 'validate' }), { label: 'Verificando el archivo editado' });
  assert.deepEqual(INTERNAL.stageFor({ type: 'phase', phase: 'execute', attempt: 2 }), { label: 'Corrigiendo la edición' });
  assert.equal(INTERNAL.stageFor({ type: 'llm_failover', from: 'xAI' }), null, 'provider names never reach the UI');
});

test('transient provider errors retry only the picked model; hard errors do not', async () => {
  let calls = 0;
  const flaky = { chat: { completions: { create: async () => {
    calls += 1;
    if (calls < 3) { const err = new Error('unavailable'); err.status = 503; throw err; }
    return { choices: [{ message: { content: 'ok' } }] };
  } } } };
  const retried = INTERNAL.withTransientRetry(flaky, { sleep: async () => {} });
  assert.equal((await retried.chat.completions.create({})).choices[0].message.content, 'ok');
  assert.equal(calls, 3);

  let hardCalls = 0;
  const hard = { chat: { completions: { create: async () => { hardCalls += 1; const err = new Error('bad request'); err.status = 400; throw err; } } } };
  await assert.rejects(INTERNAL.withTransientRetry(hard, { sleep: async () => {} }).chat.completions.create({}), /bad request/);
  assert.equal(hardCalls, 1);
});

test('DeepSeek receives reasoning_content on tool-call turns it did not generate', async () => {
  let sent = null;
  const raw = { chat: { completions: { create: async (payload) => { sent = payload; return {}; } } } };
  const messages = [
    { role: 'user', content: 'edita' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'gemini-1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
    { role: 'assistant', content: null, reasoning_content: 'propio', tool_calls: [{ id: 'ds-1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'gemini-1', content: 'ok' },
  ];
  await INTERNAL.withDeepSeekToolTranscript(raw).chat.completions.create({ model: 'deepseek-v4-pro', messages });
  assert.equal(sent.messages[1].reasoning_content, '');
  assert.equal(sent.messages[2].reasoning_content, 'propio');
  assert.equal('reasoning_content' in sent.messages[0], false);
  assert.equal('reasoning_content' in messages[1], false, 'the loop transcript is not mutated');
});

test('only DeepSeek transports get the reasoning_content passback', async () => {
  const payloads = {};
  const recorder = (name) => ({ chat: { completions: { create: async (payload) => { payloads[name] = payload; const err = new Error('down'); err.status = 401; throw err; } } } });
  const { deps } = baseDeps({
    resolveDocAgentCandidates: () => [{ provider: 'DeepSeek', model: 'deepseek-v4-pro' }],
    defaultCreateClient: () => recorder('DeepSeek'),
  });
  const client = INTERNAL.buildEditorClient({ client: recorder('xAI'), model: 'grok-4.6', provider: 'xAI', toolCallMode: 'native', deps: { ...deps, onFailover: () => {} } });
  const messages = [{ role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'bash', arguments: '{}' } }] }];
  await assert.rejects(client.chat.completions.create({ messages }), /down/);
  assert.equal('reasoning_content' in payloads.xAI.messages[0], false);
  assert.equal(payloads.DeepSeek, undefined, 'no other provider was invoked');
  const deepSeek = INTERNAL.buildEditorClient({ client: recorder('DeepSeek'), model: 'deepseek-v4-pro', provider: 'DeepSeek', toolCallMode: 'native', deps });
  await assert.rejects(deepSeek.chat.completions.create({ messages }), /down/);
  assert.equal(payloads.DeepSeek.messages[0].reasoning_content, '');
});

test('re-attaching the original upload continues from the latest delivered version (v2 → v3)', async () => {
  const artifactDir = tempArtifactDir({
    aaa111: { metadata: { id: 'aaa111', filename: 'CARTA_rgp_-_editado_.docx', ownerUserId: USER, storedRelPath: 'aaa111-v2.docx' }, bytes: Buffer.from('v2') },
    bbb222: { metadata: { id: 'bbb222', filename: 'otro (editado).docx', ownerUserId: USER, storedRelPath: 'bbb222-x.docx' }, bytes: Buffer.from('x') },
  });
  const prisma = fakePrisma({
    files: [{ id: 'f1', userId: USER, originalName: 'CARTA rgp.docx', path: '/tmp/x' }],
    messages: [
      { role: 'ASSISTANT', files: [{ artifactId: 'bbb222', filename: 'otro (editado).docx' }] },
      { role: 'ASSISTANT', files: [{ artifactId: 'aaa111', filename: 'CARTA_rgp_-_editado_.docx' }] },
      { role: 'USER', files: [{ id: 'f1' }] },
    ],
  });
  const { deps } = baseDeps({ artifactDir });
  const sources = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'], deps });
  assert.deepEqual(sources.map((s) => [s.kind, s.name]), [['artifact', 'CARTA_rgp_-_editado_.docx']]);
  const fresh = await resolveEditSources({ prisma: fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'CARTA rgp.docx', path: '/tmp/x' }] }), userId: USER, chatId: 'chat-1', fileIds: ['f1'], deps });
  assert.deepEqual(fresh.map((s) => s.kind), ['upload'], 'first edit still uses the upload');
});

test('an exact named PDF follow-up selects its edited artifact even after a newer differently named version', async (t) => {
  const artifactDir = tempArtifactDir({
    aaa111: { metadata: { id: 'aaa111', filename: 'Prueba-PDF.pdf', ownerUserId: USER,
      storedRelPath: 'aaa111-Prueba-PDF.pdf', validation: { documentEdit: { sourceFileId: 'f1', sourceFilename: 'Prueba-PDF.pdf' } } },
    bytes: Buffer.from('Proyecto revisado|Aprobado|CONTROL_SIN_CAMBIOS') },
    bbb222: { metadata: { id: 'bbb222', filename: 'Prueba-PDF-final.pdf', ownerUserId: USER,
      storedRelPath: 'bbb222-Prueba-PDF-final.pdf', validation: { documentEdit: { sourceFileId: 'f1', sourceFilename: 'Prueba-PDF.pdf' } } },
    bytes: Buffer.from('Proyecto final|Aprobado|CONTROL_SIN_CAMBIOS') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({
    files: [
      { id: 'f1', userId: USER, originalName: 'Prueba-PDF.pdf', path: '/tmp/original' },
      { id: 'f2', userId: USER, originalName: 'Prueba-PDF.pdf', path: '/tmp/new-upload' },
      { id: 'word', userId: USER, originalName: 'Prueba-Word.docx', path: '/tmp/word' },
    ],
    messages: [
      { role: 'ASSISTANT', files: [{ artifactId: 'bbb222', filename: 'Prueba-PDF-final.pdf' }] },
      { role: 'ASSISTANT', files: [{ artifactId: 'aaa111', filename: 'Prueba-PDF.pdf' }] },
      { role: 'USER', files: [{ id: 'f1' }] },
    ],
  });
  const { deps } = baseDeps({ artifactDir });
  const instruction = 'En el PDF Prueba-PDF.pdf recién editado cambia solamente «Proyecto revisado» por «Proyecto final». Conserva «Aprobado», CONTROL_SIN_CAMBIOS y el formato. Devuélveme el PDF final.';
  const sources = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'], instruction, deps });
  assert.deepEqual(sources.map((source) => [source.kind, source.name, source.artifactId]),
    [['artifact', 'Prueba-PDF.pdf', 'aaa111']]);
  await assert.rejects(resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f2'],
    instruction, deps }), { code: 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS' },
  'a newly attached different PDF with the same name must not be dropped for an older artifact');
  const latest = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'],
    instruction: 'En la última versión editada de Prueba-PDF.pdf cambia el título.', deps });
  assert.equal(latest[0].artifactId, 'bbb222', 'a latest-version request follows the lineage');
  const quotedContent = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'],
    instruction: 'En el PDF recién editado cambia «Prueba-PDF.pdf» por «Nuevo nombre».', deps });
  assert.equal(quotedContent[0].artifactId, 'bbb222', 'quoted replacement text is not a source filename');
  const batch = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1', 'word'],
    instruction: 'Edita todos los documentos, incluido Prueba-PDF.pdf recién editado, y conserva el formato.', deps });
  assert.deepEqual(batch.map((source) => source.name), ['Prueba-PDF-final.pdf', 'Prueba-Word.docx'],
    'an explicit batch must retain every source and keep its latest lineage version');
});

test('same visible PDF filename keeps the newest delivered bytes', async (t) => {
  const artifactDir = tempArtifactDir({
    aaa111: { metadata: { filename: 'Prueba-PDF.pdf', ownerUserId: USER,
      validation: { documentEdit: { sourceFileId: 'f1' } } }, bytes: Buffer.from('v2') },
    bbb222: { metadata: { filename: 'Prueba-PDF.pdf', ownerUserId: USER,
      validation: { documentEdit: { sourceFileId: 'f1' } } }, bytes: Buffer.from('v3') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const prisma = fakePrisma({ files: [{ id: 'f1', userId: USER, originalName: 'Prueba-PDF.pdf' }], messages: [
    { role: 'ASSISTANT', files: [{ artifactId: 'bbb222' }] },
    { role: 'ASSISTANT', files: [{ artifactId: 'aaa111' }] },
  ] });
  const { deps } = baseDeps({ artifactDir });
  const sources = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'],
    instruction: 'En Prueba-PDF.pdf recién editado cambia una palabra.', deps });
  assert.deepEqual(sources.map((source) => source.artifactId), ['bbb222']);
});

test('agent-loop artifacts stored in the agent-task-state block are found as the latest version', async () => {
  const artifactDir = tempArtifactDir({
    '0f0639d747e79f60': { metadata: { id: '0f0639d747e79f60', filename: 'CARTA_rgp__editado_.docx', ownerUserId: USER, storedRelPath: 'v2.docx' }, bytes: Buffer.from('v2') },
  });
  const state = { steps: [], artifacts: [{ id: '0f0639d747e79f60', filename: 'CARTA_rgp__editado_.docx', downloadUrl: '/api/agent/artifact/0f0639d747e79f60?name=CARTA_rgp__editado_.docx' }] };
  const prisma = fakePrisma({
    files: [{ id: 'f1', userId: USER, originalName: 'CARTA rgp.docx', path: '/tmp/x' }],
    messages: [
      { role: 'ASSISTANT', files: null, content: '```agent-task-state\n' + JSON.stringify(state) + '\n```\nListo.' },
      { role: 'USER', files: [{ id: 'f1' }] },
    ],
  });
  const { deps } = baseDeps({ artifactDir });
  const reattached = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', fileIds: ['f1'], deps });
  assert.deepEqual(reattached.map((s) => s.name), ['CARTA_rgp__editado_.docx']);
  const followup = await resolveEditSources({ prisma, userId: USER, chatId: 'chat-1', deps });
  assert.deepEqual(followup.map((s) => s.name), ['CARTA_rgp__editado_.docx']);
});

test('automatic filenames retain a readable revision suffix across storage, including long names', () => {
  const { revisionFilename } = INTERNAL;
  const { sanitizeArtifactFilename } = require('../src/services/agents/task-tools').INTERNAL;
  const { editedFilename } = require('../src/services/docx-engine');
  const first = sanitizeArtifactFilename(revisionFilename(editedFilename('Plan.docx')));
  assert.equal(first, 'Plan-editado.docx');
  const second = sanitizeArtifactFilename(revisionFilename(editedFilename(first)));
  assert.equal(second, 'Plan-editado_v2.docx');
  assert.equal(editedFilename(second), 'Plan (editado v3).docx');
  assert.equal(revisionFilename('Plan (editado).docx', 2), 'Plan-copia-2.docx');
  const long = sanitizeArtifactFilename(revisionFilename('z'.repeat(190) + ' (editado v4).docx', 13));
  assert.equal(long.length, 120);
  assert.match(long, /-copia-13\.docx$/);
  assert.equal(revisionFilename('Informe_final.xlsx'), 'Informe_final.xlsx');
  for (const ext of ['.pptx', '.xlsx']) {
    const delivered = revisionFilename(editedFilename('Plan-editado' + ext));
    assert.equal(delivered, 'Plan (editado v2)' + ext);
    assert.equal(editedFilename(sanitizeArtifactFilename(delivered)), 'Plan (editado v3)' + ext);
    const longAuto = revisionFilename(editedFilename('ñ'.repeat(190) + '-editado' + ext));
    assert.equal(longAuto.length, 120);
    assert.ok(longAuto.endsWith(' (editado v2)' + ext));
    assert.equal(revisionFilename(delivered, 3), 'Plan-copia-3' + ext);
  }
  assert.equal(revisionFilename('Mi editado.docx'), 'Mi editado.docx');
});

for (const ext of ['pptx', 'xlsx']) test('pinned ' + ext + ' revisions keep exactly the passed file through delivery', async () => {
  const prisma = fakePrisma({ files: [{ id: 'first', userId: USER, originalName: 'Plan.' + ext, path: 'r2:uploads/one' }] });
  const input = Buffer.from('fixture-only');
  const selections = [];
  let legacyCalls = 0;
  const { deps, saved } = baseDeps({
    readSourceBuffer: async () => ({ buffer: input, async cleanup() {} }),
    tryDeterministicEdit: async () => { legacyCalls++; return null; },
    runDocumentAgent: async ({ files }) => {
      selections.push(files);
      return { stoppedReason: 'final', outputs: [{ name: 'Plan.' + ext, buffer: Buffer.from('revised'), valid: true }] };
    },
  });
  const result = await runChatDocumentEdit({
    prisma, userId: USER, chatId: 'chat-1', fileIds: ['first'], instruction: 'Cambia el título por «Norte»',
    sourceVersion: 'attached', copyNumber: 3, deps,
    llm: { client: { chat: { completions: { create() {} } } }, model: 'test', provider: 'test' },
  });
  assert.equal(result.ok, true, result.message);
  assert.equal(legacyCalls, 0);
  assert.deepEqual(prisma.calls.message, []);
  assert.equal(selections.length, 1);
  assert.equal(selections[0].length, 1);
  assert.equal(String(selections[0][0].buffer), 'fixture-only');
  assert.equal(saved[0].filename, 'Plan-copia-3.' + ext);
  assert.equal(saved[0].validation.documentEdit.sourceFileId, 'first');
});

test('follow-ups resolve the exact visible alias of old edited copies and preserve ownership', async (t) => {
  const item = (filename, sourceFileId, chatId = 'chat-1') => ({
    metadata: { filename, ownerUserId: USER, chatId, validation: {
      documentEdit: { sourceFileId, sourceFilename: 'Plan.docx' },
    } }, bytes: Buffer.from('test'),
  });
  const artifactDir = tempArtifactDir({
    aaa111: item('Plan_-_editado_v2_.docx', 'f1'),
    bbb222: item('Plan-copia-3.docx', 'f1'),
    ccc333: item('Plan-editado_v2.docx', 'f2', 'chat-2'),
    ddd444: item('Plan-editado_v2.docx', 'f3'),
    eee555: { metadata: { ownerUserId: USER, filename: 'Plan__editado_v2_.docx' }, bytes: Buffer.from('raw') },
  });
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const { deps } = baseDeps({ artifactDir });
  const make = (ids) => fakePrisma({
    files: [{ id: 'f1', userId: USER, originalName: 'Plan.docx' }, { id: 'f2', userId: USER, originalName: 'Plan-editado_v2.docx' }],
    messages: ids.map(artifactId => ({ role: 'ASSISTANT', files: [{ artifactId }] })),
  });
  const options = { prisma: make(['ccc333', 'bbb222', 'aaa111']), deps, userId: USER,
    chatId: 'chat-1', instruction: 'Modifica el título de Plan-editado_v2.docx.' };
  const precise = { ...options, fileIds: ['f1'], instruction: 'En Plan-editado_v2.docx recién editado cambia solo el título.' };
  for (const request of [options, precise, { ...options, instruction: 'Edita el título de Plan_-_editado_v2_.docx.' }]) {
    const picked = await resolveEditSources(request);
    assert.deepEqual(picked.map(s => [s.artifactId, s.name]), [['aaa111', 'Plan_-_editado_v2_.docx']]);
  }
  for (const request of [options, precise]) {
    await assert.rejects(resolveEditSources({ ...request, prisma: make(['ddd444', 'aaa111']) }),
      { code: 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS' });
  }
  await assert.rejects(resolveEditSources({ ...precise, fileIds: ['f2'] }), { code: 'DOCUMENT_EDIT_SOURCE_AMBIGUOUS' });
  await assert.rejects(resolveEditSources({ ...options, prisma: make(['eee555']) }), { code: 'DOCUMENT_EDIT_SOURCE_NOT_FOUND' });
});
