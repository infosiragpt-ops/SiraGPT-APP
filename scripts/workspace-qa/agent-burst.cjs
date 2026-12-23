'use strict';

// Exercise the application code paths in one isolated Node process. Workers use
// the native agent runner and search tool, but the model and search provider
// are scripted. An arrival barrier measures overlapping *async* loops. It
// does not simulate increased CPU parallelism or remote provider capacity.
const { AsyncLocalStorage } = require('node:async_hooks');
const assert = require('node:assert/strict');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { postgres, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { withRetryApi } = require('./agent-task-retry-http.cjs');
const { withTaskEnv, payload } = load('./tests/helpers/agent-retry-runner.cjs');
const { Worker } = load('bullmq');
const request = load('supertest');
const tasks = 128;
// Exercise the same number of simultaneous turns with two independent
// conversations per account, within the ordinary per-owner limit of three.
// Retry admission is now checked on each API producer, without exemptions.
const ownerCount = tasks / 2;
const admissionBatch = 16;
const scope = new AsyncLocalStorage();
const tag = i => 'ORBITA' + String(i).padStart(4, '0');
const rows = Array.from({ length: tasks }, (_, i) => ({
  userId: 'user-' + (i % ownerCount), chatId: 'chat-burst-' + i, taskId: 'burst-' + i,
  marker: tag(i), prompt: 'Consulta la guía ' + tag(i) + ' y resume el dato principal.',
  answer: 'La guía confirma el dato azul de ' + tag(i) + '.',
  modelCalls: 0, reads: 0, results: [],
}));
const byTask = new Map(rows.map(row => [row.taskId, row]));
const owners = new Set(rows.map(row => row.userId));

// Keep the real pool and the application's transaction options. Report
// admission delays separately so a startup failure cannot hide behind
// a timeout waiting for model calls that will never arrive.
function instrumentTransactions(db, t) {
  const errors = new Map();
  const waits = [];
  const durations = [];
  const client = new Proxy(db, {
    get(target, key) {
      if (key !== '$transaction') return target[key];
      return async (operation, options) => {
        if (typeof operation !== 'function') return target.$transaction(operation, options);
        const start = performance.now();
        let entered = false;
        try {
          return await target.$transaction(async tx => {
            const open = performance.now();
            entered = true;
            waits.push(Math.round(open - start));
            try { return await operation(tx); }
            finally { durations.push(Math.round(performance.now() - open)); }
          }, options);
        } catch (error) {
          const code = /^P\d{4}$/.test(error.code) ? error.code : 'other';
          const phase = (entered ? 'after opening ' : 'before opening ') + code;
          errors.set(phase, (errors.get(phase) || 0) + 1);
          throw error;
        }
      };
    },
  });
  function report() {
    t.diagnostic('Transactions entered = ' + waits.length + ', max admission ms = ' + Math.max(0, ...waits) +
      ', max callback ms = ' + Math.max(0, ...durations) + ', transaction errors = ' + JSON.stringify(Object.fromEntries(errors)));
  }
  return { client, report };
}

function synchronizedEntry() {
  const gate = Promise.withResolvers();
  const waiting = new Set();
  let peak = 0;
  let timer;
  let failed = false;
  return {
    stopWaiting() {
      failed = true;
      clearTimeout(timer);
      gate.resolve();
    },
    peak: () => peak,
    async arrive(row) {
      if (failed) return;
      assert.ok(!waiting.has(row.taskId));
      waiting.add(row.taskId);
      peak = Math.max(peak, waiting.size);
      timer ??= setTimeout(() => gate.reject(Error('Blocked at ' + peak + ' of ' + tasks)), 120_000);
      if (waiting.size === tasks) {
        clearTimeout(timer);
        gate.resolve();
      }
      try { await gate.promise; }
      finally { waiting.delete(row.taskId); }
    },
  };
}

function checkMarkers(row, value) {
  const found = JSON.stringify(value).match(/ORBITA\d{4}/g) || [];
  assert.deepEqual([...new Set(found)], [row.marker], 'check isolation for ' + row.taskId);
}

function provider(row, gate) {
  return { chat: { completions: { async create(body) {
    row.modelCalls++;
    checkMarkers(row, body.messages);
    if (row.modelCalls === 1) await gate.arrive(row);
    else {
      const observations = body.messages.filter(msg => msg.role === 'tool');
      assert.equal(observations.length, 1);
      checkMarkers(row, observations[0]);
      assert.ok(observations[0].content.includes('dato azul'));
      if (row.modelCalls === 2) throw Object.assign(Error('fixture provider unavailable'), { status: 503 });
      assert.equal(row.modelCalls, 3);
    }
    const first = row.modelCalls === 1;
    const action = first
      ? { name: 'web_search', arguments: JSON.stringify({ query: 'guía de ' + row.marker }) }
      : { name: 'finalize', arguments: JSON.stringify({ answer: row.answer }) };
    const message = { role: 'assistant', content: '', tool_calls: [{
      id: (first ? 'read-' : 'finish-') + row.taskId, type: 'function', function: action,
    }] };
    return { choices: [{ message }] };
  } } } };
}

// Called by the actual registered web_search tool, once per task.
async function* runAgenticBatch() {
  const row = scope.getStore();
  row.reads++;
  yield { type: 'batch', provider: 'fixture', unique: 1, totalCollected: 1, target: 100 };
  yield { type: 'selected', sources: [{ title: 'dato azul ' + row.marker, url: 'https://example.org/' + row.marker }] };
  yield { type: 'done', stats: { dedupedCount: 1 } };
}

async function nativeRunner(db, dir, gate, fn) {
  const restore = [];
  function inject(name, exports) {
    const id = load.resolve('./src/' + name);
    const original = require.cache[id];
    assert.ok(!original, 'use a fresh process for ' + name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
    restore.push(() => { delete require.cache[id]; });
  }
  try {
    inject('config/database', db);
    inject('services/searchBrain/agenticBatch', { runAgenticBatch });
    const nativeLoop = load('./src/services/react-agent').run;
    async function scripted(_client, args) {
      const row = scope.getStore();
      const result = await nativeLoop(provider(row, gate), args);
      row.results.push(result.stoppedReason);
      return result;
    }
    return await withTaskEnv('agent-burst', scripted, fn, dir);
  } finally {
    for (const reset of restore.reverse()) reset();
  }
}

async function verifyHistory(sql, final) {
  const { rows: history } = await sql.query('SELECT id, "chatId", role, content, metadata FROM messages ORDER BY role');
  assert.equal(history.length, tasks * 2, 'one USER and one ASSISTANT per task');
  const seen = new Set();
  for (const entry of history) {
    const row = byTask.get(entry.metadata?.taskId);
    assert.ok(row);
    assert.equal(entry.chatId, row.chatId);
    const key = row.taskId + '-' + entry.role;
    assert.ok(!seen.has(key), 'duplicate ' + key);
    seen.add(key);
    if (entry.role === 'USER') {
      assert.equal(entry.content, row.prompt);
      continue;
    }
    assert.equal(entry.role, 'ASSISTANT');
    assert.equal(entry.metadata.status, final ? 'completed' : 'failed');
    if (!final) row.assistant = entry.id;
    else {
      assert.equal(entry.id, row.assistant, 'must reuse the placeholder');
      checkMarkers(row, entry.content);
      assert.ok(entry.content.includes(row.answer));
    }
  }
}

function actor(req) {
  const value = req.get('x-fixture-actor');
  return owners.has(value) ? value : null;
}

async function admit(row, i, producers) {
  const api = '/api/agent/task/' + row.taskId;
  const [a, b] = producers;
  const events = async (producer, who, status) => request(producer.server)
    .get(api + '/events?after=0').set('x-fixture-actor', who).expect(status).then(r => r.body);
  const [first, second] = await Promise.all(producers.map(producer => events(producer, row.userId, 200)));
  assert.equal(first.retry.mode, 'resume', first.retry.reason);
  assert.ok(first.retry.allowed);
  assert.deepEqual(second.retry, first.retry);
  const { attemptId } = first.retry;
  row.jobId = 'retry-' + attemptId;
  const retry = (producer, who, chatId, status) => request(producer.server)
    .post(api + '/retry').set('x-fixture-actor', who)
    .send({ attemptId, chatId, permission: 'default' }).expect(status).then(r => r.body);
  const other = rows[(i + 1) % tasks];
  const sibling = rows[(i + ownerCount) % tasks];
  assert.notEqual(other.userId, row.userId);
  assert.equal(sibling.userId, row.userId);
  await events(b, other.userId, 404);
  await retry(b, other.userId, row.chatId, 404);
  assert.equal((await retry(a, row.userId, sibling.chatId, 409)).error, 'retry_scope_changed');
  const acks = await Promise.all(producers.map(p => retry(p, row.userId, row.chatId, 200)));
  for (const ack of acks) {
    assert.equal(ack.taskId, row.taskId);
    assert.equal(ack.jobId, row.jobId);
    assert.equal(ack.status, 'queued');
  }
  assert.equal((await events(b, row.userId, 200)).retry.allowed, false);
}

function assertDispatches(ids) {
  assert.equal(ids.length, tasks, 'unexpected number of dispatches');
  assert.deepEqual([...ids].sort(), rows.map(row => row.taskId).sort(), 'dispatches have missing or duplicate task IDs');
}

async function consume(t, api, runAgentTaskJob) {
  const { queueName, socket, inspector, replicas: [a] } = api;
  const queue = a.queue.getAgentTaskQueue();
  const key = queueName + '-observed';
  const errors = [];
  const processed = [0, 0];
  const workers = processed.map((_, idx) => {
    const worker = new Worker(queueName, async job => {
      processed[idx]++;
      await inspector.rpush(key, job.data.taskId);
      const row = byTask.get(job.data.taskId);
      assert.ok(row);
      assert.equal(row.jobId, job.id);
      assert.equal(job.data.user.id, row.userId);
      assert.equal(job.data.chatId, row.chatId);
      assert.equal(job.data.manualRetry, true);
      assert.equal(job.data.retryOf, row.taskId);
      assert.equal(job.data.resumeCheckpoint.stepsCompleted, 1);
      checkMarkers(row, job.data.resumeCheckpoint);
      await scope.run(row, () => runAgentTaskJob(job.data, job));
      assert.equal(row.reads, 1);
      assert.equal(row.modelCalls, 3);
      assert.equal(row.results[1], 'finalized');
      return row.taskId;
    }, { connection: { path: socket, maxRetriesPerRequest: null }, concurrency: 8 });
    worker.on('error', error => errors.push(error));
    worker.on('failed', (_job, error) => errors.push(error));
    return worker;
  });
  try {
    for (let i = 0; i < 7200; i++) {
      if (errors.length || (await queue.getCompletedCount()) === tasks) break;
      await delay(50);
    }
    if (errors.length) throw errors[0];
    assert.equal(await queue.getCompletedCount(), tasks);
    assert.equal(await queue.getFailedCount(), 0);
    assert.equal(await queue.count(), 0);
  } finally {
    await Promise.all(workers.map(worker => worker.close()));
  }
  if (errors.length) throw errors[0];
  assertDispatches(await inspector.lrange(key, 0, -1));
  t.diagnostic('Jobs handled per worker = ' + processed.join(' + '));
}

test('duplicate detector rejects both an extra launch and replacement of another task', () => {
  const ids = rows.map(row => row.taskId);
  assertDispatches(ids);
  assert.throws(() => assertDispatches(ids.concat(ids[0])), /number of dispatches/);
  assert.throws(() => assertDispatches(ids.with(1, ids[0])), /missing or duplicate/);
  assert.throws(() => checkMarkers(rows[0], [rows[0].marker, rows[ownerCount].marker]), /isolation/);
});

test(tasks + ' overlapping Sira agent loops, interrupted and resumed across two producers', {
  timeout: 600_000,
}, async t => {
  const pg = await postgres(t);
  const { db, sql } = await pg(t, 'agent_burst');
  assert.equal(owners.size, ownerCount);
  for (const userId of owners) {
    assert.equal(new Set(rows.filter(row => row.userId === userId).map(row => row.chatId)).size, 2);
  }
  await seedConversation(sql);
  await sql.query('INSERT INTO users SELECT unnest($1::text[])', [[...owners]]);
  await sql.query('INSERT INTO chats (id, "userId") SELECT * FROM unnest($1::text[], $2::text[])',
    [rows.map(row => row.chatId), rows.map(row => row.userId)]);
  const gate = synchronizedEntry();
  const started = performance.now();
  await withRetryApi(t, { seed: rows[0], count: 2, db, seedSnapshot: false, identity: actor }, async api => {
    const [a, b] = api.replicas;
    const queue = a.queue.getAgentTaskQueue();
    const measured = instrumentTransactions(db, t);
    await nativeRunner(measured.client, a.store.getTaskStoreDir(), gate, async ({ runAgentTaskJob, taskStore }) => {
      const outcomes = await Promise.allSettled(rows.map(row => scope.run(row, () => {
        const input = payload(row.taskId, {
          maxRuntimeMs: 180_000,
          user: { id: row.userId }, chatId: row.chatId, model: 'gpt-4o', modelPinned: true,
          goal: row.prompt, displayGoal: row.prompt,
        });
        return runAgentTaskJob(input, { id: 'first-' + row.taskId }).catch(error => {
          gate.stopWaiting();
          throw error;
        });
      })));
      const rejected = outcomes.find(outcome => outcome.status === 'rejected');
      if (rejected) {
        measured.report();
        t.diagnostic(outcomes.filter(o => o.status === 'rejected').length + ' initial jobs failed');
        throw rejected.reason;
      }
      assert.equal(gate.peak(), tasks);
      for (const row of rows) {
        const failed = taskStore.getTaskSnapshotForUser(row.taskId, row.userId);
        assert.equal(failed.status, 'failed');
        assert.equal(failed.chatId, row.chatId);
        assert.equal(row.modelCalls, 2);
        assert.match(row.results[0], /^model_error/);
        assert.equal(row.reads, 1);
        assert.equal(failed.runnerCheckpoint.stepsCompleted, 1);
        assert.equal(failed.runnerCheckpoint.toolUsageMap.web_search, 1);
        checkMarkers(row, failed.runnerCheckpoint);
        const offer = load('./src/services/agents/agent-task-retry').taskRetry(failed);
        if (!offer.allowed) {
          const { runnerCheckpoint: cp, streamState: state, events } = failed;
          const diagnostics = {
            row: row.taskId, offer, stopped: state.stoppedReason, error: state.errorCode,
            steps: state.steps.map(s => [s.status, s.id, s.label, s.toolCalls?.map(c => [c.tool, c.output?.ok])]),
            cp: [cp.savedAt, cp.elapsedMs],
            events: events.map(e => [e.seq, e.type, e.id || e.stepId, Date.parse(e.ts) - Date.parse(cp.savedAt),
              e.ok, e.tool, e.label, e.stoppedReason || e.reason || e.code]),
          };
          assert.fail(JSON.stringify(diagnostics));
        }
        b.store.writeTaskSnapshot(failed);
      }
      t.diagnostic(Math.round(performance.now() - started) + ' ms, ' + gate.peak() + ' simultaneous model requests across ' + owners.size + ' fixture owners, ' + tasks + ' real read checkpoints');
      await verifyHistory(sql, false);
      for (let offset = 0; offset < tasks; offset += admissionBatch) {
        await Promise.all(rows.slice(offset, offset + admissionBatch).map((row, j) => admit(row, offset + j, api.replicas)));
      }
      assert.equal(await queue.count(), tasks);
      t.diagnostic((tasks * 2) + ' valid retry POSTs, ' + tasks + ' wrong-account GETs and POSTs each, ' +
        tasks + ' wrong-chat denials');
      await consume(t, api, runAgentTaskJob);
      for (const row of rows) {
        const done = taskStore.getTaskSnapshotForUser(row.taskId, row.userId);
        assert.equal(done.status, 'completed');
        assert.equal(done.assistantMessageId, row.assistant);
        assert.equal(row.reads, 1);
        assert.equal(row.modelCalls, 3);
      }
      await verifyHistory(sql, true);
      measured.report();
      t.diagnostic(tasks + ' jobs completed, ' + rows.reduce((sum, r) => sum + r.reads, 0) + ' search reads total, ' +
        rows.reduce((sum, r) => sum + r.modelCalls, 0) + ' scripted model calls, ' + (tasks * 2) + ' PostgreSQL messages');
    });
  });
});
