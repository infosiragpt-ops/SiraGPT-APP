'use strict';

// Real, offline browser readback of the bytes returned by the report
// renderer. The document URL is intercepted. There is no external website.
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { runAdvancedDocumentPipeline } = require('../src/services/document-pipeline/advanced-document-pipeline');
const { toPdfJsData } = require('../src/utils/pdf-js-input');

const report = [
  '# Informe de reservas',
  '## Resumen de actividad',
  'El centro recibió 37 reservas durante el mes. Los dos equipos con mayor demanda comparten el turno de tarde.',
  '', '## Reservas por equipo',
  '| Equipo | Reservas | Turno | Sede | Inicio | Cierre | Plazas libres |',
  '|---|---:|---|---|---|---|---:|',
  '| Uno \\| Dos | 19 | Tarde | Centro | 15:00 | 18:00 | 0 |',
  '| Violeta | 12 | Tarde | Norte | 14:00 | 17:30 | 3 |',
  '| Celeste | 6 | Mañana | Sur | 09:00 | 12:00 | 2 |',
  '', '## Próximos pasos', '- Confirmar las sedes para el próximo mes.', '- Compartir el informe con los responsables.',
  '', '## Ejemplo de código', '~~~html',
  '<script>window.informeEjecutado = true</script>',
  '<img src="https://assets.invalid/ejemplo.png" alt="Este ejemplo se muestra como texto" />',
  '~~~', '', 'Control de cierre NIM-8236',
].join('\n');

test('standalone HTML keeps one title, keyboard-scrollable tables, inert snippets and a printable report', async t => {
  const base = process.env.SIRA_QA_OUTPUT || os.tmpdir();
  const dir = await fs.mkdtemp(path.join(base, 'html-'));
  if (!process.env.SIRA_QA_OUTPUT) t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { buffer } = await runAdvancedDocumentPipeline({
    format: 'html', prompt: 'Exporta el informe en HTML', suppliedContent: report, outputDir: dir, storeByCaller: true,
  });
  const browser = await chromium.launch({
    headless: true, executablePath: process.env.SIRA_TEST_CHROMIUM,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking', '--no-proxy-server'],
  });
  t.after(() => browser.close());
  const url = 'http://127.0.0.1/informe.html';
  const page = await browser.newPage({ locale: 'es-PE', serviceWorkers: 'block' });
  const unexpected = [];
  page.setDefaultTimeout(5500);
  page.on('pageerror', e => unexpected.push(e.name));
  await page.route('**/*', route => {
    if (route.request().url() === url) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: buffer });
    unexpected.push(route.request().resourceType());
    return route.abort();
  });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 1024 : 844 });
    await page.goto(url);
    assert.equal(await page.locator('h1').count(), 1);
    assert.equal(await page.title(), 'Informe de reservas');
    assert.equal(await page.locator('script, img, iframe, object, form').count(), 0);
    assert.equal(await page.evaluate(() => window.informeEjecutado), undefined);
    assert.match(await page.locator('pre code').textContent(), /<script>window/);
    assert.equal(await page.locator('tr').count(), 4);
    assert.equal(await page.locator('th[scope=col]').count(), 7);
    assert.equal(await page.locator('tbody td').first().textContent(), 'Uno | Dos');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.SIRA_QA_OUTPUT) await page.screenshot({ path: path.join(dir, 'informe-' + width + '.png'), fullPage: true });
    const toc = page.getByRole('navigation', { name: 'Índice' });
    assert.deepEqual(await toc.getByRole('link').allTextContents(), [
      'Resumen de actividad', 'Reservas por equipo', 'Próximos pasos', 'Ejemplo de código',
    ]);
    await toc.getByRole('link', { name: 'Reservas por equipo' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url + '#s1');
    assert.equal(await page.evaluate(() => document.activeElement.id), 's1');
    const table = page.locator('.scroll');
    if (width < 600) {
      await table.focus();
      assert.equal(await table.evaluate(el => document.activeElement === el && el.scrollWidth > el.clientWidth), true);
      // Finish the compositor's smooth keyboard scroll before jumping to
      // another hash, which would otherwise compete with that animation.
      await table.evaluate(el => el.addEventListener('scrollend', () => { el.dataset.moved = 'yes'; }, { once: true }));
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction(() => document.querySelector('.scroll[data-moved=yes]')?.scrollLeft > 0);
    }
    const home = page.getByRole('link', { name: 'Volver al inicio' });
    await home.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url + '#inicio');
    await page.waitForFunction(() => window.scrollY < 5 && document.activeElement.id === 'inicio');
    const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' } });
    const parsed = await require('pdf-parse')(toPdfJsData(pdf));
    for (const word of ['Informe de reservas', 'Violeta', 'Celeste', 'NIM-8236']) {
      assert.ok(parsed.text.includes(word), word + ' at ' + width);
    }
  }
  assert.deepEqual(unexpected, []);
});
