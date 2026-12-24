'use strict';

// One worker, two independent Express route instances, local lock maps,
// Prisma clients and PostgreSQL sessions. The route flag, user session,
// runner and GitHub transport are fixtures. Both replicas see one workspace.
const assert = require('node:assert/strict');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { load, postgres } = require('./private-store.cjs');
const request = load('supertest');
const express = load('express');
const { mockResolvedModule } = load('./tests/http-test-utils');
const { fakeRunner, repoRow, simulatedPublication, headSha } = load('./tests/helpers/codex-workspace-review.cjs');

function replica(db) {
  const restoreDb = mockResolvedModule(load.resolve('./src/config/database'), db);
  const locks = load.resolve('./src/services/codex/checkpoint-service');
  const route = load.resolve('./src/routes/codex');
  const previous = [require.cache[locks], require.cache[route]];
  try {
    // The two handlers must not share the in-process project mutex.
    delete require.cache[locks];
    delete require.cache[route];
    return express().use(express.json()).use('/api/codex', load(route));
  } finally {
    restoreDb();
    for (const [index, key] of [locks, route].entries()) {
      if (previous[index]) require.cache[key] = previous[index];
      else delete require.cache[key];
    }
  }
}

async function setup(sql, project) {
  await sql.query('CREATE TABLE codex_projects (id text PRIMARY KEY, "userId" text, "organizationId" text, name text, '
    + 'status text, "workspacePath" text, "previewUrl" text, brief jsonb, error text, "deletedAt" timestamp, '
    + '"deleteAfter" timestamp, "createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now())');
  await sql.query('CREATE TABLE codex_runs (id text, "projectId" text, status text)');
  await sql.query('CREATE TABLE effects (kind text)');
  await sql.query('INSERT INTO codex_projects (id, "userId", name, status, brief) VALUES ($1, $2, $3, $4, $5::jsonb)',
    [project.id, project.userId, project.name, project.status, JSON.stringify(project.brief)]);
}

async function waitForContender(sql, holder, signal) {
  // Require the same lock key AND a real wait edge between distinct PG
  // backends. Never use a fixed delay to assume that B reached the lock.
  for (;;) {
    const result = await sql.query(
      'SELECT w.pid FROM pg_locks h JOIN pg_locks w USING (locktype, database, classid, objid, objsubid) '
      + 'WHERE h.pid = $1 AND w.pid <> h.pid AND h.granted AND NOT w.granted '
      + "AND h.locktype = 'advisory' AND h.pid = ANY(pg_blocking_pids(w.pid))", [holder],
    );
    if (result.rowCount) {
      assert.equal(result.rowCount, 1);
      return result.rows[0].pid;
    }
    await delay(20, undefined, { signal });
  }
}

async function expectSingleEffect(sql) {
  const { rows } = await sql.query('SELECT kind, count(*)::int AS n FROM effects GROUP BY kind ORDER BY kind');
  assert.deepEqual(rows, [{ kind: 'pr', n: 1 }, { kind: 'ref', n: 1 }]);
}

test('workspace approval serializes distinct PG contenders before branch preparation', { timeout: 100_000 }, async t => {
  const create = await postgres(t);
  await t.test('one preparation, one transport, no project lock during simulated writes', { timeout: 60_000 }, async child => {
    const { db, sql, client } = await create(child, 'workspace_review');
    const other = client();
    child.after(() => other.$disconnect());
    const project = repoRow();
    await setup(sql, project);
    const runner = fakeRunner();
    const pause = Promise.withResolvers();
    const release = Promise.withResolvers();
    const original = runner.exec.bind(runner);
    runner.exec = async (id, command) => {
      if (command[1] === 'checkout') {
        pause.resolve();
        await release.promise;
      }
      return original(id, command);
    };
    let holder;
    let attempts = 0;
    const replace = (file, mock) => child.after(mockResolvedModule(load.resolve(file), mock));
    replace('./src/services/codex/flags', { ...load('./src/services/codex/flags'), isCodexV2Enabled: () => true });
    replace('./src/middleware/auth', {
      authenticateToken(req, _res, next) { req.user = { id: project.userId, isAdmin: true }; next(); },
    });
    replace('./src/services/github/github-api.service', {
      async resolveUserToken() { return { account: { id: 'fixture' }, accessToken: 'synthetic-only' }; },
    });
    replace('./src/services/codex/sandbox-provider', {
      ...load('./src/services/codex/sandbox-provider'),
      createSandboxClient: () => runner,
    });
    replace('./src/services/codex/self-hosting', simulatedPublication(load('./src/services/codex/self-hosting'), {
      onStart() { attempts += 1; },
      async record(kind) {
        const locks = await sql.query("SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid = $1", [holder]);
        assert.equal(locks.rowCount, 0, 'publisher released its preparation lock');
        await sql.query('INSERT INTO effects (kind) VALUES ($1)', [kind]);
      },
    }));
    const a = replica(db);
    const b = replica(other);
    const path = '/api/codex/projects/' + project.id;
    const post = (app, input) => request(app).post(path + '/github/publish-workspace').send(input).then(res => res);
    const read = await request(a).get(path + '/changes');
    assert.equal(read.status, 200, read.body.error);
    const { revision } = read.body;
    assert.match(revision, /^[0-9a-f]{64}$/);
    const plan = await post(a, { revision });
    assert.equal(plan.status, 428);
    const input = { confirm: true, revision, approval: plan.body.plan.approval };
    const abort = new AbortController();
    const unblock = () => { abort.abort(); release.resolve(); };
    child.signal.addEventListener('abort', unblock, { once: true });
    const early = response => assert.fail('Unexpected early response: ' + response.status);
    const first = post(a, input);
    let second;
    try {
      await Promise.race([pause.promise, first.then(early)]);
      const locks = await sql.query("SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted");
      assert.equal(locks.rowCount, 1);
      holder = locks.rows[0].pid;
      second = post(b, input);
      const waiter = await Promise.race([waitForContender(sql, holder, abort.signal), second.then(early)]);
      assert.notEqual(holder, waiter);
      child.diagnostic('Verified distinct PG holder and waiter on the same project advisory lock.');
    } finally {
      unblock();
      child.signal.removeEventListener('abort', unblock);
      await Promise.allSettled([first, second]);
    }
    assert.deepEqual([(await first).status, (await second).status], [201, 409]);
    assert.deepEqual([...runner.state.branches], [plan.body.plan.branch]);
    assert.equal(runner.calls.filter(c => c.startsWith('git checkout ')).length, 1);
    assert.equal(runner.calls.filter(c => c === 'git add -A').length, 1);
    // Returning to the old view cannot reset the existing reservation.
    runner.state.head = headSha;
    runner.state.branch = 'production-main';
    assert.equal((await post(b, input)).status, 409);
    assert.equal(runner.calls.filter(c => c === 'git add -A').length, 1);
    assert.equal(attempts, 1);
    await expectSingleEffect(sql);
    // Negative control only in the fixture: prove a duplicate effect is
    // detected, then undo it without invoking a second simulated transport.
    await sql.query('BEGIN');
    try {
      await sql.query("INSERT INTO effects (kind) VALUES ('pr')");
      await assert.rejects(expectSingleEffect(sql), { code: 'ERR_ASSERTION' });
    } finally {
      await sql.query('ROLLBACK');
    }
    await expectSingleEffect(sql);
  });
});
