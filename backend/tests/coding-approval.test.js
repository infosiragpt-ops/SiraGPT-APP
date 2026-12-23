'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const permissions = require('../src/services/agent-harness/permission-manager');
const snapshot = { before: 'before-123', after: 'after-456' };
const owner = 'owner';
const chatId = 'chat-1';

async function proposal(t, load, extras = {}) {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const { promise, resolve } = Promise.withResolvers();
  const result = permissions.requestPermission({ userId: owner, chatId, toolName: 'project_write',
    requireFreshApproval: true, projectReview: load, onRequest: resolve, signal: controller.signal, ...extras });
  const event = await promise;
  assert.equal(event.allowChatScope, false);
  assert.ok(!JSON.stringify(event).includes(snapshot.after));
  const scope = { permissionId: event.permissionId, userId: owner, chatId };
  return { result, controller,
    read: fields => permissions.readProjectReview({ ...scope, ...fields }),
    reply: (decision, fields) => permissions.resolvePermission({ ...scope, decision, ...fields }) };
}

test('only the owner in the initiating chat can load and answer one live code review', async t => {
  let runs = 0;
  const s = await proposal(t, () => { runs++; return snapshot; });
  assert.equal(s.reply('allow').status, 409);
  for (const fields of [{ chatId: 'other' }, { userId: 'other' }, { userId: '' }, { permissionId: 'missing' }]) {
    assert.equal(await s.read(fields), null);
  }
  assert.equal(runs, 0);
  assert.deepEqual(await Promise.all([s.read(), s.read()]), [snapshot, snapshot]);
  assert.equal(runs, 1);
  assert.equal(s.reply('allow', { userId: 'other' }).status, 403);
  assert.equal(s.reply('always_allow_in_chat').scope, 'once');
  assert.equal((await s.result).decision, 'allow');
  assert.equal(s.reply('allow').status, 404);
  assert.equal(await s.read(), null);
});

for (const mode of ['deny', 'stop']) {
  test('a late code review resolves to nothing after ' + mode, async t => {
    const gate = Promise.withResolvers();
    const s = await proposal(t, () => gate.promise);
    const read = s.read();
    if (mode === 'stop') s.controller.abort();
    else assert.equal(s.reply('deny').ok, true);
    gate.resolve(snapshot);
    assert.equal(await read, null);
    assert.equal((await s.result).decision, 'deny');
    assert.equal(await s.read(), null);
  });
}

test('an unavailable review cannot authorize a write', async t => {
  const s = await proposal(t, () => { throw new Error('offline'); });
  assert.equal(await s.read(), null);
  assert.equal(s.reply('allow').status, 409);
  assert.equal(s.reply('deny').ok, true);
  assert.equal((await s.result).decision, 'deny');
});

test('reviewed actions recheck the bound project and execute an immutable snapshot', async () => {
  const { prepareProjectAction } = require('../src/services/codex/project-action-review');
  const { createHash } = require('node:crypto');
  let bound = true;
  const args = { cmd: ['node', '--test', 'café.test.js'] };
  const encoded = JSON.stringify(args);
  const base = { action: 'project_exec', projectId: 'code-project', args, chatId, stillBound: async () => bound };
  for (const action of ['project_exec', 'project_preview_start', 'project_preview_stop', 'project_open_pull_request']) {
    const review = prepareProjectAction({ ...base, action });
    assert.equal(review.ok, true);
    assert.equal(review.display.action, action);
    assert.equal(review.display.output, createHash('sha256').update(encoded).digest('hex'));
    assert.equal(review.display.bytes, Buffer.byteLength(encoded));
    assert.equal((await review.load()).details, encoded);
    bound = false;
    assert.equal(await review.load(), null);
    bound = true;
  }
  const review = prepareProjectAction(base);
  args.cmd[0] = 'different';
  assert.deepEqual(review.arguments(), JSON.parse(encoded));
  assert.equal((await review.load()).details, encoded);
  for (const input of [{ args: { token: 'synthetic' } }, { action: 'other' }, { args: { cmd: ['\u202e'] } },
    { projectId: '' }, { chatId: '' }, { args: { note: 'ñ'.repeat(66000) } }]) {
    assert.equal(prepareProjectAction({ ...base, ...input }).ok, false);
  }
});
