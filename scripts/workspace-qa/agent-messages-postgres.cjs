'use strict';

// Count actual SQL effects from a second session. The transport errors
// following COMMIT and UPDATE are injected only after PostgreSQL responds.
// All tables live in a throwaway, socket-only database.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { postgres, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { readTaskMessages, ensureTaskMessages, saveTaskAnswer } = load('./src/services/agents/task-message-store');

const taskFor = taskId => ({ taskId, chatId: 'chat-1', userId: 'owner', displayGoal: 'Pregunta ' + taskId, fileIds: [] });
const initial = { requireUser: false, content: 'Empezando', files: [], documentPolicy: { mode: 'chat_only' } };
const bind = (task, pair) => ({ ...task, userMessageId: pair.user.id, assistantMessageId: pair.assistant.id });
const finish = task => ({
  content: 'Respuesta verificada de ' + task.taskId,
  metadata: { source: 'agent-task', taskId: task.taskId, displayGoal: task.displayGoal, status: 'completed' },
});

test('agent messages survive duplicate producers, transactional rollback and missing acknowledgements', {
  timeout: 90_000,
}, async t => {
  const pg = await postgres(t);
  const { db, sql, client } = await pg(t, 'agent_messages');
  await seedConversation(sql);
  const other = client();
  t.after(() => other.$disconnect());
  const snapshot = async task => (await sql.query(`
    SELECT id, role, "chatId", content, metadata, "deletedAt", xmin::text AS revision
    FROM messages WHERE metadata->>'taskId' = $1 ORDER BY role, id`, [task.taskId])).rows;
  const checkPair = async (task, pair) => {
    const result = await snapshot(task);
    assert.deepEqual(result.map(r => [r.id, r.role, r.chatId, r.deletedAt]), [
      [pair.user.id, 'USER', task.chatId, null], [pair.assistant.id, 'ASSISTANT', task.chatId, null],
    ]);
    assert.equal(result[0].content, task.displayGoal);
    assert.equal(result[1].content, initial.content);
    assert.equal(result[1].metadata.status, 'running');
    return result;
  };

  await t.test('concurrent calls from two Prisma clients leave one pair with stable identifiers', async () => {
    const task = taskFor('simultaneous');
    const calls = await Promise.all(Array.from({ length: 12 }, (_, i) => ensureTaskMessages(i % 2 ? other : db, task, initial)));
    for (const pair of calls) {
      assert.equal(pair.user.id, calls[0].user.id);
      assert.equal(pair.assistant.id, calls[0].assistant.id);
    }
    const pair = calls[0];
    const before = await checkPair(task, pair);
    assert.equal(before[0].revision, before[1].revision, 'the initial pair committed in the same transaction');
    const bound = bind(task, pair);
    await ensureTaskMessages(other, bound, { ...initial, requireUser: true });
    assert.deepEqual(await snapshot(task), before);
    const contenders = [finish(task), { ...finish(task), content: 'Una respuesta tardía' }];
    const attempts = await Promise.allSettled(contenders.map((data, i) => saveTaskAnswer(i ? other : db, bound, pair, data)));
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1, 'only one answer may win');
    const winner = attempts.findIndex(r => r.status === 'fulfilled');
    const after = await snapshot(task);
    assert.deepEqual(after[0], before[0]);
    assert.equal(after[1].content, contenders[winner].content);
    assert.equal(after[1].id, pair.assistant.id);
    await assert.rejects(readTaskMessages(db, bound), { code: 'E_TASK_CONTEXT_CHANGED' });
    await assert.rejects(saveTaskAnswer(db, bound, pair, contenders[1 - winner]), { code: 'E_MESSAGE_PERSISTENCE' });
    assert.deepEqual(await snapshot(task), after);
  });

  await t.test('pool pressure re-acquires once before the first statement and inserts exactly one pair', async () => {
    // Hold every connection in this isolated Prisma pool. Let the real
    // maxWait lapse, release the blocked connections and then count
    // admissions, SQL callbacks and committed rows from a second session.
    const task = taskFor('pool-pressure');
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    let held = 0;
    let starts = 0;
    let callbacks = 0;
    const errors = [];
    const transactions = Array.from({ length: 8 }, () => db.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1`;
      if (++held === 8) ready.resolve();
      await release.promise;
    }, { maxWait: 10_000, timeout: 15_000 }));
    const holding = Promise.all(transactions);
    holding.catch(error => ready.reject(error));
    const pressured = {
      databasePoolConfig: { poolMax: 8, poolTimeoutMs: 1_000 },
      async $transaction(operation, options) {
        starts++;
        // PrismaPg only reports expiry *after* an adapter connection
        // becomes available. Native Prisma may report it immediately.
        const freePool = starts === 1 ? setTimeout(() => release.resolve(), options.maxWait + 100) : null;
        try {
          return await db.$transaction(tx => {
            callbacks++;
            return operation(tx);
          }, options);
        } catch (error) {
          errors.push(error?.code);
          throw error;
        } finally {
          clearTimeout(freePool);
          release.resolve();
        }
      },
    };
    try {
      await ready.promise;
      const pair = await ensureTaskMessages(pressured, task, initial);
      assert.deepEqual({ starts, callbacks }, { starts: 2, callbacks: 1 });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^(P2024|P2028)$/);
      await checkPair(task, pair);
      t.diagnostic('Full pool: ' + errors[0] + ' before entry, two acquisitions, one callback and two committed messages');
    } finally {
      release.resolve();
      await holding;
    }
  });

  await t.test('an actual constraint failure on ASSISTANT rolls back USER before retry', async () => {
    const task = taskFor('rollback');
    await sql.query(`ALTER TABLE messages ADD CONSTRAINT reject_fixture_answer
      CHECK (metadata->>'taskId' <> 'rollback' OR role <> 'ASSISTANT')`);
    try {
      await assert.rejects(ensureTaskMessages(db, task, initial), { code: 'E_HISTORY_UNAVAILABLE' });
      assert.deepEqual(await snapshot(task), []);
    } finally {
      await sql.query('ALTER TABLE messages DROP CONSTRAINT reject_fixture_answer');
    }
    const pair = await ensureTaskMessages(other, task, initial);
    await checkPair(task, pair);
  });

  await t.test('lost COMMIT and UPDATE receipts use readback and never issue another mutation', async () => {
    const task = taskFor('acknowledgements');
    let transactions = 0;
    let updates = 0;
    let reads = 0;
    const fault = {
      chat: other.chat,
      message: {
        findMany: args => other.message.findMany(args),
        findFirst: args => { reads++; return other.message.findFirst(args); },
      },
      async $transaction(operation, options) {
        transactions++;
        await db.$transaction(tx => operation({
          chat: tx.chat, $queryRaw: tx.$queryRaw.bind(tx),
          message: {
            findMany: args => tx.message.findMany(args),
            create: args => tx.message.create(args),
            update: args => { updates++; return tx.message.update(args); },
          },
        }), options);
        throw Error('synthetic transport lost the COMMIT receipt');
      },
    };
    const pair = await ensureTaskMessages(fault, task, initial);
    const before = await checkPair(task, pair);
    const next = finish(task);
    const ack = await saveTaskAnswer(fault, bind(task, pair), pair, next);
    assert.deepEqual([transactions, updates, reads], [2, 1, 1]);
    assert.equal(ack.id, pair.assistant.id);
    const after = await snapshot(task);
    assert.equal(after.length, 2);
    assert.deepEqual(after[0], before[0]);
    assert.equal(after[1].content, next.content);
    assert.deepEqual(after[1].metadata, next.metadata);
  });

  for (const target of ['question', 'chat', 'answer']) {
    await t.test('a queued final write rechecks the ' + target + ' after another transaction commits', async () => {
      const task = { ...taskFor('blocked-' + target), chatId: 'blocked-' + target };
      await sql.query('INSERT INTO chats(id, "userId") VALUES ($1,$2)', [task.chatId, task.userId]);
      const pair = await ensureTaskMessages(db, task, initial);
      const bound = bind(task, pair);
      const before = await checkPair(task, pair);
      // Hold both rows while an independent client tries to finish the task.
      // Wait for PostgreSQL's lock manager to confirm the overlap instead
      // of relying on arbitrary timing or a mocked Prisma callback.
      await sql.query('BEGIN');
      let pending;
      try {
        await sql.query('SELECT id FROM messages WHERE "chatId" = $1 FOR UPDATE', [task.chatId]);
        await sql.query('SELECT id FROM chats WHERE id = $1 FOR UPDATE', [task.chatId]);
        pending = Promise.allSettled([saveTaskAnswer(other, bound, pair, finish(task))]);
        const until = Date.now() + 3500;
        while (true) {
          const locks = await sql.query(`SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
          if (locks.rowCount) break;
          assert.ok(Date.now() < until, 'the independent writer must be waiting on our row lock');
          await require('node:timers/promises').setTimeout(10);
          await sql.query('SELECT pg_stat_clear_snapshot()');
        }
        if (target === 'chat') await sql.query("UPDATE chats SET \"userId\" = 'other' WHERE id = $1", [task.chatId]);
        if (target === 'question') await sql.query("UPDATE messages SET content = 'Una pregunta corregida' WHERE id = $1", [pair.user.id]);
        if (target === 'answer') await sql.query('UPDATE messages SET "deletedAt" = now() WHERE id = $1', [pair.assistant.id]);
        await sql.query('COMMIT');
      } catch (err) {
        await sql.query('ROLLBACK');
        await pending;
        throw err;
      }
      const [result] = await pending;
      const rows = await snapshot(task);
      assert.equal(result.status, 'rejected', target + ' changed while waiting for the row lock');
      assert.equal(result.reason.code, 'E_MESSAGE_PERSISTENCE');
      assert.equal(rows.length, 2);
      assert.equal(rows[1].content, initial.content);
      assert.equal(rows[1].metadata.status, 'running');
      if (target !== 'answer') assert.equal(rows[1].revision, before[1].revision);
    });
  }

  // Each mutation lands between the last context read and the guarded
  // final write. A failed write must leave every message version alone.
  for (const [reason, change] of [
    ['question-edited', "UPDATE messages SET content = 'Una pregunta diferente' WHERE id = $1"],
    ['question-hidden', 'UPDATE messages SET "deletedAt" = now() WHERE id = $1'],
    ['question-attachments', `UPDATE messages SET metadata = jsonb_set(metadata, '{fileIds}', '["later"]') WHERE id = $1`],
    ['answer-deleted', 'UPDATE messages SET "deletedAt" = now() WHERE id = $1'],
    ['answer-rebound', `UPDATE messages SET metadata = jsonb_set(metadata, '{taskId}', '"other"') WHERE id = $1`],
    ['chat-transferred', `UPDATE chats SET "userId" = 'other' WHERE id = $1`],
    ['chat-hidden', 'UPDATE chats SET "deletedAt" = now() WHERE id = $1'],
  ]) {
    await t.test('a stale final answer is refused after ' + reason, async () => {
      const task = taskFor(reason);
      task.chatId = 'inbox-' + reason;
      await sql.query('INSERT INTO chats(id, "userId") VALUES ($1,$2)', [task.chatId, task.userId]);
      const pair = await ensureTaskMessages(db, task, initial);
      const bound = bind(task, pair);
      const id = reason.startsWith('chat') ? task.chatId : reason.startsWith('answer') ? pair.assistant.id : pair.user.id;
      assert.equal((await sql.query(change, [id])).rowCount, 1);
      const versions = async () => (await sql.query(`
        SELECT xmin::text AS revision, to_jsonb(m) AS contents FROM messages m WHERE "chatId" = $1 ORDER BY id
      `, [task.chatId])).rows;
      const before = await versions();
      assert.equal(before.length, 2);
      await assert.rejects(saveTaskAnswer(other, bound, pair, finish(task)), { code: 'E_MESSAGE_PERSISTENCE' });
      assert.deepEqual(await versions(), before);
    });
  }
});
