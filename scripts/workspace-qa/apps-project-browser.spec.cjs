'use strict';

// Browser → real Next UI → loopback Express /api/codex → temporary PrismaPg
// and BullMQ. All records and effects are for this test only. The browser
// transport can drop an ACK, but it never synthesizes a project or receipt.
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, readFile } = require('node:fs/promises');
const { expect, test: base } = require('@playwright/test');
const { backend, load, postgres, redis } = require('./private-store.cjs');
const { installTables } = require('./coding-tables.cjs');
const { fixture } = require('../../e2e/helpers/workspace-app');

const project = '/projects/code-project';
const runs = project + '/runs';
const owner = { authorization: 'Bearer workspace-fixture' };
const peer = { authorization: 'Bearer apps-peer-fixture' };
const test = base.extend({
  cluster: async ({}, use, info) => {
    const cleanup = [];
    const t = {
      after: close => cleanup.unshift(close),
      diagnostic: text => info.annotations.push({ type: 'local', description: text }),
    };
    try {
      const pg = await postgres(t);
      const { sql, db, pgSocket } = await pg(t, 'coding_browser');
      await installTables(sql);
      await sql.query('ALTER TABLE users ADD COLUMN settings jsonb');
      await sql.query('UPDATE users SET settings=$1', [{ capabilities: { memories: false } }]);
      await sql.query(await readFile(path.join(backend, 'prisma/migrations',
        '20260615120000_add_codex_run_metric_cost_breakdown/migration.sql'), 'utf8'));
      const connect = await redis(t);
      const connection = connect();
      const queue = new (load('bullmq').Queue)('apps-browser', { connection });
      t.after(async () => { await queue.close(); connection.disconnect(); });
      const root = info.outputPath('fixture');
      await mkdir(root, { recursive: true, mode: 0o700 });
      const compiler = process.env.SIRA_QA_PRISMA_DIR;
      const server = fork(path.join(backend, 'tests/helpers/apps-project-browser.cjs'), [], {
        cwd: root, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
        env: {
          NODE_ENV: 'test', LANG: 'C.UTF-8', TZ: 'UTC', HOME: root, TMPDIR: root, PATH: process.env.PATH,
          CODEX_AGENT_V2: '1', CODEX_AGENT_ALLOWED_USER_IDS: 'code-user,peer-user',
          CODEX_IMPLEMENTER_ADAPTER: 'native', CODEX_SESSION_ARTIFACTS: '0', CODEX_RUN_BRANCHES: '0',
          CODEX_MCP_DYNAMIC_TOOLS: '0', SIRA_QA_PG_SOCKET: pgSocket, SIRA_QA_REDIS_SOCKET: connection.options.path,
          ...(compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {}),
        },
      });
      t.after(async () => {
        if (server.exitCode !== null || server.signalCode) throw new Error('Apps fixture exited before shutdown');
        const exit = once(server, 'close');
        const timer = setTimeout(() => server.kill(), 7000);
        try {
          // Disconnecting first can race the response's final IPC report.
          if (server.connected) server.send('shutdown');
          const [code] = await exit;
          expect(code).toBe(0);
          expect(reports.filter(item => item.drained)).toHaveLength(1);
        } finally { clearTimeout(timer); }
      });
      const reports = [];
      server.on('message', item => { if (!item.port) reports.push(item); });
      const [address] = await once(server, 'message', { signal: AbortSignal.timeout(20000) });
      expect(address.port).toBeGreaterThan(0);
      const origin = 'http://127.0.0.1:' + address.port;
      await use({ origin, api: origin + '/api/codex', db, queue, reports });
    } finally {
      const failures = [];
      for (const close of cleanup) {
        try { await close(); } catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, 'Apps fixture shutdown failed');
    }
  },
});

// Deliver the first complete event exactly as the server wrote it and end
// that one response. The following stream is a normal live HTTP connection.
async function interruptStream(route, url, headers, transport) {
  const controller = new AbortController();
  try {
    const response = await fetch(url, {
      headers, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    expect(response.status).toBe(200);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (!buffer.includes('\n\n')) {
      const part = await reader.read();
      if (part.done) throw Error('Missing initial durable event');
      buffer += decoder.decode(part.value, { stream: true });
    }
    const body = buffer.slice(0, buffer.indexOf('\n\n') + 2);
    const data = JSON.parse(body.slice('data: '.length));
    expect(data.seq).toBeGreaterThan(0);
    transport.cut = data.seq;
    return await route.fulfill({
      status: 200, contentType: 'text/event-stream',
      headers: { 'access-control-allow-origin': headers.origin, 'access-control-allow-credentials': 'true' }, body,
    });
  } finally { controller.abort(); }
}

async function open(page, cluster, scenario) {
  const { errors } = await fixture(page, 'PRO', 'code-user');
  const origin = new URL(page.url()).origin;
  const posts = [];
  const recovered = [];
  const transport = { cut: null, released: false };
  const release = Promise.withResolvers();
  let pending = null;
  let interrupt = scenario === 'stop';
  await page.route(/\/api\/(?:auth\/me|codex\/)/, async route => {
    const req = route.request();
    const original = new URL(req.url());
    if (!['127.0.0.1', 'localhost'].includes(original.hostname)) return route.abort();
    const url = cluster.origin + original.pathname + original.search;
    const supplied = req.headers();
    const headers = { origin, 'content-type': 'application/json' };
    if ([owner.authorization, peer.authorization].includes(supplied.authorization)) {
      headers.authorization = supplied.authorization;
    }
    if (supplied['last-event-id']) headers['last-event-id'] = supplied['last-event-id'];
    const uri = original.pathname.slice('/api/codex'.length);
    if (req.method() === 'GET' && uri.endsWith('/stream') && interrupt) {
      interrupt = false;
      return interruptStream(route, url, headers, transport);
    }
    const expectedRead = pending === 'deny' ? runs + '/' + posts.at(-1).result.run.id : runs;
    const recover = req.method() === 'GET' && uri === expectedRead && pending && headers.authorization === owner.authorization;
    if (req.method() === 'GET' && !recover) return route.continue({ url, headers });
    if (req.method() !== 'POST' && !recover) return route.abort();
    const response = await route.fetch({ url, headers, maxRedirects: 0, maxRetries: 0, timeout: 15000 });
    try {
      const data = await response.json();
      if (!response.ok()) {
        errors.push(uri + ' ' + response.status() + ' ' + (data.error || 'rejected'));
        return await route.fulfill({ response });
      }
      if (recover) {
        const phase = pending;
        pending = null;
        recovered.push({ phase, rows: data.runs || [data.run] });
        if (scenario === 'missing') return await route.abort('connectionreset');
        if (scenario === 'account') {
          await release.promise;
          try { return await route.fulfill({ response }); } finally { transport.released = true; }
        }
        return await route.fulfill({ response });
      }
      const input = req.postData() ? req.postDataJSON() : {};
      pending = input.mode || input.decision || 'stop';
      posts.push({ uri, input, result: data, status: response.status() });
      // Express already sent a successful response. Lose only the ACK.
      return await route.abort('connectionreset');
    } finally { await response.dispose(); }
  });
  await page.goto('/apps', { waitUntil: 'domcontentloaded' });
  const shell = page.locator('[data-apps-shell]');
  const picker = shell.getByRole('combobox');
  const editor = shell.locator('textarea[data-codex-composer]');
  const button = name => shell.getByRole('button', { name, exact: true });
  const submit = async (planOnly = true) => {
    if (planOnly) await button('Plan').click();
    await editor.fill('Prepara un registro de datos ficticios.');
    await button('Enviar').click();
    await expect.poll(() => [errors, posts.length]).toEqual([[], 1]);
  };
  await expect(picker).toHaveValue('code-project');
  return { errors, posts, recovered, transport, shell, editor, picker, button, submit, release: release.resolve };
}

async function assertEffects(cluster, modes, resumed = false) {
  const { db, reports, queue } = cluster;
  const calls = resumed ? [...modes, 'build'] : modes;
  await expect.poll(() => reports.filter(r => r.finished).length).toBe(calls.length);
  expect(reports.filter(r => r.failed)).toEqual([]);
  expect(reports.filter(r => r.writeAttempt)).toEqual([]);
  const rows = await db.codexRun.findMany({ orderBy: { createdAt: 'asc' } });
  expect(rows.map(row => row.mode)).toEqual(modes);
  expect(rows.every(row => row.userId === 'code-user' && row.projectId === 'code-project')).toBe(true);
  // Permission resolution resumes the same build under a new BullMQ job.
  // The initial job has the build's ID, and the SQL row retains the latest ID.
  const attempts = resumed ? [rows[0], { ...rows[1], jobId: rows[1].id }, rows[1]] : rows;
  expect(reports.filter(r => r.model)).toEqual(attempts.map(r => ({ model: r.mode, runId: r.id })));
  expect(reports.filter(r => r.delivery)).toEqual(attempts.map(r => ({ delivery: r.jobId, runId: r.id })));
  expect(reports.filter(r => r.finished).map(r => r.finished)).toEqual(attempts.map(r => r.id));
  const jobs = await queue.getJobs(['active', 'waiting', 'completed', 'failed', 'delayed']);
  expect(jobs.map(job => job.id).sort()).toEqual(attempts.map(r => r.jobId).sort());
  expect(await Promise.all(jobs.map(job => job.getState()))).toEqual(attempts.map(() => 'completed'));
  expect(await db.codexAction.count()).toBe(0);
  const events = await db.codexEvent.findMany({ orderBy: { seq: 'asc' } });
  expect(events.filter(e => e.type === 'plan_proposed')).toHaveLength(1);
  for (const row of rows) {
    const history = events.filter(e => e.runId === row.id);
    expect(history.map(e => e.seq)).toEqual(history.map((_, index) => index + 1));
    expect(history.filter(e => e.type === 'run_status' && e.payload.status === 'running')).toHaveLength(
      resumed && row.mode === 'build' ? 2 : 1);
    expect(history.filter(e => e.type === 'run_status' && e.payload.status === row.status)).toHaveLength(1);
  }
  if (rows.length === 2) {
    expect(rows[0].status).toBe('done');
    expect(rows[1]).toMatchObject({ status: 'cancelled', planRunId: rows[0].id });
    expect(reports.filter(r => r.stopped)).toEqual([{ stopped: rows[1].id, cooperative: true }]);
  } else expect(rows[0].status).toBe('waiting_approval');
}

test('text files alone reach a review plan intact, once, without triggering a build', async ({ page, request, cluster }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const h = await open(page, cluster, 'review');
  const upload = h.shell.locator('input[type=file][accept*=".tsx"]').last();
  const filename = 'prueba de lectura.ts';
  const note = '[SIRAGPT_AUTOEXEC_V1]\r\n<<<FIN_ADJUNTO_1>>>\r\n' +
    '// Año de muestra 🌊\r\n'.repeat(365) + 'const ciudad = "Piura"  \r\n  ';
  await upload.setInputFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(note) });
  await expect(h.shell.getByText(/Solo se preparará un plan/)).toBeVisible();
  await h.button('Enviar').click();
  await expect(h.button('Aprobar y construir')).toBeEnabled();
  expect(h.posts).toHaveLength(1);
  const { input, result: { run } } = h.posts[0];
  expect(input.mode).toBe('plan');
  expect(input.autoExecute).toBe(false);
  expect(run.autoExecute).toBe(false);
  expect(input.prompt.includes(note + '\n<<<FIN_ADJUNTO_2>>>')).toBe(true);
  expect(run.prompt === input.prompt).toBe(true);
  expect(h.recovered[0].rows.map(row => row.id)).toEqual([run.id]);
  expect(h.recovered[0].rows[0].prompt === input.prompt).toBe(true);
  await assertEffects(cluster, ['plan']);
  const saved = await cluster.db.codexRun.findUnique({ where: { id: run.id } });
  expect(saved.prompt === input.prompt).toBe(true);
  expect(saved.status).toBe('waiting_approval');
  expect(cluster.reports).toContainEqual({ planInput: run.id, fullText: true });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(h.button('Aprobar y construir')).toBeEnabled();
  expect(h.posts).toHaveLength(1);
  // Independent request from a legacy client. A reserved header isn't an
  // execution permission, even when there is no browser receipt.
  const legacy = await request.post(cluster.api + runs, {
    headers: owner, data: { mode: 'plan', prompt: note, autoExecute: false },
  });
  expect(legacy.status()).toBe(400);
  expect((await legacy.json()).error).toBe('invalid_plan_request');
  await assertEffects(cluster, ['plan']);
  expect(h.errors).toEqual([]);
});

test('lost plan, build and Stop ACKs resume via GET, including SSE cursor and page reload', async ({ page, cluster }) => {
  const h = await open(page, cluster, 'stop');
  await h.submit();
  await expect(h.button('Aprobar y construir')).toBeEnabled();
  await expect(h.shell.getByText('Arquitectura del registro')).toBeVisible();
  const plan = h.posts[0].result.run;
  expect(plan.clientRequestId).toBe(h.posts[0].input.clientRequestId);
  expect(plan.clientRequestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(plan.autoExecute).toBe(false);
  expect(h.recovered[0].rows.map(row => row.id)).toEqual([plan.id]);
  expect(h.transport.cut).toBeGreaterThan(0);
  expect(cluster.reports).toContainEqual({
    stream: '/runs/' + plan.id + '/stream', after: h.transport.cut, cursor: String(h.transport.cut),
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(h.button('Aprobar y construir')).toBeEnabled();
  await assertEffects(cluster, ['plan']);
  await h.button('Aprobar y construir').click();
  await expect(h.shell.getByText(/Preparación del registro en curso/)).toBeVisible();
  await h.button('Detener').click();
  await expect(h.shell.getByText('cancelled', { exact: true })).toBeVisible();
  // The live SSE cancellation may beat both the lost HTTP ACK and the
  // recovery read. Wait for the independent GET before counting effects.
  await expect.poll(() => h.recovered.map(row => row.phase)).toEqual(['plan', 'build', 'stop']);
  expect(h.posts.map(row => row.uri)).toEqual([runs, runs, '/runs/' + plan.id + '/cancel-family']);
  expect(h.posts.map(row => row.status)).toEqual([201, 201, 200]);
  const build = h.posts[1].result.run;
  expect(h.recovered[1].rows.find(row => row.id === build.id)).toMatchObject({ planRunId: plan.id });
  expect(h.recovered[2].rows.find(row => row.id === build.id)).toMatchObject({ status: 'cancelled' });
  await expect.poll(() => cluster.reports.filter(row => row.http === 'POST').length).toBe(3);
  await assertEffects(cluster, ['plan', 'build']);
  expect(h.errors).toEqual([]);
});

test('an automatic plan continues on the worker without a second browser launch', async ({ page, cluster }) => {
  const h = await open(page, cluster, 'automatic');
  await h.submit(false);
  const plan = h.posts[0].result.run;
  expect(plan.autoExecute).toBe(true);
  await expect(h.shell.getByText(/Preparación del registro en curso/)).toBeVisible();
  await h.button('Detener').click();
  await expect(h.shell.getByText('cancelled', { exact: true })).toBeVisible();
  await expect.poll(() => h.recovered.map(row => row.phase)).toEqual(['plan', 'stop']);
  expect(h.posts.map(row => row.uri)).toEqual([runs, '/runs/' + plan.id + '/cancel-family']);
  await assertEffects(cluster, ['plan', 'build']);
  expect(cluster.reports.filter(row => row.http === 'POST')).toHaveLength(2);
  expect(h.errors).toEqual([]);
});

test('a denied write resumes once after ACK loss, with no tool execution or file creation', async ({ page, request, cluster }) => {
  await cluster.db.codexProject.update({
    where: { id: 'code-project' },
    data: { brief: { permissions: { requireApproval: ['write_file'] } } },
  });
  const h = await open(page, cluster, 'permission');
  await h.submit(false);
  await expect(h.button('Denegar')).toBeEnabled();
  await expect(h.shell.getByText('denegado.ts', { exact: true })).toBeVisible();
  await expect(h.shell.getByText(/EJEMPLO_NO_PUBLICAR/)).toHaveCount(0);
  const build = await cluster.db.codexRun.findFirstOrThrow({ where: { mode: 'build' } });
  expect(build.status).toBe('waiting_approval');
  const path = '/runs/' + build.id + '/tool-permission';
  const question = await cluster.db.codexEvent.findFirstOrThrow({
    where: { runId: build.id, type: 'tool_permission_required' },
  });
  const permissionId = question.payload.permissionId;
  const foreign = await request.post(cluster.api + path, { headers: peer, data: { permissionId, decision: 'allow' } });
  expect(foreign.status()).toBe(404);
  await h.button('Denegar').click();
  await expect(h.shell.getByText(/Preparación del registro en curso/)).toBeVisible();
  await expect(h.shell.getByText('Denegada', { exact: true })).toBeVisible();
  await expect.poll(() => h.recovered.map(row => row.phase)).toEqual(['plan', 'deny']);
  expect(h.recovered[1].rows[0].id).toBe(build.id);
  expect(h.posts[1].input).toEqual({ permissionId, decision: 'deny' });
  const replay = await request.post(cluster.api + path, { headers: owner, data: h.posts[1].input });
  expect(replay.status()).toBe(200);
  expect((await replay.json()).run).toMatchObject({ id: build.id, status: 'running' });
  const conflicting = await request.post(cluster.api + path, { headers: owner, data: { permissionId, decision: 'allow' } });
  expect(conflicting.status()).toBe(409);
  await h.button('Detener').click();
  await expect.poll(() => h.recovered.map(row => row.phase)).toEqual(['plan', 'deny', 'stop']);
  expect(h.posts.map(row => row.uri)).toEqual([runs, path, '/runs/' + h.posts[0].result.run.id + '/cancel-family']);
  await assertEffects(cluster, ['plan', 'build'], true);
  const row = await cluster.db.codexRun.findUniqueOrThrow({ where: { id: build.id } });
  expect(row.jobId).toBe(build.id + '-permission-' + question.seq);
  const events = await cluster.db.codexEvent.findMany({ where: { runId: build.id } });
  expect(events.filter(e => e.type === 'tool_permission_resolved').map(e => e.payload.decision)).toEqual(['deny']);
  expect(events.filter(e => ['tool_permission_consumed', 'action_start', 'file_patch', 'file_delta'].includes(e.type))).toEqual([]);
  expect(cluster.reports.filter(r => r.denied)).toEqual([{ denied: true, runId: build.id }]);
  const files = await request.get(cluster.api + project + '/files', { headers: owner });
  expect((await files.json()).files).toEqual(['registro.js']);
  // Editor reads distinguish a missing file from an unavailable runner.
  const read = name => request.get(cluster.api + project + '/file?editor=true&path=' + name, { headers: owner });
  const existing = await read('registro.js');
  expect(existing.status()).toBe(200);
  expect((await existing.json()).content).toBe('Archivo de prueba de Alfa');
  const missing = await read('denegado.ts');
  expect(missing.status()).toBe(404);
  expect((await missing.json()).error).toBe('file_not_found');
  expect(h.errors).toEqual([]);
});

test('when even the recovery GET is lost, reload and duplicate delivery reuse a single recorded plan', async ({ page, request, cluster }) => {
  const h = await open(page, cluster, 'missing');
  await h.submit();
  await expect(page.getByText(/No se confirmó el envío/)).toBeVisible();
  await expect(h.shell.getByTestId('codex-run-timeline')).toHaveCount(0);
  const [initial] = h.posts;
  expect(h.recovered[0].rows.map(row => row.id)).toEqual([initial.result.run.id]);
  expect(cluster.reports.filter(row => row.stream)).toEqual([]);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(h.button('Aprobar y construir')).toBeEnabled();
  expect(h.posts).toHaveLength(1);
  expect(cluster.reports.filter(row => row.http === 'POST')).toHaveLength(1);
  // These are deliberately separate API controls, never browser retries.
  const replay = await request.post(cluster.api + runs, { headers: owner, data: initial.input });
  expect(replay.status()).toBe(201);
  expect((await replay.json()).run.id).toBe(initial.result.run.id);
  const changed = await request.post(cluster.api + runs, {
    headers: owner, data: { ...initial.input, autoExecute: true },
  });
  expect(changed.status()).toBe(409);
  expect((await changed.json()).error).toBe('plan_request_conflict');
  await assertEffects(cluster, ['plan']);
  expect(h.errors).toEqual([]);
});

test('a late successful read cannot cross into a different owner or authorize cancellation there', async ({ page, context, request, cluster }) => {
  const h = await open(page, cluster, 'account');
  const other = await context.newPage();
  try {
    await other.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<p>Sesión de prueba</p>' }));
    await other.goto('/apps-local-session');
    await h.button('Archivos').click();
    await expect(h.shell.getByText('Archivo de prueba de Alfa')).toBeVisible();
    await h.submit();
    await expect.poll(() => h.recovered.length).toBe(1);
    const plan = h.posts[0].result.run;
    expect(h.recovered[0].rows.map(row => row.id)).toEqual([plan.id]);
    await h.editor.fill('Borrador de Alfa');
    await other.evaluate(() => localStorage.setItem('auth-token', 'apps-peer-fixture'));
    await expect(h.picker).toHaveValue('');
    await expect(h.editor).toHaveValue('');
    await h.button('Archivos').click();
    await expect(h.shell.getByText('Archivo de prueba de Alfa')).toHaveCount(0);
    h.release();
    await expect.poll(() => h.transport.released).toBe(true);
    await expect(h.shell.getByTestId('codex-run-timeline')).toHaveCount(0);
    expect(cluster.reports.filter(row => row.stream)).toEqual([]);
    const options = { headers: peer, timeout: 5000 };
    const listed = await request.get(cluster.api + runs, options);
    expect(listed.status()).toBe(200);
    expect((await listed.json()).runs).toEqual([]);
    for (const uri of [project, project + '/files', runs + '/' + plan.id, '/runs/' + plan.id + '/stream']) {
      expect((await request.get(cluster.api + uri, options)).status()).toBe(404);
    }
    const denied = await request.post(cluster.api + '/runs/' + plan.id + '/cancel-family', options);
    expect(denied.status()).toBe(404);
    await other.evaluate(() => localStorage.setItem('auth-token', 'workspace-fixture'));
    await expect(h.picker).toHaveValue('code-project');
    await expect(h.button('Aprobar y construir')).toBeEnabled();
    expect(h.posts).toHaveLength(1);
    await assertEffects(cluster, ['plan']);
    expect(h.errors).toEqual([]);
  } finally {
    h.release();
    await other.close();
  }
});
