'use strict';

// In production the API container holds the provider keys, the database
// connection and everybody's files. Code written by a person or by a model
// runs in the isolated sandbox or does not run.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { run, runTests } = require('../src/services/agents/code-sandbox');
const { createChatToolGate, offeredTools } = require('../src/services/agents/chat-tool-policy');
const { buildAllTools } = require('../src/services/agents/agent-entry');
const { buildDefaultTools } = require('../src/services/agentic-chat-stream')._internal;
const { executeCode, describeBackends } = require('../src/services/sandbox/router');
const { runBuild } = require('../src/services/hosting/build.service');
const { execInWorkspace } = require('../src/services/sira-code/workspace');

const HOST_TOOLS = ['host_bash', 'host_file', 'clone_project', 'list_dir', 'glob_files', 'code_grep'];
const names = (tools) => new Set(tools.map((tool) => tool.name));
const saved = {};
const setEnv = (values) => {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
};
let folder;
let mark; // a file that only code run on this machine could write

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'no-foreign-code-'));
  mark = path.join(folder, 'ran-here');
  setEnv({
    SIRAGPT_CODE_SANDBOX: undefined, SIRAGPT_CODE_SANDBOX_DRIVER: 'local', LOCAL_SANDBOX_ENABLED: undefined,
    SIRAGPT_HOST_TOOLS_DISABLED: undefined, SIRAGPT_HOST_TOOLS_REQUIRE_CLEARANCE: undefined,
    SANDBOX_SERVICE_URL: undefined, SANDBOX_API_KEY: undefined, E2B_API_KEY: undefined,
  });
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
    delete saved[key];
  }
  fs.rmSync(folder, { recursive: true, force: true });
});

test('in production no runner starts a program of a person or a model on the server', async () => {
  setEnv({ NODE_ENV: 'production' });
  const python = `open(${JSON.stringify(mark)}, 'w').write('x')`;

  for (const result of [
    await run({ language: 'python', source: python }),
    await run({ language: 'node', source: `require('fs').writeFileSync(${JSON.stringify(mark)}, 'x')` }),
    await runTests({ language: 'python', source: python, testSource: "_check('t', True)" }),
  ]) assert.equal(result.ok, false);

  const older = await executeCode({ language: 'python', code: python });
  assert.deepEqual([older.ok, older.code], [false, 'sandbox_no_backend']);
  assert.equal(describeBackends().local.available, false);

  await assert.rejects(runBuild(folder, { buildCommand: 'npm run build' }), { code: 'build_unavailable' });
  assert.deepEqual(await runBuild(folder, {}), { skipped: true }, 'a site that needs no build is still published');

  const shell = await execInWorkspace(folder, `touch ${mark}`);
  assert.notEqual(shell.exitCode, 0);

  assert.equal(fs.existsSync(mark), false, 'nothing ran on this machine');
});

test('on a developer machine the same runners still work', async () => {
  const result = await run({ language: 'node', source: "require('fs').writeFileSync('out.txt', 'hola')", collect: ['out.txt', 'no.txt'] });
  assert.equal(result.ok, true);
  assert.equal(result.collected['out.txt'].toString(), 'hola');
  assert.equal(result.collected['no.txt'], null);
  assert.equal((await execInWorkspace(folder, 'echo hola')).stdout.trim(), 'hola');
});

test('the isolated run takes the same files and gives the same files back', async () => {
  setEnv({ SIRAGPT_CODE_SANDBOX: 'isolated' });
  const result = await run({
    language: 'node', files: { 'datos/a.txt': 'hola' }, collect: ['out.txt'],
    source: "const fs = require('fs'); fs.writeFileSync('out.txt', fs.readFileSync('datos/a.txt', 'utf8').toUpperCase())",
  });
  assert.equal(result.ok, true, result.stderr);
  assert.equal(result.collected['out.txt'].toString(), 'HOLA');
  assert.equal(result.isolation.driver, 'local', 'the driver the test asked for, never the old host runner');
});

test('in production nobody is offered the shell and the disk of the server', () => {
  setEnv({ NODE_ENV: 'production' });
  for (const [who, tools] of [
    ['the chat', buildDefaultTools({ userQuery: 'clona este repo y corre las pruebas', clearance: 'enterprise' })],
    ['a sub-agent or a scheduled task', buildAllTools('low', { clearance: 'enterprise' })],
  ]) {
    const offered = names(tools);
    for (const tool of HOST_TOOLS) assert.equal(offered.has(tool), false, `${who}: ${tool}`);
    assert.ok(offered.has('python_exec'), `${who} keeps the isolated computer`);
  }
  const gate = createChatToolGate();
  assert.deepEqual(gate.authorize('host_bash', { clearance: 'enterprise' }), { ok: false, reason: 'host_tools_disabled' });
});

test('the operator can still say who uses them', () => {
  const tools = HOST_TOOLS.map((name) => ({ name }));
  const count = (env, clearance) => offeredTools(tools, { env: { NODE_ENV: 'production', ...env }, clearance }).length;
  assert.equal(count({}, 'enterprise'), 0);
  assert.equal(count({ SIRAGPT_HOST_TOOLS_DISABLED: '0' }, 'authenticated'), HOST_TOOLS.length);
  assert.equal(count({ SIRAGPT_HOST_TOOLS_REQUIRE_CLEARANCE: 'enterprise' }, 'enterprise'), HOST_TOOLS.length);
  assert.equal(count({ SIRAGPT_HOST_TOOLS_REQUIRE_CLEARANCE: 'enterprise' }, 'authenticated'), 0);
  assert.equal(count({ NODE_ENV: 'development' }), HOST_TOOLS.length);
  assert.equal(count({ NODE_ENV: 'development', SIRAGPT_HOST_TOOLS_DISABLED: '1' }), 0);
});
