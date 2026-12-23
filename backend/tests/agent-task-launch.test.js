'use strict';

// Real Express route, disk task store, SSE transport and replay. The
// identity, billing, database, provider and worker are synthetic.
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { createLaunchFixture } = require('./helpers/agent-launch.cjs');
const { app, store, close, executions, control, root } = createLaunchFixture();
after(close);
beforeEach(() => { executions.length = 0; control.blocked = false; control.deleted = false; control.unavailable = false; control.enqueue = null; });

function body(overrides = {}) {
  return { goal: 'Analiza los cuadros adjuntos', files: ['file-demo'], chatId: 'alice-1',
    permission: 'default', idempotencyKey: 'chat-send-01', ...overrides };
}
function post(options, userId = 'alice') {
  return request(app).post('/api/agent/task').set('x-test-actor', userId)
    .send(body(options)).timeout({ deadline: 8000 });
}
function frames(res) {
  return res.text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
}

test('parallel POSTs and a later retry run the worker once and replay the same task through SSE', async () => {
  const responses = await Promise.all(Array.from({ length: 5 }, () => post({})));
  for (const res of responses) assert.equal(res.status, 200, res.text.slice(0, 180));
  const retry = await post({});
  assert.equal(retry.status, 200);
  assert.equal(executions.length, 1);
  for (const res of [...responses, retry]) {
    const data = frames(res);
    assert.deepEqual([...new Set(data.map(e => e.taskId).filter(Boolean))], executions);
    assert.equal(data.filter(e => e.type === 'done').length, 1);
    assert.ok(data.some(e => e.type === 'final_text' && e.markdown === 'Tarea ficticia completada.'));
  }
});

const launch = require('../src/services/agents/task-launch');
const { computeBodyHash } = require('../src/middleware/idempotency');
const exec = require('node:util').promisify(require('node:child_process').execFile);

test('four independent processes share one receipt and can only replay it on restart', async () => {
  const modulePath = require.resolve('../src/services/agents/task-launch');
  const payload = body({ idempotencyKey: 'process-key' });
  const id = launch.requestIdentity({ userId: 'alice', kind: 'task', body: payload });
  const submit = async () => {
    const script = 'const m = require(process.argv[1]); process.stdout.write(JSON.stringify(m.claim(process.argv[2], JSON.parse(process.argv[3]))));';
    const { stdout } = await exec(process.execPath, ['-e', script, modulePath, root, JSON.stringify(id)],
      { env: { NODE_ENV: 'test' }, timeout: 7000 });
    return JSON.parse(stdout);
  };
  const claims = await Promise.all(Array.from({ length: 4 }, submit));
  assert.equal(claims.filter(item => item.outcome === 'claimed').length, 1);
  assert.equal(claims.filter(item => item.outcome === 'replay').length, 3);
  assert.equal(new Set(claims.map(item => item.taskId)).size, 1);
  assert.equal((await submit()).taskId, claims[0].taskId);
  const filename = path.join(root, '.launches', id.scope, claims[0].taskId + '.receipt');
  const stored = fs.readFileSync(filename, 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ['createdAt', 'requestHash']);
  assert.doesNotMatch(stored, /alice|adjuntos|process-key|file-demo/);
});

function lookup({ idempotencyKey, ...payload }, actor = 'alice', overrides = {}) {
  return request(app).get('/api/agent/task-launch').set('x-test-actor', actor).query({
    kind: 'task', chatId: payload.chatId, keyHash: computeBodyHash(idempotencyKey), requestHash: computeBodyHash(payload),
    ...overrides,
  });
}

test('recovery validates the request, current chat ownership and exact snapshot before exposing the id', async () => {
  const payload = body({ idempotencyKey: 'lookup-01' });
  assert.equal((await lookup(payload)).status, 404);
  assert.equal((await post(payload)).status, 200);
  const recovered = await lookup(payload);
  assert.equal(recovered.status, 200);
  assert.deepEqual(recovered.body, { ok: true, taskId: executions[0] });
  assert.match(recovered.headers['cache-control'], /no-store/);
  assert.equal((await lookup(payload, 'alice', { kind: 'document-cycle' })).status, 404);
  assert.equal((await lookup(payload, 'bob')).status, 404);
  assert.equal((await lookup(payload, 'alice', { chatId: 'alice-2' })).status, 404);
  assert.equal((await lookup({ ...payload, goal: 'Otro pedido' })).status, 409);
  assert.equal((await lookup(payload, 'alice', { keyHash: 'bad' })).status, 400);
  control.blocked = true;
  assert.equal((await lookup(payload)).status, 404);
  assert.equal((await post(payload)).status, 404);
  control.blocked = false;
  const previous = store.getTaskSnapshotForUser(executions[0], 'alice');
  store.writeTaskSnapshot({ ...previous, chatId: 'alice-2' });
  const changed = await lookup(payload);
  assert.notEqual(changed.status, 200);
  assert.equal(changed.body.taskId, undefined);
  assert.equal(executions.length, 1);
});

test('a launch key is bound to the full request, actor and chat while equal keys in other chats are independent', async () => {
  const idempotencyKey = 'scope-02';
  const payload = body({ idempotencyKey });
  assert.equal((await post(payload)).status, 200);
  for (const update of [
    { goal: 'Nueva orden' }, { files: ['file-b'] }, { model: 'different' },
    { permission: 'full' }, { skills: ['tables'] }, { lastArtifactId: 'another' },
  ]) {
    const res = await post({ ...payload, ...update });
    assert.equal(res.status, 409, JSON.stringify(update));
    assert.equal(res.body.error, 'task_request_changed');
    assert.equal(res.body.taskId, undefined);
  }
  assert.equal((await post({ ...payload, permission: 'read' })).status, 403);
  const reversed = Object.fromEntries(Object.entries(payload).reverse());
  assert.equal((await request(app).post('/api/agent/task').send(reversed)).headers['x-task-replayed'], '1');
  assert.equal((await post({ ...payload, chatId: 'alice-2' })).status, 200);
  assert.equal((await post({ ...payload, chatId: 'bob-1' }, 'bob')).status, 200);
  assert.equal((await post(payload, 'bob')).status, 404);
  assert.equal(executions.length, 3);
  assert.equal(new Set(executions).size, 3);
});

test('bad keys, header conflicts, missing scope and corrupt receipts never launch a worker', async () => {
  for (const idempotencyKey of [null, [], {}, '', ' ', 'a b', 'x'.repeat(201)]) {
    assert.equal((await post({ idempotencyKey })).status, 400);
  }
  assert.equal((await post({ idempotencyKey: 'proper' }).set('Idempotency-Key', 'different')).status, 400);
  assert.equal((await post({ idempotencyKey: 'proper', chatId: '' })).status, 400);
  const payload = body({ idempotencyKey: 'corrupt' });
  const id = launch.requestIdentity({ userId: 'alice', body: payload, kind: 'task' });
  const { taskId } = launch.claim(root, id);
  fs.writeFileSync(path.join(root, '.launches', id.scope, taskId + '.receipt'), '{');
  assert.equal((await post(payload)).status, 503);
  assert.equal((await lookup(payload)).status, 503);
  assert.deepEqual(executions, []);
});

test('a reservation can be pending, but its absence from storage is never a command to run the task', async () => {
  const payload = body({ idempotencyKey: 'lost-task' });
  const id = launch.requestIdentity({ userId: 'alice', body: payload, kind: 'task' });
  const { taskId } = launch.claim(root, id);
  assert.equal((await lookup(payload)).status, 202);
  const file = path.join(root, '.launches', id.scope, taskId + '.receipt');
  const old = Date.now() - 120000;
  fs.writeFileSync(file, JSON.stringify({ requestHash: id.requestHash, createdAt: old }));
  assert.equal((await lookup(payload)).status, 410);
  assert.equal((await post(payload)).status, 410);
  launch.prune(root);
  assert.ok(fs.existsSync(file));
  launch.prune(root, Date.now() + 25 * 3600000);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(executions, []);
});

test('a request without a key remains independent, and a header can be used in place of the body key', async () => {
  const legacy = body({ idempotencyKey: undefined });
  for (let i = 0; i < 2; i++) assert.equal((await post(legacy)).status, 200);
  assert.equal((await post(legacy).set('Idempotency-Key', 'header-03')).status, 200);
  assert.equal((await post({ idempotencyKey: 'header-03' })).headers['x-task-replayed'], '1');
  assert.equal(executions.length, 3);
  assert.equal(new Set(executions).size, 3);
});

test('a professional cycle runs only once and uses a separate scope from a task with the same key', async () => {
  const payload = { chatId: 'alice-1', topic: 'Sistemas de transporte urbano', code: 'movilidad', idempotencyKey: 'cycle-01' };
  const cycle = () => request(app).post('/api/agent/document-cycle').send(payload).timeout({ deadline: 6000 });
  assert.equal((await cycle()).status, 200);
  assert.equal((await cycle()).headers['x-task-replayed'], '1');
  assert.equal((await post({ idempotencyKey: payload.idempotencyKey })).status, 200);
  assert.equal(new Set(executions).size, 2);
});

for (const result of ['lost acknowledgement', 'late acknowledgement']) {
  test('a queue with a ' + result + ' never triggers a second local run or overwrites an earlier result', async () => {
    const queued = [];
    control.enqueue = async (payload, opts) => {
      const { taskId, chatId, user } = payload;
      queued.push({ taskId, opts });
      const task = { taskId, chatId, userId: user.id, status: 'running' };
      const state = { finalText: 'Terminó en cola.' };
      store.writeTaskSnapshot(task);
      store.appendTaskEvent(task, { type: 'final_text', taskId, markdown: state.finalText }, state);
      store.appendTaskEvent(task, { type: 'done', taskId, stoppedReason: 'final' }, { ...state, done: true });
      if (result.startsWith('lost')) throw Object.assign(new Error('response lost'), { code: 'agent_task_enqueue_timeout' });
      return { id: taskId };
    };
    const payload = { idempotencyKey: result.startsWith('lost') ? 'queue-lost' : 'queue-late' };
    const res = await post(payload);
    assert.equal(res.status, 200);
    assert.deepEqual(executions, []);
    assert.equal(queued.length, 1);
    assert.ok(frames(res).some(f => f.markdown === 'Terminó en cola.'));
    assert.equal(frames(res).filter(f => f.type === 'done').length, 1);
    const again = await post(payload);
    assert.equal(again.headers['x-task-replayed'], '1');
    assert.equal(queued.length, 1);
    assert.equal(store.getTaskSnapshotForUser(queued[0].taskId, 'alice').status, 'completed');
    assert.equal(queued[0].opts.requireConfirmation, true);
  });
}

test('review, events, lookup and launch require a live chat and never emit stale data on lookup failure', async () => {
  const payload = body({ idempotencyKey: 'protected-lookup-013' });
  assert.equal((await post(payload)).status, 200);
  const task = executions[0];
  const reads = () => ['', '/events?after=0'].map(suffix =>
    request(app).get('/api/agent/task/' + task + suffix).set('x-test-actor', 'alice'));
  for (const response of await Promise.all(reads())) {
    assert.equal(response.status, 200);
    assert.equal(response.body.taskId, task);
    assert.match(response.headers['cache-control'], /no-store/);
  }
  for (const [field, status] of [['deleted', 404], ['blocked', 404], ['unavailable', 503]]) {
    control[field] = true;
    const denied = await Promise.all([...reads(), lookup(payload), post(payload)]);
    for (const r of denied) {
      assert.equal(r.status, status, field);
      assert.equal(r.body.taskId, undefined);
      assert.equal(r.body.events, undefined);
      assert.equal(r.body.streamState, undefined);
      assert.ok(!r.text.includes(task) && !r.text.includes('Synthetic store'));
    }
    control[field] = false;
  }
  assert.equal(executions.length, 1);
});
