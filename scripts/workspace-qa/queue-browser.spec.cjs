'use strict';

// Run the built /agentes UI against the isolated editor, task runner and SQL history.
// All authentication and surrounding account APIs are local test fixtures.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { prompt, seedPdf, assertMarked } = require('./pdf-source.cjs');
const { startQueuedEditor, taskPrompt, controlKey, queueKey: key } = require('./queued-launch-server.cjs');

const user = { id: 'owner', name: 'QA', email: 'owner@example.test', plan: 'PRO', isAdmin: false };
const editorModel = { id: 'launch', name: 'deepseek-v4-flash', displayName: 'DeepSeek V4 Flash', provider: 'DeepSeek', type: 'TEXT', isActive: true };
const taskModel = { ...editorModel, name: 'gpt-4o', displayName: 'GPT-4o', provider: 'OpenAI' };
const chatId = 'chat-1';
const storage = 'sira:chat-composer-queue:v1:' + user.id;
const receiptPath = '/api/chats/chat-1/document-edit/receipt';
const entries = page => page.evaluate(name => JSON.parse(localStorage.getItem(name) || '[]'), storage);
test.use({ locale: 'es-PE', serviceWorkers: 'block', viewport: { width: 1366, height: 900 } });

// Let Chromium send the POST to a real socket. A pending Playwright route
// can otherwise fall through to Next's default proxy as the tab closes.
// This endpoint has no retries and never forwards session headers. It keeps
// the response entirely unwritten, even after the upstream SQL commit.
async function holdAcknowledgement(t, log, ask) {
  const gate = createServer(async (req, res) => {
    try {
      expect(req.socket.remoteAddress).toBe('127.0.0.1');
      expect(req.method).toBe('POST');
      expect(req.url).toBe(log.endpoint);
      expect(++log.requests).toBe(1);
      res.once('close', () => {
        if (res.headersSent || !log.result) log.errors.push('Request closed before the commit or after receiving bytes');
        log.disconnects++;
      });
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      expect(body).toEqual(log.body);
      log.result = await ask(log.task ? 'task' : 'edit', body);
    } catch (error) {
      log.errors.push(error.message);
      res.destroy();
    }
  });
  gate.listen(0, '127.0.0.1');
  await once(gate, 'listening');
  t.after(async () => {
    gate.closeAllConnections();
    await new Promise(resolve => gate.close(resolve));
  });
  return 'http://127.0.0.1:' + gate.address().port + log.endpoint;
}

async function open(page, sending, log, ask, origin, original) {
  const model = log.task ? taskModel : editorModel;
  const item = { ownerId: user.id, chatId, idempotencyKey: key, createdAt: '2026-10-24T16:01:00.000Z',
    ...(log.task
      ? { id: 'queued-task', msg: taskPrompt, choices: { workMode: true }, files: [] }
      : { id: 'queued-pdf', msg: prompt, files: [{
        id: 'pdf-owner', name: 'ventas.pdf', originalName: 'ventas.pdf', type: 'application/pdf',
        mimeType: 'application/pdf', size: original.length, processingStage: 'ready',
      }] }),
  };
  page.on('pageerror', error => log.errors.push(error.message));
  await page.addInitScript(({ storage, item, sending, model }) => {
    if (window !== window.top) return;
    localStorage.setItem('auth-token', 'local-queue-user');
    localStorage.setItem('currentChatId', item.chatId);
    localStorage.setItem('selectedModel', model);
    localStorage.setItem('theme', 'light');
    if (!sending || localStorage.getItem(storage)) return;
    // A v1 item, before any tab owns it.
    localStorage.setItem(storage, JSON.stringify([item]));
    const native = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const request = input instanceof Request ? input : null;
      const url = new URL(request?.url || String(input), location.href);
      if ((init?.method || request?.method) === 'POST' && ['/api/ai/document-edit', '/api/agent/task'].includes(url.pathname)) {
        // Capture synchronously before handing the request to Chromium.
        window.__launchBeforePost = JSON.parse(localStorage.getItem(storage) || '[]');
      }
      return native(input, init);
    };
  }, { storage, sending, model: model.name, item });

  const stamp = new Date().toISOString();
  const chat = { id: chatId, userId: user.id, model: model.name, title: 'Ventas', createdAt: stamp, updatedAt: stamp, messages: [] };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const verb = req.method();
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    if (url.origin === origin && path === '/uploads/owner/ventas.pdf' && verb === 'GET') {
      return route.fulfill({ contentType: 'application/pdf', body: original });
    }
    if (url.origin === origin && !/^\/(?:api|uploads)\//.test(path) && ['GET', 'HEAD'].includes(verb)) return route.continue();
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (!['127.0.0.1', 'localhost', 'siragpt.com'].includes(url.hostname) || !path.startsWith('/api/')) {
      log.errors.push('unexpected destination');
      return route.abort('blockedbyclient');
    }
    try {
      if (path === log.endpoint && verb === 'POST') {
        const body = req.postDataJSON();
        log.posts.push({ key: body.idempotencyKey, chat: body.chatId });
        if (!sending || log.posts.length !== 1) return json({ error: 'duplicate' }, 409);
        const stored = await page.evaluate(() => window.__launchBeforePost);
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({ ownerId: user.id, chatId, idempotencyKey: key, dispatching: true });
        log.launch = stored[0].launch;
        expect(body).toMatchObject({ chatId, idempotencyKey: key });
        if (log.task) {
          expect(log.launch).toEqual({ kind: 'task', chatId, requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            keyHash: createHash('sha256').update(JSON.stringify(key)).digest('hex') });
          expect(body).toMatchObject({ goal: taskPrompt, displayGoal: taskPrompt, files: [], model: model.name });
        } else {
          expect(log.launch).toEqual({ kind: 'document-edit', chatId, streamId: body.streamId });
          expect(body).toMatchObject({ fileIds: ['pdf-owner'], prompt });
        }
        log.body = body;
        return route.continue({ url: log.gate, headers: { 'content-type': 'application/json' } });
      }
      if (verb === 'GET' && path === '/api/agent/task-launch') {
        expect(sending).toBe(false);
        const lookup = Object.fromEntries(url.searchParams);
        expect(lookup).toEqual(log.launch);
        expect(url.searchParams.size).toBe(4);
        const receipt = await ask('launch', lookup);
        expect(receipt.json).toMatchObject({ ok: true, taskId: log.result.taskId });
        log.receipts++;
        log.reads.push({ op: 'launch', sending, status: receipt.status });
        return json(receipt.json, receipt.status);
      }
      if (verb === 'GET' && /^\/api\/agent\/task\/[^/]+\/events$/.test(path)) {
        expect(sending).toBe(false);
        expect(path).toBe('/api/agent/task/' + log.result.taskId + '/events');
        expect(url.search).toBe('?after=0');
        const events = await ask('events', log.result.taskId);
        expect(events.json).toMatchObject({ taskId: log.result.taskId, chatId, status: 'completed',
          streamState: { done: true, stoppedReason: 'finalized', finalText: expect.stringContaining('Ejemplo 2') } });
        log.reads.push({ op: 'events', sending, status: events.status });
        return json(events.json, events.status);
      }
      const op = new Map([
        ['/api/chats/chat-1', 'history'], ['/api/chats/chat-1/pending-stream', 'pending'], [receiptPath, 'receipt'],
      ]).get(path);
      if (op && verb === 'GET') {
        const lookup = req.headers()['idempotency-key'];
        if (op === 'receipt') expect(lookup).toBe(key);
        // A lagging history replica has only the other task with the
        // identical question. Its entire response comes from an earlier GET.
        const response = log.task && !sending && op === 'history' && log.receipts < 2
          ? log.earlierHistory : await ask(op, lookup);
        log.reads.push({ op, sending, status: response.status });
        if (op === 'receipt') {
          expect(sending).toBe(false);
          expect(response.json).toMatchObject({ replayed: true, ok: true, assistantMessageId: log.result.assistantMessageId,
            userMessageId: log.result.userMessageId, streamId: log.launch.streamId });
          // A failed *read* must leave the pointer and draft available.
          if (++log.receipts === 1) return route.abort('connectionreset');
        }
        return json(response.json, response.status);
      }
      if (verb === 'GET' && path === '/api/files/pdf-owner') return route.fulfill({ contentType: 'application/pdf', body: original });
      if (verb === 'GET' && path === log.result?.files?.[0].downloadUrl.split('?')[0]) {
        const bytes = await ask('download', path + url.search);
        log.downloads += 1;
        return route.fulfill({ contentType: 'application/pdf', body: Buffer.from(bytes, 'base64') });
      }
      if (path === '/api/auth/me') return json({ user });
      if (path === '/api/ai/models') return json({ models: [model] });
      if (path.startsWith('/api/health')) return verb === 'HEAD' ? route.fulfill({ status: 204 }) : json({ status: 'healthy' });
      if (path === '/api/users/me/notifications') return json({ items: [], unreadCount: 0 });
      if (path === '/api/cowork/approvals') return json({ approvals: [] });
      if (path === '/api/payments/subscription') return json({ plan: 'PRO', status: 'active', apiUsage: 0, monthlyLimit: 100000 });
      if (path === '/api/chats' && verb === 'GET') return json({ chats: [chat], pagination: { page: 1, total: 1, pages: 1 } });
      if (path === '/api/ai/intent/semantic') return json({ ok: true, intent: 'text', confidence: 1 });
      if (!['GET', 'HEAD'].includes(verb) && /^\/api\/(?:agent|ai|doc|docs|files|chats|messages|generate)(?:\/|$)/.test(path)) {
        log.errors.push(verb + ' ' + path);
        return json({ ok: false }, 409);
      }
      return json({});
    } catch (error) {
      if (page.isClosed() && /closed/i.test(error.message)) return;
      log.errors.push(error.message);
      return route.abort('failed').catch(() => {});
    }
  });
  await page.goto('/agentes?id=' + chatId, { waitUntil: 'domcontentloaded' });
  const input = page.locator('[data-testid="chat-composer-surface"]:visible').last().locator('textarea');
  await expect(input).toBeVisible({ timeout: 35_000 });
  return input;
}

async function exerciseQueue({ page, context, baseURL }, info, task) {
  test.setTimeout(145_000);
  const tasks = [];
  const t = { after: action => tasks.unshift(action), diagnostic: description => info.annotations.push({ type: 'local', description }) };
  const log = { task, errors: [], posts: [], reads: [], receipts: 0, downloads: 0, requests: 0, disconnects: 0,
    endpoint: task ? '/api/agent/task' : '/api/ai/document-edit' };
  const model = task ? taskModel : editorModel;
  let second;
  try {
    const origin = new URL(baseURL);
    expect(origin.hostname).toBe('127.0.0.1');
    const pg = await postgres(t);
    const { sql, pgSocket } = await pg(t, 'agent_shared');
    await seedConversation(sql);
    await sql.query('UPDATE chats SET title = $1, model = $2 WHERE id = $3', ['Ventas', model.name, chatId]);
    const { file, original } = task ? {} : await seedPdf(sql, pgSocket);
    const ask = await startQueuedEditor(t, pgSocket);
    log.gate = await holdAcknowledgement(t, log, ask);
    const rows = async () => (await sql.query('SELECT id, role, content, metadata, xmin::text FROM messages ORDER BY timestamp, role')).rows;
    if (task) {
      // An intentional independent prior operation, before opening Chromium.
      // Both saved questions look identical. Only their launch keys differ.
      log.earlier = await ask('task', { chatId, goal: taskPrompt, displayGoal: taskPrompt, files: [], permission: 'default',
        idempotencyKey: controlKey, model: model.name });
      log.earlierHistory = await ask('history');
      expect(log.earlierHistory.status).toBe(200);
      expect(log.earlierHistory.json.chat.messages.map(row => row.role)).toEqual(['USER', 'ASSISTANT']);
      expect(log.earlierHistory.json.chat.messages[1].id).toBe(log.earlier.messageId);
    }
    await open(page, true, log, ask, origin.origin, original);
    await expect.poll(() => Boolean(log.result || log.errors.length), { timeout: 40_000 }).toBe(true);
    expect(log.errors).toEqual([]);
    const before = await rows();
    if (task) {
      expect(before.map(row => row.role)).toEqual(['USER', 'ASSISTANT', 'USER', 'ASSISTANT']);
      expect(before.map(row => row.metadata.taskId)).toEqual([log.earlier.taskId, log.earlier.taskId, log.result.taskId, log.result.taskId]);
      expect([before[0].content, before[2].content]).toEqual([taskPrompt, taskPrompt]);
      expect([before[1].id, before[3].id]).toEqual([log.earlier.messageId, log.result.messageId]);
      expect(log.result.taskId).not.toBe(log.earlier.taskId);
      expect(before.every(row => row.metadata.idempotencyKey === undefined)).toBe(true);
    } else {
      expect(before.map(row => row.role)).toEqual(['USER', 'ASSISTANT']);
      expect(before.map(row => row.id)).toEqual([log.result.userMessageId, log.result.assistantMessageId]);
      expect(before[1].metadata.documentResult.ok).toBe(true);
    }
    const counters = await ask('stats');
    expect(counters).toMatchObject({ tasks: task ? 2 : 0, engine: task ? 0 : 1, generations: 0, unexpected: [] });
    expect(log.receipts).toBe(0);
    expect((await entries(page))[0].launch).toEqual(log.launch);
    expect(log.disconnects).toBe(0);
    await page.close();
    await expect.poll(() => log.disconnects).toBe(1);

    second = await context.newPage();
    const editor = await open(second, false, log, ask, origin.origin, original);
    const check = second.getByRole('button', { name: 'Comprobar entrega', exact: true });
    await expect(check).toBeEnabled({ timeout: 25_000 });
    const draft = 'Siguiente consulta todavía en borrador.';
    await editor.fill(draft);
    const replies = second.locator('article.msg--assistant');
    if (task) {
      await expect(replies).toHaveCount(1);
      await expect(replies).toContainText('Ejemplo 1 de la guía.');
    }
    expect((await entries(second))[0]).toMatchObject({ paused: true, dispatching: true, launch: log.launch });
    expect(log.receipts).toBe(0);
    const offset = log.reads.length;
    await check.click();
    await expect(second.getByText(/Aún no hay una entrega verificable/)).toBeVisible();
    expect(log.receipts).toBe(1);
    expect(log.errors).toEqual([]);
    expect(await entries(second)).toEqual([expect.objectContaining({ paused: true, launch: log.launch })]);
    await expect(editor).toHaveValue(draft);
    if (task) {
      await expect(replies).toHaveCount(1);
      await expect(replies).not.toContainText('Ejemplo 2');
    }
    await check.click();
    await expect(second.getByTestId('queue-unconfirmed')).toHaveCount(0);
    expect(await entries(second)).toHaveLength(0);
    await expect(editor).toHaveValue(draft);
    await expect(replies).toHaveCount(task ? 2 : 1);
    const questions = second.locator('article.msg--user');
    await expect(questions).toHaveCount(task ? 2 : 1);
    if (task) {
      await expect(questions).toContainText([taskPrompt, taskPrompt]);
      await expect(replies).toContainText(['Ejemplo 1 de la guía.', 'Ejemplo 2 de la guía.']);
    } else {
      await expect(questions).toContainText(prompt);
      await expect(replies).toContainText(log.result.files[0].filename);
      const downloads = log.downloads;
      const event = second.waitForEvent('download');
      await replies.getByRole('button', { name: /Descargar documento/ }).click();
      const pdf = await event;
      expect(pdf.suggestedFilename()).toBe(log.result.files[0].filename);
      expect(log.downloads).toBe(downloads + 1);
      await assertMarked(fs.readFileSync(await pdf.path()));
      expect(fs.readFileSync(file)).toEqual(original);
      expect(counters).toMatchObject({ usage: 1, quota: 1 });
    }
    expect(log.posts).toEqual([{ key, chat: chatId }]);
    expect(log.requests).toBe(1);
    expect(log.disconnects).toBe(1);
    expect(log.receipts).toBe(2);
    const lookups = task ? ['launch', 'events', 'history', 'launch', 'events', 'history'] : ['receipt', 'receipt', 'history'];
    expect(log.reads.slice(offset).filter(r => r.op !== 'pending')).toEqual(lookups.map(op => ({
      op, status: 200, sending: false,
    })));
    expect(await rows()).toEqual(before);
    expect(await ask('stats')).toEqual(counters);
    expect(log.errors).toEqual([]);
    await second.screenshot({ path: info.outputPath(task ? 'recovered-task.png' : 'recovered-pdf.png'), animations: 'disabled' });
    t.diagnostic(task ? 'Prior task excluded by identity, one browser POST and two read-only checks.' :
      'One POST, two GET receipt checks, one history reconciliation and one saved PDF.');
  } finally {
    if (!page.isClosed()) await page.close();
    await second?.close();
    for (const action of tasks) await action();
  }
}

test('another tab confirms only the intended agent task when two questions are identical', async ({ page, context, baseURL }, info) => {
  await exerciseQueue({ page, context, baseURL }, info, true);
});

test('another tab confirms a real PDF edit solely by GET after loss of its first ACK', async ({ page, context, baseURL }, info) => {
  await exerciseQueue({ page, context, baseURL }, info, false);
});
