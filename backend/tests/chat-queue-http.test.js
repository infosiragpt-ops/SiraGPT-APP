'use strict';

// The person wrote two more messages while an answer was being written, and
// closed the page. They leave from the server as that page would have sent them.
const { test, describe, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { generateHttpApp, turn } = require('./helpers/generate-http-app');

describe('messages that leave with their page closed', () => {
  let h;
  let queue;
  let ahead = 0;
  before(async () => {
    h = await generateHttpApp();
    queue = require('../src/routes/chats').chatQueue;
  });
  after(async () => {
    await h.close();
    assert.deepEqual(h.unexpected, []);
  });
  beforeEach(() => {
    const real = Date.now;
    mock.method(Date, 'now', () => real() + ahead);
  });
  afterEach(() => mock.restoreAll());

  const put = async (body, headers = {}) => {
    const response = await h.api('/api/chats/chat-1/queue', {
      method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    return { status: response.status, ...await response.json() };
  };
  const pass = async (seconds) => {
    for (let i = 0; i < seconds; i += 3) {
      ahead += 3000;
      queue.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const until = async (check) => {
    for (let i = 0; i < 400; i += 1) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return assert.fail('nothing happened');
  };
  const written = (key) => h.db.rows.filter(row => row.metadata?.idempotencyKey === 'request-' + key)
    .map(row => [row.role, row.content]);

  // Holds the model until its gate opens. Each generation gets its own.
  function slowModel() {
    const reply = h.control.reply;
    const gates = [];
    h.control.reply = async ({ send }) => {
      const gate = Promise.withResolvers();
      gates.push(gate);
      const text = await gate.promise;
      send(text);
      return text;
    };
    return { gates, restore: () => { h.control.reply = reply; gates.forEach(gate => gate.resolve('Fin.')); } };
  }
  const ask = (key, prompt) => turn(key, { prompt, webSearchMode: undefined });
  const wait = (request, to = 'answer') => ({ to, request });

  test('they leave in order, one after the answer to the other, and any page sees each one being answered', async () => {
    const model = slowModel();
    try {
      const page = h.generate(ask('first', 'Explica qué es un atlas.'));
      await until(() => model.gates.length === 1);
      const waiting = [wait(ask('second', 'Ahora con un ejemplo.')), wait(ask('third', 'Y en una sola frase.'))];
      assert.deepEqual(await put({ holder: 'laptop', turns: waiting }),
        { status: 200, held: ['request-second', 'request-third'], left: {}, busy: true });
      await pass(60);
      assert.equal(model.gates.length, 1, 'the chat is still working');
      model.gates[0].resolve('Un libro de mapas.');
      await (await page).text();

      await pass(21);
      await until(() => model.gates.length === 2);
      const { live } = await (await h.api('/api/chats/chat-1')).json();
      assert.equal(live.request.prompt, 'Ahora con un ejemplo.');
      assert.deepEqual(await put({ holder: 'laptop' }),
        { status: 200, held: ['request-third'], left: { 'request-second': 'running' }, busy: true });
      model.gates[1].resolve('El de América.');
      await until(() => written('second').length === 2);

      await pass(24);
      await until(() => model.gates.length === 3);
      model.gates[2].resolve('Mapas en un libro.');
      await until(async () => (await put({ holder: 'laptop' })).left['request-third'] === 'done');
      assert.deepEqual(written('second'), [['USER', 'Ahora con un ejemplo.'], ['ASSISTANT', 'El de América.']]);
      assert.deepEqual(written('third'), [['USER', 'Y en una sola frase.'], ['ASSISTANT', 'Mapas en un libro.']]);
      await pass(60);
      assert.equal(model.gates.length, 3);
    } finally { model.restore(); }
  });

  test('an open page sends its own: none goes twice', async () => {
    const model = slowModel();
    try {
      const page = h.generate(ask('one', 'Dame un sinónimo de mapa.'));
      await until(() => model.gates.length === 1);
      const next = ask('two', 'Otro más.');
      await put({ holder: 'laptop', turns: [wait(next)] });
      model.gates[0].resolve('Plano.');
      await (await page).text();
      await pass(3);
      const taken = await put({ holder: 'laptop', turns: [], sending: 'request-two' });
      assert.deepEqual([taken.held, taken.left['request-two'], taken.busy], [[], undefined, false], 'its page sends it');
      const answer = h.generate(next);
      await until(() => model.gates.length === 2);
      model.gates[1].resolve('Carta.');
      await (await answer).text();
      await pass(60);
      assert.equal(model.gates.length, 2);
      // A page that did not hear of it asks, and does not send it again.
      assert.equal((await put({ holder: 'laptop', turns: [], sending: 'request-two' })).left['request-two'], 'done');
    } finally { model.restore(); }
  });

  test('without a valid session nothing leaves, and the next ones wait', async () => {
    const model = slowModel();
    const { session } = require('../src/config/database');
    const known = session.findUnique;
    try {
      const page = h.generate(ask('open', 'Dime una capital.'));
      await until(() => model.gates.length === 1);
      const waiting = [wait(ask('late', 'Otra capital.')), wait(ask('later', 'Y una más.'))];
      await put({ holder: 'laptop', turns: waiting });
      model.gates[0].resolve('Lima.');
      await (await page).text();
      session.findUnique = async () => null; // signed out
      await pass(60);
      session.findUnique = known;
      assert.equal(model.gates.length, 1);
      const state = await put({ holder: 'laptop', keys: ['request-late', 'request-later'] });
      assert.deepEqual([state.held, state.left['request-late']], [[], 'failed']);
      assert.deepEqual(written('late'), []);
      await put({ holder: 'laptop', turns: [] });
    } finally {
      session.findUnique = known;
      model.restore();
    }
  });

  test('only its owner, and only messages of this chat', async () => {
    const model = slowModel();
    try {
      const page = h.generate(ask('mine', 'Dime un río.'));
      await until(() => model.gates.length === 1);
      const good = ask('wait', 'Dime otro.');
      for (const body of [
        {}, { holder: 'laptop', turns: {} }, { holder: 'laptop', turns: [wait({ ...good, chatId: 'chat-2' })] },
        { holder: 'laptop', turns: [wait({ ...good, idempotencyKey: ' ' })] }, { holder: 'laptop', turns: [wait(good), wait(good)] },
        { holder: 'laptop', turns: [null] }, { holder: 'laptop', turns: [{ to: 'answer' }] }, { holder: 'laptop', turns: [good] },
        { holder: 'laptop', turns: [wait(good, '/api/admin/users')] }, { holder: 'laptop', turns: [wait(good, 'constructor')] },
        { holder: 'laptop', turns: [], sending: 7 }, { holder: 'laptop', keys: [7] },
        { holder: 'laptop', turns: Array.from({ length: 21 }, (_, i) => wait(ask('n' + i, 'x'))) },
        { holder: 'laptop', turns: [wait(ask('big', 'x'.repeat(1_000_001)))] },
      ]) assert.deepEqual(await put(body), { status: 400, error: 'INVALID_QUEUE' }, JSON.stringify(body).slice(0, 90));
      const other = await h.api('/api/chats/chat-2/queue', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ holder: 'laptop' }),
      });
      assert.equal(other.status, 404);
      model.gates[0].resolve('El Amazonas.');
      await (await page).text();
    } finally { model.restore(); }
  });
});

test('a new document goes to its own route with the session of its page, and says if it failed', async () => {
  const { asItsPage } = require('../src/services/chat-queue');
  const app = express();
  const seen = [];
  let send;
  app.put('/queue', (req, res) => { send = asItsPage(req); res.end(); });
  app.post('/api/doc/generate', express.json(), (req, res) => {
    seen.push([req.headers.authorization, req.headers.cookie, req.headers['idempotency-key'], req.body]);
    if (req.body.prompt === 'full') return res.status(503).end();
    res.write('data: {"type":"stage"}\n\ndata: {"type":');
    // One frame can arrive in two pieces.
    return setTimeout(() => res.end(`"${req.body.prompt === 'bad' ? 'error' : 'final'}"}\n\ndata: [DONE]\n\n`), 20);
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await fetch(`http://127.0.0.1:${server.address().port}/queue`, {
      method: 'PUT', headers: { authorization: 'Bearer ana', cookie: 'sid=1', 'idempotency-key': 'of-the-queue' },
    });
    assert.deepEqual(await send({ prompt: 'good' }, 'document'), { failed: false, later: false });
    assert.deepEqual(await send({ prompt: 'bad' }, 'document'), { failed: true, later: false });
    assert.deepEqual(await send({ prompt: 'full' }, 'document'), { failed: true, later: true });
    assert.deepEqual(seen[0], ['Bearer ana', 'sid=1', undefined, { prompt: 'good' }]);
  } finally { server.close(); }
});
