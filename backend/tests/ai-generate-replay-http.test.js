'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { generateHttpApp, turn, fixtureAnswer, parseStream: parse, assertTerminal: terminal } = require('./helpers/generate-http-app');

let h;
before(async () => { h = await generateHttpApp(); });
after(async () => {
  if (!h) return;
  await h.close();
  assert.deepEqual(h.unexpected, []);
});

function effects() {
  return [h.generations.length, h.reads.length, h.db.rows.length, h.counts.usage, h.counts.quota];
}

function delta(start) {
  return effects().map((count, i) => count - start[i]);
}

function expectGetReplay(response, streamId) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-stream-replay'), 'get');
  assert.equal(response.headers.get('x-stream-id'), streamId);
  const cursor = response.headers.get('x-stream-cursor');
  assert.equal(cursor.split(':')[0], streamId);
  assert.match(cursor, /^sr1\.[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9_-]{43}:(?:0|[1-9]\d*)$/);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
}

test('GET replay uses only the header cursor, rechecks identity and chat before reading and never starts work', async () => {
  const start = effects();
  const body = turn('get-replay');
  const owner = await h.generate(body);
  const posted = parse(await owner.text());
  terminal(posted);
  const sid = owner.headers.get('x-stream-id');
  expectGetReplay(owner, sid);
  const cursor = owner.headers.get('x-stream-cursor');
  assert.equal(cursor, sid + ':0');
  const store = require('../src/services/ai/stream-resume');
  const open = store.openExisting;
  const query = h.prisma.chat.findUnique;
  let reads = 0;
  let lookups = 0;
  let row = {};
  store.openExisting = opts => { reads++; return open(opts); };
  h.prisma.chat.findUnique = async options => {
    lookups++;
    assert.equal(options.where.id, body.chatId);
    assert.ok(options.select?.createdAt && options.select?.userId && options.select?.deletedAt);
    if (row instanceof Error) throw row;
    if (row === null) return null;
    return { ...await query(options), ...row };
  };
  const deny = async (response, status) => {
    assert.equal(response.status, status);
    // Authentication middleware owns 401 and sets its own no-store policy.
    assert.match(response.headers.get('cache-control'), status === 401 ? /^no-store$/ : /private, no-store/);
    assert.equal(response.headers.get('x-stream-replay'), null);
    const raw = await response.text();
    assert.ok(!raw.includes(sid) && !raw.includes(body.prompt) && !raw.includes(posted.text));
    assert.doesNotMatch(raw, /internal-private|data: \{/);
  };
  try {
    await deny(await h.replay(body.chatId, cursor, { method: 'HEAD' }), 405);
    await deny(await h.replay(body.chatId, cursor, { headers: { authorization: '' } }), 401);
    await deny(await h.replay(body.chatId, cursor, { headers: { 'x-org-id': 'other' } }), 403);
    for (const url of ['?', '?chatId=chat-1&extra=1', '?chatId=chat-1&chatId=chat-1', '?chatId=chat-1&cursor=forbidden']) {
      await deny(await h.api('/api/ai/generate/replay' + url, { headers: { 'last-event-id': cursor } }), 400);
    }
    // fetch forbids GET bodies, so send the invalid shape through Node HTTP.
    const status = await new Promise((resolve, reject) => {
      const request = require('node:http').request(h.origin + '/api/ai/generate/replay?chatId=chat-1', {
        method: 'GET',
        headers: { authorization: h.auth.authHeader, 'last-event-id': cursor,
          'content-type': 'application/json', 'content-length': '2' },
      }, incoming => {
        incoming.resume();
        incoming.once('end', () => resolve(incoming.statusCode));
      });
      request.once('error', reject);
      request.end('{}');
    });
    assert.equal(status, 400);
    await deny(await h.replay(body.chatId, null, { headers: { cookie: 'sira_last_event_id=' + cursor } }), 403);
    for (const value of [sid, sid + ':', sid + ':-1', sid + ':01', cursor + 'x', sid + ':9007199254740992', 'unknown:1']) {
      await deny(await h.replay(body.chatId, value), 403);
    }
    const { installAuthSessionMock } = require('./http-test-utils');
    const other = installAuthSessionMock({ id: 'someone-else' });
    try {
      await deny(await h.replay(body.chatId, cursor, { headers: { authorization: other.authHeader } }), 403);
    } finally {
      other.restore();
    }
    await deny(await h.replay('chat-2', cursor), 403);
    assert.equal(lookups, 0);
    for (row of [null, { userId: null }, { userId: 'someone-else' }, { deletedAt: new Date() }]) {
      await deny(await h.replay(body.chatId, cursor), 404);
    }
    for (row of [{ projectId: 'project' }, { customGptId: 'gpt' }, { coworkWorkspaceId: 'workspace' },
      { organizationId: 'org' }, { shareId: 'shared' }, { sharedAt: new Date() }, { isShared: true },
      { isWordConnectorChat: true }, { isExcelConnectorChat: true }, { createdAt: null }, { projectId: undefined }]) {
      await deny(await h.replay(body.chatId, cursor), 403);
    }
    row = new Error('internal-private');
    await deny(await h.replay(body.chatId, cursor), 503);
    assert.equal(reads, 0, 'no stream store lookup before signed scope and current chat verification');
    row = { createdAt: new Date('2026-02-02T00:00:00Z') };
    await deny(await h.replay(body.chatId, cursor), 403);
    row = {};
    const valid = await h.replay(body.chatId, cursor, { headers: { cookie: 'sira_last_event_id=' + sid + ':8' } });
    expectGetReplay(valid, sid);
    assert.equal(valid.headers.get('set-cookie'), null);
    const resumed = parse(await valid.text());
    terminal(resumed);
    assert.equal(resumed.cursor, posted.cursor);
    assert.equal(resumed.text, posted.text);
    assert.ok(resumed.frames.every(frame => frame._resumed === true));
    assert.equal(reads, 2);
    for (const storeError of [false, true]) {
      store.openExisting = async () => ({ found: false, storeError });
      await deny(await h.replay(body.chatId, cursor), storeError ? 503 : 410);
    }
    store.openExisting = async () => { throw new Error('internal-private'); };
    await deny(await h.replay(body.chatId, cursor), 503);
    assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);
  } finally {
    h.prisma.chat.findUnique = query;
    store.openExisting = open;
  }
});

test('GET replay shares live follower slots with POST and releases a disconnected follower without stopping the owner', { timeout: 20_000 }, async () => {
  const start = effects();
  const body = turn('get-live');
  const reply = h.control.reply;
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const cancel = new AbortController();
  const outputs = [];
  const prefix = 'Primera parte.';
  const suffix = ' Segunda parte.';
  h.control.reply = async ({ send, signal }) => {
    send(prefix);
    started.resolve(signal);
    await gate.promise;
    send(suffix);
    return prefix + suffix;
  };
  try {
    const owner = await h.generate(body);
    const cursor = owner.headers.get('x-stream-cursor');
    const sid = owner.headers.get('x-stream-id');
    const signal = await started.promise;
    const legacy = await h.generate(body, cursor);
    assert.equal(legacy.status, 200);
    assert.equal(legacy.headers.get('x-stream-replay'), null);
    outputs.push(owner, legacy);
    const detached = await h.replay(body.chatId, cursor, { signal: cancel.signal });
    expectGetReplay(detached, sid);
    for (let i = 0; i < 6; i++) {
      const current = await h.replay(body.chatId, cursor);
      expectGetReplay(current, sid);
      outputs.push(current);
    }
    const busy = await h.replay(body.chatId, cursor);
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get('retry-after'), '2');
    assert.equal(busy.headers.get('x-stream-id'), null);
    assert.equal((await busy.json()).error, 'stream_resume_busy');
    cancel.abort();
    // Wait for the socket close event rather than a specific network delay.
    let replacement;
    for (let attempt = 0; attempt < 10; attempt++) {
      replacement = await h.replay(body.chatId, cursor);
      if (replacement.status !== 429) break;
      await replacement.text();
      await new Promise(resolve => setImmediate(resolve));
    }
    expectGetReplay(replacement, sid);
    assert.equal(signal.aborted, false);
    outputs.push(replacement);
    gate.resolve();
    for (const response of outputs) {
      const result = parse(await response.text());
      terminal(result);
      assert.equal(result.text, prefix + suffix);
    }
    const tail = parse(await (await h.replay(body.chatId, sid + ':2')).text());
    assert.equal(tail.text, suffix);
    assert.equal(tail.cursor, sid + ':2');
    terminal(tail);
    assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);
  } finally {
    gate.resolve();
    cancel.abort();
    h.control.reply = reply;
  }
});

test('GET replay is opt-in at creation only, including when a chat later becomes eligible', async () => {
  const start = effects();
  const query = h.prisma.chat.findUnique;
  const store = require('../src/services/ai/stream-resume');
  for (const [kind, fields, extra] of [
    ['project', {}, { projectId: 'project' }],
    ['coding', { workspaceMode: 'coding' }, {}],
  ]) {
    const body = turn('legacy-' + kind, fields);
    let owner;
    try {
      h.prisma.chat.findUnique = async options => ({ ...await query(options), ...extra });
      owner = await h.generate(body);
      terminal(parse(await owner.text()));
    } finally {
      h.prisma.chat.findUnique = query;
    }
    assert.equal(owner.headers.get('x-stream-replay'), null);
    const cursor = owner.headers.get('x-stream-cursor');
    const sid = owner.headers.get('x-stream-id');
    assert.ok(cursor && sid);
    assert.equal((await store.openExisting({ streamId: sid })).record.getReplayCreatedAt, undefined);
    const legacy = await h.generate(body, cursor);
    assert.equal(legacy.headers.get('x-stream-id'), sid);
    assert.equal(legacy.headers.get('x-stream-replay'), null);
    const output = parse(await legacy.text());
    terminal(output);
    assert.equal(output.text, fixtureAnswer);
    const declined = await h.replay(body.chatId, cursor);
    assert.equal(declined.status, 403);
    assert.equal((await declined.json()).error, 'stream_resume_forbidden');
  }
  assert.deepEqual(delta(start), [2, 2, 4, 2, 2]);
});

test('GET replay of an owner on another worker is read-only, including incomplete, degraded and missing records', async () => {
  const start = effects();
  const body = turn('get-remote');
  const store = require('../src/services/ai/stream-resume');
  const storage = new Map();
  let writes = 0;
  const remote = {
    async set(key, value) { writes++; storage.set(key, value); },
    async get(key) { return storage.get(key); },
  };
  store._setInjectedRedis(remote);
  try {
    const owner = await h.generate(body);
    terminal(parse(await owner.text()));
    const cursor = owner.headers.get('x-stream-cursor');
    const sid = owner.headers.get('x-stream-id');
    store._resetForTests();
    store._setInjectedRedis(remote);
    const before = writes;
    const key = [...storage.keys()].find(k => k.endsWith(sid));
    assert.ok(key);
    const saved = JSON.parse(storage.get(key));
    assert.ok(saved.complete && saved.getReplayCreatedAt);
    const get = async record => {
      storage.set(key, JSON.stringify(record));
      const response = await h.replay(body.chatId, cursor);
      expectGetReplay(response, sid);
      return parse(await response.text());
    };
    const complete = await get(saved);
    terminal(complete);
    assert.equal(complete.text, fixtureAnswer);
    const pending = await get({ getReplayCreatedAt: saved.getReplayCreatedAt, chunks: ['Parte'], complete: false });
    assert.equal(pending.text, 'Parte');
    assert.equal(pending.frames.at(-1).error, 'stream_resume_pending');
    assert.ok(!pending.lines.includes('data: [DONE]'));
    const degraded = await get({ ...saved, chunks: ['Borrador antiguo.'], resumeDegraded: true });
    assert.equal(degraded.text, '');
    assert.equal(degraded.frames.at(-1).error, 'stream_resume_degraded');
    assert.ok(!degraded.lines.includes('data: [DONE]'));
    storage.delete(key);
    assert.equal((await h.replay(body.chatId, cursor)).status, 410);
    storage.set(key, 'unreadable');
    assert.equal((await h.replay(body.chatId, cursor)).status, 503);
    assert.equal(writes, before, 'a read cannot renew or rebuild a stream');
    assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);
  } finally {
    store._resetForTests();
  }
});

test('GET replay is never registered for a POST rejected by plan quota or provider preflight', async () => {
  const store = require('../src/services/ai/stream-resume');
  const open = store.open;
  let opens = 0;
  const start = effects();
  store.open = opts => { opens++; return open(opts); };
  const deny = async (response, status) => {
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.equal(response.headers.get('x-stream-replay'), null);
    assert.equal(response.headers.get('x-stream-cursor'), null);
    assert.equal(response.headers.get('x-stream-id'), null);
    return response.json();
  };
  const user = h.auth.user;
  const { monthlyLimit, apiUsage } = user;
  try {
    Object.assign(user, { monthlyLimit: 7, apiUsage: 7 });
    const rejected = await deny(await h.generate(turn('quota-rejection')), 429);
    assert.deepEqual(rejected.usage, { current: 7, limit: 7 });
    Object.assign(user, { monthlyLimit, apiUsage });
    const unavailable = await deny(await h.generate(turn('provider-rejection', {
      model: 'local-unavailable', provider: 'Groq',
    })), 503);
    assert.equal(unavailable.error, 'provider_unavailable');
    assert.equal(opens, 0);
    // Each question stays in its chat with the reason that its sender was given, and nothing passes for an answer.
    assert.deepEqual(h.db.rows.slice(-2).map(({ role, metadata }) => [role, metadata.turnFailure.message]), [['USER', rejected.message], ['USER', unavailable.message]]);
    assert.deepEqual(delta(start), [0, 0, 2, 0, 1]);
  } finally {
    Object.assign(user, { monthlyLimit, apiUsage });
    store.open = open;
  }
});

test('GET replay: one owner during a concurrent POST retry at admission and graceful failure to allocate a record', async () => {
  const body = turn('admission-retry');
  const store = require('../src/services/ai/stream-resume');
  const open = store.open;
  const query = h.prisma.chat.findUnique;
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const joining = Promise.withResolvers();
  let opens = 0;
  const start = effects();
  store.open = async opts => {
    opens++;
    entered.resolve(delta(start));
    await gate.promise;
    return open(opts);
  };
  try {
    const first = h.generate(body);
    const atOpen = await Promise.race([entered.promise, first.then(() => assert.fail('record creation skipped'))]);
    h.prisma.chat.findUnique = async options => {
      if (options.select?.deletedAt) joining.resolve();
      return query(options);
    };
    const second = h.generate({ ...body, streamId: body.streamId + '-again' });
    await Promise.race([joining.promise, second.then(() => assert.fail('retry did not recheck owner'))]);
    gate.resolve();
    const responses = await Promise.all([first, second]);
    for (const response of responses) {
      const output = parse(await response.text());
      terminal(output);
      assert.equal(output.text, fixtureAnswer);
    }
    assert.equal(responses.filter(r => r.headers.get('x-stream-replay') === 'get').length, 1);
    assert.deepEqual(atOpen, [0, 0, 0, 0, 1]);
    assert.equal(opens, 1);
    assert.deepEqual(delta(start), [1, 1, 2, 1, 1]);

    store.open = async () => { throw new Error('synthetic offline store failure'); };
    const fallback = await h.generate(turn('allocation-failed'));
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get('x-stream-replay'), null);
    assert.equal(fallback.headers.get('x-stream-id'), null);
    assert.equal(fallback.headers.get('x-stream-cursor'), null);
    const output = parse(await fallback.text());
    terminal(output);
    assert.equal(output.text, fixtureAnswer);
    assert.equal(output.cursor, undefined);
    assert.deepEqual(delta(start), [2, 2, 4, 2, 2]);
  } finally {
    gate.resolve();
    store.open = open;
    h.prisma.chat.findUnique = query;
  }
});

test('GET replay advertises an admitted regenerate but never a provisional chat, missing chat or quote review', async () => {
  const start = effects();
  const lookup = h.prisma.chat.findUnique;
  let provisional = false;
  h.prisma.chat.findUnique = async options => {
    if (provisional && options.select?.deletedAt && options.select?.createdAt) {
      provisional = false;
      return null;
    }
    return lookup(options);
  };
  try {
    const fresh = turn('provisional');
    provisional = true; // the row did not exist at admission
    const first = await h.generate(fresh);
    assert.equal(first.status, 200);
    terminal(parse(await first.text()));
    assert.equal(provisional, false);
    assert.equal(first.headers.get('x-stream-replay'), null);
    assert.equal((await h.replay(fresh.chatId, first.headers.get('x-stream-cursor'))).status, 403);
    const retry = await h.generate(turn('regenerate', { regenerate: true }));
    const again = parse(await retry.text());
    terminal(again);
    expectGetReplay(retry, retry.headers.get('x-stream-id'));
    const replayed = parse(await (await h.replay(fresh.chatId, again.cursor)).text());
    terminal(replayed);
    assert.equal(replayed.text, again.text);
    assert.deepEqual(delta(start), [2, 2, 3, 2, 2]);

    const without = await h.generate(turn('no-chat', { chatId: undefined }));
    assert.equal(without.status, 200);
    terminal(parse(await without.text()));
    assert.equal(without.headers.get('x-stream-replay'), null);
    const excerpt = { id: 'C1', domain: 'example.org', passage: 1, partial: false, text: 'Valor ficticio de 71' };
    const reading = turn('review', {
      prompt: 'Resume la cita.\n\n\x60\x60\x60json\n' + JSON.stringify([excerpt]) + '\n\x60\x60\x60',
      webSearchMode: 'auto', disableWebSearch: true, disableAgentic: true, readingExcerpts: true,
    });
    const reviewed = await h.generate(reading);
    assert.equal(reviewed.status, 200);
    terminal(parse(await reviewed.text()));
    assert.equal(reviewed.headers.get('x-stream-replay'), null);
    const declined = await h.replay(fresh.chatId, reviewed.headers.get('x-stream-cursor'));
    assert.equal(declined.status, 403);
    assert.equal((await declined.json()).error, 'stream_resume_forbidden');
  } finally {
    h.prisma.chat.findUnique = lookup;
  }
});
