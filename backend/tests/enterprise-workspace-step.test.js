'use strict';

const { test } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const express = require('express');
const { responseCompression } = require('../src/middleware/response-compression');
const { createWorkspaceStep, prepareStep } = require('../src/services/agents/workspace-step');

const question = {
  agent: 'builder', mode: 'build', tools: ['read', 'write'],
  messages: [{ role: 'system', content: 'Ayuda con el proyecto.' }, { role: 'user', content: 'Crea una ficha de ejemplo.' }],
};
const call = {
  id: 'call_02', type: 'function', function: { name: 'write', arguments: '{"file_path":"ficha.md","content":"Nimbo"}' },
};
const turn = [
  { choices: [{ delta: { reasoning_content: 'private-thought', content: 'Crea' }, index: 0 }] },
  { choices: [{ delta: { content: 'ndo', tool_calls: [{ index: 0, id: call.id, function: { name: 'wri', arguments: '{"file_' } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'te', arguments: call.function.arguments.slice(7) } }] }, finish_reason: 'tool_calls' }] },
  { choices: [], usage: { prompt_tokens: 7, completion_tokens: 12, total_tokens: 19 } },
];
const recordable = [
  { choices: [{ delta: { content: 'Nimbo 42' }, finish_reason: 'stop' }] },
  turn.at(-1),
];
const fakeRole = { enabled: true, tierEligible: true, model: 'model-test', maxTokens: 480 };
const strict = { redirect: 'error', headers: { 'Content-Type': 'application/json' }, method: 'POST' };

async function fixture(t, changes = {}) {
  const calls = [];
  const records = [];
  const app = express();
  app.use(responseCompression(), express.json());
  app.post('/step', (req, _res, next) => {
    if (!changes.anonymous) req.user = { id: 'owner-02' };
    next();
  }, createWorkspaceStep({
    configFor: tier => ({ ...fakeRole, ...changes.config, tier }),
    complete: async (options, transport) => {
      calls.push({ options, transport });
      if (changes.provider) return changes.provider(transport);
      return changes.frames || turn;
    },
    record: async entry => {
      records.push(entry);
      if (changes.failRecord) throw Error('synthetic-ledger-error');
    },
    timeoutMs: changes.timeoutMs,
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const send = (body = question, signal) => fetch('http://127.0.0.1:' + server.address().port + '/step',
    { ...strict, body: JSON.stringify(body), signal });
  return { calls, records, send };
}

function events(text) {
  return text.trim().split('\n\n').map(frame => JSON.parse(frame.slice(6)));
}

test('a fragmented function call is validated and accounted once before release', async t => {
  const f = await fixture(t);
  const response = await f.send();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.equal(response.headers.get('content-encoding'), null);
  const output = await response.text();
  assert.doesNotMatch(output, /private-thought|model-test|prompt_tokens/);
  assert.deepEqual(events(output), [
    { type: 'token', seq: 1, text: 'Crea' },
    { type: 'token', seq: 2, text: 'ndo' },
    { type: 'complete', seq: 3, calls: [call] },
  ]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].options.tools.map(t => t.function.name), ['read', 'write']);
  assert.equal(f.calls[0].options.max_tokens, 480);
  assert.equal(f.calls[0].transport.maxRetries, 0);
  assert.deepEqual(f.records, [{ userId: 'owner-02', model: 'model-test', tokens: 19 }]);
});

test('planning steps carry no tools, and complete with a single terminal event', async t => {
  const f = await fixture(t, { frames: recordable });
  const r = await f.send({ ...question, mode: 'plan', tools: [] });
  assert.deepEqual(events(await r.text()).at(-1), { seq: 2, type: 'complete', calls: [] });
  assert.equal(f.calls[0].options.tools, undefined);
});

test('rejects invalid identity, disabled configuration and unsupported clients before provider I/O', async t => {
  for (const [changes, status] of [[{ anonymous: true }, 401], [{ config: { enabled: false } }, 503], [{ config: { tierEligible: false } }, 503]]) {
    const f = await fixture(t, changes);
    const r = await f.send();
    assert.equal(r.status, status);
    await r.body.cancel();
    assert.equal(f.calls.length, 0);
    assert.equal(f.records.length, 0);
  }
  const f = await fixture(t);
  for (const other of [
    { userId: 'other' }, { model: 'override' }, { url: 'https://example.invalid/' },
    { agent: '__proto__' }, { agent: 'researcher' }, { mode: 'plan' }, { tools: ['bash'] },
    { tools: ['read', 'read'] }, { messages: [...question.messages, { role: 'system', content: 'again' }] },
  ]) {
    const r = await f.send({ ...question, ...other });
    assert.equal(r.status, 400);
    await r.body.cancel();
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.records.length, 0);
});

test('assistant and observation histories stay paired and cannot change function scope', () => {
  const assistant = { role: 'assistant', content: 'Paso previo', tool_calls: [call] };
  const result = { role: 'tool', tool_call_id: call.id, content: 'Archivo guardado.' };
  const replay = (...extra) => prepareStep({ ...question, messages: [...question.messages, ...extra] });
  assert.ok(replay(assistant, result));
  assert.equal(replay(result), null);
  assert.equal(replay(assistant), null);
  assert.equal(replay(assistant, result, assistant, result), null);
  assert.equal(replay(assistant, { ...result, tool_call_id: 'other' }), null);
  assert.equal(replay({ ...assistant, tool_calls: [{ ...call, function: { name: 'read', arguments: '{"content":"bad"}' } }] }, result), null);
});

test('disconnect, invalid finish reason, truncated arguments or an accounting failure release no tools', async t => {
  const badCalls = [...turn.slice(0, 2), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }, turn.at(-1)];
  for (const changes of [
    { frames: turn.slice(0, 2) }, { frames: turn.slice(0, 3) }, { frames: badCalls },
    { frames: [{ choices: [{ delta: { tool_calls: [{ ...call, index: 0 }] }, finish_reason: 'length' }] }, turn.at(-1)] },
    { frames: [{ choices: [{ delta: { tool_calls: [{ ...call, index: 7 }] }, finish_reason: 'tool_calls' }] }, turn.at(-1)] },
    { failRecord: true }, { provider: async () => { throw Error('private-provider-detail'); } },
  ]) {
    const f = await fixture(t, changes);
    const text = await (await f.send()).text();
    assert.doesNotMatch(text, /complete"|ficha\.md|synthetic-ledger-error|private-provider-detail/);
    assert.equal(events(text).at(-1).type, 'error');
    assert.equal(f.calls.length, 1);
    assert.equal(f.records.length, changes.failRecord ? 1 : 0);
  }
});

test('closing the actual HTTP client cancels the upstream and releases no late work', { timeout: 8000 }, async t => {
  const stop = new AbortController();
  let stopped;
  const halted = new Promise(resolve => { stopped = resolve; });
  const f = await fixture(t, {
    provider: async function* ({ signal }) {
      signal.addEventListener('abort', stopped, { once: true });
      yield turn[0];
      await halted;
      yield* turn.slice(1);
    },
  });
  const response = await f.send(question, stop.signal);
  const reader = response.body.getReader();
  const chunk = await reader.read();
  assert.match(new TextDecoder().decode(chunk.value), /Crea/);
  stop.abort();
  await halted;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls[0].transport.signal.aborted, true);
  assert.equal(f.records.length, 0);
});

test('a stalled model is cut off even if its adapter ignores the signal', { timeout: 8000 }, async t => {
  const f = await fixture(t, { timeoutMs: 35, provider: async () => new Promise(() => {}) });
  const data = events(await (await f.send()).text());
  assert.deepEqual(data, [{ type: 'error', code: 'timeout', seq: 1 }]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].transport.signal.aborted, true);
  assert.equal(f.records.length, 0);
});

test('the mounted route authenticates then gates the next step by calls or tokens before reaching the provider', async t => {
  // Exercise the real Express router, quota middleware, counters and
  // recordApiUsage transaction shape. No database or provider is contacted.
  const records = [];
  let invocations = 0;
  const user = { id: 'fixture-user', plan: 'PRO', monthlyLimit: 19, apiUsage: 0 };
  const database = {
    apiUsage: {
      create: ({ data }) => ({ data }),
      count: ({ where }) => {
        assert.equal(where.userId, user.id);
        return records.length;
      },
    },
    user: { update: args => args },
    $transaction: async ([{ data }, update]) => {
      assert.equal(update.where.id, data.userId);
      assert.equal(data.userId, user.id);
      assert.equal(update.data.apiUsage.increment, data.tokens);
      records.push(data);
      user.apiUsage += data.tokens;
      return [data, { ...user }];
    },
  };
  function replace(name, exports) {
    const path = require.resolve(name);
    const saved = require.cache[path];
    t.after(() => {
      if (saved) require.cache[path] = saved;
      else delete require.cache[path];
    });
    if (exports) require.cache[path] = { id: path, filename: path, loaded: true, exports };
    else delete require.cache[path];
  }
  replace('../src/config/database', database);
  replace('../src/services/observability/posthog', { capturePostHogEvent() {} });
  replace('../src/middleware/auth', {
    authenticateToken(req, res, next) {
      if (req.headers.authorization !== 'Bearer fixture') return res.sendStatus(401);
      req.user = { ...user };
      next();
    },
  });
  replace('../src/middleware/agent-access', { authenticateAgent: (_req, res) => res.sendStatus(403) });
  replace('../src/services/react-agent', {});
  replace('../src/services/agents/executor', {});
  replace('../src/services/rag-service', {});
  replace('../src/services/skills', {});
  replace('../src/services/agents/workspace-step', {
    createWorkspaceStep: () => createWorkspaceStep({
      configFor: () => fakeRole,
      complete: async () => { invocations++; return recordable; },
    }),
  });
  replace('../src/middleware/enforce-plan-quota');
  replace('../src/routes/agent');
  const app = express();
  app.use(express.json());
  app.use('/api/agent', require('../src/routes/agent'));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const send = (auth = 'Bearer fixture') => fetch('http://127.0.0.1:' + server.address().port + '/api/agent/workspace-step', {
    ...strict, headers: { ...strict.headers, Authorization: auth }, body: JSON.stringify(question),
  });
  assert.equal((await send('')).status, 401);
  assert.equal(invocations, 0);
  const paid = await send();
  assert.equal(events(await paid.text()).at(-1).type, 'complete');
  assert.equal(paid.headers.get('x-plan-quota-kind'), 'tokens');
  assert.equal(user.apiUsage, 19);
  assert.equal(records.length, 1);
  assert.equal((await send()).status, 429);
  assert.equal(invocations, 1);

  user.plan = 'FREE';
  records.length = 0;
  for (let i = 0; i < 3; i++) {
    const allowed = await send();
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('x-plan-quota-kind'), 'calls');
    assert.equal(allowed.headers.get('x-plan-quota-used'), String(i));
    assert.equal(events(await allowed.text()).at(-1).type, 'complete');
  }
  assert.equal((await send()).status, 429);
  assert.equal(records.length, 3);
  assert.equal(invocations, 4);
});
