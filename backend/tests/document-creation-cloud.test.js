'use strict';

// A new document belongs to its chat. Real /api/doc router, reservation, Stop
// and restart code over HTTP. Only the database, session, quota and the agent
// that writes the file are local doubles.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { documentApp } = require('./helpers/document-chat-http.cjs');
const { turnStore } = require('./helpers/document-turn-store');

const { app, executions, quota, control, db } = documentApp();
const turns = require('../src/services/document-editor/document-turn');
const creation = require('../src/services/document-creation-turn');
const { _resetDefaultStoreForTests } = require('../src/services/document-operation-idempotency');

let store, server, request;
before(async () => { server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); });
after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
beforeEach(() => {
  store = turnStore('alpha', 'owner');
  const { chat, message, $queryRaw, $transaction } = store;
  Object.assign(db, { chat, message, $queryRaw, $transaction, file: { findMany: async () => [] } });
  for (const list of [executions, quota]) list.length = 0;
  for (const field of Object.keys(control)) delete control[field];
  control.durable = true;
  _resetDefaultStoreForTests();
  request = { prompt: 'Crea un Excel que mida mis gastos', format: 'xlsx', chatId: 'alpha',
    idempotencyKey: 'chat-send-' + randomUUID(), streamId: randomUUID() };
});

const base = () => 'http://127.0.0.1:' + server.address().port + '/api/doc';
async function post(body = request, signal) {
  const response = await fetch(base() + '/generate', { method: 'POST', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await response.text();
  const events = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  return { status: response.status, events, last: events.at(-1), body: events.length ? null : JSON.parse(text) };
}
async function receipt(key = request.idempotencyKey) {
  const response = await fetch(base() + '/receipt?chatId=alpha', { headers: { 'idempotency-key': key } });
  return { status: response.status, body: await response.json() };
}
/** The agent stops here until the test lets it go on. */
function hold() {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  control.block = async args => { started.resolve(args); await release.promise; };
  return { started: started.promise, release: release.resolve };
}
async function until(check, ms = 3000) {
  for (const limit = Date.now() + ms; Date.now() < limit; await sleep(10)) if (await check()) return;
  assert.fail('timed out: ' + check);
}
const who = body => ({ userId: 'owner', chatId: 'alpha', idempotencyKey: body.idempotencyKey, streamId: body.streamId });
const conversation = () => store.rows.map(row => [row.role, row.content]);

test('closing the page does not end a new document: its question is saved first and its reply lands once', async () => {
  const work = hold();
  const page = new AbortController();
  const sent = post(request, page.signal);
  sent.catch(() => {});
  const { signal } = await work.started;
  assert.deepEqual(conversation(), [['USER', request.prompt]], 'the question is in the chat before the work');

  page.abort();
  await assert.rejects(sent);
  // A page that comes back, on this device or another, finds the work going on.
  const pending = await turns.pendingDocumentEdit(db, { userId: 'owner', chatId: 'alpha' });
  assert.equal(pending.type, 'active');
  assert.equal(pending.creates, true);
  assert.equal(pending.idempotencyKey, request.idempotencyKey);
  const waiting = await receipt();
  assert.equal(waiting.status, 202);
  assert.deepEqual([waiting.body.type, waiting.body.streamId, waiting.body.creates], ['active', request.streamId, true]);
  assert.equal(signal.aborted, false);

  work.release();
  await until(() => store.rows.length === 2);
  const done = await receipt();
  assert.equal(done.status, 200);
  assert.equal(done.body.type, 'final');
  assert.equal(done.body.file.url, '/api/agent/artifact/local-test-file');
  const [question, reply] = store.rows;
  assert.equal(done.body.assistantMessage.id, reply.id);
  assert.equal(reply.metadata.questionId, question.id);
  assert.equal(question.metadata.documentInput, 'request');
  assert.equal(question.metadata.documentEdit.state, 'closed');
  assert.equal(await turns.pendingDocumentEdit(db, { userId: 'owner', chatId: 'alpha' }), null);

  const again = await post();
  assert.equal(again.last.replayed, true);
  assert.deepEqual([executions.length, store.rows.length, quota.length], [1, 2, 1]);
});

test('an open page gets the start of its turn, the steps and the saved reply', async () => {
  const { events, last } = await post();
  assert.deepEqual([events[0].type, events[0].streamId, events[0].userMessageId], ['start', request.streamId, store.rows[0].id]);
  assert.ok(events.some(event => event.type === 'stage' && event.label === 'Analizando las fuentes de prueba'));
  assert.equal(last.type, 'final');
  assert.equal(last.assistantMessage.id, store.rows[1].id);
  assert.equal(last.assistantMessage.metadata.idempotencyKey, request.idempotencyKey);
  assert.equal(store.rows.length, 2);
});

test('a page that closes before the request is admitted still gets its document', async () => {
  const slow = Promise.withResolvers();
  const read = db.message.findFirst;
  let held = false;
  db.message.findFirst = async args => { if (!held) { held = true; await slow.promise; } return read(args); };
  const page = new AbortController();
  const sent = post(request, page.signal);
  sent.catch(() => {});
  await until(() => held);
  page.abort();
  await assert.rejects(sent);
  await sleep(30);
  slow.resolve();
  await until(() => store.rows.length === 2);
  assert.equal(store.rows[1].metadata.outcome, 'final');
});

test('Stop answers at once, ends the work and leaves the chat free for the next request', async () => {
  const work = hold();
  const sent = post();
  const { signal } = await work.started;
  const target = who(request);
  assert.equal(await turns.updateDocumentTurn(db, target, { stop: true }), 'stop');
  turns.abortDocumentTurn({ ...target, userId: 'somebody-else' });
  assert.equal(signal.aborted, false, 'only the owner ends it');
  turns.abortDocumentTurn(target);
  assert.equal(signal.aborted, true);
  assert.deepEqual(conversation().at(-1), ['ASSISTANT', 'Creación detenida. No se entregó ningún archivo.']);

  control.block = null;
  const next = { ...request, idempotencyKey: 'chat-send-' + randomUUID(), streamId: randomUUID(), prompt: 'Mejor en Word', format: 'docx' };
  assert.equal((await post(next)).last.type, 'final');
  // The stopped agent finishes its file anyway. Nobody asked for it any more.
  work.release();
  const stopped = await sent;
  assert.equal(stopped.last.type, 'error');
  assert.equal(stopped.last.message, 'Creación detenida. No se entregó ningún archivo.');
  assert.deepEqual(store.rows.map(row => row.role), ['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
  assert.equal(store.rows.filter(row => row.files).length, 1);
});

test('another process can stop it: the work ends at its next progress write', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const work = hold();
  const sent = post();
  const { signal } = await work.started;
  assert.equal(await turns.updateDocumentTurn(db, who(request), { stop: true }), 'stop');
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(2000);
  await until(() => signal.aborted);
  work.release();
  assert.equal((await sent).last.message, 'Creación detenida. No se entregó ningún archivo.');
  assert.equal(store.rows.length, 2);
});

test('one document at a time per chat: a second request is refused in words and keeps its key', async () => {
  const work = hold();
  const sent = post();
  await work.started;
  const second = { ...request, idempotencyKey: 'chat-send-' + randomUUID(), streamId: randomUUID() };
  const refused = await post(second);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'DOCUMENT_EDIT_BUSY');
  assert.match(refused.body.message, /^Hay un documento en preparación en este chat/);
  // The same request again is the same work, never a second one.
  assert.equal((await post()).body.code, 'DOCUMENT_OPERATION_IN_PROGRESS');
  assert.equal((await post({ ...request, prompt: 'Otra cosa distinta' })).status, 409);
  assert.equal(executions.length, 1);
  work.release();
  assert.equal((await sent).last.type, 'final');
  control.block = null;
  assert.equal((await post(second)).last.type, 'final');
  assert.deepEqual([executions.length, store.rows.length], [2, 4]);
});

test('a restart tells the chat and never leaves two replies', async () => {
  const work = hold();
  const sent = post();
  const { signal } = await work.started;
  assert.equal(await turns.closeDocumentTurns(), 1);
  assert.equal(signal.aborted, true);
  assert.deepEqual(conversation().at(-1), ['ASSISTANT', 'Se interrumpió la creación del documento antes de terminarlo. Vuelve a pedirlo.']);
  work.release();
  assert.match((await sent).last.message, /^Se interrumpió la creación/);
  assert.equal(store.rows.length, 2);
  assert.equal(await turns.closeDocumentTurns(), 0);
});

test('a document that takes too long says so in the chat', async t => {
  const claim = await creation.claimCreation(db, { ...who(request), body: request, question: request.prompt });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const controller = new AbortController();
  const work = creation.trackCreation(db, claim.turn, { controller, trace: { toMetadata: () => null } });
  assert.equal(work.cut(), null);
  t.mock.timers.tick(creation.BUDGET_MS);
  assert.equal(controller.signal.aborted, true);
  const { code, message } = work.cut();
  assert.equal(code, 'TIMEOUT');
  const saved = await work.save({ content: message, files: [], code, documentInput: 'request' });
  work.release();
  assert.equal(saved.outcome, 'replay_error');
  assert.match(store.rows[1].content, /tardó demasiado/);
  assert.deepEqual(store.rows[1].metadata.documentResult, { ok: false, code: 'TIMEOUT' });
});

test('a process that died leaves an answer when its time is over', async () => {
  const claim = await creation.claimCreation(db, { ...who(request), body: request, question: request.prompt });
  assert.equal((await receipt()).body.type, 'active');
  store.rows[0].metadata.documentEdit.expiresAt = Date.now() - 1;
  const closed = await receipt();
  assert.equal(closed.status, 200);
  assert.deepEqual([closed.body.type, closed.body.assistantMessage.metadata.questionId], ['error', claim.turn.id]);
  assert.match(closed.body.message, /^Se interrumpió la creación/);
  assert.equal(store.rows.length, 2);
});

test('a lost acknowledgement of the save is read back, not written twice', async () => {
  const commit = db.$transaction;
  let writes = 0;
  db.$transaction = async fn => {
    const before = store.rows.length;
    const result = await commit(fn);
    if (store.rows.length > before && store.rows.at(-1).role === 'ASSISTANT' && !writes++) throw new Error('connection lost after commit');
    return result;
  };
  const { last } = await post();
  assert.equal(last.type, 'final');
  assert.equal(last.persistenceError, undefined);
  assert.equal(last.assistantMessage.id, store.rows[1].id);
  assert.deepEqual([writes, store.rows.length], [1, 2]);
});

test('the reply outlives a short outage of the database, and a chat that cannot keep it is freed', async t => {
  const reply = { content: 'Listo.', files: [{ type: 'doc', format: 'xlsx', url: '/api/agent/artifact/abcdef' }], format: 'xlsx' };
  const { create } = db.message;
  for (const failures of [3, Infinity]) {
    let writes = 0;
    // An answer that says the work was cut can always be saved.
    db.message.create = async args => {
      if (args.data.role === 'ASSISTANT' && args.data.content === reply.content && writes++ < failures) throw new Error('down');
      return create(args);
    };
    const body = { ...request, idempotencyKey: 'chat-send-' + randomUUID(), streamId: randomUUID() };
    const { turn } = await creation.claimCreation(db, { ...who(body), body, question: body.prompt });
    const tracked = creation.trackCreation(db, turn, { controller: new AbortController(), trace: { toMetadata: () => null } });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let result;
    tracked.save(reply).then(saved => { result = saved.result.content; }, error => { result = error.message; });
    for (let i = 0; i < 400 && !result; i++) { t.mock.timers.tick(100); await new Promise(setImmediate); }
    t.mock.timers.reset();
    tracked.release();
    assert.equal(result, failures === 3 ? reply.content : 'document reply not confirmed');
    assert.match(store.rows.at(-1).content, failures === 3 ? /^Listo/ : /^Se interrumpió la creación/);
    assert.equal(await turns.pendingDocumentEdit(db, { userId: 'owner', chatId: 'alpha' }), null, 'the chat is free');
  }
  assert.deepEqual(store.rows.map(row => row.role), ['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
});

test('Admin → Logs sees how a document ended after its page closed', async t => {
  const failures = require('../src/services/observability/turn-failures');
  const frames = [], outcomes = [];
  t.mock.method(failures, 'beginTurn', () => ({ observeFrame: frame => frames.push(frame.type) }));
  t.mock.method(failures, 'finishTurn', (tap, outcome) => outcomes.push(outcome));
  const work = hold();
  const page = new AbortController();
  const sent = post(request, page.signal);
  sent.catch(() => {});
  await work.started;
  page.abort();
  await assert.rejects(sent);
  await sleep(20);
  work.release();
  await until(() => outcomes.length === 1);
  assert.equal(frames.at(-1), 'final');
  assert.deepEqual(outcomes, [{ signalAborted: false, userStopped: false }]);
});

test('a failure of the agent is explained in the chat even with the page closed', async () => {
  const work = hold();
  control.failRunner = true;
  const page = new AbortController();
  const sent = post(request, page.signal);
  sent.catch(() => {});
  await work.started;
  page.abort();
  await assert.rejects(sent);
  work.release();
  await until(() => store.rows.length === 2);
  assert.match(store.rows[1].content, /^No pude generar el documento\./);
  assert.equal(store.rows[1].metadata.outcome, 'error');
  assert.equal(store.rows[1].files, null);
});

test('the question keeps the files sent with it, never those of an earlier message', async () => {
  const files = { a: 'plano.png', b: 'viejo.png' };
  db.file.findMany = async ({ where }) => where.id.in.map(id => ({ id, originalName: files[id], mimeType: 'image/png', size: 10 }));
  await post({ ...request, fileIds: ['a', 'b'], attachmentIds: ['a', 'x'] });
  assert.deepEqual(JSON.parse(store.rows[0].files).map(file => [file.id, file.name, file.type]), [['a', 'plano.png', 'image/png']]);
});

test('«cámbialo a color rosado» sent as a new document is a change of the presentation of this chat', async () => {
  const deck = { type: 'doc', format: 'pptx', filename: 'Gestion_administrativa.pptx', artifactId: 'abc123abc123', url: '/api/agent/artifact/abc123abc123' };
  store.rows.push(
    { id: 'q1', chatId: 'alpha', role: 'USER', content: 'dame una PPT de la gestión administrativa', timestamp: new Date(Date.now() - 60_000) },
    { id: 'a1', chatId: 'alpha', role: 'ASSISTANT', content: 'Listo.', files: JSON.stringify([deck]), timestamp: new Date(Date.now() - 50_000) },
  );
  control.runDocument = async () => ({ content: 'Listo.', format: 'pptx', file: { ...deck, filename: 'Gestion_administrativa-v2.pptx', id: 'def456def456', artifactId: 'def456def456', url: '/api/agent/artifact/def456def456' } });
  const next = (prompt) => post({ ...request, prompt, format: 'pptx', idempotencyKey: 'chat-send-' + randomUUID(), streamId: randomUUID() });
  await next('cámbialo a color rosado');
  const { documentTurn } = executions.at(-1);
  assert.deepEqual([documentTurn.kind, documentTurn.documents], ['change', [{ id: deck.artifactId, name: deck.filename, format: 'pptx' }]]);

  // To which colour? It asks, and the answer completes the order.
  const { last } = await next('cámbiale el color');
  assert.deepEqual([last.type, last.code], ['error', 'clarification_required']);
  const question = store.rows.at(-1);
  assert.match(question.content, /^¿De qué color lo quieres\?/);
  assert.equal(question.metadata.kind, 'clarification');
  assert.ok(question.metadata.options.length > 1);
  assert.equal(executions.length, 1);
  await next('verde');
  assert.deepEqual([executions.at(-1).documentTurn.kind, executions.at(-1).documentTurn.request], ['change', 'cámbiale el color. verde']);
});
