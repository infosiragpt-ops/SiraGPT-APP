'use strict';

const { test } = require('node:test');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Real /ai/generate, routing, prompt construction, SSE, scheduling and
// extraction. Synthetic DB/identity, reader, model and extractor responses.
test('project facts follow the account and turn, separately from explicit material', { timeout: 60_000 }, async t => {
  const h = await generateHttpApp();
  t.after(async () => { await h.close(); assert.deepEqual(h.unexpected, []); });
  const owner = 'owner';
  const projectId = 'demo-project';
  const updatedAt = new Date('2025-01-01T12:34:56Z');
  const fact = { id: 'memory-1', fact: 'El índice de proyecto se llama FarolAzul572.' };
  const project = {
    id: projectId, userId: owner, updatedAt, name: 'Proyecto de prueba', instructions: 'EstiloClaro852',
    files: [{ id: 'f1', projectId, userId: owner, originalName: 'InformeDemo.txt', extractedText: 'ArchivoRojo957' }],
    documents: [{ id: 'd1', updatedAt, title: 'Información', content: 'NotaLima852' }],
  };
  const events = [];
  const writes = [];
  let state;
  const settings = () => ({ capabilities: { memories: state.enabled } });
  const db = h.prisma;
  const findUser = db.user.findUnique;
  const findChat = db.chat.findUnique;
  const query = db.$queryRawUnsafe;
  db.user.findUnique = async args => {
    const user = await findUser(args);
    return user && { ...user, settings: settings() };
  };
  db.chat.findUnique = async args => {
    const chat = await findChat(args);
    if (!args.select?.project || !state.linked) return chat;
    const selected = args.select.project;
    // The old prefetch included all fact text even when explicitly disabled.
    const legacy = selected.include?.memories ? { memories: [fact] } : {};
    const visible = !selected.where.userId || selected.where.userId === state.owner;
    return { ...chat, projectId, project: visible ? { ...project, ...legacy, userId: state.owner } : null };
  };
  db.projectMemory = {
    findMany: async args => {
      if (args.select.id) events.push('recall');
      if (state.readFailure) throw new Error('synthetic private error');
      return state.deleted ? [] : [fact];
    },
    createMany: async ({ data }) => { events.push('write'); writes.push(...data); return { count: data.length }; },
  };
  db.$queryRawUnsafe = async (sql, ...params) => {
    if (!sql.includes('FROM chats c JOIN projects p')) return query(sql, ...params);
    const [userId, chatId, linked, files, memories, documents, , questionId, question, answerId, answer] = params;
    events.push(sql.includes('FOR UPDATE OF p') ? 'commit' : 'check');
    if (state.failure) throw new Error('synthetic private error');
    if (!state.linked || state.owner !== userId || linked !== projectId || chatId !== state.chatId) return [];
    if (questionId) {
      const active = (id, role, hash) => h.db.rows.some(row =>
        row.chatId === chatId && row.id === id && row.role === role && !row.deletedAt &&
        createHash('sha256').update(row.content).digest('hex') === hash);
      if (!active(questionId, 'USER', question) || !active(answerId, 'ASSISTANT', answer)) return [];
    }
    return [{ userId: owner, chatId, projectId, updatedAt, settings: settings(),
      files, memories: state.deleted ? [] : memories, documents }];
  };
  // The shared message transaction fixture knows only about chat rows.
  const transaction = db.$transaction;
  db.$transaction = operation => typeof operation !== 'function' ? transaction(operation)
    : transaction(tx => operation({ ...tx, $queryRawUnsafe: db.$queryRawUnsafe, projectMemory: db.projectMemory }));
  const memory = require('../src/services/project-memory');
  const extract = memory.extractAndSave;
  const pending = [];
  const provider = { chat: { completions: { create: async () => {
    events.push('extract');
    await state.extract?.();
    return { choices: [{ message: { content: JSON.stringify({ facts: ['Dato nuevo de laboratorio'] }) } }] };
  } } } };
  t.mock.method(memory, 'extractAndSave', args => {
    events.push('schedule');
    state.beforeExtract?.();
    const entry = extract(args, provider);
    pending.push(entry);
    return entry;
  });
  const read = h.control.read;
  const reply = h.control.reply;
  h.control.read = url => { state.read?.(); return read(url); };
  h.control.reply = args => { state.reply?.(); return reply(args); };

  async function exercise(label, options = {}) {
    const chatId = options.chatId || 'project-case-' + label;
    state = { owner, chatId, enabled: true, linked: true, ...options };
    h.db.chats.add(chatId);
    events.length = writes.length = pending.length = 0;
    const start = h.generations.length;
    const body = turn(label, {
      chatId, disableMemory: !!options.disabled,
      ...(options.read ? {} : { prompt: options.prompt || 'Explica la conclusión anterior.', webSearchMode: 'auto', disableWebSearch: true }),
    });
    const response = await h.generate(body);
    const stream = await response.text();
    await tick();
    await Promise.all(pending);
    assert.equal(response.status, 200, label);
    assert.doesNotMatch(stream, /synthetic private error|FarolAzul572/, label);
    const calls = h.generations.slice(start);
    if (options.cancel) {
      assert.equal(calls.length, 0, label);
      assert.match(stream, /memory_context_changed/, label);
      assert.match(stream, /proyecto o los permisos de memoria/, label);
      assert.ok(!events.includes('schedule'), label);
      return;
    }
    assert.equal(calls.length, 1, label);
    assert.match(stream, /\[DONE\]/, label);
    const context = calls[0].context;
    for (const text of ['EstiloClaro852', 'ArchivoRojo957', 'NotaLima852']) {
      assert.equal(context.includes(text), !options.plain, label + ' ' + text);
    }
    assert.equal(context.includes('FarolAzul572'), !!options.recalled, label);
    if (options.off) assert.ok(!events.includes('recall') && !events.includes('schedule'), label);
    if (options.readFailure) assert.deepEqual(events, ['recall', 'check'], label);
    if (options.plain) assert.deepEqual(events, [], label);
    assert.equal(events.filter(e => e === 'extract').length, options.extract || options.saved ? 1 : 0, label);
    assert.deepEqual(writes, options.saved
      ? [{ projectId, sourceChatId: chatId, fact: 'Dato nuevo de laboratorio' }] : [], label);
    if (options.saved) assert.deepEqual(events, ['recall', 'check', 'schedule', 'check', 'extract', 'commit', 'write'], label);
    if (options.replay) {
      const previous = events.slice();
      const replay = await h.generate(body);
      assert.equal(replay.status, 200);
      assert.match(await replay.text(), /\[DONE\]/);
      await tick();
      assert.equal(h.generations.length, start + 1);
      assert.deepEqual(events, previous);
      assert.equal(writes.length, 1);
    }
  }

  const run = (label, options) => t.test(label, () => exercise(label, options));
  await run('off', { enabled: false, off: true });
  await run('after-enable', { chatId: 'project-case-off', recalled: true, saved: true });
  await run('off-again', { chatId: 'project-case-off', enabled: false, off: true });
  await run('client-veto', { disabled: true, off: true });
  await run('greeting', { prompt: 'Hola', off: true });
  await run('no-project', { linked: false, plain: true });
  await run('wrong-owner', { owner: 'peer', plain: true });
  await run('legacy-enabled', { enabled: undefined, recalled: true, saved: true, replay: true });
  await run('web-veto', { read: () => { state.enabled = false; } });
  await run('web-deleted', { read: () => { state.deleted = true; }, cancel: true });
  await run('web-unlinked', { read: () => { state.linked = false; }, cancel: true });
  await run('off-moved', { enabled: false, read: () => { state.linked = false; }, cancel: true });
  await run('cannot-check', { failure: true, cancel: true });
  await run('cannot-load', { readFailure: true });
  await run('empty', { deleted: true, saved: true });
  await run('off-in-reply', { recalled: true, reply: () => { state.enabled = false; } });
  await run('moved-in-reply', { recalled: true, reply: () => { state.linked = false; } });
  await run('deleted-before-extractor', { recalled: true, beforeExtract: () => {
    h.db.rows.find(row => row.chatId === state.chatId && row.role === 'USER').deletedAt = new Date();
  } });
  await run('deleted-in-extractor', { recalled: true, extract: () => { state.deleted = true; } });
  await run('off-in-extractor', { recalled: true, extract: () => { state.enabled = false; } });
  await run('other-owner-in-extractor', { recalled: true, extract: () => { state.owner = 'peer'; } });
  await run('question-edited-in-extractor', { recalled: true, extract: () => {
    h.db.rows.find(row => row.chatId === state.chatId && row.role === 'USER').content = 'Pregunta corregida';
  } });
  await run('answer-removed-in-extractor', { recalled: true, extract: () => {
    h.db.rows.find(row => row.chatId === state.chatId && row.role === 'ASSISTANT').deletedAt = new Date();
  } });
  await run('account-erased-in-extractor', { recalled: true,
    extract: () => require('../src/services/memory/erasure').erase(owner, () => {}) });
  await run('web-enabled', { recalled: true, saved: true, read: () => {} });
});
