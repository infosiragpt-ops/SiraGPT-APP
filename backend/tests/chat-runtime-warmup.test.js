'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const Ajv = require('ajv');
const tiktoken = require('tiktoken');

// Fresh compiler caches and a disconnected DB for each test. Ajv and
// tiktoken are the same modules the production request path uses.
function coldRuntime(t) {
  const paths = [
    '../src/config/database',
    '../src/services/usage-service',
    '../src/services/agents/universal-task-contract',
    '../src/services/agents/enterprise-agentic-runtime',
    '../src/services/agents/tool-manifest',
    '../src/services/agents/cira-cognitive-task-envelope',
    '../src/services/chat-runtime-warmup',
  ].map(name => require.resolve(name));
  const previous = paths.map(id => [id, require.cache[id]]);
  t.after(() => {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  });
  for (const id of paths) delete require.cache[id];
  const [database, usage] = paths;
  const { warmChatRuntime } = require('../src/services/chat-runtime-warmup');
  assert.ok(paths.slice(0, -1).every(id => !require.cache[id]), 'import must be inert');
  require.cache[database] = { id: database, filename: database, loaded: true, exports: {} };
  return { warmChatRuntime, usage: require(usage) };
}

test('warming compiles five real validators and shares one vocabulary with chat', t => {
  const compile = t.mock.method(Ajv.prototype, 'compile');
  const open = t.mock.method(tiktoken, 'encoding_for_model');
  const { warmChatRuntime, usage } = coldRuntime(t);
  const task = require('../src/services/agents/universal-task-contract');
  const runtime = require('../src/services/agents/enterprise-agentic-runtime');
  const tools = require('../src/services/agents/tool-manifest');
  const cira = require('../src/services/agents/cira-cognitive-task-envelope');
  assert.equal(compile.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);

  assert.deepEqual(warmChatRuntime(usage), []);
  assert.equal(compile.mock.callCount(), 5);
  assert.equal(open.mock.callCount(), 1);
  assert.deepEqual(warmChatRuntime(usage), []);

  const contract = task.buildUniversalTaskContract({ rawUserRequest: 'Hola' });
  assert.equal(task.validateUniversalTaskContract(contract).ok, true);
  const graph = runtime.buildEnterpriseExecutionGraph({ contract, taskId: 'fixture' });
  assert.equal(runtime.validateEnterpriseExecutionGraph(graph).ok, true);
  assert.equal(runtime.validateEnterpriseToolManifest({}).ok, false);
  assert.equal(tools.validateManifest({}).ok, false);
  assert.equal(cira.validateCiraCognitiveTaskEnvelope({}).ok, false);
  assert.equal(usage.calculateTextTokens('¡Hola!', 'gpt-4'), 3);
  assert.equal(compile.mock.callCount(), 5);
  assert.equal(open.mock.callCount(), 1);
});

test('failed builds stay retryable and do not block the remaining components', t => {
  const fail = () => { throw new Error('synthetic failure'); };
  t.mock.method(Ajv.prototype, 'compile').mock.mockImplementationOnce(fail);
  t.mock.method(tiktoken, 'encoding_for_model').mock.mockImplementationOnce(fail);
  const { warmChatRuntime, usage } = coldRuntime(t);
  assert.deepEqual(warmChatRuntime(usage), ['task_contract', 'text_encoder']);
  const task = require('../src/services/agents/universal-task-contract');
  assert.equal(task.validateUniversalTaskContract({}).ok, false);
  assert.equal(usage.calculateTextTokens('¡Hola!'), 3);
  assert.deepEqual(warmChatRuntime(usage), []);
});

test('API startup places warmup after RBAC and before accepting traffic', () => {
  const source = readFileSync(require.resolve('../index.js'), 'utf8');
  const start = source.indexOf('async function startServer(');
  const rbac = source.indexOf('await rbacBootstrap.bootstrap()', start);
  const warm = source.indexOf('warmChatRuntime(');
  const listen = source.indexOf('const server = app.listen(', start);
  assert.ok(start >= 0 && start < rbac && rbac < warm && warm < listen);
});
