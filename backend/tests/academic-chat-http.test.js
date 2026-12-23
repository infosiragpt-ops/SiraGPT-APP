'use strict';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { researchApp, result } = require('./helpers/academic-http-app.cjs');

const { app, chats, rows, runs, control } = researchApp();
const query = 'Busca dos artículos científicos sobre energía solar';
const ask = { chatId: 'alpha', query, target: 50, topK: 2, batchSize: 5, idempotencyKey: 'academic-demo-1' };
let server;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
beforeEach(() => {
  runs.length = 0;
  rows.length = 0;
  chats.get('alpha').deletedAt = null;
  for (const key of Object.keys(control)) control[key] = false;
  delete process.env.SEARCH_BRAIN_MAILTO;
  delete process.env.OPENALEX_MAILTO;
});
function request(path, body, headers) {
  return fetch('http://127.0.0.1:' + server.address().port + '/api/search/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}
async function post(path, body, headers) {
  const response = await request(path, body, headers);
  const text = await response.text();
  return {
    text, status: response.status, cache: response.headers.get('cache-control'),
    events: text.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6))),
  };
}

for (const path of ['agentic', 'web']) {
  test(path + ' uses only a service contact, including when the caller submits mailto', async () => {
    const first = await post(path, { query });
    assert.equal(first.status, 200);
    assert.equal(runs[0].mailto, undefined);
    process.env.SEARCH_BRAIN_MAILTO = 'service@example.invalid';
    await post(path, { query, mailto: 'user-controlled@example.invalid' });
    assert.equal(runs[1].mailto, 'service@example.invalid');
    assert.equal(rows.length, 0);
    assert.match(first.cache, /no-store/);
  });
  test(path + ' enforces chat ownership and tombstones before the provider', async () => {
    assert.equal((await post(path, ask, { 'x-anonymous': '1' })).status, 401);
    for (const chatId of ['foreign', 'removed', 'unknown']) {
      assert.equal((await post(path, { ...ask, chatId })).status, 404);
    }
    control.failRead = true;
    const denied = await post(path, ask);
    assert.equal(denied.status, 503);
    assert.doesNotMatch(denied.text, /private-/);
    assert.equal(runs.length, 0);
    assert.equal(rows.length, 0);
  });
  test(path + ' commits one ordered pair and replays only the same chat, key and request', async () => {
    const first = await post(path, ask);
    assert.equal(first.status, 200);
    assert.deepEqual(rows.map(row => row.role), ['USER', 'ASSISTANT']);
    assert.equal(rows[0].content, query);
    assert.equal(rows[1].content, result(query));
    assert.ok(rows[1].timestamp > rows[0].timestamp);
    assert.equal(first.events.at(-1).dbMessage.id, rows[1].id);
    const replay = await post(path, ask);
    assert.equal(replay.events.at(-1).dbMessage.id, rows[1].id);
    assert.equal(rows.length, 2);
    assert.equal(runs.length, 1);
    assert.equal((await post(path, { ...ask, query: 'Estudios sobre fauna peruana' })).status, 409);
    assert.equal(runs.length, 1);
    await post(path, { ...ask, chatId: 'beta' });
    await post(path, { ...ask, idempotencyKey: 'academic-demo-2' });
    assert.equal(runs.length, 3);
    assert.deepEqual(rows.map(row => row.chatId), ['alpha', 'alpha', 'beta', 'beta', 'alpha', 'alpha']);
  });
  test(path + ' rolls back a failed assistant insert without losing the report in the stream', async () => {
    control.failAssistant = true;
    const output = await post(path, ask);
    assert.equal(rows.length, 0);
    assert.match(output.text, /Resultado solar de prueba/);
    assert.doesNotMatch(output.text, /private-/);
    assert.ok(output.events.some(event => event.type === 'persist_error'));
    assert.ok(!output.events.some(event => event.type === 'saved'));
    control.failAssistant = false;
    await post(path, ask);
    assert.equal(rows.length, 2);
  });
  test(path + ' rejects a stale owner at commit and never writes partial or stopped turns', async () => {
    control.beforeSummary = async () => { chats.get('alpha').deletedAt = new Date(); };
    const expired = await post(path, ask);
    assert.ok(expired.events.some(evt => evt.type === 'persist_error'));
    assert.equal(rows.length, 0);
    control.beforeSummary = null;
    chats.get('alpha').deletedAt = null;
    control.stop = true;
    const stopped = await post(path, ask);
    assert.ok(stopped.events.some(event => event.type === 'aborted'));
    assert.equal(rows.length, 0);
    control.stop = false;
    control.incomplete = true;
    const incomplete = await post(path, ask);
    assert.ok(incomplete.events.some(event => event.type === 'error'));
    assert.equal(rows.length, 0);
  });
  test(path + ' does not repeat a pending launch or leak failure details', async () => {
    const latch = Promise.withResolvers();
    const started = Promise.withResolvers();
    control.beforeSummary = () => { started.resolve(); return latch.promise; };
    const first = post(path, ask);
    await started.promise;
    try {
      const concurrent = await request(path, ask);
      await concurrent.body.cancel();
      assert.equal(concurrent.status, 409);
      assert.equal(runs.length, 1);
    } finally {
      latch.resolve();
      await first;
    }
    assert.equal(rows.length, 2);
    control.failProvider = true;
    const failed = await post(path, { ...ask, idempotencyKey: 'next-attempt' });
    assert.doesNotMatch(failed.text, /private-/);
    assert.ok(failed.events.some(event => event.type === 'error'));
    assert.equal(rows.length, 2);
  });
}

test('replay will not expose a tombstoned prompt or an edited answer', async () => {
  await post('agentic', ask);
  rows[0].deletedAt = new Date();
  const removed = await post('agentic', ask);
  assert.equal(removed.status, 409);
  assert.doesNotMatch(removed.text, /Resultado solar/);
  rows[0].deletedAt = null;
  rows[1].content = 'Manually revised';
  const changed = await post('agentic', ask);
  assert.equal(changed.status, 409);
  assert.doesNotMatch(changed.text, /Manually revised/);
  assert.equal(rows.length, 2);
  assert.equal(runs.length, 1);
});

test('a repeated request excludes private columns and an incompatible key never starts a lookup', async () => {
  await post('agentic', ask);
  rows[1].reasoning = 'not-public';
  rows[1].metadata.extra = 'not-public';
  const replay = await post('agentic', ask);
  assert.equal(replay.events.at(-1).dbMessage.id, rows[1].id);
  assert.doesNotMatch(replay.text, /not-public|requestHash|answerHash/);
  for (const field of [{ chatId: '   ' }, { idempotencyKey: ' ' }, { idempotencyKey: 'a'.repeat(201) }]) {
    assert.equal((await post('agentic', { ...ask, ...field })).status, 400);
  }
  assert.equal((await post('agentic', { ...ask, target: 80 })).status, 409);
  assert.equal(runs.length, 1);
});

test('an unkeyed older client may still save two intentional identical questions', async () => {
  for (let i = 0; i < 2; i++) {
    const outcome = await post('agentic', { chatId: 'alpha', query });
    assert.equal(outcome.events.at(-1).type, 'saved');
    assert.ok(outcome.events.at(-1).dbMessage.id);
  }
  assert.equal(runs.length, 2);
  assert.equal(rows.length, 4);
});

test('unknown indexes cannot silently expand scope and repeated names only run once', async () => {
  for (const providers of [['typo'], ['openalex', 'typo'], Array(40).fill('openalex')]) {
    assert.equal((await post('agentic', { query, providers })).status, 400);
  }
  assert.equal(runs.length, 0);
  await post('agentic', { query, providers: ['openalex', 'openalex'], resolveDois: 'false' });
  assert.deepEqual(runs[0].providers, ['openalex']);
  assert.equal(runs[0].resolveDois, false);
});

test('an older caller can submit a non-Latin topic', async () => {
  assert.equal((await post('web', { query: '太阳能' })).status, 200);
  assert.equal(runs[0].query, '太阳能');
});

for (const path of ['agentic', 'web']) {
  test(path + ' does not submit private data, credentials or arbitrary URLs to an academic index', async () => {
    for (const extra of ['correo@cuenta.example', 'token=not-real', 'api_key:test-data',
      'https://intranet.example.org/record', 'adjunto.local/doc', '127.0.0.1',
      'https://doi.org/10.1234/solar?access_token=not-real', '10.1234/solar#private',
      'texto\ncontraseña: demo', '10.1234/token=sample']) {
      const response = await post(path, { ...ask, query: 'solar ' + extra });
      assert.equal(response.status, 400, extra);
      assert.ok(!response.text.includes(extra));
    }
    assert.equal(runs.length, 0);
    assert.equal(rows.length, 0);
  });

  test(path + ' accepts bibliographic DOIs and line breaks without rewriting the saved question', async () => {
    const topic = 'Compara 10.1234/ABC(9) con\nhttps://doi.org/10.4567/a.b-10';
    const response = await post(path, { ...ask, query: topic });
    assert.equal(response.status, 200);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].query, path === 'web' ? topic.replace('\n', ' ') : topic);
    assert.equal(rows[0].content, topic);
  });
}
