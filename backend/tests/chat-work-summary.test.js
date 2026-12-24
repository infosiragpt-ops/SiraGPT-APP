'use strict';

const assert = require('node:assert/strict');
const { beforeEach, afterEach, test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const prisma = require('../src/config/database');
const tasks = require('../src/services/agents/task-store');
const streams = require('../src/services/stream-cache');
const { buildRouteTestApp, installAuthSessionMock, reloadModule } = require('./http-test-utils');

const userId = 'work-owner';
const original = prisma.chat.findMany;
const beforeStore = process.env.AGENT_TASK_STORE_DIR;
let store, auth, app, calls, chats;
function thread(id, patch = {}) {
  return { id, userId, deletedAt: null, projectId: null, isArchived: false, runs: [], messages: [], ...patch };
}
const probe = (ids = 'c1,c2,c3') => request(app).get('/chats/work/summary').query({ ids }).set('Authorization', auth.authHeader);
const record = (taskId, chatId, status, extras) => tasks.writeTaskSnapshot({
  taskId, userId, chatId, status, displayGoal: 'private draft', ...extras,
});

beforeEach(async () => {
  store = fs.mkdtempSync(path.join(os.tmpdir(), 'sira-work-summary-'));
  process.env.AGENT_TASK_STORE_DIR = store;
  auth = installAuthSessionMock({ id: userId });
  calls = [];
  chats = [thread('c1'), thread('c2'), thread('c3')];
  prisma.chat.findMany = async args => { calls.push(args); return chats };
  app = buildRouteTestApp('/chats', reloadModule('../src/routes/chats'));
  await streams._reset();
});
afterEach(async () => {
  auth.restore();
  prisma.chat.findMany = original;
  await streams._reset();
  if (beforeStore === undefined) delete process.env.AGENT_TASK_STORE_DIR;
  else process.env.AGENT_TASK_STORE_DIR = beforeStore;
  fs.rmSync(store, { force: true, recursive: true });
});

test('one private read reports the current phase for each visible chat, never its contents or identifiers of tasks', async () => {
  const at = Date.now();
  record('internal-id', 'c1', 'verifying', { updatedAt: new Date(at).toISOString() });
  const live = await streams.start(userId, 'c2', { title: 'private label' });
  live.append('private fragment');
  chats[2].runs = [{ status: 'pending', userId, updatedAt: new Date(at) }];
  const result = await probe();
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'private, no-store');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].where, { id: { in: ['c1', 'c2', 'c3'] }, userId, deletedAt: null, isArchived: false, projectId: null });
  assert.equal(calls[0].select.title, undefined);
  assert.equal(calls[0].select.messages.select.content, undefined);
  assert.equal(calls[0].select.runs.select.inputPayload, undefined);
  assert.deepEqual(result.body.items.map(({ chatId, kind, phase }) => [chatId, kind, phase]), [
    ['c1', 'agent', 'verifying'], ['c2', 'response', 'running'], ['c3', 'response', 'queued'],
  ]);
  for (const item of result.body.items) {
    assert.deepEqual(Object.keys(item).sort(), ['chatId', 'kind', 'phase', 'updatedAt']);
    assert.ok(Number.isSafeInteger(item.updatedAt));
  }
  assert.doesNotMatch(result.text, /private|internal-id|work-owner/);
  assert.equal((await streams.resume(userId, 'c2')).content, 'private fragment');
  assert.equal(tasks.readTaskSnapshot('internal-id').status, 'verifying');
});

test('deletion, archive, project, ownership, stale index and cross-account streams cannot activate another conversation', async () => {
  chats = [
    thread('c1', { userId: 'away' }), thread('c2', { deletedAt: new Date() }),
    thread('c3', { isArchived: true }), thread('c4', { projectId: 'scoped' }), thread('c5'),
    thread('c6', { runs: [{ userId: 'away', status: 'running', updatedAt: new Date() }] }), thread('unrequested'),
  ];
  for (const c of chats) record('task-' + c.id, c.id, 'executing', { userId: c.id === 'c6' ? 'away' : userId });
  const before = tasks.readTaskSnapshot('task-c5');
  fs.writeFileSync(path.join(store, 'task-c5.json'), JSON.stringify({ ...before, chatId: 'elsewhere' }));
  const list = fs.readFileSync(path.join(store, '_index.json'));
  await streams.start('away', 'c6');
  const result = await probe('c6,c5,c4,c3,c2,c1');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.items, []);
  assert.deepEqual(fs.readFileSync(path.join(store, '_index.json')), list);
  assert.equal((await streams.resume('away', 'c6')).status, 'streaming');
});

test('one row per chat, live beats stale, elapsed time alone never claims completion or starts a retry', async () => {
  const old = new Date(Date.now() - 50 * 60_000);
  record('a', 'c1', 'planning', { updatedAt: old.toISOString() });
  record('b', 'c2', 'queued', { updatedAt: old.toISOString() });
  const c1 = await streams.start(userId, 'c1');
  const c3 = await streams.start(userId, 'c3');
  c3.complete('done');
  const first = await probe();
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.items.map(row => row.phase), ['running', 'stale']);
  c1.complete('ready');
  record('b', 'c2', 'completed');
  const second = await probe();
  assert.deepEqual(second.body.items.map(row => row.phase), ['stale']);
  assert.equal(tasks.readTaskSnapshot('a').status, 'planning');
});

test('a newer stale index record cannot hide a verified running task in the same conversation', async () => {
  const time = Date.now();
  record('visible', 'c1', 'running', { updatedAt: new Date(time - 9_000).toISOString() });
  for (const [i, patch] of [{ status: 'completed' }, { userId: 'other' }, { chatId: 'c2' }].entries()) {
    const id = 'outdated-' + i;
    record(id, 'c1', 'verifying', { updatedAt: new Date(time - 1_000 * i).toISOString() });
    // Reproduce a write completed before the compact index catches up.
    const current = tasks.readTaskSnapshot(id);
    fs.writeFileSync(path.join(store, id + '.json'), JSON.stringify({ ...current, ...patch }));
  }
  const response = await probe();
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items.map(({ chatId, phase }) => [chatId, phase]), [['c1', 'running']]);
  assert.deepEqual(tasks.listActiveTasksForChat('c1', userId, { limit: 1 }).map(row => row.taskId), ['visible']);
  assert.equal(tasks.getLatestTaskForChat('c1', userId).status, 'completed');
  const latest = 'newer';
  record(latest, 'c1', 'queued', { updatedAt: new Date(time + 1_000).toISOString() });
  assert.deepEqual(tasks.listActiveTasksForChat('c1', userId, { limit: 1 }).map(row => row.taskId), [latest]);
  assert.deepEqual(tasks.listActiveTasksForChat('c1', userId, { limit: 2 }).map(row => row.taskId), [latest, 'visible']);
});

test('reject duplicate or oversized lists before querying, and report service failure without private details', async () => {
  for (const ids of ['', 'c1,c1', 'c1,,c2', 'bad id', 'a'.repeat(129), Array.from({ length: 41 }, (_, i) => 'c' + i).join(',')]) {
    assert.equal((await probe(ids)).status, 400);
  }
  assert.equal(calls.length, 0);
  prisma.chat.findMany = async () => { throw new Error('private details') };
  const response = await probe();
  assert.equal(response.status, 503);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.deepEqual(response.body, { error: 'WORK_SUMMARY_UNAVAILABLE' });
});

test('a handover between task producers keeps each owned phase in the read-only work summary', async t => {
  const rename = fs.renameSync;
  let crossed = false;
  const held = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === tasks.indexPath()) {
      held.mock.restore();
      record('second', 'c2', 'queued');
      record('third', 'c3', 'running', { userId: 'other-owner' });
      crossed = true;
    }
    return rename(from, to);
  });
  record('first', 'c1', 'running');
  assert.equal(crossed, true);
  const response = await probe();
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items.map(({ chatId, phase }) => [chatId, phase]), [
    ['c1', 'running'], ['c2', 'queued'],
  ]);
  assert.doesNotMatch(response.text, /private draft|other-owner|first|second|third/);
  record('second', 'c2', 'cancelled');
  assert.deepEqual((await probe()).body.items.map(item => item.chatId), ['c1']);
  assert.equal(tasks.getLatestTaskForChat('c2', userId).status, 'cancelled');
  assert.equal(tasks.getLatestTaskForChat('c3', 'other-owner').status, 'running');
});

test('an unavailable index or chat snapshot reports unavailable instead of an empty work list', async t => {
  record('work', 'c1', 'running');
  const read = fs.readFileSync;
  for (const pathToFail of [tasks.indexPath(), tasks.snapshotPathFor('work')]) {
    const fault = t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === pathToFail) throw Object.assign(new Error('synthetic unavailable file'), { code: 'EIO' });
      return read(file, ...args);
    });
    const failed = await probe();
    fault.mock.restore();
    assert.equal(failed.status, 503);
    assert.deepEqual(failed.body, { error: 'WORK_SUMMARY_UNAVAILABLE' });
    assert.deepEqual((await probe()).body.items.map(row => row.chatId), ['c1']);
  }
});
