'use strict';

// Messages written while their chat was working. With no page they leave from
// the server, in order, and never twice.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createChatQueue } = require('../src/services/chat-queue');

const settle = () => new Promise((resolve) => setImmediate(resolve));
const who = { userId: 'ana', chatId: 'chat-1' };
const ask = (key) => ({ to: 'answer', request: { idempotencyKey: key, chatId: 'chat-1', prompt: 'Pregunta ' + key } });

function scene({ working = true } = {}) {
  const s = { time: 1_000_000, working, sent: [], history: new Set(), answers: {}, timers: 0, busy: null };
  let tick = null;
  s.queue = createChatQueue({
    busy: async () => { if (s.working === 'unknown') throw new Error('database'); return s.working; },
    find: async ({ key }) => (s.history.has(key) ? 'done' : null),
    now: () => s.time,
    every: (fn) => { tick = fn; s.timers += 1; return s.timers; },
    stop: () => { tick = null; },
    pause: async () => { s.time += 15_000; },
  });
  // What the page of these messages would have asked for.
  s.send = async (request) => {
    const key = request.idempotencyKey;
    s.sent.push(key);
    const answer = await (s.answers[key]?.(request) ?? {});
    if (!answer.failed && !answer.later) s.history.add(key);
    return answer;
  };
  s.look = async (keys = [], extra = {}) => {
    const { busy, ...state } = await s.queue.look({ ...who, holder: 'laptop', keys, ...extra });
    s.busy = busy;
    return state;
  };
  s.sync = async (keys, extra = {}) => {
    await s.queue.sync({ ...who, holder: 'laptop', turns: keys.map(ask), send: s.send, ...extra });
    return s.look([...keys, ...(extra.sending ? [extra.sending] : [])], extra);
  };
  s.pass = async (seconds) => {
    for (let i = 0; i < seconds; i += 3) { s.time += 3000; tick?.(); await settle(); }
  };
  s.ticking = () => tick !== null;
  return s;
}

describe('messages that wait for their chat', () => {
  test('with no page they leave in order, each after the answer to the one before', async () => {
    const s = scene();
    assert.deepEqual(await s.sync(['a', 'b']), { held: ['a', 'b'], left: {} });
    await s.pass(60);
    assert.deepEqual(s.sent, [], 'the chat is still working');
    const gate = Promise.withResolvers();
    s.answers.a = () => gate.promise;
    s.working = false;
    await s.pass(12);
    assert.deepEqual(s.sent, [], 'an open page would send it now');
    await s.pass(9);
    assert.deepEqual(s.sent, ['a']);
    assert.deepEqual(await s.look(['a', 'b']), { held: ['b'], left: { a: 'running' } });
    await s.pass(60);
    assert.deepEqual(s.sent, ['a'], 'one at a time');
    gate.resolve({});
    await s.pass(21);
    assert.deepEqual(s.sent, ['a', 'b']);
    await s.pass(3);
    assert.deepEqual(await s.look(['a', 'b']), { held: [], left: { a: 'done', b: 'done' } });
  });

  test('an open page sends each one itself, and the rest waits for its answer', async () => {
    const s = scene();
    await s.sync(['a', 'b']);
    s.working = false;
    await s.pass(3);
    assert.deepEqual(await s.sync(['b'], { sending: 'a' }), { held: ['b'], left: {} });
    await s.pass(90);
    assert.deepEqual(s.sent, [], 'the page has not begun it yet');
    s.working = true;
    await s.pass(30);
    s.working = false;
    await s.pass(21);
    assert.deepEqual(s.sent, ['b']);
  });

  test('a page that was just here gets its time again, even in a chat that was free before', async () => {
    const s = scene();
    await s.sync(['a']);
    s.working = false;
    await s.pass(12);
    await s.sync([], { sending: 'a' });
    s.time += 3_600_000;
    // It answers so fast that nobody here saw it working.
    s.working = true;
    await s.sync(['b']);
    s.working = false;
    await s.pass(12);
    assert.deepEqual(s.sent, []);
    await s.pass(9);
    assert.deepEqual(s.sent, ['b']);
  });

  test('an answer that began and ended between two looks lets the next one go', async () => {
    const s = scene();
    await s.sync(['a', 'b']);
    s.working = false;
    await s.sync(['b'], { sending: 'a' });
    s.history.add('a');
    await s.pass(24);
    assert.deepEqual(s.sent, ['b']);
  });

  test('a page that comes late learns what left without it', async () => {
    const s = scene();
    await s.sync(['a']);
    s.working = false;
    await s.pass(24);
    assert.deepEqual(await s.sync([], { sending: 'a' }), { held: [], left: { a: 'done' } });
    // Nor does it wait here again.
    s.working = true;
    assert.deepEqual(await s.sync(['a']), { held: [], left: { a: 'done' } });
    assert.deepEqual(s.sent, ['a']);
  });

  test('it only keeps them while it sees the chat working', async () => {
    const s = scene({ working: false });
    assert.deepEqual(await s.sync(['a']), { held: [], left: {} });
    assert.equal(s.busy, false);
    s.working = 'unknown';
    await assert.rejects(s.sync(['a']), /database/);
    assert.equal(s.ticking(), false);
    s.working = true;
    assert.deepEqual((await s.sync(['a'])).held, ['a']);
    assert.equal(s.busy, true);
    s.working = 'unknown';
    await s.pass(60);
    assert.deepEqual(s.sent, [], 'unknown is not free');
  });

  test('one that the person deleted does not leave, and another browser keeps its own', async () => {
    const s = scene();
    await s.sync(['a', 'b']);
    s.time += 1;
    assert.deepEqual(await s.sync(['c'], { holder: 'phone' }), { held: ['c'], left: {} });
    s.time += 1;
    assert.deepEqual((await s.sync(['b', 'd'])).held, ['b', 'd']);
    s.working = false;
    await s.pass(120);
    assert.deepEqual(s.sent, ['b', 'c', 'd']);
  });

  test('after a failure the next ones wait for the person', async () => {
    const s = scene();
    s.answers.a = () => ({ failed: true });
    await s.sync(['a', 'b']);
    s.working = false;
    await s.pass(120);
    assert.deepEqual(s.sent, ['a']);
    assert.deepEqual(await s.look(['a', 'b']), { held: [], left: { a: 'failed' } }, 'none leaves by itself');
    // The page is back and still wants it.
    assert.deepEqual((await s.sync(['b'])).held, ['b']);
    await s.pass(21);
    assert.deepEqual(s.sent, ['a', 'b']);
  });

  test('a server that asks to wait gets it again, in its place', async () => {
    const s = scene();
    let tries = 0;
    s.answers.a = () => (++tries < 3 ? { failed: true, later: true } : {});
    await s.sync(['a', 'b']);
    s.working = false;
    await s.pass(60);
    assert.deepEqual(s.sent, ['a', 'a', 'a', 'b']);
    assert.deepEqual((await s.look(['a', 'b'])).left, { a: 'done', b: 'done' });
  });

  test('chats and people do not see each other, and it keeps a bounded number', async () => {
    const s = scene();
    await s.sync(['a']);
    assert.deepEqual(await s.look(['a'], { userId: 'luz' }), { held: [], left: {} });
    assert.deepEqual(await s.look(['a'], { chatId: 'chat-2' }), { held: [], left: {} });
    const many = Array.from({ length: 30 }, (_, i) => 'k' + i);
    assert.deepEqual((await s.sync(many)).held, many.slice(0, 20));
    assert.equal((await s.sync(many, { chatId: 'chat-2' })).held.length, 20);
    assert.equal((await s.sync(many, { chatId: 'chat-3' })).held.length, 10);
    assert.equal((await s.sync(many, { userId: 'luz' })).held.length, 20);
  });

  test('after a restart the chat itself says what was answered', async () => {
    const s = scene({ working: false });
    s.history.add('a');
    assert.deepEqual(await s.look(['a', 'b']), { held: [], left: { a: 'done' } });
    assert.deepEqual(await s.sync([], { sending: 'a' }), { held: [], left: { a: 'done' } });
  });

  test('one that its page sent without saying so does not leave again', async () => {
    const s = scene();
    await s.sync(['a', 'b']);
    s.history.add('a');
    assert.deepEqual(await s.look(['a', 'b']), { held: ['b'], left: { a: 'done' } });
    s.working = false;
    await s.pass(60);
    assert.deepEqual(s.sent, ['b']);
  });

  test('it forgets a chat after a day and stops looking', async () => {
    const s = scene();
    await s.sync(['a']);
    s.time += 25 * 60 * 60_000;
    s.working = false;
    await s.pass(30);
    assert.deepEqual(s.sent, []);
    assert.equal(s.ticking(), false);
  });
});
