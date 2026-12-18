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
      assert.equal(h.counts.engine, 2);
      assert.equal(h.counts.quota, 2);
      const stopped = await h.post('/api/ai/stop-stream', { chatId: 'chat-1', streamId: pending.streamId });
      assert.equal((await stopped.json()).stopped, true);
    } finally { release(); h.control.beforeEdit = null; }
    const terminal = (await frames(first)).at(-1);
    assert.equal(terminal.code, 'CANCELLED');
    assert.deepEqual(terminal.files, []);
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
});
