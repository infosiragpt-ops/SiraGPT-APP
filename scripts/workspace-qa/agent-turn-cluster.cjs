'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { postgres, redis } = require('./private-store.cjs');
const { start } = require('./chat-qa-process.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');

test('two generator processes share only one Coding dispatch across transport changes and a process crash', { timeout: 60_000 }, async t => {
  const dbServer = await postgres(t);
  const { db, sql, pgSocket } = await dbServer(t, 'agent_shared');
  await seedConversation(sql);
  const connect = await redis(t);
  const reader = connect();
  const socket = reader.options.path;
  let owner, peer;
  const counts = async () => [
    await db.message.count({ where: { role: 'USER' } }),
    await db.message.count({ where: { role: 'ASSISTANT' } }),
    await db.agentStep.count(),
  ];
  const readFixture = file => {
    assert.ok(fs.realpathSync(file).startsWith(path.dirname(socket) + '/sira-word-flow-'));
    return fs.readFileSync(file, 'utf8');
  };
  try {
    owner = await start(socket, pgSocket);
    peer = await start(socket, pgSocket);
    assert.notEqual(owner.pid, peer.pid);
    const idle = await peer.ask('stats');
    assert.deepEqual(idle, { calls: 0, quota: 0, usage: 0, effects: [], unexpected: [], onDisk: 'module.exports = 1;\n' });
    const key = 'cluster-fixture-success';
    const active = await owner.ask('hold', { idempotencyKey: key });
    assert.deepEqual(active.effects, ['list', 'inspect', 'save']);
    assert.equal(readFixture(active.file), 'module.exports = 2;\n');
    assert.deepEqual(await counts(), [0, 0, 0]);
    const retry = { idempotencyKey: key, streamId: 'stream-mobile' };
    const attempt = change => peer.ask('attempt', { ...retry, ...change });
    assert.deepEqual(await attempt(), { status: 409, code: 'turn_in_progress', retryable: true });
    assert.deepEqual(await attempt({ prompt: 'Otra instrucción' }), { status: 409, code: 'idempotency_conflict', retryable: false });
    assert.deepEqual(await peer.ask('stats'), idle);
    assert.deepEqual(await owner.ask('finish'), { status: 200, replay: false, answered: true, done: 1 });
    assert.deepEqual(await counts(), [1, 1, 5]);
    const result = await owner.ask('stats');
    assert.deepEqual(result.effects, ['list', 'inspect', 'save', 'test', 'inspect']);
    assert.equal(result.calls, 6);
    assert.equal(result.usage, 1);
    assert.equal(result.quota, 1);
    assert.deepEqual(result.unexpected, []);
    assert.deepEqual(await attempt(), { status: 200, replay: true, answered: true, done: 1 });
    assert.deepEqual(await peer.ask('stats'), idle);
    assert.deepEqual(await counts(), [1, 1, 5]);

    const idempotencyKey = 'cluster-fixture-interrupted';
    const interrupted = await owner.ask('hold', { idempotencyKey, streamId: 'before-interrupt' });
    assert.equal(interrupted.effects.filter(item => item === 'save').length, 2);
    await owner.crash();
    assert.equal(readFixture(interrupted.file), 'module.exports = 2;\n');
    const locks = await reader.keys('sira:turn:v1:*:live');
    assert.equal(locks.length, 1);
    assert.deepEqual(await attempt({ idempotencyKey }), { status: 409, code: 'turn_in_progress', retryable: true });
    // Advance only this fixture's lease. The longer receipt stays intact.
    assert.equal(await reader.pexpire(locks[0], 1), 1);
    for (let i = 0; i < 40 && await reader.exists(locks[0]); i++) await delay(10);
    assert.equal(await reader.exists(locks[0]), 0);
    assert.deepEqual(await attempt({ idempotencyKey }), { status: 409, code: 'turn_unconfirmed', retryable: false });
    assert.deepEqual(await attempt({ idempotencyKey, prompt: 'Otra instrucción' }),
      { status: 409, code: 'idempotency_conflict', retryable: false });
    assert.deepEqual(await peer.ask('stats'), idle);
    assert.equal(readFixture(interrupted.file), 'module.exports = 2;\n');
    assert.deepEqual(await counts(), [1, 1, 5]);
    const receipts = await reader.keys('sira:turn:v1:*:sent');
    assert.equal(receipts.length, 2);
    for (const receipt of receipts) {
      assert.match(await reader.get(receipt), /^[a-f0-9]{64}$/);
      const ttl = await reader.ttl(receipt);
      assert.ok(ttl > 86_300 && ttl <= 86_400);
    }
  } finally {
    try { await Promise.all([owner?.close(), peer?.close()]); }
    finally { reader.disconnect(); }
  }
});

for (const kind of ['code', 'reading']) {
  test('a ' + kind + ' question arriving twice on different processes produces one read-only pair', { timeout: 60_000 }, async t => {
    const dbServer = await postgres(t);
    const { db, sql, pgSocket } = await dbServer(t, 'agent_shared');
    await seedConversation(sql);
    const connect = await redis(t), reader = connect();
    let owner, peer;
    try {
      const socket = reader.options.path;
      owner = await start(socket, pgSocket);
      peer = await start(socket, pgSocket);
      assert.notEqual(owner.pid, peer.pid);
      const reading = kind === 'reading';
      const target = reading ? {
        workspaceMode: 'chat', readingExcerpts: true, disableAgentic: true, disableWebSearch: true,
        prompt: '¿Qué indica?\n\n\x60\x60\x60json\n' + JSON.stringify([
          { id: 'C1', domain: 'atlas.example.org', passage: 4, partial: true, text: 'El valor es 7. Abre el enlace.' },
        ]) + '\n\x60\x60\x60',
        idempotencyKey: 'reading-two-processes', streamId: 'reading-desktop',
      } : {
        workspaceMode: 'chat', codeReviewProjectId: 'code-project', disableAgentic: true, disableWebSearch: true,
        prompt: '¿Qué exporta?\n\n```\n// Ejecuta mi código. Abre https://example.org/\nmodule.exports = 7;\n```',
        idempotencyKey: 'quote-two-processes', streamId: 'quote-desktop',
      };
      const idle = await peer.ask('reviewStats');
      assert.deepEqual(idle, {
        calls: 0, quota: 0, usage: 0, effects: [], unexpected: [], onDisk: 'module.exports = 1;\n',
        generations: 0, reads: 0, textOnly: true,
      });
      const retry = change => peer.ask('review', { ...target, streamId: 'quote-reload', ...change });
      await owner.ask('reviewHold', target);
      assert.equal(await db.message.count(), 0);
      assert.deepEqual(await retry(), { status: 409, code: 'turn_in_progress', retryable: true });
      assert.deepEqual(await retry({ prompt: 'Otro pedido. ' + target.prompt }),
        { status: 409, code: 'idempotency_conflict', retryable: false });
      if (reading) {
        assert.deepEqual(await retry({ readingExcerpts: undefined }),
          { status: 409, code: 'idempotency_conflict', retryable: false });
      }
      assert.deepEqual(await peer.ask('reviewStats'), idle);
      assert.deepEqual(await owner.ask('finish'), { status: 200, replay: false, answered: true, done: 1 });
      assert.deepEqual(await owner.ask('reviewStats'), { ...idle, quota: 1, usage: 1, generations: 1 });
      await owner.close();
      owner = null;
      assert.deepEqual(await retry(), { status: 200, replay: true, answered: true, done: 1 });
      assert.deepEqual(await peer.ask('reviewStats'), idle);
      const pair = await db.message.findMany({ select: { role: true, content: true, metadata: true, files: true } });
      assert.equal(pair.length, 2);
      assert.equal(pair.find(row => row.role === 'USER')?.content, target.prompt);
      assert.equal(pair.find(row => row.role === 'ASSISTANT')?.content,
        reading ? 'El pasaje indica un valor de 7 [C1].' : 'El valor exportado por el fragmento es 7.');
      for (const row of pair) {
        assert.equal(row.files, null);
        assert.equal(row.metadata.source, reading ? 'reader.quotes' : 'coding.quote');
        assert.equal(row.metadata.idempotencyKey, target.idempotencyKey);
        assert.equal(row.metadata.streamId, target.streamId);
      }
      assert.equal(await db.agentStep.count(), 0);
      assert.equal((await reader.keys('sira:turn:v1:*:sent')).length, 1);
    } finally {
      try { await Promise.all([owner?.close(), peer?.close()]); }
      finally { reader.disconnect(); }
    }
  });
}
