'use strict';

// Two isolated Express processes, one disposable PostgreSQL cluster. The
// profile and vault are real. Chat rows, sign-in, page bytes and model are
// local fixtures. The reader pauses after recall, before the model handoff.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const path = require('node:path');
const { postgres, load, agentClient } = require('./private-store.cjs');
const { current, shared } = require('./memory-tables.cjs');

const before = 'Prefiero una conclusión breve denominada NimboVerde.';
const after = 'Prefiero una conclusión breve denominada NimboAzul.';
const foreign = 'Prefiero una conclusión breve denominada RosaAjena.';

async function fixture(db) {
  if (process.env.SIRA_QA_PRISMA_DIR) {
    const compiler = createRequire(path.join(process.env.SIRA_QA_PRISMA_DIR, 'package.json'));
    const file = load.resolve('@prisma/client');
    require.cache[file] = { id: file, filename: file, loaded: true, exports: compiler('@prisma/client') };
  }
  const { generateHttpApp } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp(() => {}, { traceDatabase: db });
  h.vault.setDeps({ prisma: db });
  h.app.use('/api/users', load('./src/routes/users'));
  h.app.use('/api/memory', load('./src/routes/memory'));
  const find = h.prisma.user.findUnique;
  const fields = new Set(['id', 'settings', 'locale', 'preferredTone', 'customInstructions', 'name', 'avatar', 'plan']);
  h.prisma.user.findUnique = async query => {
    const keys = Object.keys(query.select || {});
    if (keys.length && keys.every(k => fields.has(k))) return db.user.findUnique(query);
    const user = await find(query);
    if (!user) return null;
    const profile = await db.user.findUnique({ where: query.where, select: { settings: true } });
    return { ...user, settings: profile.settings };
  };
  h.prisma.user.update = query => db.user.update(query);
  return h;
}

async function mutate(h, action) {
  const headers = { 'content-type': 'application/json', 'X-Memory-Account': 'owner' };
  if (action === 'off' || action === 'on') {
    const enabled = action === 'on';
    const response = await h.api('/api/users/settings', { headers, method: 'PUT',
      body: JSON.stringify({ capabilities: { memories: enabled } }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).settings.capabilities.memories, enabled);
    return;
  }
  assert.ok(action === 'edit' || action === 'delete');
  const list = await h.api('/api/memory', { headers });
  assert.equal(list.status, 200);
  const { entries } = await list.json();
  assert.equal(entries.length, 1);
  headers['If-Match'] = '"memory-' + entries[0].revision + '"';
  const response = await h.api('/api/memory/' + entries[0].id, action === 'edit'
    ? { headers, method: 'PATCH', body: JSON.stringify({ text: after }) }
    : { headers, method: 'DELETE' });
  assert.equal(response.status, 200);
  const result = await response.json();
  if (action === 'edit') assert.equal(result.entry.text, after);
  else assert.equal(result.ok, true);
}

async function replica(socket) {
  const db = agentClient(socket);
  await db.$connect();
  const h = await fixture(db);
  process.once('disconnect', async () => {
    await h.close();
    await db.$disconnect();
    process.exit(h.unexpected.length ? 1 : 0);
  });
  process.on('message', async action => {
    try {
      await mutate(h, action);
      process.send('committed');
    } catch { process.send('failed'); }
  });
  process.send('ready');
}

async function startReplica(t, socket) {
  const child = fork(__filename, ['peer', socket], {
    cwd: socket, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: { NODE_ENV: 'test', HOME: socket, TMPDIR: socket, LANG: 'C.UTF-8', TZ: 'UTC', PATH: process.env.PATH,
      ...(process.env.SIRA_QA_PRISMA_DIR ? { SIRA_QA_PRISMA_DIR: process.env.SIRA_QA_PRISMA_DIR } : {}) },
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill(), 7000);
    try { assert.deepEqual(await exit, [0, null]); } finally { clearTimeout(timer); }
  });
  const receive = () => once(child, 'message', { signal: AbortSignal.timeout(20_000) });
  assert.equal((await receive())[0], 'ready');
  return async action => {
    const ack = receive();
    child.send(action);
    assert.equal((await ack)[0], 'committed');
  };
}

async function verify(t) {
  const cleanup = [];
  const hooks = { after: fn => cleanup.unshift(fn), diagnostic: text => t.diagnostic(text) };
  t.after(async () => {
    const failures = [];
    for (const fn of cleanup) {
      try { await fn(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Reader fixture cleanup failed');
  });
  const pg = await postgres(hooks);
  const { db, sql, pgSocket } = await pg(hooks, 'agent_shared');
  await sql.query(current + shared);
  await sql.query("CREATE TABLE users (id text PRIMARY KEY, settings jsonb, locale text, " +
    '"preferredTone" text, "customInstructions" text, name text, avatar text, plan text, "updatedAt" timestamp DEFAULT now());' +
    "INSERT INTO users(id,settings) VALUES ('owner','{}'),('other','{}');");
  const commit = await startReplica(hooks, pgSocket);
  const h = await fixture(db);
  hooks.after(async () => { await h.close(); assert.deepEqual(h.unexpected, []); });
  const { turn, fixtureAnswer } = load('./tests/helpers/generate-http-app');
  const read = h.control.read;
  const index = h.vault.buildIndexBlock;
  const indices = [];
  let checks = 0;
  let fail;
  let delay;
  const measured = db.$extends({ query: { userMemory: {
    async findMany({ args, query }) {
      if (args.where?.id?.in) {
        checks++;
        assert.equal(args.where.userId, 'owner');
        assert.equal(args.where.id.in.length, 1);
        if (delay) await delay.promise;
        if (fail === 'revision') throw Error('fixture_revision_unavailable');
      }
      return query(args);
    },
  } } });
  h.vault.setDeps({ prisma: measured });
  const profile = h.prisma.user.findUnique;
  let afterPage = false;
  let profileChecks = 0;
  const reply = h.control.reply;
  h.control.reply = args => {
    // Post-answer extraction has an independent permission check.
    afterPage = false;
    return reply(args);
  };
  h.prisma.user.findUnique = query => {
    if (afterPage && query.select?.settings && Object.keys(query.select).length === 1) {
      profileChecks++;
      if (fail === 'permission') throw Error('fixture_settings_unavailable');
    }
    return profile(query);
  };
  h.vault.buildIndexBlock = async (...args) => {
    const text = await index(...args);
    indices.push([text.includes('NimboVerde'), text.includes('NimboAzul')]);
    return text;
  };
  const value = async () => (await sql.query('SELECT content FROM user_memories WHERE user_id=$1', ['owner'])).rows;
  assert.ok((await h.vault.write('owner', { text: before })).ok);
  assert.ok((await h.vault.write('other', { text: foreign })).ok);
  let calls = 0;
  async function resume() {
    const readCount = h.reads.length;
    const response = await h.api('/api/chats/chat-1');
    assert.equal(response.status, 200);
    const { chat } = await response.json();
    assert.equal(chat.id, 'chat-1');
    assert.equal(chat.messages.length, calls * 2);
    assert.match(chat.messages[0].content, /LomaDorada/);
    assert.equal(chat.messages.at(-1).content, fixtureAnswer);
    assert.doesNotMatch(JSON.stringify(chat.messages), /NimboVerde|NimboAzul|RosaAjena/);
    assert.equal(h.generations.length, calls);
    assert.equal(h.reads.length, readCount);
    assert.equal(h.counts.usage, calls);
  }
  async function run(label, expected, action, web = true) {
    const initial = indices.length;
    const previousReads = h.reads.length;
    const previousChecks = checks;
    const previousProfileChecks = profileChecks;
    afterPage = false;
    let acknowledged = false;
    h.control.read = async url => {
      if (action) {
        assert.equal(indices.length, initial + 1, 'the read must overlap a previously built index');
        await commit(action);
        acknowledged = true;
      }
      const page = await read(url);
      afterPage = true;
      return page;
    };
    const body = turn('reader-' + label, { permission: 'read' });
    if (!calls) body.prompt = 'Revisa el atlas de LomaDorada.\nFuente https://docs.example.org/atlas';
    if (!web) Object.assign(body, { prompt: 'Explica la conclusión anterior.', disableWebSearch: true, webSearchMode: 'auto' });
    const response = await h.generate(body);
    assert.equal(response.status, 200);
    const output = await response.text();
    assert.equal(acknowledged, Boolean(action));
    assert.ok(output.includes(fixtureAnswer));
    calls++;
    assert.equal(h.generations.length, calls);
    assert.equal(h.reads.length - previousReads, +web);
    assert.equal(h.db.rows.length, calls * 2);
    const context = h.generations.at(-1).context;
    assert.ok(context.includes('LomaDorada'), 'same-chat history survives changes to personal memory');
    assert.equal(context.includes('RosaAjena'), false);
    assert.deepEqual([context.includes('NimboVerde'), context.includes('NimboAzul')], expected, label);
    assert.doesNotMatch(output, /NimboVerde|NimboAzul|RosaAjena/);
    const captured = indices.slice(initial);
    // Web I/O and the actual dispatch are separate hand-offs. A plain
    // request now verifies its nonempty receipt too. Once an early check
    // removed those blocks, the provider cannot require the discarded index.
    const active = Number(expected.some(Boolean));
    assert.equal(checks - previousChecks, Number(web && !!captured[0]?.some(Boolean)) + active,
      'bounded revision reads at each personal hand-off for ' + label);
    assert.equal(profileChecks - previousProfileChecks, web ? Number(captured.length > 0) + active : 0,
      'permission checks between the page and the provider for ' + label);
    return captured;
  }
  const none = [false, false];
  const green = [true, false];
  const blue = [false, true];
  await run('start', green);
  await resume();
  await t.test('one revision check before a plain answer with personal context', () => run('plain', green, null, false));
  for (const failure of ['permission', 'revision']) {
    await t.test(failure + ' lookup failure keeps the page and omits personal context', async () => {
      fail = failure;
      try { await run(failure, none); } finally { fail = null; }
    });
  }
  await t.test('a late index read cannot restore the old context', async () => {
    delay = Promise.withResolvers();
    try { await run('late', none); } finally { delay.resolve(); delay = null; }
  });
  await t.test('opt out during the read', async () => {
    assert.deepEqual(await run('off', none, 'off'), [green]);
    assert.deepEqual(await value(), [{ content: before }]);
  });
  assert.deepEqual(await run('disabled', none), []);
  await resume();
  await commit('on');
  await run('enabled', green);
  await t.test('edit before model handoff', async () => {
    assert.deepEqual(await run('edit', none, 'edit'), [green]);
    assert.deepEqual(await value(), [{ content: after }]);
  });
  await run('updated', blue);
  await t.test('delete before model handoff', async () => {
    assert.deepEqual(await run('delete', none, 'delete'), [blue]);
    assert.deepEqual(await value(), []);
  });
  assert.deepEqual(await run('empty', none), [none]);
  await resume();
  assert.equal(h.counts.engine, 0);
  assert.equal(h.counts.usage, calls);
  assert.equal(h.counts.quota, calls);
  assert.deepEqual((await sql.query("SELECT user_id, content FROM user_memories")).rows,
    [{ user_id: 'other', content: foreign }]);

  // Commit after the last page read (or chat assembly) when the actual
  // outgoing messages already contain the earlier memory. Only the second
  // Express process can commit these changes to the shared database.
  const budget = load('./src/services/ai/token-budget');
  const preflight = budget.preflight;
  let pending;
  const acknowledged = [];
  t.mock.method(budget, 'preflight', async function (input) {
    const result = await preflight.call(this, input);
    if (pending) {
      const { action, marker } = pending;
      pending = null;
      assert.ok(JSON.stringify(input.contextMessages).includes(marker));
      await commit(action);
      acknowledged.push(action);
    }
    return result;
  });
  h.control.read = read;
  assert.ok((await h.vault.write('owner', { text: before })).ok);
  for (const [i, action] of ['off', 'edit', 'delete'].entries()) {
    await t.test('second process commits ' + action + ' during preflight', async () => {
      if (action === 'edit') await commit('on');
      pending = { action, marker: action === 'delete' ? 'NimboAzul' : 'NimboVerde' };
      const web = action === 'edit';
      const prevReads = h.reads.length;
      const prevRows = h.db.rows.length;
      const body = turn('reader-late-' + action, { permission: 'read',
        ...(web ? {} : { prompt: 'Explica la conclusión anterior.', disableWebSearch: true, webSearchMode: 'auto' }) });
      const response = await h.generate(body);
      assert.equal(response.status, 200);
      const output = await response.text();
      assert.equal(acknowledged.length, i + 1);
      assert.equal(acknowledged.at(-1), action);
      assert.match(output, /memory_context_changed/);
      assert.match(output, /"retryable":false/);
      assert.equal(output.match(/\[DONE\]/g)?.length, 1);
      assert.doesNotMatch(output, /NimboVerde|NimboAzul|RosaAjena/);
      assert.equal(h.generations.length, calls);
      assert.equal(h.reads.length - prevReads, Number(web));
      assert.equal(h.counts.usage, calls);
      assert.equal(h.counts.engine, 0);
      assert.equal(h.db.rows.length - prevRows, 0, 'no completed turn on rejection');
    });
  }
  assert.deepEqual(await value(), []);

  // Unlike earlier cases, run the real streaming service through the
  // application's retry path. Stub only the transport and optional repair.
  // Access already granted to attempt 1 cannot be withdrawn retroactively.
  const service = load('./src/services/ai-service');
  const generate = Object.getPrototypeOf(service).generateStream;
  let transport;
  t.mock.method(service, 'generateStream', function (args) {
    return generate.call(this, { ...args, qualityGuard: false, client: { chat: { completions: { create: transport } } } });
  });
  assert.ok((await h.vault.write('owner', { text: before })).ok);
  for (const changed of [false, true]) {
    await t.test(changed ? 'remote edit between attempts blocks reuse' : 'unchanged memory permits one provider retry', async () => {
      const attempts = [];
      const usage = h.counts.usage;
      const rows = h.db.rows.length;
      let edited = false;
      transport = async (input, options) => {
        attempts.push({ messages: JSON.stringify(input.messages), maxRetries: options?.maxRetries });
        if (attempts.length === 1) {
          if (changed) { await commit('edit'); edited = true; }
          throw Object.assign(Error('synthetic interruption'), { status: 503 });
        }
        return (async function* () {
          yield { choices: [{ delta: { content: fixtureAnswer } }] };
        })();
      };
      const body = turn('reader-transport-' + changed, { permission: 'read',
        prompt: 'Explica la conclusión anterior.', disableWebSearch: true, webSearchMode: 'auto' });
      const response = await h.generate(body);
      const output = await response.text();
      assert.equal(response.status, 200);
      assert.equal(edited, changed);
      assert.equal(attempts.length, changed ? 1 : 2);
      for (const attempt of attempts) {
        assert.equal(attempt.maxRetries, 0);
        assert.match(attempt.messages, /NimboVerde/);
        assert.doesNotMatch(attempt.messages, /NimboAzul|RosaAjena/);
      }
      assert.equal(output.match(/\[DONE\]/g)?.length, 1);
      assert.equal(h.counts.usage - usage, Number(!changed));
      assert.equal(h.db.rows.length - rows, changed ? 0 : 2);
      if (changed) {
        assert.match(output, /memory_context_changed/);
        assert.doesNotMatch(output, /"type":"usage"/);
        assert.deepEqual(await value(), [{ content: after }]);
      } else assert.ok(output.includes(fixtureAnswer));
    });
  }
}

if (process.argv[2] === 'peer' && process.send) {
  replica(process.argv[3]).catch(() => process.exit(1));
} else {
  require('node:test').test('reader handoff reflects edits committed on another server', { timeout: 90_000 }, verify);
}
