'use strict';

// The tool registry, artifact verification, version writes, SSE projection,
// chat reads and binary restores are real. Supply the two model replies, the
// sandbox bytes and test identities locally. This exercises the harness path,
// not the direct /document-edit producer or the HTTP /generate controller.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { backend, load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { attachRetryHistory } = require('./agent-task-retry-http.cjs');

const userId = 'owner', chatId = 'chat-1', projectId = 'project', fileId = 'notes';
const cardFrom = content => {
  const block = content.match(/^```agent-task-state\n([^\n]+)\n```/);
  assert.ok(block, 'expected a stored delivery, not a prose-only reply');
  const { artifacts } = JSON.parse(block[1]);
  assert.equal(artifacts.length, 1);
  return artifacts[0];
};

function provider(instruction) {
  const replies = [['document_edit', { instruction, fileIds: [fileId] }], ['finalize', { answer: 'Revisión lista.' }]];
  return { chat: { completions: { async create() {
    const [name, args] = replies.shift();
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
      { id: 'call-' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ] } }] };
  } } } };
}

test('a sandbox DOCX version survives the chat stream, PostgreSQL reload and restore', {
  timeout: 150_000,
}, async t => {
  const cluster = await postgres(t);
  const { sql, db, client } = await cluster(t, 'agent_edit');
  const reader = client();
  t.after(() => reader.$disconnect());
  await seedConversation(sql);
  for (const migration of ['20260703230000_add_file_versions', '20260811000000_add_file_version_content']) {
    await sql.query(fs.readFileSync(path.join(backend, 'prisma/migrations', migration, 'migration.sql'), 'utf8'));
  }
  await sql.query(`
    INSERT INTO projects (id, "userId", name, type, "hostingProvider", "isStarred", "createdAt", "updatedAt")
      VALUES ('project', 'owner', 'Ensayo', 'general', 'sira-cloud', false, now(), now());
    UPDATE chats SET "projectId" = 'project' WHERE id = 'chat-1';
  `);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-agent-edit-'));
  const artifacts = path.join(root, 'artifacts');
  const old = process.env.AGENT_ARTIFACT_DIR;
  process.env.AGENT_ARTIFACT_DIR = artifacts;
  t.after(() => {
    if (old === undefined) delete process.env.AGENT_ARTIFACT_DIR;
    else process.env.AGENT_ARTIFACT_DIR = old;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { word, p, run, digest } = load('./tests/helpers/synthetic-word');
  const { buildDocumentEditTool } = load('./src/services/agent-harness/tools/document-edit-tool');
  const { createToolRegistry } = load('./src/services/agent-harness/tool-registry');
  const { runAgenticChat } = load('./src/services/agentic-chat-stream');
  const original = word(p(run('Borrador de prueba')));
  const upload = path.join(root, 'Notas.docx');
  fs.writeFileSync(upload, original);
  const file = await db.file.create({ data: {
    id: fileId, userId, projectId, filename: 'notes.docx', originalName: 'Notas.docx', path: upload,
    size: original.length, createdAt: new Date(),
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  } });
  const versions = () => reader.fileVersion.findMany({ orderBy: { version: 'asc' } });

  async function deliver(label, archive = false) {
    const bytes = word(p(run(label)));
    const registry = createToolRegistry();
    let calls = 0;
    registry.register(buildDocumentEditTool({
      prisma: db,
      sourcePreservingEdit: { tryGenerateSourcePreservingDocumentEdit: async () => null },
      async runDocumentAgent({ files }) {
        calls++;
        assert.equal(files.length, 1);
        assert.deepEqual(files[0].buffer, original);
        if (archive) await sql.query('UPDATE projects SET "deletedAt" = now() WHERE id = $1', [projectId]);
        return { stoppedReason: 'final', outputs: [{ name: 'Copia.docx', valid: true, buffer: bytes }] };
      },
    }));
    const res = new PassThrough();
    let stream = '';
    res.setEncoding('utf8').on('data', chunk => { stream += chunk; });
    res.setHeader = res.flushHeaders = () => {};
    const result = await runAgenticChat({
      openai: provider('Sustituye «Borrador de prueba» por «' + label + '».'), model: 'gpt-4o-mini',
      userQuery: 'Revisa las copias adjuntas.', res, toolContext: { userId, chatId, fileIds: [fileId] },
      toolsOverride: [registry.toAgentTool('document_edit')],
    });
    assert.equal(calls, 1);
    assert.equal(result.stoppedReason, 'finalized');
    const final = stream.split('\n\n').filter(line => line.startsWith('data: {'))
      .map(line => JSON.parse(line.slice(6))).filter(frame => frame.replace && frame.content?.includes('Copia.docx')).at(-1);
    assert.ok(final, 'delivery missing from the chat stream');
    const card = cardFrom(final.content);
    assert.deepEqual(cardFrom(result.persistedContent), card);
    const meta = JSON.parse(fs.readFileSync(path.join(artifacts, card.id + '.json'), 'utf8'));
    assert.deepEqual(fs.readFileSync(path.join(artifacts, meta.storedRelPath)), bytes);
    assert.deepEqual(fs.readFileSync(upload), original);
    if (archive) {
      assert.equal(card.documentVersion, undefined);
      assert.equal(card.sourceFileId, undefined);
      return;
    }
    const rows = await versions();
    const last = rows.at(-1);
    assert.ok(last, 'verified sandbox edit was not indexed');
    assert.equal(last.artifactId, card.id);
    assert.equal(last.userId, userId);
    assert.equal(last.fileId, fileId);
    assert.equal(last.filename, card.filename);
    assert.equal(last.createdByChatId, chatId);
    assert.equal(last.validationPassed, true);
    assert.deepEqual(last.editPlan, { type: 'document_edit', inputSha256: digest(original), outputSha256: digest(bytes) });
    assert.equal(card.sourceFileId, fileId);
    assert.deepEqual(card.documentVersion, { id: last.id, version: rows.length, sourceFileId: fileId });
    // Store precisely the compact answer which the generate controller persists.
    const row = await db.message.create({ data: { chatId, role: 'ASSISTANT', content: result.persistedContent } });
    return { id: row.id, card };
  }

  const one = await deliver('Primera copia');
  const two = await deliver('Segunda copia');
  const before = await versions();
  assert.deepEqual(before.map(row => row.version), [1, 2]);
  assert.notEqual(one.card.id, two.card.id);
  // The project changes while work is in flight. Never claim that the third
  // file was appended, even if the sandbox itself returned a valid DOCX.
  await deliver('Entrega fuera de proyecto', true);
  assert.deepEqual(await versions(), before);
  await sql.query('UPDATE projects SET "deletedAt" = NULL WHERE id = $1', [projectId]);

  const app = load('express')();
  attachRetryHistory({ app, store: {} }, reader, userId);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const reload = async () => {
    const answer = await load('supertest')(server).get('/api/chats/' + chatId).timeout({ deadline: 15_000 }).expect(200);
    const messages = answer.body.chat.messages;
    assert.equal(messages.length, 2);
    for (const { id, card } of [one, two]) assert.deepEqual(cardFrom(messages.find(m => m.id === id).content), card);
  };
  await reload();

  const api = load('./tests/helpers/file-text-http.cjs').fileTextApp(t, reader);
  const url = '/api/files/' + fileId + '/versions/' + one.card.documentVersion.id + '/restore';
  const body = { chatId, requestId: randomUUID(), expectedVersion: 2 };
  const restore = await api.call('post', url, userId, body);
  assert.equal(restore.status, 201);
  assert.equal(restore.body.version.downloadUrl, '/api/agent/artifact/' + one.card.id);
  const after = await versions();
  assert.deepEqual(after.slice(0, 2), before);
  assert.equal(after.length, 3);
  assert.equal(after[2].version, 3);
  assert.equal(after[2].editPlan.sourceVersionId, one.card.documentVersion.id);
  assert.equal(after[2].id, restore.body.version.id);
  assert.equal(after[2].editPlan.outputSha256, before[0].editPlan.outputSha256);
  assert.equal(after[2].artifactId, one.card.id);
  await reload();
  assert.deepEqual(await versions(), after, 'reloading cannot append versions');
  assert.deepEqual(await reader.file.findUnique({ where: { id: fileId } }), file);
  assert.deepEqual(fs.readFileSync(upload), original);

  async function waitingWriters(count) {
    const deadline = Date.now() + 3_500;
    let waiting = 0;
    while (waiting < count && Date.now() < deadline) {
      const waiters = await sql.query('SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted');
      waiting = waiters.rows[0].n;
      if (waiting < count) await delay(10);
    }
    return waiting;
  }

  // Hold only the test table's INSERTs. Ordinary reads remain possible.
  // Without a per-upload lock, both writers choose the same next ordinal.
  // With the lock, one waits on the INSERT, the other on the upload row.
  const edits = [db, reader].map((prisma, i) => {
    const events = [];
    let calls = 0;
    const bytes = word(p(run('Edición concurrente ' + i)));
    const tool = buildDocumentEditTool({
      prisma,
      sourcePreservingEdit: { tryGenerateSourcePreservingDocumentEdit: async () => null },
      async runDocumentAgent() {
        calls++;
        return { stoppedReason: 'final', outputs: [{ name: 'Copia.docx', valid: true, buffer: bytes }] };
      },
    });
    return async () => {
      const result = await tool.execute({ instruction: 'Edita la copia adjunta.' }, {
        fileIds: [fileId], userId, chatId, projectId, signal: new AbortController().signal,
        onEvent: event => events.push(event),
      });
      assert.equal(result.ok, true);
      assert.equal(calls, 1, 'retrying the version index must not repeat the edit');
      assert.equal(events.length, 1);
      return events[0].artifact;
    };
  });
  let pending, blocked = 0;
  await sql.query('BEGIN');
  try {
    await sql.query('LOCK TABLE file_versions IN SHARE MODE');
    pending = Promise.allSettled(edits.map(edit => edit()));
    blocked = await waitingWriters(edits.length);
  } finally {
    await sql.query('ROLLBACK');
  }
  const results = await pending;
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.equal(blocked, 2, 'both private writers must reach the contention point');
  const concurrent = await versions();
  assert.deepEqual(concurrent.slice(0, 3), after);
  assert.deepEqual(concurrent.map(row => row.version), [1, 2, 3, 4, 5]);
  for (const { value: card } of results) {
    const row = concurrent.slice(3).find(candidate => candidate.artifactId === card.id);
    assert.ok(row);
    assert.equal(row.editPlan.outputSha256, card.validation.outputSha256);
    assert.deepEqual(card.documentVersion, { id: row.id, version: row.version, sourceFileId: fileId });
  }
  // A direct receipt is indexed after its separate chat transaction.
  // Simulate that committed receipt using an existing verified download.
  const { indexDelivery } = load('./src/services/document-editing/index-delivery');
  const turn = { userId, chatId, idempotencyKey: 'direct-project' };
  const receipt = await db.message.create({ data: {
    chatId, role: 'ASSISTANT', content: 'Entrega directa',
    metadata: { source: 'document-editor', idempotencyKey: turn.idempotencyKey, documentResult: { ok: true } },
    files: [{ type: 'doc', filename: one.card.filename, artifactId: one.card.id, validation: one.card.validation }],
  } });
  let indexing, waiting;
  await sql.query('BEGIN');
  try {
    // A plain EXISTS can read the old project while the update is pending.
    await sql.query('UPDATE projects SET "deletedAt" = now() WHERE id = $1', [projectId]);
    indexing = indexDelivery(db, turn, receipt);
    waiting = await waitingWriters(1);
  } finally {
    await sql.query('COMMIT');
  }
  await indexing;
  assert.equal(waiting, 1, 'the direct index must wait for the project update');
  assert.deepEqual(await versions(), concurrent);
  await sql.query('UPDATE projects SET "deletedAt" = NULL WHERE id = $1', [projectId]);
  await indexDelivery(db, turn, receipt);
  await indexDelivery(reader, turn, receipt);
  const final = await versions();
  assert.deepEqual(final.slice(0, 5), concurrent);
  assert.equal(final.length, 6);
  assert.equal(final[5].version, 6);
  assert.equal(final[5].editPlan.messageId, receipt.id);
  assert.equal(final[5].artifactId, one.card.id);
  assert.deepEqual(fs.readFileSync(upload), original);
});
