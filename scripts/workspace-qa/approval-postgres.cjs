'use strict';

// The real Cowork migration runs in an empty socket-only database. Neither
// real notifications nor a provider are involved in the permission tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { backend, load, postgres } = require('./private-store.cjs');
const { createTurnStop } = load('./src/services/ai/turn-stop');
const notify = load('./src/services/cowork/notify');
const notices = [];
notify.notifyRunState = async (_db, run, status) => { notices.push([run.id, status]); };
const permissions = load('./src/services/agent-harness/permission-manager');
const control = load('./src/services/cowork/control-plane');

const userId = 'owner';
const chatId = 'same-chat';
const toolName = 'write_file';
const migration = path.join(backend, 'prisma/migrations/20260726190000_add_cowork_control_plane/migration.sql');

function send(db, runId, ttlMs = 2000) {
  const controller = new AbortController();
  createTurnStop(controller);
  const card = Promise.withResolvers();
  let cards = 0;
  const decision = permissions.requestPermission({
    prisma: db, userId, chatId, toolName, runId, signal: controller.signal,
    ttlMs, args: { file: 'fictitious.txt' }, humanDescription: 'Guardar ejemplo ficticio',
    onRequest: value => { cards++; card.resolve(value); },
  });
  return {
    controller, decision, cards: () => cards,
    card: () => Promise.race([card.promise, decision.then(value => { throw Error('No card: ' + value.reason); })]),
    stop() {
      controller.__siraStopReason = 'user';
      controller.abort();
    },
  };
}

test('durable approval, cancellation and late answers on PostgreSQL', { timeout: 30_000 }, async t => {
  const store = await postgres(t);
  await t.test('control plane migration and independent observer', async suite => {
    const { sql, db, client } = await store(suite, 'qa_approvals');
    const reader = client();
    suite.after(() => reader.$disconnect());
    suite.after(() => permissions.resetForTests());
    await sql.query('CREATE TABLE users(id text PRIMARY KEY); CREATE TABLE chats(id text PRIMARY KEY);');
    await sql.query(fs.readFileSync(migration, 'utf8'));
    await sql.query("INSERT INTO users VALUES ('owner'), ('peer'); INSERT INTO chats VALUES ('same-chat');");
    const create = (id, status = 'running') => db.coworkRun.create({
      data: { id, userId, chatId, prompt: 'Pregunta ficticia', status, tokensEstimate: 48 },
    });
    const run = id => reader.coworkRun.findUniqueOrThrow({ where: { id } });
    const approval = runId => reader.agentApproval.findFirstOrThrow({ where: { runId } });
    const inspect = async runId => [(await run(runId)).status, (await approval(runId)).status];
    const result = (permissionId, user = userId) =>
      permissions.resolvePermission({ permissionId, decision: 'allow', userId: user, prisma: reader });

    await suite.test('browser disconnect preserves exactly its own pending card, explicit Stop denies the other', async () => {
      await create('first');
      await create('second');
      // This scenario measures disconnect vs Stop, independently of a
      // slow first Prisma read. Exercise expiry deterministically below.
      const a = send(db, 'first', 10_000);
      const b = send(db, 'second', 10_000);
      const [one, two] = await Promise.all([a.card(), b.card()]);
      assert.notEqual(one.permissionId, two.permissionId);
      b.controller.abort(); // socket loss alone does not cancel a durable approval
      assert.equal((await result(two.permissionId, 'peer')).status, 403);
      assert.deepEqual(await inspect('second'), ['waiting_approval', 'pending']);
      assert.deepEqual((await permissions.listPendingDurable(reader, userId)).map(row => row.id).sort(),
        [one.permissionId, two.permissionId].sort());
      a.stop();
      assert.deepEqual(await a.decision, { decision: 'deny', reason: 'run_cancelled' });
      assert.deepEqual(await inspect('first'), ['cancelled', 'denied']);
      assert.equal((await result(one.permissionId)).status, 409);
      assert.deepEqual(await inspect('second'), ['waiting_approval', 'pending']);
      assert.equal((await result(two.permissionId)).ok, true);
      assert.equal((await b.decision).decision, 'allow');
      assert.deepEqual(await inspect('second'), ['running', 'consumed']);
      await control.finishRun(reader, { runId: 'first', userId, status: 'completed' });
      assert.deepEqual(await inspect('first'), ['cancelled', 'denied']);
      const [count] = await reader.coworkCostDaily.findMany();
      assert.equal(count.runCount, 1);
      assert.equal(count.tokensEstimate, 48);
      assert.equal(await reader.agentAuditLog.count({ where: { runId: 'first', action: 'cowork.run.cancelled' } }), 1);
    });

    await suite.test('expired cards are neither listed nor claimable before or after the durable sweep', async () => {
      const past = new Date(Date.now() - 60_000);
      for (const id of ['expired-before-listing', 'expired-at-listing']) {
        await create(id, 'waiting_approval');
        const card = await db.agentApproval.create({
          data: { userId, chatId, runId: id, tool: toolName, expiresAt: past },
        });
        if (id === 'expired-before-listing') assert.equal((await result(card.id)).status, 410);
        const pending = await permissions.listPendingDurable(reader, userId);
        assert.ok(!pending.some(row => row.id === card.id));
        assert.equal((await result(card.id)).status, 409);
        const stored = await approval(id);
        assert.equal(stored.status, 'expired');
        assert.equal(stored.decision, 'timeout');
        assert.deepEqual(await inspect(id), ['waiting_approval', 'expired']);
      }
    });

    await suite.test('Stop between insert and commit emits no card or notification and cannot resume', async () => {
      const id = 'during';
      await create(id);
      const entered = Promise.withResolvers();
      const commit = Promise.withResolvers();
      // Introduce a barrier after the real INSERT in Prisma's transaction.
      const delayed = {
        agentApproval: db.agentApproval, coworkRun: db.coworkRun,
        $transaction: (fn) => db.$transaction(tx => fn({
          agentApproval: {
            create: async input => {
              const row = await tx.agentApproval.create(input);
              entered.resolve();
              await commit.promise;
              return row;
            },
            updateMany: input => tx.agentApproval.updateMany(input),
          },
          coworkRun: tx.coworkRun, coworkCostDaily: tx.coworkCostDaily, agentAuditLog: tx.agentAuditLog,
        })),
      };
      const entry = send(delayed, id, 1200);
      await entered.promise;
      assert.equal(await reader.agentApproval.count({ where: { runId: id } }), 0);
      entry.stop();
      commit.resolve();
      assert.deepEqual(await entry.decision, { decision: 'deny', reason: 'run_cancelled' });
      assert.deepEqual(await inspect(id), ['cancelled', 'denied']);
      assert.equal(entry.cards(), 0);
      assert.equal(notices.some(([runId]) => runId === id), false);
      assert.equal((await result((await approval(id)).id)).status, 409);
    });

    await suite.test('real tool wrapper never executes an interrupted proposal, and a separate approved tool executes once', async () => {
      const { z } = load('zod');
      const { createToolRegistry } = load('./src/services/agent-harness/tool-registry');
      const { createAgentEventStream } = load('./src/services/agent-harness/event-stream');
      let executions = 0;
      for (const allow of [false, true]) {
        const id = allow ? 'granted' : 'interrupted';
        await create(id);
        const controller = new AbortController();
        createTurnStop(controller);
        const card = Promise.withResolvers();
        const frames = [];
        const registry = createToolRegistry();
        registry.register({
          name: 'fixture_save', description: 'Simula guardar el archivo', inputSchema: z.object({}).strict(),
          permissionTier: 'confirm', execute: async () => { executions++; return { ok: true }; },
        });
        const stream = createAgentEventStream({
          signal: controller.signal,
          registry, permission: permissions,
          ctxInfo: { userId, chatId, prisma: db, coworkRunId: id },
          write(frame) {
            frames.push(frame);
            if (frame.type === 'permission_request') card.resolve(frame);
          },
        });
        const [guarded] = stream.wrapTools([registry.toAgentTool('fixture_save')]);
        const invoked = guarded.execute({}, {});
        try {
          const { permissionId } = await Promise.race([card.promise, invoked.then(() => { throw Error('Missing approval'); })]);
          assert.deepEqual(await inspect(id), ['waiting_approval', 'pending']);
          if (allow) {
            assert.equal((await result(permissionId)).ok, true);
            assert.equal((await invoked).ok, true);
            assert.deepEqual(await inspect(id), ['running', 'consumed']);
          } else {
            controller.__siraStopReason = 'user';
            controller.abort();
            await assert.rejects(invoked);
            assert.deepEqual(await inspect(id), ['cancelled', 'denied']);
            assert.equal((await result(permissionId)).status, 409);
          }
          assert.equal(frames.filter(f => f.type === 'permission_request').length, 1);
          assert.equal(frames.filter(f => f.type === 'tool_executing').length, Number(allow));
          assert.equal(frames.filter(f => f.type === 'tool_result').length, 1);
          assert.equal(executions, Number(allow));
        } finally {
          permissions.cancelRun(id);
          await Promise.allSettled([invoked]);
          await stream.finish({ interrupted: !allow });
        }
      }
    });

    await suite.test('a late decision rolls back if the run closed between read and claim', async () => {
      await create('offline', 'waiting_approval');
      const card = await db.agentApproval.create({
        data: { userId, chatId, runId: 'offline', tool: toolName, expiresAt: new Date(Date.now() + 60_000) },
      });
      const gated = {
        agentApproval: db.agentApproval,
        $transaction: async fn => {
          // A second server wins after permission lookup and before the CAS.
          await control.finishRun(reader, { runId: 'offline', userId, status: 'cancelled' });
          return db.$transaction(fn);
        },
      };
      const late = await permissions.resolvePermission({
        permissionId: card.id, decision: 'allow', userId, prisma: gated,
      });
      assert.equal(late.status, 409);
      assert.equal((await run('offline')).status, 'cancelled');
      assert.notEqual((await approval('offline')).status, 'approved');
      assert.equal((await permissions.listPendingDurable(reader, userId)).some(row => row.id === card.id), false);
      assert.equal((await result(card.id)).status, 409);
    });

    for (const timing of ['before', 'after']) await suite.test('one interrupted decision when the connection fails ' + timing + ' commit', async () => {
      const id = 'commit-' + timing;
      await create(id);
      const [before] = await reader.coworkCostDaily.findMany();
      let transactions = 0;
      const interrupted = {
        agentApproval: db.agentApproval, coworkRun: db.coworkRun,
        $transaction: async work => {
          const phase = ++transactions;
          const value = await db.$transaction(async tx => {
            const result = await work(tx);
            if (phase === 2 && timing === 'before') throw Error('fixture rollback');
            return result;
          });
          if (phase === 2 && timing === 'after') throw Error('fixture ack lost');
          return value;
        },
      };
      const entry = send(interrupted, id);
      const card = await entry.card();
      entry.stop();
      assert.deepEqual(await entry.decision, { decision: 'deny', reason: 'run_cancelled' });
      assert.equal(transactions, 3);
      assert.deepEqual(await inspect(id), ['cancelled', 'denied']);
      assert.equal((await result(card.permissionId)).status, 409);
      const [after] = await reader.coworkCostDaily.findMany();
      assert.equal(after.runCount - before.runCount, 1);
      assert.equal(after.tokensEstimate - before.tokensEstimate, 48);
      assert.equal(await reader.agentAuditLog.count({ where: { runId: id, action: 'cowork.run.cancelled' } }), 1);
    });

    await suite.test('an explicit resume consumes a durable grant once for the matching action', async () => {
      const id = 'resume';
      await create(id, 'waiting_approval');
      const card = await db.agentApproval.create({ data: {
        userId, chatId, runId: id, tool: toolName, args: { file: 'fictitious.txt' },
        expiresAt: new Date(Date.now() + 60_000),
      } });
      const answer = await result(card.id);
      assert.equal(answer.ok, true);
      assert.equal(answer.requiresResume, true);
      assert.deepEqual(await inspect(id), ['paused', 'approved']);
      await control.transitionRun(db, { runId: id, userId, action: 'resume' });
      const granted = send(db, id);
      assert.deepEqual(await granted.decision, { decision: 'allow', cached: true, durableGrant: true });
      assert.equal(granted.cards(), 0);
      assert.deepEqual(await inspect(id), ['running', 'consumed']);
      const retry = send(db, id);
      const renewed = await retry.card();
      assert.notEqual(renewed.permissionId, card.id);
      retry.stop();
      assert.equal((await retry.decision).decision, 'deny');
      const states = await reader.agentApproval.findMany({ where: { runId: id }, orderBy: { createdAt: 'asc' } });
      assert.deepEqual(states.map(row => row.status), ['consumed', 'denied']);
    });

    await suite.test('an old approved action cannot be consumed on a closed task', async () => {
      await create('previous', 'cancelled');
      await db.agentApproval.create({ data: {
        userId, chatId, runId: 'previous', tool: toolName, args: { file: 'fictitious.txt' },
        status: 'approved', expiresAt: new Date(Date.now() + 60_000),
      } });
      const entry = send(db, 'previous');
      assert.equal((await entry.decision).decision, 'deny');
      assert.equal(entry.cards(), 0);
      assert.deepEqual(await inspect('previous'), ['cancelled', 'approved']);
      assert.equal(await db.agentApproval.count({ where: { runId: 'previous' } }), 1);
    });
  });
});
