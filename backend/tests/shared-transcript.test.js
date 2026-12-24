'use strict';

// Real Express routes and session middleware over local HTTP. No storage,
// accounts, outbound requests or public links are created by these tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { buildRouteTestApp, installAuthSessionMock, reloadModule } = require('./http-test-utils');
const prisma = require('../src/config/database');

function fixture(t, type) {
  const auth = installAuthSessionMock();
  t.after(() => auth.restore());
  const sent = new Date('2026-02-12T11:22:33Z');
  const user = {
    id: 'u', role: 'USER', chatId: 'origin', content: '¿Qué se sabe?', timestamp: sent, deletedAt: null,
    metadata: { streamId: 'HIDDEN_STREAM', idempotencyKey: 'HIDDEN_KEY', memory: ['HIDDEN_USER'] },
    files: JSON.stringify([{
      name: 'Estudio.pdf', originalName: 'Estudio.pdf', mimeType: 'application/pdf', size: 52,
      path: 'HIDDEN_PATH', id: 'HIDDEN_ID', openaiFileId: 'HIDDEN_EXTERNAL',
      url: '/uploads/HIDDEN_OWNER/HIDDEN_URL', extractedText: 'HIDDEN_TEXT', longPastePreview: 'HIDDEN_PREVIEW',
    }, 'HIDDEN_STRING']),
  };
  const assistant = {
    id: 'a', role: 'ASSISTANT', chatId: 'origin', content: 'Una respuesta [2].', timestamp: sent, deletedAt: null,
    metadata: JSON.stringify({
      memory: [{ id: 'HIDDEN_ID', fact: 'HIDDEN_FACT' }], memoryMeta: { reason: 'HIDDEN_REASON' },
      streamId: 'HIDDEN_STREAM', taskId: 'HIDDEN_TASK', futureField: { custom: 'HIDDEN_FUTURE' },
      stoppedReason: 'media_delivery_handoff', mediaDeliveryHandoff: 'HIDDEN_HANDOFF',
      webSearchMeta: { query: 'HIDDEN_QUERY', readerCoverage: { requested: 3, fetched: 2, partial: 1, skipped: 0, extra: 'HIDDEN_FIELD' } },
      webSources: [
        { url: 'https://public.example.org/study', title: 'Estudio', snippet: 'Referencia visible',
          readerIndex: 2, truncated: true, contextIncluded: true, extra: 'HIDDEN_NESTED' },
        { url: 'https://public.example.org/old?ref=HIDDEN_ARG', title: 'HIDDEN_ARG', snippet: 'ref=HIDDEN_ARG',
          readerIndex: 3, contextIncluded: false },
      ],
    }),
    files: [{ name: 'Notas.docx', data: 'HIDDEN_FILE', url: 'HIDDEN_DOWNLOAD', taskId: 'HIDDEN_TASK_ID' }],
  };
  const source = { id: 'origin', title: 'Cuaderno', model: 'test-model', createdAt: sent, deletedAt: null,
    shareId: 'demo', isShared: true, userId: 'HIDDEN_OWNER', messages: [user, assistant] };
  const share = { id: 'demo', messageId: 'a', chatId: source.id, chat: source, userMessageId: 'u', assistantMessageId: 'a', sharedAt: sent };
  const copies = new Map();
  const state = { active: true, loseAck: false, failInsert: false, creates: 0 };
  const transaction = prisma.$transaction;
  prisma.$transaction = async (run, opts) => {
    assert.equal(opts.isolationLevel, 'RepeatableRead');
    return run({ ...mocks, $queryRaw: async () => [{ id: source.id }] });
  };
  t.after(() => { prisma.$transaction = transaction; });
  const mocks = {
    chat: {
      findUnique: async ({ where }) => state.active && source.shareId === where.shareId && source.isShared && !source.deletedAt ? source : null,
      findFirst: async ({ where }) => {
        const row = copies.get(where.id);
        if (!row || row.userId !== where.userId || row.deletedAt !== where.deletedAt) return null;
        const messages = row.messages.filter(m => !m.deletedAt)
          .map(({ role, content, files, metadata }) => ({ role, content, files, metadata }));
        return { title: row.title, model: row.model, messages };
      },
      create: async ({ data }) => {
        if (state.failInsert) throw new Error('HIDDEN_WRITE_ERROR');
        const { messages, ...chat } = data;
        if (copies.has(chat.id)) throw Object.assign(new Error('duplicate'), { code: 'P2002' });
        const rows = (messages?.createMany.data || []).map((row, i) => ({ ...row, id: 'copy-' + i, deletedAt: null }));
        copies.set(chat.id, { ...chat, messages: rows, deletedAt: null });
        state.creates++;
        if (state.loseAck) throw new Error('HIDDEN_ACK');
        return { id: chat.id };
      },
    },
    messageShare: { findUnique: async ({ where }) => state.active && share.id === where.id ? share : null },
    message: {
      findFirst: async ({ where }) => source.messages.find(row => row.id === where.id &&
        (!where.chatId || row.chatId === where.chatId) && (!where.role || row.role === where.role) &&
        row.deletedAt === where.deletedAt) || null,
      create: async () => assert.fail('message rows must be created atomically with the chat'),
      createMany: async () => assert.fail('message rows must be created atomically with the chat'),
    },
  };
  const view = buildRouteTestApp('/api/public', reloadModule('../src/routes/public'));
  const save = buildRouteTestApp('/api/chats', reloadModule('../src/routes/chats'));
  const read = () => request(view).get('/api/public/share/' + (type === 'message' ? 'message/' : '') + 'demo');
  const post = (data, header = auth.authHeader, recipientId) => {
    const req = request(save).post('/api/chats/save-shared');
    if (header) req.set('Authorization', header);
    return req.send({ shareType: type, shareData: data, title: 'HIDDEN_POST_OVERRIDE', recipientId });
  };
  const rows = body => type === 'message' ? [body.userMessage, body.assistantMessage] : body.chat.messages;
  return { read, post, rows, user, assistant, source, share, copies, state, auth };
}

for (const type of ['complete', 'message']) {
  test(type + ' the intended recipient is checked literally against the active session', async t => {
    const { read, post, auth, copies } = fixture(t, type);
    const { body } = await read().expect(200);
    assert.equal(body.recipientId, undefined);
    const other = installAuthSessionMock({ id: 'cañón' });
    try {
      for (const bad of [auth.user.id, 'cañón'.normalize('NFD'), null, false, '', 9, ['cañón'], { id: 'cañón' }]) {
        const result = await post(body, other.authHeader, bad).expect(403);
        assert.doesNotMatch(result.text, /HIDDEN|cañón|http-user/);
      }
      assert.equal(copies.size, 0);
      const result = await post(body, other.authHeader, 'cañón').expect(200);
      assert.equal(copies.get(result.body.chatId).userId, other.user.id);
    } finally { other.restore(); }
  });

  test(type + ' preserves public academic references without provider payloads or private variants', async t => {
    const { read, post, rows, copies, assistant } = fixture(t, type);
    assistant.metadata = {
      source: 'agentic-search', questionId: 'HIDDEN_QUESTION', stats: { cost: 'HIDDEN_STATS' },
      selectedSources: [
        { url: 'https://journal.example.org/paper', title: 'Artículo', abstract: 'HIDDEN_ABSTRACT',
          snippet: 'HIDDEN_SNIPPET', authors: ['HIDDEN_AUTHOR'], doi: '10.1234/HIDDEN_OTHER' },
        { htmlUrl: 'https://journal.example.org/paper#discussion', title: 'HIDDEN_DUPLICATE' },
        { url: 'http://127.0.0.1/', htmlUrl: 'https://journal.example.org/record', doi: '10.1234/HIDDEN_OTHER' },
        { doi: 'https://doi.org/10.1234/Atlas', title: 'Atlas', pdfUrl: 'https://journal.example.org/HIDDEN_OTHER' },
        { doi: 'bad', url: 'https://journal.example.org/login?token=HIDDEN_SECRET', pdfUrl: 'https://journal.example.org/report.pdf' },
        { url: 'https://journal.example.org/path?ref=HIDDEN_A', title: 'HIDDEN_A' },
        { url: 'https://journal.example.org/path?ref=HIDDEN_B', title: 'HIDDEN_B' },
        { doi: '10.5678/secret?key=HIDDEN_SECRET' }, null,
      ],
    };
    const response = await read().expect(200);
    assert.doesNotMatch(response.text, /HIDDEN|selectedSources|questionId|stats|127\.0\.0\.1|secret/);
    const metadata = rows(response.body)[1].metadata;
    assert.deepEqual(Object.keys(metadata), ['webSources']);
    assert.deepEqual(metadata.webSources.map(row => row.url), [
      'https://journal.example.org/paper', 'https://journal.example.org/record',
      'https://doi.org/10.1234/Atlas', 'https://journal.example.org/report.pdf', '', '',
    ]);
    assert.equal(metadata.webSources[0].title, 'Artículo');
    assert.equal(metadata.webSources[2].title, 'Atlas');
    assert.ok(metadata.webSources.slice(4).every(row => row.urlWithheld));
    const saved = await post(response.body).expect(200);
    const copy = copies.get(saved.body.chatId);
    assert.deepEqual(copy.messages[1].metadata, metadata);
    assert.doesNotMatch(JSON.stringify(copy), /HIDDEN|selectedSources/);
    // A search made as a task of its chat shares the same.
    assistant.metadata = { ...assistant.metadata, source: 'agent-task', kind: 'research', taskId: 'HIDDEN_TASK', displayGoal: 'HIDDEN_GOAL' };
    assert.deepEqual(rows((await read().expect(200)).body)[1].metadata, metadata);
  });

  test(type + ' shares visible text, attachment labels and citations only, including on save', async t => {
    const { read, post, rows, copies, auth } = fixture(t, type);
    const viewed = await read().expect(200);
    assert.doesNotMatch(viewed.text, /HIDDEN/);
    assert.match(viewed.headers['cache-control'], /no-store/);
    const [user, answer] = rows(viewed.body);
    assert.equal(user.content, '¿Qué se sabe?');
    assert.equal(user.files[0].name, 'Estudio.pdf');
    assert.equal(user.files.length, 1);
    assert.equal(user.files[0].size, 52);
    assert.equal(answer.content, 'Una respuesta [2].');
    assert.equal(answer.files[0].name, 'Notas.docx');
    assert.equal(answer.metadata.mediaDeliveryCopy, true);
    assert.deepEqual(answer.metadata.webSearchMeta.readerCoverage, { requested: 3, fetched: 2, partial: 1, skipped: 0 });
    const [page, extra] = answer.metadata.webSources;
    assert.equal(page.url, 'https://public.example.org/study');
    assert.equal(page.snippet, 'Referencia visible');
    assert.equal(page.readerIndex, 2);
    assert.equal(page.truncated, true);
    assert.equal(page.contextIncluded, true);
    assert.equal(extra.readerIndex, 3);
    assert.equal(extra.contextIncluded, false);
    assert.equal(extra.urlWithheld, true);
    assert.equal(extra.url, '');
    await post(viewed.body, null).expect(401);
    assert.equal(copies.size, 0);
    answer.metadata.memory = ['HIDDEN_INJECTED'];
    answer.files[0].url = 'HIDDEN_INJECTED';
    const saved = await post(viewed.body).expect(200);
    const copy = copies.get(saved.body.chatId);
    assert.equal(copy.userId, auth.user.id);
    assert.equal(copy.title, 'Cuaderno');
    assert.doesNotMatch(JSON.stringify([copy, saved.body]), /HIDDEN/);
    assert.deepEqual(copy.messages.map(row => row.content), [user.content, answer.content]);
    assert.deepEqual(copy.messages[1].metadata.webSources, [page, extra]);
    assert.equal(copy.messages[1].metadata.mediaDeliveryCopy, true);
    assert.ok(copy.messages[1].timestamp > copy.messages[0].timestamp);
  });

  test(type + ' save requires a live grant and the precise visible snapshot even on retry', async t => {
    const { read, post, rows, state, copies, assistant, source } = fixture(t, type);
    const { body } = await read().expect(200);
    const absent = structuredClone(body);
    if (type === 'message') delete absent.shareId;
    else delete absent.chat.originalShareId;
    await post(absent).expect(400);
    const forged = structuredClone(body);
    rows(forged)[0].role = 'ASSISTANT';
    await post(forged).expect(409);
    const edited = structuredClone(body);
    rows(edited)[1].content += ' cambio';
    await post(edited).expect(409);
    assert.equal(copies.size, 0);
    const legacy = structuredClone(body);
    delete legacy.copyIntentId;
    rows(legacy)[1].metadata = assistant.metadata;
    const first = await post(legacy).expect(200);
    const retry = await post(legacy).expect(200);
    assert.equal(first.body.chatId, retry.body.chatId);
    state.active = false;
    await post(legacy).expect(404);
    state.active = true;
    source.deletedAt = new Date();
    await post(body).expect(404);
    source.deletedAt = null;
    assistant.content = 'HIDDEN_LATER_CONTENT';
    const conflict = await post(body).expect(409);
    assert.doesNotMatch(conflict.text, /HIDDEN|https:/);
    assert.equal(copies.size, 1);
  });

  test(type + ' retries a pool checkout once before work starts, including read-only recovery', async t => {
    const { read, post, state, copies } = fixture(t, type);
    const { body } = await read().expect(200);
    const run = prisma.$transaction;
    let calls = 0;
    prisma.$transaction = async (...args) => {
      calls++;
      if (calls === 1 || calls === 3) {
        throw Object.assign(new Error('HIDDEN_POOL'), { code: calls === 1 ? 'P2028' : 'P2024' });
      }
      return run(...args);
    };
    state.loseAck = true;
    const result = await post(body).expect(200);
    assert.equal(result.body.reused, true);
    assert.equal(calls, 4);
    assert.equal(state.creates, 1);
    assert.equal(copies.size, 1);
  });

  test(type + ' rechecks the grant after waiting and bounds pool errors before entry', async t => {
    const { read, post, state, copies } = fixture(t, type);
    const { body } = await read().expect(200);
    const run = prisma.$transaction;
    let calls = 0;
    prisma.$transaction = async (...args) => {
      calls++;
      if (calls === 2) return run(...args);
      state.active = false;
      throw Object.assign(new Error('HIDDEN_POOL'), { code: 'P2024' });
    };
    await post(body).expect(404);
    assert.equal(calls, 2);
    state.active = true;
    const failed = await post(body).expect(503);
    assert.equal(calls, 4);
    assert.doesNotMatch(failed.text, /HIDDEN|P2024/);
    assert.equal(copies.size, 0);
  });

  test(type + ' never restarts a transaction that has entered its callback', async t => {
    const { read, post, copies } = fixture(t, type);
    const { body } = await read().expect(200);
    const run = prisma.$transaction;
    let calls = 0;
    prisma.$transaction = (fn, opts) => {
      calls++;
      return run(tx => fn({
        ...tx, $queryRaw: () => { throw Object.assign(new Error('HIDDEN_EXPIRED'), { code: 'P2028' }); },
      }), opts);
    };
    const failed = await post(body).expect(500);
    assert.doesNotMatch(failed.text, /HIDDEN|P2028/);
    assert.equal(calls, 1);
    assert.equal(copies.size, 0);
  });

  test(type + ' concurrent saves, lost acknowledgements and reuse are scoped to recipient and intent', async t => {
    const { read, post, copies, state } = fixture(t, type);
    const { body } = await read().expect(200);
    state.failInsert = true;
    const failed = await post(body).expect(500);
    assert.doesNotMatch(failed.text, /HIDDEN/);
    assert.equal(copies.size, 0);
    state.failInsert = false;
    state.loseAck = true;
    const [first, retry] = await Promise.all([post(body).expect(200), post(body).expect(200)]);
    state.loseAck = false;
    assert.equal(first.body.chatId, retry.body.chatId);
    assert.equal(state.creates, 1);
    const copy = copies.get(first.body.chatId);
    copy.messages[1].content = 'HIDDEN_RECIPIENT_EDIT';
    const conflict = await post(body).expect(409);
    assert.doesNotMatch(conflict.text, /HIDDEN/);
    copy.deletedAt = new Date();
    await post(body).expect(409);
    const fresh = await read().expect(200);
    const again = await post(fresh.body).expect(200);
    assert.notEqual(again.body.chatId, first.body.chatId);
    assert.ok(copy.deletedAt);
    const second = installAuthSessionMock({ id: 'other-user' });
    try {
      const other = await post(body, second.authHeader).expect(200);
      assert.notEqual(other.body.chatId, first.body.chatId);
      assert.equal(copies.get(other.body.chatId).userId, second.user.id);
      assert.equal(state.creates, 3);
    } finally { second.restore(); }
  });
}

test('a message link never crosses chats, missing parents or role boundaries', async t => {
  const { read, post, share, user, assistant } = fixture(t, 'message');
  const { body } = await read().expect(200);
  assistant.chatId = 'other';
  await read().expect(404);
  await post(body).expect(404);
  assistant.chatId = 'origin';
  user.role = 'ASSISTANT';
  await read().expect(404);
  user.role = 'USER';
  share.chat = null;
  await read().expect(404);
});

test('a new turn after GET cannot be silently appended to the imported transcript', async t => {
  const { read, post, copies, source, assistant } = fixture(t, 'complete');
  const { body } = await read().expect(200);
  source.messages.push({ ...assistant, id: 'later', content: 'HIDDEN_NEW_TURN' });
  const denied = await post(body).expect(409);
  assert.doesNotMatch(denied.text, /HIDDEN|https:/);
  assert.equal(copies.size, 0);
});

test('unknown serialized state is not public, stopped replies keep their status and attribution', async t => {
  const { read, post, rows, copies, user, assistant } = fixture(t, 'complete');
  user.files = '{HIDDEN_MALFORMED';
  assistant.metadata = 'HIDDEN_MALFORMED';
  const empty = await read().expect(200);
  assert.equal(rows(empty.body)[0].files, null);
  assert.equal(rows(empty.body)[1].metadata, null);
  assistant.metadata = {
    stoppedByUser: true, stoppedEmpty: false, stoppedReason: { toString: null }, other: 'HIDDEN_OTHER',
    webSources: [
      { url: 'https://example.org/paper', title: 'Edición https://example.org/?label=HIDDEN_QUERY', snippet: 'Fuentes: ref=HIDDEN_FRAGMENT' },
      { url: 'http://localhost/HIDDEN_LOCAL', title: 'HIDDEN_PRIVATE' },
      { url: 'https://example.org/hidden', urlWithheld: true, title: 'HIDDEN_TITLE' },
    ],
    webSearchMeta: { readerCoverage: { requested: 1, fetched: 3, partial: 0, skipped: 0 } },
  };
  const view = await read().expect(200);
  const metadata = rows(view.body)[1].metadata;
  assert.equal(metadata.stoppedByUser, true);
  assert.equal(metadata.stoppedEmpty, false);
  assert.equal(metadata.webSearchMeta, undefined);
  assert.equal(metadata.webSources[0].url, 'https://example.org/paper');
  assert.equal(metadata.webSources[1].urlWithheld, true);
  assert.equal(metadata.webSources[2].urlWithheld, true);
  assert.doesNotMatch(view.text, /HIDDEN|localhost|example\.org\/hidden/);
  const result = await post(view.body).expect(200);
  assert.deepEqual(copies.get(result.body.chatId).messages[1].metadata, metadata);
});
