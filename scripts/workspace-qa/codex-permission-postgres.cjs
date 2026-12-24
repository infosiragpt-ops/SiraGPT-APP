'use strict';

// Real Prisma transactions, receipt replay and independent PostgreSQL clients.
// A recording queue and publisher keep model work and external I/O out of this check.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { backend, load, postgres } = require('./private-store.cjs');
const { installTables } = require('./coding-tables.cjs');

const userId = 'code-user';
const projectId = 'code-project';
const permissionId = 'fixture-permission';
const permission = {
  permissionId, toolName: 'read_file', bindingHash: 'a'.repeat(64), humanDescription: 'Consultar una nota ficticia',
};

async function waitForBlocked(sql, count) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const { rows: [row] } = await sql.query('SELECT count(distinct pid)::int AS n FROM pg_locks WHERE NOT granted');
    if (row.n >= count) return;
    await delay(8);
  }
  assert.fail('Expected ' + count + ' concurrent operations waiting on PostgreSQL');
}

test('Apps approval, status and event receipts commit together', { timeout: 60_000 }, async t => {
  const pg = await postgres(t);
  const { db, sql, client } = await pg(t, 'codex_permissions');
  const peer = client();
  t.after(() => peer.$disconnect());
  await installTables(sql);
  await sql.query(fs.readFileSync(path.join(backend, 'prisma/migrations',
    '20260615120000_add_codex_run_metric_cost_breakdown/migration.sql'), 'utf8'));
  const config = load.resolve('./src/config/database');
  const original = require.cache[config];
  require.cache[config] = { id: config, filename: config, loaded: true, exports: db };
  t.after(() => { if (original) require.cache[config] = original; else delete require.cache[config]; });
  const service = load('./src/services/codex/run-service');
  const loop = load('./src/services/codex/agent-loop');
  const events = load('./src/services/codex/event-store');

  await t.test('a lost Apps create receipt recovers only the same owner, project and request', async () => {
    const id = 'apps-project';
    const clientRequestId = 'e167878d-34c1-4242-b810-c2e6296e5300';
    const jobs = [];
    const queue = { enqueueCodexRun: async job => { jobs.push(job); return { id: job.runId }; } };
    await sql.query(`INSERT INTO codex_projects (id, "userId", name, status, "updatedAt") VALUES
      ('apps-project','code-user','Taller','ready',now()),
      ('other-project','code-user','Libreta','ready',now()),
      ('peer-project','peer-user','Ficha','ready',now())`);
    const create = (connection, extras = {}) => service.createRun({
      mode: 'plan', userId, projectId: id, clientRequestId, db: connection, queue, tier: 'power',
      prompt: 'Diseña un taller', disableMemory: true, env: { NODE_ENV: 'test' }, ...extras,
    });
    const [first, second] = await Promise.all([create(db), create(peer)]);
    assert.equal(first.id, second.id);
    assert.equal(first.clientRequestId, clientRequestId);
    assert.equal(first.autoExecute, false);
    assert.equal(jobs.length, 1);
    const list = uid => service.listRuns({ db: peer, projectId: id, userId: uid });
    const [read] = await list(userId);
    assert.equal(read.clientRequestId, clientRequestId);
    assert.equal(read.id, first.id);
    assert.equal('idempotencyKey' in read || 'userId' in read, false);
    assert.deepEqual(await list('peer-user'), []);
    await assert.rejects(create(peer, { userId: 'peer-user' }), { status: 404 });
    for (const extras of [{ prompt: 'Cambia el proyecto' }, { autoExecute: true }, { disableMemory: false },
      { tier: 'eco' }, { model: 'different' }, { reasoningEffort: 'low' }]) {
      await assert.rejects(create(peer, extras), { code: 'plan_request_conflict', status: 409 });
    }
    assert.equal(jobs.length, 1);
    const other = await create(peer, { projectId: 'other-project' });
    const foreign = await create(peer, { userId: 'peer-user', projectId: 'peer-project' });
    assert.equal(new Set([first.id, other.id, foreign.id]).size, 3);
    assert.equal(jobs.length, 3);
    await db.codexRun.update({ where: { id: first.id }, data: { status: 'cancelled' } });
    assert.equal((await create(db)).status, 'cancelled');
    assert.equal(jobs.length, 3);
  });

  async function setup(id) {
    const published = [], jobs = [], transcript = [];
    const publish = async (_, event) => { published.push(event); };
    const eventStore = {
      ...events,
      commitRunTransition: (rid, work, opts) => events.commitRunTransition(rid, work, { ...opts, publish }),
      appendEvent: (rid, type, data, opts) => events.appendEvent(rid, type, data, { ...opts, publish }),
    };
    const queue = { enqueueCodexRun: async job => { jobs.push(job); return { id: job.jobId }; } };
    const append = (type, data) => eventStore.appendEvent(id, type, data, { prisma: db });
    const answer = (decision, connection = db, challenge = permissionId, owner = userId) =>
      service.resolveToolPermission({ userId: owner, runId: id, permissionId: challenge,
        decision, db: connection, queue, eventStore });
    const read = () => eventStore.listEvents(id, { prisma: peer });
    const replay = async () => (await loop.loadResolvedToolPermissions({ runId: id, eventStore, prisma: peer }))
      .has(permission.bindingHash);
    const state = () => peer.codexRun.findUnique({ where: { id }, select: { status: true, jobId: true } });
    await db.codexRun.create({ data: { id, userId, projectId, mode: 'build', status: 'waiting_approval' } });
    t.after(events.registerTranscriptSink(id, event => { transcript.push(event); }));
    await append('tool_permission_required', permission);
    return { id, append, answer, read, replay, state, jobs, published, transcript };
  }

  for (const [first, second] of [['deny', 'allow'], ['allow', 'deny'], ['allow', 'allow'], ['deny', 'deny']]) {
    await t.test('two tabs: ' + first + ' followed by ' + second, async () => {
      const fx = await setup('race-' + first + '-' + second);
      const operations = [];
      await sql.query('BEGIN');
      try {
        await sql.query('SELECT id FROM codex_runs WHERE id = $1 FOR NO KEY UPDATE', [fx.id]);
        for (const [choice, connection] of [[first, db], [second, peer]]) {
          const pending = fx.answer(choice, connection);
          pending.catch(() => {});
          operations.push(pending);
          await waitForBlocked(sql, operations.length);
        }
        assert.deepEqual((await fx.read()).map(e => e.type), ['tool_permission_required']);
        assert.deepEqual([fx.published.length, fx.transcript.length, fx.jobs.length], [1, 1, 0]);
      } finally {
        await sql.query('ROLLBACK');
        await Promise.allSettled(operations);
      }
      const [winner, next] = await Promise.allSettled(operations);
      assert.equal(winner.value?.status, 'queued');
      if (first === second) assert.equal(next.value?.status, 'queued');
      else assert.equal(next.reason?.status, 409);
      assert.equal((await fx.answer(first, peer)).status, 'queued', 'lost acknowledgement can be read again');
      const rows = await fx.read();
      assert.deepEqual(rows.map(e => e.data.decision || e.data.status || e.type), ['tool_permission_required', first, 'queued']);
      assert.deepEqual(fx.published, rows);
      assert.deepEqual(fx.transcript, rows);
      assert.equal(fx.jobs.length, 1);
      assert.deepEqual(await fx.state(), { status: 'queued', jobId: fx.jobs[0].jobId });
      assert.equal(await fx.replay(), first === 'allow');
      if (first === 'allow') {
        await fx.append('tool_permission_consumed', permission);
        await fx.answer(first);
        assert.equal(await fx.replay(), false, 'a receipt cannot restore a consumed vote');
        assert.equal(fx.jobs.length, 1);
      }
    });
  }

  await t.test('a second event insert failure rolls back the vote and status without fanout or cursor gaps', async () => {
    const fx = await setup('approval-rollback');
    const failing = db.$extends({ query: { codexEvent: { async create({ args, query }) {
      if (args.data.type === 'run_status') throw Error('fixture second insert failed');
      return query(args);
    } } } });
    await assert.rejects(fx.answer('allow', failing), /fixture second insert failed/);
    assert.deepEqual(await fx.state(), { status: 'waiting_approval', jobId: null });
    assert.deepEqual([fx.published.length, fx.transcript.length, fx.jobs.length], [1, 1, 0]);
    assert.equal(await fx.replay(), false);
    assert.equal((await fx.answer('deny', peer)).status, 'queued');
    assert.deepEqual((await fx.read()).map(e => e.seq), [1, 2, 3]);
    assert.equal(await fx.replay(), false);
  });

  await t.test('an earlier cancellation suppresses both approval and dispatch', async () => {
    const fx = await setup('cancelled');
    await sql.query('BEGIN');
    let pending;
    try {
      await sql.query("UPDATE codex_runs SET status = 'cancelled' WHERE id = $1", [fx.id]);
      pending = fx.answer('allow');
      pending.catch(() => {});
      await waitForBlocked(sql, 1);
    } finally { await sql.query('COMMIT'); }
    await assert.rejects(pending, { status: 409 });
    assert.equal((await fx.state()).status, 'cancelled');
    assert.equal((await fx.read()).length, 1);
    assert.equal(fx.jobs.length, 0);
    assert.equal(await fx.replay(), false);
  });

  await t.test('historical conflicting votes require a fresh explicit decision from the owner', async () => {
    const fx = await setup('legacy');
    await assert.rejects(fx.answer('review'), { status: 409 });
    for (const decision of ['deny', 'allow']) await fx.append('tool_permission_resolved', { ...permission, decision });
    assert.equal(await fx.replay(), false);
    await assert.rejects(fx.answer('review', peer, permissionId, 'peer-user'), { status: 404 });
    await assert.rejects(fx.answer('allow'), { status: 409 });
    assert.equal((await fx.answer('review')).status, 'waiting_approval');
    const renewed = (await fx.read()).at(-1);
    assert.equal(renewed.type, 'tool_permission_required');
    assert.notEqual(renewed.data.permissionId, permissionId);
    assert.equal(renewed.data.bindingHash, permission.bindingHash);
    assert.equal(fx.jobs.length, 0);
    await assert.rejects(fx.answer('allow', peer, permissionId), { status: 404 });
    assert.equal((await fx.answer('allow', peer, renewed.data.permissionId)).status, 'queued');
    assert.equal(fx.jobs.length, 1);
    assert.equal(await fx.replay(), true);
  });

  async function seedStream(id, count) {
    // Insert only synthetic fixtures. Do not start the agent or publish events.
    await db.codexRun.create({ data: { id, projectId, userId, mode: 'build', status: 'running' } });
    await db.codexEvent.createMany({ data: Array.from({ length: count }, (_, i) => ({
      runId: id, seq: i + 1, type: 'narrative_delta', payload: { text: 'Demo ' + (i + 1) },
    })) });
  }

  await t.test('durable stream pages enforce ownership on every cursor read', async () => {
    const id = 'stream-page';
    await seedStream(id, 1002);
    const page = (ownerId, afterSeq) => events.listEvents(id, { ownerId, afterSeq, limit: 1000, prisma: peer });
    assert.deepEqual(await page('peer-user', 0), []);
    assert.deepEqual((await page(userId, 0)).map(event => event.seq), Array.from({ length: 1000 }, (_, i) => i + 1));
    assert.deepEqual((await page(userId, 1000)).map(event => event.seq), [1001, 1002]);
    await db.codexRun.update({ where: { id }, data: { userId: 'peer-user' } });
    assert.deepEqual(await page(userId, 1000), []);
    assert.deepEqual((await page('peer-user', 1000)).map(event => event.seq), [1001, 1002]);
  });

  await t.test('HTTP stream follows PostgreSQL alone after Last-Event-ID', async http => {
    assert.equal(load('./src/services/codex/redis-pubsub').isConfigured(), false);
    const flag = process.env.CODEX_AGENT_V2;
    process.env.CODEX_AGENT_V2 = '1';
    http.after(() => {
      if (flag === undefined) delete process.env.CODEX_AGENT_V2;
      else process.env.CODEX_AGENT_V2 = flag;
    });
    const { mockResolvedModule } = load('./tests/http-test-utils');
    http.after(mockResolvedModule(load.resolve('./src/middleware/auth'), {
      authenticateToken(req, _res, next) { req.user = { id: userId }; next(); },
    }));
    const app = load('express')().use('/api/codex', load('./src/routes/codex'));
    const server = app.listen(0, '127.0.0.1');
    http.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    await require('node:events').once(server, 'listening');
    const root = 'http://127.0.0.1:' + server.address().port + '/api/codex/runs/';

    for (const revoke of [false, true]) {
      await http.test(revoke ? 'ownership changes before the next poll' : 'an independent commit finishes the run', async () => {
        const id = revoke ? 'stream-revoked' : 'stream-resumed';
        await seedStream(id, 2);
        const url = root + id + '/stream';
        const headers = { 'Last-Event-ID': '1' };
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /^text\/event-stream/);
        let wire = '';
        let committed = false;
        for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
          wire += text;
          // Wait for actual delivery to the HTTP client, not a timing estimate.
          if (!committed && wire.includes('\n\n')) {
            assert.equal(JSON.parse(wire.split('\n\n')[0].slice(6)).seq, 2);
            await peer.$transaction([
              peer.codexRun.update({ where: { id }, data: { status: 'done', userId: revoke ? 'peer-user' : userId } }),
              peer.codexEvent.create({ data: { runId: id, seq: 3, type: 'run_status', payload: { status: 'done' } } }),
            ]);
            committed = true;
          }
        }
        assert.equal(committed, true);
        const frames = wire.split('\n\n').filter(Boolean).map(line => JSON.parse(line.slice(6)));
        assert.deepEqual(frames.map(frame => frame.seq), revoke ? [2] : [2, 3]);
        assert.equal(frames[0].data.text, 'Demo 2');
        if (revoke) {
          const denied = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
          assert.equal(denied.status, 404);
          assert.equal((await denied.json()).error, 'run_not_found');
        } else {
          assert.equal(frames[1].data.status, 'done');
        }
      });
    }
  });

  await t.test('archiving the project removes permission resolution even for its former active run', async () => {
    const fx = await setup('archive');
    await peer.codexProject.update({ where: { id: projectId }, data: { deletedAt: new Date() }, select: { id: true } });
    await assert.rejects(fx.answer('allow'), { status: 404 });
    assert.equal((await fx.read()).length, 1);
    assert.equal(fx.jobs.length, 0);
  });
});
