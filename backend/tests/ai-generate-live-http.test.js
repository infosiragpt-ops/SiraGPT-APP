'use strict';

// A page that was not there when an answer began (a reload, another device)
// opens the chat and shows it from the start. Nothing is asked twice.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, parseStream, assertTerminal } = require('./helpers/generate-http-app');
const { openLiveTurn, findLiveTurn } = require('../src/services/ai/live-turns');

const arrive = { 'x-stream-view': 'arrive' };
const types = (output) => output.frames.map(frame => frame.type).filter(Boolean);

describe('the answer being written in a chat', () => {
  let h;
  before(async () => { h = await generateHttpApp(); });
  after(async () => {
    await h.close();
    assert.deepEqual(h.unexpected, []);
  });

  const open = async (chatId = 'chat-1') => (await h.api('/api/chats/' + chatId)).json();

  // Holds the model after its first words, until `gate` opens.
  async function writing(body, { signal } = {}) {
    const reply = h.control.reply;
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    h.control.reply = async (turnControl) => {
      const { frame, send } = turnControl;
      frame({ type: 'reasoning_delta', reasoning: 'Primero leo ' });
      frame({ type: 'reasoning_delta', reasoning: 'la fuente.' });
      frame({ type: 'reasoning_done', durationMs: 20 });
      send('El atlas ');
      send('confirma ');
      started.resolve(turnControl.signal);
      await gate.promise;
      send('el valor de 71.');
      return 'El atlas confirma el valor de 71.';
    };
    const response = await h.generate(body, undefined, signal);
    const running = await started.promise;
    return { response, running, finish: gate.resolve, restore: () => { gate.resolve(); h.control.reply = reply; } };
  }

  test('its question, its steps and its text reach a page that arrives late, and the rest as it is written', async () => {
    const body = turn('late-page');
    const generations = h.generations.length;
    const own = await writing(body);
    try {
      const { chat, live } = await open();
      assert.equal(chat.id, 'chat-1');
      assert.ok(!chat.messages.some(message => message.content === body.prompt), 'the question is saved with its answer');
      assert.deepEqual(live.request, body);
      assert.equal(live.replay, 'get');
      assert.equal(live.cursor, own.response.headers.get('x-stream-id') + ':0');
      assert.ok(live.elapsedMs >= 0 && live.elapsedMs < 60_000);

      const late = await h.replay('chat-1', live.cursor, { headers: arrive });
      assert.equal(late.status, 200);
      own.finish();
      const [first, second] = await Promise.all([own.response.text(), late.text()].map(async raw => parseStream(await raw)));
      for (const output of [first, second]) {
        assertTerminal(output);
        assert.equal(output.text, 'El atlas confirma el valor de 71.');
      }
      // The same steps, once each: the preparation too, which wrote no text.
      assert.ok(types(second).includes('stage'), types(second).join());
      const thought = second.frames.filter(frame => frame.type === 'reasoning_delta');
      assert.deepEqual(thought.map(frame => frame.reasoning), ['Primero leo la fuente.']);
      assert.equal(second.frames.filter(frame => frame.type === 'reasoning_done').length, 1);
      assert.deepEqual(second.frames.filter(frame => frame.content).map(frame => [frame.replace === true, frame.content]),
        [[true, 'El atlas confirma '], [false, 'el valor de 71.']]);
      assert.equal(h.generations.length, generations + 1);
      const after = await open();
      assert.equal(after.live, undefined);
      assert.ok(after.chat.messages.some(message => message.content === body.prompt));
    } finally { own.restore(); }
  });

  test('an answer of more than a minute ends with its last mark, for every page', async (t) => {
    const body = turn('long-answer', { chatId: 'chat-long' });
    h.db.chats.add('chat-long');
    const own = await writing(body);
    try {
      const { live } = await open('chat-long');
      const late = await h.replay('chat-long', live.cursor, { headers: arrive });
      const now = Date.now;
      t.mock.method(Date, 'now', () => now() + 75_000);
      own.finish();
      for (const raw of await Promise.all([own.response.text(), late.text()])) {
        const output = parseStream(raw);
        assertTerminal(output);
        assert.equal(output.text, 'El atlas confirma el valor de 71.');
      }
    } finally { own.restore(); }
  });

  test('it goes on without its page, and the page that comes back follows it to the end', async () => {
    const body = turn('closed-page', { chatId: 'chat-2' });
    h.db.chats.add('chat-2');
    const page = new AbortController();
    const own = await writing(body, { signal: page.signal });
    try {
      page.abort();
      await own.response.text().catch(() => {});
      const { live } = await open('chat-2');
      const back = await h.replay('chat-2', live.cursor, { headers: arrive });
      own.finish();
      const output = parseStream(await back.text());
      assertTerminal(output);
      assert.equal(output.text, 'El atlas confirma el valor de 71.');
      assert.equal(own.running.aborted, false);
      assert.deepEqual(h.db.rows.filter(row => row.chatId === 'chat-2').map(row => row.role), ['USER', 'ASSISTANT']);
    } finally { own.restore(); }
  });

  test('a page that comes back with a position does not get its steps again', async () => {
    const body = turn('cut-page', { chatId: 'chat-3' });
    h.db.chats.add('chat-3');
    const own = await writing(body);
    try {
      const sid = own.response.headers.get('x-stream-id');
      const again = await h.replay('chat-3', sid + ':1');
      own.finish();
      const output = parseStream(await again.text());
      assertTerminal(output);
      assert.ok(output.text.endsWith('confirma el valor de 71.'));
      assert.ok(!types(output).includes('reasoning_delta'), types(output).join());
      await own.response.text();
    } finally { own.restore(); }
  });

  test('the page that arrives can stop it, for every page', async () => {
    const body = turn('stopped-elsewhere', { chatId: 'chat-4' });
    h.db.chats.add('chat-4');
    const own = await writing(body);
    try {
      const { live } = await open('chat-4');
      const late = await h.replay('chat-4', live.cursor, { headers: arrive });
      const stop = await h.post('/api/ai/stop-stream', {
        streamId: live.request.streamId, chatId: 'chat-4', idempotencyKey: live.request.idempotencyKey, scope: 'chat',
      });
      assert.equal(stop.status, 200);
      assert.equal(own.running.aborted, true);
      own.finish();
      for (const raw of await Promise.all([own.response.text(), late.text()])) {
        const output = parseStream(raw);
        assert.ok(types(output).includes('turn_stopped'), raw.slice(-300));
        assert.ok(!output.text.includes('71'));
      }
      assert.equal((await open('chat-4')).live, undefined);
    } finally { own.restore(); }
  });

  test('a failure closes it for every page and leaves nothing being written', async () => {
    const body = turn('failed', { chatId: 'chat-5' });
    h.db.chats.add('chat-5');
    const reply = h.control.reply;
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    h.control.reply = async ({ send, fail }) => {
      send('Media ');
      started.resolve();
      await gate.promise;
      fail({ message: 'El modelo no pudo responder.', code: 'provider_failure', recovered: false });
      return '';
    };
    try {
      const own = await h.generate(body);
      await started.promise;
      const { live } = await open('chat-5');
      const late = await h.replay('chat-5', live.cursor, { headers: arrive });
      gate.resolve();
      for (const raw of await Promise.all([own.text(), late.text()])) {
        assert.ok(parseStream(raw).frames.some(frame => frame.type === 'error' && frame.error === 'El modelo no pudo responder.'), raw.slice(-300));
      }
      assert.equal((await open('chat-5')).live, undefined);
    } finally {
      gate.resolve();
      h.control.reply = reply;
    }
  });
});

test('it belongs to one person and one chat, the latest is shown, and an old step is dropped before memory grows', () => {
  const at = { userId: 'a', chatId: 'c', request: {}, cursor: 's:0', replay: 'get' };
  const first = openLiveTurn(at);
  const second = openLiveTurn(at);
  assert.equal(findLiveTurn('a', 'c'), second);
  assert.equal(findLiveTurn('b', 'c'), null);
  assert.equal(findLiveTurn('a', 'd'), null);
  second.close();
  second.close();
  assert.equal(findLiveTurn('a', 'c'), first);

  const put = (value) => first.record(`data: ${JSON.stringify(value)}\n\n`);
  const frames = () => first.story('s:9').split('\n\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
  put({ type: 'start', at: 1 });
  first.record(': ping\n\n');
  first.record('id: s:1\n');
  first.record('data: [DONE]\n\n');
  put({ type: 'stage', stageId: 'x', step: 'tool_call', label: 'Leo' });
  for (const detail of ['1', '2', '3']) put({ type: 'stage', stageId: 'x', step: 'tool_progress', detail });
  put({ type: 'tool_call_delta', index: 0, name: 'web_search', argsDelta: '{"q"' });
  put({ type: 'tool_call_delta', index: 0, argsDelta: ':"sol"}' });
  put({ type: 'tool_call_delta', index: 1, argsDelta: '{}' });
  assert.deepEqual(frames(), [
    { type: 'stage', stageId: 'x', step: 'tool_call', label: 'Leo' },
    { type: 'stage', stageId: 'x', step: 'tool_progress', detail: '3' },
    { type: 'tool_call_delta', index: 0, name: 'web_search', argsDelta: '{"q":"sol"}' },
    { type: 'tool_call_delta', index: 1, argsDelta: '{}' },
  ]);
  for (let n = 0; n < 30; n += 1) put({ type: 'tool_result', n, result: 'x'.repeat(100_000) });
  const kept = frames().filter(frame => frame.type === 'tool_result').map(frame => frame.n);
  assert.ok(kept.length < 25 && kept.at(-1) === 29, kept.join());
  put({ content: 'uno' });
  put({ content: ' dos' });
  put({ replace: true, content: 'tres' });
  assert.equal(first.story('s:9').split('\n\n').at(-2), 'id: s:9\ndata: {"replace":true,"content":"tres"}');
  first.close();
  assert.equal(findLiveTurn('a', 'c'), null);
});
