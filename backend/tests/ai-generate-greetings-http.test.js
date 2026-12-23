'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { codingHttpApp, codingBody, initial } = require('./helpers/coding-http-app');

// Real /api/ai/generate admission, routing, response and resume protocol.
// Stream provider, account, database and bound workspace are local fixtures.
test('a greeting stays direct with a project or search selected and a reconnect replays only the answer', async t => {
  const h = await codingHttpApp();
  t.after(() => h.close());
  const home = process.env.SIRAGPT_LATENCY_DIR;
  assert.ok(home);
  const read = fs.readFileSync;
  const modules = require('node:module');
  const load = modules._load;
  const dispatchers = [];
  t.mock.method(modules, '_load', function (name, parent, ...args) {
    if (parent?.filename?.endsWith('/src/routes/ai.js') &&
        ['../services/github/github-chat-turn', '../services/agentic-chat-stream', '../services/agent-runner'].includes(name)) {
      dispatchers.push(name);
    }
    return load.call(this, name, parent, ...args);
  });
  let historyReads = 0;
  const memoryAdapter = require('../src/orchestration/gateway-adapter').getMemoryAdapter();
  const memoryLookup = t.mock.method(memoryAdapter, 'buildMemoryPrompt', async () => 'Nombre privado ficticio');
  t.mock.method(fs, 'readFileSync', function (file, ...args) {
    if (typeof file === 'string' && path.dirname(file) === home) historyReads++;
    return read(file, ...args);
  });
  const answer = 'Hola. ¿Qué quieres hacer hoy?';
  h.control.reply = async ({ send }) => { send(answer); return answer; };
  const cases = [
    ['chat', 'auto', 'Hola'],
    ['coding', 'auto', '¡Hola!'],
    ['chat', 'dedicated', 'Gracias'],
    ['coding', 'dedicated', 'hola!'],
  ];

  for (const [index, [workspaceMode, webSearchMode, prompt]] of cases.entries()) {
    const body = codingBody('greet-' + index, { workspaceMode, webSearchMode, prompt });
    let cursor;
    for (const replay of [false, true]) {
      const response = await h.generate(body, cursor);
      assert.equal(response.status, 200);
      const lines = (await response.text()).split('\n');
      const frames = lines.filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
      assert.equal(lines.filter(line => line === 'data: [DONE]').length, 1);
      assert.equal(frames.filter(frame => frame.content === answer).length, 1);
      assert.equal(frames.some(frame => /^(tool_|agent_start|coding_workspace|permission_request|web_sources)/.test(frame.type)), false);
      if (!replay) {
        cursor = lines.find(line => line.startsWith('id: '))?.slice(4);
        assert.ok(cursor);
      }
      assert.equal(h.generations.length, index + 1);
      assert.equal(h.generations.at(-1).tools, 'none');
      assert.equal(h.generations.at(-1).context.includes('Enterprise runtime profile (policy summary'), false, 'direct turns do not ask the model to plan a workflow');
      assert.equal(frames.some(frame => frame.type === 'stage' && (frame.stage === 'planning' || frame.tool === 'plan')), false);
      assert.equal(h.db.rows.length, (index + 1) * 2);
      assert.equal(h.db.rows.at(-1).content, answer);
      assert.equal(h.counts.quota, index + 1);
      assert.equal(h.counts.usage, index + 1);
    }
  }
  assert.deepEqual(dispatchers, [], 'a greeting should not enter a tool or workspace dispatcher');
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.effects, []);
  assert.deepEqual(h.failures, []);
  assert.deepEqual(h.unexpected, []);
  assert.equal(fs.readFileSync(h.file, 'utf8'), initial);
  assert.equal(historyReads, 0, 'a live stream must not rescan historic samples');
  assert.equal(memoryLookup.mock.callCount(), 0, 'greetings must not wait for the remote memory index');
  assert.ok(h.generations.every(turn => !turn.context.includes('Nombre privado ficticio')));
  const { readLatencyRingClosed } = require('../src/services/agent-runner/engine-3h64');
  const stats = readLatencyRingClosed({ dir: home });
  assert.equal(stats.firstTokenMs.count, cases.length);
  assert.equal(stats.turnEndMs.count, cases.length);
});
