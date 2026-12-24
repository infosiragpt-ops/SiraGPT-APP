'use strict';

// Run the real inline HTTP handler with a temporary PostgreSQL cluster.
// Session, quota, model, resolver and trace mirrors are local fixtures.
// Inspect message effects over a SQL connection independent of Prisma.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { withTaskEnv, rememberEnv } = load('./tests/helpers/agent-retry-runner.cjs');
const express = load('express');
const request = load('supertest');

function mount(t, db, events) {
  const restore = rememberEnv(['AGENT_TASK_INLINE']);
  process.env.AGENT_TASK_INLINE = '1';
  t.after(restore);
  const session = (req, res, next) => {
    req.user = { id: req.get('X-Fixture-Owner') === 'other' ? 'other' : 'owner', plan: 'PRO' };
    next();
  };
  for (const [name, exports] of [
    ['config/database', db],
    ['middleware/auth', { authenticateToken: session }],
    ['middleware/enforce-plan-quota', { enforcePlanQuota: () => (_req, _res, next) => next() }],
    ['routes/agent-task'],
  ]) {
    const filename = load.resolve('./src/' + name);
    const prev = require.cache[filename];
    if (exports) require.cache[filename] = { id: filename, filename, loaded: true, exports };
    else delete require.cache[filename];
    t.after(() => {
      if (prev) require.cache[filename] = prev;
      else delete require.cache[filename];
    });
  }
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const original = res.flushHeaders;
    res.flushHeaders = function () {
      original.call(this);
      if (res.getHeader('X-Task-Replayed') === '1') events.emit('replay');
    };
    next();
  });
  app.use('/api/agent', load('./src/routes/agent-task'));
  return request(app);
}

function frames(response) {
  assert.equal(response.status, 200, response.text.slice(0, 140));
  assert.match(response.headers['content-type'], /^text\/event-stream/);
  return response.text.split(/\r?\n/).filter(line => line.startsWith('data: {'))
    .map(line => JSON.parse(line.slice(6)));
}

test('inline HTTP turns confirm database state before returning their answer', { timeout: 90_000 }, async t => {
  const pg = await postgres(t);
  const { db, sql } = await pg(t, 'inline_tasks');
  await seedConversation(sql);
  await sql.query('ALTER TABLE users ADD COLUMN settings jsonb');
  const memories = value => sql.query("UPDATE users SET settings = $1 WHERE id = 'owner'", [{ capabilities: { memories: value } }]);
  await memories(true);
  const prompt = 'Explica qué es un círculo con un ejemplo de dos frases';
  const text = 'Un círculo es una región del plano. Un disco dibujado sirve de ejemplo.';
  let calls = 0;
  let duringAnswer = null;
  const permitted = [];
  async function respond(_client, args) {
    calls++;
    assert.ok(args.query.startsWith(prompt));
    const step = { thought: 'Detalle interno de ejemplo', actions: [] };
    args.onStepStart(step);
    args.onStepDone(step);
    const recall = args.tools.find(tool => tool.name === 'memory_recall');
    permitted.push(Boolean(recall));
    if (duringAnswer) await duringAnswer(recall, args.ctx);
    return { finalAnswer: text, stoppedReason: 'final_answer', steps: [step] };
  }
  await withTaskEnv('inline', respond, async ({ taskStore }) => {
    const { EventEmitter, once } = require('node:events');
    const observed = new EventEmitter();
    const http = mount(t, db, observed);
    const body = { goal: prompt, chatId: 'chat-1', permission: 'default' };
    const post = (key, fields = {}, owner = 'owner') => http.post('/api/agent/task')
      .set('X-Fixture-Owner', owner).set('Idempotency-Key', key).send({ ...body, ...fields }).timeout(25_000);
    const history = async () => (await sql.query(`
      SELECT id, role, "chatId", metadata, content, xmin::text AS revision
      FROM messages ORDER BY role, id
    `)).rows;

    await t.test('a second submission replays the same task and SQL receipt', async () => {
      const response = await post('inline-pair');
      const events = frames(response);
      const rows = await history();
      assert.equal(calls, 1);
      assert.equal(rows.length, 2);
      const [question, answer] = rows;
      const { taskId } = question.metadata;
      assert.ok(taskId);
      assert.deepEqual([question.role, question.content, question.chatId], ['USER', prompt, 'chat-1']);
      assert.deepEqual([answer.role, answer.metadata.taskId, answer.metadata.status], ['ASSISTANT', taskId, 'completed']);
      assert.ok(answer.content.includes(text));
      const verified = taskStore.getTaskSnapshotForUser(taskId, 'owner');
      assert.deepEqual([verified.status, verified.userMessageId, verified.assistantMessageId],
        ['completed', question.id, answer.id]);
      assert.deepEqual(events.filter(e => e.type === 'final_text').map(e => e.markdown), [text]);
      assert.deepEqual(events.filter(e => e.type === 'done').map(e => e.dbMessageId), [answer.id]);
      const replay = await post('inline-pair');
      assert.equal(replay.headers['x-task-replayed'], '1');
      assert.deepEqual(frames(replay).filter(e => e.type === 'final_text').map(e => e.markdown), [text]);
      assert.equal((await post('inline-pair', { goal: prompt + ' cambiadas' })).status, 409);
      assert.equal((await post('inline-pair', {}, 'other')).status, 404);
      assert.equal(calls, 1);
      assert.deepEqual(await history(), rows);
      t.diagnostic('Inline assistant metadata bytes = ' + Buffer.byteLength(JSON.stringify(answer.metadata)) +
        ', serialized content bytes = ' + Buffer.byteLength(answer.content) + ', SSE bytes = ' + Buffer.byteLength(response.text));
    });

    await t.test('only presentation data reaches saved messages, HTTP snapshots, SSE and replays', async () => {
      const key = 'inline-public';
      const response = await post(key);
      const taskId = frames(response).find(e => e.type === 'meta').taskId;
      const row = (await history()).find(record => record.role === 'ASSISTANT' && record.metadata.taskId === taskId);
      const prior = taskStore.getTaskSnapshotForUser(taskId, 'owner');
      assert.ok(prior.executionProfile);
      assert.ok(prior.taskPlan);
      const status = await http.get('/api/agent/task/' + taskId).expect(200);
      const receipt = await http.get('/api/agent/task/' + taskId + '/events').expect(200);
      const replay = await post(key);
      assert.ok(Buffer.byteLength(JSON.stringify(row.metadata)) < 4096, 'small answers should not duplicate the runtime profiles');
      assert.equal(row.metadata.displayGoal, prompt);
      assert.equal(row.metadata.status, 'completed');
      assert.equal(row.metadata.source, 'agent-task');
      assert.equal(status.body.streamState.finalText, text);
      assert.equal(status.body.streamState.steps.length, 1);
      assert.equal(status.body.assistantMessageId, row.id);
      assert.equal(receipt.body.lastEventSeq, prior.lastEventSeq);
      assert.equal(receipt.body.events.at(-1).seq, prior.lastEventSeq);
      const internals = /Detalle interno de ejemplo|executionProfile|enterpriseExecutionGraph|agenticOperatingCore|runtimeProvider|runtimeModel|agentGoal|systemContract|runnerCheckpoint/;
      for (const [name, data] of Object.entries({
        row: JSON.stringify(row), status: status.text, receipt: receipt.text, live: response.text, replay: replay.text,
      })) {
        assert.ok(data.includes(text), name + ' must preserve the answer');
        assert.equal(internals.exec(data)?.[0], undefined, name + ' contains internal data');
      }
      assert.deepEqual(taskStore.getTaskSnapshotForUser(taskId, 'owner'), prior, 'projection is read-only');
    });

    await t.test('two overlapping requests share a launch and one message pair', async () => {
      let enter, resume;
      const started = new Promise(resolve => { enter = resolve; });
      const pending = new Promise(resolve => { resume = resolve; });
      const base = calls;
      const old = new Set((await history()).map(row => row.id));
      duringAnswer = () => { enter(); return pending; };
      const key = 'inline-overlap';
      const first = post(key).then(value => value);
      let second;
      try {
        await Promise.race([started, first.then(() => assert.fail('the model was not reached'))]);
        const seen = (await history()).filter(row => !old.has(row.id));
        assert.equal(seen.length, 2);
        assert.equal(seen[1].metadata.status, 'running');
        // Receive the replay headers while the initial request is still blocked.
        const connected = once(observed, 'replay', { signal: AbortSignal.timeout(10_000) });
        second = post(key).then(value => value);
        await Promise.race([connected, second.then(() => assert.fail('overlap did not join the running task'))]);
        const current = await http.get('/api/agent/task/' + seen[0].metadata.taskId + '/events').expect(200);
        assert.equal(current.body.status, 'running');
        assert.equal(calls, base + 1);
      } finally {
        resume();
        duringAnswer = null;
      }
      const [a, b] = await Promise.all([first, second]);
      assert.equal(b.headers['x-task-replayed'], '1');
      for (const response of [a, b]) {
        assert.deepEqual(frames(response).filter(e => e.type === 'final_text').map(e => e.markdown), [text]);
      }
      assert.equal(calls, base + 1);
      const fresh = (await history()).filter(row => !old.has(row.id));
      assert.equal(fresh.length, 2);
      assert.equal(fresh[1].metadata.status, 'completed');
    });

    await t.test('SQL settings and a pending opt-out both restrict the actual model toolset', async () => {
      const before = permitted.length;
      let recalled;
      await memories(false);
      const disabled = await post('inline-off', { disableMemory: false });
      assert.ok(frames(disabled).some(e => e.type === 'done'));
      await memories(true);
      const pending = await post('inline-pending', { disableMemory: true });
      assert.ok(frames(pending).some(e => e.type === 'done'));
      const id = frames(pending).find(e => e.type === 'meta').taskId;
      assert.equal(taskStore.getTaskSnapshotForUser(id, 'owner').disableMemory, true);
      duringAnswer = async (tool, context) => {
        await memories(false);
        recalled = await tool.execute({ query: 'color de ejemplo' }, context);
      };
      try {
        assert.ok(frames(await post('inline-revoke')).some(e => e.type === 'done'));
      } finally {
        duringAnswer = null;
      }
      assert.deepEqual(permitted.slice(before), [false, false, true]);
      assert.deepEqual(recalled, { ok: false, error: 'memory_disabled' });
    });

    for (const reason of ['edited', 'commit-rejected', 'pair-rejected']) {
      await t.test(reason + ' never publishes an unconfirmed inline answer', async () => {
        const base = calls;
        const old = new Set((await history()).map(row => row.id));
        const goal = prompt + ' ' + reason;
        if (reason === 'edited') {
          duringAnswer = async () => {
            const result = await sql.query("UPDATE messages SET content = 'Otra pregunta' WHERE content = $1 AND role = 'USER'", [goal]);
            assert.equal(result.rowCount, 1);
          };
        } else {
          const status = reason === 'pair-rejected' ? 'running' : 'completed';
          await sql.query(`ALTER TABLE messages ADD CONSTRAINT reject_scripted_write
            CHECK (role <> 'ASSISTANT' OR metadata->>'status' <> '${status}') NOT VALID`);
        }
        let response;
        try { response = await post('inline-' + reason, { goal }); }
        finally {
          duringAnswer = null;
          if (reason !== 'edited') await sql.query('ALTER TABLE messages DROP CONSTRAINT reject_scripted_write');
        }
        const expected = reason === 'pair-rejected' ? 'E_HISTORY_UNAVAILABLE' : 'E_MESSAGE_PERSISTENCE';
        const events = frames(response);
        assert.deepEqual(events.filter(e => e.type === 'error').map(e => e.code), [expected]);
        assert.equal(events.some(e => ['done', 'final_text'].includes(e.type)), false);
        assert.ok(!response.text.includes(text));
        const rows = await history();
        const current = rows.filter(row => !old.has(row.id));
        if (reason === 'pair-rejected') {
          assert.deepEqual(current, []);
        } else {
          assert.equal(current.length, 2);
          assert.equal(current[0].content, reason === 'edited' ? 'Otra pregunta' : goal);
          assert.notEqual(current[1].metadata.status, 'completed');
          assert.ok(!current[1].content.includes(text));
          const receipt = taskStore.getTaskSnapshotForUser(current[0].metadata.taskId, 'owner');
          assert.equal(receipt.status, 'error');
          assert.ok(!receipt.streamState.finalText);
        }
        const replay = await post('inline-' + reason, { goal });
        assert.equal(replay.headers['x-task-replayed'], '1');
        assert.ok(!replay.text.includes(text));
        assert.equal(calls, base + (reason === 'pair-rejected' ? 0 : 1));
        assert.deepEqual(await history(), rows);
      });
    }
  });
});
