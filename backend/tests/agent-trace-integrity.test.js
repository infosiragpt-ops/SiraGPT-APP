'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { persistAgentRun, buildAgentMetadata } = require('../src/services/agent-harness/agent-steps-store');
const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
const { createStepTelemetry } = require('../src/services/agent-runner/engine-control');

const message = { id: 'm-a', chatId: 'c-a', role: 'ASSISTANT', deletedAt: null, chat: { userId: 'owner-a', deletedAt: null } };
const run = {
  steps: [
    { stepIndex: 0, type: 'reasoning', status: 'completed', result: 'private planning annotation' },
    { stepIndex: 1, type: 'tool_call', status: 'completed', toolName: 'query', args: '{"nested":{"token":"synthetic-value"}}',
      result: { answer: 4, headers: { authorization: 'synthetic-value' } } },
  ],
  stoppedReason: 'finalized', toolCallCount: 1, durationMs: 37,
};

// A serial transaction double with rollback, a unique primary key, and Prisma's
// createMany count semantics. It does not exercise a real PostgreSQL driver.
function memoryStore() {
  let rows = [], metadata = null, tail = Promise.resolve()
  const store = {
    updates: 0, attempts: 0, fail: null, ownerQuery: null,
    get rows() { return rows; },
    get metadata() { return metadata; },
    agentStep: {
      findMany: async ({ where }) => rows.filter(row => row.traceId === where.traceId),
      createMany: async ({ data, skipDuplicates }) => {
        const prior = rows.length;
        for (const item of data) {
          if (item.id && rows.some(r => r.id === item.id)) {
            if (skipDuplicates) continue;
            throw new Error('duplicate step');
          }
          rows.push(item);
          if (store.fail === 'midway') throw new Error('interrupted');
        }
        return { count: rows.length - prior };
      },
    },
    message: {
      findFirst: async ({ where }) => {
        store.ownerQuery = where;
        if (where.id !== message.id || where.role !== message.role ||
            where.deletedAt !== message.deletedAt || where.chat?.deletedAt !== message.chat.deletedAt ||
            (where.chatId && where.chatId !== message.chatId) ||
            (where.chat.userId !== undefined && where.chat.userId !== message.chat.userId)) return null;
        return { ...message, agentMetadata: metadata };
      },
      update: async ({ data }) => {
        if (store.fail === 'metadata') throw new Error('offline');
        if (store.fail === 'serialization' && store.attempts === 1) {
          throw Object.assign(new Error('retry transaction'), { code: 'P2034' });
        }
        metadata = data.agentMetadata;
        store.updates++;
        return metadata;
      },
    },
    $transaction(callback) {
      const op = tail.then(async () => {
        const before = [rows.slice(), metadata];
        store.attempts++;
        try { return await callback(store); }
        catch (error) { [rows, metadata] = before; throw error; }
      });
      tail = op.catch(() => {});
      return op;
    },
  };
  return store;
}
const persist = (prisma, args) => persistAgentRun({ prisma, run, messageId: message.id,
  userId: message.chat.userId, chatId: message.chatId, ...args });

test('parallel retries of one immutable trace write one set of rows and one summary', async () => {
  const db = memoryStore();
  const attempts = await Promise.all(Array.from({ length: 12 }, () => persist(db, { run: structuredClone(run) })));
  assert.equal(db.rows.length, run.steps.length);
  assert.equal(db.updates, 1);
  assert.deepEqual(db.ownerQuery, { id: message.id, deletedAt: null, chat: { userId: 'owner-a', deletedAt: null }, chatId: 'c-a', role: 'ASSISTANT' });
  assert.equal(new Set(attempts.map(a => a.traceId)).size, 1);
  assert.equal(new Set(db.rows.map(row => row.id)).size, 2);
  assert.equal(attempts.reduce((n, r) => n + r.stepsPersisted, 0), 2);
  assert.ok(attempts.every(r => r.ok));
  assert.equal(db.metadata.traceId, attempts[0].traceId);
  assert.equal(db.rows[1].result.answer, 4);
  assert.doesNotMatch(JSON.stringify([db.rows, db.metadata]), /synthetic-value|private planning annotation/);
  assert.match(run.steps[1].args, /synthetic-value/);
});

for (const fail of ['metadata', 'midway', 'serialization']) {
  test('persistence ' + fail + ' failure cannot leave an orphan payload or claim lost writes', async () => {
    const db = memoryStore();
    db.fail = fail;
    const out = await persist(db);
    if (fail !== 'serialization') {
      assert.equal(out.ok, false);
      assert.equal(out.stepsPersisted, 0);
      assert.equal(db.rows.length, 0);
      assert.equal(db.metadata, null);
      db.fail = null;
      assert.equal((await persist(db)).ok, true);
    } else {
      assert.equal(out.ok, true);
      assert.equal(db.attempts, 2);
    }
    assert.equal(db.rows.length, 2);
    assert.equal(db.updates, 1);
  });
}

test('a mismatched owner, conflicting snapshot or stale trace cannot replace the summary', async () => {
  const db = memoryStore();
  for (const args of [{ userId: 'owner-b' }, { chatId: 'c-b' }, { messageId: 'm-b' }]) {
    assert.equal((await persist(db, args)).ok, false);
    assert.equal(db.rows.length, 0);
  }
  const first = await persist(db);
  const changed = structuredClone(run);
  changed.steps[1].result = { answer: 9 };
  for (const traceId of [first.traceId, 'trace-different']) {
    assert.equal((await persist(db, { traceId, run: changed })).ok, false);
  }
  assert.equal(db.updates, 1);
  assert.equal(db.rows.length, 2);
  assert.equal(db.rows[1].result.answer, 4);
});

test('zero inserted rows are never reported as new and never trigger a summary update', async () => {
  let changes = 0;
  const prisma = { agentStep: { createMany: async () => ({ count: 0 }) }, message: { update: async () => changes++ } };
  const out = await persistAgentRun({ prisma, messageId: 'm-a', run });
  assert.equal(out.stepsPersisted, 0);
  assert.equal(changes, 0);
});

test('the telemetry adapter can flush twice without duplicating observations', async () => {
  const db = memoryStore();
  const tel = createStepTelemetry({ prisma: db, messageId: 'm-a' });
  tel.record({ stepIndex: 0, type: 'tool_call', toolName: 'test', result: { token: 'synthetic-value' } });
  const [first, retry] = await Promise.all([tel.flush(), tel.flush()]);
  assert.equal(first.traceId, retry.traceId);
  assert.equal(db.rows.length, 1);
  assert.doesNotMatch(JSON.stringify(db.rows), /synthetic-value/);
});

test('live and hydrated statuses agree, without echoing raw provider errors', () => {
  for (const [reason, status] of [['aborted','interrupted'], ['finalized','completed'], ['deadline','failed'],
    ['finalized_guard_breaker:3/5','failed'], ['finalized_last_step_guard_override','failed'],
    ['tool_outcome_unknown','failed'], ['queue_outcome_unknown','failed'], ['cancelled_by_user','interrupted'],
    ['model_error: synthetic-value','failed'], ['plain_text_finalize','completed']]) {
    const frames = [];
    const stream = createAgentEventStream({ write: frame => frames.push(frame) });
    const finished = stream.finish({ stoppedReason: reason });
    const summary = buildAgentMetadata(finished);
    assert.equal(frames.at(-1).status, status);
    assert.equal(summary.status, status);
    assert.match(finished.traceId, /^[a-zA-Z0-9_-]{8,64}$/);
    assert.doesNotMatch(JSON.stringify([frames, summary]), /synthetic-value/);
  }
});


test('trace route scopes the query and every row, hides reasoning, and never caches per-user results', async () => {
  const database = require.resolve('../src/config/database');
  const auth = require.resolve('../src/middleware/auth');
  const route = require.resolve('../src/routes/agent-runs');
  const saved = [database, auth, route].map(id => require.cache[id]);
  const requests = [];
  const base = run.steps.map(step => ({ ...step, message }));
  let result = base;
  const db = { agentStep: { findMany: async args => { requests.push(args); return result; } } };
  require.cache[database] = { exports: db, loaded: true, id: database };
  require.cache[auth] = { exports: { authenticateToken: (_req, _res, next) => next() }, loaded: true, id: auth };
  delete require.cache[route];
  try {
    const handler = require(route).stack.find(l => l.route?.path === '/:traceId').route.stack.at(-1).handle;
    async function get(user = { id: 'owner-a' }) {
      const res = {
        code: 200, headers: {}, status(code) { this.code = code; return this; },
        set(k,v) { this.headers[k] = v; return this; }, json(body) { this.body = body; return this; },
      };
      return handler({ params: { traceId: 'trace-abcdefgh' }, user }, res);
    }
    assert.equal((await get(null)).code, 401);
    assert.equal(requests.length, 0);
    const owned = await get();
    assert.equal(owned.code, 200);
    assert.match(owned.headers['Cache-Control'], /private, no-store/);
    assert.equal(requests[0].where.message.chat.userId, 'owner-a');
    assert.equal(owned.body.stepCount, 2);
    assert.equal(owned.body.steps[1].result.answer, 4);
    assert.doesNotMatch(JSON.stringify(owned.body), /synthetic-value|private planning annotation/);
    for (const other of [{ ...message, chat: { userId: 'intruder' } }, { ...message, chatId: 'c-b' },
      { ...message, id: 'm-b' }, { ...message, role: 'USER' }, { ...message, deletedAt: new Date() },
      { ...message, chat: { ...message.chat, deletedAt: new Date() } }, { ...message, chat: null }, null]) {
      result = [base[0], { ...base[1], message: other }];
      const foreign = await get();
      assert.equal(foreign.code, 404);
      assert.deepEqual(foreign.body, { error: 'trace not found' });
    }
    result = Array.from({ length: requests[0].take }, () => base[0]);
    assert.equal((await get()).code, 413);
  } finally {
    [database, auth, route].forEach((id,i) => { if (saved[i]) require.cache[id] = saved[i]; else delete require.cache[id]; });
  }
});


test('chat history omits private trace fields even for old records, keeping document progress intact', () => {
  const { serializeChat, serializeBigIntFields } = require('../src/utils/bigint-serializer');
  const legacy = { version: 1, model: 'private-model-id', traceId: 'history-1234', status: 'failed', stoppedReason: 'model_error: synthetic-value',
    steps: [
      { type: 'reasoning', stepIndex: 0, resultPreview: 'private planning annotation' },
      { type: 'tool_call', stepIndex: 1, toolName: 'web_search', humanDescription: 'Revisar fuentes',
        argsPreview: '{"password":"synthetic-value"}', resultPreview: '{"answer":3}',
        search: { count: 1, provider: 'private-provider', sources: [{ url: 'https://example.test/list', title: 'Lista' }] } },
    ] };
  const doc = { activityTrace: [{ label: 'Revisar cambios' }], terminal: 'DONE' };
  for (const method of [serializeChat, serializeBigIntFields]) {
    const { messages } = method({ messages: [{ agentMetadata: legacy }, { agentMetadata: doc }] });
    assert.doesNotMatch(JSON.stringify(messages[0]), /private-model|private-provider|synthetic-value|planning annotation/);
    assert.equal(messages[0].agentMetadata.steps[1].humanDescription, 'Revisar fuentes');
    assert.equal(messages[0].agentMetadata.steps[1].search.sources[0].url, 'https://example.test/list');
    assert.deepEqual(messages[1].agentMetadata, doc);
  }
  assert.equal(legacy.model, 'private-model-id');
});

test('read-only action history scopes every step and never requests content, tool arguments or results', async () => {
  const database = require.resolve('../src/config/database');
  const auth = require.resolve('../src/middleware/auth');
  const route = require.resolve('../src/routes/agent-runs');
  const saved = [database, auth, route].map(id => require.cache[id]);
  const requests = [];
  const traceId = 'example-run-01';
  const scope = { chatId: message.chatId, messageId: message.id };
  const rows = [
    ...run.steps,
    { stepIndex: 2, type: 'tool_call', toolName: 'memory_write', isError: true, status: 'denied', durationMs: 5 },
    { stepIndex: 3, type: 'tool_call', toolName: 'web_search', status: 'completed', durationMs: 900 },
    { stepIndex: 4, type: 'tool_call', toolName: 'mcp__unknown_private_service', isError: true, status: 'interrupted' },
    { stepIndex: 5, type: 'tool_call', toolName: '__proto__', isError: true, status: 'completed' },
    { stepIndex: 6, type: 'tool_call', toolName: 'read_file', status: 'running' },
  ].map(step => ({ ...step, message, args: 'synthetic-input', result: 'private-content' }));
  let result = rows;
  const db = { agentStep: { findMany: async args => { requests.push(args); return result; } } };
  require.cache[database] = { exports: db, loaded: true, id: database };
  require.cache[auth] = { exports: { authenticateToken: (req, _res, next) => {
    req.user = { id: req.get('viewer') }; next();
  } }, loaded: true, id: auth };
  delete require.cache[route];
  try {
    const app = require('express')();
    const request = require('supertest');
    app.use('/api/agent-runs', require(route));
    const url = '/api/agent-runs/' + traceId + '/activity';
    const get = (params = scope, owner = 'owner-a') => request(app).get(url).set('viewer', owner).query(params);
    await get(scope, '').expect(401);
    await get({}).expect(400);
    await get({ ...scope, chatId: ['one', 'two'] }).expect(400);
    await get({ ...scope, messageId: 'm-a/..' }).expect(400);
    assert.equal(requests.length, 0);
    const reply = await get().expect(200);
    assert.match(reply.headers['cache-control'], /private, no-store/);
    assert.deepEqual(requests[0].where, { traceId, message: { role: 'ASSISTANT', deletedAt: null, chat: { userId: 'owner-a', deletedAt: null } } });
    assert.deepEqual(Object.keys(requests[0].select).sort(),
      ['durationMs', 'isError', 'message', 'status', 'stepIndex', 'toolName', 'type']);
    assert.equal(requests[0].take, 513);
    assert.deepEqual(requests[0].orderBy, { stepIndex: 'asc' });
    assert.deepEqual(reply.body, {
      ...scope, traceId, stepCount: 7,
      actions: [
        { stepIndex: 1, kind: 'action', status: 'completed' },
        { stepIndex: 2, kind: 'memory', status: 'denied', durationMs: 5 },
        { stepIndex: 3, kind: 'search', status: 'completed', durationMs: 900 },
        { stepIndex: 4, kind: 'action', status: 'interrupted' },
        { stepIndex: 5, kind: 'action', status: 'error' },
        { stepIndex: 6, kind: 'read', status: 'interrupted' },
      ],
    });
    await get(scope, 'owner-b').expect(404);
    await get({ ...scope, messageId: 'other' }).expect(404);
    await get({ ...scope, chatId: 'other' }).expect(404);
    result = [...rows, { ...rows[0], message: { ...message, chatId: 'c-b' } }];
    await get().expect(404);
    result = [...rows, rows[0]];
    await get().expect(409);
    result = [rows[0], rows[2]];
    await get().expect(409);
    result = Array(513).fill(rows[0]);
    await get().expect(413);
    await request(app).post(url).set('viewer', 'owner-a').query(scope).send({}).expect(404);
  } finally {
    [database, auth, route].forEach((id,i) => { if (saved[i]) require.cache[id] = saved[i]; else delete require.cache[id]; });
  }
});

test('a pending reply keeps display state and hides the binder, private tools, plans and payloads', () => {
  const { replyActivity } = require('../src/services/agent-harness/agent-steps-store');
  const { serializeChat, serializeBigIntFields } = require('../src/utils/bigint-serializer');
  const owner = { userId: 'owner-a', chatId: 'c-a', model: 'private-model' };
  const extra = {
    stepIndex: 2, type: 'tool_call', status: 'failed', isError: true, durationMs: 2.8,
    toolName: 'mcp__private__tool', humanDescription: 'private-label',
    search: { sources: [{ url: 'https://private.test/somewhere' }] }, args: 'private-arg'.repeat(8000),
    result: 'private-result'.repeat(5000),
  };
  const task = { ...run, traceId: 'trace-a-private', stoppedReason: 'aborted', steps: [...run.steps, extra] };
  const partial = replyActivity({ ...owner, run: task });
  assert.equal(partial.status, 'interrupted');
  assert.equal(partial.errors, 1);
  assert.equal(partial.toolCalls, 2);
  assert.match(partial.pendingTrace, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(partial), /private|synthetic|args|result|search|traceId/);
  assert.ok(JSON.stringify(partial).length < 600);
  for (const method of [serializeChat, serializeBigIntFields]) {
    const { messages } = method({ messages: [{ agentMetadata: partial }] });
    const activity = messages[0].agentMetadata;
    assert.equal(activity.steps[1].toolName, 'query');
    assert.equal(activity.steps[2].durationMs, 3);
    assert.equal(activity.status, 'interrupted');
    assert.equal(activity.steps[2].status, 'failed');
    assert.equal(activity.traceId, undefined);
    assert.equal(activity.pendingTrace, undefined);
    assert.ok(!JSON.stringify(messages).includes(partial.pendingTrace));
  }
  for (const overrides of [{ userId: '' }, { chatId: null }, { run }, { run: { ...task, steps: [] } },
    { run: { ...task, steps: [extra] } }, { run: { ...task, steps: [null] } },
    { run: { ...task, steps: Array.from({ length: 513 }, (_, stepIndex) => ({ stepIndex, type: 'tool_call' })) } }]) {
    assert.equal(replyActivity({ ...owner, run: task, ...overrides }), null);
  }
});

test('the saved action vocabulary covers project and document work without echoing private payloads', () => {
  const { actionSummary } = require('../src/services/agent-harness/activity-summary');
  const groups = {
    read: ['ws_read', 'ws_grep', 'project_list', 'project_read', 'sandbox_read', 'inspect_document'],
    edit: ['project_write', 'project_edit', 'ws_write', 'sandbox_write', 'sandbox_patch', 'office_edit', 'document_edit'],
    browse: ['browse_page', 'web_fetch'],
    verify: ['verify_visual', 'project_pull_request_checks', 'project_changes', 'project_preview_status'],
    compute: ['execute_bash', 'sandbox_bash', 'project_exec'],
    action: ['private_tool', 'mcp__private_project_read', '__proto__', 'constructor'],
  };
  const expected = Object.entries(groups).flatMap(([kind, names]) => names.map(toolName => ({ toolName, kind })));
  const actions = actionSummary(expected.map(({ toolName }, stepIndex) => ({
    toolName, stepIndex, type: 'tool_call', status: 'completed', args: 'private-payload', result: 'private-answer',
  })));
  assert.deepEqual(actions, expected.map(({ kind }, stepIndex) => ({ stepIndex, kind, status: 'completed' })));
});
