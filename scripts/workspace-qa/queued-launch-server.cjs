'use strict';

// The app helper installs a synthetic session and isolates filesystem and
// provider dependencies for its entire process. Keep it out of Playwright's
// worker. Forward only the allowed operations over the parent's IPC channel.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const { agentClient, load } = require('./private-store.cjs');
const { prompt } = require('./pdf-source.cjs');
const taskPrompt = 'Explica qué es un círculo con un ejemplo de dos frases.';
const controlKey = 'chat-send-queued-earlier';
const queueKey = 'chat-send-queued-browser';

function scriptedTasks() {
  let calls = 0;
  async function respond(_client, args) {
    calls++;
    assert.ok(calls <= 2, 'unexpected third inference');
    assert.match(args.query, /^Explica qué es un círculo/);
    const step = { thought: 'Preparando un ejemplo.', actions: [] };
    args.onStepStart(step);
    args.onStepDone(step);
    return { finalAnswer: 'El círculo es una región del plano. Ejemplo ' + calls + ' de la guía.', stoppedReason: 'finalized', steps: [step] };
  }
  return { respond, get calls() { return calls; } };
}

async function openQueuedFixture(db, dir) {
  const { generateHttpApp } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp(() => {}, { traceDatabase: db, sharedArtifacts: path.join(dir, 'artifacts') });
  for (const name of ['chat', 'message', 'file', 'agentStep']) h.prisma[name] = db[name];
  h.prisma.$transaction = db.$transaction.bind(db);
  return h;
}

async function serve(socket, dir) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.cwd(), dir);
  assert.equal(path.dirname(dir), socket);
  assert.match(path.basename(dir), /^queued-editor-[a-zA-Z0-9]{6}$/);
  const db = agentClient(socket);
  await db.$connect();
  const h = await openQueuedFixture(db, dir);
  let submitted = false;
  const model = scriptedTasks();
  const tasks = [];
  async function handle({ op, body }) {
    if (op === 'task') {
      assert.equal(submitted, false);
      assert.equal(body.chatId, 'chat-1');
      assert.equal(body.goal, taskPrompt);
      assert.equal(body.displayGoal, taskPrompt);
      assert.deepEqual(body.files, []);
      const index = tasks.length;
      assert.ok(index < 2);
      assert.equal(body.idempotencyKey, [controlKey, queueKey][index]);
      tasks.push(null);
      const { withTaskEnv } = load('./tests/helpers/agent-retry-runner.cjs');
      return withTaskEnv('queue-browser', model.respond, async () => {
        const response = await h.post('/api/agent/task', body);
        assert.equal(response.status, 200);
        const frames = (await response.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
        const taskId = frames.find(row => row.type === 'meta')?.taskId;
        const done = frames.find(row => row.type === 'done');
        assert.equal(done?.stoppedReason, 'finalized');
        assert.ok(done.dbMessageId);
        assert.match(taskId, /^[a-f0-9-]{36}$/);
        assert.equal(model.calls, index + 1);
        tasks[index] = taskId;
        return { taskId, messageId: done.dbMessageId };
      }, process.env.AGENT_TASK_STORE_DIR);
    }
    if (op === 'launch' || op === 'events') {
      let route;
      if (op === 'launch') {
        assert.equal(body.kind, 'task');
        assert.equal(body.chatId, 'chat-1');
        for (const digest of [body.keyHash, body.requestHash]) assert.match(digest, /^[0-9a-f]{64}$/);
        route = '/api/agent/task-launch?' + new URLSearchParams(body);
      } else {
        assert.equal(body, tasks[1]);
        route = '/api/agent/task/' + body + '/events?after=0';
      }
      const response = await h.api(route);
      assert.match(response.headers.get('cache-control'), /no-store/);
      return { status: response.status, json: await response.json() };
    }
    if (op === 'edit') {
      assert.equal(submitted, false);
      assert.equal(tasks.length, 0);
      submitted = true;
      assert.equal(body.chatId, 'chat-1');
      assert.equal(body.prompt, prompt);
      assert.deepEqual(body.fileIds, ['pdf-owner']);
      const response = await h.post('/api/ai/document-edit', body);
      assert.equal(response.status, 200);
      const frames = (await response.text()).split('\n').filter(line => line.startsWith('data: {'));
      const result = JSON.parse(frames.at(-1).slice(6));
      assert.equal(result.type, 'done');
      assert.equal(result.ok, true, result.code);
      assert.equal(result.files.length, 1);
      return result;
    }
    if (op === 'stats') return { ...h.counts, generations: h.generations.length, unexpected: h.unexpected, tasks: model.calls };
    if (op === 'end') { await h.close(); await db.$disconnect(); return; }
    if (op === 'download') {
      assert.match(body, /^\/api\/agent\/artifact\/[a-f0-9]{16}(?:\?name=[^#\s]*)?$/);
      const response = await h.api(body);
      assert.equal(response.status, 200);
      return Buffer.from(await response.arrayBuffer()).toString('base64');
    }
    const route = new Map([
      ['history', '/api/chats/chat-1'],
      ['pending', '/api/chats/chat-1/pending-stream'],
      ['receipt', '/api/chats/chat-1/document-edit/receipt'],
    ]).get(op);
    assert.ok(route);
    const response = await h.api(route, op === 'receipt' ? { headers: { 'Idempotency-Key': body } } : {});
    return { status: response.status, json: await response.json() };
  }
  process.on('message', async message => {
    try {
      const result = await handle(message);
      process.send({ id: message.id, result }, () => { if (message.op === 'end') process.exit(0); });
    } catch (error) { process.send({ id: message.id, failure: error.message }); }
  });
  process.send({ id: 0, ready: true });
}

async function startQueuedEditor(t, socket) {
  const dir = fs.mkdtempSync(path.join(socket, 'queued-editor-'));
  const child = fork(__filename, [socket, dir], {
    execArgv: ['--require', path.join(__dirname, 'loopback.cjs')], cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NODE_ENV: 'test', LANG: 'C.UTF-8', TZ: 'UTC',
      ...(process.env.SIRA_QA_PRISMA_DIR ? { SIRA_QA_PRISMA_DIR: process.env.SIRA_QA_PRISMA_DIR } : {}),
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  let id = 0;
  const pending = new Map();
  const exit = once(child, 'exit');
  child.once('exit', code => {
    for (const call of pending.values()) call.reject(Error('Isolated fixture exited ' + code));
    pending.clear();
  });
  child.on('message', message => {
    const call = pending.get(message.id);
    if (!call) return;
    if (message.failure) call.reject(Error(message.failure));
    else call.resolve(message.result);
  });
  function ask(op, body) {
    const seq = id++;
    const reply = Promise.withResolvers();
    const timer = setTimeout(() => reply.reject(Error('Timed out waiting for ' + op)), 35_000);
    pending.set(seq, reply);
    if (seq) child.send({ id: seq, op, body });
    return reply.promise.finally(() => { clearTimeout(timer); pending.delete(seq); });
  }
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { await ask('end'); } catch { child.kill(); }
      await exit;
    }
  });
  await ask('ready');
  return ask;
}

if (require.main === module && process.send) {
  serve(...process.argv.slice(2)).catch(error => process.send({ id: 0, failure: error.message }, () => process.exit(1)));
}
module.exports = { openQueuedFixture, startQueuedEditor, scriptedTasks, taskPrompt, controlKey, queueKey };
