'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveEditSources } = require('../src/services/document-editor/chat-document-editor');
const { createActivityTraceCollector } = require('../src/services/agent-runner/activity-trace');

function history(t) {
  const artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-lineage-'));
  t.after(() => fs.rmSync(artifactDir, { recursive: true, force: true }));
  const messages = [{ role: 'USER', files: [{ id: 'up1' }] }];
  const prisma = {
    file: { findMany: async ({ where }) => where.id.in.includes('up1') ? [{ id: 'up1', originalName: 'Plan.docx' }] : [] },
    message: { findMany: async ({ where }) => messages.filter(m => !where.role || where.role === m.role) },
  };
  const save = (id, parentArtifactId, overrides = {}) => {
    fs.writeFileSync(path.join(artifactDir, id + '.json'), JSON.stringify({
      ownerUserId: 'u', chatId: 'c', filename: 'Plan.docx', storedRelPath: id + '.docx',
      validation: { documentEdit: { sourceFileId: 'up1', sourceFilename: 'Plan.docx', parentArtifactId } },
      ...overrides,
    }));
    messages.unshift({ role: 'ASSISTANT', files: [{ artifactId: id }] });
  };
  const choose = async (fileIds, followLatest = false) => {
    const [s] = await resolveEditSources({ prisma, userId: 'u', chatId: 'c', instruction: 'Cambia el título',
      deps: { artifactDir, extractFileIds: files => files.map(f => f.id) }, fileIds, followLatest });
    return s?.artifactId || s?.row?.id;
  };
  return { choose, save, messages, prisma };
}

test('B1–B4: a queued preview advances along the delivered lineage, explicit versions stay pinned', async (t) => {
  const { choose, save } = history(t);
  assert.equal(await choose([]), 'up1');
  save('aaaaaa', null);
  assert.equal(await choose([]), 'aaaaaa');
  save('bbbbbb', 'aaaaaa');
  assert.equal(await choose(['up1']), 'bbbbbb');
  assert.equal(await choose(['artifact:aaaaaa']), 'aaaaaa');
  assert.equal(await choose(['artifact:aaaaaa'], true), 'bbbbbb');
  save('cccccc', 'bbbbbb');
  assert.equal(await choose(['artifact:aaaaaa'], true), 'cccccc');
});

test('B5: the first failed operation and its duration survive the trace cap', () => {
  for (const total of [50, 230]) {
    let time = 0;
    const c = createActivityTraceCollector({ now: () => time++ });
    for (let i = 0; i < total; i++) {
      c.push({ type: 'stage', step: 'tool_call', callId: 'k' + i, label: 'Paso ' + i });
      c.push({ type: 'stage', step: 'tool_result', callId: 'k' + i, label: 'Paso ' + i, ok: i !== 3 && i !== total - 1 });
    }
    const m = c.toMetadata();
    assert.ok(m.activityTrace.length <= 60);
    assert.equal(m.omitted + m.activityTrace.length, total * 2);
    assert.deepEqual(m.activityTrace.filter(e => e.callId === 'k3').map(e => e.step), ['tool_call', 'tool_result']);
    assert.equal(m.activityTrace.at(-1).callId, 'k' + (total - 1));
  }
});

test('a queued branch, a foreign document or an unavailable lineage cannot silently replace the target', async t => {
  const { choose, save, prisma } = history(t);
  save('aaaaaa', null);
  save('bbbbbb', 'aaaaaa');
  save('cccccc', 'aaaaaa');
  await assert.rejects(choose(['artifact:aaaaaa'], true), { code: 'DOCUMENT_VERSION_UNCERTAIN' });
  save('ddeecc', 'cccccc', { ownerUserId: 'other' });
  assert.equal(await choose(['artifact:ddeecc']), undefined);
  save('ffeedd', 'cccccc', { chatId: 'other-chat' });
  assert.equal(await choose(['artifact:ffeedd']), undefined);
  prisma.message.findMany = async () => { throw new Error('History offline'); };
  await assert.rejects(choose(['up1']), /History offline/);
});

test('legacy copies with the same source and no parent require a version choice on queued replay', async t => {
  const { choose, save } = history(t);
  save('aaaaaa', undefined);
  save('bbbbbb', undefined);
  await assert.rejects(choose(['artifact:aaaaaa'], true), { code: 'DOCUMENT_VERSION_UNCERTAIN' });
  assert.equal(await choose(['up1']), 'bbbbbb');
  assert.equal(await choose(['artifact:aaaaaa']), 'aaaaaa');
});

const flow = require('../src/services/document-editor/document-turn');
const { turnStore } = require('./helpers/document-turn-store');
const { privateStage } = require('../src/services/document-editor/operation-history');
const sample = { chatId: 'chat-1', userId: 'owner', idempotencyKey: 'one', streamId: 's',
  processedFiles: [{ id: 'up1', name: 'Sample.docx', path: 'SECRET', extractedText: 'SECRET' }],
  fileIds: ['up1'], prompt: 'Corrige la fecha', model: 'test', budgetMs: 60000 };
const admission = async () => ({ ok: true });
const reply = { chatId: 'chat-1', role: 'ASSISTANT', content: 'Verificado', files: '[{"artifactId":"abcdef"}]',
  metadata: { documentResult: { ok: true } } };

test('two API handlers, concurrent admissions and definitive reply - simulated database boundary', async () => {
  const db = turnStore();
  let quotaCalls = 0;
  const attempts = await Promise.all(Array.from({length: 24}, (_, i) =>
    flow.claimDocumentTurn(db, { ...sample, idempotencyKey: i % 2 ? 'two' : 'one', streamId: 'stream' + i },
      async () => { quotaCalls++; return admission(); })));
  const claimed = attempts.filter(a => a.turn);
  assert.equal(claimed.length, 1);
  assert.equal(attempts.filter(a => a.status === 409).length, 23);
  assert.equal(quotaCalls, 1);
  assert.equal(db.rows.length, 1);
  assert.doesNotMatch(db.rows[0].files, /SECRET/);
  const { turn } = claimed[0];
  const saved = await flow.commitDocumentReply(db, turn, reply);
  assert.ok(saved.id);
  await assert.rejects(flow.commitDocumentReply(db, turn, reply), /CLOSED/);
  assert.equal(await flow.updateDocumentTurn(db, turn, { stop: true }), null);
  const { replay } = await flow.claimDocumentTurn(db, { ...sample, idempotencyKey: turn.idempotencyKey }, admission);
  assert.equal(replay.assistantMessageId, saved.id);
  assert.equal(replay.files[0].artifactId, 'abcdef');
  assert.equal(db.rows.length, 2);
  assert.equal(await flow.pendingDocumentEdit(db, turn), null);
  assert.equal((await flow.claimDocumentTurn(db, { ...sample, prompt: 'Otro mensaje' }, admission)).status, 409);
});

test('reconnect sees actual owner-only progress, cross-worker Stop fences late success', async () => {
  const db = turnStore();
  const { turn } = await flow.claimDocumentTurn(db, sample, admission);
  const raw = { label: 'SECRET', description: 'SECRET', detail: 'SECRET', tool: 'doc_read', callId: 'SECRET',
    thumbs: ['SECRET'], status: 'running', step: 'tool_call', preview: 'SECRET' };
  const trace = { activityTrace: [privateStage(raw)] };
  assert.equal(await flow.updateDocumentTurn(db, turn, { trace }), 'active');
  const seen = await flow.pendingDocumentEdit(db, turn);
  assert.deepEqual(seen.trace, trace);
  assert.equal(seen.startedAt, turn.startedAt);
  assert.doesNotMatch(JSON.stringify(seen), /SECRET/);
  assert.equal(await flow.pendingDocumentEdit(db, { ...turn, userId: 'not-owner' }), null);
  assert.equal(await flow.updateDocumentTurn(db, { ...turn, userId: 'not-owner' }, { stop: true }), null);
  assert.equal(await flow.updateDocumentTurn(db, { ...turn, streamId: 'other' }, { stop: true }), null);
  assert.equal(await flow.updateDocumentTurn(db, turn, { stop: true }), 'stop');
  assert.equal(await flow.updateDocumentTurn(db, turn, { trace }), 'stop');
  const saved = await flow.commitDocumentReply(db, turn, reply);
  assert.equal(saved.metadata.documentResult.code, 'CANCELLED');
  assert.equal(saved.files, null);
  assert.ok(!db.rows[0].metadata.documentEdit.trace);
});

test('a crash leaves an explicit interruption, never re-executes, and cannot complete late', async () => {
  const db = turnStore();
  const { turn } = await flow.claimDocumentTurn(db, sample, admission);
  db.rows[0].metadata.documentEdit.expiresAt = Date.now() - 1;
  await Promise.all([flow.pendingDocumentEdit(db, sample), flow.pendingDocumentEdit(db, sample)]);
  assert.equal(db.rows.length, 2);
  const again = await flow.claimDocumentTurn(db, sample, () => assert.fail('repeated admission'));
  assert.equal(again.replay.code, 'INTERRUPTED');
  assert.deepEqual(again.replay.files, []);
  const next = await flow.claimDocumentTurn(db, { ...sample, idempotencyKey: 'new' }, admission);
  assert.ok(next.turn);
  await assert.rejects(flow.commitDocumentReply(db, turn, reply), /CLOSED/);
  assert.equal(db.rows.length, 3);
});
