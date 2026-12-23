'use strict';

// One temporary PostgreSQL cluster, two independent JS clients. The first
// process never sees a single acknowledgement. Only projected pointers cross
// to the second process. Neither real authentication nor inference is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { backend, load, postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { prompt, seedPdf, assertMarked } = require('./pdf-source.cjs');
const { openQueuedFixture, scriptedTasks } = require('./queued-launch-server.cjs');

async function client(port, directory, phase) {
  const child = spawn(process.execPath, [
    'node_modules/vitest/vitest.mjs', 'run', '--config', 'scripts/workspace-qa/composer-turn-vitest.mjs', '--maxWorkers=1',
  ], {
    cwd: path.dirname(backend), stdio: ['ignore', 'inherit', 'inherit'], timeout: 65_000,
    env: {
      PATH: process.env.PATH, HOME: directory, TMPDIR: directory, LANG: 'C.UTF-8', TZ: 'UTC', NODE_ENV: 'test',
      NODE_OPTIONS: '--require ' + JSON.stringify(path.join(__dirname, 'loopback.cjs')),
      SIRA_QA_COMPOSER_ORIGIN: 'http://127.0.0.1:' + port, SIRA_QA_EDIT_PROMPT: prompt,
      SIRA_QA_QUEUED_LAUNCH: '1', SIRA_QA_QUEUE_PHASE: phase,
    },
  });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, 'Queue ' + phase + ' failed');
  return child.pid;
}

// The launch record and disk snapshot still exist throughout. Losing access
// to the real SQL chat must invalidate all four ways to recover a receipt.
async function checkScope(h, sql, dir, taskId) {
  const [pointer] = JSON.parse(fs.readFileSync(path.join(dir, 'receipts.json'), 'utf8'));
  const lookups = [
    ['/api/agent/task-launch?' + new URLSearchParams(pointer)],
    ['/api/agent/task/' + taskId],
    ['/api/agent/task/' + taskId + '/events?after=0'],
    ['/api/chats/chat-1/document-edit/receipt', { 'Idempotency-Key': 'chat-send-qa-2' }],
  ];
  async function inspect(status, session = {}) {
    for (const [route, headers] of lookups) {
      const response = await h.api(route, { headers: { ...session, ...headers } });
      assert.equal(response.status, status, route.split('?')[0]);
      assert.match(response.headers.get('cache-control'), /no-store/);
      const body = await response.json();
      if (status === 404) {
        for (const field of ['taskId', 'streamState', 'events', 'content', 'files']) assert.equal(body[field], undefined);
      } else assert.equal(body.taskId || body.chatId, headers ? 'chat-1' : taskId);
    }
  }
  const other = load('./tests/http-test-utils').installAuthSessionMock({ id: 'other' });
  try { await inspect(404, { authorization: other.authHeader }); }
  finally { other.restore(); }
  const move = async (owner, removed) => {
    const result = await sql.query('UPDATE chats SET "userId" = $1, "deletedAt" = $2 WHERE id = $3', [owner, removed, 'chat-1']);
    assert.equal(result.rowCount, 1);
  };
  try {
    await move('owner', new Date());
    await inspect(404);
    await move('other', null);
    await inspect(404);
  } finally { await move('owner', null); }
  await inspect(200);
}

test('reload confirms agent and PDF deliveries solely by their persisted receipts', { timeout: 155_000 }, async t => {
  const pg = await postgres(t);
  const { db, sql, pgSocket } = await pg(t, 'queued_launch');
  await seedConversation(sql);
  const dir = fs.mkdtempSync(path.join(pgSocket, 'launch-'));
  const { file, original } = await seedPdf(sql, dir);
  const { withTaskEnv } = load('./tests/helpers/agent-retry-runner.cjs');
  const h = await openQueuedFixture(db, dir);

  const model = scriptedTasks();

  const failures = [], keys = new Set(), reads = [], ids = [];
  const snapshot = async () => (await sql.query(
    'SELECT id, role, "chatId", content, metadata, files, xmin::text AS revision FROM messages ORDER BY timestamp, role'
  )).rows;
  let reviewing = false;
  let delivered;
  const proxy = http.createServer(async (req, res) => {
    try {
      assert.equal(req.socket.remoteAddress, '127.0.0.1');
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      if (req.method === 'POST') {
        assert.equal(reviewing, false, 'the fresh process may only read');
        const index = keys.size;
        assert.ok(index < 3);
        assert.equal(path, index < 2 ? '/api/agent/task' : '/api/ai/document-edit');
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const data = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(data.idempotencyKey, 'chat-send-qa-' + index);
        assert.equal(data.chatId, 'chat-1');
        assert.equal(data.onLaunchReceipt, undefined);
        keys.add(data.idempotencyKey);
        const response = await h.post(path, data);
        assert.equal(response.status, 200);
        const events = (await response.text()).split('\n').filter(s => s.startsWith('data: {')).map(s => JSON.parse(s.slice(6)));
        const done = events.find(row => row.type === 'done');
        assert.ok(done, 'missing terminal frame');
        if (index < 2) {
          assert.equal(done.stoppedReason, 'finalized');
          assert.ok(done.dbMessageId);
          ids.push(done.dbMessageId);
        } else {
          assert.equal(done.ok, true, done.code);
          assert.equal(done.files.length, 1);
          delivered = done.files[0].downloadUrl;
          ids.push(done.assistantMessageId);
        }
        // The real upstream operation has finished; downstream never sees
        // response headers, taskId, stream frames, or the delivered artifact.
        res.destroy();
        return;
      }
      assert.equal(reviewing, true);
      assert.equal(req.method, 'GET');
      assert.ok(path === '/api/agent/task-launch' || /^\/api\/agent\/task\/[a-f0-9-]{36}\/events$/.test(path) ||
        path === '/api/chats/chat-1' || path === '/api/chats/chat-1/document-edit/receipt');
      const key = req.headers['idempotency-key'];
      const response = await h.api(req.url, key ? { headers: { 'Idempotency-Key': key } } : {});
      reads.push([path, response.status]);
      res.writeHead(response.status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(await response.text());
    } catch (error) {
      failures.push(error);
      res.writeHead(500);
      res.end('{}');
    }
  });

  try {
    await withTaskEnv('queued-launch', model.respond, async () => {
      proxy.listen(0, '127.0.0.1');
      await once(proxy, 'listening');
      const port = proxy.address().port;
      const sender = await client(port, dir, 'dispatch');
      reviewing = true;
      assert.equal(reads.length, 0);
      assert.equal(keys.size, 3);
      assert.equal(model.calls, 2);
      assert.equal(h.counts.engine, 1);
      const before = await snapshot();
      assert.deepEqual(before.map(row => row.role), ['USER', 'ASSISTANT', 'USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
      assert.deepEqual(before.filter(row => row.role === 'ASSISTANT').map(row => row.id), ids);
      assert.equal(new Set(ids).size, 3);
      assert.equal(before[0].content, before[2].content);
      assert.notEqual(before[0].metadata.taskId, before[2].metadata.taskId);
      for (const row of before.slice(0, 4)) assert.equal(row.metadata.idempotencyKey, undefined);
      assert.equal(before[5].metadata.documentResult.ok, true);
      const counts = { ...h.counts };
      assert.notEqual(await client(port, dir, 'review'), sender);
      await checkScope(h, sql, dir, before[0].metadata.taskId);
      assert.deepEqual(await snapshot(), before, 'even row versions must remain unchanged');
      assert.deepEqual(h.counts, counts);
      assert.equal(model.calls, 2);
      assert.deepEqual(reads.slice(0, 8).map(row => row[1]), Array(8).fill(200));
      assert.deepEqual(reads.slice(8).map(row => row[1]), [409, 404, 200, 404, 200, 200]);
      assert.match(delivered, /^\/api\/agent\/artifact\/[a-f0-9]{16}(?:\?name=.*)?$/);
      const download = await h.api(delivered);
      assert.equal(download.status, 200);
      await assertMarked(Buffer.from(await download.arrayBuffer()));
      assert.deepEqual(fs.readFileSync(file), original);
      assert.deepEqual(h.unexpected, []);
      assert.equal(h.generations.length, 0);
      t.diagnostic(JSON.stringify({ dispatches: keys.size, agentRuns: model.calls, edits: h.counts.engine,
        clientLookups: reads.length, scopeLookups: 16, savedMessages: before.length, distinctReplies: ids.length }));
    }, process.env.AGENT_TASK_STORE_DIR);
  } finally {
    proxy.closeAllConnections();
    await new Promise(resolve => proxy.close(resolve));
    await h.close();
    if (failures.length) throw new AggregateError(failures, 'Queue proxy assertion failed');
  }
});
