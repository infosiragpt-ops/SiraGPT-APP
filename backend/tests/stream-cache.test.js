'use strict';

/**
 * Phase 8E.3 — regression coverage for the quick-lru-backed stream cache.
 *
 * The previous Map+reaper implementation had no unit coverage. These
 * tests lock the contract that the SSE chat handler relies on:
 *  - the handle returned by start() mutates the same entry that resume()
 *    sees, so a tab reload mid-stream pulls partial content
 *  - complete() / fail() flip the snapshot status without dropping the
 *    accumulated content
 *  - forget() removes the entry on demand
 *  - the LRU honors maxSize so a runaway producer cannot fill memory
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const streamCache = require('../src/services/stream-cache');

test.beforeEach(async () => { await streamCache._reset(); });

test('start + append + resume returns the partial snapshot', async () => {
  const handle = await streamCache.start('u1', 'c1', { title: 'hi' });
  handle.append('hola ');
  handle.append('mundo');
  const snap = await streamCache.resume('u1', 'c1');
  assert.equal(snap.status, 'streaming');
  assert.equal(snap.content, 'hola mundo');
  assert.equal(snap.title, 'hi');
  assert.equal(snap.error, null);
});

test('complete flips status to done and preserves content', async () => {
  const handle = await streamCache.start('u1', 'c1');
  handle.append('parcial');
  handle.complete();
  const snap = await streamCache.resume('u1', 'c1');
  assert.equal(snap.status, 'done');
  assert.equal(snap.content, 'parcial');
});

test('fail flips status to error and records the message', async () => {
  const handle = await streamCache.start('u1', 'c1');
  handle.append('parcial');
  handle.fail('upstream timeout');
  const snap = await streamCache.resume('u1', 'c1');
  assert.equal(snap.status, 'error');
  assert.equal(snap.error, 'upstream timeout');
  assert.equal(snap.content, 'parcial');
});

test('resume returns null for an unknown chat', async () => {
  const snap = await streamCache.resume('ghost', 'never-started');
  assert.equal(snap, null);
});

test('forget evicts the entry so a subsequent resume is null', async () => {
  const handle = await streamCache.start('u1', 'c1');
  handle.append('something');
  handle.forget();
  const snap = await streamCache.resume('u1', 'c1');
  assert.equal(snap, null);
});

test('append after forget re-creates the entry under sliding TTL', async () => {
  const handle = await streamCache.start('u1', 'c1');
  handle.append('part-1');
  handle.forget();
  // The handle still has a closure over the cache; appending after a
  // forget re-inserts the entry. This matches the existing behavior so
  // late writers do not silently drop chunks.
  handle.append('part-2');
  const snap = await streamCache.resume('u1', 'c1');
  assert.equal(snap.content, 'part-1part-2');
});

test('two distinct chats are isolated by composite key', async () => {
  const a = await streamCache.start('u1', 'chatA');
  const b = await streamCache.start('u1', 'chatB');
  a.append('A');
  b.append('B');
  assert.equal((await streamCache.resume('u1', 'chatA')).content, 'A');
  assert.equal((await streamCache.resume('u1', 'chatB')).content, 'B');
});

test('cache size never exceeds the configured maxSize under bulk load', async () => {
  // Default cap is 1000. We push twice that with distinct chats and
  // verify the LRU evicts oldest, not crashes nor grows unbounded.
  for (let i = 0; i < 2200; i++) {
    const h = await streamCache.start(`u${i}`, `chat${i}`);
    h.append('x');
  }
  const size = await streamCache._size();
  assert.ok(size <= 1000, `size ${size} should be capped at 1000`);
});

test('a delayed previous turn cannot replace a younger stream in the same chat', async () => {
  const old = await streamCache.start('owner', 'same');
  old.append('A');
  const current = await streamCache.start('owner', 'same');
  current.append('B');
  old.append('x');
  old.replace('old');
  old.setAgentProgress({ taskId: 'previous', percent: 99 });
  old.complete();
  old.fail('irrelevant');
  old.forget();
  const live = await streamCache.resume('owner', 'same');
  assert.equal(live.content, 'B');
  assert.equal(live.taskId, null);
  assert.equal(live.status, 'streaming');
  current.forget();
  old.append('z');
  assert.equal(await streamCache.resume('owner', 'same'), null);
});

test('stopping freezes only visible data, including edits, and ignores later mutations', async () => {
  const turn = await streamCache.start('owner', 'room');
  turn.append('Initial');
  turn.replace('Corrected');
  turn.append(' part');
  assert.equal(turn.stop(), 'Corrected part');
  turn.append(' late');
  turn.replace('replacement');
  turn.complete();
  turn.fail('error');
  turn.setAgentProgress({ taskId: 'old' });
  assert.equal(await streamCache.updateAgentProgress('owner', 'room', { phase: 'live' }), null);
  assert.equal(turn.stop(), 'Corrected part');
  const snap = await streamCache.resume('owner', 'room');
  assert.equal(snap.status, 'cancelled');
  assert.equal(snap.content, 'Corrected part');
  assert.equal(snap.error, null);
  assert.equal(snap.taskId, null);
});

test('chat identifiers cannot collide across owner boundaries or the anonymous namespace', async () => {
  const keys = [['demo:1', '2'], ['demo', '1:2'], ['anon', 'test'], [null, 'test']];
  await Promise.all(keys.map(async ([user, chat], i) => {
    const handle = await streamCache.start(user, chat);
    handle.append('synthetic-' + i);
  }));
  for (const [i, [user, chat]] of keys.entries()) {
    assert.equal((await streamCache.resume(user, chat)).content, 'synthetic-' + i);
  }
});
