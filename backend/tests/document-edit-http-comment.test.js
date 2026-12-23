'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { DOMParser } = require('@xmldom/xmldom');
const { wordHttpApp, frames } = require('./helpers/word-http-app');
const F = require('./helpers/synthetic-word');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const readComments = view => {
  const doc = new DOMParser().parseFromString(view.zip.file('word/comments.xml').asText(), 'application/xml');
  return view.nodes('comment', doc).map(node => [node.getAttributeNS(W, 'id'), view.text(node)]);
};

test('HTTP edits only the chosen Word paragraph comment, replays one copy and continues the same version offline', async t => {
  const h = await wordHttpApp();
  t.after(h.close);
  t.mock.method(require('../src/services/documentRenderer'), 'isConvertible', () => false);
  const provider = t.mock.method(require('../src/services/ai/custom-provider-client'),
    'resolveCustomConnectionForTurn', async () => assert.fail('native comment reached provider'));
  const save = t.mock.method(require('../src/services/agents/task-tools'), 'saveArtifact');
  const repeated = F.p(F.run('Pla', '<w:b/>') + F.run('zo: 15 días', '<w:i/>'));
  const source = F.word(repeated + F.p(F.run('Intermedio')) + repeated + F.identifier + F.table());
  const original = F.inspect(source);
  const id = await h.upload(source, 'Informe.docx');
  const fake = { model: 'offline', provider: 'testing' };
  const send = async (key, prompt, first = false) => {
    const execute = () => h.edit(prompt, first ? [id] : [], key, first ? { ...fake, sourceVersion: 'attached' } : fake);
    const events = await frames(await execute());
    const done = events.at(-1);
    const counts = { ...h.counts };
    const receipt = await h.api('/api/chats/chat-1/document-edit/receipt', { headers: { 'Idempotency-Key': key } });
    assert.equal(receipt.status, 200);
    const recovered = await receipt.json();
    assert.deepEqual(recovered.files, done.files);
    assert.doesNotMatch(JSON.stringify(recovered.trace), /Informe\.docx|Verificar|síntesis|Plazo|15 días/);
    const replayed = (await frames(await execute())).at(-1);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.assistantMessageId, done.assistantMessageId);
    assert.deepEqual(replayed.files, done.files);
    assert.deepEqual(h.counts, counts);
    if (done.ok) {
      for (const tool of ['add_word_comment', 'verify_package']) {
        const steps = events.filter(e => e.tool === tool);
        assert.deepEqual(recovered.trace.activityTrace.filter(e => e.tool === tool).map(e => e.step),
          ['tool_call', 'tool_result']);
        assert.deepEqual(steps.map(e => e.step), ['tool_call', 'tool_result']);
        assert.equal(steps[0].callId, steps[1].callId);
        assert.equal(steps[1].ok, true);
      }
    }
    return done;
  };
  const download = async (done, previous) => {
    assert.equal(done.ok, true, done.content);
    assert.equal(done.files.length, 1);
    const { validation, downloadUrl } = done.files[0];
    assert.equal(validation.inputSha256, F.digest(previous));
    assert.equal(validation.passed, true);
    assert.equal(validation.textAndFormattingPreserved, true);
    assert.equal(validation.scope, 'word_native_comment');
    const response = await h.api(downloadUrl);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(validation.outputSha256, F.digest(bytes));
    const view = F.inspect(bytes);
    assert.deepEqual(view.paragraphs, original.paragraphs);
    assert.deepEqual(view.tables, original.tables);
    return { view, bytes };
  };

  const line = 'En el Word, agrega un comentario nativo de revisión en el párrafo 4 que diga «Verificar <fecha> & plazo». No cambies el texto.';
  const one = await send('comment-one', line, true);
  const first = await download(one, source);
  assert.equal((await h.edit(line.replace('plazo', 'fecha'), [id], 'comment-one',
    { ...fake, sourceVersion: 'attached' })).status, 409);
  assert.deepEqual(readComments(first.view), [['0', 'Verificar <fecha> & plazo']]);
  assert.equal(first.view.nodes('commentRangeStart', first.view.nodes('p')[1]).length, 0);
  for (const tag of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) {
    const marker = first.view.nodes(tag, first.view.nodes('p')[3]);
    assert.equal(marker.length, 1);
    assert.equal(marker[0].getAttributeNS(W, 'id'), '0');
  }
  const duplicate = await send('duplicate-comment', line);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'NO_CHANGES_NEEDED');
  assert.deepEqual(duplicate.files, []);
  const ambiguous = await send('ambiguous-comment', 'Agrega un comentario de revisión de Word al párrafo «Plazo: 15 días» con el texto «Falta fecha».');
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, 'NEEDS_INPUT');
  assert.deepEqual(ambiguous.files, []);
  const second = await send('comment-two', 'Añade un comentario en el párrafo «Intermedio»: «Comprobar síntesis».');
  assert.equal(second.files[0]?.validation.documentEdit.parentArtifactId, one.files[0].artifactId);
  const last = await download(second, first.bytes);
  assert.deepEqual(readComments(last.view), [['0', 'Verificar <fecha> & plazo'], ['1', 'Comprobar síntesis']]);
  assert.equal(last.view.nodes('commentReference', last.view.nodes('p')[2])[0].getAttributeNS(W, 'id'), '1');
  assert.deepEqual((await download(one, source)).bytes, first.bytes);

  const before = { ...h.counts };
  const other = await h.upload(source, 'Otro.docx');
  for (const [files, request, status] of [
    [[id, other], line, 409],
    [[id], 'Agrega un comentario nativo al párrafo 2 y corrige el resto.', 400],
    [[id], 'Agrega comentarios de revisión en todos los párrafos.', 400],
  ]) {
    const response = await h.edit(request, files, 'comment-denied', fake);
    assert.equal(response.status, status, request);
  }
  // A missing sidecar used to roll back to the previous copy, where
  // paragraph 2 was still eligible. Never comment on it by accident.
  fs.unlinkSync(path.join(process.env.AGENT_ARTIFACT_DIR, second.files[0].artifactId + '.json'));
  const missing = await h.edit('En el Word, agrega un comentario nativo en el párrafo 2 que diga «Otra fecha».',
    [], 'lost-comment-source', fake);
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).error, 'DOCUMENT_VERSION_UNCERTAIN');
  assert.deepEqual(h.counts, before);
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(save.mock.callCount(), 2);
  assert.deepEqual(fs.readFileSync(h.filesDb.files.get(id).path), source);
});
