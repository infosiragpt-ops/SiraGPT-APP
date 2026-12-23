'use strict';

// One private SQL cluster and the real generate + history routers. The
// provider, authenticated sessions and usage sink are local fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { backend, load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

const root = path.dirname(backend);
const outcomes = ['completed', 'completed', 'failed', 'interrupted'];

async function runClient(port, body, directory) {
  const child = spawn(process.execPath, [
    'node_modules/vitest/vitest.mjs', 'run', '--config', 'scripts/workspace-qa/composer-turn-vitest.mjs', '--maxWorkers=1',
  ], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit'], timeout: 65_000,
    env: {
      PATH: process.env.PATH, HOME: directory, TMPDIR: directory, LANG: 'C.UTF-8', TZ: 'UTC', NODE_ENV: 'test',
      NODE_OPTIONS: '--require ' + JSON.stringify(path.join(__dirname, 'loopback.cjs')),
      SIRA_QA_COMPOSER_ORIGIN: 'http://127.0.0.1:' + port, SIRA_QA_COMPOSER_BODY: JSON.stringify(body),
    },
  });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, 'Composer API client failed');
}

async function inspectTerminal(response) {
  const text = await response.text();
  const events = text.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  return {
    status: response.status, done: text.split('[DONE]').length - 1,
    failure: events.some(e => e.type === 'error'),
    agent: events.find(e => e.type === 'agent_done'),
    stop: events.find(e => e.type === 'turn_stopped'),
  };
}

async function assertIsolation(h) {
  // Separate task messages may contain the same prompt but carry taskId,
  // not the composer's idempotency key. They belong to another conversation.
  const { ensureTaskMessages } = load('./src/services/agents/task-message-store');
  const { prompt } = load('./tests/helpers/coding-http-app');
  const task = { userId: 'owner', chatId: 'other-chat', taskId: 'background-fixture', displayGoal: prompt, fileIds: [] };
  await ensureTaskMessages(h.prisma, task, { files: [], content: 'En curso' });
  const other = await h.api('/api/chats/other-chat');
  assert.equal(other.status, 200);
  const { chat } = await other.json();
  assert.equal(chat.userId, task.userId);
  assert.equal(chat.id, task.chatId);
  assert.deepEqual(chat.messages.map(row => row.metadata.source), ['agent-task-user', 'agent-task']);
  assert.ok(chat.messages.every(row => row.metadata.taskId === task.taskId && !row.metadata.idempotencyKey));
  assert.equal((await h.api('/api/chats/peer-chat')).status, 404);
  const peer = load('./tests/http-test-utils').installAuthSessionMock({ id: 'other' });
  try {
    const headers = { authorization: peer.authHeader };
    assert.equal((await h.api('/api/chats/chat-1', { headers })).status, 404);
    assert.equal((await h.api('/api/chats/peer-chat', { headers })).status, 200);
  } finally { peer.restore(); }
}

test('lost composer ACK reads only its own persisted turn after an actual project write', { timeout: 95_000 }, async t => {
  const pg = await postgres(t);
  const { db, sql, pgSocket } = await pg(t, 'agent_shared');
  await seedConversation(sql);
  const directory = fs.mkdtempSync(path.join(pgSocket, 'composer-'));
  const { codingHttpApp, codingBody, initial, update, prompt } = load('./tests/helpers/coding-http-app');
  const h = await codingHttpApp(() => {}, 'chat-1', db);
  for (const name of ['message', 'chat', 'agentStep']) h.prisma[name] = db[name];
  h.prisma.$transaction = db.$transaction.bind(db);
  const dispatched = new Map();
  const duplicates = [], failures = [], observed = [];
  const counts = async () => [
    await db.message.count({ where: { role: 'USER' } }),
    await db.message.count({ where: { role: 'ASSISTANT' } }),
  ];
  let active;

  async function dispatch(req, res) {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    const input = JSON.parse(Buffer.concat(bytes).toString());
    const key = input.idempotencyKey;
    if (dispatched.has(key)) {
      // The negative control must be an exact duplicate and may never
      // reach the generation endpoint, even if this assertion fails.
      assert.deepEqual(input, dispatched.get(key));
      duplicates.push(key);
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ blocked: 'duplicate_dispatch' }));
      return;
    }
    const index = dispatched.size;
    assert.ok(index < outcomes.length);
    assert.equal(key, 'chat-send-synthetic-' + index);
    assert.equal(input.prompt, prompt);
    assert.equal(input.chatId, 'chat-1');
    assert.equal(req.headers['last-event-id'], undefined);
    assert.equal(input.fromComposerQueue, undefined);
    dispatched.set(key, input);

    // Pause after the file has changed but before any messages are saved.
    // A missing history pair at this point cannot prove non-delivery.
    const entered = Promise.withResolvers();
    const turn = {
      index, key, outcome: outcomes[index], release: Promise.withResolvers(), reads: 0,
      initialCalls: h.calls.length,
    };
    active = turn;
    h.script.index = 0;
    fs.writeFileSync(h.file, initial);
    h.script.beforeCall = async name => {
      if (name !== 'project_exec') return;
      entered.resolve();
      await turn.release.promise;
      if (turn.outcome === 'failed') {
        throw Object.assign(new Error('Synthetic provider unavailable'), { status: 503, code: 'service_unavailable' });
      }
      if (turn.outcome === 'interrupted') {
        const stop = await h.post('/api/ai/stop-stream', {
          scope: 'chat', streamId: input.streamId, chatId: input.chatId, idempotencyKey: key,
        });
        turn.stopped = stop.status === 200 && (await stop.json()).stopped;
        throw Object.assign(new Error('Request aborted'), { name: 'AbortError' });
      }
    };
    turn.terminal = inspectTerminal(await h.generate(input));
    await Promise.race([entered.promise, turn.terminal.then(() => { throw Error('Missing fixture write'); })]);
    assert.equal(fs.readFileSync(h.file, 'utf8'), update);
    assert.equal(h.effects.filter(e => e.action === 'save').length, index + 1);
    assert.deepEqual(await counts(), [index, index]);
    // No response headers, cursor or token reach the client. The upstream
    // request keeps running, just like a proxy losing its downstream socket.
    res.destroy();
  }

  async function readHistory(res) {
    const turn = active;
    assert.ok(turn && ++turn.reads <= 2);
    const { index, key, outcome } = turn;
    if (turn.reads === 2) await turn.terminal;
    const response = await h.api('/api/chats/chat-1');
    assert.equal(response.status, 200);
    const text = await response.text();
    const { chat } = JSON.parse(text);
    assert.equal(chat.id, 'chat-1');
    assert.equal(chat.userId, 'owner');
    const pair = chat.messages.filter(row => row.metadata?.idempotencyKey === key);
    if (turn.reads === 1) {
      assert.equal(pair.length, 0);
      assert.deepEqual(await counts(), [index, index]);
      turn.release.resolve();
    } else {
      const terminal = await turn.terminal;
      assert.equal(terminal.status, 200);
      assert.equal(terminal.done, 1);
      // Success runs the whole script. The other two stop at the first
      // project_exec invocation, right after the single confirmed write.
      const expected = outcome === 'completed' ? h.script.steps : h.script.steps.slice(0, 4);
      assert.deepEqual(h.calls.slice(turn.initialCalls).map(row => row.name), expected.map(([name]) => name));
      assert.deepEqual(await counts(), [index + 1, index + 1]);
      assert.deepEqual(pair.map(row => row.role), ['USER', 'ASSISTANT']);
      assert.ok(pair.every(row => row.chatId === chat.id && row.metadata.streamId === 'stream-' + index &&
        typeof row.metadata.idempotencyRequestHash === 'string'));
      assert.equal(pair[0].metadata.idempotencyRequestHash, pair[1].metadata.idempotencyRequestHash);
      assert.equal(pair[0].content, prompt);
      assert.ok(pair[1].content.trim());
      assert.equal(pair[1].agentMetadata.status, outcome);
      if (outcome === 'interrupted') {
        assert.equal(turn.stopped, true);
        assert.equal(terminal.stop?.stoppedByUser, true);
        assert.ok(pair.every(row => row.metadata.stoppedByUser === true));
      } else {
        assert.equal(terminal.agent?.status, outcome);
        if (outcome === 'failed') {
          assert.equal(terminal.failure, false);
          assert.equal(terminal.agent.stoppedReason, 'model_error');
        }
      }
      observed.push(outcome);
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(text);
  }

  const proxy = http.createServer(async (req, res) => {
    try {
      assert.equal(req.socket.remoteAddress, '127.0.0.1');
      if (req.method === 'POST' && req.url === '/api/ai/generate') return await dispatch(req, res);
      assert.equal(req.method, 'GET');
      assert.equal(req.url, '/api/chats/chat-1');
      await readHistory(res);
    } catch (error) {
      failures.push(error);
      active?.release.resolve();
      res.writeHead(500);
      res.end('{}');
    }
  });
  try {
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    await runClient(proxy.address().port, codingBody('composer'), directory);
    assert.deepEqual(observed, outcomes);
    assert.deepEqual(duplicates, ['chat-send-synthetic-0']);
    assert.equal(dispatched.size, outcomes.length);
    const writes = h.effects.filter(e => e.action === 'save').length;
    assert.equal(writes, outcomes.length);
    assert.deepEqual(await counts(), [4, 4]);
    assert.deepEqual(h.unexpected, []);
    assert.deepEqual(h.failures, []);
    await assertIsolation(h);
    t.diagnostic(JSON.stringify({ outcomes: observed, writes, dispatches: dispatched.size, blocked: duplicates.length }));
  } finally {
    active?.release.resolve();
    proxy.closeAllConnections();
    await new Promise(resolve => proxy.close(resolve));
    try { await active?.terminal; } finally { await h.close(); }
    if (failures.length) throw new AggregateError(failures, 'Composer proxy assertion failed');
  }
});
