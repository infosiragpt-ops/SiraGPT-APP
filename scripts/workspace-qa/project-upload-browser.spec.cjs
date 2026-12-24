'use strict';

// The compiled project UI talks to real Express upload + attachment routes
// and a private PostgreSQL database. Only auxiliary APIs, authentication,
// document enrichment and transcription are simulated. No remote origins.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { postgres, load } = require('./private-store.cjs');
const { projectRouter, seedProjects } = require('./project-upload-http.cjs');
const { createUploadApp } = require('./upload-receipt-http.cjs');
const { fixture } = require('../../e2e/helpers/workspace-app.ts');
const labels = require('../../messages/es.json').projects;

test.use({ locale: 'es-PE', viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
const MiB = 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');

function loseAcknowledgement(res, body, early) {
  if (early) return res.destroy();
  // After response headers Chromium cannot transparently repeat the
  // request. Drop the rest of the JSON before confirmation.
  res.set('Content-Type', 'application/json');
  res.set('Content-Length', String(Buffer.byteLength(JSON.stringify(body))));
  res.write('{"interrupted":', () => res.destroy());
  return res;
}

function routes(db, dir) {
  const key = load.resolve('./src/services/document-intelligence');
  const original = require.cache[key];
  try {
    require.cache[key] = { id: key, filename: key, loaded: true, exports: { analyzeFile: async () => null } };
    const subject = createUploadApp({ db, owner: 'owner', sessionId: 'session', dir, chunked: true });
    return { ...subject, projects: projectRouter(db) };
  } finally {
    if (original) require.cache[key] = original;
    else delete require.cache[key];
  }
}

async function projects({ page, baseURL }, info, run) {
  const cleanup = [];
  const t = { after: f => cleanup.unshift(f), diagnostic: description => info.annotations.push({ type: 'local', description }) };
  try {
    const open = await postgres(t);
    const { db, sql } = await open(t, 'project_upload_browser');
    await seedProjects(sql);
    const projectsNamed = async name => (await sql.query('SELECT id FROM projects WHERE name = $1', [name])).rows;
    const rows = async () => (await sql.query('SELECT id,"userId","projectId","originalName",size,path FROM files ORDER BY "createdAt",id')).rows;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'project-files-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const folder = path.join(dir, 'fuentes');
    await fs.mkdir(folder);

    const origin = new URL(baseURL).origin, marker = randomUUID();
    const subject = routes(db, dir);
    const express = load('express');
    const app = express();
    const uploads = [], attempts = [], created = [], associations = [], requests = [];
    const state = { actor: 'owner', reused: 0, creationKeys: [] };
    app.use((req, res, next) => {
      if (req.get('x-qa-transport') !== marker) return res.sendStatus(404);
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      req.actor = req.get('x-qa-user');
      const send = res.json.bind(res);
      if (req.path.startsWith('/api/files/upload')) {
        const length = Number(req.get('content-length') || 0);
        uploads.push({ method: req.method, path: req.originalUrl, length, key: req.get('Idempotency-Key') });
        if (req.actor !== 'owner') return res.sendStatus(403);
        if (length > 10 * MiB) return res.sendStatus(413);
        if (state.loseUpload && uploads.length === 1) res.json = body => {
          if (!body.files?.[0]?.success) return send(body);
          state.dropped = body.files[0].id;
          return loseAcknowledgement(res, body, state.early);
        };
        // Let the first file commit, and withhold its reply until another
        // project or account is active. A cancelled socket is also valid.
        if (state.hold && uploads.length === 1) res.json = body => {
          state.hold.seen.resolve(body.files?.[0]?.success);
          state.hold.release.promise.then(() => {
            if (!res.destroyed) send(body);
            state.hold.done.resolve();
          });
          return res;
        };
      } else if (req.method === 'POST') {
        if (req.path === '/api/projects') {
          state.creationKeys.push(req.get('Idempotency-Key'));
          res.json = body => {
            created.push(body.project);
            if (state.loseCreation && body.project?.id && created.length === 1) return res.destroy();
            return send(body);
          };
        } else if (req.path.includes('/files/')) {
          // Express strips the mount prefix from req.path inside res.json.
          const attachment = req.path;
          attempts.push(attachment);
          if (state.reject === attempts.length) return res.status(409).json({ error: 'Rechazo de prueba' });
          res.json = body => {
            if (body.alreadyAttached) state.reused++;
            if (!body.attached || body.alreadyAttached) return send(body);
            associations.push(attachment);
            // The real project router has returned from prisma.file.update.
            if (state.lose === attempts.length) return loseAcknowledgement(res, body, state.early);
            return send(body);
          };
        }
      }
      next();
    });
    app.use('/api/projects', express.json({ limit: '32kb' }), subject.projects);
    app.use(subject.app);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    t.after(() => state.hold?.release.resolve());
    const target = 'http://127.0.0.1:' + server.address().port;
    const shell = await fixture(page, 'PRO', state.actor, []);
    await page.route('**/api/auth/me', route => route.fulfill({ json: { user: {
      id: state.actor, name: 'Prueba local', email: 'ejemplo@example.test', plan: 'PRO',
    } } }));
    await page.route(/\/api\/(?:projects|files\/upload)(?:[/?].*)?$/, async route => {
      const req = route.request(), url = new URL(req.url());
      if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return route.abort();
      if (url.pathname.endsWith('/memory')) return route.fulfill({ json: { memories: [] } });
      if (url.pathname.endsWith('/chats')) return route.fulfill({ json: { chats: [] } });
      requests.push([state.actor, req.method(), url.pathname]);
      const headers = req.headers(), forward = { 'x-qa-transport': marker, 'x-qa-user': state.actor };
      for (const key of ['content-type', 'idempotency-key']) if (headers[key]) forward[key] = headers[key];
      return route.continue({ url: target + url.pathname + url.search, headers: forward });
    });
    const rail = page.getByTestId('project-knowledge-rail');
    const draft = page.getByTestId('project-chat-draft');
    await run({ folder, rows, projectsNamed, created, uploads, attempts, associations, rail, draft, state, requests, subject });
    expect(shell.errors).toEqual([]);
    expect(shell.uploads).toEqual([]);
    expect(shell.sent('/ai/generate')).toEqual([]);
    await info.attach('project-requests.json', { contentType: 'application/json', body: JSON.stringify({
      sizes: uploads.map(x => [x.method, x.length]), committed: associations.length, wire: attempts.length,
      formsSent: requests.filter(r => r[1] === 'POST' && r[2] === '/api/files/upload').length,
      formsReceived: uploads.filter(r => r.method === 'POST' && r.path === '/api/files/upload').length,
      receiptReads: uploads.filter(r => r.path === '/api/files/upload/receipt').length,
      client: requests.filter(row => row[1] === 'POST' && row[2].startsWith('/api/projects/')).length,
      creationClient: requests.filter(row => row[1] === 'POST' && row[2] === '/api/projects').length,
      creationWire: state.creationKeys.length, creationRows: new Set(created.map(p => p?.id)).size,
      alreadyAttached: state.reused,
    }) });
  } finally {
    for (const close of cleanup) await close();
  }
}

test('project creation survives a lost acknowledgement while a second click creates a namesake', async ({ page, baseURL }, info) => {
  await projects({ page, baseURL }, info, async ({ state, rail, created, projectsNamed, requests }) => {
    const name = 'Vientos';
    const create = async () => {
      await page.goto('/projects');
      // Prime the project's HTTP connection before the first POST.
      await expect(page.getByTestId('project-card-a')).toBeVisible();
      await page.getByTestId('projects-new-button').click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('#project-name').fill(name);
      await dialog.getByRole('button', { name: labels.create, exact: true }).click();
    };
    const clientCount = () => requests.filter(r => r[1] === 'POST' && r[2] === '/api/projects').length;
    state.loseCreation = true;
    await create();
    // A fresh socket can leave the outcome uncertain. A reused one may
    // transparently repeat the POST. In both cases count durable rows.
    const error = page.locator('[data-sonner-toast][data-type="error"]').first();
    await expect(rail.or(error)).toBeVisible();
    expect(clientCount()).toBe(1);
    expect([1, 2]).toContain(state.creationKeys.length);
    const first = state.creationKeys[0];
    const stored = await projectsNamed(name);
    expect(stored).toHaveLength(1);
    expect(first).toBeTruthy();
    expect(new Set(state.creationKeys).size).toBe(1);
    expect(created.map(p => p.id)).toEqual(state.creationKeys.map(() => stored[0].id));
    if (state.creationKeys.length === 2) await expect(rail).toBeVisible();
    else await expect(page.locator('#project-name')).toHaveValue(name);
    state.loseCreation = false;
    const before = state.creationKeys.length;
    await create();
    await expect(rail).toBeVisible();
    expect(clientCount()).toBe(2);
    expect(state.creationKeys).toHaveLength(before + 1);
    expect(state.creationKeys[before]).not.toBe(first);
    const after = await projectsNamed(name);
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(stored[0]);
  });
});

test('project creation splits the folder into bounded requests and preserves all bytes', async ({ page, baseURL }, info) => {
  await projects({ page, baseURL }, info, async ({ folder, rows, created, uploads, attempts, associations, rail, subject }) => {
    const files = new Map([['Norte.mp3', 6], ['Sur.mp3', 5], ['Centro.mp3', 9]]);
    const hashes = new Map();
    for (const [name, size] of files) {
      const bytes = Buffer.alloc(size * MiB, size);
      bytes.write('ID3\x04');
      bytes.write('Última muestra ' + name, bytes.length - 64);
      await fs.writeFile(path.join(folder, name), bytes);
      hashes.set(name, hash(bytes));
    }
    await page.goto('/projects');
    await page.getByTestId('projects-new-button').click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#project-name').fill('Vientos');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('project-use-folder').click()]);
    await chooser.setFiles(folder, { timeout: 35_000 });
    await expect(page.getByTestId('project-use-folder')).toContainText('3');
    await dialog.getByRole('button', { name: labels.create, exact: true }).click();
    await expect(rail).toBeVisible({ timeout: 35_000 });
    expect(created).toEqual([expect.objectContaining({ userId: 'owner', name: 'Vientos' })]);
    expect(uploads.filter(u => u.method === 'PUT').map(u => u.length).sort((a, b) => a - b)).toEqual([MiB, 8 * MiB]);
    expect(uploads.every(u => u.length > 0 && u.length <= 10 * MiB)).toBe(true);
    const posts = uploads.filter(u => u.method === 'POST');
    const lengths = posts.filter(u => u.path === '/api/files/upload').map(u => u.length).sort((a, b) => a - b);
    expect(lengths.map(n => Math.floor(n / MiB))).toEqual([5, 6]);
    expect(posts.filter(u => u.path.endsWith('/init'))).toHaveLength(1);
    expect(posts.filter(u => u.path.endsWith('/complete'))).toHaveLength(1);
    expect(uploads).toHaveLength(6);
    const stored = await rows();
    expect(stored).toHaveLength(3);
    expect(attempts).toHaveLength(3);
    expect(subject.enqueued).toHaveLength(3);
    for (const [name, size] of files) {
      const row = stored.find(f => f.originalName === name);
      expect(row).toMatchObject({ userId: 'owner', size: size * MiB });
      expect(hash(await fs.readFile(row.path))).toBe(hashes.get(name));
      expect(associations).toContain('/api/projects/' + created[0].id + '/files/' + row.id);
      expect(row.projectId).toBe(created[0].id);
      await expect(rail.getByText(name, { exact: true })).toBeVisible();
    }
  });
});

async function choose(page, files) {
  const trigger = page.getByRole('button', { name: labels.attachFile, exact: true }).first();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
  await chooser.setFiles(files, { timeout: 35_000 });
}

async function samples(folder, sizes) {
  return Promise.all(sizes.map(async (size, i) => {
    const file = path.join(folder, 'Muestra-' + (i + 1) + '.mp3');
    const bytes = Buffer.alloc(size, i + 1);
    bytes.write('ID3\x04');
    await fs.writeFile(file, bytes);
    return file;
  }));
}

const partial = (count, total) => labels.partialUpload.replace('{count}', count).replace('{total}', total);
const prompt = 'No enviar todavía. Conservar los dos párrafos.\n¿Dónde están las fuentes?';

for (const cut of ['before headers', 'inside JSON']) {
  test('multipart loss ' + cut + ' leaves one file and one task for one selection', async ({ page, baseURL }, info) => {
    await projects({ page, baseURL }, info, async ({ folder, rows, state, uploads, attempts, requests, associations, rail, draft, subject }) => {
      await page.goto('/projects/a');
      await draft.fill(prompt);
      state.loseUpload = true;
      state.early = cut === 'before headers';
      const sources = await samples(folder, [1024]);
      await choose(page, sources);
      await expect(rail.getByText('Muestra-1.mp3', { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(draft).toHaveValue(prompt);
      const writes = uploads.filter(u => u.method === 'POST' && u.path === '/api/files/upload');
      const reads = uploads.filter(u => u.method === 'GET' && u.path === '/api/files/upload/receipt');
      expect(requests.filter(r => r[1] === 'POST' && r[2] === '/api/files/upload')).toHaveLength(1);
      expect([1, 2]).toContain(writes.length);
      expect(reads).toHaveLength(writes.length === 1 ? 1 : 0);
      if (!state.early) expect(writes).toHaveLength(1);
      expect(uploads).toHaveLength(writes.length + reads.length);
      expect(uploads[0].key).toBeTruthy();
      expect(new Set(uploads.map(u => u.key)).size).toBe(1);
      const stored = await rows();
      expect(stored).toEqual([expect.objectContaining({ id: state.dropped, projectId: 'a', userId: 'owner' })]);
      expect(hash(await fs.readFile(stored[0].path))).toBe(hash(await fs.readFile(sources[0])));
      expect(subject.enqueued).toEqual([{ fileId: state.dropped, userId: 'owner' }]);
      expect(attempts).toEqual(['/api/projects/a/files/' + state.dropped]);
      expect(associations).toEqual(attempts);
    });
  });

  test('a lost association ACK ' + cut + ' preserves the draft and never duplicates the binding', async ({ page, baseURL }, info) => {
    await projects({ page, baseURL }, info, async ({ folder, rows, state, uploads, attempts, requests, associations, rail, draft }) => {
      await page.goto('/projects/a');
      await draft.fill(prompt);
      state.lose = 2;
      state.early = cut === 'before headers';
      await choose(page, await samples(folder, [1024, 2048]));
      const unconfirmed = page.getByText(partial(1, 2), { exact: true });
      const confirmed = page.getByText(labels.filesAttached.replace('{count}', 2), { exact: true });
      await expect(unconfirmed.or(confirmed)).toBeVisible();
      // A closed HTTP/1.1 keep-alive socket before headers can produce a
      // transparent browser repeat on a fresh socket. Only accept this when
      // Express confirms the exact same association was already committed.
      if (state.early && state.reused === 1) {
        expect(attempts).toEqual([...associations, associations[1]]);
        await expect(confirmed).toBeVisible();
      } else {
        expect(state.reused).toBe(0);
        expect(attempts).toEqual(associations);
        await expect(unconfirmed).toBeVisible();
      }
      await expect(draft).toHaveValue(prompt);
      const stored = await rows();
      expect(stored).toHaveLength(2);
      for (const file of stored) {
        expect(file).toMatchObject({ projectId: 'a', userId: 'owner' });
        await expect(rail.getByText(file.originalName, { exact: true })).toBeVisible();
      }
      expect(uploads).toHaveLength(1);
      expect(associations).toHaveLength(2);
      expect(new Set(associations).size).toBe(2);
      expect(requests.filter(r => r[1] === 'POST' && r[2].startsWith('/api/projects/')).map(r => r[2])).toEqual(associations);
    });
  });
}

test('a refused text attachment stays editable until the user explicitly saves the revision', async ({ page, baseURL }, info) => {
  await projects({ page, baseURL }, info, async ({ rows, state, uploads, attempts, associations, rail, draft }) => {
    const text = 'Revisión primera\n  párrafo con ñ';
    const edited = text + '\nVersión final.';
    await page.goto('/projects/a');
    await draft.fill(prompt);
    await rail.getByRole('button', { name: labels.attachFile }).click();
    await page.getByRole('menuitem', { name: labels.addTextContent }).click();
    const dialog = page.getByRole('dialog');
    const editor = dialog.getByPlaceholder(labels.addTextPlaceholder);
    const save = dialog.getByRole('button', { name: labels.save, exact: true });
    await editor.fill(text);
    state.reject = 1;
    await save.click();
    await expect(page.getByText(partial(0, 1), { exact: true })).toBeVisible();
    await expect(editor).toHaveValue(text);
    await editor.fill(edited);
    expect([uploads.length, attempts.length, associations.length]).toEqual([1, 1, 0]);
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(rail.getByText('contexto.txt', { exact: true })).toHaveCount(1);
    await expect(draft).toHaveValue(prompt);
    const stored = await rows();
    expect(stored).toHaveLength(2);
    const unlinked = stored.find(row => row.projectId === null);
    const attached = stored.find(row => row.projectId === 'a');
    expect(await fs.readFile(unlinked.path, 'utf8')).toBe(text);
    expect(await fs.readFile(attached.path, 'utf8')).toBe(edited);
    expect([uploads.length, attempts.length, associations.length]).toEqual([2, 2, 1]);
    expect(associations[0]).toBe('/api/projects/a/files/' + attached.id);
  });
});

for (const change of ['project', 'account']) {
  test('leaving the ' + change + ' during upload cannot bind the file or continue the selection', async ({ page, baseURL, context }, info) => {
    await projects({ page, baseURL }, info, async ({ folder, rows, state, uploads, attempts, requests, rail, draft }) => {
      await page.goto('/projects/a');
      await draft.fill(prompt);
      const hold = state.hold = { seen: Promise.withResolvers(), release: Promise.withResolvers(), done: Promise.withResolvers() };
      const cancelled = [];
      page.on('requestfailed', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/files/upload') cancelled.push(request);
      });
      await choose(page, await samples(folder, [6 * MiB, 5 * MiB]));
      expect(await hold.seen.promise).toBe(true);
      if (change === 'project') {
        await page.locator('nav').getByRole('button', { name: labels.title, exact: true }).click();
        await page.getByTestId('project-card-b').getByRole('button', { name: 'Abrir proyecto Laguna' }).click();
        await expect(page).toHaveURL(/\/projects\/b$/);
        await expect(draft).toHaveValue('');
        await draft.fill('Borrador exclusivo de Laguna');
      } else {
        const sibling = await context.newPage();
        await sibling.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<p>Sesión local</p>' }));
        await sibling.goto('/sesion-local');
        state.actor = 'other';
        await sibling.evaluate(() => localStorage.setItem('auth-token', 'synthetic-other'));
        await expect.poll(() => requests).toContainEqual(['other', 'GET', '/api/projects/a']);
        await expect(page.getByText(labels.notFoundTitle)).toBeVisible();
        await sibling.close();
      }
      await expect.poll(() => cancelled.length).toBe(1);
      hold.release.resolve();
      await hold.done.promise;
      if (change === 'project') {
        await expect(draft).toHaveValue('Borrador exclusivo de Laguna');
        await expect(rail.getByText(labels.filesEmpty)).toBeVisible();
      } else {
        await expect(draft).toHaveCount(0);
        await expect(rail).toHaveCount(0);
      }
      expect(uploads).toHaveLength(1);
      expect(attempts).toEqual([]);
      expect(await rows()).toEqual([expect.objectContaining({ userId: 'owner', projectId: null, originalName: 'Muestra-1.mp3' })]);
    });
  });
}
