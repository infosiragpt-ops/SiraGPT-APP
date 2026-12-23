'use strict';

// Two independent Node heaps and the real fast-search + RedisStore path.
// Only the provider ladder is synthetic. No Express identity, model or
// customer data is involved. This measures cache scope, not permissions.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { setImmediate: turn } = require('node:timers/promises');
const { redis, load } = require('./private-store.cjs');

async function replica(socket) {
  if (!process.send || process.env.NODE_ENV !== 'test' ||
      !/^\/tmp\/sira-redis-[A-Za-z0-9]{6}\/redis\.sock$/.test(socket) ||
      fs.realpathSync(socket) !== socket || !fs.lstatSync(socket).isSocket() ||
      fs.statSync(path.dirname(socket)).uid !== process.getuid() ||
      (fs.statSync(path.dirname(socket)).mode & 0o077) !== 0) throw Error('Private Redis fixture only');
  process.env.REDIS_URL = socket;
  // Capture the production client's command stream for a PING barrier after
  // fire-and-forget writes. Do not replace commands or pass options.redis,
  // which would turn off the normal provider coalescing policy.
  const cache = load('./src/cache/RedisStore');
  const create = cache.createRedisStore;
  let client, prefix;
  cache.createRedisStore = (env, options) => {
    const store = create(env, options);
    client = store._redis;
    prefix = options.prefix;
    assert.equal(client.options.path, socket);
    return store;
  };
  const fast = load('./src/services/agents/web-search/fast-search');
  const context = new AsyncLocalStorage();
  const tasks = new Map();
  let starts = 0, cancelled = 0;
  fast.LADDER.splice(0, fast.LADDER.length, {
    id: 'fixture', tier: 'free', enabled: () => true,
    async run(_q, { signal }) {
      const task = context.getStore();
      starts++;
      task.started.resolve();
      if (task.gate) {
        // Deliberately finish even if abandoned, to catch late cache writes.
        signal.addEventListener('abort', () => { cancelled++; }, { once: true });
        await task.gate.promise;
      }
      if (task.title === 'offline') throw Error('offline');
      if (!task.title) return [];
      return [{ url: 'https://atlas.example.org/data', title: task.title }];
    },
  });
  fast.getMetrics();
  await client.ping();
  async function handle({ op, name, input }) {
    if (op === 'ready') return { prefix, pid: process.pid };
    if (op === 'end') { client.disconnect(); return true; }
    if (op === 'run' || op === 'start') {
      assert(!tasks.has(name));
      const { userId, q, title, chatId = 'one', freshness, domains, refresh, hold } = input;
      const ctrl = new AbortController();
      const task = { ctrl, title, started: Promise.withResolvers(), gate: hold && Promise.withResolvers() };
      tasks.set(name, task);
      task.done = context.run(task, () => fast.fastSearch(q, {
        userId, chatId, maxResults: 10, freshness, domains, refresh, signal: ctrl.signal,
      })).then(value => ({
        cached: value.cached, title: value.results[0]?.title ?? null, limited: Boolean(value.rateLimited),
        failed: value.attempts.some(item => !item.ok),
      }), err => {
        if (!ctrl.signal.aborted) throw err;
        return { aborted: true };
      });
      if (hold) {
        await Promise.race([task.started.promise, task.done.then(() => { throw Error('Provider was not reached'); })]);
        await client.ping(); // Confirm Redis observed this start before the competing process.
      }
      if (op === 'start') return { starts, shared: fast.getMetrics().counters.sharedCalls };
    }
    const task = tasks.get(name);
    assert(task);
    if (op === 'abort') { task.ctrl.abort(); return task.done; }
    task.gate?.resolve();
    const value = await task.done;
    tasks.delete(name);
    // The reservation and the write are both asynchronous. Flush each
    // phase through the same connection before inspecting the private DB.
    await client.ping();
    await turn();
    await client.ping();
    await turn();
    return { ...value, starts, cancelled, counters: fast.getMetrics().counters };
  }
  process.on('message', async req => {
    try {
      const value = await handle(req);
      process.send({ value }, () => { if (req.op === 'end') process.disconnect(); });
    } catch (err) { process.send({ error: err.stack }); }
  });
  process.once('disconnect', () => client.disconnect());
}

async function spawnReplica(socket) {
  const dir = fs.mkdtempSync(path.join(path.dirname(socket), 'reader-'));
  const child = fork(__filename, ['--replica', socket], {
    cwd: dir, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: dir, TMPDIR: dir, LANG: 'C.UTF-8',
      SIRAGPT_FAST_SEARCH_USER_RPM: '3', SIRAGPT_FAST_SEARCH_FREE_TIMEOUT_MS: '12000',
      SIRAGPT_FAST_SEARCH_DEADLINE_MS: '15000' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  async function send(op, name = 'one', input) {
    const next = once(child, 'message', { signal: AbortSignal.timeout(20_000) });
    child.send({ op, name, input });
    const [msg] = await next;
    if (msg.error) throw Error(msg.error);
    return msg.value;
  }
  async function close() {
    if (child.connected) await send('end').catch(() => child.kill());
    if (child.exitCode === null && !child.signalCode && !child.connected) child.kill();
    await exited;
  }
  try {
    const ready = await send('ready');
    return { ...ready, close, send, run: input => send('run', 'one', input) };
  } catch (err) { await close(); throw err; }
}

if (process.argv[2] === '--replica') {
  replica(process.argv[3]).catch(err => { console.error(err); process.exit(1); });
} else require('node:test').test('private reader Redis cache with two search processes', { timeout: 90_000 }, async t => {
  const connect = await redis(t);
  const db = connect();
  let a, b;
  try {
    a = await spawnReplica(db.options.path);
    b = await spawnReplica(db.options.path);
    assert.notEqual(a.pid, b.pid);
    assert.equal(a.prefix, b.prefix);
    // The database was created here, contains only these synthetic answers
    // and disappears with the test. Do not rely on a production key digest.
    const keys = () => db.keys(a.prefix + '*');
    async function byTitle(title) {
      for (const key of await keys()) {
        const data = JSON.parse(await db.get(key));
        if (data?.results?.[0]?.title === title) return key;
      }
      throw Error('Redis answer missing: ' + title);
    }
    const titleAt = async key => JSON.parse(await db.get(key))?.results?.[0]?.title ?? null;
    await t.test('a legacy cache record is usable and an explicit refresh upgrades it', async () => {
      const req = { userId: 'qa-compatibility', q: 'synthetic legacy', title: 'v2 legacy' };
      await a.run(req);
      const key = await byTitle(req.title);
      const legacy = JSON.parse(await db.get(key));
      delete legacy._cacheOrder;
      await db.set(key, JSON.stringify(legacy), 'KEEPTTL');
      const result = await b.run({ ...req, title: 'unneeded' });
      assert.equal(result.cached, true);
      assert.equal(result.title, req.title);
      await b.run({ ...req, title: 'upgraded', refresh: true });
      assert.equal(await titleAt(key), 'upgraded');
      assert.match(JSON.parse(await db.get(key))._cacheOrder, /^\d+$/);
    });
    await t.test('per-account query and filters, same-account chat reuse, Redis TTL and independent L1 copies', async st => {
      const req = { q: 'synthetic solar atlas', userId: 'qa-owner', title: 'edition one', freshness: 'day' };
      const initial = await a.run(req);
      assert.equal(initial.cached, false);
      const key = await byTitle(req.title);
      const data = await db.get(key);
      assert(!data.includes(req.q) && !data.includes(req.userId));
      const ttl = await db.pttl(key);
      assert(ttl > 0 && ttl <= 90_000);
      const orderTtl = await db.pttl(key + ':order');
      assert(orderTtl > ttl && orderTtl <= 150_000);
      const nextChat = { ...req, title: 'unused', chatId: 'two' };
      for (const process of [a, b]) {
        const cached = await process.run(nextChat);
        assert.equal(cached.cached, true);
        assert.equal(cached.title, req.title);
      }
      assert.equal((await b.run({ ...nextChat, userId: 'qa-other', title: 'other account' })).title, 'other account');
      assert.equal((await b.run({ ...nextChat, domains: ['example.org'], title: 'site only' })).title, 'site only');
      assert.equal((await b.run({ ...nextChat, freshness: 'month', title: 'monthly' })).title, 'monthly');
      const updated = await a.run({ ...req, refresh: true, title: 'edition two' });
      assert.equal(updated.cached, false);
      assert.equal(await titleAt(key), 'edition two');
      assert.equal((await a.run(req)).title, 'edition two');
      st.diagnostic('After update: Redis edition two; warm peer L1 ' + (await b.run(req)).title + '; TTL ms ' + ttl);
      const expire = { userId: 'qa-expiry', q: 'synthetic expiry', title: 'before expiry' };
      await a.run(expire);
      const old = await byTitle(expire.title);
      await db.pexpire(old, 0);
      assert.equal(await db.exists(old), 0);
      const fresh = await b.run({ ...expire, title: 'after expiry' });
      assert.equal(fresh.cached, false);
      assert.equal(fresh.title, 'after expiry');
      assert.equal(await titleAt(old), 'after expiry');
    });

    await t.test('shared cancellation is per caller; the last Stop cannot populate Redis', async () => {
      const req = { q: 'synthetic cancellation', userId: 'qa-stop', refresh: true };
      const first = await a.send('start', 'lead', { ...req, title: 'survivor', hold: true });
      const peer = await a.send('start', 'join', { ...req, title: 'duplicate' });
      assert.equal(peer.shared, first.shared + 1);
      assert.deepEqual(await a.send('abort', 'lead'), { aborted: true });
      await a.send('finish', 'lead');
      assert.equal((await a.send('finish', 'join')).title, 'survivor');
      const key = await byTitle('survivor');
      await a.send('start', 'stop', { ...req, title: 'abandoned', hold: true });
      assert.deepEqual(await a.send('abort', 'stop'), { aborted: true });
      assert.equal((await a.send('finish', 'stop')).cancelled, 1);
      assert.equal(await titleAt(key), 'survivor');
      assert.equal((await b.run({ ...req, refresh: false })).title, 'survivor');
    });

    await t.test('quota charges network calls, normal hits survive exhaustion, counters are local', async () => {
      const req = { userId: 'qa-limited', q: 'synthetic limits', refresh: true };
      for (const title of ['budget one', 'budget two', 'budget three']) {
        assert.equal((await a.run({ ...req, title })).title, title);
      }
      assert.equal((await a.run({ ...req, title: 'denied' })).limited, true);
      assert.equal((await a.run({ ...req, refresh: false })).title, 'budget three');
      assert.equal((await b.run({ ...req, title: 'peer budget' })).title, 'peer budget');
    });

    await t.test('confirmed empty refresh retires the matching Redis result, failures do not', async () => {
      const req = { userId: 'qa-empty', q: 'synthetic empty', refresh: true };
      await a.run({ ...req, title: 'before empty' });
      const key = await byTitle('before empty');
      assert.equal((await a.run({ ...req, title: 'offline' })).failed, true);
      assert.equal(await titleAt(key), 'before empty');
      const empty = await a.run({ ...req, title: null });
      assert.equal(empty.failed, false);
      assert.equal(await titleAt(key), null);
      assert.deepEqual(Object.keys(JSON.parse(await db.get(key))), ['_cacheOrder']);
      assert(await db.pttl(key) > 0);
      const next = await b.run({ ...req, title: 'resumed', refresh: false });
      assert.equal(next.cached, false);
      assert.equal(next.title, 'resumed');
    });

    for (const [kind, old] of [['positive', 'old'], ['empty', null]]) {
      await t.test('a late ' + kind + ' refresh cannot displace a newer successful replica', async () => {
        const req = { q: 'synthetic race ' + kind, userId: 'qa-race-' + kind, refresh: true };
        await a.send('start', 'late', { ...req, title: old, hold: true });
        const title = 'latest ' + kind;
        assert.equal((await b.run({ ...req, title })).title, title);
        const key = await byTitle(title);
        const delayed = await a.send('finish', 'late');
        assert.equal(await titleAt(key), title);
        assert(delayed.counters.supersededWrites > 0);
        const peer = await a.run({ ...req, title: 'unneeded', refresh: false });
        assert.equal(peer.cached, true);
        assert.equal(peer.title, title);
      });
    }

    await t.test('a completed empty refresh also prevents the older response from restoring a hit', async () => {
      const req = { userId: 'qa-no-results', q: 'synthetic removed', refresh: true };
      await a.run({ ...req, title: 'no longer available' });
      const key = await byTitle('no longer available');
      await a.send('start', 'late', { ...req, title: 'stale', hold: true });
      assert.equal((await b.run({ ...req, title: null })).failed, false);
      await a.send('finish', 'late');
      assert.equal(await titleAt(key), null);
      assert.equal((await b.run({ ...req, refresh: false, title: 'new publication' })).cached, false);
      assert.equal(await titleAt(key), 'new publication');
    });

    await t.test('a newer failure is not a successful update and must not displace usable data', async () => {
      const req = { userId: 'qa-failed', q: 'synthetic outage', refresh: true };
      await a.send('start', 'slow', { ...req, title: 'usable', hold: true });
      assert.equal((await b.run({ ...req, title: 'offline' })).failed, true);
      await a.send('finish', 'slow');
      const result = await b.run({ ...req, title: 'unneeded', refresh: false });
      assert.equal(result.cached, true);
      assert.equal(result.title, 'usable');
    });

    for (const stopped of [false, true]) {
      await t.test('a joined refresh carries its intent only while subscribed, stopped=' + stopped, async () => {
        const req = { userId: 'qa-mixed-' + stopped, q: 'synthetic mixed' };
        await a.send('start', 'slow', { ...req, title: 'older positive', refresh: true, hold: true });
        const lead = await b.send('start', 'ordinary', { ...req, title: null, hold: true });
        const join = await b.send('start', 'reload', { ...req, title: 'duplicate', refresh: true });
        assert.equal(join.shared, lead.shared + 1);
        const other = await b.run({ ...req, userId: 'qa-unrelated-' + stopped, title: 'other reader', refresh: true });
        assert.equal(other.title, 'other reader');
        assert.equal(other.cached, false);
        if (stopped) assert.deepEqual(await b.send('abort', 'reload'), { aborted: true });
        assert.equal((await b.send('finish', 'ordinary')).title, null);
        const result = await b.send('finish', 'reload');
        assert.equal(stopped ? result.aborted : result.title, stopped ? true : null);
        await a.send('finish', 'slow');
        const check = await a.run({ ...req, title: 'new provider' });
        assert.equal(check.cached, stopped);
        assert.equal(check.title, stopped ? 'older positive' : 'new provider');
      });
    }
  } finally {
    await Promise.all([a?.close(), b?.close()]);
    db.disconnect();
  }
});
