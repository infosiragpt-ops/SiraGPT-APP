'use strict';

const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { expect, test: base } = require('@playwright/test');
const { postgres, load } = require('./private-store.cjs');
const { installTables } = require('./coding-tables.cjs');
const { setup, openFile, replaceEditor } = require('../../e2e/helpers/coding-ide');

const projectId = 'code-project';
const projectBase = '/codex/projects/' + projectId;
const initial = 'const precio = 12;\nmodule.exports = precio;\n';
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const owner = { 'x-editor-fixture': 'code-user' };
const foreign = { 'x-editor-fixture': 'peer-user' };

async function start(t, info, directory, socket, name) {
  const compiler = process.env.SIRA_QA_PRISMA_DIR;
  const child = fork(path.resolve('backend/tests/helpers/workspace-editor.cjs'), [], {
    cwd: directory,
    env: {
      NODE_ENV: 'test', CODEX_AGENT_V2: '1', PATH: process.env.PATH, HOME: info.outputPath(name),
      SIRA_QA_PG_SOCKET: socket,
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
  expect(init.root).toBe(path.join(directory, 'workspace-pg'));
  return { api: 'http://127.0.0.1:' + init.port + '/api', events, root: init.root };
}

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
      const directory = info.outputPath('fixture');
      await mkdir(directory, { recursive: true });
      const first = await start(t, info, directory, pgSocket, 'first');
      const peer = await start(t, info, directory, pgSocket, 'peer');
      const file = path.join(first.root, 'app.js');
      await writeFile(file, initial);
      await use({ first, peer, sql, db, file, disk: () => readFile(file, 'utf8') });
    } finally {
      for (const close of cleanup) await close();
    }
  },
});
test.use({ locale: 'es-PE' });

function put(request, server, content, expectedRevision = digest(initial), headers = owner) {
  return request.put(server.api + projectBase + '/file', {
    headers, data: { path: 'app.js', content, expectedRevision }, timeout: 15000,
  });
}

test('two editor servers race the same revision in PostgreSQL and Git', async ({ request, cluster }) => {
  const { first, peer, disk } = cluster;
  const a = initial.replace('12', '14');
  const b = initial.replace('12', '28');
  const saves = await Promise.all([put(request, first, a), put(request, peer, b)]);
  expect(saves.map(r => r.status()).sort()).toEqual([200, 409]);
  const winner = saves.findIndex(r => r.ok());
  const content = [a, b][winner];
  expect(await saves[winner].json()).toMatchObject({ written: 1, revision: digest(content) });
  expect(await saves[1 - winner].json()).toMatchObject({ error: 'file_conflict' });
  expect(await disk()).toBe(content);
  for (const server of [first, peer]) {
    const file = await request.get(server.api + projectBase + '/file?editor=true&path=app.js', { headers: owner });
    expect(file.status()).toBe(200);
    expect(await file.json()).toMatchObject({ content, revision: digest(content) });
  }
});


function writeBehindLock(request, cluster, change) {
  return behindLock(cluster, () => put(request, cluster.peer, 'module.exports = 0;'), change);
}

async function behindLock(cluster, start, change) {
  // A third connection owns exactly the project advisory lock while the
  // competing process has accepted the operation. Wait for contention in PostgreSQL
  // before changing state so this isn't an ordinary sequential 409 test.
  const restore = load('./tests/http-test-utils').mockResolvedModule(load.resolve('./src/config/database'), cluster.db);
  const { withProjectMutationLock } = load('./src/services/codex/checkpoint-service');
  restore();
  let pending;
  await withProjectMutationLock(cluster.db, projectId, async tx => {
    pending = start();
    await expect.poll(async () => {
      const { rows } = await cluster.sql.query("SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype='advisory' AND NOT granted");
      return rows[0].waiting;
    }, { timeout: 5000 }).toBe(1);
    await change(tx);
  });
  return pending;
}

test('a queued run that becomes visible while a save waits prevents the write', async ({ request, cluster }) => {
  const blocked = await writeBehindLock(request, cluster, tx => tx.codexRun.create({
    data: { id: 'active', projectId, userId: 'code-user', status: 'queued', mode: 'build' },
  }));
  expect(blocked.status()).toBe(409);
  expect(await blocked.json()).toMatchObject({ error: 'run_in_progress' });
  for (const status of ['running', 'waiting_approval']) {
    await cluster.db.codexRun.update({ where: { id: 'active' }, data: { status } });
    const locked = await put(request, cluster.first, 'module.exports = 9;');
    expect(locked.status()).toBe(409);
    expect(await locked.json()).toMatchObject({ error: 'run_in_progress' });
  }
  expect(await cluster.disk()).toBe(initial);
  await cluster.db.codexRun.update({ where: { id: 'active' }, data: { status: 'done' } });
  const next = 'module.exports = 14;\n';
  expect((await put(request, cluster.peer, next)).status()).toBe(200);
  expect(await cluster.disk()).toBe(next);
});

test('an archived project disappears from lists, chat lookup, search and the editor', async ({ request, cluster }) => {
  const { first, peer, db, disk } = cluster;
  const projects = async () => {
    const result = await request.get(first.api + '/codex/projects', { headers: owner });
    expect(result.status()).toBe(200);
    return (await result.json()).projects.map(project => project.id);
  };
  const chat = '/codex/projects/by-chat/code-chat';
  expect(await projects()).toEqual([projectId]);
  expect((await request.get(peer.api + chat, { headers: owner })).status()).toBe(200);
  async function invisible(headers) {
    for (const suffix of [chat, projectBase + '/files', projectBase + '/file?editor=true&path=app.js']) {
      expect((await request.get(peer.api + suffix, { headers })).status()).toBe(404);
    }
    const search = await request.post(first.api + projectBase + '/editor/search', { headers, data: { query: 'precio' } });
    expect(search.status()).toBe(404);
    expect((await put(request, peer, 'module.exports = 0;', digest(initial), headers)).status()).toBe(404);
    expect(await disk()).toBe(initial);
  }
  await invisible(foreign);
  await db.codexProject.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
  await invisible(owner);
  expect(await projects()).toEqual([]);
});

test('a project archived while a save is waiting cannot be written after lock acquisition', async ({ request, cluster }) => {
  const blocked = await writeBehindLock(request, cluster, tx => tx.codexProject.update({
    where: { id: projectId }, data: { deletedAt: new Date() },
  }));
  expect({ status: blocked.status(), disk: await cluster.disk() }).toEqual({ status: 404, disk: initial });
});


test('no run or queue entry survives losing the project while creating a plan', async ({ cluster }) => {
  const { db } = cluster;
  const restore = load('./tests/http-test-utils').mockResolvedModule(load.resolve('./src/config/database'), db);
  const { createRun } = load('./src/services/codex/run-service');
  restore();
  const calls = [];
  const start = () => createRun({
    db, projectId, userId: 'code-user', mode: 'plan', prompt: 'Preparar un resumen.',
    queue: { async enqueueCodexRun(job) { calls.push(job); return { id: 'example' }; } },
    env: { NODE_ENV: 'test' },
  }).then(() => 'queued', error => error.code);
  const result = await behindLock(cluster, start, tx => tx.codexProject.update({
    where: { id: projectId }, data: { deletedAt: new Date() },
  }));
  expect({ result, rows: await db.codexRun.count(), jobs: calls.length }).toEqual({
    result: 'project_not_found', rows: 0, jobs: 0,
  });
  expect(await start()).toBe('project_not_found');
  await db.codexProject.update({ where: { id: projectId }, data: { deletedAt: null } });
  expect(await start()).toBe('queued');
  expect(calls).toHaveLength(1);
  expect(await db.codexRun.count()).toBe(1);
});


for (const width of [1366, 390]) {
  test('two tabs resolve and confirm compatible edits on disk through different servers at ' + width,
    async ({ page, cluster, request }, info) => {
      const { first, peer, disk } = cluster;
      const other = await page.context().newPage();
      const viewport = { width, height: width === 390 ? 844 : 900 };
      for (const tab of [page, other]) await tab.setViewportSize(viewport);
      const a = await setup(page, { editorApi: first.api, projectLookup: true });
      await openFile(page);
      const b = await setup(other, { editorApi: peer.api, projectLookup: true });
      await openFile(other);
      const firstDraft = initial.replace('12', '24');
      const secondDraft = initial.replace('= precio;', '= precio * 2;');
      const combined = secondDraft.replace('12', '24');
      await replaceEditor(page, firstDraft);
      await replaceEditor(other, secondDraft);
      const writes = server => server.events.filter(e => e.method === 'PUT').map(e => e.status);
      const save = tab => tab.getByTestId('agentes-coding-save');
      const ide = other.getByTestId('agentes-coding-ide');
      await save(page).click();
      await expect(page.getByText('Guardado y comprobado en el proyecto.')).toBeVisible();
      expect(await disk()).toBe(firstDraft);
      await save(other).click();
      await expect(ide.getByText('El archivo cambió en el proyecto. Tu borrador sigue intacto.')).toBeVisible();
      expect(await disk()).toBe(firstDraft);
      expect(writes(first)).toEqual([200]);
      expect(writes(peer)).toEqual([409]);
      await ide.getByRole('button', { name: 'Comparar versiones' }).first().click();
      const review = ide.getByTestId('coding-file-review');
      await expect(review).toContainText('Proyecto y propuesta combinada');
      await expect(review.locator('.monaco-diff-editor')).toBeVisible();
      await other.screenshot({ path: info.outputPath('coding-compare-' + width + '.png') });
      await review.getByRole('button', { name: 'Combinar en borrador' }).click();
      await expect(ide.getByText(/Borrador preparado/)).toBeVisible();
      expect(await disk()).toBe(firstDraft);
      await save(other).click();
      await expect(ide.getByText('Guardado y comprobado en el proyecto.')).toBeVisible();
      expect(await disk()).toBe(combined);
      expect(writes(peer)).toEqual([409, 200]);
      const file = await request.get(first.api + projectBase + '/file?editor=true&path=app.js', { headers: owner });
      expect(await file.json()).toMatchObject({ content: combined, revision: digest(combined) });
      await ide.getByRole('button', { name: 'Abrir archivo por nombre' }).click();
      await other.getByTestId('coding-search-trigger').click();
      const dialog = other.getByTestId('coding-search');
      const query = dialog.getByRole('combobox');
      await query.fill('precio * 2');
      await query.press('Enter');
      await expect(dialog.getByTestId('code-result')).toHaveCount(1);
      await dialog.getByTestId('code-result').click();
      await expect(dialog).toBeHidden();
      for (const server of [first, peer]) {
        expect(server.events).toContainEqual({ method: 'GET', path: '/api/codex/projects/by-chat/code-chat', status: 200 });
      }
      expect(peer.events).toContainEqual({ method: 'POST', path: '/api' + projectBase + '/editor/search', status: 200 });
      expect([...a.errors, ...b.errors]).toEqual([]);
      expect(writes(peer)).toEqual([409, 200]);
      await other.screenshot({ path: info.outputPath('coding-saved-' + width + '.png') });
    });
}


test('Chat and Coding preserve a private Monaco draft in its own tab when storage is full, without a PUT',
  async ({ page, cluster }) => {
    const { first, peer, disk, db } = cluster;
    const other = await page.context().newPage();
    const key = 'siragpt:editor-draft:v2:code-user:code-chat:code-project:app.js';
    const editor = tab => tab.getByTestId('agentes-coding-ide').locator('.monaco-editor').first();
    const marker = tab => tab.getByTestId('coding-temporary-drafts');
    const saved = tab => tab.evaluate(name => JSON.parse(sessionStorage.getItem(name) || 'null'), key);
    const warns = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    const reads = () => first.events.filter(e => e.method === 'GET' && e.path === '/api' + projectBase + '/file' && e.status === 200).length;
    for (const tab of [page, other]) await tab.setViewportSize({ width: 1366, height: 900 });
    // Only the first tab's draft key fails. Chat, account and model replies
    // are synthetic. Monaco, project lookups, file reads and storage are real.
    await page.addInitScript(name => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (this === sessionStorage && k === name) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, k, v);
      };
    }, key);
    const a = await setup(page, { editorApi: first.api, projectLookup: true });
    await openFile(page);
    await replaceEditor(page, initial.replace('12', '71'));
    await expect(marker(page)).toBeVisible();
    expect(await saved(page)).toBeNull();
    await page.getByTestId('workspace-chat').click();
    await expect(page.getByTestId('workspace-chat')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0);
    expect(await warns()).toBe(true);

    const b = await setup(other, { editorApi: peer.api, projectLookup: true });
    await openFile(other);
    await expect(editor(other)).toContainText('const precio = 12;');
    await expect(marker(other)).toHaveCount(0);
    const secondDraft = initial.replace('12', '34');
    await replaceEditor(other, secondDraft);
    await expect.poll(() => saved(other)).toMatchObject({ draft: secondDraft, revision: digest(initial) });

    await page.bringToFront();
    const before = reads();
    await page.getByTestId('workspace-coding').click();
    await expect(page.getByTestId('workspace-coding')).toHaveAttribute('aria-pressed', 'true');
    await openFile(page);
    await expect.poll(reads).toBeGreaterThan(before);
    await expect(editor(page)).toContainText('const precio = 71;');
    await expect(marker(page)).toBeVisible();
    expect(await saved(page)).toBeNull();
    const collapse = page.getByTestId('agentes-coding-ide-collapse');
    page.once('dialog', dialog => void dialog.dismiss());
    await collapse.click();
    await expect(editor(page)).toContainText('const precio = 71;');
    page.once('dialog', dialog => void dialog.accept());
    await collapse.click();
    await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0);
    expect(await warns()).toBe(false);
    await page.getByTestId('chat-code-button').click();
    await openFile(page);
    await expect(editor(page)).toContainText('const precio = 12;');
    await expect(marker(page)).toHaveCount(0);
    await expect(editor(other)).toContainText('const precio = 34;');
    expect(await saved(other)).toMatchObject({ draft: secondDraft });
    expect([...a.requests, ...b.requests].filter(r => r.startsWith('PUT /codex/'))).toEqual([]);
    expect([...first.events, ...peer.events].filter(e => e.method === 'PUT')).toEqual([]);
    expect(await db.codexRun.count()).toBe(0);
    expect(await disk()).toBe(initial);
    expect([...a.errors, ...b.errors]).toEqual([]);
  });

test('a moved Monaco draft is recoverable only from its tab while the project is still accessible',
  async ({ page, cluster }, info) => {
    const { first, peer, db, file } = cluster;
    const moved = path.join(path.dirname(file), 'renamed.js');
    const copy = initial.replace('12', '17') + '// Mañana 🌙\n';
    const second = initial.replace('12', '68');
    const prefix = 'siragpt:editor-draft:v2:code-user:code-chat:code-project:';
    const snapshot = (tab, name) => tab.evaluate(key => JSON.parse(sessionStorage.getItem(key) || 'null'), prefix + name);
    const before = () => page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/api' + projectBase + '/file' &&
        url.searchParams.get('path') === 'app.js' && url.searchParams.get('editor') === 'true';
    });
    const expectMissing = async (response, reason) => {
      expect(response.status()).toBe(404);
      expect(await response.json()).toMatchObject({ error: reason });
    };
    const downloads = [];
    page.on('download', item => downloads.push(item.suggestedFilename()));
    await page.setViewportSize({ width: 1366, height: 900 });
    // Authentication and chat are fixtures. Express checks the active project
    // binding in PostgreSQL and reads the same isolated disk as the editor.
    const ui = await setup(page, { editorApi: first.api, projectLookup: true });
    await openFile(page);
    await replaceEditor(page, copy);
    await expect.poll(() => snapshot(page, 'app.js')).toMatchObject({ draft: copy, revision: digest(initial) });
    await page.getByTestId('workspace-chat').click();
    await expect(page.getByTestId('agentes-coding-ide')).toHaveCount(0);
    await rename(file, moved);
    await page.getByTestId('chat-code-button').click();
    const entry = page.getByTestId('coding-recovery-open');
    await expect(entry).toBeEnabled();
    const other = await page.context().newPage();
    const another = await setup(other, { editorApi: peer.api, projectLookup: true });
    await expect(other.getByRole('button', { name: 'renamed.js', exact: true })).toBeVisible();
    await expect(other.getByTestId('coding-recovery-open')).toHaveCount(0);
    expect(await snapshot(other, 'app.js')).toBeNull();
    await other.close();
    await page.bringToFront();
    await page.getByRole('button', { name: 'renamed.js', exact: true }).click();
    await expect(page.locator('.monaco-editor').first()).toContainText('const precio = 12;');
    await replaceEditor(page, second);
    await expect.poll(() => snapshot(page, 'renamed.js')).toMatchObject({ draft: second, revision: digest(initial) });
    await entry.click();
    const dialog = page.getByRole('dialog', { name: 'Copias locales del proyecto' });
    const preview = dialog.getByTestId('coding-recovery-text');
    const download = dialog.getByTestId('coding-recovery-download');
    const [read] = await Promise.all([before(), dialog.getByRole('button', { name: 'app.js', exact: true }).click()]);
    await expectMissing(read, 'file_not_found');
    await expect(preview).toBeVisible();
    expect(await preview.textContent()).toBe(copy);
    await preview.press('Control+s');
    await download.press('Meta+s');
    expect(downloads).toEqual([]);
    const [check, saved] = await Promise.all([before(), page.waitForEvent('download'), download.click()]);
    await expectMissing(check, 'file_not_found');
    const out = info.outputPath('recovered.txt');
    await saved.saveAs(out);
    expect(await readFile(out)).toEqual(Buffer.from(copy, 'utf8'));
    expect(downloads).toEqual(['app.js.draft.txt']);
    await page.screenshot({ path: info.outputPath('coding-recovered.png') });
    await db.codexProject.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
    const [denied] = await Promise.all([before(), download.click()]);
    await expectMissing(denied, 'project_not_found');
    await expect(dialog.getByRole('alert')).toContainText('No se pudo comprobar el acceso');
    await expect(preview).toHaveCount(0);
    await expect(download).toHaveCount(0);
    expect(downloads).toEqual(['app.js.draft.txt']);
    expect(await snapshot(page, 'app.js')).toMatchObject({ draft: copy, revision: digest(initial) });
    expect(await snapshot(page, 'renamed.js')).toMatchObject({ draft: second, revision: digest(initial) });
    expect(await readFile(moved, 'utf8')).toBe(initial);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect([...ui.requests, ...another.requests].filter(request => request.startsWith('PUT /codex/'))).toEqual([]);
    expect([...first.events, ...peer.events].filter(event => event.method === 'PUT')).toEqual([]);
    expect(await db.codexRun.count()).toBe(0);
    expect([...ui.errors, ...another.errors]).toEqual([]);
  });

test('paged Monaco recovery on mobile rechecks the project before a local path search',
  async ({ page, cluster }, info) => {
    const { first, db, disk } = cluster;
    const copy = initial.replace('12', '93');
    await page.setViewportSize({ width: 390, height: 844 });
    // This case starts with a synthetic inventory. The preceding test covers
    // the creation of the actual session record from a Monaco edit.
    await page.addInitScript(({ initial, copy, revision }) => {
      if (window.self !== window.top) return;
      const prefix = 'siragpt:editor-draft:v2:code-user:code-chat:code-project:';
      const add = (name, draft) => sessionStorage.setItem(prefix + encodeURIComponent(name),
        JSON.stringify({ original: initial, draft, revision, savedAt: Date.now() }));
      for (let i = 0; i < 65; i++) add('a-' + String(i).padStart(2, '0') + '.js', 'test ' + i);
      add('app.js', copy);
    }, { initial, copy, revision: digest(initial) });
    const ui = await setup(page, { editorApi: first.api, projectLookup: true });
    await page.getByTestId('coding-recovery-open').click();
    const dialog = page.getByRole('dialog', { name: 'Copias locales del proyecto' });
    const list = dialog.locator('button[aria-pressed]');
    const next = dialog.getByRole('button', { name: 'Página siguiente' });
    const search = dialog.getByRole('searchbox', { name: 'Filtrar por ruta' });
    const fileRow = name => dialog.getByRole('button', { name, exact: true });
    await expect(list).toHaveCount(32);
    await expect(fileRow('a-31.js')).toHaveCount(1);
    await expect(fileRow('app.js')).toHaveCount(0);
    await next.click();
    await expect(fileRow('a-32.js')).toBeVisible();
    await expect(list).toHaveCount(32);
    await next.click();
    await expect(list).toHaveCount(2);
    await expect(next).toBeDisabled();
    await expect(fileRow('app.js')).toBeVisible();
    await dialog.getByRole('button', { name: 'Página anterior' }).click();
    await expect(fileRow('a-32.js')).toBeVisible();
    await search.fill('APP.JS');
    await search.press('Enter');
    await expect(list).toHaveCount(1);
    await fileRow('app.js').click();
    const preview = dialog.getByTestId('coding-recovery-text');
    await expect(preview).toBeVisible();
    expect(await preview.textContent()).toBe(copy);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect.poll(() => first.events).toContainEqual({ method: 'GET', path: '/api' + projectBase + '/file', status: 200 });
    await page.screenshot({ path: info.outputPath('coding-pages-mobile.png') });
    await db.codexProject.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
    await search.fill('a-64');
    await dialog.getByRole('button', { name: 'Buscar borradores' }).click();
    await expect(dialog.getByRole('alert')).toContainText('No se pudo comprobar el acceso');
    await expect(preview).toHaveCount(0);
    await expect(list).toHaveCount(0);
    await expect.poll(() => first.events).toContainEqual({ method: 'GET', path: '/api/codex/projects/by-chat/code-chat', status: 404 });
    expect(ui.requests.filter(r => r.startsWith('PUT /codex/'))).toEqual([]);
    expect(first.events.filter(event => event.method === 'PUT')).toEqual([]);
    expect(await db.codexRun.count()).toBe(0);
    expect(await disk()).toBe(initial);
    expect(ui.errors).toEqual([]);
  });

async function observeEditorWrites(page, { first, peer, disk }, acknowledge) {
  const file = projectBase + '/file';
  const documentUrl = new URL(page.url());
  expect(['localhost', '127.0.0.1']).toContain(documentUrl.hostname);
  let attempts = 0;
  const receipts = [];
  const writes = () => [...first.events, ...peer.events].filter(e => e.method === 'PUT');
  const snapshot = () => page.evaluate(() => JSON.parse(
    sessionStorage.getItem('siragpt:editor-draft:v2:code-user:code-chat:code-project:app.js') || 'null',
  ));
  await page.route(url => url.pathname === '/api' + file, async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
    // Express echoes Origin. route.fetch uses Node and route.fulfill keeps
    // that CORS header, so forward the document origin of the credentialed
    // browser fetch, even when the configured API uses a different port.
    const headers = { ...owner, 'content-type': 'application/json', origin: documentUrl.origin };
    if (req.method() === 'GET') {
      return route.continue({ url: peer.api + file + url.search, headers });
    }
    if (req.method() !== 'PUT') return route.fallback();
    const attempt = ++attempts;
    // Deliver the original Chromium request exactly once to Express.
    // Only the acknowledgement is controlled, never the persisted bytes.
    const result = await route.fetch({
      url: first.api + file, headers, timeout: 15000, maxRedirects: 0, maxRetries: 0,
    });
    try {
      receipts.push({
        input: req.postDataJSON(), status: result.status(), output: await result.json(), disk: await disk(),
        allowedOrigin: result.headers()['access-control-allow-origin'],
        credentials: result.headers()['access-control-allow-credentials'],
      });
      await acknowledge(route, result, attempt);
    } finally {
      await result.dispose();
    }
  });
  return { file, attempts: () => attempts, receipts, writes, snapshot };
}

async function reopenAfterReload(page) {
  page.once('dialog', dialog => dialog.accept());
  await page.reload({ waitUntil: 'domcontentloaded' });
  const open = page.getByTestId('chat-code-button');
  await expect(open).toBeVisible({ timeout: 90000 });
  if (await open.getAttribute('aria-pressed') !== 'true') await open.click();
  await openFile(page);
}

for (const recovery of ['Ctrl+S', 'reload']) {
  test('lost editor write acknowledgement reconciles through the second server with ' + recovery,
    async ({ page, cluster }) => {
      const { first, peer, disk } = cluster;
      await page.setViewportSize({ width: 1366, height: 900 });
      const ui = await setup(page, { editorApi: first.api, projectLookup: true });
      await openFile(page);
      const ide = page.getByTestId('agentes-coding-ide');
      const save = ide.getByTestId('agentes-coding-save');
      const draft = initial.replace('12', '41');
      const { file, attempts, receipts, writes, snapshot } = await observeEditorWrites(
        page, cluster, route => route.abort('connectionreset'),
      );
      await replaceEditor(page, draft);
      await save.click();
      await expect(ide.getByText(/No pude confirmar el contenido guardado/)).toBeVisible();
      expect(receipts).toMatchObject([{
        input: { path: 'app.js', content: draft, expectedRevision: digest(initial) },
        status: 200, output: { written: 1, revision: digest(draft) }, disk: draft,
      }]);
      await expect.poll(writes).toEqual([{ method: 'PUT', path: '/api' + file, status: 200 }]);
      expect(await snapshot()).toMatchObject({ draft, original: initial, revision: digest(initial), reviewRequired: true });
      expect(peer.events.filter(e => e.path === '/api' + file)).toHaveLength(0);
      if (recovery === 'reload') {
        await reopenAfterReload(page);
      } else {
        await ide.locator('.monaco-editor .view-lines').first().click();
        await page.keyboard.press('Control+s');
      }
      await expect(ide.getByText('El proyecto ya contiene tu borrador.')).toBeVisible();
      await expect(save).toBeDisabled();
      await expect(ide.locator('.monaco-editor').first()).toContainText('const precio = 41;');
      await expect.poll(() => peer.events).toContainEqual({ method: 'GET', path: '/api' + file, status: 200 });
      expect(await snapshot()).toBeNull();
      expect(await disk()).toBe(draft);
      expect(await cluster.db.codexRun.count()).toBe(0);
      expect(attempts()).toBe(1);
      expect(receipts).toHaveLength(1);
      expect(writes()).toEqual([{ method: 'PUT', path: '/api' + file, status: 200 }]);
      expect(ui.errors).toEqual([]);
    });
}

test('Monaco keeps edits made during a pending save across verification and reload', async ({ page, cluster }) => {
  const { first, peer, disk, db } = cluster;
  await page.setViewportSize({ width: 1366, height: 900 });
  const ui = await setup(page, { editorApi: first.api, projectLookup: true });
  await openFile(page);
  const ide = page.getByTestId('agentes-coding-ide');
  const save = ide.getByTestId('agentes-coding-save');
  const editor = ide.locator('.monaco-editor').first();
  const sent = initial.replace('12', '52');
  const latest = initial.replace('12', '73');
  const release = Promise.withResolvers();
  const { file, attempts, receipts, writes, snapshot } = await observeEditorWrites(
    page, cluster, async (route, response, attempt) => {
      if (attempt === 1) await release.promise;
      await route.fulfill({ response });
    },
  );
  const reads = () => peer.events.filter(e => e.method === 'GET' && e.path === '/api' + file && e.status === 200).length;
  const putEvent = { method: 'PUT', path: '/api' + file, status: 200 };
  const rebased = { draft: latest, original: sent, revision: digest(sent) };
  try {
    await replaceEditor(page, sent);
    await save.click();
    await expect.poll(() => receipts).toMatchObject([{
      input: { path: 'app.js', content: sent, expectedRevision: digest(initial) },
      status: 200, output: { written: 1, revision: digest(sent) }, disk: sent,
      allowedOrigin: new URL(page.url()).origin, credentials: 'true',
    }]);
    await expect(save).toBeDisabled();
    // Exercise Monaco's keyboard handler while the first response is held.
    // A synthetic change event would also succeed on a read-only editor.
    await replaceEditor(page, latest);
    await expect(editor).toContainText('const precio = 73;');
    await page.keyboard.press('Control+s');
    await expect.poll(snapshot).toMatchObject({
      draft: latest, original: initial, revision: digest(initial), reviewRequired: true,
    });
    expect(attempts()).toBe(1);
    expect(await disk()).toBe(sent);
  } finally {
    release.resolve();
  }
  await expect.poll(reads).toBeGreaterThan(0);
  await expect(ide.getByText('Hay cambios más recientes sin guardar.')).toBeVisible();
  await expect(save).toBeEnabled();
  await expect.poll(writes).toEqual([putEvent]);
  expect(await snapshot()).toMatchObject(rebased);
  expect(await snapshot()).not.toHaveProperty('reviewRequired');
  const beforeReload = reads();
  await reopenAfterReload(page);
  await expect.poll(reads).toBeGreaterThan(beforeReload);
  await expect(editor).toContainText('const precio = 73;');
  await expect(save).toBeEnabled();
  expect(await snapshot()).toMatchObject(rebased);
  expect(await disk()).toBe(sent);
  expect(attempts()).toBe(1);
  expect(writes()).toEqual([putEvent]);

  // Only a new, explicit save may commit the recovered draft, using the
  // revision confirmed by the other server rather than the opening revision.
  await save.click();
  await expect(ide.getByText('Guardado y comprobado en el proyecto.')).toBeVisible();
  await expect(save).toBeDisabled();
  await expect.poll(writes).toEqual([putEvent, putEvent]);
  expect(attempts()).toBe(2);
  expect(receipts[1]).toMatchObject({
    input: { path: 'app.js', content: latest, expectedRevision: digest(sent) },
    status: 200, output: { written: 1, revision: digest(latest) }, disk: latest,
  });
  expect(await disk()).toBe(latest);
  expect(await snapshot()).toBeNull();
  expect(await db.codexRun.count()).toBe(0);
  expect(ui.errors).toEqual([]);
});

test('ownership changes before import or a terminal action never reach the runner', async ({ request, cluster }) => {
  for (const [route, data] of [
    ['/files', { files: [{ path: 'app.js', content: 'module.exports = 99;' }] }],
    ['/exec', { cmd: ['node', '--check', 'app.js'] }],
  ]) {
    const send = () => request.post(cluster.first.api + projectBase + route, { headers: owner, data });
    const result = await behindLock(cluster, send, tx => tx.codexProject.update({
      where: { id: projectId }, data: { userId: 'peer-user' },
    }));
    expect(result.status()).toBe(404);
    expect(await result.json()).toMatchObject({ error: 'project_not_found' });
    expect(await cluster.disk()).toBe(initial);
    await cluster.db.codexProject.update({ where: { id: projectId }, data: { userId: 'code-user' } });
  }
});

test('two concurrent calls claim an old run only once after the project changes owner', async ({ cluster }) => {
  const { db } = cluster;
  const restore = load('./tests/http-test-utils').mockResolvedModule(load.resolve('./src/config/database'), db);
  const { processCodexRunJob } = load('./src/services/codex/run-processor');
  restore();
  const runId = 'old-queue';
  await db.codexRun.create({ data: { id: runId, projectId, userId: 'code-user', mode: 'plan', status: 'queued' } });
  await db.codexProject.update({ where: { id: projectId }, data: { userId: 'peer-user' } });
  const calls = [], statuses = [];
  const consume = () => processCodexRunJob({
    runId, prisma: db, env: { NODE_ENV: 'test' },
    eventStore: { async appendEvent(_id, name, data) { if (name === 'run_status') statuses.push(data.status); } },
    triggers: { async publish() { calls.push('trigger'); } },
    runAgentLoop: async () => { calls.push('loop'); return { status: 'done' }; },
    runner: { async exec() { calls.push('exec'); throw Error('unexpected'); } },
  });
  const results = await Promise.all([consume(), consume()]);
  expect(results.filter(out => out.skipped)).toHaveLength(1);
  expect((await db.codexRun.findUnique({ where: { id: runId } })).status).toBe('error');
  expect(statuses).toEqual(['error']);
  expect(calls).toEqual([]);
  expect(await cluster.disk()).toBe(initial);
});

test('ownership change after replacement review discards the whole plan without writes', async ({ page, cluster }) => {
  const { first, peer, disk, db } = cluster;
  const second = path.join(first.root, 'tarifa.ts');
  const extra = 'export const precio = 27;\n';
  await writeFile(second, extra);
  await page.setViewportSize({ width: 1366, height: 900 });
  const ui = await setup(page, { editorApi: first.api, projectLookup: true });
  await openFile(page);
  await replaceEditor(page, initial + '// Local');
  const ide = page.getByTestId('agentes-coding-ide');
  await ide.getByRole('button', { name: 'Abrir archivo por nombre' }).click();
  await page.getByTestId('coding-search-trigger').click();
  const search = page.getByTestId('coding-search');
  await search.getByRole('combobox').fill('precio');
  await search.getByRole('combobox').press('Enter');
  await expect(search.getByTestId('code-result')).toHaveCount(3);
  await search.getByTestId('replace-open').click();
  const modal = page.getByTestId('coding-replace');
  await modal.getByRole('textbox').fill('tarifa');
  await modal.getByRole('button', { name: 'Marcar todo' }).click();
  const check = modal.getByTestId('replace-check');
  await check.click();
  await expect(modal.getByTestId('replace-preview')).toHaveCount(2);
  await expect(modal.getByTestId('replace-after')).toHaveCount(3);
  await db.codexProject.update({ where: { id: projectId }, data: { userId: 'peer-user' } });
  await check.click();
  await expect(modal.getByRole('alert')).toContainText('No pude leer todas las versiones');
  await expect(ide.getByTestId('replace-staged')).toHaveCount(0);
  await expect(ide.getByTestId('pinned-file')).toHaveCount(0);
  expect(first.events).toContainEqual({ method: 'GET', path: '/api' + projectBase + '/file', status: 404 });
  expect([...first.events, ...peer.events].filter(e => e.method === 'PUT')).toEqual([]);
  expect(await disk()).toBe(initial);
  expect(await readFile(second, 'utf8')).toBe(extra);
  expect(await db.codexRun.count()).toBe(0);
  expect(ui.errors).toEqual([]);
});
