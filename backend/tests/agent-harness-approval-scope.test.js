'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const permissions = require('../src/services/agent-harness/permission-manager');
const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
const { createToolRegistry } = require('../src/services/agent-harness/tool-registry');

afterEach(() => permissions.resetForTests());

function ask(userId, chatId = 'same', extras = {}) {
  let card;
  const result = permissions.requestPermission({
    userId, chatId, toolName: 'edit', onRequest: req => { card = req; }, ...extras,
  });
  return {
    result, current: () => card,
    answer: (decision = 'allow', owner = userId) => permissions.resolvePermission({
      decision, userId: owner, permissionId: card.permissionId,
    }),
  };
}

test('a chat-wide grant requires both an owner and the matching chat', async () => {
  const read = (user, chat) => ask(user, chat, { toolName: 'web_search' });
  const a = read('alice');
  assert.equal(a.current().allowChatScope, true);
  a.answer('always_allow_in_chat');
  assert.equal((await a.result).scope, 'chat');
  for (const next of [read('bob'), read('alice', 'other'), read(null)]) {
    assert.ok(next.current(), 'expected a fresh permission request');
    next.answer('deny');
    assert.equal((await next.result).decision, 'deny');
  }
  assert.equal((await read('alice').result).cached, true);
  const expired = ask('alice', 'same', { toolName: 'web_search', signal: AbortSignal.abort() });
  assert.equal((await expired.result).decision, 'deny');
});

test('an owned request cannot be answered with a missing or different account', async () => {
  const a = ask('alice');
  for (const owner of [null, 'bob']) assert.equal(a.answer('allow', owner).status, 403);
  assert.equal(a.answer('deny').ok, true);
  assert.equal((await a.result).decision, 'deny');
});

test('a missing chat cannot create an always-allowed entry', async () => {
  const a = ask('alice', null);
  assert.equal(a.answer('always_allow_in_chat').scope, 'once');
  assert.equal((await a.result).scope, 'once');
});

// A deterministic compare-and-set double. No connections, credentials or real users.
function storage() {
  const rows = [];
  const prisma = {
    rows,
    agentApproval: {
      create: async ({ data }) => rows.push({ ...data, status: 'pending' }),
      findFirst: async ({ where }) => rows.find(row =>
        row.userId === where.userId && row.runId === where.runId && row.tool === where.tool && row.status === where.status),
      updateMany: async ({ where, data }) => {
        const row = rows.find(r => r.id === where.id && r.status === where.status &&
          (!where.userId || r.userId === where.userId) && (!where.expiresAt?.gt || r.expiresAt > where.expiresAt.gt));
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    $transaction: async fn => fn(prisma),
  };
  return prisma;
}

test('a live approval is consumed before the action and cannot authorize another call on recovery', async () => {
  const prisma = storage();
  const extra = { prisma, runId: 'run-a', args: '{"item":1}' };
  const first = ask('alice', 'same', extra);
  await new Promise(setImmediate);
  const verdicts = await Promise.all([first.answer('allow'), first.answer('allow')]);
  assert.equal(verdicts.filter(v => v.ok).length, 1);
  assert.equal((await first.result).decision, 'allow');
  assert.equal(prisma.rows[0].status, 'consumed');
  const second = ask('alice', 'same', extra);
  await new Promise(setImmediate);
  assert.ok(second.current());
  await second.answer('deny');
  assert.equal((await second.result).decision, 'deny');
});

test('an already resolved or expired grant cannot release a local writer', async () => {
  for (const state of ['denied', 'expired']) {
    const prisma = storage();
    const pending = ask('alice', 'same', { prisma, runId: 'run' });
    await new Promise(setImmediate);
    if (state === 'expired') prisma.rows[0].expiresAt = new Date(0);
    else prisma.rows[0].status = state;
    assert.equal((await pending.answer('always_allow_in_chat')).ok, false);
    assert.equal((await pending.result).decision, 'deny');
    const retry = ask('alice');
    assert.ok(retry.current());
    retry.answer('deny');
  }
});

test('two actions with identical clipped previews but different arguments require separate approval', async () => {
  const prisma = storage();
  const registry = createToolRegistry();
  registry.setToolMeta('edit', { permissionTier: 'confirm' });
  const events = createAgentEventStream({ registry, permission: permissions,
    ctxInfo: { userId: 'alice', chatId: 'same', prisma, coworkRunId: 'one' } });
  const effects = [];
  const [tool] = events.wrapTools([{ name: 'edit', execute: args => effects.push(args.target) }]);
  const prefix = 'x'.repeat(2000);
  const old = tool.execute({ prefix, target: 'first' });
  await new Promise(setImmediate);
  const row = prisma.rows[0];
  assert.ok(row);
  // Simulate a detached checkpoint resumed on another worker.
  permissions.cancelRun('one');
  await assert.rejects(old);
  await new Promise(setImmediate);
  row.status = 'approved';
  const next = tool.execute({ prefix, target: 'other' });
  await new Promise(setImmediate);
  const pending = permissions.listPending();
  if (pending.length) permissions.cancelRun('one');
  assert.equal(pending.length, 1, 'the second approval card is mandatory');
  await assert.rejects(next);
  assert.deepEqual(effects, []);
});

test('always on a legacy or external client cannot turn a single-action decision into a reusable grant', async () => {
  for (const toolName of ['host_bash', 'save_skill', 'git_commit_push', 'git_workflow', 'host_file',
    'edit', 'payment', 'send_mail', 'workspace_delete', 'mcp__project__update', 'browser_click', 'guarded_tool']) {
    const one = ask('alice', 'same', { toolName });
    assert.equal(one.current().allowChatScope, false, toolName);
    assert.deepEqual(one.answer('always_allow_in_chat'), { ok: true, scope: 'once', decision: 'allow' });
    assert.equal((await one.result).scope, 'once');
    permissions.allowAlwaysInChat('same', toolName, 'alice');
    assert.equal(permissions.isAlwaysAllowed('same', toolName, 'alice'), false);
    const two = ask('alice', 'same', { toolName });
    assert.ok(two.current(), toolName);
    two.answer('deny');
    assert.equal((await two.result).decision, 'deny');
  }
});

test('a new risk assessment takes precedence over an existing read grant', async () => {
  const toolName = 'web_fetch';
  permissions.allowAlwaysInChat('same', toolName, 'alice');
  const next = ask('alice', 'same', { toolName, requireFreshApproval: true });
  assert.equal(next.current().allowChatScope, false);
  assert.equal(next.answer('always_allow_in_chat').scope, 'once');
  assert.equal((await next.result).scope, 'once');
});
