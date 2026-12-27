'use strict';

// Etapa 3 MVP programación web en /agentes: project_read / project_write /
// project_exec con alcance al proyecto vinculado al chat. Tests con dobles
// en memoria: sin DB real ni runner real.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const tools = require('../src/services/agents/project-workspace-tools');
const { createHash } = require('node:crypto');
const identity = (path, content) => ({ path, revision: createHash('sha256').update(content).digest('hex'), sizeBytes: Buffer.byteLength(content) });
const { RunnerError, createRunnerClient } = require('../src/services/codex/runner-client');
const { codingTools } = require('../src/services/codex/chat-coding-workspace');
const { accountOf, PROGRAMMER } = require('./helpers/programming-account');

const { sanitizeRelPath, isBlockedSecretPath, normalizeExecCmd, resolveBoundProject } = tools._internal;

function makeBinding(projectByChat = {}) {
  return {
    findProjectForChat: async ({ userId, chatId }) => {
      const key = `${userId}:${chatId}`;
      return projectByChat[key] ? { ...projectByChat[key] } : null;
    },
  };
}

function makeRunner(impl = {}) {
  const calls = [];
  return {
    calls,
    readEditorFile: async (projectId, path) => {
      calls.push(['readEditorFile', projectId, path]);
      const value = impl.readEditorFile ? await impl.readEditorFile(projectId, path)
        : { ok: true, content: 'line1\nline2\nline3\n' };
      return { ...identity(path, value.content), ...value };
    },
    saveEditorFile: async (projectId, file) => {
      calls.push(['saveEditorFile', projectId, file]);
      if (impl.saveEditorFile) return impl.saveEditorFile(projectId, file);
      return { ok: true, written: 1, ...identity(file.path, file.content) };
    },
    exec: async (projectId, cmd, opts) => {
      calls.push(['exec', projectId, cmd, opts]);
      if (impl.exec) return impl.exec(projectId, cmd, opts);
      return { ok: true, exitCode: 0, timedOut: false, stdout: 'out', stderr: '' };
    },
  };
}

function ctxWith(projectByChat, runnerImpl) {
  return {
    userId: 'u1',
    chatId: 'chat1',
    prisma: PROGRAMMER,
    projectTools: { binding: makeBinding(projectByChat), runner: makeRunner(runnerImpl) },
  };
}

const BOUND = { 'u1:chat1': { id: 'p1', userId: 'u1', name: 'Mi app web' } };

test('tool shapes: nombres, schemas y required', () => {
  assert.equal(tools.projectReadTool.name, 'project_read');
  assert.equal(tools.projectWriteTool.name, 'project_write');
  assert.equal(tools.projectExecTool.name, 'project_exec');
  assert.deepEqual(tools.projectReadTool.parameters.required, ['path']);
  assert.deepEqual(tools.projectWriteTool.parameters.required, ['path', 'content']);
  assert.deepEqual(tools.projectExecTool.parameters.required, ['cmd']);
  for (const t of [tools.projectReadTool, tools.projectWriteTool, tools.projectExecTool]) {
    assert.equal(t.parameters.additionalProperties, false);
    assert.equal(typeof t.execute, 'function');
  }
});

test('sanitizeRelPath acepta relativas y rechaza escapes', () => {
  assert.equal(sanitizeRelPath('src/App.tsx'), 'src/App.tsx');
  assert.equal(sanitizeRelPath('package.json'), 'package.json');
  assert.equal(sanitizeRelPath('../x'), null);
  assert.equal(sanitizeRelPath('a/../../b'), null);
  assert.equal(sanitizeRelPath('/abs/path'), null);
  assert.equal(sanitizeRelPath('C:\\win'), null);
  assert.equal(sanitizeRelPath('a\\b'), null);
  assert.equal(sanitizeRelPath(''), null);
  assert.equal(sanitizeRelPath('a\0b'), null);
  assert.equal(sanitizeRelPath('.'), null);
  assert.equal(sanitizeRelPath('x'.repeat(501)), null);
});

test('isBlockedSecretPath bloquea .env y claves', () => {
  assert.equal(isBlockedSecretPath('.env'), true);
  assert.equal(isBlockedSecretPath('sub/.env.local'), true);
  assert.equal(isBlockedSecretPath('.env.example'), false);
  assert.equal(isBlockedSecretPath('id_rsa'), true);
  assert.equal(isBlockedSecretPath('src/App.tsx'), false);
});

test('resolveBoundProject: sin ctx → no_chat_context', async () => {
  const r = await resolveBoundProject({});
  assert.equal(r.error.code, 'no_chat_context');
});

test('resolveBoundProject: sin vínculo → no_project con guía', async () => {
  const r = await resolveBoundProject(ctxWith({}, null));
  assert.equal(r.error.code, 'no_project');
  assert.match(r.error.message, /Nuevo proyecto/);
});

test('resolveBoundProject: ownership por userId', async () => {
  const ctx = ctxWith(BOUND, null);
  const ok = await resolveBoundProject(ctx);
  assert.equal(ok.project.id, 'p1');
  const other = await resolveBoundProject({ ...ctx, userId: 'u2' });
  assert.equal(other.error.code, 'no_project');
});

/** Everything the chat can do with a project, with arguments each tool accepts. */
const EVERY_USE = {
  project_list: {}, project_read: { path: 'src/App.tsx' }, project_write: { path: 'src/App.tsx', content: 'x' },
  project_edit: { path: 'src/App.tsx', edits: [{ oldText: 'line1', newText: 'x' }] }, project_exec: { cmd: ['ls'] },
  project_preview_start: {}, project_preview_status: {}, project_preview_stop: {},
  project_changes: {}, project_open_pull_request: { title: 'fix: x', approved: true }, project_pull_request_checks: { pr: 1 },
};

/** Whatever is asked of the project, the runner or GitHub is written down, and nothing answers. */
function watched(ctx) {
  const reached = [];
  const spy = (what) => new Proxy({}, { get: (_t, name) => (name === 'then' ? undefined : async () => { reached.push(`${what}.${String(name)}`); throw new Error('no'); }) });
  return { reached, ctx: { userId: 'u1', chatId: 'chat1', env: {}, ...ctx,
    projectTools: { runner: spy('runner'), binding: spy('binding'), projectService: spy('projects'), githubApi: spy('github'), db: ctx.prisma, env: ctx.env || {} } } };
}

test('without the permission of programming, no tool reaches a project: not its files, its preview nor its pull requests', async () => {
  assert.deepEqual(codingTools().map((tool) => tool.name), Object.keys(EVERY_USE), 'a new tool has to be tried here');
  const accounts = { ordinary: accountOf({}), unknown: accountOf(null), deleted: accountOf({ isAdmin: true, deletedAt: new Date() }) };
  // What a turn of Coding carries, and what an approval adds, say which project it is; never who may use it.
  const contexts = {
    chat: {}, coding: { codingWorkspace: { projectId: 'p1' } },
    approved: { codingWorkspace: { projectId: 'p1' }, approved: true, approvalGranted: true, reviewedProjectEdit: { projectId: 'p1', path: 'src/App.tsx' } },
  };
  for (const [who, prisma] of Object.entries(accounts)) {
    for (const [where, more] of Object.entries(contexts)) {
      const { reached, ctx } = watched({ prisma, ...more });
      for (const tool of codingTools()) {
        const r = await tool.execute(EVERY_USE[tool.name], ctx);
        assert.deepEqual([r.ok, r.code], [false, 'codex_forbidden'], `${who} · ${where} · ${tool.name}`);
      }
      assert.deepEqual(reached, [], `${who} · ${where}`);
    }
  }
});

test('the permission taken away between two uses stops the second one', async () => {
  const account = { isAdmin: true };
  const runner = makeRunner();
  const ctx = { userId: 'u1', chatId: 'chat1', env: {}, codingWorkspace: { projectId: 'p1' },
    prisma: { user: { findUnique: (query) => accountOf(account).user.findUnique(query) } }, projectTools: { binding: makeBinding(BOUND), runner } };
  assert.equal((await tools.projectReadTool.execute({ path: 'src/App.tsx' }, ctx)).ok, true);
  account.isAdmin = false;
  for (const [tool, args] of [[tools.projectReadTool, { path: 'src/App.tsx' }], [tools.projectWriteTool, { path: 'src/App.tsx', content: 'x' }], [tools.projectExecTool, { cmd: ['ls'] }]]) {
    assert.equal((await tool.execute(args, ctx)).code, 'codex_forbidden', tool.name);
  }
  assert.deepEqual(runner.calls.map(([name]) => name), ['readEditorFile']);
  // The list of allowed accounts gives it back.
  assert.equal((await tools.projectReadTool.execute({ path: 'src/App.tsx' }, { ...ctx, env: { CODEX_AGENT_ALLOWED_USER_IDS: 'u1' } })).ok, true);
});

test('a project named in the context is not opened for another person, another chat or in place of its own', async () => {
  for (const [what, more] of Object.entries({
    person: { userId: 'u2' }, chat: { chatId: 'chat2' }, project: { codingWorkspace: { projectId: 'p-of-another' } },
  })) {
    const runner = makeRunner();
    const ctx = { userId: 'u1', chatId: 'chat1', prisma: PROGRAMMER, codingWorkspace: { projectId: 'p1' }, projectTools: { binding: makeBinding(BOUND), runner }, ...more };
    for (const [tool, args] of [[tools.projectListTool, {}], [tools.projectReadTool, { path: 'src/App.tsx' }], [tools.projectWriteTool, { path: 'src/App.tsx', content: 'x' }], [tools.projectExecTool, { cmd: ['ls'] }]]) {
      assert.equal((await tool.execute(args, ctx)).code, 'project_changed', `${what} · ${tool.name}`);
    }
    assert.deepEqual(runner.calls, [], what);
  }
});

test('an account that cannot be checked runs nothing, and the error of the database stays inside', async () => {
  for (const prisma of [{ user: { findUnique: async () => { throw new Error('password authentication failed for user "sira"'); } } }, {}, null]) {
    const runner = makeRunner();
    const r = await tools.projectExecTool.execute({ cmd: ['ls'] }, { userId: 'u1', chatId: 'chat1', prisma, codingWorkspace: { projectId: 'p1' }, projectTools: { binding: makeBinding(BOUND), runner } });
    assert.deepEqual([r.ok, r.code], [false, 'runner_unreachable']);
    assert.doesNotMatch(r.message, /password|sira|undefined|findUnique/i);
    assert.deepEqual(runner.calls, []);
  }
});

test('project_read: pagina líneas y marca truncated', async () => {
  const ctx = ctxWith(BOUND, { readEditorFile: async () => ({ ok: true, content: 'a\nb\nc\nd\ne\n' }) });
  const r = await tools.projectReadTool.execute({ path: 'f.txt', offset: 1, limit: 2 }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.content, 'b\nc');
  assert.equal(r.totalLines, 6);
  assert.equal(r.truncated, true);
});

test('project_read: bloquea secretos y bad_path sin tocar runner', async () => {
  const runner = makeRunner();
  const ctx = { userId: 'u1', chatId: 'chat1', prisma: PROGRAMMER, projectTools: { binding: makeBinding(BOUND), runner } };
  const s = await tools.projectReadTool.execute({ path: '.env' }, ctx);
  assert.equal(s.code, 'blocked_secret');
  const b = await tools.projectReadTool.execute({ path: '../x' }, ctx);
  assert.equal(b.code, 'bad_path');
  assert.equal(runner.calls.length, 0);
});

test('project_read: runner caído → runner_unreachable', async () => {
  const ctx = ctxWith(BOUND, { readEditorFile: async () => { throw new Error('boom'); } });
  const r = await tools.projectReadTool.execute({ path: 'f.txt' }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'runner_unreachable');
});

test('project_write: escribe un archivo con bytes', async () => {
  const runner = makeRunner();
  const ctx = { userId: 'u1', chatId: 'chat1', prisma: PROGRAMMER, projectTools: { binding: makeBinding(BOUND), runner } };
  const r = await tools.projectWriteTool.execute({ path: 'src/A.tsx', content: 'export {};\n' }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.path, 'src/A.tsx');
  assert.deepEqual(runner.calls[0][0], 'saveEditorFile');
  assert.deepEqual(runner.calls[0][2], { path: 'src/A.tsx', content: 'export {};\n', expectedRevision: null });
});

test('project_write: contenido gigante y secretos bloqueados', async () => {
  const ctx = ctxWith(BOUND, null);
  const big = await tools.projectWriteTool.execute({ path: 'f.txt', content: 'x'.repeat(tools.WRITE_MAX_CONTENT_BYTES + 1) }, ctx);
  assert.equal(big.code, 'content_too_large');
  const sec = await tools.projectWriteTool.execute({ path: '.env', content: 'K=V' }, ctx);
  assert.equal(sec.code, 'blocked_secret');
});

test('normalizeExecCmd valida argv sin shell', () => {
  assert.deepEqual(normalizeExecCmd(['bun', 'x', 'tsc']), ['bun', 'x', 'tsc']);
  assert.equal(normalizeExecCmd('bun install'), null);
  assert.equal(normalizeExecCmd([]), null);
  assert.equal(normalizeExecCmd(['a', 42]), null);
  assert.equal(normalizeExecCmd(new Array(65).fill('a')), null);
  assert.equal(normalizeExecCmd(['x'.repeat(4001)]), null);
});

test('project_exec: ejecuta argv y recorta salida', async () => {
  const ctx = ctxWith(BOUND, { exec: async () => ({ ok: true, exitCode: 0, timedOut: false, stdout: 'y'.repeat(25000), stderr: '' }) });
  const r = await tools.projectExecTool.execute({ cmd: ['bun', '--version'] }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout.length, tools.OUTPUT_MAX_CHARS);
  assert.equal(r.truncated, true);
});

test('project_exec: comando inválido no llega al runner', async () => {
  const runner = makeRunner();
  const ctx = { userId: 'u1', chatId: 'chat1', prisma: PROGRAMMER, projectTools: { binding: makeBinding(BOUND), runner } };
  const r = await tools.projectExecTool.execute({ cmd: 'rm -rf /' }, ctx);
  assert.equal(r.code, 'invalid_command');
  assert.equal(runner.calls.length, 0);
});

test('execute nunca lanza: binding roto → internal/no_project', async () => {
  const ctx = {
    userId: 'u1',
    chatId: 'chat1',
    prisma: PROGRAMMER,
    projectTools: {
      binding: { findProjectForChat: async () => { throw new Error('db caída'); } },
      runner: makeRunner(),
    },
  };
  const r = await tools.projectReadTool.execute({ path: 'f.txt' }, ctx);
  // resolveBoundProject captura el fallo de binding como no_project
  assert.equal(r.code, 'no_project');
});


test('project_write never confirms a skipped or unconfirmed runner write', async () => {
  for (const output of [{ ok: true, written: 0 }, { ok: true }, { ok: false, written: 1 }]) {
    const ctx = ctxWith(BOUND, { saveEditorFile: async () => output });
    const result = await tools.projectWriteTool.execute({ path: 'app.ts', content: 'changed' }, ctx);
    assert.equal(result.ok, false); assert.equal(result.code, 'incomplete_write');
  }
});


test('project_exec preserves an explicit HTTP400 preflight rejection without claiming execution', async () => {
  const ctx = ctxWith(BOUND);
  ctx.projectTools.runner = createRunnerClient({
    baseUrl: 'http://runner.invalid', controlToken: '',
    fetchImpl: async () => Response.json({ ok: false, error: 'invalid_command' }, { status: 400 }),
  });
  const result = await tools.projectExecTool.execute({ cmd: ['npx', 'vite', 'build'] }, ctx);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'command_rejected');
  assert.equal(result.executionStarted, false);
  assert.equal(result.exitCode, undefined);
  assert.match(result.message, /antes de ejecutarse/);
});

test('project_exec never marks ambiguous or contradictory runner errors as preflight', async () => {
  const body = { ok: false, error: 'invalid_command' };
  const failures = [
    new RunnerError('network', { status: 0, body }),
    new RunnerError('server', { status: 500, body }),
    new RunnerError('other', { status: 400, body: { ok: false, error: 'execution_failed' } }),
    Object.assign(new Error('invalid_command'), { name: 'RunnerError', status: 400, body }),
    ...[{ exitCode: 0 }, { exitCode: 1 }, { stdout: 'output' }, { timedOut: true }, { executionStarted: true }, { ok: true }]
      .map(extra => new RunnerError('invalid_command', { status: 400, body: { ...body, ...extra } })),
  ];
  for (const error of failures) {
    const ctx = ctxWith(BOUND, { exec: async () => { throw error; } });
    const result = await tools.projectExecTool.execute({ cmd: ['npx', 'vite', 'build'] }, ctx);
    assert.equal(result.code, 'runner_unreachable');
    assert.equal(result.executionStarted, undefined);
  }
});
