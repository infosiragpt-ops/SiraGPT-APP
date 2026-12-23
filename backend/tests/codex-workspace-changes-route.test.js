'use strict';

// Contrato HTTP de la Etapa 7 (paridad Claude Code): GET /projects/:id/changes
// y POST /projects/:id/github/publish-workspace para el repo vinculado a un
// chat de /agentes. Harness real de opencode/self-hosting con runner falso
// (cero red), codexDb monkey-patcheado como en codex-github-clone-publish-route.
// El token OAuth del usuario viaja solo en memoria: nunca en la respuesta.

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');

const { mockResolvedModule } = require('./http-test-utils');

const STORED_TOKEN = 'gho_storedOAuth_workspace_abcdef0123';

let authUser = { id: 'u-1', isAdmin: true, isSuperAdmin: false };
const restoreAuth = mockResolvedModule(require.resolve('../src/middleware/auth'), {
  authenticateToken(req, _res, next) {
    req.user = authUser;
    next();
  },
});

const githubState = { token: null, account: 'acc-1' };
const restoreGithubApi = mockResolvedModule(require.resolve('../src/services/github/github-api.service'), {
  async resolveUserToken() {
    if (!githubState.token) {
      const e = new Error('GitHub is not connected for this user');
      e.status = 409;
      e.code = 'github_not_connected';
      throw e;
    }
    return { account: { id: githubState.account }, accessToken: githubState.token };
  },
  async getRepository() {
    return null;
  },
});

const { fakeRunner, repoRow, simulatedPublication, DIFF, baseSha, headSha } = require('./helpers/codex-workspace-review.cjs');

let activeRunner = fakeRunner();
const realSandbox = require('../src/services/codex/sandbox-provider');
const restoreSandbox = mockResolvedModule(require.resolve('../src/services/codex/sandbox-provider'), {
  ...realSandbox,
  createSandboxClient: () => activeRunner,
});

const publishCalls = [];
const effects = [];
let publishResult = null;
let locked = false;
let busy = false;
let beforeLock;
const checkpoint = require('../src/services/codex/checkpoint-service');
const restoreCheckpoint = mockResolvedModule(require.resolve('../src/services/codex/checkpoint-service'), {
  ...checkpoint,
  withProjectMutationLock(db, id, action) {
    // Real local serialization, isolated from Prisma's production adapter.
    const fake = { codexProject: db.codexProject, codexRun: { count: async () => Number(busy) } };
    return checkpoint.withProjectMutationLock(fake, id, async tx => {
      locked = true;
      try { beforeLock?.(); return await action(tx); } finally { locked = false; }
    });
  },
});

const selfHosting = require('../src/services/codex/self-hosting');
const restoreSelfHosting = mockResolvedModule(require.resolve('../src/services/codex/self-hosting'),
  simulatedPublication(selfHosting, {
    onStart(args) {
      assert.equal(locked, false);
      publishCalls.push(args);
      if (publishResult?.code === 'base_branch_diverged') throw publishResult;
    },
    record(kind) {
      effects.push(kind);
      if (kind === 'pr' && publishResult instanceof Error) throw publishResult;
    },
  }));

const codexRoutes = require('../src/routes/codex');
const codexDb = require('../src/config/database');

const originals = { findFirst: codexDb.codexProject.findFirst };

function installDb(row) {
  codexDb.codexProject.findFirst = async ({ where }) => (row && row.userId === where.userId ? { ...row } : null);
}

after(() => {
  restoreAuth();
  restoreSandbox();
  restoreSelfHosting();
  restoreCheckpoint();
  restoreGithubApi();
  codexDb.codexProject.findFirst = originals.findFirst;
  delete process.env.CODEX_AGENT_V2;
});

beforeEach(() => {
  authUser = { id: 'u-1', isAdmin: true, isSuperAdmin: false };
  process.env.CODEX_AGENT_V2 = '1';
  activeRunner = fakeRunner();
  githubState.token = null;
  githubState.account = 'acc-1';
  busy = false;
  beforeLock = null;
  effects.length = 0;
  publishCalls.length = 0;
  publishResult = null;
});

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/codex', codexRoutes);
  return app;
}

const endpoint = '/api/codex/projects/p1/github/publish-workspace';
const send = body => request(buildApp()).post(endpoint).send(body);
async function reviewed(input = {}) {
  const read = await request(buildApp()).get('/api/codex/projects/p1/changes');
  assert.equal(read.status, 200);
  const planned = await send({ ...input, revision: read.body.revision });
  assert.equal(planned.status, 428, JSON.stringify(planned.body));
  const plan = planned.body.plan;
  assert.equal(plan.revision, read.body.revision);
  return { ...input, confirm: true, revision: plan.revision, approval: plan.approval };
}

test('GET /projects/:id/changes devuelve archivos, diff y repo del brief sin caché', async () => {
  installDb(repoRow());
  const res = await request(buildApp()).get('/api/codex/projects/p1/changes');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(res.body.base, { branch: 'production-main', sha: baseSha });
  assert.deepEqual(res.body.repository, { url: 'https://github.com/acme/app', fullName: 'acme/app' });
  assert.deepEqual(res.body.files.map((f) => [f.path, f.status]), [['src/a.ts', 'modified'], ['src/new.ts', 'added']]);
  assert.equal(res.body.filesChanged, 2);
  assert.ok(res.body.diff.startsWith('diff --git a/src/a.ts'));
  assert.ok(activeRunner.calls.every((c) => !/git (checkout|add|commit)/.test(c)), 'solo lectura');
});

test('GET /projects/:id/changes: 404 ajeno, 409 sin repo, 502 runner caído', async () => {
  installDb(repoRow({ userId: 'u-2' }));
  assert.equal((await request(buildApp()).get('/api/codex/projects/p1/changes')).status, 404);

  installDb({ id: 'p1', userId: 'u-1', name: 'Plain', brief: { chatId: 'chat_1' } });
  const notRepo = await request(buildApp()).get('/api/codex/projects/p1/changes');
  assert.equal(notRepo.status, 409);
  assert.equal(notRepo.body.error, 'project_not_repo');

  installDb(repoRow());
  activeRunner = {
    async exec() {
      const err = new Error('runner unreachable: fetch failed');
      err.name = 'RunnerError';
      throw err;
    },
  };
  const down = await request(buildApp()).get('/api/codex/projects/p1/changes');
  assert.equal(down.status, 502);
  assert.equal(down.body.error, 'runner_unreachable');
});

test('POST publish-workspace sin confirm → 428 + plan y CERO mutación (con y sin token)', async () => {
  installDb(repoRow());
  const res = await request(buildApp()).post('/api/codex/projects/p1/github/publish-workspace').send({ title: 'feat: x' });
  assert.equal(res.status, 428, JSON.stringify(res.body));
  assert.equal(res.body.error, 'confirmation_required');
  assert.equal(res.body.plan.status, 'github_auth_required');
  assert.equal(res.body.plan.hasGithubToken, false);
  assert.equal(res.body.plan.base, 'production-main');
  assert.match(res.body.plan.branch, /^run\/agentes-[a-z0-9]+-\d{12}$/);
  assert.equal(res.body.plan.files, 2);
  assert.ok(activeRunner.calls.every((c) => !/git (checkout|add|commit)/.test(c)), 'el plan no muta el workspace');
  assert.equal(publishCalls.length, 0);

  githubState.token = STORED_TOKEN;
  activeRunner = fakeRunner();
  const ready = await request(buildApp()).post('/api/codex/projects/p1/github/publish-workspace').send({});
  assert.equal(ready.status, 428);
  assert.equal(ready.body.plan.status, 'ready_to_publish');
  assert.equal(ready.body.plan.hasGithubToken, true);
  assert.ok(!JSON.stringify(ready.body).includes(STORED_TOKEN));
});

test('POST publish-workspace sin cambios → 200 no_changes', async () => {
  installDb(repoRow());
  activeRunner = fakeRunner({ dirty: false, ahead: 0 });
  const res = await request(buildApp()).post('/api/codex/projects/p1/github/publish-workspace').send({});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.plan.status, 'no_changes');
  assert.equal(res.body.pullRequest, null);
});

test('POST publish-workspace confirm sin GitHub conectado → 428 github_auth_required sin mutar', async () => {
  installDb(repoRow());
  const res = await request(buildApp()).post('/api/codex/projects/p1/github/publish-workspace').send({ confirm: true });
  assert.equal(res.status, 428);
  assert.equal(res.body.error, 'github_auth_required');
  assert.ok(activeRunner.calls.every((c) => !/git (checkout|add|commit)/.test(c)));
  assert.equal(publishCalls.length, 0);
});

test('POST publish-workspace confirm con OAuth: rama run/agentes-*, commit, plan validado y PR abierto sin filtrar el token', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  const res = await request(buildApp())
    .post('/api/codex/projects/p1/github/publish-workspace')
    .send(await reviewed({ title: 'feat(app): desde el chat', body: 'Cambios hechos en /agentes' }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.pullRequest.url, 'https://github.com/acme/app/pull/12');
  assert.match(res.body.branch, /^run\/agentes-[a-z0-9]+-\d{12}$/);
  assert.equal(res.body.plan.status, 'ready_to_publish');
  assert.equal(res.body.plan.title, 'feat(app): desde el chat');
  assert.equal(res.body.plan.base, 'production-main');
  // Mutación exacta: rama de trabajo + commit con identidad Codex, nunca push.
  const checkout = activeRunner.calls.find((c) => c.startsWith('git checkout -b run/agentes-'));
  assert.ok(checkout, activeRunner.calls.join('\n'));
  assert.ok(activeRunner.calls.includes('git add -A'));
  assert.ok(activeRunner.calls.some((c) => c.includes('commit') && c.includes('-m feat(app): desde el chat')));
  assert.ok(activeRunner.calls.every((c) => !c.startsWith('git push')));
  // Publicación con la cuenta del usuario, repo y base del brief (no del cliente).
  assert.equal(publishCalls.length, 1);
  assert.deepEqual(effects, ['ref', 'pr']);
  assert.equal(publishCalls[0].repositoryUrl, 'https://github.com/acme/app');
  assert.equal(publishCalls[0].sourceBranch, 'production-main');
  assert.equal(publishCalls[0].runId, checkout.replace('git checkout -b run/', ''));
  assert.equal(publishCalls[0].env.CODEX_SELF_HOST_GITHUB_TOKEN, STORED_TOKEN);
  assert.equal(process.env.CODEX_SELF_HOST_GITHUB_TOKEN, undefined);
  assert.ok(!JSON.stringify(res.body).includes(STORED_TOKEN), 'el token nunca vuelve en la respuesta');
});

test('POST publish-workspace: ruta sensible bloqueada por el plan → 400 sin publicar', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  const runner = fakeRunner();
  const origExec = runner.exec.bind(runner);
  runner.exec = async (projectId, argv) => {
    const joined = argv.join(' ');
    if (joined.startsWith('git diff --name-only') && !joined.includes('--diff-filter=D')) {
      runner.calls.push(joined);
      return { exitCode: 0, stdout: '.env\0src/a.ts\0', stderr: '' };
    }
    return origExec(projectId, argv);
  };
  activeRunner = runner;
  const res = await send(await reviewed());
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.equal(res.body.error, 'pull_request_sensitive_path');
  assert.equal(publishCalls.length, 0);
});

test('POST publish-workspace: base divergente en GitHub → 409 base_branch_diverged', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  publishResult = Object.assign(new Error('remote base branch advanced'), { code: 'base_branch_diverged' });
  const res = await send(await reviewed());
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'base_branch_diverged');
});

test('una confirmación antigua sin revisión o aprobación pide renovar el plan antes de mutar', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  for (const body of [{ confirm: true }, { ...(await reviewed()), revision: undefined }, { ...(await reviewed()), approval: undefined }]) {
    const res = await send(body);
    assert.equal(res.status, 428);
    assert.equal(res.body.error, 'workspace_review_required');
  }
  assert.equal(activeRunner.state.branches.size, 0);
  assert.deepEqual(effects, []);
});

test('un árbol distinto no se aprueba por coincidencia de recuentos o texto visible', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  const read = await request(buildApp()).get('/api/codex/projects/p1/changes');
  activeRunner.state.files['src/a.ts'] = 'console.log(2)\n';
  const stale = await send({ revision: read.body.revision });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.plan, undefined);
  assert.equal(publishCalls.length, 0);
});

test('vincula el contenido binario, modo, base, HEAD, título, descripción, destino y cuenta a la revisión', async () => {
  const p = repoRow();
  githubState.token = STORED_TOKEN;
  for (const change of [
    state => { state.files['src/a.ts'] = Buffer.from([0, 255]); },
    state => { state.mode = '100755'; },
    state => { state.base = 'e'.repeat(40); },
    state => { state.head = 'e'.repeat(40); },
    state => { state.branch = 'otra-rama'; },
    (_, data) => { data.title = 'distinto'; },
    (_, data) => { data.body = 'distinto'; },
    () => { githubState.account = 'acc-2'; },
    () => { installDb(repoRow({ organizationId: 'otra' })); },
    () => { installDb(repoRow({ brief: { ...p.brief, chatId: 'otro' } })); },
    () => { installDb(repoRow({ brief: { ...p.brief, repository: { ...p.brief.repository, webUrl: 'https://github.com/acme/other' } } })); },
  ]) {
    installDb(p);
    githubState.account = 'acc-1';
    activeRunner = fakeRunner();
    const data = await reviewed({ title: 'inicial', body: 'descripción' });
    change(activeRunner.state, data);
    const result = await send(data);
    assert.equal(result.status, 409, change.toString() + JSON.stringify(result.body));
    assert.equal(activeRunner.state.branches.size, 0);
  }
  assert.equal(publishCalls.length, 0);
});

test('si caduca el plan o se recorta el diff conserva la lectura y exige otra revisión', async t => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  const data = await reviewed();
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 11 * 60_000);
  assert.equal((await send(data)).status, 409);
  activeRunner.state.diff = 'z'.repeat(30_000);
  const read = await request(buildApp()).get('/api/codex/projects/p1/changes');
  assert.equal(read.status, 200);
  assert.equal(read.body.truncated, true);
  assert.ok(!read.body.revision);
  assert.equal((await send({})).status, 409);
  assert.equal(activeRunner.state.branches.size, 0);
});

test('el bloqueo de preparación vuelve a validar proyecto, actividad y diff sin cubrir al proveedor', async () => {
  githubState.token = STORED_TOKEN;
  for (const [before, expected] of [
    [() => installDb(null), 404],
    [() => { busy = true; }, 409],
    [() => installDb(repoRow({ organizationId: 'other' })), 409],
    [() => { activeRunner.state.diff = DIFF.replace('+new', '+two'); }, 409],
  ]) {
    installDb(repoRow());
    busy = false;
    const data = await reviewed();
    beforeLock = before;
    const result = await send(data);
    assert.equal(result.status, expected, JSON.stringify(result.body));
    assert.equal(activeRunner.state.branches.size, 0);
  }
  assert.deepEqual(effects, []);
});

test('rechaza una edición durante el commit local antes de iniciar el transporte', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  const data = await reviewed();
  activeRunner.state.afterCommit = () => { activeRunner.state.files['src/a.ts'] = 'cambio concurrente'; };
  const res = await send(data);
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(publishCalls.length, 0);
  assert.deepEqual(effects, []);
});

test('retirar el proyecto o cambiar de cuenta durante la preparación impide incluso leer del proveedor', async () => {
  for (const revoke of [() => { githubState.account = 'acc-2'; }, () => installDb(null)]) {
    activeRunner = fakeRunner();
    installDb(repoRow());
    githubState.account = 'acc-1';
    githubState.token = STORED_TOKEN;
    const data = await reviewed();
    activeRunner.state.afterCommit = revoke;
    assert.equal((await send(data)).status, 409);
  }
  assert.equal(publishCalls.length, 0);
  assert.deepEqual(effects, []);
});

test('dos confirmaciones simultáneas, incluido un archivo nuevo, producen una sola reserva y un solo PR', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  activeRunner.state.untracked = true;
  const data = await reviewed();
  const results = await Promise.all([send(data), send(data)]);
  assert.deepEqual(results.map(x => x.status).sort(), [201, 409]);
  assert.equal(activeRunner.state.branches.size, 1);
  assert.equal(publishCalls.length, 1);
  assert.deepEqual(effects, ['ref', 'pr']);
});

test('si se pierde la respuesta remota, la misma aprobación queda consumida incluso al recuperar HEAD', async () => {
  installDb(repoRow());
  githubState.token = STORED_TOKEN;
  const data = await reviewed();
  publishResult = new Error('no exponer detalles de transporte');
  const failed = await send(data);
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, 'publication_unconfirmed');
  assert.doesNotMatch(JSON.stringify(failed.body), /no exponer/);
  activeRunner.state.branch = 'production-main';
  activeRunner.state.head = headSha;
  const replay = await send(data);
  assert.equal(replay.status, 409);
  assert.deepEqual(effects, ['ref', 'pr']);
});
