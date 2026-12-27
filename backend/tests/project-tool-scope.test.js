'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { codingTools, prepareChatCodingWorkspace } = require('../src/services/codex/chat-coding-workspace');
const { _internal: { depsFromCtx } } = require('../src/services/agents/project-preview-tools');
const { PROGRAMMER } = require('./helpers/programming-account');

const project = { id: 'original', name: 'Sample', status: 'ready', chatId: 'chat-1' };
const scope = { userId: 'owner', chatId: 'chat-1' };
const fixtures = [
  ['reassigned', { ...project, id: 'different' }],
  ['detached', null],
  ['wrong chat', { ...project, chatId: 'chat-2' }],
  ['no longer ready', { ...project, status: 'failed' }],
  ['deleted', { ...project, deletedAt: new Date() }],
];
for (const [condition, result] of fixtures) {
  test('Coding does not re-provision after preflight if the project is ' + condition, async () => {
    const created = [];
    const deps = { enabled: () => true, canUse: () => true, binding: {
      cleanChatId: id => id, requireOwnedChat: async () => ({}), findProjectForChat: async () => result,
      findOrCreateProjectForChat: async () => { created.push(true); return { project }; },
    } };
    const response = await prepareChatCodingWorkspace({
      user: { id: scope.userId }, chatId: scope.chatId, db: {}, expectedProjectId: project.id,
      prompt: 'Crea una aplicación web para organizar tareas.',
    }, deps);
    assert.equal(response.ok, false);
    assert.equal(response.status, 409);
    assert.deepEqual(created, []);
  });
  test('tools cannot silently retarget a project that is ' + condition, async () => {
    const actions = [];
    const runner = new Proxy({}, { get(_target, name) { return () => { actions.push(name); return { ok: true }; }; } });
    const ctx = { ...scope, prisma: PROGRAMMER, codingWorkspace: { projectId: project.id },
      projectTools: { runner, binding: { findProjectForChat: async () => result } } };
    for (const [name, args] of [
      ['project_list', {}], ['project_read', { path: 'app.js' }],
      ['project_write', { path: 'app.js', content: 'const x = 1;' }], ['project_exec', { cmd: ['node', '--test'] }],
    ]) {
      const tool = codingTools().find(item => item.name === name);
      const outcome = await tool.execute(args, ctx);
      assert.deepEqual([outcome.ok, outcome.code], [false, 'project_changed'], name);
    }
    assert.deepEqual(actions, []);
    const binding = depsFromCtx(ctx).binding;
    assert.equal(await binding.findProjectForChat(scope), null);
  });
}

test('the post-approval binding keeps only the live initiating project and chat', async () => {
  const controller = new AbortController();
  const ctx = { ...scope, codingWorkspace: { projectId: project.id }, signal: controller.signal,
    projectTools: { binding: { findProjectForChat: async () => project } } };
  const binding = depsFromCtx(ctx).binding;
  assert.equal((await binding.findProjectForChat(scope)).id, project.id);
  assert.equal(await binding.findProjectForChat({ ...scope, userId: 'someone-else' }), null);
  assert.equal(await binding.findProjectForChat({ ...scope, chatId: 'other-chat' }), null);
  controller.abort();
  assert.equal(await binding.findProjectForChat(scope), null);
});
