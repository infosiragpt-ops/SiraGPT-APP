'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { readTaskMessages, ensureTaskMessages, saveTaskAnswer } = require('../src/services/agents/task-message-store');

const task = { taskId: 'task-qa', userId: 'owner', chatId: 'room', displayGoal: 'Resume la guía azul.', fileIds: [] };
const input = { files: [], content: 'En curso', documentPolicy: { mode: 'chat_only' } };
const answer = { content: 'Resultado azul', metadata: {
  source: 'agent-task', taskId: task.taskId, status: 'completed', updatedAt: '2026-10-01T12:00:00.123Z',
} };
const linked = pair => ({ ...task, userMessageId: pair.user.id, assistantMessageId: pair.assistant.id });

// This small statement double checks the actual Prisma predicates supplied
// by the worker. The separate PostgreSQL fixture exercises database locks.
function fixture() {
  const chat = { id: task.chatId, userId: task.userId, deletedAt: null };
  const rows = [];
  const writes = [];
  function matches(row, where) {
    return Object.entries(where).every(([key, value]) => {
      if (key === 'AND') return value.every(filter => matches(row, filter));
      if (key === 'metadata') {
        const actual = value.path ? row.metadata?.[value.path[0]] : row.metadata;
        return isDeepStrictEqual(actual, value.equals);
      }
      if (key === 'chat') return row.chatId === chat.id && matches(chat, value);
      if (key === 'messages') return rows.some(message => message.chatId === row.id && matches(message, value.some));
      if (value?.in) return value.in.includes(row[key]);
      return row[key] === value;
    });
  }
  const db = {
    chat: { async findFirst({ where }) { return matches(chat, where) ? { id: chat.id } : null; } },
    message: {
      async findMany({ where, take }) { return structuredClone(rows.filter(row => matches(row, where)).slice(0, take)); },
      async findFirst({ where }) { return rows.find(row => matches(row, where)) || null; },
      async create({ data }) {
        writes.push(data.role);
        if (rows.some(row => row.id === data.id)) throw Object.assign(new Error('unique'), { code: 'P2002' });
        rows.push({ deletedAt: null, ...structuredClone(data) });
        return { id: data.id };
      },
      async update({ where, data }) {
        writes.push('UPDATE');
        const row = rows.find(message => matches(message, where));
        if (!row) throw Object.assign(new Error('missing'), { code: 'P2025' });
        Object.assign(row, structuredClone(data));
        return { id: row.id };
      },
    },
  };
  return { db, chat, rows, writes };
}

for (const fault of ['USER', 'ASSISTANT', 'commit']) {
  test('lost acknowledgement after ' + fault + ' reuses the same user and assistant on a fresh worker', async () => {
    const { db, writes, rows } = fixture();
    if (fault === 'commit') {
      db.$transaction = async operation => { await operation(db); throw Error('lost commit'); };
    } else {
      const insert = db.message.create;
      db.message.create = async query => {
        const result = await insert(query);
        if (query.data.role === fault) throw Error('lost statement receipt');
        return result;
      };
    }
    const pair = await ensureTaskMessages(db, task, input);
    const saved = linked(pair);
    const fresh = await ensureTaskMessages(db, saved, { ...input, requireUser: true });
    assert.deepEqual(fresh, pair);
    assert.deepEqual(writes, ['USER', 'ASSISTANT']);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.match(row.id, /^c[a-z0-9]{24}$/);
    assert.notEqual(pair.user.id, pair.assistant.id);
    assert.equal(rows[0].content, task.displayGoal);
    assert.equal((await saveTaskAnswer(db, saved, fresh, answer)).id, pair.assistant.id);
    assert.equal(rows[1].content, answer.content);
    await assert.rejects(ensureTaskMessages(db, task, input), { code: 'E_TASK_CONTEXT_CHANGED' });
  });
}

test('an insert failure can leave only a USER and a later retry fills just the missing assistant', async () => {
  const { db, rows, writes } = fixture();
  const create = db.message.create;
  db.message.create = async query => {
    if (query.data.role === 'ASSISTANT') throw Error('offline');
    return create(query);
  };
  await assert.rejects(ensureTaskMessages(db, task, input), { code: 'E_HISTORY_UNAVAILABLE' });
  assert.deepEqual(writes, ['USER']);
  const [user] = rows;
  db.message.create = create;
  const pair = await ensureTaskMessages(db, task, input);
  assert.equal(pair.user.id, user.id);
  assert.deepEqual(writes, ['USER', 'ASSISTANT']);
});

test('new task message keys are stable and scoped to the exact user, chat and task', async () => {
  const ids = async spec => {
    const { db, chat } = fixture();
    Object.assign(chat, { id: spec.chatId, userId: spec.userId });
    const pair = await ensureTaskMessages(db, spec, input);
    return [pair.user.id, pair.assistant.id];
  };
  const baseline = await ids(task);
  assert.deepEqual(await ids(task), baseline);
  for (const patch of [{ userId: 'peer' }, { chatId: 'another' }, { taskId: 'second' }]) {
    const other = await ids({ ...task, ...patch });
    assert.equal(new Set([...baseline, ...other]).size, 4);
  }
});

test('a failed history read can never masquerade as an empty conversation', async () => {
  for (const [table, method] of [['message', 'findMany'], ['chat', 'findFirst']]) {
    const { db, writes } = fixture();
    db[table][method] = async () => { throw Error('private fixture details'); };
    await assert.rejects(ensureTaskMessages(db, task, input), err => err.code === 'E_HISTORY_UNAVAILABLE' &&
      !err.message.includes('private'));
    assert.deepEqual(writes, []);
  }
});

test('manual retry requires exact original ids, content, files, source and ownership', async () => {
  const { db, rows, writes } = fixture();
  const pair = await ensureTaskMessages(db, task, input);
  const saved = linked(pair);
  for (const patch of [
    { userId: 'peer' }, { chatId: 'another' }, { displayGoal: 'Cambia la respuesta' }, { fileIds: ['changed'] },
    { userMessageId: pair.assistant.id }, { assistantMessageId: pair.user.id },
  ]) await assert.rejects(readTaskMessages(db, { ...saved, ...patch }), { code: 'E_TASK_CONTEXT_CHANGED' });
  const [user, assistant] = rows;
  rows.push({ ...user, id: 'duplicate' });
  await assert.rejects(ensureTaskMessages(db, saved, input), { code: 'E_TASK_CONTEXT_CHANGED' });
  rows.pop();
  assistant.metadata.source = 'another';
  await assert.rejects(ensureTaskMessages(db, saved, input), { code: 'E_TASK_CONTEXT_CHANGED' });
  rows.pop();
  await assert.rejects(ensureTaskMessages(db, saved, input), { code: 'E_TASK_CONTEXT_CHANGED' });
  rows.pop();
  await assert.rejects(ensureTaskMessages(db, task, { ...input, requireUser: true }), { code: 'E_TASK_CONTEXT_CHANGED' });
  assert.deepEqual(writes, ['USER', 'ASSISTANT']);
});

test('a late terminal update cannot write into an edited, deleted, reassigned or completed conversation', async () => {
  for (const change of [
    ({ chat }) => { chat.userId = 'someone-else'; },
    ({ chat }) => { chat.deletedAt = new Date(); },
    ({ rows }) => { rows[0].content += ' otra pregunta'; },
    ({ rows }) => { rows[0].metadata.fileIds = ['new-file']; },
    ({ rows }) => { rows[0].deletedAt = new Date(); },
    ({ rows }) => { rows[1].deletedAt = new Date(); },
    ({ rows }) => { rows[1].role = 'USER'; },
    ({ rows }) => { rows[1].metadata.taskId = 'other-task'; },
    ({ rows }) => { rows[1].metadata.status = 'completed'; },
    ({ rows }) => { rows[1].chatId = 'other-chat'; },
  ]) {
    const f = fixture();
    const pair = await ensureTaskMessages(f.db, task, input);
    change(f);
    const before = structuredClone(f.rows);
    await assert.rejects(saveTaskAnswer(f.db, linked(pair), pair, answer), { code: 'E_MESSAGE_PERSISTENCE' });
    assert.deepEqual(f.rows, before);
  }
});

test('legacy ids and absent optional metadata survive recovery, but adding a file invalidates a pending answer', async () => {
  const { db, rows, writes } = fixture();
  await ensureTaskMessages(db, task, input);
  rows[0].id = 'old-user';
  rows[1].id = 'old-assistant';
  delete rows[0].metadata.fileIds;
  delete rows[1].metadata.status;
  const pair = await ensureTaskMessages(db, task, input);
  assert.deepEqual(writes, ['USER', 'ASSISTANT']);
  assert.equal(pair.user.id, 'old-user');
  assert.equal(pair.assistant.id, 'old-assistant');
  rows[0].metadata.fileIds = ['another'];
  await assert.rejects(saveTaskAnswer(db, linked(pair), pair, answer), { code: 'E_MESSAGE_PERSISTENCE' });
  delete rows[0].metadata.fileIds;
  assert.deepEqual(await saveTaskAnswer(db, linked(pair), pair, answer), { id: 'old-assistant' });
});

test('a lost update receipt is confirmed only for the exact answer without repeating the update', async () => {
  const { db, rows, writes } = fixture();
  const pair = await ensureTaskMessages(db, task, input);
  const update = db.message.update;
  db.message.update = async query => { await update(query); throw Error('lost commit'); };
  const saved = await saveTaskAnswer(db, linked(pair), pair, answer);
  assert.equal(saved.id, pair.assistant.id);
  assert.deepEqual(writes, ['USER', 'ASSISTANT', 'UPDATE']);
  await assert.rejects(saveTaskAnswer(db, linked(pair), pair, { ...answer, content: 'different' }), { code: 'E_MESSAGE_PERSISTENCE' });
  assert.equal(rows[1].content, answer.content);
});

test('transaction admission uses the pool wait budget, separately from time holding a connection', async () => {
  for (const [poolTimeoutMs, expected] of [[undefined, 10_000], [1_500, 1_500], [60_000, 10_000], [NaN, 10_000]]) {
    const { db, rows } = fixture();
    db.databasePoolConfig = { poolTimeoutMs };
    let supplied;
    db.$transaction = async (fn, options) => { supplied = options; return fn(db); };
    await ensureTaskMessages(db, task, input);
    assert.deepEqual(supplied, { isolationLevel: 'ReadCommitted', maxWait: expected });
    assert.equal(rows.length, 2);
  }
});

function congested(code) {
  return Object.assign(new Error('synthetic pool unavailable'), { code });
}

for (const code of ['P2024', 'P2028']) {
  test('one fresh admission after ' + code + ' before opening, for both the pair and final answer', async () => {
    const { db, writes, rows } = fixture();
    let starts = 0;
    const expired = [];
    db.$transaction = async operation => {
      if (++starts % 2) {
        expired.push(operation);
        throw congested(code);
      }
      return operation(db);
    };
    const pair = await ensureTaskMessages(db, task, input);
    await saveTaskAnswer(db, linked(pair), pair, answer);
    assert.equal(starts, 4);
    for (const stale of expired) await assert.rejects(async () => stale(db));
    assert.deepEqual(writes, ['USER', 'ASSISTANT', 'UPDATE']);
    assert.deepEqual(rows.map(row => row.content), [task.displayGoal, answer.content]);
  });

  test('an uncertain ' + code + ' after entry never repeats a write', async () => {
    const { db, writes } = fixture();
    let calls = 0;
    db.$transaction = async operation => {
      calls++;
      await operation(db);
      throw congested(code);
    };
    const pair = await ensureTaskMessages(db, task, input);
    await saveTaskAnswer(db, linked(pair), pair, answer);
    assert.equal(calls, 2);
    assert.deepEqual(writes, ['USER', 'ASSISTANT', 'UPDATE']);
  });
}

test('two admission failures cannot launch a late transaction, edit or replacement', async () => {
  const { db, rows, writes } = fixture();
  const pair = await ensureTaskMessages(db, task, input);
  const calls = [];
  db.$transaction = async operation => { calls.push(operation); throw congested('P2028'); };
  await assert.rejects(saveTaskAnswer(db, linked(pair), pair, answer), { code: 'E_MESSAGE_PERSISTENCE' });
  assert.equal(calls.length, 2);
  for (const stale of calls) await assert.rejects(async () => stale(db));
  assert.equal(rows[1].content, input.content);
  assert.deepEqual(writes, ['USER', 'ASSISTANT']);
});

test('a busy pool rechecks ownership after acquisition and does not retry other startup errors', async () => {
  const { db, chat, writes } = fixture();
  let starts = 0;
  db.$transaction = async operation => {
    if (++starts === 1) {
      chat.deletedAt = new Date();
      throw congested('P2024');
    }
    return operation(db);
  };
  await assert.rejects(ensureTaskMessages(db, task, input), { code: 'E_TASK_CONTEXT_CHANGED' });
  assert.equal(starts, 2);
  chat.deletedAt = null;
  db.$transaction = async () => { starts++; throw congested('P1001'); };
  await assert.rejects(ensureTaskMessages(db, task, input), { code: 'E_HISTORY_UNAVAILABLE' });
  assert.equal(starts, 3);
  assert.deepEqual(writes, []);
});

test('task message transactions leave headroom, transfer slots in order and isolate database clients', async () => {
  const first = fixture();
  const second = fixture();
  const pair = await ensureTaskMessages(first.db, task, input);
  first.db.databasePoolConfig = { poolMax: 3 };
  const ready = Promise.withResolvers();
  const order = [];
  let active = 0, peak = 0;
  const { AsyncLocalStorage } = require('node:async_hooks');
  const owner = new AsyncLocalStorage();
  first.db.$transaction = async operation => {
    order.push(owner.getStore());
    peak = Math.max(peak, ++active);
    try { await ready.promise; return await operation(first.db); }
    finally { active--; }
  };
  second.db.$transaction = operation => operation(second.db);
  const requests = Array.from({ length: 16 }, (_, i) => owner.run(i, () => ensureTaskMessages(first.db, task, input)));
  try {
    await ensureTaskMessages(second.db, task, input);
    assert.deepEqual(order, [0, 1]);
  } finally {
    ready.resolve();
    const results = await Promise.all(requests);
    for (const result of results) assert.deepEqual(result, pair);
  }
  assert.equal(peak, 2);
  assert.equal(active, 0);
  assert.deepEqual(order, requests.map((_, i) => i));
  for (const row of [first, second]) assert.deepEqual(row.writes, ['USER', 'ASSISTANT']);
});
