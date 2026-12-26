'use strict';

// A chat got the red dot of a failed task («Hola», 2026-12-24) although its
// answer was there: the agent loop had stopped without one, the plain stream
// wrote it, and the message still kept the failure of the first attempt. The
// real /api/ai/generate runs here; the model, account and database are local.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, parseStream } = require('./helpers/generate-http-app');
const { publicAgentMetadata, terminalStatus } = require('../src/services/agent-harness/trace-values');

const PROMPT = 'Busca en internet el precio del cobre y calcula cuánto cuestan 3 toneladas';
const step = { choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [
  { id: 'call-1', type: 'function', function: { name: 'run_javascript', arguments: '{"code":"3 * 9500"}' } },
] } }] };

const broken = status => { throw Object.assign(new Error(status === 402 ? 'Insufficient credits' : 'upstream error'), { status }); };

async function open(t, loop) {
  const asked = [];
  const h = await generateHttpApp(() => {}, { completion: async request => {
    if (/^You write the web search/.test(request.messages[0].content)) return { choices: [{ message: { content: 'SEARCH: precio del cobre' } }] };
    asked.push(request);
    return loop(asked.length);
  } });
  t.after(() => h.close());
  const ask = async key => {
    const res = await h.generate(turn(key, { prompt: PROMPT, webSearchMode: 'auto' }));
    const output = parseStream(await res.text());
    return { ...output, saved: h.db.rows.at(-1), closings: output.frames.filter(frame => frame.type === 'agent_done') };
  };
  return { ...h, asked, ask };
}

test('the turn is not a failure when another answer replaced the discarded one', async t => {
  const h = await open(t, turns => turns === 1 ? step : broken(500));
  h.control.reply = async ({ send }) => { send('Son 28 500 dólares.'); return 'Son 28 500 dólares.'; };
  const { frames, text, closings, saved } = await h.ask('replaced');
  assert.equal(text, 'Son 28 500 dólares.');
  assert.deepEqual(closings.map(({ status, stoppedReason }) => ({ status, stoppedReason })), [{ status: 'completed', stoppedReason: 'completed' }]);
  // The person never sees «No se pudo completar la tarea» while the answer is being written.
  assert.ok(frames.indexOf(closings[0]) > frames.findIndex(frame => frame.content === 'Son 28 500 dólares.'));
  assert.equal(publicAgentMetadata(saved.agentMetadata).status, 'completed');
  assert.ok(saved.agentMetadata.steps.length, 'and its steps stay with the message');
});

test('a turn that nobody answered is still a failure', async t => {
  let loop = 500;
  const h = await open(t, turns => turns % 2 ? step : broken(loop));
  // The plain answer fails too.
  h.control.reply = async ({ fail }) => { fail({ code: 'E_PROVIDER', message: 'El modelo no pudo responder.' }); return 'El modelo no pudo responder.'; };
  const both = await h.ask('both');
  assert.deepEqual(both.closings.map(({ status }) => status), ['failed']);
  assert.equal(both.saved.content, 'El modelo no pudo responder.');
  assert.equal(both.saved.agentMetadata.status, 'failed');
  // The model has no balance: nothing else is tried.
  loop = 402;
  h.control.reply = async () => assert.fail('no second model');
  const empty = await h.ask('empty');
  assert.deepEqual(empty.closings.map(({ status }) => status), ['failed']);
  assert.equal(empty.saved.agentMetadata.status, 'failed');
});

test('work handed to the background or to the person is not a failure', () => {
  // «Te aviso aquí cuando termine» said «No se pudo completar la tarea» above it.
  assert.equal(terminalStatus({ stoppedReason: 'media_delivery_handoff' }), 'completed');
  assert.equal(terminalStatus({ stoppedReason: 'github_connection_required' }), 'completed');
  assert.equal(terminalStatus({ stoppedReason: 'media_delivery_handoff', interrupted: true }), 'interrupted');
  assert.equal(terminalStatus({ stoppedReason: 'something_new' }), 'failed', 'an unknown ending still needs evidence');
});

test('Stop while the second answer is being written leaves an interrupted turn', async t => {
  const h = await open(t, turns => turns === 1 ? step : broken(500));
  h.control.reply = async ({ send, signal }) => {
    send('Son 28');
    const stop = await h.api('/api/ai/stop-stream', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ streamId: 'stream-stopped', chatId: 'chat-1' }) });
    assert.equal(stop.status, 200);
    signal.throwIfAborted();
  };
  const { saved, closings } = await h.ask('stopped');
  assert.equal(saved.metadata.stoppedByUser, true);
  assert.equal(saved.agentMetadata.status, 'interrupted');
  assert.deepEqual(closings, []);
});
