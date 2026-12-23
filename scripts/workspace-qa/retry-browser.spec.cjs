'use strict';

// Real task requests, chat list, history and pending-state reads over HTTP.
// Session, quota, the unrelated stream cache and model/search responses are
// fixtures. A separate SQL connection checks the runner's message mutations.
const { expect, test } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { postgres, backend, load } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { withRetryApi, attachRetryHistory } = require('./agent-task-retry-http.cjs');
const { withReadRetry } = load('./tests/helpers/agent-retry-runner.cjs');
const { Worker } = load('bullmq');
const seed = { userId: 'owner', chatId: 'chat-1', taskId: 'qa-retry-task', prompt: 'Consulta la guía de ejemplo' };
const { chatId, taskId } = seed;
const path = '/api/agent/task/' + taskId;
const chats = '/api/chats', current = chats + '/' + chatId, pending = current + '/pending-stream';
const summary = chats + '/work/summary';
const finalText = 'La guía identifica la referencia azul.';
test.use({ locale: 'es-PE', serviceWorkers: 'block' });

async function bridge(page, baseURL, replica, loseReceipt) {
  const origin = new URL(baseURL);
  expect(origin.hostname).toBe('127.0.0.1');
  const api = 'http://127.0.0.1:' + replica.server.address().port;
  const user = { id: seed.userId, name: 'QA', email: 'qa@example.test', plan: 'PRO', isAdmin: false };
  const model = { id: 'qa', name: 'qa', displayName: 'Sira', provider: 'QA', type: 'TEXT', isActive: true };
  const log = { requests: [], receipts: [], polls: [], errors: [], history: [], pending: [], work: [],
    hold(key) {
      let release;
      const promise = new Promise(resolve => { release = resolve; });
      const gate = { key, promise, seen: 0 };
      this.gate = gate;
      return { observed: () => gate.seen > 0, release: () => { this.gate = null; release(); } };
    },
  };
  page.on('pageerror', error => log.errors.push(error.name));
  await page.addInitScript(id => {
    localStorage.setItem('auth-token', 'retry-local-test');
    localStorage.setItem('currentChatId', id);
    localStorage.setItem('theme', 'light');
  }, chatId);
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const key = url.pathname;
    const method = req.method();
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    if (url.origin === origin.origin && !key.startsWith('/api/') && ['GET', 'HEAD'].includes(method)) return route.continue();
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (!(['localhost', '127.0.0.1'].includes(url.hostname) || url.origin === 'https://siragpt.com') || !key.startsWith('/api/')) {
      log.errors.push('unexpected destination');
      return route.abort('blockedbyclient');
    }
    if ((key === path + '/retry' && method === 'POST') || (key === path + '/events' && method === 'GET')) {
      // Forward only this method, fixed route, cursor and the actual JSON body.
      // Never forward browser credentials to the fixture.
      const body = method === 'POST' ? req.postData() : undefined;
      if (body) log.requests.push(JSON.parse(body));
      const response = await fetch(api + key + url.search, {
        method, body, redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { 'content-type': 'application/json' },
      });
      const data = await response.json();
      if (body) {
        log.receipts.push(data);
        if (loseReceipt) return route.abort('failed');
      } else log.polls.push({ status: data.status, after: Number(url.searchParams.get('after')), job: data.jobId });
      return json(data, response.status);
    }
    if (key.startsWith('/api/agent/task') || (!['GET', 'HEAD'].includes(method)
        && /^\/api\/(?:agent|chats|messages|generate|ai\/generate|files)(?:\/|$)/.test(key))) {
      log.errors.push(method + ' ' + key);
      return json({ ok: false }, 409);
    }
    if (key === '/api/auth/me') return json({ user });
    if (key === '/api/ai/models') return json({ models: [model] });
    if (key.startsWith('/api/health')) return method === 'HEAD' ? route.fulfill({ status: 204 }) : json({ status: 'healthy' });
    if (key === '/api/users/me/notifications') return json({ items: [], unreadCount: 0 });
    if (key === '/api/cowork/approvals') return json({ approvals: [] });
    if (key === '/api/payments/subscription') return json({ plan: 'PRO', status: 'active', apiUsage: 0, monthlyLimit: 100_000 });
    if (method === 'GET' && [chats, current, pending, summary].includes(key)) {
      const response = await fetch(api + key + url.search, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      const data = await response.json();
      if (!response.ok) log.errors.push(key + ' ' + response.status);
      if (log.gate?.key === key) {
        log.gate.seen++;
        await log.gate.promise;
      }
      if (key === current) log.history.push(data.chat?.messages?.map(message =>
        ({ id: message.id, role: message.role, status: message.metadata?.status })));
      if (key === pending) log.pending.push(data.latestTask?.status);
      if (key === summary) log.work.push({ status: response.status, ids: url.searchParams.get('ids'),
        cache: response.headers.get('cache-control'), data });
      return json(data, response.status);
    }
    return json({ ok: true });
  });
  return log;
}

// Observe the actual Redis-backed retry through the chat summary without
// invoking any retry or completion logic. A finished task must leave the list.
async function checkSummary(page, log, info, queued) {
  const count = log.work.length;
  const toggle = page.getByTestId('chat-work-open').filter({ visible: true }).first();
  await toggle.click();
  const panel = page.getByTestId('chat-work');
  await expect(panel).toBeVisible();
  await expect.poll(() => log.work.length).toBe(count + 1);
  const { data, cache, ids, status } = log.work.at(-1);
  expect(status).toBe(200);
  expect(cache).toBe('private, no-store');
  expect(ids.split(',').sort()).toEqual([chatId, 'other-chat']);
  expect(data).toEqual({ now: expect.any(Number), items: queued ? [
    { chatId, phase: 'queued', kind: 'agent', updatedAt: expect.any(Number) },
  ] : [] });
  if (queued) {
    await expect(panel.locator('li')).toHaveCount(1);
    await expect(panel.locator('li')).toContainText('En cola');
    await page.screenshot({ path: info.outputPath('queued-work-verified.png'), animations: 'disabled' });
  } else {
    await expect(panel.getByText('Sin actividad reciente', { exact: true })).toBeVisible();
  }
  await panel.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(panel).toHaveCount(0);
}

for (const loseReceipt of [false, true]) {
  test('one real queued read checkpoint after ' + (loseReceipt ? 'lost receipt and reload' : 'double click'), async ({ page, baseURL }, info) => {
    test.setTimeout(150_000);
    const cleanup = [];
    const t = { after: fn => cleanup.unshift(fn), diagnostic: text => info.annotations.push({ type: 'local', description: text }) };
    try {
      const pg = await postgres(t);
      const { db, sql } = await pg(t, 'retry_browser');
      await seedConversation(sql);
      await sql.query(readFileSync(join(backend, 'prisma', 'migrations',
        '20260523000000_add_chat_runs_and_pinned', 'migration.sql'), 'utf8'));
      const history = async () => (await sql.query(`
        SELECT m.id, m.role, m."chatId", m.content, m.timestamp, m.metadata, m."deletedAt"
        FROM messages m JOIN chats c ON m."chatId" = c.id
        WHERE c.id = $1 AND c."userId" = $2 ORDER BY m.role, m.id
      `, [chatId, seed.userId])).rows;
      await withRetryApi(t, { seed, db, seedSnapshot: false }, async ({ replicas: [replica], queueName, socket }) => {
        attachRetryHistory(replica, db, seed.userId);
        const client = load('supertest')(replica.server);
        const storeDir = replica.store.getTaskStoreDir();
        await withReadRetry({ ...seed, storeDir, db }, async runner => {
          const q = replica.queue.getAgentTaskQueue();
          const first = await replica.events();
          expect(first.status).toBe('failed');
          expect(first.retry.mode).toBe('resume');
          expect(runner.stats()).toMatchObject({ reads: 1, requests: 2 });
          const before = await history();
          expect(before.map(row => row.role)).toEqual(['USER', 'ASSISTANT']);
          expect(before[0].content).toEqual(seed.prompt);
          expect(before[1].metadata).toMatchObject({ status: 'failed', taskId });
          // The other user's chat cannot appear in the owner’s list, history or retry controls.
          const list = (await client.get(chats).expect(200)).body.chats;
          expect(list.map(row => row.id).sort()).toEqual([chatId, 'other-chat']);
          await client.get(chats + '/peer-chat').expect(404);
          const sibling = await client.get(chats + '/other-chat/pending-stream').expect(200);
          expect(sibling.body).toMatchObject({ activeTasks: [], latestTask: null });
          const initial = await client.get(current).expect(200);
          expect(initial.body.chat.messages.map(row => row.id)).toEqual(before.map(row => row.id));
          const etag = initial.headers.etag;
          expect(etag).toBeTruthy();
          await client.get(current).set('If-None-Match', etag).expect(304);
          const log = await bridge(page, baseURL, replica, loseReceipt);
          const answer = page.locator(`article.msg--assistant[data-message-id="${before[1].id}"]`);
          const busy = answer.getByRole('status', { name: 'Agente trabajando' });
          const check = answer.getByRole('button', { name: 'Consultar estado' });
          await page.goto('/agentes?id=' + chatId, { waitUntil: 'domcontentloaded' });
          await expect(check).toBeVisible({ timeout: 30_000 });
          await expect(answer).not.toContainText(/test model unavailable|model_error|\b503\b/);
          expect(log.requests).toEqual([]);
          expect(log.history[0].at(-1)).toMatchObject({ id: before[1].id, status: 'failed' });
          await check.click();
          const resume = answer.getByRole('button', { name: 'Reanudar tarea' });
          await expect(resume).toBeVisible();
          await resume.dblclick();
          await expect.poll(() => log.receipts.length).toBe(1);
          const expected = { attemptId: first.retry.attemptId, chatId, permission: 'default' };
          expect(log.requests).toEqual([expected]);
          const jobId = 'retry-' + first.retry.attemptId;
          expect(log.receipts[0]).toMatchObject({ ok: true, taskId, jobId, after: first.lastEventSeq });
          await expect.poll(() => log.polls.filter(entry => entry.job === jobId).length).toBeGreaterThan(0);
          if (!loseReceipt) expect(log.polls.find(entry => entry.job === jobId).after).toBe(first.lastEventSeq);
          await expect(busy).toBeVisible();
          expect(await q.count()).toBe(1);
          if (loseReceipt) {
            const polls = log.polls.length;
            await page.reload({ waitUntil: 'domcontentloaded' });
            await expect(busy).toBeVisible({ timeout: 30_000 });
            await expect.poll(() => log.polls.length).toBeGreaterThan(polls);
            expect(log.requests).toEqual([expected]);
            expect(await q.count()).toBe(1);
            await expect.poll(() => log.pending.at(-1)).toBe('queued');
          }

          expect(log.work).toEqual([]);
          await checkSummary(page, log, info, true);
          expect(log.requests).toEqual([expected]);
          expect(await q.count()).toBe(1);
          expect(await history()).toEqual(before);

          // Keep the worker offline until recovery is visible. It runs the
          // native task runner with synthetic language and search providers.
          const launches = [];
          const worker = new Worker(queueName, async job => {
            launches.push(job.id);
            return runner.run(job);
          }, { connection: { path: socket, maxRetriesPerRequest: null }, concurrency: 2 });
          worker.on('error', err => log.errors.push(err.name));
          worker.on('failed', () => log.errors.push('worker failed'));
          try {
            await expect.poll(async () => (await q.getJob(jobId))?.getState(), { timeout: 45_000 }).toBe('completed');
            await expect(answer).toContainText(finalText, { timeout: 20_000 });
            await expect(busy).toHaveCount(0);
            await expect(check).toHaveCount(0);
            await expect(page.locator('article.msg--assistant')).toHaveCount(1);
            await expect(page.locator('article.msg--user')).toHaveCount(1);
            await checkSummary(page, log, info, false);
            const { reads, requests } = runner.stats();
            const rows = await history();
            expect(rows.map(row => row.id)).toEqual(before.map(row => row.id));
            expect(rows.map(row => row.deletedAt)).toEqual([null, null]);
            expect(rows[0]).toEqual(before[0]);
            expect(rows[1].metadata).toMatchObject({ status: 'completed', taskId });
            expect(rows.map(row => row.role)).toEqual(['USER', 'ASSISTANT']);
            expect(rows[1].content).toContain(finalText);
            expect({ reads, requests }).toEqual({ reads: 1, requests: 3 });
            expect(launches).toEqual([jobId]);
            expect(await q.getCompletedCount()).toBe(1);
            expect(await q.count()).toBe(0);
            expect(log.requests).toEqual([expected]);
            expect(log.polls.at(-1)).toMatchObject({ job: jobId, status: 'completed' });
            expect(log.errors).toEqual([]);
            const activity = answer.getByTestId('task-activity');
            const toggle = activity.getByRole('button', { name: /Actividad/ });
            await expect(toggle).toHaveAttribute('aria-expanded', 'false');
            await toggle.click();
            await expect(activity).toContainText('Búsqueda web recuperada del intento anterior');
            await expect(activity).toContainText('Redacción de la respuesta');
            await expect(activity).not.toContainText(/web_search|model_error|finalize|tool_call|fixture|test model/i);
            await page.screenshot({ path: info.outputPath('verified-retry.png') });
            const refreshed = await client.get(current).set('If-None-Match', etag).expect(200);
            expect(refreshed.headers.etag).not.toBe(etag);
            expect(refreshed.body.chat.messages.at(-1).content).toContain(finalText);
            // Saved history reconstructs the same summary without relaunching.
            // A real list response carries the first message as a preview.
            // Exercise both arrival orders at reload without timing sleeps.
            const previousReads = log.history.length;
            const last = loseReceipt ? chats : current;
            const firstResponse = loseReceipt ? current : chats;
            const guard = log.hold(last);
            const waitForGet = key => page.waitForResponse(response =>
              new URL(response.url()).pathname === key && response.request().method() === 'GET' &&
              response.status() === 200, { timeout: 30_000 });
            try {
              await Promise.all([waitForGet(firstResponse), page.reload({ waitUntil: 'domcontentloaded' })]);
              await expect.poll(guard.observed, { timeout: 20_000 }).toBe(true);
              if (loseReceipt) await expect(answer).toContainText(finalText);
            } finally {
              const arrived = guard.observed() ? waitForGet(last) : null;
              guard.release();
              if (arrived) await arrived;
            }
            await expect.poll(() => log.history.length, { timeout: 30_000 }).toBeGreaterThan(previousReads);
            expect(log.history.at(-1).at(-1)).toMatchObject({ id: rows[1].id, status: 'completed' });
            await expect(answer).toContainText(finalText);
            await expect(toggle).toHaveAttribute('aria-expanded', 'false');
            await toggle.press('Enter');
            await expect(activity).toContainText('Búsqueda web recuperada del intento anterior');
            await expect(page.locator('article.msg--assistant')).toHaveCount(1);
            expect(log.requests).toEqual([expected]);
            expect(launches).toEqual([jobId]);
            expect(runner.stats()).toMatchObject({ reads: 1, requests: 3 });
            expect(await history()).toEqual(rows);
            expect(log.errors).toEqual([]);
          } finally { await worker.close(); }
        });
      });
    } finally {
      for (const close of cleanup) await close();
    }
  });
}
