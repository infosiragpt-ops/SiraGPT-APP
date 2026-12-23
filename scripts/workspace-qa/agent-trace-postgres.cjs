'use strict';

// Real PostgreSQL and the production Prisma client over a new Unix socket.
// Only identity is stubbed at the HTTP boundary. No model or real accounts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { seed } = require('./agent-trace-tables.cjs');
const { load, postgres } = require('./private-store.cjs');
const { publicAgentMetadata } = load('./src/services/agent-harness/trace-values');
const { persistAgentRun, replyActivity } = load('./src/services/agent-harness/agent-steps-store');

const userId = 'owner';
const chatId = 'primary';
const sample = (name, size = 3) => ({
  traceId: 'qa-trace-' + name, stoppedReason: 'finalized', durationMs: 25, toolCallCount: size - 1,
  steps: Array.from({ length: size }, (_, stepIndex) => stepIndex === 0
    ? { stepIndex, type: 'reasoning', status: 'completed', result: 'private-test-annotation' }
    : { stepIndex, type: 'tool_call', toolName: 'read_file', args: { path: 'source.txt' },
      result: { content: 'sample-text', token: 'test-only-argument' }, durationMs: 3.5, status: 'completed' }),
});

function api(t, reader) {
  const db = load.resolve('./src/config/database');
  const auth = load.resolve('./src/middleware/auth');
  const route = load.resolve('./src/routes/agent-runs');
  const previous = [db, auth, route].map(file => [file, require.cache[file]]);
  t.after(() => {
    for (const [file, value] of previous) {
      if (value) require.cache[file] = value;
      else delete require.cache[file];
    }
  });
  require.cache[db] = { exports: reader, loaded: true, id: db };
  require.cache[auth] = { exports: { authenticateToken: (req, _res, next) => {
    req.user = { id: req.get('qa-actor') };
    next();
  } }, loaded: true, id: auth };
  delete require.cache[route];
  const app = load('express')();
  app.use('/api/agent-runs', load(route));
  const client = load('supertest')(app);
  return (traceId, params, who = userId) => {
    const get = client.get('/api/agent-runs/' + traceId + (params ? '/activity' : '')).set('qa-actor', who);
    return params ? get.query(params) : get;
  };
}

test('agent history on two independent clients', { timeout: 60_000 }, async t => {
  const store = await postgres(t);
  const { sql, db, client } = await store(t, 'qa_trace');
  const reader = client();
  t.after(() => reader.$disconnect());
  await seed(sql);
  const request = api(t, reader);
  const message = (id, agentMetadata) => db.message.create({
    data: { id, chatId, role: 'ASSISTANT', content: 'Respuesta ficticia', ...(agentMetadata ? { agentMetadata } : {}) },
  });
  const loadMessage = id => reader.message.findUniqueOrThrow({ where: { id } });
  const count = messageId => reader.agentStep.count({ where: { messageId } });
  const save = (prisma, messageId, run, scope = {}) =>
    persistAgentRun({ prisma, userId, chatId, messageId, run, ...scope });

  await t.test('concurrent duplicate, exact retry and conflict create one immutable trace', async () => {
    const id = 'concurrent';
    const run = sample(id, 85);
    await message(id);
    const outcomes = await Promise.all([save(db, id, run), save(reader, id, run)]);
    assert.deepEqual(outcomes.map(x => x.stepsPersisted).sort((a,b) => a-b), [0, 85]);
    assert.equal(outcomes.filter(x => x.duplicate).length, 1);
    assert.ok(outcomes.every(x => x.ok));
    assert.equal((await save(reader, id, run)).duplicate, true);
    assert.equal((await save(reader, id, sample(id))).ok, false);
    assert.equal((await save(reader, id, sample('different'))).ok, false);
    assert.equal(await count(id), 85);
    const stored = (await loadMessage(id)).agentMetadata;
    assert.equal(stored.steps.length, 80);
    assert.equal(stored.stepsOmitted, 5);
    assert.equal(stored.traceId, run.traceId);
    const scope = { messageId: id, chatId };
    const result = await request(run.traceId, scope).expect(200);
    assert.equal(result.body.actions.length, 84);
    assert.equal(result.body.stepCount, 85);
    assert.doesNotMatch(result.text, /sample-text|test-only-argument|source.txt|private-test-annotation/);
    const raw = await request(run.traceId).expect(200);
    assert.equal(raw.body.stepCount, 85);
    assert.doesNotMatch(raw.text, /test-only-argument|private-test-annotation/);
    await request(run.traceId, { ...scope, chatId: 'other-chat' }).expect(404);
    await request(run.traceId, { ...scope, messageId: 'wrong' }).expect(404);
    await request(run.traceId, scope, 'other').expect(404);
    await request(run.traceId, null, 'other').expect(404);
    assert.equal(await count(id), 85);
  });

  await t.test('mismatched scope and trace id reuse cannot attach steps to another message', async () => {
    const id = 'isolated';
    await message(id);
    for (const scope of [{ userId: 'other' }, { chatId: 'other-chat' }]) {
      assert.equal((await save(db, id, sample(id), scope)).ok, false);
    }
    assert.equal((await save(db, id, sample('concurrent', 85))).ok, false);
    assert.equal(await count(id), 0);
    assert.equal((await loadMessage(id)).agentMetadata, null);
  });

  for (const target of ['messages', 'chats']) {
    await t.test('a soft-deleted ' + target + ' row hides full and summarized steps and prevents new writes', async () => {
      const id = target + '-hidden';
      const empty = target + '-unsaved';
      const run = sample(id);
      await message(id);
      await message(empty);
      assert.ok((await save(db, id, run)).ok);
      const change = value => sql.query('UPDATE ' + target + ' SET "deletedAt"=$1 WHERE id=ANY($2::text[])',
        [value, target === 'chats' ? [chatId] : [id, empty]]);
      await change(new Date());
      try {
        const statuses = [
          (await request(run.traceId)).status,
          (await request(run.traceId, { messageId: id, chatId })).status,
        ];
        const saved = await save(db, empty, sample(empty));
        assert.deepEqual({ statuses, ok: saved.ok, steps: await count(empty) },
          { statuses: [404, 404], ok: false, steps: 0 });
      } finally { await change(null) }
      await request(run.traceId, { messageId: id, chatId }).expect(200);
    });
  }

  await t.test('the compact reply survives an interrupted trace and only the original run can complete it', async () => {
    const id = 'pending';
    const run = sample(id, 85);
    run.steps[3].humanDescription = 'file-name-fixture';
    const seed = replyActivity({ run, userId, chatId });
    assert.ok(seed);
    await message(id, seed);
    const loadPending = async () => {
      const reply = await loadMessage(id);
      assert.equal(reply.content, 'Respuesta ficticia');
      const saved = reply.agentMetadata;
      assert.equal(saved.steps.length, 80);
      assert.equal(saved.stepsOmitted, 5);
      assert.equal(saved.traceId, undefined);
      assert.ok(saved.pendingTrace);
      const compact = publicAgentMetadata(saved);
      assert.equal(compact.steps.filter(s => s.type === 'tool_call').length, 79);
      assert.doesNotMatch(JSON.stringify(saved), /file-name-fixture|source.txt|sample-text|test-only-argument|private-test-annotation/);
      assert.doesNotMatch(JSON.stringify(compact), /pendingTrace|traceId|args|result/i);
      await request(run.traceId, { messageId: id, chatId }).expect(404);
      assert.equal(await count(id), 0);
    };
    await loadPending();
    const changed = structuredClone(run);
    changed.steps[84].durationMs = 222;
    assert.equal((await save(db, id, changed)).conflict, true);
    assert.equal((await save(db, id, { ...run, traceId: 'changed-trace-id' })).conflict, true);
    await sql.query("ALTER TABLE messages ADD CONSTRAINT synthetic_detail_failure " +
      "CHECK (id != 'pending' OR NOT (agent_metadata ? 'traceId'))");
    try {
      assert.equal((await save(db, id, run)).ok, false);
      await loadPending();
    } finally { await sql.query('ALTER TABLE messages DROP CONSTRAINT synthetic_detail_failure') }
    const complete = await Promise.all([save(db, id, run), save(reader, id, run)]);
    assert.deepEqual(complete.map(x => x.stepsPersisted).sort((a, b) => a - b), [0, 85]);
    assert.equal(complete.filter(x => x.duplicate).length, 1);
    assert.equal(await count(id), 85);
    const committed = await loadMessage(id);
    assert.equal(committed.agentMetadata.pendingTrace, undefined);
    assert.equal(committed.agentMetadata.traceId, run.traceId);
    assert.equal(committed.content, 'Respuesta ficticia');
    const activity = await request(run.traceId, { messageId: id, chatId }).expect(200);
    assert.equal(activity.body.actions.length, 84);
    assert.equal(await reader.message.count({ where: { id } }), 1);
  });

  await t.test('a database error after insert rolls back the trace without creating another chat reply', async () => {
    const id = 'partial';
    await message(id);
    await sql.query("ALTER TABLE messages ADD CONSTRAINT synthetic_rejection CHECK (id != 'partial' OR agent_metadata IS NULL)");
    try {
      assert.equal((await save(db, id, sample(id))).ok, false);
      assert.equal(await count(id), 0);
      assert.equal((await loadMessage(id)).agentMetadata, null);
    } finally { await sql.query('ALTER TABLE messages DROP CONSTRAINT synthetic_rejection') }
    assert.equal((await save(reader, id, sample(id))).ok, true);
    assert.equal(await count(id), 3);
    assert.equal((await loadMessage(id)).content, 'Respuesta ficticia');
  });
});
