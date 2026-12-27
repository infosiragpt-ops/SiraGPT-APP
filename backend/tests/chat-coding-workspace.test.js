'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const { safeReadEditorFile, safeSaveEditorFile } = require('../../scripts/code-runner-fs-helper');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { authorizeChatCoding, codingTools } = require('../src/services/codex/chat-coding-workspace');
const { authorizeComposerTool } = require('../src/services/composer-permission');
const { projectListTool } = require('../src/services/agents/project-workspace-tools');
const { RunnerError } = require('../src/services/codex/runner-client');
const { PROGRAMMER } = require('./helpers/programming-account');
const input = { user: { id: 'u1' }, chatId: 'chat1', db: { chat: { findFirst: async ({ where }) => where.userId === 'u1' && where.id === 'chat1' ? { id: 'chat1' } : null } } };
const deps = { enabled: () => true, canUse: () => true, binding: { findProjectForChat: async () => ({ id: 'p1' }) } };

test('coding intent requires enabled runtime, account access, owned chat and bound project', async () => {
  assert.deepEqual(await authorizeChatCoding(input, deps), { ok: true, projectId: 'p1' });
  for (const patch of [{ enabled: () => false }, { canUse: () => false }]) {
    assert.equal((await authorizeChatCoding(input, { ...deps, ...patch })).status, 403);
  }
  assert.equal((await authorizeChatCoding({ ...input, chatId: 'foreign' }, deps)).status, 404);
  assert.equal((await authorizeChatCoding({ ...input, user: { id: 'u2' } }, deps)).status, 404);
  assert.equal((await authorizeChatCoding(input, { ...deps, binding: { findProjectForChat: async () => null } })).status, 409);
  await assert.rejects(authorizeChatCoding({ ...input, db: { chat: { findFirst: async () => { throw Error('db down'); } } } }, deps));
});

test('project write/exec/preview/PR obey read, protected and workspace permissions', () => {
  for (const name of ['project_write', 'project_exec', 'project_preview_start', 'project_preview_stop', 'project_open_pull_request']) {
    assert.equal(authorizeComposerTool('read', name).denied, true, name);
    assert.equal(authorizeComposerTool('workspace', name).allowed, true, name);
  }
  assert.equal(authorizeComposerTool('protected', 'project_write').needsPermission, true);
  assert.equal(authorizeComposerTool('read', 'project_list').allowed, true);
  assert.equal(authorizeComposerTool('read', 'project_read').allowed, true);
});

test('coding tool surface contains only project-scoped tools, never host or alternate scaffold engines', () => {
  const tools = codingTools();
  assert.deepEqual(tools.map(tool => tool.name), [
    'project_list', 'project_read', 'project_write', 'project_edit', 'project_exec',
    'project_preview_start', 'project_preview_status', 'project_preview_stop',
    'project_changes', 'project_open_pull_request', 'project_pull_request_checks',
  ]);
  assert.deepEqual(tools.find(tool => tool.name === 'project_edit').parameters.required, ['path', 'edits']);
  for (const tool of tools) { assert.match(tool.name, /^project_/); assert.equal(typeof tool.execute, 'function'); }
});

test('coding research reuses only audited read-only public web tools', async () => {
  const { baseWebTools } = require('../src/services/agentic-chat-stream')._internal;
  const tools = codingTools({ researchTools: [...baseWebTools(), { name: 'host_bash', readOnly: true }, { name: 'browser_type', readOnly: true }] });
  assert.deepEqual(tools.filter((tool) => !tool.name.startsWith('project_')).map((tool) => tool.name), ['web_search', 'read_url']);
  const read = tools.find((tool) => tool.name === 'read_url');
  for (const url of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/']) {
    const result = await read.execute({ url }, { userId: 'u1' });
    assert.ok(result.error || result.ok === false, 'non-public URL must be rejected');
  }
});

test('project_list filters secrets and reports runner failure honestly', async () => {
  const context = { userId: 'u1', chatId: 'chat1', prisma: PROGRAMMER, projectTools: { binding: deps.binding, runner: { exec: async () => ({ ok: true, stdout: 'src/app.js\0.env\0x/.env.local\0../escape\0id_ed25519\0' }) } } };
  assert.deepEqual((await projectListTool.execute({}, context)).files, ['src/app.js']);
  context.projectTools.runner.exec = async () => ({ ok: false });
  assert.equal((await projectListTool.execute({}, context)).ok, false);
});

test('chat ReAct recovers a preflight rejection and tests the SAME project after compaction, preserving selected model', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-code-integration-'));
  await fs.writeFile(path.join(root, 'app.js'), 'module.exports = 1;\n');
  await fs.writeFile(path.join(root, 'app.test.js'), "require('node:test')('export value', () => require('node:assert/strict').equal(require('./app'), 2));\n");
  // Execute the real compactor against an in-memory persistence boundary;
  // summary creation must not update/delete the visible message rows.
  const compactor = require('../src/services/conversation-compactor');
  const visibleRows = [
    { role: 'USER', content: 'DECISION_CODING_418: conservar app.js y las pruebas existentes.', timestamp: new Date('2026-09-01T10:00:00Z') },
    { role: 'ASSISTANT', content: 'Pendiente cambiar solo el valor exportado.', timestamp: new Date('2026-09-01T10:01:00Z') },
  ];
  const originalRows = structuredClone(visibleRows);
  const persisted = [];
  const compacted = await compactor.compactChat({
    chatId: 'chat1', rows: visibleRows, env: {},
    prisma: { chat: { update: async (update) => { persisted.push(update); } } },
  });
  assert.equal(compacted.ok, true);
  assert.equal(compacted.source, 'extractive');
  assert.equal(persisted.length, 1);
  const history = [{ role: 'system', content: compactor.summaryBlock(compacted.summary, compacted.meta) }];
  for (let i = 0; i < 12; i += 1) {
    history.push({ role: 'user', content: `Earlier step ${i}: ` + 'Details '.repeat(200) });
    history.push({ role: 'assistant', content: 'Reviewed files. '.repeat(100) });
  }
  const originalHistory = structuredClone(history);
  const runnerCalls = [], requests = [];
  const runner = {
    async readEditorFile(id, rel) { runnerCalls.push(id); return { ok: true, ...safeReadEditorFile(root, rel) }; },
    async saveEditorFile(id, file) { runnerCalls.push(id); return { ok: true, ...safeSaveEditorFile(root, file) }; },
    async exec(id, cmd) {
      runnerCalls.push(id);
      if (cmd[0] === 'git') return { ok: true, stdout: 'app.js\0', exitCode: 0 };
      if (cmd[0] === 'npx') throw new RunnerError('invalid_command', { status: 400, body: { ok: false, error: 'invalid_command' } });
      const childEnv = { ...process.env };
      delete childEnv.NODE_TEST_CONTEXT; // The project suite is an independent runner process.
      const { stdout, stderr } = await promisify(execFile)(cmd[0], cmd.slice(1), { cwd: root, env: childEnv });
      return { ok: true, stdout, stderr, exitCode: 0 };
    },
  };
  const script = [
    ['project_list', {}], ['project_read', { path: 'app.js' }],
    ['project_write', { path: 'app.js', content: 'module.exports = 2;\n' }],
    ['project_exec', { cmd: ['npx', 'vitest', 'run'] }],
    ['project_exec', { cmd: ['node', '--test', 'app.test.js'] }],
    ['project_read', { path: 'app.js' }],
    ['finalize', { answer: 'Actualicé app.js a 2 y pasó la prueba. ' + 'El archivo pertenece al mismo proyecto y se volvió a leer después de la comprobación. '.repeat(4) }],
  ];
  let index = 0;
  const openai = { chat: { completions: { create: async (req) => {
    requests.push(structuredClone(req));
    const [name, args] = script[Math.min(index++, script.length - 1)];
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `c${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] };
  } } } };
  const res = new PassThrough(); res.resume(); res.setHeader = () => {};
  try {
    const result = await require('../src/services/agentic-chat-stream').runAgenticChat({
      openai, model: 'grok-4.6', provider: 'xAI', userQuery: 'Cambia el valor a 2 y comprueba la prueba.',
      res, history, toolsOverride: [], maxSteps: 8,
      toolContext: { userId: 'u1', chatId: 'chat1', prisma: PROGRAMMER, permission: 'workspace', codingWorkspace: { projectId: 'p1' }, projectTools: { runner, binding: deps.binding } },
    });
    assert.equal(await fs.readFile(path.join(root, 'app.js'), 'utf8'), 'module.exports = 2;\n');
    assert.deepEqual(new Set(runnerCalls), new Set(['p1']));
    assert.ok(requests.every((r) => r.model === 'grok-4.6'));
    assert.ok(requests.every((r) => JSON.stringify(r.tools) === JSON.stringify(requests[0].tools)), 'compaction preserves the tool schema');
    assert.ok(requests.every((r) => r.messages.some((m) => String(m.content).includes('DECISION_CODING_418'))));
    assert.ok(requests.every((r) => r.messages.some((m) => String(m.content).includes('Cambia el valor a 2 y comprueba la prueba.'))));
    assert.deepEqual(visibleRows, originalRows, 'compaction never deletes or rewrites the visible transcript');
    assert.deepEqual(history, originalHistory, 'the agent cannot mutate the caller-owned history');
    const rejected = result.steps.flatMap(step => step.actions || []).find(action => action.observation?.code === 'command_rejected');
    assert.equal(rejected?.observation.executionStarted, false);
    assert.equal(rejected?.observation.error, 'tool_reported_failure', 'the actual ReAct loop decorates reported tool failures');
    assert.equal(result.stoppedReason, 'finalized');
    assert.match(result.finalAnswer, /pasó la prueba/);
    assert.doesNotMatch(result.finalAnswer, /No pude verificar|contrasta las cifras/);
    assert.ok(requests.every(request => Array.isArray(request.tools)), 'coding verification does not make an extra prose judge request');
    const names = requests[0].tools.map((t) => t.function.name);
    assert.ok(names.includes('project_write'));
    assert.ok(!names.includes('host_bash') && !names.includes('construir_scaffold'));
  } finally { res.destroy(); await fs.rm(root, { recursive: true, force: true }); }
});

test('real coding loop forwards ready preview metadata without its URL or token', async () => {
  const { runAgenticChat } = require('../src/services/agentic-chat-stream');
  const res = new PassThrough(); res.setHeader = () => {};
  let output = '', index = 0;
  res.on('data', chunk => { output += chunk; });
  const openai = { chat: { completions: { create: async () => {
    const next = index++ === 0
      ? ['project_preview_status', {}]
      : ['finalize', { answer: 'La vista previa está lista.' }];
    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `preview-${index}`, type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] } }] };
  } } } };
  try {
    await runAgenticChat({ openai, model: 'gpt-4o', provider: 'OpenAI', res, userQuery: 'Abre la vista previa del mismo proyecto.', maxSteps: 3,
      toolContext: { userId: 'u1', chatId: 'chat1', permission: 'workspace', codingWorkspace: { projectId: 'p1' }, projectTools: {
        previewService: { previewStatusForChat: async () => ({ ok: true, project: { id: 'p1' }, status: { running: true, ready: true }, previewUrl: 'https://siragpt.com/api/codex/projects/p1/preview/TEST-ACCESS-TOKEN/app/' }) },
      } },
    });
    const events = output.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    assert.deepEqual(events.filter(event => event.type === 'coding_preview_ready'), [{ type: 'coding_preview_ready', chatId: 'chat1', projectId: 'p1' }]);
    assert.ok(!JSON.stringify(events.filter(event => event.type === 'coding_preview_ready')).includes('TOKEN'));
  } finally { res.destroy(); }
});

test('a refusal to program is only for software, not for a picture in view', async () => {
  const { isAboutPicture } = require('../src/services/codex/chat-coding-workspace');
  const files = JSON.stringify([{ type: 'image', url: '/uploads/images/a.png', fileId: 'a' }]);
  const chat = (rows) => ({ chat: { findFirst: async () => ({ id: 'chat-1' }) }, message: { findMany: async () => rows } });
  const about = (error, prompt, options = {}) => isAboutPicture({ ok: false, error }, {
    prompt, user: { id: 'user-1' }, chatId: 'chat-1', sent: [], db: chat([{ role: 'ASSISTANT', content: '', files }]), ...options,
  });
  // An account that may program is asked for a repository instead.
  for (const error of ['coding_forbidden', 'coding_source_required', 'coding_repository_url_required']) assert.equal(await about(error, 'agrega el logo de github'), true, error);
  for (const error of ['coding_unavailable', 'coding_project_not_ready', 'coding_tools_disabled']) assert.equal(await about(error, 'cambia el nombre de la app'), false, error);
  for (const prompt of ['crea una app de tareas', 'revisa el repositorio https://github.com/acme/tienda', 'corrige este codigo:\n```js\nconst a = 1\n```']) assert.equal(await about('coding_forbidden', prompt), false, prompt);
  assert.equal(await about('coding_forbidden', 'cambia el nombre de la app', { pictureIntent: 'words' }), false);
  assert.equal(await about('coding_forbidden', 'cambia el nombre de la app', { db: chat([{ role: 'ASSISTANT', content: 'Hola.', files: null }]) }), false);
  assert.equal(await isAboutPicture({ ok: true, active: true }, {}), false);
});
