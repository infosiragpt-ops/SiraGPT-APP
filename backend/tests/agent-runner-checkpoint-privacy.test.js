'use strict';

// Real document loop and isolated local storage. The model, memory and tool
// are deterministic in-process fakes; no provider or database is contacted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runAgentLoop } = require('../src/services/agent-runner/loop');
const { createScriptedClient } = require('../src/services/agent-runner/evals/scripted-llm');
const { persistSessionCheckpointClosed: persist, hydrateSessionCheckpointClosed: read } =
  require('../src/services/agent-runner/engine-3h62');

const question = content => ({ role: 'user', content });
const listFiles = {
  type: 'function',
  function: {
    name: 'list_files',
    description: 'List folder',
    parameters: {
      type: 'object', properties: { path: { type: 'string' } },
      required: ['path'], additionalProperties: false,
    },
  },
};

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'document-turn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(t, onRequest) {
  const storage = { root: tempRoot(t), sessionKey: 'qa-turn' };
  const events = [], requests = [], effects = [], memory = [];
  const client = createScriptedClient([
    { toolCalls: [{ name: 'list_files', args: { path: 'uploads' } }] },
    { content: 'DEMO_ANSWER' },
  ]);
  const reply = client.chat.completions.create;
  client.chat.completions.create = async (req, options) => {
    requests.push(structuredClone(req.messages));
    onRequest?.();
    return reply(req, options);
  };
  const run = options => runAgentLoop({
    client, model: 'deepseek-v4-flash', tools: [listFiles], messages: [question('LIVE_DEMO')],
    executors: { list_files: async args => { effects.push(args.path); return 'OK: RESULT_DEMO'; } },
    memoryRetrieve: async args => { memory.push(args.query); return []; },
    threadId: storage.sessionKey, persistRoot: storage.root, maxIterations: 3,
    onEvent: event => events.push(event),
    ...options,
  });
  const seed = stoppedReason => persist({
    ...storage, state: { messages: [question('OLD_DEMO')], steps: [{ text: 'OLD_DEMO' }], stoppedReason },
  });
  return { events, requests, effects, memory, run, seed, peek: () => read(storage) };
}

for (const [name, state, context] of [
  ['no identity', 'final', {}],
  ['an unbound record even when current actor and chat IDs exist', 'final', { userId: 'qa-user', chatId: 'qa-chat' }],
  ['a cancelled turn', 'cancelled', { userId: 'qa-user', chatId: 'qa-chat' }],
  ['a missing record', null, {}],
]) {
  test('a thread lease cannot hydrate empty input from ' + name, async t => {
    const f = fixture(t);
    if (state) f.seed(state);
    const messages = [];
    const result = await f.run({ messages, ...context });
    assert.deepEqual([f.requests, f.effects, f.memory, messages], [[], [], [], []]);
    assert.equal(result.stoppedReason, 'checkpoint_unavailable');
    assert.equal(result.canResume, false);
    assert.equal(result.usage.attempts, 0);
    assert.deepEqual(f.events.map(e => [e.type, e.code, e.retryable]), [['error', 'checkpoint_unavailable', false]]);
    assert.doesNotMatch(JSON.stringify([f.events, result]), /OLD_DEMO/);
    assert.equal(f.peek().state?.stoppedReason ?? null, state);
  });
}

test('explicit legacy resume never restarts work or consults current memory', async t => {
  const f = fixture(t);
  const messages = [question('LIVE_DEMO')];
  const result = await f.run({ userId: 'qa-user', chatId: 'qa-chat', resumeFrom: 'qa-previous', messages });
  assert.deepEqual([f.requests, f.effects, f.memory], [[], [], []]);
  assert.deepEqual(messages, [question('LIVE_DEMO')]);
  assert.equal(result.errorCode, 'checkpoint_unavailable');
  assert.equal(result.canResume, false);
  assert.equal(result.usage.attempts, 0);
  assert.equal(f.peek().hydrated, false);
});

test('a prior Stop wins without touching input, the lease or old storage', async t => {
  const f = fixture(t);
  f.seed('final');
  const messages = [];
  const before = f.peek();
  let leases = 0, cleanups = 0;
  const kv = { get() { leases++; }, set() { leases++; } };
  await assert.rejects(f.run({
    signal: AbortSignal.abort(), messages, kv, resumeFrom: 'qa-id',
    onCleanup: () => { cleanups++; },
  }), { name: 'AbortError' });
  assert.deepEqual([f.requests, f.effects, f.memory, messages], [[], [], [], []]);
  assert.equal(leases, 0);
  assert.equal(cleanups, 1);
  assert.deepEqual(f.peek(), before);
  assert.equal(f.events.filter(e => e.type === 'cancelled').length, 1);
  assert.equal(f.events.filter(e => e.type === 'error').length, 0);
});

test('Stop after dispatch cannot leave a partial transcript on disk', async t => {
  const ctl = new AbortController();
  const f = fixture(t, () => ctl.abort());
  await assert.rejects(f.run({ signal: ctl.signal }), { name: 'AbortError' });
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.effects, []);
  assert.equal(f.peek().hydrated, false);
  assert.equal(f.events.filter(e => e.type === 'cancelled').length, 1);
});

test('a current scoped request sends its own input and keeps only a completion marker', async t => {
  const f = fixture(t);
  f.seed('cancelled');
  const result = await f.run({ userId: 'qa-user', chatId: 'qa-chat', resumeFrom: null });
  assert.equal(result.stoppedReason, 'final');
  assert.equal(result.canResume, false);
  assert.deepEqual(f.effects, ['uploads']);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.memory, ['LIVE_DEMO']);
  assert.match(JSON.stringify(f.requests), /LIVE_DEMO/);
  assert.doesNotMatch(JSON.stringify([f.requests, f.events, result]), /OLD_DEMO/);
  assert.deepEqual(f.peek().state, { stoppedReason: 'final', canResume: false });
});

test('unthreaded document turns retain live input and declared tools', async t => {
  const f = fixture(t);
  const result = await f.run({ threadId: null });
  assert.equal(result.finalText, 'DEMO_ANSWER');
  assert.equal(result.canResume, false);
  assert.deepEqual(f.effects, ['uploads']);
  assert.equal(f.requests.length, 2);
  assert.equal(f.peek().hydrated, false);
});

test('explicit reads require the original key despite legacy filename normalization or truncation', t => {
  const root = tempRoot(t);
  for (const [sessionKey, otherKey] of [
    ['qa:document', 'qa_document'],
    ['qa'.repeat(40) + 'A', 'qa'.repeat(40) + 'B'],
  ]) {
    const state = { stoppedReason: 'final' };
    assert.equal(persist({ sessionKey, root, state }).persisted, true);
    assert.deepEqual(read({ sessionKey, root }).state, state);
    const miss = read({ sessionKey: otherKey, root });
    assert.equal(miss.hydrated, false);
    assert.equal(miss.state, null);
  }
  assert.equal(persist({ sessionKey: {}, root, state: {} }).persisted, false);
  assert.equal(read({ sessionKey: {}, root }).hydrated, false);
});

test('explicit Map and object reads require their own matching record, never a stale fallback', t => {
  const root = tempRoot(t);
  const sessionKey = 'qa-key';
  const state = { stoppedReason: 'final' };
  for (const store of [new Map(), {}]) {
    const args = { root, sessionKey, store };
    persist({ ...args, state });
    assert.equal(read(args).source, 'store');
    assert.deepEqual(read(args).state, state);
    for (const value of [{ sessionKey: 'qa-other', state }, { state }, Object.create({ sessionKey, state })]) {
      if (store instanceof Map) store.set(sessionKey, value);
      else store[sessionKey] = value;
      assert.equal(read(args).hydrated, false);
      assert.equal(read(args).state, null);
    }
  }
  const inherited = Object.create({ parent: { sessionKey: 'parent', state } });
  assert.equal(read({ root, sessionKey: 'parent', store: inherited }).hydrated, false);
});
