'use strict';

// Two independent producer processes, one task volume, socket-only PG and
// Redis. The model is replaced with a held BullMQ consumer whose effect is
// a PostgreSQL insert. There is deliberately NO uniqueness constraint on
// the observations: duplicate submissions and effects must be detectable.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { fork } = require('node:child_process');
const { load, postgres, redis, agentClient } = require('./private-store.cjs');

const agents = './src/services/agents/';
const queueName = 'capacity-cluster-qa';
const actor = 'owner';
const chat = 'chat-1';

function substitute(name, exports) {
  const filename = load.resolve(name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

function sharedEnv(socket) {
  assert.match(socket, /^\/tmp\/sira-redis-[a-zA-Z0-9]{6}\/redis\.sock$/);
  assert.ok(fs.lstatSync(socket).isSocket());
  const dir = path.dirname(socket);
  return {
    AGENT_TASK_STORE_DIR: path.join(dir, 'shared-tasks'),
    WORKFLOW_IDEMPOTENCY_DIR: path.join(dir, 'workflows'),
    AGENT_QUEUE_NAME: queueName, REDIS_URL: socket,
  };
}

function bounded(promise, name) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Timed out waiting for ' + name)), 20_000);
  })]).finally(() => clearTimeout(timer));
}

function observe(db, phase, payload, job) {
  return db.$executeRaw`INSERT INTO qa_capacity (phase, actor, chat, task, job)
    VALUES (${phase}, ${payload.user.id}, ${payload.chatId}, ${payload.taskId}, ${job})`;
}

async function producer([socket, pgSocket, role]) {
  if (!process.send || process.env.NODE_ENV !== 'test') throw Error('Private fixture only');
  const db = agentClient(pgSocket);
  Object.assign(process.env, sharedEnv(socket), {
    AGENT_TASK_QUEUE_ATTACHMENTS: '1', AGENT_TASK_QUEUE_HANDOFF: '0',
    SIRAGPT_AGENT_TASK_NOTIFY: '0', AGENT_TASK_INLINE: '0',
  });
  const express = load('express');
  substitute('./src/middleware/auth', { authenticateToken(req, res, next) {
    const id = req.get('x-qa-actor');
    if (id !== actor && id !== 'other') return res.sendStatus(401);
    req.user = { id, plan: 'PRO' };
    next();
  } });
  substitute('./src/middleware/enforce-plan-quota', { enforcePlanQuota: () => (_req, _res, next) => next() });
  substitute('./src/config/database', db);
  substitute(agents + 'task-store-prisma-sync', { schedulePrismaSync() {} });
  substitute(agents + 'agent-task-persistence', { async appendAgentTaskEvent() {}, async upsertAgentTask() {} });
  substitute(agents + 'audit-log', { audit() {}, slimDocumentPolicy: () => ({}) });
  substitute(agents + 'agent-task-runner', {
    async runAgentTaskJob(payload) {
      await observe(db, 'unexpected-local', payload, 'local');
      throw Error('Local execution forbidden in this fixture');
    },
  });
  const port = load(agents + 'agent-task-queue');
  const queue = port.getAgentTaskQueue();
  await queue.waitUntilReady();
  assert.equal((await queue.client).options.path, socket);
  const gate = Promise.withResolvers();
  const wait = port.waitForQueueReady;
  const enqueue = port.enqueueAgentTask;
  if (role === 'interrupted') {
    port.waitForQueueReady = async ms => {
      assert.equal(await wait(ms), true);
      process.send({ phase: 'prepared' });
      await gate.promise;
      return true;
    };
  }
  port.enqueueAgentTask = async (payload, options) => {
    await observe(db, 'dispatch', payload, options.jobId || payload.taskId);
    const job = await enqueue(payload, options);
    await observe(db, 'accepted', payload, String(job.id));
    if (role === 'interrupted') {
      // The Redis job is durable. The route has not seen the queue ACK
      // yet, so neither an initial snapshot nor an HTTP reply can exist.
      process.send({ phase: 'committed', taskId: payload.taskId, jobId: String(job.id) });
      await new Promise(() => {});
    }
    return job;
  };
  const app = express();
  app.use(express.json());
  app.use('/api/agent', load('./src/routes/agent-task'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let stopping = false;
  const close = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    server.closeAllConnections();
    await port.closeAgentTaskQueue();
    await db.$disconnect();
    if (process.connected) process.disconnect();
  };
  process.on('message', cmd => {
    if (cmd === 'continue') gate.resolve();
    if (cmd === 'stop') void close();
  });
  process.once('disconnect', close);
  process.send({ phase: 'ready', port: server.address().port });
}

async function start(socket, pgSocket, role) {
  const dir = path.dirname(socket);
  const child = fork(__filename, ['producer', socket, pgSocket, role], {
    cwd: dir, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: {
      NODE_ENV: 'test', PATH: process.env.PATH, HOME: dir, TMPDIR: dir, LANG: 'C.UTF-8',
      ...(process.env.SIRA_QA_PRISMA_DIR ? { SIRA_QA_PRISMA_DIR: process.env.SIRA_QA_PRISMA_DIR } : {}),
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const stages = { ready: Promise.withResolvers(), prepared: Promise.withResolvers(), committed: Promise.withResolvers() };
  const exited = once(child, 'exit');
  child.on('message', msg => stages[msg.phase]?.resolve(msg));
  child.once('exit', () => Object.values(stages).forEach(stage => stage.resolve(null)));
  const stage = async name => {
    const step = await bounded(stages[name].promise, name);
    assert.ok(step, role + ' exited before ' + name);
    return step;
  };
  try {
    const { port } = await stage('ready');
    const origin = 'http://127.0.0.1:' + port;
    const client = load('supertest')(origin);
    const call = (method, route, user) => client[method]('/api/agent/' + route)
      .set('x-qa-actor', user).timeout({ deadline: 25_000 });
    return {
      stage, pid: child.pid, proceed: () => child.send('continue'),
      post: (route, body, user = actor) => call('post', route, user).send(body),
      get: (route, query, user = actor) => call('get', route, user).query(query),
      // fetch resolves at the actual SSE header boundary, before a worker exists.
      attach: body => fetch(origin + '/api/agent/task', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-qa-actor': actor },
        body: JSON.stringify(body), signal: AbortSignal.timeout(25_000), redirect: 'error',
      }),
      async crash() {
        child.kill('SIGKILL');
        assert.deepEqual(await bounded(exited, 'producer death'), [null, 'SIGKILL']);
      },
      async close() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        if (child.connected) child.send('stop');
        try { assert.deepEqual(await bounded(exited, role + ' exit'), [0, null]); }
        finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
      },
    };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    throw error;
  }
}

function stoppedTask(store, taskId, userId = actor, chatId = chat) {
  const row = store.writeTaskSnapshot({
    taskId, userId, chatId, jobId: 'previous-' + taskId, displayGoal: 'Revisar el ejemplo ' + taskId,
    model: 'test', modelPinned: true, status: 'cancelled',
    cancelledAt: new Date().toISOString(), cancelRequestedAt: new Date().toISOString(),
    streamState: { done: true, error: 'Stopped', errorCode: 'E_CANCELLED' },
    events: [{ type: 'error', code: 'E_CANCELLED', removedBeforeDispatch: true, seq: 1 }], lastEventSeq: 1,
  });
  const retry = load(agents + 'agent-task-retry').taskRetry(row);
  assert.equal(retry.allowed, true);
  return {
    taskId, userId, chatId,
    submit: (api, user = userId) => api.post('task/' + taskId + '/retry',
      { chatId, attemptId: retry.attemptId, permission: 'default' }, user),
  };
}

function verify(rows) {
  const tasks = new Map();
  const active = new Map();
  const peak = new Map();
  for (const row of rows) {
    const { task, actor: owner, chat: conversation, job, phase } = row;
    if (!tasks.has(task)) tasks.set(task, { owner, conversation, job, phases: [] });
    const current = tasks.get(task);
    assert.deepEqual([owner, conversation, job], [current.owner, current.conversation, current.job]);
    current.phases.push(phase);
    const count = (active.get(owner) || 0) + Number(phase === 'dispatch') - Number(phase === 'done');
    assert.ok(count <= 3 && count >= 0, 'per-owner capacity violation');
    active.set(owner, count);
    peak.set(owner, Math.max(count, peak.get(owner) || 0));
  }
  for (const { phases } of tasks.values()) {
    assert.deepEqual(phases, ['dispatch', 'accepted', 'effect', 'done'], 'duplicate or missing effect');
  }
  assert.equal(new Set([...tasks.values()].map(item => item.job)).size, tasks.size);
  return { peak, tasks };
}

async function cluster(t) {
  const createDatabase = await postgres(t);
  const { db, sql, pgSocket } = await createDatabase(t, 'agent_shared');
  await require('./agent-trace-tables.cjs').seedConversation(sql);
  await sql.query(`
    INSERT INTO files (id, "userId", filename, path) VALUES ('sample', 'owner', 'example.txt', 'example');
    CREATE TABLE qa_capacity (
      seq bigserial PRIMARY KEY, phase text NOT NULL, actor text NOT NULL, chat text NOT NULL,
      task text NOT NULL, job text NOT NULL
    )`);
  const connect = await redis(t);
  const connection = connect();
  const socket = connection.options.path;
  const env = sharedEnv(socket);
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  substitute(agents + 'task-store-prisma-sync', { schedulePrismaSync() {} });
  const store = load(agents + 'task-store');
  const port = load(agents + 'agent-task-queue');
  const { Worker } = load('bullmq');
  const { computeBodyHash } = load('./src/middleware/idempotency');
  const queue = port.getAgentTaskQueue();
  const tickets = new Map();
  const ticket = id => {
    if (!tickets.has(id)) tickets.set(id, {
      arrived: Promise.withResolvers(), release: Promise.withResolvers(), completed: Promise.withResolvers(),
    });
    return tickets.get(id);
  };
  const observations = async () => (await sql.query('SELECT phase, actor, chat, task, job FROM qa_capacity ORDER BY seq')).rows;
  const failure = Promise.withResolvers();
  const lastPublished = Promise.withResolvers();
  const wait = (promise, event) => bounded(Promise.race([promise, failure.promise.then(err => { throw err; })]), event);
  let first, second, worker, run, attached, stopping = false;
  try {
    await queue.waitUntilReady();
    assert.equal((await queue.client).options.path, socket);
    first = await start(socket, pgSocket, 'interrupted');
    second = await start(socket, pgSocket, 'survivor');
    assert.notEqual(first.pid, second.pid);
    const one = stoppedTask(store, 'retry-one');
    const subsequent = stoppedTask(store, 'retry-two', actor, 'other-chat');
    const peer = stoppedTask(store, 'retry-peer', 'other', 'peer-chat');
    assert.equal((await one.submit(second, 'other')).status, 404);
    const initial = await one.submit(second);
    assert.equal(initial.status, 200);
    assert.equal((await one.submit(first)).status, 409);
    const flow = { goal: 'Preparar el informe ficticio', chatId: chat, permission: 'default' };
    const workflow = await second.post('workspace-workflow', flow);
    assert.equal(workflow.status, 202);
    const prompt = { goal: 'Revisar las tablas del ejemplo', files: ['sample'], chatId: chat, permission: 'default' };
    const request = { ...prompt, idempotencyKey: 'qa-capacity-first' };
    const lookup = { kind: 'task', chatId: chat, keyHash: computeBodyHash(request.idempotencyKey), requestHash: computeBodyHash(prompt) };
    const inFlight = first.post('task', request).then(r => r.status, err => err.code);
    await first.stage('prepared');
    const full = response => {
      assert.equal(response.status, 429);
      assert.equal(response.body.code, 'inflight_cap');
      assert.equal(response.body.cap, 3);
      assert.equal(new Set(response.body.activeTasks.map(r => r.taskId)).size, 3);
      assert.equal(response.body.activeTasks.some(r => r.taskId === peer.taskId), false);
    };
    const alternative = { ...request, idempotencyKey: 'qa-capacity-other' };
    const competitors = await Promise.all([
      subsequent.submit(second), second.post('task', alternative), second.post('workspace-workflow', { ...flow, goal: 'Otro informe ficticio' }),
    ]);
    competitors.forEach(full);
    assert.equal((await second.get('task-launch', { ...lookup, keyHash: computeBodyHash(alternative.idempotencyKey) })).status, 404);
    assert.equal(store.readTaskSnapshot(subsequent.taskId).retryPending, false);
    assert.equal((await second.get('task-launch', lookup)).status, 202);
    assert.equal((await second.get('task-launch', lookup, 'other')).status, 404);
    assert.equal((await second.post('task', request, 'other')).status, 404);
    assert.equal((await peer.submit(second)).status, 200);
    assert.equal((await observations()).length, 6, 'no fourth dispatch while the producer is preparing');

    first.proceed();
    const receipt = await first.stage('committed');
    assert.equal(receipt.jobId, receipt.taskId);
    const accepted = await queue.getJob(receipt.jobId);
    assert.equal(await accepted.getState(), 'waiting');
    assert.equal(store.readTaskSnapshot(receipt.taskId), null);
    await first.crash();
    assert.ok(['ECONNRESET', 'EPIPE'].includes(await inFlight), 'the producer died before the caller saw its reply');
    assert.equal(store.readTaskSnapshot(receipt.taskId), null);
    assert.equal((await second.get('task-launch', lookup)).status, 202);
    // A deliberate duplicate while the task is still invisible may attach
    // to this job. It cannot submit even another deduplicated queue.add().
    attached = await second.attach(request);
    assert.equal(attached.status, 200);
    assert.equal(attached.headers.get('x-task-replayed'), '1');
    assert.equal(store.readTaskSnapshot(receipt.taskId), null);
    assert.equal((await observations()).length, 8);
    full(await subsequent.submit(second));
    full(await second.post('task', alternative));
    assert.equal((await second.get('task-launch', lookup)).status, 202);
    const changed = await second.post('task', { ...request, goal: 'Una instrucción diferente' });
    assert.equal(changed.status, 409);
    const duplicate = await second.post('workspace-workflow', flow);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.deduplicated, true);
    assert.equal(duplicate.body.taskId, workflow.body.taskId);
    const initialIds = [one.taskId, workflow.body.taskId, receipt.taskId, peer.taskId];
    assert.deepEqual((await queue.getJobs(['wait', 'prioritized'])).map(job => job.data.taskId).sort(), [...initialIds].sort());

    // The scripted effect deliberately waits for an explicit release. No
    // sleep or scheduler order is used to infer which task is still running.
    worker = new Worker(queueName, async job => {
      const { taskId, user, chatId, displayGoal } = job.data;
      const held = ticket(taskId);
      if (taskId === subsequent.taskId) await lastPublished.promise;
      assert.equal(await port.claimAgentTaskDelivery('bullmq', job.data, job.id), true);
      const row = store.readTaskSnapshot(taskId);
      if (row) {
        assert.equal(row.status, 'queued');
        assert.equal(row.jobId, job.id);
      } else assert.equal(taskId, receipt.taskId);
      const running = store.writeTaskSnapshot({
        ...row, taskId, userId: user.id, chatId, displayGoal, jobId: job.id, status: 'running',
        streamState: { ...row?.streamState, done: false },
      });
      await observe(db, 'effect', job.data, job.id);
      held.arrived.resolve(job);
      if (!stopping) await held.release.promise;
      const done = store.appendTaskEvent(running, { type: 'done', taskId, stoppedReason: 'final' },
        { done: true, finalText: 'Resultado ficticio' });
      assert.equal(done.status, 'completed');
      await observe(db, 'done', job.data, job.id);
      return taskId;
    }, { connection, concurrency: 4, autorun: false });
    worker.on('completed', job => ticket(job.data.taskId).completed.resolve());
    worker.on('failed', (_job, err) => failure.resolve(err));
    worker.on('error', err => failure.resolve(err));
    run = worker.run().catch(err => failure.resolve(err));
    const [firstJob] = await wait(Promise.all(initialIds.map(id => ticket(id).arrived.promise)), 'four deliveries');
    assert.equal(await port.claimAgentTaskDelivery('bullmq', firstJob.data, firstJob.id), false, 'Redis denies a second claim');
    assert.deepEqual((await second.get('task-launch', lookup)).body, { ok: true, taskId: receipt.taskId });
    assert.equal((await second.get('task/' + receipt.taskId + '/events', { after: 0 }, 'other')).status, 404);
    assert.equal((await second.get('task/' + receipt.taskId + '/events', { after: 0 })).body.chatId, chat);
    full(await subsequent.submit(second));
    const finish = async id => {
      ticket(id).release.resolve();
      await wait(ticket(id).completed.promise, 'terminal ' + id);
    };
    await finish(one.taskId);
    const retry = await subsequent.submit(second);
    assert.equal(retry.status, 200);
    assert.equal((await subsequent.submit(second)).status, 409);
    full(await second.post('task', alternative));
    lastPublished.resolve();
    const last = await wait(ticket(subsequent.taskId).arrived.promise, 'new retry');
    assert.equal(last.data.chatId, subsequent.chatId);
    await Promise.all([workflow.body.taskId, receipt.taskId, peer.taskId, subsequent.taskId].map(finish));
    const frames = (await attached.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    assert.deepEqual(frames.filter(frame => frame.type === 'done').map(frame => frame.taskId), [receipt.taskId]);
    assert.equal(frames.some(frame => frame.type === 'error'), false);
    const replay = await second.post('task', request);
    assert.equal(replay.status, 200);
    assert.equal(replay.headers['x-task-replayed'], '1');
    assert.equal((replay.text.match(/"type":"done"/g) || []).length, 1);
    assert.equal((await queue.getCompletedCount()), 5);
    assert.equal((await queue.getFailedCount()), 0);
    assert.equal((await queue.getWaitingCount()), 0);
    const rows = await observations();
    const result = verify(rows);
    assert.deepEqual([...result.tasks.keys()].sort(), [...initialIds, subsequent.taskId].sort());
    assert.equal(result.peak.get(actor), 3);
    assert.equal(result.peak.get('other'), 1);
    for (const [taskId, { owner, conversation, job }] of result.tasks) {
      const saved = store.readTaskSnapshot(taskId);
      assert.deepEqual([saved.userId, saved.chatId, saved.jobId, saved.status], [owner, conversation, job, 'completed']);
    }
    // Negative controls poison observations only. Neither starts extra work.
    await sql.query('BEGIN');
    try {
      await sql.query(`INSERT INTO qa_capacity (phase, actor, chat, task, job)
        SELECT phase, actor, chat, task, job FROM qa_capacity WHERE phase='effect' LIMIT 1`);
      const duplicated = await observations();
      assert.throws(() => verify(duplicated), /duplicate or missing effect/);
    } finally { await sql.query('ROLLBACK'); }
    const excess = [...rows];
    excess.splice(rows.findIndex(r => r.phase === 'done'), 0,
      { phase: 'dispatch', actor, chat, task: 'counter-control', job: 'counter-control' });
    assert.throws(() => verify(excess), /per-owner capacity violation/);
    assert.deepEqual(await observations(), rows);
    t.diagnostic('2 API processes, 5 queued jobs, 5 deliveries and SQL effects, peaks 3 + 1, both negative controls detected');
  } finally {
    stopping = true;
    if (attached?.body && !attached.bodyUsed) await attached.body.cancel().catch(() => {});
    lastPublished.resolve();
    for (const held of tickets.values()) held.release.resolve();
    try {
      await worker?.close();
      await run;
    } finally {
      connection.disconnect();
      try { await Promise.all([first?.close(), second?.close()]); }
      finally {
        await port.closeAgentTaskQueue();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
  }
}

if (process.argv[2] === 'producer') {
  producer(process.argv.slice(3)).catch(() => process.exit(1));
} else {
  require('node:test')('shared per-user admission survives a producer crash after Redis accepts the job',
    { timeout: 90_000 }, cluster);
}
