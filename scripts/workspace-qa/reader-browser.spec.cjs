'use strict';

// Chromium uses the built /agentes UI, the reader API and an actual history
// backed by a fresh PostgreSQL cluster. All identities and pages are fictitious.
const { test, expect } = require('@playwright/test');
const { postgres } = require('./private-store.cjs');
const { seedConversation } = require('./agent-trace-tables.cjs');
const { startReader, lookup, prompt, sources, question, answer } = require('./reader-server.cjs');

const model = { id: 'local-model', name: 'deepseek-v4-flash', displayName: 'DeepSeek V4 Flash',
  type: 'TEXT', provider: 'DeepSeek', isActive: true };
const urls = sources.map(page => page.url);
const summary = 'Analizar las 2 fuentes seleccionadas';
const search = { kind: 'search', value: lookup, freshness: 'week', site: 'example.org' };
const chats = [
  { id: 'chat-1', userId: 'owner', title: 'Producción regional' },
  { id: 'other-chat', userId: 'owner', title: 'Otro estudio' },
  { id: 'peer-chat', userId: 'other', title: 'Segunda cuenta' },
];
test.use({ locale: 'es-PE', serviceWorkers: 'block', viewport: { width: 1440, height: 970 } });

async function session(page, origin, { base, events }) {
  let current;
  const failures = [], reader = [], turns = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.addInitScript(name => {
    if (window !== window.top) return;
    const chat = new URL(location.href).searchParams.get('id');
    if (!chat) return;
    localStorage.setItem('currentChatId', chat);
    localStorage.setItem('auth-token', chat === 'peer-chat' ? 'fixture-other' : 'fixture-owner');
    localStorage.setItem('selectedModel', name);
    localStorage.setItem('theme', 'light');
  }, model.name);
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const endpoint = url.pathname;
    const method = req.method();
    const json = data => route.fulfill({ json: data });
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin === origin && ['GET', 'HEAD'].includes(method) && !endpoint.startsWith('/api/')) return route.continue();
    // The browser bundle can use a distinct loopback API port. No API
    // request goes to its configured destination. Answer it here or
    // forward it exclusively to this fixture's ephemeral server.
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !endpoint.startsWith('/api/')) {
      failures.push('unexpected destination ' + url.hostname);
      return route.abort('blockedbyclient');
    }
    const viewer = current.userId;
    const history = method === 'GET' && /^\/api\/chats\/(?:chat-1|other-chat|peer-chat)(?:\/pending-stream)?$/.test(endpoint);
    const post = method === 'POST';
    if (history || (post && ['/api/search/reader', '/api/ai/generate'].includes(endpoint))) {
      if (history && !endpoint.startsWith('/api/chats/' + current.id)) failures.push('unexpected history request');
      if (endpoint === '/api/ai/generate') turns.push(req.postDataJSON());
      if (endpoint === '/api/search/reader') reader.push({ viewer, chat: current.id, ...req.postDataJSON() });
      return route.continue({ url: base + endpoint, headers: {
        'x-reader-fixture': viewer, 'content-type': 'application/json', origin,
      } });
    }
    if (endpoint === '/api/auth/me') return json({ user: {
      id: viewer, name: 'QA', email: viewer + '@example.test', plan: 'PRO', isAdmin: false,
    } });
    if (endpoint === '/api/chats' && method === 'GET') {
      const stamp = new Date().toISOString();
      const rows = chats.filter(row => row.userId === viewer).map(row => ({
        ...row, model: model.name, messages: [], createdAt: stamp, updatedAt: stamp,
      }));
      return json({ chats: rows, pagination: { page: 1, pages: 1, total: rows.length } });
    }
    if (endpoint === '/api/ai/models') return json({ models: [model] });
    if (endpoint === '/api/ai/intent/semantic') return json({ ok: true, intent: 'text', confidence: 1 });
    if (endpoint === '/api/memory/links' && method === 'GET') return json({ links: [], truncated: false });
    if (endpoint === '/api/users/me/notifications') return json({ items: [], unreadCount: 0 });
    if (endpoint === '/api/cowork/approvals') return json({ approvals: [] });
    if (endpoint === '/api/payments/subscription') return json({ plan: 'PRO', status: 'active', apiUsage: 0, monthlyLimit: 100000 });
    if (endpoint.startsWith('/api/health')) return method === 'HEAD' ? route.fulfill({ status: 204 }) : json({ status: 'healthy' });
    if (!['GET', 'HEAD'].includes(method) && /^\/api\/(?:memory|chats|agent|agent-computer|search|ai|messages)(?:\/|$)/.test(endpoint)) {
      failures.push(method + ' ' + endpoint);
      return route.fulfill({ status: 409, json: { ok: false } });
    }
    return json({});
  });

  const editor = page.locator('[data-testid="chat-composer-surface"]:visible').last().locator('textarea');
  async function open(chat) {
    // Change the synthetic login between fresh app loads in the same browser
    // profile. Do not remove snapshots or erase local storage on its behalf.
    await page.goto('about:blank');
    current = chat;
    const before = events.length;
    await page.goto('/agentes?id=' + chat.id, { waitUntil: 'domcontentloaded' });
    await expect.poll(async () => failures.length > 0 || await editor.isVisible(), { timeout: 40_000 }).toBe(true);
    expect(failures).toEqual([]);
    await expect.poll(() => events.slice(before).some(e =>
      e.path === '/api/chats/' + chat.id && e.viewer === chat.userId && e.status === 200)).toBe(true);
  }
  return { editor, open, failures, reader, turns };
}

async function openPanel(page) {
  await page.getByTestId('workspace-search').click();
  const reader = page.getByTestId('workspace-reader');
  const address = reader.getByRole('textbox', { name: 'Busca o pega una dirección web' });
  const hits = reader.locator('.reader-hit');
  const tabs = reader.locator('[data-reader-tab]');
  const article = reader.locator('.reader-page');
  const saved = reader.getByTestId('reader-saved');
  const action = name => reader.getByRole('button', { name, exact: true });
  await expect(address).toBeFocused();
  await expect(address).toHaveValue('');
  await expect(tabs).toHaveCount(0);
  async function find() {
    await address.fill(lookup);
    await reader.getByTestId('reader-filters').click();
    await reader.getByLabel('Sitio y subdominios').fill('EXAMPLE.ORG');
    await reader.getByLabel('Preferir resultados de').selectOption('week');
    await action('Buscar').click();
    await expect(hits).toHaveCount(2);
    await expect(hits).toContainText(sources.map(page => page.title));
    await expect(reader).not.toContainText(/Resultado duplicado|Fuera de ámbito/);
  }
  return { reader, address, tabs, article, hits, saved, action, find };
}

async function localCopy(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('sira-reader');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('sessions');
      const store = tx.objectStore('sessions');
      const keys = store.getAllKeys();
      const rows = store.getAll();
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => {
        db.close();
        resolve(keys.result.map((key, i) => ({ key, data: JSON.parse(rows.result[i].payload) })));
      };
    };
  }));
}

async function saveReading(page) {
  const { reader, address, tabs, article, hits, saved, action, find } = await openPanel(page);
  await find();
  for (const [index, source] of sources.entries()) {
    const hit = hits.nth(index);
    await hit.getByTestId('reader-pin').click();
    await hit.getByTestId('reader-open-tab').click();
    await expect(address).toHaveValue(source.url);
    await expect(article).toContainText(source.fact);
    await expect(article).not.toContainText('PRIVATE_FIXTURE_SCRIPT');
    await expect(tabs.nth(index + 1)).toHaveAttribute('aria-selected', 'true');
    if (!index) await tabs.first().click();
  }
  await expect(tabs).toHaveCount(3);
  await address.fill('Texto local todavía sin consultar');
  await saved.click();
  const confirmation = page.waitForEvent('dialog');
  const click = action('Guardar lectura').click();
  const dialog = await confirmation;
  const notice = dialog.message();
  await dialog.accept();
  await click;
  expect(notice).toMatch(/sin cifrar[\s\S]*3 pestañas/);
  await expect(reader.getByTestId('reader-copy')).toContainText('Copia guardada en este dispositivo.');
  const savedRows = await localCopy(page);
  expect(savedRows).toHaveLength(1);
  expect(savedRows[0].key).toBe(JSON.stringify(['owner', 'chat-1']));
  const copy = savedRows[0].data;
  expect(copy.active).toBe(2);
  expect(copy.tabs.map(tab => tab.entry.request.value)).toEqual([lookup, ...urls]);
  expect(copy.selected.map(row => row.url)).toEqual(urls);
  expect(JSON.stringify(copy)).not.toMatch(/Texto local todavía|PRIVATE_FIXTURE_SCRIPT|fixture-owner|auth-token/);
  return savedRows;
}

async function checkScope(page, ui, snapshot) {
  for (const chat of chats.slice(1)) {
    await ui.open(chat);
    const { reader, saved, action, find } = await openPanel(page);
    await find();
    await expect(reader.getByTestId('reader-selection')).toHaveCount(0);
    await saved.click();
    // Wait for the IndexedDB lookup to settle before checking absence.
    await expect(action('Guardar lectura')).toBeEnabled();
    await expect(action('Retomar lectura')).toHaveCount(0);
    expect(await localCopy(page)).toEqual(snapshot);
  }
}

async function restoreReading(page, info, ui) {
  await ui.open(chats[0]);
  const before = ui.reader.length;
  await ui.editor.fill(prompt);
  await ui.editor.blur();
  const { reader, saved, action, address, tabs, article } = await openPanel(page);
  await saved.click();
  await action('Retomar lectura').click();
  await expect(tabs).toHaveCount(3);
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await expect(address).toHaveValue(urls[1]);
  await expect(reader.getByTestId('reader-age')).toContainText('Copia local');
  await tabs.first().click();
  await expect(address).toHaveValue(lookup);
  await expect(reader.getByTestId('reader-applied')).toContainText('Última semana');
  await expect(reader.getByTestId('reader-applied')).toContainText('example.org');
  for (const [index, source] of sources.entries()) {
    await tabs.nth(index + 1).click();
    await expect(address).toHaveValue(source.url);
    await expect(article).toContainText(source.fact);
    await expect(reader.getByTestId('reader-pin')).toHaveAttribute('aria-pressed', 'true');
  }
  expect(ui.reader).toHaveLength(before);
  await page.screenshot({ path: info.outputPath('restored-reader.png'), animations: 'disabled' });
  await action('Revisar fuentes').click();
  await reader.getByTestId('reader-use-list').click();
  await expect(ui.editor).toHaveValue(question);
  await action('Cerrar navegador').click();
  await expect(ui.editor).toHaveValue(question);
  expect(ui.turns).toHaveLength(0);
}

async function citations(page) {
  const response = page.locator('article.msg--assistant');
  await expect(response).toHaveCount(1);
  await expect(response).toContainText('La diferencia fue de 32 MWh.');
  await expect(response.getByTestId('request-brief-line')).toContainText(summary);
  await expect(response.getByTestId('reader-coverage')).toHaveText('Fuentes leídas · 2 de 2');
  await response.getByRole('button', { name: 'Ver 2 fuentes', exact: true }).click();
  for (const [index, source] of sources.entries()) {
    const link = page.locator('li a[href="' + source.url + '"]');
    await expect(link).toHaveCount(1);
    await expect(link).toBeVisible();
    await expect(link).toContainText('Fuente ' + (index + 1));
    await expect(link).toContainText(source.title);
    await expect(link).toContainText(source.fact);
  }
}

test('scoped reader copy, two grounded citations and SQL history after a new session', async ({ page, baseURL, request }, info) => {
  test.setTimeout(168_000);
  const cleanup = [];
  const t = { after: fn => cleanup.unshift(fn), diagnostic: description => info.annotations.push({ type: 'local', description }) };
  try {
    const origin = new URL(baseURL);
    expect(origin.hostname).toBe('127.0.0.1');
    const pg = await postgres(t);
    const { pgSocket, sql } = await pg(t, 'agent_shared');
    await seedConversation(sql);
    for (const chat of chats) await sql.query('UPDATE chats SET title=$1, model=$2 WHERE id=$3', [chat.title, model.name, chat.id]);
    const rows = async () => (await sql.query('SELECT id, role, content, metadata, "chatId", xmin::text FROM messages ORDER BY timestamp, role')).rows;
    const api = await startReader(t, pgSocket);
    const ui = await session(page, origin.origin, api);
    await ui.open(chats[0]);
    const snapshot = await saveReading(page);
    await checkScope(page, ui, snapshot);
    await restoreReading(page, info, ui);
    expect(ui.reader).toEqual([
      { viewer: 'owner', chat: 'chat-1', ...search },
      ...urls.map(value => ({ viewer: 'owner', chat: 'chat-1', kind: 'page', value })),
      { viewer: 'owner', chat: 'other-chat', ...search },
      { viewer: 'other', chat: 'peer-chat', ...search },
    ]);
    expect(api.events.filter(e => e.query)).toEqual(['owner', 'other'].map(userId =>
      ({ query: lookup, domains: [search.site], freshness: 'week', userId })));
    expect(api.events.filter(e => e.preview).map(e => e.preview)).toEqual(urls);
    expect(await rows()).toEqual([]);
    expect(ui.failures).toEqual([]);
    await ui.editor.press('Enter');
    await expect.poll(() => api.events.find(e => e.path === '/api/ai/generate'), { timeout: 25_000 })
      .toMatchObject({ status: 200, viewer: 'owner', models: 1, usage: 1, quota: 1 });
    expect(ui.turns).toEqual([expect.objectContaining({ chatId: 'chat-1', prompt: question, webSearchMode: 'dedicated' })]);
    expect(api.events.filter(e => e.grounded != null)).toEqual([{ grounded: true, clean: true, scoped: true }]);
    expect(api.events.filter(e => e.read).map(e => e.read)).toEqual(urls);
    expect(api.events.filter(e => e.fetched).map(e => e.fetched)).toEqual([...urls, ...urls]);
    const saved = await rows();
    expect(saved.map(row => [row.role, row.chatId, row.content])).toEqual([
      ['USER', 'chat-1', question], ['ASSISTANT', 'chat-1', answer],
    ]);
    const meta = saved[1].metadata;
    expect(meta.requestBrief).toMatchObject({ summary, target: { kind: 'url', source: 'reader', name: null } });
    expect(meta.webSearchMeta).toMatchObject({ provider: 'web_fetch', query: '',
      readerCoverage: { requested: 2, fetched: 2, partial: 0, skipped: 0 } });
    expect(meta.webSources.map(s => [s.url, s.title, s.readerIndex])).toEqual(sources.map((s, i) => [s.url, s.title, i + 1]));
    await citations(page);
    const other = await request.get(api.base + '/api/chats/chat-1', { headers: { 'x-reader-fixture': 'other' } });
    expect(other.status()).toBe(404);
    expect(await other.text()).not.toMatch(/atlas\.example|datos\.example|MWh/);
    const before = api.events.length;
    await ui.open(chats[0]);
    await citations(page);
    await page.screenshot({ path: info.outputPath('restored-citations.png'), animations: 'disabled' });
    expect(await rows()).toEqual(saved);
    expect(await localCopy(page)).toEqual(snapshot);
    expect(ui.turns).toHaveLength(1);
    expect(ui.reader).toHaveLength(5);
    expect(api.events.slice(before).some(e => e.generation || e.read || e.preview || e.query || e.fetched)).toBe(false);
    expect(api.events.filter(e => e.failure)).toEqual([]);
    expect(ui.failures).toEqual([]);
  } finally {
    for (const action of cleanup) await action();
  }
});
