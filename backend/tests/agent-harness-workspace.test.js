'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createAgentEventStream } = require('../src/services/agent-harness/event-stream');
const { createToolRegistry } = require('../src/services/agent-harness/tool-registry');
const { createChatToolGate } = require('../src/services/agents/chat-tool-policy');
const { publicAgentMetadata, safeStep } = require('../src/services/agent-harness/trace-values');
const permissions = require('../src/services/agent-harness/permission-manager');

afterEach(() => permissions.resetForTests());

const privateText = 'Prefiero las tablas solares de Tacna';
const writes = [
  ['memory_write', { text: privateText }], ['memory_forget', { id: 'demo' }],
  ['workspace_memory', { action: 'remember' }], ['automations', { action: 'create' }],
  ['automations', { action: 'remove' }], ['ws_move'], ['ws_delete'], ['ws_edit'], ['ws_write'],
  ['create_document'], ['document_edit'], ['sandbox_patch'], ['project_open_pull_request'],
  ['x_publish_post'], ['github_publish_project'], ['computer_type'], ['browser_click'],
  ['mcp__example__rename'],
];
const reads = [['memory_search'], ['memory_read_topic'], ['read_url'], ['web_search'], ['ws_glob'],
  ['workspace_memory', { action: 'recall' }], ['automations', { action: 'list' }]];

function fixture(composerPermission, name, execute, prisma) {
  const frames = [];
  const registry = createToolRegistry();
  registry.setToolMeta(name, { humanDescription: () => privateText });
  const events = createAgentEventStream({
    registry, permission: permissions, write: frame => frames.push(frame),
    ctxInfo: { userId: 'alice', chatId: 'chat', composerPermission, prisma },
  });
  const [tool] = events.wrapTools([{ name, execute }]);
  return { frames, events, tool };
}

test('the gate separates reads from writes, even for mixed tools and untrusted approval arguments', () => {
  const gate = createChatToolGate({ permission: 'read', deferProtectedAsk: true });
  const guarded = createChatToolGate({ permission: 'protected', deferProtectedAsk: true });
  for (const [name, args] of writes) {
    const raw = { ...args, approved: true, permission: 'full', approvalGranted: true };
    assert.equal(gate.authorize(name, {}, raw).reason, 'composer_read_only', name);
    assert.equal(guarded.authorize(name, {}, raw).deferredApproval, true, name);
  }
  for (const [name, args] of reads) {
    assert.deepEqual(gate.authorize(name, {}, args), { ok: true }, name);
    assert.deepEqual(guarded.authorize(name, {}, args), { ok: true }, name);
  }
  for (const name of ['workspace_memory', 'automations', 'python_exec', 'run_javascript', 'github_repo_exec']) {
    assert.equal(gate.authorize(name).ok, false, name);
  }
});

test('review cannot override disabled capabilities or deployment clearances', () => {
  for (const env of [{ SIRAGPT_HOST_TOOLS_DISABLED: '1' }, { SIRAGPT_HOST_TOOLS_REQUIRE_CLEARANCE: 'admin' }]) {
    const gate = createChatToolGate({ env, permission: 'protected', deferProtectedAsk: true });
    assert.equal(gate.authorize('host_file').ok, false);
    assert.equal(gate.authorize('clone_project').ok, false);
    assert.equal(gate.authorize('memory_search').ok, true);
  }
  const gate = createChatToolGate({ env: {}, permission: 'full', reviewerAvailable: false });
  for (const name of ['memory_write', 'memory_forget', 'github_create_issue', 'ws_delete', 'project_open_pull_request']) {
    assert.equal(gate.authorize(name, { approved: true }).reason, 'approval_unavailable', name);
  }
  assert.equal(gate.authorize('read_url').ok, true);
});

test('the execution boundary independently enforces read mode and never starts a blocked tool', async () => {
  let effects = 0;
  for (const [name, args = {}] of writes) {
    const { tool, events, frames } = fixture('read', name, () => { effects++; });
    await assert.rejects(tool.execute(args, { approved: true }), /composer_read_only/, name);
    assert.equal(frames.some(f => f.type === 'tool_executing' || f.type === 'permission_request'), false);
    assert.equal(events.finish().steps[0].status, 'denied');
  }
  assert.equal(effects, 0);
});

test('a live memory proposal is exact, scoped to this decision and absent from the stored trace', async () => {
  const prisma = { agentApproval: {}, $transaction: () => assert.fail('live memory previews are not stored') };
  const writes = [];
  const name = 'memory_write';
  const { tool, frames, events } = fixture('default', name, (value, ctx) => {
    assert.equal(ctx.approvalGranted, true);
    writes.push(value.text);
    return { ok: true, entry: value };
  }, prisma);
  const args = { text: privateText };
  events.onStepStart({ actions: [{ tool: name, args }], thought: privateText });
  const first = tool.execute(args, {});
  await new Promise(resolve => setImmediate(resolve));
  const card = frames.find(f => f.type === 'permission_request');
  assert.deepEqual(writes, []);
  assert.equal(card.allowChatScope, false);
  assert.equal(JSON.parse(card.args).text, privateText);
  args.text = 'Esta revisión nunca fue aprobada';
  const answer = { userId: 'alice', permissionId: card.permissionId, decision: 'allow' };
  assert.equal(permissions.resolvePermission({ ...answer, userId: 'bob' }).status, 403);
  assert.equal(permissions.resolvePermission(answer).ok, true);
  assert.equal(permissions.resolvePermission(answer).status, 404);
  assert.equal((await first).entry.text, privateText);
  const second = tool.execute({ text: privateText }, {});
  await new Promise(resolve => setImmediate(resolve));
  const next = frames.filter(f => f.type === 'permission_request').at(-1);
  assert.notEqual(next.permissionId, card.permissionId);
  permissions.resolvePermission({ ...answer, permissionId: next.permissionId, decision: 'deny' });
  await assert.rejects(second, /permission_denied/);
  const run = events.finish();
  assert.deepEqual(writes, [privateText]);
  assert.deepEqual(run.steps.map(x => x.status), ['completed', 'denied']);
  assert.doesNotMatch(JSON.stringify([run, frames.filter(f => f.type !== 'permission_request')]), /Tacna/);
});

test('older memory, browser and connector payloads are filtered on read', () => {
  const steps = ['memory_write', 'memory_forget', 'memory_read_topic', 'connector_search', 'chat_history_search',
    'computer_type', 'computer_keypress', 'computer_screenshot', 'computer_click', 'computer_scroll',
    'computer_navigate', 'browser_navigate', 'browser_click', 'browser_type', 'browser_scroll'].map(toolName => ({
    type: 'tool_call', toolName, humanDescription: privateText, args: privateText, result: privateText,
    search: { sources: [{ title: privateText, url: 'https://example.org' }] },
  }));
  for (const value of [publicAgentMetadata({ version: 1, steps }), steps.map(safeStep)]) {
    assert.doesNotMatch(JSON.stringify(value), /Tacna/);
  }
});

test('deletion by query reviews one exact scoped fact and a concurrent correction invalidates it', async t => {
  const vault = require('../src/services/memory/vault');
  const { memoryForget } = require('../src/services/agents/memory-tools');
  const db = require('./helpers/fake-memory-prisma').createFakePrisma();
  vault.setDeps({ prisma: db, log: { info() {}, warn() {} } });
  t.after(() => vault.resetForTests());
  const entry = (await vault.write('alice', { text: privateText })).entry;
  const bob = (await vault.write('bob', { text: privateText })).entry;
  const { events, frames, tool } = fixture('protected', memoryForget.name, memoryForget.execute, db);
  const ctx = { userId: 'alice', chatId: 'chat' };
  const submit = async (args, change) => {
    const pending = tool.execute(args, ctx);
    await new Promise(resolve => setImmediate(resolve));
    const card = frames.filter(f => f.type === 'permission_request').at(-1);
    assert.deepEqual(JSON.parse(card.args), { text: change ? privateText : 'Prefiero las tablas de Moquegua' });
    if (change) await change();
    assert.equal(permissions.resolvePermission({ permissionId: card.permissionId, userId: 'alice', decision: 'allow' }).ok, true);
    return pending;
  };
  await assert.rejects(tool.execute({ id: bob.id }, ctx), /único recuerdo/);
  assert.equal(frames.some(f => f.type === 'permission_request'), false);
  const result = await submit({ query: 'tablas solares' }, () => vault.update('alice', entry.id, { text: 'Prefiero las tablas de Moquegua' }));
  assert.equal(result.error, 'memory_changed');
  assert.equal((await vault.getDocument('alice')).entries[0].text, 'Prefiero las tablas de Moquegua');
  await vault.write('alice', { text: 'También necesito tablas de Puno' });
  await assert.rejects(tool.execute({ query: 'tablas' }, ctx), /único recuerdo/);
  assert.equal(await vault.countEntries('alice'), 2);
  const removal = await submit({ id: entry.id });
  assert.equal(removal.removed, 1);
  assert.equal((await vault.getDocument('alice')).entries[0].text, 'También necesito tablas de Puno');
  assert.equal(await vault.countEntries('bob'), 1);
  assert.equal(frames.filter(f => f.type === 'permission_request').length, 2);
  assert.doesNotMatch(JSON.stringify(events.finish()), /Tacna|Moquegua|Puno/);
});

test('no approval prompt for an unreadable or truncated proposal, wrong owner, or missing reviewer', async () => {
  let changes = 0;
  const { frames, tool, events } = fixture('protected', 'memory_write', () => ++changes);
  for (const text of ['a'.repeat(401), 'Dato\u202Einvisible', '', 'ok']) {
    await assert.rejects(tool.execute({ text }, { userId: 'alice' }), /permission_denied/);
  }
  await assert.rejects(tool.execute({ text: privateText }, { userId: 'bob' }), /permission_denied/);
  assert.equal(frames.filter(f => f.type === 'permission_request').length, 0);
  events.finish();
  const offline = createAgentEventStream({ ctxInfo: { userId: 'alice' } });
  const [wrapped] = offline.wrapTools([{ name: 'memory_write', execute: () => ++changes }]);
  await assert.rejects(wrapped.execute({ text: privateText }, { userId: 'alice' }), /permission_denied/);
  assert.equal(changes, 0);
  offline.finish();
});

test('the background worker rejects restricted and conflicting permission fields before work starts', async () => {
  const { requireBackgroundPermission } = require('../src/services/composer-permission');
  const app = require('express')();
  const post = data => require('supertest')(app).post('/task').send(data);
  let started = 0;
  app.post('/task', require('express').json(), requireBackgroundPermission, (_req, res) => {
    started++;
    res.sendStatus(202);
  });
  for (const key of ['permission', 'composerPermission', 'toolPermission']) {
    for (const value of ['read', 'workspace', 'protected']) {
      await post({ [key]: value }).expect(403);
    }
  }
  await post({ permission: 'full', toolPermission: 'protected' }).expect(400);
  await post({ permission: {} }).expect(400);
  assert.equal(started, 0);
  for (const body of [{}, { permission: 'default' }, { permission: 'full' }]) await post(body).expect(202);
  assert.equal(started, 3);
});

test('a browser preview contains only the verified public origin and never persists paths or form results', async () => {
  for (const name of ['browser_navigate', 'computer_navigate']) {
    for (const [url, expected] of [
      ['https://atlas.example.org/peru/Tacna?q=prueba#Tacna', { url: 'https://atlas.example.org' }],
      ['https://atlas.example.org/?token=Tacna', { private: true }],
      ['https://127.0.0.1/Tacna', { private: true }],
    ]) {
      const { frames, events, tool } = fixture('default', name, async args => ({ ok: true, result: args.url }));
      await tool.execute({ url }, { userId: 'alice', chatId: 'chat' });
      const trace = events.finish();
      assert.deepEqual(JSON.parse(frames.find(e => e.type === 'tool_call_start').args), expected);
      assert.doesNotMatch(JSON.stringify([trace, frames]), /Tacna/);
    }
  }
});
