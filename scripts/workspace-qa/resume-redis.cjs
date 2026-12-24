'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { redis } = require('./private-store.cjs');

// Like chat-qa-process.cjs, but each child drives a gated, multi-frame model
// and can issue a real Last-Event-ID request to its own Express listener.
async function start(socket) {
  const dir = fs.mkdtempSync(path.join(path.dirname(socket), 'replica-'));
  const child = fork(path.join(__dirname, 'resume-router.cjs'), [socket], {
    cwd: dir, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NODE_ENV: 'test', LANG: 'C.UTF-8' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  let failed = false;
  async function ask(op, kind, cursor, otherChat = false) {
    const signal = AbortSignal.timeout(20_000);
    const message = once(child, 'message', { signal });
    try {
      if (op) child.send({ op, kind, cursor, otherChat });
      const [event] = await Promise.race([message, exited]);
      if (!event || typeof event !== 'object') throw Error('Replica exited while waiting for ' + (op || 'startup'));
      if (event.failure) throw Error(event.failure);
      return event.result;
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  async function close() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (!failed) await ask('end').catch(() => {});
    if (failed) child.kill('SIGKILL');
    await exited;
  }
  try {
    assert.equal(await ask(), 'ready');
    return { ask, close, pid: child.pid };
  } catch (error) {
    await close();
    throw error;
  }
}

function keyOf(cursor) {
  return 'sira:sse-resume:' + cursor.slice(0, cursor.lastIndexOf(':'));
}

async function waitForRecord(inspector, cursor, predicate) {
  const key = keyOf(cursor);
  for (let i = 0; i < 500; i++) {
    const raw = await inspector.get(key);
    if (raw) {
      const record = JSON.parse(raw);
      if (predicate(record)) {
        assert.ok(await inspector.pttl(key) > 0, 'every cursor has a bounded lifetime');
        return record;
      }
    }
    await delay(20);
  }
  throw Error('Timed out waiting for the durable stream state');
}

test('two Express processes resume the same Redis-backed turn without another generation or a false DONE', { timeout: 90_000 }, async t => {
  const connect = await redis(t);
  const inspector = connect();
  let owner, peer;
  try {
    owner = await start(inspector.options.path);
    peer = await start(inspector.options.path);
    assert.notEqual(owner.pid, peer.pid);
    const { cursor, cap } = await owner.ask('open', 'pending');
    await waitForRecord(inspector, cursor, record => record.chunks.length === 1);
    assert.equal((await peer.ask('follow', 'pending', cursor, true)).status, 403);
    assert.equal(await peer.ask('foreign', 'pending', cursor), 404);
    assert.equal((await peer.ask('read', 'pending', cursor, true)).status, 403);
    // GET rejects a cursor from another user before consulting chat storage.
    assert.equal(await peer.ask('foreignRead', 'pending', cursor), 403);
    // Compare wire semantics while the producer is stopped at a known
    // boundary. GET carries neither the body nor the idempotency key.
    let readChecks = 0;
    async function compare(instance, kind, since) {
      const read = await instance.ask('read', kind, since);
      const legacy = await instance.ask('follow', kind, since);
      assert.deepEqual(read, legacy, 'same replay by GET and legacy POST for ' + kind);
      readChecks++;
      return read;
    }
    const first = await compare(peer, 'pending', cursor);
    assert.equal(first.status, 200);
    assert.equal(first.error, 'stream_resume_pending');
    assert.equal(first.done, 0);
    assert.equal(first.text, 'inicio ');
    assert.ok(first.last === cursor);
    await owner.ask('advance', 'pending');
    await waitForRecord(inspector, cursor, record => record.chunks.length === 2);
    const second = await compare(peer, 'pending', cursor);
    assert.equal(second.error, 'stream_resume_pending');
    assert.equal(second.done, 0);
    assert.equal(second.text, 'inicio medio ');
    assert.ok(second.last !== first.last && keyOf(second.last) === keyOf(cursor));
    await owner.ask('finish', 'pending');
    await waitForRecord(inspector, cursor, record => record.complete);
    const finished = await compare(peer, 'pending', second.last);
    assert.equal(finished.text, 'medio final', 'the replay includes the last consumed frame');
    assert.equal(finished.done, 1);
    assert.equal(finished.error, null);
    assert.deepEqual(await owner.ask('history', 'pending'), {
      own: true, roles: ['USER', 'ASSISTANT'], reply: 'inicio medio final',
    });
    await inspector.pexpire(keyOf(cursor), 1);
    await delay(20);
    assert.deepEqual(await compare(peer, 'pending', second.last), { status: 410, error: 'stream_resume_expired' });

    const exact = await owner.ask('open', 'exact');
    await owner.ask('advance', 'exact');
    const atCap = await owner.ask('finish', 'exact');
    assert.equal(atCap.count, cap);
    assert.equal(atCap.warnings, 0);
    assert.equal(atCap.done, 1);
    const certified = await waitForRecord(inspector, exact.cursor, record => record.complete);
    assert.equal(certified.completedChunks, cap);
    assert.equal(certified.chunks.length, cap);
    const tail = await compare(peer, 'exact', atCap.beforeLast);
    assert.equal(tail.text, 'xfin');
    assert.equal(tail.done, 1);
    assert.equal(tail.error, null);
    // Simulate a missing earlier block in the disposable Redis snapshot.
    // Keep its valid terminal count intact. A second process must notice.
    certified.chunks.splice(1, 1);
    assert.equal(await inspector.set(keyOf(exact.cursor), JSON.stringify(certified), 'XX', 'KEEPTTL'), 'OK');
    const damaged = await compare(peer, 'exact', exact.cursor);
    assert.equal(damaged.error, 'stream_resume_degraded');
    assert.equal(damaged.text, '');
    assert.equal(damaged.done, 0);

    const over = await owner.ask('open', 'overflow');
    await owner.ask('advance', 'overflow');
    const degraded = async instance => {
      const result = await compare(instance, 'overflow', over.cursor);
      assert.equal(result.status, 200);
      assert.equal(result.error, 'stream_resume_degraded');
      assert.equal(result.retryable, false);
      assert.equal(result.text, '');
      assert.equal(result.done, 0);
    };
    await degraded(owner);
    const marker = await waitForRecord(inspector, over.cursor, record => record.resumeDegraded);
    assert.deepEqual(marker.chunks, [], 'a lost replacement must not expose its old draft');
    await degraded(peer);
    // Expire only this fixture's early warning. The live owner still knows
    // about the gap and must persist it again when the turn finishes.
    assert.equal(await inspector.pexpire(keyOf(over.cursor), 1), 1);
    await delay(20);
    assert.equal((await compare(peer, 'overflow', over.cursor)).status, 410);
    const live = await owner.ask('finish', 'overflow');
    assert.equal(live.count, cap);
    assert.equal(live.warnings, 1);
    assert.equal(live.text, 'corrección final');
    assert.equal(live.done, 1);
    assert.equal(live.error, null);
    await waitForRecord(inspector, over.cursor, record => record.resumeDegraded && !record.complete);
    assert.deepEqual(await owner.ask('history', 'overflow'), {
      own: true, roles: ['USER', 'ASSISTANT'], reply: 'corrección final',
    });
    const source = await owner.ask('stats');
    assert.deepEqual(source, { calls: 3, reads: 3, rows: 6, quota: 3, usage: 3, unexpected: [] });
    await owner.close();
    await degraded(peer);
    const audit = await peer.ask('stats');
    assert.deepEqual(audit, { calls: 0, reads: 0, rows: 0, quota: 0, usage: 0, unexpected: [] });
    t.diagnostic(JSON.stringify({ cap, readChecks, pending: 2, exactTail: tail.text, overflowWarnings: live.warnings, owner: source, peer: audit }));
  } finally {
    try { await Promise.all([owner?.close(), peer?.close()]); }
    finally { inspector.disconnect(); }
  }
});
