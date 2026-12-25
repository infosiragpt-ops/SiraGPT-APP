'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const F = require('./helpers/synthetic-word');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const prompt = 'Cambia la fecha del párrafo de 15 a 20 de mayo de 2027, cambia solo la celda Estado de Diagnóstico de Pendiente a Completado y añade una nota bajo la tabla: “Validar los hitos”. Conserva todo lo demás.';

test('upload, admission, edit, ordered persistence and authenticated download', {timeout: 120000}, async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  const input = F.word();
  const hash = F.digest(input);
  const receipt = (key, chatId = 'chat-1', headers = {}) => h.api('/api/chats/' + chatId + '/document-edit/receipt',
    { headers: { ...(key == null ? {} : { 'Idempotency-Key': key }), ...headers } });
  // Record only a violation flag, never snapshot user data in test output.
  let leaked = false;
  for (const level of ['log', 'warn', 'error']) {
    const report = console[level];
    t.mock.method(console, level, (...values) => {
      if (/Plan\.docx|Validar los hitos|Diagnóstico|Completado|Br\. Alba|sira-word-flow-[^/]+\/uploads\//.test(require('node:util').format(...values))) {
        leaked = true;
        return;
      }
      report(...values);
    });
  }
  const id = await h.upload(input, 'Plan.docx');
  await t.test('read-only, protected and inconsistent choices cannot reserve a direct edit through an alias', async () => {
    const restrictions = [
      { permission: 'read' }, { permission: 'protected' }, { toolPermission: 'read' },
      { composerPermission: 'protected' }, { toolPermission: 'protected', permission: 'protected' },
    ];
    const invalid = [
      { permission: 'full', toolPermission: 'read' }, { permission: 'default', composerPermission: 'workspace' },
      { composerPermission: 'unknown' }, { toolPermission: ['read'] }, { composerPermission: null },
    ];
    for (const extra of [...restrictions, ...invalid]) {
      // Same key as the permitted edit below. A forbidden request must not
      // occupy the key, consume quota, touch the original or publish a reply.
      const response = await h.edit(prompt, [id], 'alpha', extra);
      const blocked = restrictions.includes(extra);
      assert.equal(response.status, blocked ? 403 : 400);
      assert.equal((await response.json()).error, blocked ? 'permission_blocks_document_edit' : 'invalid_composer_permission');
    }
    for (const [ids, settings] of [[[], {}], [[id], { followLatest: true }], [[id], { sourceVersion: 'unknown' }],
      [[id, id], {}], [[id, ''], {}], [[id, { id }], {}], [['../file'], {}]]) {
      const response = await h.edit(prompt, ids, 'alpha', { sourceVersion: 'attached', ...settings });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(h.counts, { engine: 0, usage: 0, quota: 0 });
    assert.equal(h.db.rows.length, 0);
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hash);
  });
  const events = await frames(await h.edit(prompt, [id], 'alpha'));
  assert.equal(leaked, false, 'upload or edit logs contained a filename, path or document content');
  const done = events.at(-1);
  assert.equal(done.ok, true, JSON.stringify(done).slice(0, 300));
  assert.ok(done.assistantMessageId);
  assert.deepEqual(h.db.rows.map(r => r.role), ['USER', 'ASSISTANT']);
  assert.equal(h.db.rows[0].id, events[0].userMessageId);
  assert.equal(h.db.rows[1].id, done.assistantMessageId);
  const url = done.files[0].downloadUrl;
  assert.equal(JSON.parse(h.db.rows[1].files)[0].downloadUrl, url);
  const res = await h.api(url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /^attachment/);
  const bytes = Buffer.from(await res.arrayBuffer());
  const doc = F.preserved(input, bytes, hash);
  const table = F.defaultRows.map(row => [...row]);
  table[1][1] = 'Completado';
  assert.deepEqual(doc.tables, [table]);
  assert.ok(doc.xml.includes(F.date.replace('>15<', '>20<')));
  assert.match(doc.xml, /<\/w:tbl><w:p>.*?Validar los hitos<\/w:t><\/w:r><\/w:p><w:p>/);
  assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hash);
  await t.test('receipt reads exactly the confirmed edit without running, metering or exposing the prompt', async () => {
    const before = structuredClone(h.db.rows);
    const res = await receipt('alpha');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /private, no-store/);
    const result = await res.json();
    assert.equal(result.replayed, true);
    assert.equal(result.type, 'done');
    assert.equal(result.ok, true);
    assert.equal(result.userMessageId, events[0].userMessageId);
    assert.equal(result.assistantMessageId, done.assistantMessageId);
    assert.equal(result.chatId, 'chat-1');
    assert.equal(result.streamId, events[0].streamId);
    assert.deepEqual(result.files, done.files);
    assert.equal(result.content, done.content);
    assert.deepEqual(result.trace.activityTrace, h.db.rows[1].agentMetadata.activityTrace);
    assert.equal('prompt' in result, false);
    assert.equal('metadata' in result, false);
    assert.deepEqual(h.db.rows, before);
    assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 1 });
  });
  await t.test('only a matching, live, owner-bound pair can be confirmed', async () => {
    for (const key of [null, 'x y', 'a'.repeat(201)]) assert.equal((await receipt(key)).status, 400);
    assert.ok([401, 403].includes((await receipt('alpha', 'chat-1', { authorization: '' })).status));
    h.db.chats.add('other');
    for (const res of [await receipt('unknown'), await receipt('alpha', 'other')]) {
      assert.equal(res.status, 404);
      assert.doesNotMatch(await res.text(), /Plan|artifact|Completado|alpha/);
    }
    const [question, reply] = h.db.rows;
    for (const [row, property, replacement] of [
      [reply, 'deletedAt', new Date()], [question, 'deletedAt', new Date()],
      [reply.metadata, 'idempotencyKey', 'elsewhere'], [reply.metadata, 'streamId', 'other'],
      [question.metadata, 'source', 'ai'], [reply.metadata, 'documentResult', null],
      [reply, 'role', 'USER'], [question, 'role', 'ASSISTANT'],
    ]) {
      const old = row[property];
      row[property] = replacement;
      try {
        const res = await receipt('alpha');
        assert.ok([404, 409].includes(res.status));
        assert.doesNotMatch(await res.text(), /Completado|Plan|artifact/);
      } finally {
        if (old === undefined) delete row[property];
        else row[property] = old;
      }
    }
  });
  const replay = (await frames(await h.edit(prompt, [id], 'alpha', { streamId: 'other' }))).at(-1);
  assert.equal(replay.replayed, true);
  assert.equal(replay.assistantMessageId, done.assistantMessageId);
  assert.deepEqual(replay.files, done.files);
  assert.equal((await h.edit('Agrega a Luna Sol como autora', [id], 'alpha')).status, 409);
  assert.deepEqual(h.counts, { engine: 1, usage: 1, quota: 1 });
  assert.equal(h.db.rows.length, 2);
  assert.ok([401, 403].includes((await h.api(url, { headers: { authorization: '' } })).status));
  assert.equal(done.files[0].validation.inputSha256, hash);
  assert.equal(done.files[0].validation.outputSha256, F.digest(bytes));
  const trace = h.db.rows[1].agentMetadata;
  assert.ok(trace.activityTrace.length >= 8);
  assert.doesNotMatch(JSON.stringify(trace), /hitos|Completado|Diagnóstico|Plan\.docx/);
  assert.doesNotMatch(h.db.rows[0].files, /extractedText|uploads\/|Pendiente/);

  await t.test('two real requests share a reservation; reload, owner Stop and no late attachment', async () => {
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    h.control.beforeEdit = async () => hold;
    const add = 'Agrega a Mario Sol como segundo autor de este documento.';
    const first = await h.edit(add, [id], 'queued');
    try {
      const races = await Promise.all(['queued', 'other'].map(k => h.edit(add, [id], k)));
      for (const response of races) {
        assert.equal(response.status, 409);
        assert.equal((await response.json()).error, 'DOCUMENT_EDIT_BUSY');
      }
      const status = await h.api('/api/chats/chat-1/pending-stream');
      const pending = (await status.json()).documentEdit;
      assert.equal(pending.streamId, 'stream-queued');
      assert.ok(pending.elapsedMs >= 0);
      const reading = await receipt('queued');
      assert.equal(reading.status, 202);
      const progress = await reading.json();
      assert.equal(progress.type, 'active');
      assert.equal(progress.userMessageId, pending.userMessageId);
      assert.equal(progress.streamId, pending.streamId);
      assert.equal(progress.chatId, 'chat-1');
      assert.equal(progress.stopping, false);
      assert.equal(progress.files, undefined);
      assert.equal(progress.idempotencyKey, undefined);
      assert.equal((await receipt('other')).status, 404);
      assert.equal((await (await receipt('alpha')).json()).assistantMessageId, done.assistantMessageId);
      assert.equal(h.counts.engine, 2);
      assert.equal(h.counts.quota, 2);
      const stopped = await h.post('/api/ai/stop-stream', { chatId: 'chat-1', streamId: pending.streamId });
      assert.equal((await stopped.json()).stopped, true);
    } finally { release(); h.control.beforeEdit = null; }
    const terminal = (await frames(first)).at(-1);
    assert.equal(terminal.code, 'CANCELLED');
    assert.deepEqual(terminal.files, []);
    const report = await receipt('queued');
    assert.equal(report.status, 200);
    const state = await report.json();
    assert.equal(state.code, 'CANCELLED');
    assert.equal(state.ok, false);
    assert.deepEqual(state.files, []);
    assert.equal(h.counts.usage, 1);
    assert.equal(h.db.rows.length, 4);
  });

  await t.test('follow-up on an inferred source preserves the prior edit and the displayed message has no phantom attachment', async () => {
    const result = (await frames(await h.edit('Agrega a Mario Sol como segundo autor de este documento.', [], 'second',
      { followLatest: true, attachmentIds: [] }))).at(-1);
    assert.equal(result.ok, true, result.content);
    assert.equal(h.db.rows.at(-2).files, null);
    const download = await h.api(result.files[0].downloadUrl);
    const doc2 = F.preserved(bytes, Buffer.from(await download.arrayBuffer()), F.digest(bytes));
    assert.ok(doc2.paragraphs.includes('Mario Sol'));
    assert.deepEqual(doc2.tables, [table]);
    assert.equal(result.files[0].validation.documentEdit.parentArtifactId, done.files[0].artifactId);
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hash);
  });

  await t.test('a transient persistence failure retries only the save; no second operation or usage', async () => {
    const create = h.db.message.create;
    const before = { ...h.counts };
    let failures = 0;
    h.db.message.create = async data => {
      if (data.data.role === 'ASSISTANT' && failures++ === 0) throw new Error('database temporarily unavailable');
      return create(data);
    };
    try {
      const result = (await frames(await h.edit('Pon en negrita “Validar los hitos”.', [], 'format'))).at(-1);
      assert.equal(result.ok, true, result.content);
      assert.equal(failures, 2);
      assert.equal(h.counts.engine, before.engine + 1);
      assert.equal(h.counts.usage, before.usage + 1);
      assert.equal(h.db.rows.at(-1).id, result.assistantMessageId);
    } finally { h.db.message.create = create; }
  });

  await t.test('a restart answers the edit it cuts, and the chat takes the next one at once', async () => {
    const { closeDocumentTurns } = require('../src/services/document-editor/document-turn');
    const ask = key => h.edit('Pon en cursiva “Validar los hitos”.', [], key);
    const before = h.db.rows.length;
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    h.control.beforeEdit = async () => hold;
    try {
      const cut = await ask('cut');
      assert.equal(await closeDocumentTurns(), 1);
      const reply = h.db.rows.at(-1);
      assert.deepEqual([reply.role, reply.content],
        ['ASSISTANT', 'Se interrumpió la edición antes de confirmar la copia. El documento original se conserva.']);
      const saved = await receipt('cut');
      assert.equal(saved.status, 200, 'nobody waits for the time limit');
      assert.equal((await saved.json()).code, 'INTERRUPTED');
      release();
      const terminal = (await frames(cut)).at(-1);
      assert.deepEqual([terminal.code, terminal.files, terminal.assistantMessageId], ['INTERRUPTED', [], reply.id]);
    } finally { release(); h.control.beforeEdit = null; }
    assert.equal(h.db.rows.length, before + 2, 'one reply, not two');
    assert.equal((await frames(await ask('again'))).at(-1).ok, true);
    assert.equal(await closeDocumentTurns(), 0, 'an edit that ended is no longer held');
  });

  await t.test('editing an earlier instruction creates a separate turn from the exact uploaded bytes', async () => {
    const before = structuredClone(h.db.rows);
    const used = { ...h.counts };
    const edit = 'Agrega a Lucía Sol como segunda autora de este documento.';
    const result = (await frames(await h.edit(edit, [id], 'revision', { sourceVersion: 'attached' }))).at(-1);
    assert.equal(result.ok, true, result.content);
    assert.equal(result.files[0].validation.inputSha256, hash);
    assert.equal(result.files[0].validation.documentEdit.parentArtifactId, null);
    const response = await h.api(result.files[0].downloadUrl);
    const copy = F.preserved(input, Buffer.from(await response.arrayBuffer()), hash);
    assert.ok(copy.paragraphs.includes('Lucía Sol'));
    assert.deepEqual(copy.tables, [F.defaultRows]);
    assert.doesNotMatch(copy.xml, /Validar los hitos|Mario Sol|Completado/);
    assert.deepEqual(h.db.rows.slice(0, -2), before);
    assert.deepEqual(h.db.rows.slice(-2).map(m => m.role), ['USER', 'ASSISTANT']);
    assert.equal(h.db.rows.at(-2).metadata.documentEdit.sourceVersion, 'attached');
    assert.equal(h.db.rows.at(-2).metadata.documentEdit.copyNumber, 2);
    assert.match(result.files[0].filename, /-copia-2\.docx$/);
    assert.doesNotMatch(result.files[0].filename, /__editado_/);
    assert.equal(h.counts.engine, used.engine + 1);
    assert.equal(h.counts.usage, used.usage + 1);
    assert.equal(h.counts.quota, used.quota + 1);
    assert.equal(F.digest(fs.readFileSync(h.filesDb.files.get(id).path)), hash);
    assert.equal(F.digest(Buffer.from(await (await h.api(url)).arrayBuffer())), F.digest(bytes));
    assert.equal((await h.edit(edit, [id], 'revision')).status, 409);
  });
});
