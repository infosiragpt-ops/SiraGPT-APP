'use strict';

const { expect, test } = require('@playwright/test');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const JSZip = require('jszip');
const { fixture } = require('../../e2e/helpers/workspace-app');
const { withCluster, countRequests } = require('./office-cluster.cjs');
const { isolatedWorker } = require('./office-process.cjs');

for (const width of [1366, 390]) {
  const drop = width === 390;
  test('from the composer to a single real Word download at ' + width + (drop ? ' after a lost response' : ''), async ({ page }, info) => {
    test.setTimeout(160_000);
    const cleanup = [];
    const lifecycle = {
      after: close => cleanup.unshift(close),
      diagnostic: text => info.annotations.push({ type: 'local', description: text }),
    };
    try {
      await page.setViewportSize({ width, height: drop ? 844 : 930 });
      const ui = await fixture(page, 'PRO', 'owner');
      await withCluster(lifecycle, async ({ sql, connection, queue, web }) => {
        await isolatedWorker('officehttp', connection, ({ artifacts, child }) =>
          web((_a, first, port) => web(async (_b, second, peer) => {
            const requests = [], errors = [];
            const pages = /\/api\/(?:doc\/(?:generate|receipt)|agent\/artifact\/[a-f0-9]+)(?:\?.*)?$/;
            await page.route(pages, async route => {
              const req = route.request();
              const { hostname, pathname, search } = new URL(req.url());
              if (!['127.0.0.1', 'localhost'].includes(hostname)) return route.abort();
              if (!['POST', 'GET'].includes(req.method())) return route.fallback();
              const generate = pathname === '/api/doc/generate';
              requests.push({ method: req.method(), pathname, key: req.headers()['idempotency-key'] });
              const host = 'http://127.0.0.1:' + (generate ? port : peer);
              const headers = { ...req.headers(), 'x-sira-fixture': 'loopback' };
              delete headers.authorization;
              delete headers.cookie;
              const url = host + pathname + search;
              if (!drop || !generate) return route.continue({ url, headers });
              const response = await route.fetch({ url, headers, maxRedirects: 0, timeout: 100_000 });
              if (!response.ok()) errors.push([pathname, response.status()]);
              if (generate) {
                const lines = (await response.text()).split('\n').filter(line => line.startsWith('data: '));
                const last = lines.length && JSON.parse(lines.at(-1).slice(6));
                if (last?.type === 'error') errors.push([pathname, last.code]);
              }
              return route.abort('connectionreset');
            });
            await page.goto('/agentes?id=workspace-chat', { waitUntil: 'domcontentloaded' });
            const prompt = 'Crea un documento Word llamado vivero.docx con el título Registro del vivero y Total de plantas 418.';
            const held = drop ? null : once(child, 'message', { signal: AbortSignal.timeout(60_000) });
            await ui.editor.fill(prompt);
            await ui.editor.press('Enter');
            await expect.poll(() => requests.map(item => item.method).at(0) || ui.sent('/ai/generate').length,
              { timeout: 18_000 }).toBe('POST');
            const cards = page.getByTestId('generated-document-card');
            if (held) {
              expect(await held).toEqual(['held']);
              const active = page.locator('[data-activity-rail]');
              await expect(active).toContainText('Leyendo el documento');
              await expect(cards).toHaveCount(0);
              expect((await sql.query('SELECT id FROM messages')).rowCount).toBe(0);
              await page.screenshot({ path: info.outputPath('word-in-progress.png'), animations: 'disabled' });
              child.send('continue');
            }
            await expect.poll(async () => errors.length || await cards.count(), { timeout: 50_000 }).toBeGreaterThan(0);
            expect(errors).toEqual([]);
            await expect(cards).toHaveCount(1);
            await expect(cards).toContainText('vivero.docx');
            const record = await sql.query("SELECT agent_metadata FROM messages WHERE role = 'ASSISTANT'");
            const trace = record.rows[0]?.agent_metadata?.activityTrace || [];
            expect(trace.map(event => event.tool)).toEqual(expect.arrayContaining(['execute_python', 'inspect_document', 'verify_visual']));
            if (drop) {
              expect(trace.filter(e => e.step === 'tool_result')).toHaveLength(3);
              expect(trace.some(e => e.step === 'tool_call' || e.detail || e.preview)).toBe(false);
            }
            const rail = page.locator('[data-activity-rail]');
            await expect(rail).toHaveCount(1);
            const toggle = rail.locator('button[aria-expanded]').first();
            if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
            await expect(rail).toBeVisible();
            for (const label of ['Ejecutando código', 'Leyendo el documento', 'Verificando resultado']) {
              await expect(rail.getByText(label, { exact: true })).toHaveCount(1);
            }
            await expect(rail).not.toContainText('Comparando antes y después');
            await expect(page.getByText(/El archivo pasó los controles automáticos/)).toBeVisible();
            await cards.scrollIntoViewIfNeeded();
            await page.screenshot({ path: info.outputPath('word-delivery-' + width + '.png'), animations: 'disabled' });
            const event = page.waitForEvent('download');
            await cards.getByRole('button', { name: /Descargar documento/ }).click();
            const download = await event;
            expect(download.suggestedFilename()).toBe('vivero.docx');
            const bytes = await readFile(await download.path());
            const stored = (await readdir(artifacts)).filter(name => name.endsWith('.docx'));
            expect(stored).toHaveLength(1);
            expect(bytes.equals(await readFile(path.join(artifacts, stored[0])))).toBe(true);
            const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
            const xml = await zip.file('word/document.xml').async('string');
            expect(xml).toContain('Registro del vivero');
            expect(xml).toContain('Total de plantas 418');
            const docs = requests.filter(item => item.pathname.startsWith('/api/doc/'));
            expect(docs.map(r => r.method)).toEqual(drop ? ['POST', 'GET'] : ['POST']);
            expect(docs[0].key).toBeTruthy();
            if (drop) expect(docs[1]).toMatchObject({ key: docs[0].key, pathname: '/api/doc/receipt' });
            expect(requests.some(req => req.pathname.startsWith('/api/agent/artifact/'))).toBe(true);
            expect(await countRequests(first)).toEqual({ runner: 1, fallback: 0, quota: 1 });
            expect(await countRequests(second)).toEqual({ runner: 0, fallback: 0, quota: 0 });
            expect(await queue.getCompletedCount()).toBe(1);
            expect(await connection.llen('effects-officehttp')).toBe(1);
            const { rows } = await sql.query('SELECT * FROM messages ORDER BY "timestamp"');
            expect(rows.map(r => [r.chatId, r.role])).toEqual([['workspace-chat', 'USER'], ['workspace-chat', 'ASSISTANT']]);
            expect(rows[1].metadata.idempotencyKey).toBe(docs[0].key);
            expect(errors).toEqual([]);
            expect(ui.errors).toEqual([]);
          })), { hold: !drop, offline: drop });
      });
    } finally {
      for (const close of cleanup) await close();
    }
  });
}
