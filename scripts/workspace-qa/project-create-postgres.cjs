'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { postgres, load } = require('./private-store.cjs');
const { projectRouter, seedProjects } = require('./project-upload-http.cjs');

async function endpoint(t, db, actor = 'owner') {
  const express = load('express');
  const app = express();
  app.use(express.json(), (req, _res, next) => { req.actor = actor; next(); }, projectRouter(db));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port;
  return async (key, input) => {
    const headers = { 'Content-Type': 'application/json' };
    if (key !== undefined) headers['Idempotency-Key'] = key;
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(input) });
    return { status: res.status, ...await res.json() };
  };
}

test('project creation follows the authenticated owner and one intent across replicas', async t => {
  const pg = await postgres(t);
  const { db, client, sql } = await pg(t, 'project_create');
  const peer = client();
  t.after(() => peer.$disconnect());
  await seedProjects(sql);
  await sql.query(
    'CREATE TABLE organizations (id text PRIMARY KEY,"ownerId" text);' +
    'CREATE TABLE org_memberships (id text PRIMARY KEY,"orgId" text,"userId" text, UNIQUE("orgId","userId"));' +
    'CREATE TABLE codex_projects (id text PRIMARY KEY,"userId" text,"organizationId" text,' +
    ' name text,status text,brief jsonb,"updatedAt" timestamp DEFAULT now(),"deletedAt" timestamp);' +
    'CREATE TABLE company_codex_project_links (id text PRIMARY KEY,"projectId" text UNIQUE,"codexProjectId" text UNIQUE,' +
    ' "organizationId" text,"companyId" text,"linkedByUserId" text,source text,"createdAt" timestamp,"updatedAt" timestamp);' +
    'CREATE TABLE project_connector_assignments (id text PRIMARY KEY,"projectId" text,"connectorAccountId" text,status text);' +
    'CREATE TABLE connector_accounts (id text,"userId" text,"organizationId" text,provider text,' +
    ' "accountLabel" text,scopes jsonb,status text,"lastHealthAt" timestamp,"lastError" text,"updatedAt" timestamp);' +
    "INSERT INTO organizations VALUES ('team','other'), ('private','other'), ('personal','owner');" +
    "INSERT INTO org_memberships VALUES ('membership','team','owner');" +
    "UPDATE projects SET \"organizationId\" = 'team' WHERE id = 'a';" +
    "INSERT INTO codex_projects (id,\"userId\",\"organizationId\",name,status) VALUES ('workspace','owner','team','Studio','ready');" +
    "INSERT INTO company_codex_project_links VALUES ('link','a','workspace','team',NULL,'owner','manual',now(),now())"
  );

  const first = await endpoint(t, db);
  const second = await endpoint(t, peer);
  const other = await endpoint(t, db, 'other');
  const count = async name => (await sql.query('SELECT id FROM projects WHERE name = $1', [name])).rowCount;
  const input = { name: 'Nieve', description: 'Lectura', instructions: 'Revisar', type: 'webapp' };

  await t.test('two producers race, then a new click deliberately creates a namesake', async () => {
    const key = randomUUID();
    const pair = await Promise.all([first(key, input), second(key, input)]);
    assert.deepEqual(pair.map(r => r.status).sort(), [200, 201]);
    assert.equal(new Set(pair.map(r => r.project.id)).size, 1);
    const original = pair[0].project;
    assert.match(original.id, /^c[a-z0-9]{24}$/);
    assert.equal(await count(input.name), 1);
    const repeated = await second(key, { ...input, name: '  Nieve ', description: 'Lectura ', hostingProvider: 'sira-cloud' });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.project.id, original.id);
    const explicit = await first(randomUUID(), input);
    assert.equal(explicit.status, 201);
    assert.notEqual(explicit.project.id, original.id);
    assert.equal(await count(input.name), 2);
    const isolated = await other(key, input);
    assert.equal(isolated.status, 201);
    assert.equal(isolated.project.userId, 'other');
    assert.notEqual(isolated.project.id, original.id);
  });

  await t.test('only one conflicting request can win, including after edit or deletion', async () => {
    const key = randomUUID();
    const a = { ...input, name: 'Arena' }, b = { ...a, name: 'Lago' };
    const pair = await Promise.all([first(key, a), second(key, b)]);
    assert.deepEqual(pair.map(r => r.status).sort(), [201, 409]);
    assert.equal(pair.find(r => r.status === 409).project, undefined);
    assert.equal(await count(a.name) + await count(b.name), 1);
    const { id, name } = pair.find(r => r.status === 201).project;
    const args = { ...input, name };
    for (const change of [{ name: 'Otra' }, { description: null }, { instructions: 'Otros' }, { type: 'general' }, { organizationId: 'team' }]) {
      const amended = { ...args, ...change };
      if (change.description === null) delete amended.description;
      const replay = await second(key, amended);
      assert.equal(replay.status, 409);
      assert.equal(replay.project, undefined);
    }
    const updated = await db.project.update({ where: { id }, data: { name: 'Cambio' } });
    for (const change of [args, { ...args, name: updated.name }]) assert.equal((await first(key, change)).status, 409);
    await db.project.update({ where: { id }, data: { name, deletedAt: new Date() } });
    assert.equal((await second(key, args)).status, 409);
    assert.ok((await db.project.findUnique({ where: { id } })).deletedAt);
  });

  await t.test('organization membership still gates replays and the prior workspace stays linked', async () => {
    const { associationForCompany } = load('./src/services/codex/company-association-service');
    const lookup = projectId => associationForCompany(db, { projectId, userId: 'owner' });
    const key = randomUUID(), data = { name: 'Equipo', organizationId: 'team' };
    const before = await lookup('a');
    assert.equal(before.association.codexProject.id, 'workspace');
    const fresh = await first(key, data);
    assert.equal(fresh.status, 201);
    assert.equal((await second(key, data)).project.id, fresh.project.id);
    assert.equal((await lookup(fresh.project.id)).association, null);
    assert.deepEqual(await lookup('a'), before);
    assert.equal((await first(key, { ...data, organizationId: 'private' })).status, 404);
    assert.equal((await first(randomUUID(), { name: 'Propia', organizationId: 'personal' })).status, 201);
    await sql.query('DELETE FROM org_memberships');
    for (const value of [key, randomUUID()]) {
      const result = await second(value, data);
      assert.equal(result.status, 404);
      assert.equal(result.project, undefined);
    }
    await assert.rejects(lookup('a'), { code: 'company_project_not_found' });
    assert.equal(await count(data.name), 1);
  });

  await t.test('malformed keys are rejected, old callers still create independently', async () => {
    const data = { name: 'Legado' };
    for (const key of ['', 'abc', 'key with spaces', '8a2e9da2-7502-1e91-88e1-000000000001', 'x'.repeat(300)]) {
      assert.equal((await first(key, data)).status, 400);
    }
    assert.equal((await first(randomUUID(), { name: 'Omitir', hostingProvider: 'github' })).status, 400);
    assert.equal(await count(data.name), 0);
    const old = await first(undefined, data), again = await second(undefined, data);
    assert.equal(old.status, 201);
    assert.equal(again.status, 201);
    assert.notEqual(old.project.id, again.project.id);
  });

  await t.test('losing membership or ownership during an insert rolls back that project', async () => {
    for (const role of ['member', 'owner']) {
      const id = 'prior-' + role;
      const data = { name: 'Registro ' + role, organizationId: id };
      await sql.query('INSERT INTO organizations VALUES ($1,$2)', [id, role === 'owner' ? 'owner' : 'other']);
      if (role === 'member') await sql.query("INSERT INTO org_memberships VALUES ($1,$1,'owner')", [id]);
      let changed = false;
      const delayed = db.$extends({ query: { project: {
        async create({ args, query }) {
          const inserted = await query(args);
          const result = role === 'member'
            ? await sql.query('DELETE FROM org_memberships WHERE "orgId" = $1', [id])
            : await sql.query("UPDATE organizations SET \"ownerId\"='other' WHERE id=$1", [id]);
          changed = result.rowCount === 1;
          return inserted;
        },
      } } });
      const dispatch = await endpoint(t, delayed);
      const response = await dispatch(role === 'member' ? randomUUID() : undefined, data);
      assert.equal(changed, true);
      assert.equal(response.status, 404);
      assert.equal(response.code, 'PROJECT_ORGANIZATION_UNAVAILABLE');
      assert.equal(response.project, undefined);
      assert.equal(await count(data.name), 0);
    }
  });

  await t.test('the final vote locks the active grant through commit and leaves other rows available', async () => {
    await sql.query("INSERT INTO org_memberships VALUES ('active','team','owner')");
    for (const [org, statement] of [
      ['personal', "SELECT id FROM organizations WHERE id = 'personal' FOR UPDATE NOWAIT"],
      ['team', "SELECT id FROM org_memberships WHERE id = 'active' FOR UPDATE NOWAIT"],
    ]) {
      let checked = false;
      const probe = db.$extends({ query: {
        async $queryRaw({ args, query }) {
          const result = await query(args);
          if (result[0]?.allowed === true) {
            await assert.rejects(sql.query(statement), { code: '55P03' });
            assert.equal((await sql.query("SELECT id FROM organizations WHERE id = 'private' FOR UPDATE NOWAIT")).rowCount, 1);
            checked = true;
          }
          return result;
        },
      } });
      const dispatch = await endpoint(t, probe);
      const response = await dispatch(randomUUID(), { name: 'Permiso ' + org, organizationId: org });
      assert.equal(response.status, 201);
      assert.equal(checked, true);
      assert.equal((await sql.query(statement)).rowCount, 1);
    }
  });

  await t.test('a completed insert whose response was lost is read back, not repeated', async () => {
    let commits = 0;
    const delayed = db.$extends({ query: { project: {
      async create({ args, query }) {
        await query(args);
        commits++;
        throw Error('synthetic loss after commit');
      },
    } } });
    const dispatch = await endpoint(t, delayed);
    const data = { name: 'Acuse' };
    const result = await dispatch(randomUUID(), data);
    assert.equal(result.status, 200);
    assert.equal(result.project.name, data.name);
    assert.equal(await count(data.name), 1);
    assert.equal(commits, 1);
  });
});
