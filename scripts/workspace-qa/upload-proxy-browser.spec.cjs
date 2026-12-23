'use strict';

// Use the actual compiled Next rewrite. No Playwright fetch/fulfill shim
// forwards file data or simulates the result of any upload. Bind the private
// target before Chromium is opened and stop if the checkout redirects elsewhere.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { postgres, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { createUploadApp } = require('./upload-receipt-http.cjs');
const { fixture } = require('../../e2e/helpers/workspace-app.ts');

test.use({ locale: 'es-PE', serviceWorkers: 'block' });
const MiB = 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');

function audio(name, size, value) {
  const buffer = Buffer.alloc(size, value);
  buffer.write('ID3\x04');
  buffer.write('Última muestra ' + name, size - 64);
  return { name, mimeType: 'audio/mpeg', buffer };
}

test('compiled Next rewrite delivers both multipart and split uploads to the file route byte for byte', async ({ page, baseURL }, info) => {
  test.setTimeout(270_000);
  const root = process.cwd();
  const manifest = JSON.parse(await fs.readFile(path.join(root, '.next/routes-manifest.json'), 'utf8'));
  const target = manifest.rewrites.afterFiles.find(rule => rule.source === '/api/:path*');
  if (target?.destination !== 'http://127.0.0.1:5050/api/:path*') throw Error('Requires the unconfigured loopback QA build');
  const origin = new URL(baseURL).origin;
  const tasks = [];
  const t = { after: action => tasks.unshift(action), diagnostic: description => info.annotations.push({ type: 'local', description }) };
  try {
    const open = await postgres(t);
    const { db, sql } = await open(t, 'proxy_browser');
    await seedConversation(sql);
    await sql.query('ALTER TABLE files ALTER COLUMN "createdAt" SET DEFAULT now()');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-proxy-browser-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const owner = 'owner', marker = randomUUID();
    const subject = createUploadApp({ db, owner, sessionId: 'session', dir, chunked: true });
    const app = load('express')();
    const dispatches = [], lookups = [];
    let lost = 0;
    app.use((req, res, next) => {
      if (req.get('x-qa-transport') !== marker) return res.sendStatus(404);
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Credentials', 'true');
      if (req.method === 'GET') lookups.push(req.originalUrl);
      if (req.method === 'PUT' && req.query.part === '0' && !lost) {
        const send = res.json.bind(res);
        res.json = body => {
          if (body?.part !== 0 || body?.chunkComplete !== false) return send(body);
          lost++;
          return res.destroy();
        };
      }
      if (req.method !== 'GET') {
        const row = { verb: req.method, path: req.path, url: req.originalUrl, length: Number(req.get('content-length')), status: null };
        dispatches.push(row);
        res.on('finish', () => { row.status = res.statusCode; });
      }
      next();
    });
    app.use(subject.app);
    const server = app.listen(5050, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const shell = await fixture(page, 'PRO', owner, [{ id: 'chat-1', title: 'Grabaciones' }]);
    const chat = page.locator('[data-chat-row-id="chat-1"]:visible').first();
    await chat.click();
    await expect(chat).toHaveAttribute('data-active', 'true');
    const oversized = [];
    await page.route(/\/api\/files\/(?:upload(?:\/[^?]*)?|processing-status)(?:\?.*)?$/, async route => {
      const req = route.request(), url = new URL(req.url());
      const headers = req.headers();
      const length = Number(headers['content-length'] || req.postDataBuffer()?.byteLength || 0);
      // Refuse to send a known unsafe request. Older clients exceed the
      // actual clone ceiling and would wait on a truncated body indefinitely.
      if (length > 10 * MiB) {
        oversized.push([req.method(), length]);
        return route.abort('failed');
      }
      const forward = { 'x-qa-transport': marker };
      for (const h of ['content-type', 'idempotency-key']) if (headers[h]) forward[h] = headers[h];
      return route.continue({ url: origin + url.pathname + url.search, headers: forward });
    });
    const entries = [
      audio('Norte.mp3', 6 * MiB, 1),
      audio('Sur.mp3', 5 * MiB, 2),
      audio('Centro.mp3', 16 * MiB + 713, 3),
    ];
    const rail = page.locator('.composer-attachment-rail');
    await shell.editor.fill('Comparar las grabaciones');
    await page.getByRole('button', { name: 'Adjuntar archivos y herramientas', exact: true }).click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
      page.getByRole('menuitem', { name: /Subir documento/ }).click()]);
    // Supply local files like a real picker. Transporting 27 MiB as
    // inline base64 through CDP can time out before any HTTP call.
    const sources = await Promise.all(entries.map(async item => {
      const file = path.join(dir, item.name);
      await fs.writeFile(file, item.buffer);
      return file;
    }));
    await chooser.setFiles(sources, { timeout: 35_000 });
    await expect(rail.getByTestId('media-attachment-status')).toHaveCount(entries.length);
    const rows = async () => (await sql.query('SELECT id, "userId", "originalName", path, size FROM files')).rows;
    await expect.poll(async () => oversized.length > 0 || (await rows()).length === 3, { timeout: 45_000 }).toBe(true);
    expect(oversized).toEqual([]);
    await expect.poll(() => dispatches.filter(row => row.status !== null).length, { timeout: 15_000 }).toBe(7);
    expect(dispatches.every(row => row.length <= 10 * MiB && row.status >= 200 && row.status < 300)).toBe(true);
    const posts = dispatches.filter(row => row.verb === 'POST');
    expect(posts.filter(row => row.path === '/api/files/upload')).toHaveLength(2);
    expect(posts.filter(row => row.path.endsWith('/init'))).toHaveLength(1);
    expect(posts.filter(row => row.path.endsWith('/complete'))).toHaveLength(1);
    const parts = dispatches.filter(row => row.verb === 'PUT').map(row => row.length).sort((a, b) => a - b);
    expect(parts).toEqual([713, 8 * MiB, 8 * MiB]);
    const stored = await rows();
    expect(stored).toHaveLength(3);
    for (const entry of entries) {
      const row = stored.find(item => item.originalName === entry.name);
      expect(row).toMatchObject({ userId: owner, size: entry.buffer.length });
      expect(hash(await fs.readFile(row.path))).toBe(hash(entry.buffer));
      expect(subject.enqueued.filter(job => job.fileId === row.id && job.userId === owner)).toHaveLength(1);
    }
    expect(subject.enqueued).toHaveLength(3);
    await expect(rail.getByTestId('media-attachment-status').filter({ hasText: /fallida|Reintentar|confirmar|Subiendo/ })).toHaveCount(0);
    await expect(shell.editor).toHaveValue('Comparar las grabaciones');
    expect(shell.uploads).toEqual([]);
    expect(shell.sent('/ai/generate')).toEqual([]);
    expect(shell.errors).toEqual([]);
    t.diagnostic('3 files through Next, 2 multipart bodies, 3 PUTs, 1 init and 1 complete. PostgreSQL and SHA-256 verified.');
    for (const changed of [true, false]) await test.step(changed
      ? 'do not mix files sharing the same legacy receipt key'
      : 'retain old indices and resume through a lost sub-part ACK', async () => {
      // Simulate a previous browser version that had already uploaded the
      // final 1 MiB but used a 16 MiB index for the beginning. The original
      // session and final bytes are prepared via the same Next rewrite.
      const entry = audio(changed ? 'Mismo nombre.mp3' : 'Anterior.mp3', 17 * MiB, 4);
      const storedBefore = (await rows()).length;
      // The negative control is identical except one byte in a previously
      // received range. Name, length, timestamp and container header match.
      const previous = Buffer.from(entry.buffer);
      if (changed) previous[16 * MiB + 16384] ^= 1;
      const oldPath = path.join(dir, entry.name);
      await fs.writeFile(oldPath, entry.buffer);
      const stamp = new Date(1700000000000);
      await fs.utimes(oldPath, stamp, stamp);
      const api = origin + '/api/files/upload/chunked/';
      const headers = { 'x-qa-transport': marker };
      const init = await page.request.post(api + 'init', {
        headers, maxRedirects: 0, maxRetries: 0,
        data: { name: entry.name, mimeType: entry.mimeType, size: entry.buffer.length, chunkSize: 16 * MiB },
      });
      expect(init.status()).toBe(201);
      const { uploadId, totalChunks, chunkSize } = await init.json();
      expect({ totalChunks, chunkSize }).toEqual({ totalChunks: 2, chunkSize: 16 * MiB });
      const tail = await page.request.put(api + uploadId + '/1', {
        headers, maxRedirects: 0, maxRetries: 0, data: previous.subarray(chunkSize),
      });
      expect(tail.status()).toBe(200);
      expect((await tail.json()).received).toBe(1);
      const prepared = dispatches.length;
      const key = entry.name + '|' + entry.buffer.length + '|' + stamp.getTime();
      await page.evaluate(({ key, record }) => {
        localStorage.setItem('siragpt:chunked-uploads:v1', JSON.stringify({ [key]: { ...record, savedAt: Date.now() } }));
      }, { key, record: { uploadId, totalChunks, chunkSize, size: entry.buffer.length } });
      await page.getByRole('button', { name: 'Adjuntar archivos y herramientas', exact: true }).click();
      const [pick] = await Promise.all([page.waitForEvent('filechooser'),
        page.getByRole('menuitem', { name: /Subir documento/ }).click()]);
      await pick.setFiles(oldPath, { timeout: 35_000 });
      await expect.poll(async () => oversized.length > 0 || (await rows()).length === storedBefore + 1, { timeout: 40_000 }).toBe(true);
      expect(oversized).toEqual([]);
      const resumed = dispatches.slice(prepared);
      const endpoint = '/api/files/upload/chunked/' + uploadId;
      const stored = (await rows()).find(item => item.originalName === entry.name);
      expect(stored).toMatchObject({ userId: owner, size: entry.buffer.length });
      expect(hash(await fs.readFile(stored.path))).toBe(hash(entry.buffer));
      expect(subject.enqueued.filter(job => job.fileId === stored.id)).toHaveLength(1);
      const probe = endpoint + '?verifyContent=1';
      expect(lookups.filter(url => url.startsWith(endpoint))).toEqual(changed ? [probe] : [probe, endpoint]);
      expect(lost).toBe(changed ? 0 : 1);
      if (changed) {
        expect(resumed.some(row => row.path.startsWith(endpoint))).toBe(false);
        expect(resumed.filter(row => row.verb === 'POST').map(row => row.path.split('/').pop())).toEqual(['init', 'complete']);
        expect(resumed.filter(row => row.verb === 'PUT').map(row => row.length).sort((a, b) => a - b))
          .toEqual([MiB, 8 * MiB, 8 * MiB]);
        const prior = await page.request.get(origin + probe, { headers, maxRedirects: 0, maxRetries: 0 });
        expect(await prior.json()).toMatchObject({
          completed: false, received: [1], contentProof: { version: 1, ranges: [
            { offset: chunkSize, length: MiB, sha256: hash(previous.subarray(chunkSize)) },
          ] },
        });
      } else {
        expect(resumed.map(({ verb, url }) => verb + ' ' + url)).toEqual([
          'PUT ' + endpoint + '/0?part=0', 'PUT ' + endpoint + '/0?part=1', 'POST ' + endpoint + '/complete-verified',
        ]);
        expect(resumed.slice(0, 2).map(row => row.length)).toEqual([8 * MiB, 8 * MiB]);
      }
      await expect.poll(() => page.evaluate(key => Object.keys(JSON.parse(
        localStorage.getItem('siragpt:chunked-uploads:v1') || '{}',
      )).filter(item => item === key || item.startsWith('v2:')), key)).toEqual(changed ? [key] : []);
      expect(shell.sent('/ai/generate')).toEqual([]);
      expect(shell.errors).toEqual([]);
      t.diagnostic(changed
        ? 'One-byte mismatch detected. Old upload and receipt intact, only the selected content was attached.'
        : 'One old 16 MiB index, two 8 MiB sub-parts, one interrupted ACK. No second session, repeat PUT or retransmitted tail.');
    });
    await test.step('a missing legacy receipt requires an explicit second copy', async () => {
      const entry = audio('Cierre.mp3', 8 * MiB + 17, 8);
      const local = path.join(dir, entry.name);
      const stamp = new Date(1700000000000);
      await fs.writeFile(local, entry.buffer);
      await fs.utimes(local, stamp, stamp);
      const key = entry.name + '|' + entry.buffer.length + '|' + stamp.getTime();
      const uploadId = randomUUID().replace(/-/g, '');
      await page.evaluate(({ key, record }) => {
        localStorage.setItem('siragpt:chunked-uploads:v1', JSON.stringify({ [key]: { ...record, savedAt: Date.now() } }));
      }, { key, record: { uploadId, totalChunks: 2, chunkSize: 8 * MiB, size: entry.buffer.length } });

      const before = dispatches.length, existing = (await rows()).length;
      await page.getByRole('button', { name: 'Adjuntar archivos y herramientas', exact: true }).click();
      const [pick] = await Promise.all([page.waitForEvent('filechooser'),
        page.getByRole('menuitem', { name: /Subir documento/ }).click()]);
      await pick.setFiles(local, { timeout: 35_000 });
      const review = rail.getByRole('button', { name: 'Revisar entrega Cierre.mp3', exact: true });
      await expect(review).toBeVisible({ timeout: 15_000 });
      expect(lookups.filter(url => url.includes(uploadId))).toEqual(['/api/files/upload/chunked/' + uploadId + '?verifyContent=1']);
      const modal = page.getByRole('alertdialog', { name: 'Entrega sin confirmar' });
      await review.click();
      await expect(modal).toContainText('Cierre.mp3');
      await expect(modal.getByRole('button', { name: 'Volver', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
      await expect(review).toBeVisible();
      await expect(shell.editor).toHaveValue('Comparar las grabaciones');
      expect(dispatches).toHaveLength(before);
      expect(await rows()).toHaveLength(existing);

      await review.click();
      await modal.getByRole('button', { name: 'Subir otra copia', exact: true }).click();
      await expect.poll(async () => (await rows()).length, { timeout: 30_000 }).toBe(existing + 1);
      const stored = (await rows()).find(item => item.originalName === entry.name);
      expect(stored).toMatchObject({ userId: owner, size: entry.buffer.length });
      expect(hash(await fs.readFile(stored.path))).toBe(hash(entry.buffer));
      expect(subject.enqueued.filter(job => job.fileId === stored.id)).toHaveLength(1);
      const after = dispatches.slice(before);
      expect(after.map(row => row.verb)).toEqual(['POST', 'PUT', 'PUT', 'POST']);
      expect(after.some(row => row.path.includes(uploadId))).toBe(false);
      expect(oversized).toEqual([]);
      await expect(review).toHaveCount(0);
      await expect(shell.editor).toHaveValue('Comparar las grabaciones');
      expect(shell.sent('/ai/generate')).toEqual([]);
      expect(shell.errors).toEqual([]);
      t.diagnostic('One lookup on absent legacy receipt, zero writes on dismissal. One fresh copy after explicit consent.');
    });
  } finally {
    for (const task of tasks) await task();
  }
});
