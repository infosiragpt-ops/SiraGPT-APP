'use strict';

// Disposable loopback server. Real /ai/generate, chat ownership, ReAct,
// project tools, file bytes, git and Node checks. No provider, account,
// remote repository, runner service or database connection. Accept only
// these known fixture bytes and literal argv, never browser-supplied code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateHttpApp, turn } = require('./generate-http-app');
const { safeReadEditorFile, safeSaveEditorFile } = require('../../../scripts/code-runner-fs-helper');

const initial = 'module.exports = 1;\n';
const update = 'module.exports = 2;\n';
const longUpdate = '// ejercicio de comprobación completa\n'.repeat(400) + update;
const prompt = 'En este proyecto modifica app.js para que exporte 2 en vez de 1. Ejecuta la prueba de Node app.test.js y comprueba el archivo.';
const answer = 'Actualicé app.js para que exporte 2. Pasó la prueba de Node en app.test.js. Volví a leer el archivo después de la comprobación y confirmé que conserva el valor solicitado.';
const projectId = 'code-project';
const projectName = 'Taller de pruebas';
const userId = 'owner';
const steps = [
  ['project_list', {}],
  ['project_read', { path: 'app.js' }],
  ['project_write', { path: 'app.js', content: update }],
  ['project_exec', { cmd: ['node', '--test', 'app.test.js'] }],
  ['project_read', { path: 'app.js' }],
  ['finalize', { answer }],
];
const editSteps = steps.map(pair => pair[0] === 'project_write' ? ['project_edit', { path: 'app.js',
  edits: [{ oldText: 'exports = 1', newText: 'exports = 2' }] }] : pair);
const codingBody = (key, fields) => turn(key, {
  workspaceMode: 'coding', webSearchMode: 'auto', permission: 'workspace', prompt, ...fields,
});

async function codingHttpApp(report = () => {}, chatId = 'chat-1', traceDatabase = null) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Test process required');
  const calls = [];
  const effects = [];
  const failures = [];
  const script = { steps, index: 0, beforeCall: null };
  const fail = code => {
    failures.push(code);
    report({ failure: code });
    throw new Error(code);
  };
  const completion = async (body, options) => {
    const offered = body.tools?.map(item => item.function.name) || [];
    if (!offered.length) return fail('unexpected_auxiliary_completion');
    const selected = script.steps[script.index++];
    if (!selected) return fail('unexpected_extra_step');
    const [name, args] = selected;
    if (!offered.includes(name)) return fail('missing_' + name);
    const observation = body.messages.filter(row => row.role === 'tool').at(-1)?.content;
    calls.push({ name, offered, observation, model: body.model, choice: body.tool_choice });
    report({ model: name, step: script.index });
    await script.beforeCall?.(name, options?.signal);
    return { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
      tool_calls: [{ id: 'local_step_' + calls.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    } }] };
  };
  const h = await generateHttpApp(report, { completion, traceDatabase });
  h.app.use('/api/agent', require('../../src/routes/agent-harness'));
  // wordHttpApp now owns an empty process environment and restores it on close.
  Object.assign(process.env, { CODEX_AGENT_V2: '1', CODEX_AGENT_ALLOWED_USER_IDS: userId });
  h.db.chats.add(chatId);
  const root = path.join(h.root, 'project');
  fs.mkdirSync(root);
  const file = path.join(root, 'app.js');
  const run = (executable, args) => {
    const { status, stdout, stderr } = spawnSync(executable, args, {
      cwd: root, timeout: 6000, encoding: 'utf8',
      env: { LANG: 'C.UTF-8', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    return { ok: status === 0, exitCode: status, stdout, stderr };
  };
  assert.equal(run('git', ['init', '-q', '--template=']).exitCode, 0);
  fs.writeFileSync(file, initial);
  fs.writeFileSync(path.join(root, 'app.test.js'),
    "require('node:test')('exports two', () => require('node:assert/strict').equal(require('./app'), 2));\n");
  const project = { id: projectId, name: projectName, brief: { chatId }, userId, deletedAt: null, status: 'ready' };
  const binding = { current: project };
  const prisma = h.prisma;
  const trace = [];
  h.db.agentStep = prisma.agentStep = {
    findMany: async ({ where, take }) => structuredClone(trace.filter(row => row.traceId === where.traceId).slice(0, take)),
    createMany: async ({ data }) => {
      const added = data.filter(row => !trace.some(existing => existing.id === row.id));
      trace.push(...structuredClone(added));
      return { count: added.length };
    },
  };
  prisma.codexProject = {
    findMany: async ({ where }) => where.userId === userId && (where.deletedAt === null
      && where.brief?.equals === chatId || Object.keys(where).length === 1) && binding.current ? [binding.current] : [],
    findFirst: async ({ where }) => where.userId === userId && where.id === binding.current?.id ? binding.current : null,
  };
  const effect = (id, action, rel) => {
    effects.push({ id, action, rel });
    report({ id, action });
    if (id !== projectId || (rel && rel !== 'app.js')) fail('wrong_target');
  };
  const runner = {
    readFile(id, rel) {
      effect(id, 'read', rel);
      return { ok: true, content: fs.readFileSync(file, 'utf8') };
    },
    writeFiles(id, files) {
      effect(id, 'write', files[0]?.path);
      assert.deepEqual(files, [{ path: 'app.js', content: update }]);
      fs.writeFileSync(file, update);
      return { ok: true, written: 1 };
    },
    readEditorFile(id, rel) {
      effect(id, 'inspect', rel);
      return { ok: true, ...safeReadEditorFile(root, rel) };
    },
    saveEditorFile(id, value) {
      effect(id, 'save', value.path);
      assert.ok([update, longUpdate].includes(value.content));
      return { ok: true, ...safeSaveEditorFile(root, value) };
    },
    exec(id, argv) {
      if (argv[0] === 'git') {
        assert.deepEqual(argv, ['git', 'ls-files', '-co', '--exclude-standard', '-z']);
        effect(id, 'list');
        return run('git', argv.slice(1));
      }
      assert.deepEqual(argv, ['node', '--test', 'app.test.js']);
      assert.ok([update, longUpdate].includes(fs.readFileSync(file, 'utf8')));
      effect(id, 'test');
      const out = run(process.execPath, argv.slice(1));
      report({ checked: out.exitCode, passed: out.stdout.includes('exports two') });
      return out;
    },
  };
  const sandbox = require('../../src/services/codex/sandbox-provider');
  const createClient = sandbox.createSandboxClient;
  sandbox.createSandboxClient = () => runner;
  return { ...h, file, root, calls, effects, failures, trace, script, project, binding, runner,
    async close() {
      sandbox.createSandboxClient = createClient;
      await h.close();
    },
  };
}

module.exports = { codingHttpApp, codingBody, editSteps, prompt, projectId, projectName, answer, initial, update, longUpdate, steps };
