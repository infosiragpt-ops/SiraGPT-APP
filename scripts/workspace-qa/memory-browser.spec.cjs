'use strict';

// Real UI, search router + provider adapters, page extraction, memory routes
// and PostgreSQL. Account, upstream network, model and unrelated APIs are fixtures.
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { expect, test } = require('@playwright/test');
const { postgres } = require('./private-store.cjs');
const { current, shared } = require('./memory-tables.cjs');
const { source } = require('../../e2e/helpers/workspace-app');
const { workspace } = require('../../e2e/helpers/workspace-http');

async function start(t, info, socket, name) {
  const compiler = process.env.SIRA_QA_PRISMA_DIR;
  const child = fork(path.resolve('backend/tests/helpers/workspace-http.cjs'), [], {
    env: {
      NODE_ENV: 'test', PATH: process.env.PATH, HOME: info.outputPath(name),
      SIRAGPT_COWORK_STORE_DIR: info.outputPath(name, 'isolated-store'),
      SIRA_QA_PG_SOCKET: socket, SIRA_QA_READER_HTTP: "1", SIRAGPT_FAST_SEARCH_USER_RPM: "2",
      ...(compiler ? { SIRA_QA_PRISMA_DIR: compiler } : {}),
    },
    execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const exit = once(child, 'exit');
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill(), 3000);
    try { await exit; } finally { clearTimeout(timer); }
  });
  const events = [];
  child.on('message', msg => { if (!msg.port) events.push(msg); });
  const [init] = await once(child, 'message', { signal: AbortSignal.timeout(16000) });
  expect(init.port).toBeGreaterThan(0);
  return { api: 'http://127.0.0.1:' + init.port + '/api', events };
}

for (const width of [390, 1366]) {
  test('confirmed reader memory, private recall and deletion across servers at ' + width, async ({ page, request }, info) => {
    const cleanup = [];
    const t = {
      after: close => cleanup.unshift(close),
      diagnostic: text => info.annotations.push({ type: 'local', description: text }),
    };
    try {
      const pg = await postgres(t);
      const { sql, pgSocket } = await pg(t, 'memory_browser');
      await sql.query(current);
      await sql.query(shared);
      const rows = async () => (await sql.query('SELECT user_id, content, source, category FROM user_memories')).rows;
      const first = await start(t, info, pgSocket, 'first');
      const peer = await start(t, info, pgSocket, 'peer');
      const foreign = { 'x-test-viewer': 'other' };
      const get = async (path, headers = {}) => {
        const response = await request.get(peer.api + '/memory' + path, { headers });
        expect(response.status()).toBe(200);
        expect(response.headers()['cache-control']).toContain('no-store');
        return response.json();
      };
      const writes = () => first.events.filter(e => e.method === 'POST' && e.request === '/api/memory');
      // The tab saw the first account. Simulate the authenticated session
      // switching just before saving and count every row in PostgreSQL.
      const switched = await request.post(peer.api + '/memory', {
        headers: { ...foreign, 'X-Memory-Account': 'workspace-owner' }, data: { text: source.url, category: 'work' },
      });
      expect(switched.status()).toBe(409);
      expect(await rows()).toEqual([]);
      const reads = () => first.events.filter(e => e.read || e.lookup);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const { editor, errors } = await workspace(page, first.api);
      const reader = page.getByTestId('workspace-reader');
      const saved = reader.getByTestId('reader-saved');
      const link = reader.getByTestId('reader-saved-open');
      const search = page.getByTestId('workspace-search');
      await search.click();
      await reader.getByRole('textbox').fill('atlas solar');
      await reader.getByRole('textbox').press('Enter');
      const save = reader.getByRole('button', { name: 'Guardar enlace en memoria' });
      let prompt;
      page.once('dialog', d => { prompt = d.message(); return d.dismiss(); });
      await save.click();
      expect(prompt).toContain(source.url);
      expect(writes()).toHaveLength(0);
      expect(await rows()).toEqual([]);
      expect((await get('/index')).block).not.toContain(source.url);

      // Saving the local snapshot is a separate opt-in. It must never
      // promote the search or sources to assistant memory.
      const copy = reader.getByTestId('reader-copy');
      await saved.click();
      page.once('dialog', d => d.accept());
      await copy.getByRole('button', { name: 'Guardar lectura' }).click();
      await expect(copy).toContainText('Copia guardada en este dispositivo.');
      expect(writes()).toHaveLength(0);
      expect(await rows()).toEqual([]);
      expect(await get('/links')).toEqual({ links: [], truncated: false });
      expect((await get('/index')).block).not.toContain(source.url);
      await saved.click();

      page.once('dialog', d => d.accept());
      await save.click();
      await expect(reader.getByLabel('Enlace guardado')).toBeVisible();
      expect(await rows()).toEqual([{ user_id: 'workspace-owner', content: source.url, source: 'manual', category: 'work' }]);
      expect((await get('/index')).block).toContain(source.url);
      expect((await get('/index', foreign)).block).not.toContain(source.url);
      expect(await get('/links', foreign)).toEqual({ links: [], truncated: false });
      expect(await get('/links?confirmAccount=1')).toEqual({ account: 'workspace-owner', links: [source.url], truncated: false });
      expect(await get('/links?confirmAccount=1', foreign)).toEqual({ account: 'other', links: [], truncated: false });
      const { entries } = await get('');
      expect(entries).toHaveLength(1);
      const stalePanel = { 'X-Memory-Account': 'other' };
      const otherView = await request.get(peer.api + '/memory', { headers: stalePanel });
      expect(otherView.status()).toBe(409);
      expect(await otherView.json()).toEqual({ error: 'memory_account_changed' });
      const forbiddenClear = await request.delete(peer.api + '/memory', { headers: stalePanel });
      expect(forbiddenClear.status()).toBe(409);
      expect(await rows()).toEqual([{ user_id: 'workspace-owner', content: source.url, source: 'manual', category: 'work' }]);
      const removal = peer.api + '/memory/' + entries[0].id;
      expect((await request.delete(removal, { headers: foreign })).status()).toBe(404);
      const stale = { 'If-Match': '"memory-' + '0'.repeat(32) + '"' };
      expect((await request.delete(removal, { headers: stale })).status()).toBe(412);
      expect(await get('/links')).toEqual({ links: [source.url], truncated: false });

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(editor).toBeVisible();
      await search.click();
      await saved.click();
      await expect(link).toContainText(source.url);
      await page.screenshot({ path: info.outputPath('saved-links-' + width + '.png') });
      const lookups = [{ lookup: 'atlas solar', userId: 'workspace-owner' }];
      expect(reads()).toEqual(lookups);
      await copy.getByRole('button', { name: 'Retomar lectura' }).click();
      await expect(reader.getByTestId('reader-age')).toBeVisible();
      await expect(reader.getByRole('textbox')).toHaveValue('atlas solar');
      await saved.click();
      page.once('dialog', d => d.accept());
      await copy.getByRole('button', { name: 'Borrar copia' }).click();
      await expect(copy).toContainText('Copia eliminada');
      await expect(link).toContainText(source.url);
      expect(reads()).toEqual(lookups);
      expect(writes()).toHaveLength(1);
      expect(await rows()).toEqual([{ user_id: 'workspace-owner', content: source.url, source: 'manual', category: 'work' }]);
      expect(await get('/links')).toEqual({ links: [source.url], truncated: false });
      await link.click();
      await expect(reader.getByText('Lectura integrada del atlas.')).toBeVisible();
      await expect(reader).not.toContainText(/NO_EJECUTAR|Panel de controles|color: red/);
      expect(await page.evaluate(() => 'NO_EJECUTAR' in window)).toBe(false);
      expect(first.events.filter(e => e.dns)).toEqual([{ dns: 'docs.example.org' }]);
      expect(first.events.filter(e => e.provider === 'api.duckduckgo.com')).toEqual([
        { provider: 'api.duckduckgo.com', query: 'atlas solar' },
      ]);
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);

      // Observe the index handed to a scripted turn. Decline both actions.
      async function ask() {
        await editor.fill('¿Qué diferencias hay entre los dos informes trimestrales?');
        await editor.press('Enter');
        const panel = page.getByTestId('chat-decision-panel');
        for (const target of ['Destino prueba/Resumen.docx', 'Destino docs.example.org']) {
          await expect(panel.getByTestId('decision-target')).toHaveText(target, { timeout: 20_000 });
          await panel.getByRole('button', { name: /Denegar/ }).click();
        }
        await expect(panel).toHaveCount(0);
        await expect(page.getByText('Revisión de prueba terminada.', { exact: true }).first()).toBeVisible();
      }
      const recalled = () => first.events.filter(e => 'recallsAtlas' in e);
      await ask();
      expect(recalled()).toEqual([{ recallsAtlas: true, chat: 'workspace-chat' }]);
      // Both ways to add a note should confirm the existing bookmark without
      // evicting it from the reader or rewriting even the same SQL values.
      const version = async () => (await sql.query(
        'SELECT id, user_id, content, category, source, xmin::text AS revision FROM user_memories'
      )).rows;
      const original = await version();
      expect(original).toEqual([expect.objectContaining({ id: entries[0].id, category: 'work' })]);
      const acknowledge = async button => {
        const receipt = page.waitForResponse(r => r.request().method() === 'POST' && /\/api\/memory$/.test(r.url()));
        await button.click();
        const response = await receipt;
        expect(response.status()).toBe(201);
        expect(await response.json()).toMatchObject({
          created: false, bookmarkPreserved: true,
          entry: { id: entries[0].id, text: source.url, category: 'work', source: 'manual' },
        });
        await expect(page.getByText(/El enlace ya estaba guardado\. Se mantuvo en Trabajo y contexto/).last()).toBeVisible();
        expect(await version()).toEqual(original);
        expect(await get('/links')).toEqual({ links: [source.url], truncated: false });
        expect(await get('/links', foreign)).toEqual({ links: [], truncated: false });
      };
      const menu = page.getByRole('toolbar', { name: 'Acciones del mensaje' }).getByRole('button', { name: 'Más acciones' });
      await menu.last().click();
      await page.getByRole('menuitem', { name: 'Recordar esto' }).click();
      const review = page.getByRole('dialog', { name: 'Guardar en memoria' });
      const field = review.getByRole('textbox', { name: 'Texto del recuerdo' });
      const commit = review.getByRole('button', { name: 'Guardar en memoria' });
      await field.fill(source.url);
      await review.getByRole('combobox').selectOption('knowledge');
      await acknowledge(commit);
      await expect(review).toBeHidden();
      await page.getByTestId('workspace-memory').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText(source.url, { exact: true })).toBeVisible();
      const note = dialog.getByLabel('Nuevo recuerdo');
      await note.fill(source.url);
      await dialog.getByRole('combobox').selectOption('preference');
      await acknowledge(dialog.getByRole('button', { name: 'Añadir', exact: true }));
      await expect(note).toHaveValue('');
      expect(writes()).toHaveLength(3);
      page.once('dialog', d => d.accept());
      await dialog.getByLabel('Borrar recuerdo').click();
      await expect(dialog.getByText(/Aún no hay nada/)).toBeVisible();
      expect(await rows()).toEqual([]);
      expect(await get('/links')).toEqual({ links: [], truncated: false });
      expect((await get('/index')).block).not.toContain(source.url);
      const local = await request.get(first.api + '/memory/index');
      expect(local.ok()).toBe(true);
      expect(await local.json()).toMatchObject({ stats: { total: 0 }, block: expect.not.stringContaining(source.url) });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(editor).toBeVisible();
      await search.click();
      await saved.click();
      await expect(reader.getByText('Aún no guardaste enlaces.')).toBeVisible();
      await expect(link).toHaveCount(0);
      // A new message on a fresh page must not inherit the removed fact.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(editor).toBeVisible();
      await ask();
      expect(recalled()).toEqual([
        { recallsAtlas: true, chat: 'workspace-chat' },
        { recallsAtlas: false, chat: 'workspace-chat' },
      ]);
      expect(writes()).toHaveLength(3);
      expect(reads()).toEqual([...lookups, { read: source.url }]);

      // Simulate a gateway losing the acknowledgement *after* the commit.
      // Independent reads count actual effects, including hidden ranking changes.
      await menu.last().click();
      await page.getByRole('menuitem', { name: 'Recordar esto' }).click();
      await expect(field).toHaveValue('Revisión de prueba terminada.');
      const text = 'Comparar el informe trimestral con una tabla de dos columnas.';
      await field.fill(text);
      await review.getByRole('combobox').selectOption('preference');
      const snapshot = async () => (await sql.query(
        'SELECT id, content, user_id, category, source, importance_score, access_count, updated_at FROM user_memories'
      )).rows;
      expect(await snapshot()).toHaveLength(0);
      const receipts = [];
      await page.route(/\/api\/memory$/, async route => {
        if (route.request().method() !== 'POST' || receipts.length) return route.fallback();
        const receipt = await route.fetch({ url: first.api + '/memory', maxRedirects: 0, maxRetries: 0 });
        receipts.push({ status: receipt.status(), result: await receipt.json() });
        await route.fulfill({ status: 503, json: { error: 'lost_ack' } });
      });
      await commit.click();
      await expect(review.getByRole('alert')).toContainText('No se pudo confirmar');
      expect(receipts).toEqual([{ status: 201, result: expect.objectContaining({ created: true }) }]);
      await expect(field).toHaveValue(text);
      expect(writes()).toHaveLength(4); // the link, two confirmations and the new note
      const before = await snapshot();
      expect(before).toEqual([expect.objectContaining({
        content: text, user_id: 'workspace-owner', category: 'preference', source: 'manual',
      })]);
      const mine = await get('');
      expect(mine.entries).toEqual([expect.objectContaining({ id: before[0].id, text })]);
      expect((await get('', foreign)).entries).toEqual([]);
      await commit.click();
      await expect(review).toBeHidden();
      expect(writes()).toHaveLength(5);
      expect(await snapshot()).toEqual(before);
      expect((await get('')).entries).toEqual(mine.entries);
      expect([...first.events, ...peer.events].filter(e => e.failure || e.executed || e.unexpected)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      for (const close of cleanup) await close();
    }
  });
}

test('memory settings reconcile lost save and delete receipts without replay or draft loss', async ({ page }, info) => {
  const cleanup = [];
  const t = { after: fn => cleanup.unshift(fn), diagnostic: text => info.annotations.push({ type: 'local', description: text }) };
  try {
    const pg = await postgres(t);
    const { sql, pgSocket } = await pg(t, 'memory_browser');
    await sql.query(current);
    await sql.query(shared);
    const rows = async () => (await sql.query('SELECT id, user_id, content, category, source FROM user_memories')).rows;
    const server = await start(t, info, pgSocket, 'lost-receipts');
    await page.setViewportSize({ width: 1366, height: 900 });
    const { errors } = await workspace(page, server.api);
    const receipts = [];
    const writes = () => server.events.filter(e => e.request?.startsWith('/api/memory') && ['POST', 'DELETE'].includes(e.method))
      .map(e => e.method + ' ' + e.request);
    // Forward the browser's actual mutation once. Only interrupt its response
    // after Express has returned the committed result. All reads use workspace.
    const interrupt = (method, resource) => page.route(url => url.pathname === '/api' + resource && !url.search, async route => {
      const request = route.request();
      if (!['127.0.0.1', 'localhost'].includes(new URL(request.url()).hostname)) return route.abort();
      if (request.method() !== method) return route.fallback();
      const response = await route.fetch({ url: server.api + resource, maxRedirects: 0, maxRetries: 0 });
      receipts.push({
        method, status: response.status(), result: await response.json(),
        account: await request.headerValue('x-memory-account'), revision: await request.headerValue('if-match'),
      });
      if (method === 'POST') return route.abort('connectionreset');
      return route.fulfill({ status: response.status(), contentType: 'application/json', body: '{"ok":' });
    });
    const listAfter = async action => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/memory'),
        action(),
      ]);
      expect(response.status()).toBe(200);
      return (await response.json()).entries;
    };
    await interrupt('POST', '/memory');
    await page.getByTestId('workspace-memory').click();
    const dialog = page.getByRole('dialog');
    const note = dialog.getByLabel('Nuevo recuerdo');
    const add = dialog.getByRole('button', { name: 'Añadir', exact: true });
    const text = 'Prefiero los informes de prueba con dos columnas.';
    await expect(dialog.getByText(/Aún no hay nada/)).toBeVisible();
    expect(await rows()).toEqual([]);
    await note.fill(text);
    await dialog.getByRole('combobox').selectOption('preference');
    const entries = await listAfter(() => add.click());
    await expect(dialog.getByRole('alert')).toContainText('No se pudo confirmar el guardado. Comprueba la lista antes de repetir.');
    await expect(note).toHaveValue(text);
    await expect(dialog.getByRole('listitem').getByText(text, { exact: true })).toBeVisible();
    await expect(add).toBeEnabled();
    expect(receipts).toEqual([{
      method: 'POST', status: 201, account: 'workspace-owner', revision: null,
      result: expect.objectContaining({ created: true, entry: expect.objectContaining({ id: expect.any(String), text }) }),
    }]);
    const { id } = receipts[0].result.entry;
    expect(entries).toEqual([expect.objectContaining({ id, text, revision: expect.stringMatching(/^[a-f0-9]{32}$/) })]);
    expect(await rows()).toEqual([{ id, user_id: 'workspace-owner', content: text, category: 'preference', source: 'manual' }]);
    await expect.poll(writes).toEqual(['POST /api/memory']);

    const resource = '/memory/' + encodeURIComponent(id);
    await interrupt('DELETE', resource);
    page.once('dialog', d => d.accept());
    expect(await listAfter(() => dialog.getByLabel('Borrar recuerdo').click())).toEqual([]);
    await expect(dialog.getByRole('alert')).toContainText('No se pudo confirmar el borrado. Comprueba la lista antes de repetir.');
    await expect(dialog.getByText(/Aún no hay nada/)).toBeVisible();
    await expect(note).toHaveValue(text);
    await expect(add).toBeEnabled();
    expect(receipts.slice(1)).toEqual([{
      method: 'DELETE', status: 200, account: 'workspace-owner', revision: '"memory-' + entries[0].revision + '"', result: { ok: true },
    }]);
    expect(await rows()).toEqual([]);
    await expect.poll(writes).toEqual(['POST /api/memory', 'DELETE /api' + resource]);
    expect(server.events.filter(e => e.failure || e.executed || e.unexpected)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    for (const close of cleanup) await close();
  }
});

// Exercise the same browser and API boundary with a real persisted preview.
// The account and chat list are fixtures. There is no model or tool execution.
test('project activity filters join a saved preview to private PostgreSQL steps without replay', async ({ page, request }, info) => {
  const { load } = require('./private-store.cjs');
  const { seed } = require('./agent-trace-tables.cjs');
  const { persistAgentRun } = load('./src/services/agent-harness/agent-steps-store');
  const { publicAgentMetadata } = load('./src/services/agent-harness/trace-values');
  const cleanup = [];
  const t = { after: fn => cleanup.unshift(fn), diagnostic: text => info.annotations.push({ type: 'local', description: text }) };
  try {
    const pg = await postgres(t);
    const { sql, db, pgSocket } = await pg(t, 'memory_browser');
    const userId = 'workspace-owner', chatId = 'workspace-chat', messageId = 'project-answer', traceId = 'fixture-trace-01';
    await seed(sql, chatId);
    await sql.query(current);
    await sql.query("INSERT INTO users VALUES ($1)", [userId]);
    await sql.query('UPDATE chats SET "userId" = $1 WHERE id = $2', [userId, chatId]);
    const message = await db.message.create({
      data: { id: messageId, chatId, role: 'ASSISTANT', content: 'Revisión de archivos de prueba.' },
    });
    const steps = Array.from({ length: 78 }, (_, stepIndex) => ({
      type: 'reasoning', stepIndex, status: 'completed', result: 'private-annotation',
    }));
    const sample = [
      ['project_read', 'completed'], ['project_write', 'completed'],
      ['sandbox_read', 'completed'], ['sandbox_patch', 'denied'], ['project_exec', 'completed'],
      ['verify_visual', 'error'], ['project_write', 'interrupted'], ['project_preview_status', 'completed'],
    ];
    for (const [toolName, status] of sample) steps.push({
      stepIndex: steps.length, type: 'tool_call', toolName, status, durationMs: 1400,
      args: { filename: 'private-path' }, result: 'private-content', isError: status !== 'completed',
    });
    const run = { traceId, steps, stoppedReason: 'finalized', durationMs: 12500, toolCallCount: sample.length, errorCount: 3 };
    const written = await persistAgentRun({ prisma: db, userId, chatId, messageId, run });
    expect(written.stepsPersisted).toBe(86);
    const record = await db.message.findUniqueOrThrow({ where: { id: messageId } });
    const agentMetadata = publicAgentMetadata(record.agentMetadata);
    expect(agentMetadata.stepsOmitted).toBe(6);
    expect(JSON.stringify(agentMetadata)).not.toMatch(/private-|sandbox_patch/);
    const app = await start(t, info, pgSocket, 'activity');
    const endpoint = '/agent-runs/' + traceId + '/activity';
    const scope = { messageId, chatId };
    const denied = await request.get(app.api + endpoint, { headers: { 'x-test-viewer': 'other' }, params: scope });
    expect(denied.status()).toBe(404);
    expect((await request.get(app.api + endpoint, { params: { ...scope, chatId: 'other-chat' } })).status()).toBe(404);
    const firstCount = app.events.filter(e => e.request === '/api' + endpoint).length;
    expect(firstCount).toBe(2);
    await page.setViewportSize({ width: 390, height: 844 });
    const { errors, sent } = await workspace(page, app.api);
    const now = new Date().toISOString();
    const chat = { id: chatId, title: 'Revisión de código', createdAt: now, updatedAt: now, messages: [
      { id: 'question', role: 'USER', chatId, content: 'Comprueba el proyecto ficticio.', createdAt: now },
      { id: message.id, chatId, role: message.role, content: message.content, agentMetadata, createdAt: now },
    ] };
    await page.route(/\/api\/chats(?:\/workspace-chat)?(?:\?.*)?$/, route =>
      route.fulfill({ json: new URL(route.request().url()).pathname.endsWith(chat.id) ? { chat } : { chats: [chat] } }));
    await page.goto('/agentes?id=' + chat.id, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Actividad del agente' }).first().click();
    const activity = page.getByTestId('agent-activity');
    await expect(activity).toContainText('Guardando cambios en el proyecto');
    const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith(endpoint));
    await activity.getByText('Ver todas las acciones').click();
    const full = await response;
    expect(full.status()).toBe(200);
    const body = await full.json();
    expect(body.actions.map(a => a.kind)).toEqual(['read', 'edit', 'read', 'edit', 'compute', 'verify', 'edit', 'verify']);
    expect(JSON.stringify(body)).not.toMatch(/private-|toolName|args|result|reasoning/);
    const filter = activity.getByRole('combobox', { name: 'Tipo de acción' });
    await filter.selectOption('edit');
    await expect(activity).toContainText('3 acciones visibles');
    await expect(activity).not.toContainText('Leyendo un archivo del proyecto');
    await activity.locator('[data-outcome="denied"]').click();
    await expect(activity).toContainText('1 acción visible');
    await expect(activity).toContainText('Edición de archivos');
    await expect(activity).not.toContainText(/private-|sandbox_patch|Guardando cambios en el proyecto/);
    await expect(activity).toBeVisible();
    await activity.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: info.outputPath('history-postgres-390.png'), animations: 'disabled' });
    await filter.selectOption('verify');
    await expect(activity).toContainText('2 acciones visibles');
    await expect(activity).toContainText('Verificación');
    expect(await db.agentStep.count({ where: { messageId } })).toBe(86);
    expect(app.events.filter(e => e.request === '/api' + endpoint)).toHaveLength(firstCount + 1);
    expect(app.events.filter(e => e.executed || e.failure || e.method === 'POST')).toEqual([]);
    expect(sent('/agent/task')).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    for (const close of cleanup) await close();
  }
});
