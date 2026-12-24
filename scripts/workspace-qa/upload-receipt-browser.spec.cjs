'use strict';

// Exercise the compiled composer, a real multipart request, two local HTTP
// producers, Multer, Prisma/PostgreSQL and the shared volume. The shell APIs,
// authentication and transcription dispatch are synthetic. Nothing leaves
// loopback and no decoder, provider or worker receives the fixture.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { postgres, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { createUploadApp } = require('./upload-receipt-http.cjs');
const { fixture } = require('../../e2e/helpers/workspace-app.ts');

test.use({ locale: 'es-PE', serviceWorkers: 'block' });

async function serve(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

for (const timing of ['committed', 'pending']) {
  test('multipart socket lost while ' + timing + ' · a peer reconciles the upload with GET only', async ({ page, baseURL }, info) => {
    const actions = [];
    const t = { after: action => actions.unshift(action), diagnostic: description => info.annotations.push({ type: 'local', description }) };
    const resume = Promise.withResolvers();
    const name = 'Entrevista.mp3';
    const bytes = Buffer.concat([Buffer.from('ID3\x04'), Buffer.alloc(1024)]);
    const chatId = 'chat-1';
    const owner = 'owner';
    const held = timing === 'pending';
    try {
      const open = await postgres(t);
      const { sql, client, db } = await open(t, 'upload_browser');
      const peer = client();
      t.after(() => peer.$disconnect());
      await seedConversation(sql);
      await sql.query('ALTER TABLE files ALTER COLUMN "createdAt" SET DEFAULT now()');
      const rows = async () => (await sql.query('SELECT id, "userId", "originalName", size, path FROM files')).rows;
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-receipt-browser-'));
      t.after(() => fs.rm(dir, { force: true, recursive: true }));
      const options = { owner, sessionId: 'test-session', dir };
      let posts = 0, inserts = 0, dropped = 0, closeSocket, ready;
      const reads = [], requests = [];
      const producer = db.$extends({ query: { file: {
        async create({ args, query }) {
          inserts++;
          if (held && inserts === 1) {
            closeSocket();
            await resume.promise;
          }
          return query(args);
        },
      } } });
      const a = createUploadApp({ ...options, db: producer });
      const b = createUploadApp({ ...options, db: peer });
      const express = load('express');
      const writer = express(), reader = express();
      // The loopback build selects another origin for /api. Like the real
      // reverse proxy, allow precisely this QA shell to read the reply.
      const origin = new URL(baseURL).origin;
      for (const endpoint of [writer, reader]) endpoint.use((_req, res, next) => {
        res.set('Access-Control-Allow-Origin', origin);
        res.set('Access-Control-Allow-Credentials', 'true');
        next();
      });
      writer.use((req, res, next) => {
        if (req.method !== 'POST' || ++posts !== 1) return res.sendStatus(409);
        closeSocket = () => { dropped++; res.destroy(); };
        const send = res.json.bind(res);
        res.json = body => {
          if (body.receiptStatus !== 'ready' || !body.files?.[0]?.success) return send(body);
          ready = body.files[0].id;
          if (!held) closeSocket();
          return res;
        };
        next();
      });
      writer.use(a.app);
      reader.use((req, res, next) => {
        if (req.path.endsWith('/receipt')) {
          const send = res.json.bind(res);
          res.json = body => {
            reads.push([res.statusCode, body.receiptStatus, body.files?.[0]?.id]);
            return send(body);
          };
        }
        next();
      });
      reader.use(b.app);
      const writeOrigin = await serve(t, writer);
      const readOrigin = await serve(t, reader);
      const shell = await fixture(page, 'PRO', owner, [{ id: chatId, title: 'Entrevistas' }]);
      const chat = page.locator('[data-chat-row-id="chat-1"]:visible').first();
      await chat.click();
      await expect(chat).toHaveAttribute('data-active', 'true');
      await page.route(/\/api\/files\/(?:upload(?:\/receipt)?|processing-status)(?:\?.*)?$/, async route => {
        const req = route.request(), url = new URL(req.url());
        const post = req.method() === 'POST';
        const headers = req.headers(), key = headers['idempotency-key'];
        if (!url.pathname.endsWith('/processing-status')) requests.push([req.method(), url.pathname, key, url.searchParams.get('chatId')]);
        // Only forward the content type and receipt key to the test server.
        const forward = { ...(key && { 'idempotency-key': key }), ...(post && { 'content-type': headers['content-type'] }) };
        await route.continue({ url: (post ? writeOrigin : readOrigin) + url.pathname + url.search, headers: forward });
      });
      const draft = 'Extrae los puntos clave';
      await shell.editor.fill(draft);
      await page.getByRole('button', { name: 'Adjuntar archivos y herramientas', exact: true }).click();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
        page.getByRole('menuitem', { name: /Subir documento/ }).click()]);
      await chooser.setFiles({ name, mimeType: 'audio/mpeg', buffer: bytes });
      const rail = page.locator('.composer-attachment-rail');
      const check = rail.getByRole('button', { name: 'Comprobar subida de ' + name });
      await expect.poll(() => reads.length).toBe(1);
      if (held) {
        await expect(check).toBeEnabled();
        expect(reads).toEqual([[202, 'pending', undefined]]);
        expect(await rows()).toEqual([]);
        expect(a.enqueued).toEqual([]);
        resume.resolve();
        await expect.poll(() => ready).toBeTruthy();
        await check.click();
      }
      await expect.poll(() => reads.at(-1)?.[1]).toBe('ready');
      await expect(check).toHaveCount(0);
      await expect(rail.getByRole('listitem', { name: name + ', adjunto 1 de 1' })).toBeVisible();
      await expect(rail.getByTestId('media-attachment-status')).toBeVisible();
      await expect(rail.getByTestId('media-attachment-status')).not.toContainText(/confirmar|fallida|Reintentar/);
      await expect(rail.getByRole('button', { name: /Reintentar/ })).toHaveCount(0);
      await expect(shell.editor).toHaveValue(draft);
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ id: ready, userId: owner, originalName: name, size: bytes.length });
      expect(await fs.readFile(stored[0].path)).toEqual(bytes);
      expect((await fs.readdir(path.join(dir, owner))).filter(file => !file.startsWith('.'))).toHaveLength(1);
      expect([...a.enqueued, ...b.enqueued]).toEqual([{ fileId: ready, userId: owner }]);
      expect({ posts, inserts, dropped }).toEqual({ posts: 1, inserts: 1, dropped: 1 });
      expect(reads).toEqual([...(held ? [[202, 'pending', undefined]] : []), [200, 'ready', ready]]);
      const key = requests[0][2];
      expect(key).toMatch(/^upload-[0-9a-f-]{36}-1$/);
      expect(requests).toEqual([['POST', '/api/files/upload', key, null],
        ...reads.map(() => ['GET', '/api/files/upload/receipt', key, chatId])]);
      expect(shell.uploads).toEqual([]);
      expect(shell.sent('/ai/generate')).toEqual([]);
      expect(shell.sent('/agent/task')).toEqual([]);
      expect(shell.errors).toEqual([]);
      t.diagnostic('1 multipart POST, ' + reads.length + ' receipt GET, 1 row, 1 binary and 1 synthetic dispatch');
    } finally {
      resume.resolve();
      for (const action of actions) await action();
    }
  });
}
