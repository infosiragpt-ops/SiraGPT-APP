'use strict';

// Test-only IPC fixture. Both the Next test client and the second Chromium
// process are disposable. Connections to arbitrary sites or desktops are not
// supported. Only the two in-memory documents below can be loaded.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const sharp = require('sharp');
const { sessionIdFor } = require('../../../services/computer-orchestrator/session-store');
const { resolveSessionIdentity } = require('../../src/services/computer/member-key');
const { panelRfb } = require('./panel-rfb.cjs');
const { desktop } = require('./local-desktop.cjs');
const { buildChatComputerTools } = require('../../src/services/computer/chat-computer-tools');

if (process.env.NODE_ENV !== 'test' || !process.send || !process.env.SIRA_TEST_CHROMIUM) {
  throw new Error('requires a local browser-panel test process');
}

const query = 'energía solar en Perú';
const atlas = 'https://atlas.example.org/solar';
const head = '<!doctype html><meta charset="utf-8"><style>' +
  'body{color:#202c43;background:white;margin:0;font:16px sans-serif;padding:36px}h1{letter-spacing:-1px;font-size:26px}' +
  '#link{position:absolute;top:168px;left:36px;width:226px;line-height:56px;text-align:center;color:white;' +
  'background:#175ae8;text-decoration:none;border-radius:10px}button,input{padding:10px 12px;border-radius:6px;border:1px solid #bdc8dc}' +
  'button{background:#175ae8;color:white;margin-left:8px}output{position:absolute;left:36px;top:250px;padding:16px 24px;background:#e6f5f0}' +
  '</style>';

function pages(url) {
  if (url.hostname === 'www.google.com' && url.pathname === '/search' && url.searchParams.get('q') === query) {
    return head + '<title>Resultados locales</title><p>Búsqueda de prueba</p><h1>Energía solar en Perú</h1>' +
      '<a id="link" href="' + atlas + '">Consultar atlas solar</a>';
  }
  if (url.href === atlas) return head + '<title>Atlas del sur</title><p>Atlas de prueba</p><h1>Potencial solar</h1>' +
    '<form onsubmit="event.preventDefault();document.querySelector(\'output\').textContent=\'Informe de \'+this.city.value">' +
    '<label>Ciudad <input name="city" size="13"></label><button>Consultar</button></form><output>Sin consulta</output>';
  return null;
}

const cleanup = [];
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try { for (const fn of cleanup.reverse()) await fn(); }
  catch { process.exitCode = 1; }
  if (process.connected) process.disconnect();
}

async function start() {
  const fixture = await desktop({ after: fn => cleanup.push(fn) }, pages, {
    userId: 'workspace-owner', conversationId: 'workspace-chat',
  });
  const { app, userId, env, conversationId, context, visits, clips } = fixture;
  const { authenticateToken } = require('../../src/middleware/auth');
  const { createReaderHandler } = require('../../src/services/web/browser-reader');
  app.post('/api/search/reader', authenticateToken, createReaderHandler({
    async search(value, options) {
      assert.equal(options.userId, userId);
      assert.equal(value, 'Solo artículos recientes');
      assert.deepEqual(options.domains, ['docs.example.org']);
      return { results: [
        { url: 'https://docs.example.org/atlas', title: 'Atlas solar local' },
        { url: atlas, title: 'Resultado de otro sitio' },
      ] };
    },
    async read({ url }) {
      assert.equal(url, atlas);
      return { status: 200, title: 'Atlas del sur', text: 'Texto del atlas. Potencial solar.' };
    },
  }));
  const vault = require('../../src/services/memory/vault');
  const { createFakePrisma } = require('./fake-memory-prisma');
  require('../../src/services/memory-document').getDocument = () => ({ entries: [] });
  vault.setDeps({ prisma: createFakePrisma(), log: { info() {}, warn() {} } });
  assert.equal((await vault.write('other', { source: 'manual', topic: 'work', text: 'https://private.example.org/other' })).ok, true);
  app.use('/api/memory', (req, res, next) => {
    if ((req.method === 'GET' && req.path === '/links') || (req.method === 'POST' && req.path === '/')) return next();
    return res.sendStatus(404);
  }, require('../../src/routes/memory'));
  const server = app.listen(0, '127.0.0.1');
  cleanup.push(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const port = server.address().port;
  process.env.AGENT_COMPUTER_PUBLIC_BASE = 'http://127.0.0.1:' + port;
  const sessionId = sessionIdFor(resolveSessionIdentity({ id: userId }, conversationId, env).userId);
  const rfb = panelRfb(server, '/sessions/' + sessionId + '/novnc/websockify');
  cleanup.push(() => rfb.close());
  const tab = context.pages()[0];
  const turn = require('./browser-turn.cjs').browserTurn(app, { userId, conversationId, atlas });

  const tool = name => buildChatComputerTools({ userId, conversationId, env }).find(item => item.name === name);
  async function perform(msg) {
    switch (msg.op) {
      case 'turn': return turn.status;
      case 'ready': turn.ready(); return true;
      case 'form':
        assert.equal(tab.url(), atlas);
        return { city: await tab.locator('input').inputValue(), label: await tab.locator('output').textContent() };
      case 'display': return rfb.status();
      case 'page-urls': return context.pages().map(page => page.url());
      case 'status':
        return { visits, clips, url: tab.url(), size: await tab.evaluate(() => [innerWidth, innerHeight]) };
      case 'match-location':
        return tab.locator('#link').evaluate(anchor => {
          const text = anchor.firstChild, range = document.createRange();
          range.setStart(text, text.data.indexOf('solar'));
          range.setEnd(text, text.length);
          const box = range.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        });
      case 'atlas-pixels':
      case 'pixels': {
        const visible = msg.op === 'atlas-pixels' ? context.pages().find(page => page.url() === atlas) : tab;
        assert.ok(visible && (visible.url() === atlas || new URL(visible.url()).hostname === 'www.google.com'));
        const buffer = await visible.screenshot({ type: 'png', scale: 'css', timeout: 5000 });
        const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.equal(info.channels, 4);
        rfb.draw({ rgba: data, width: info.width, height: info.height });
        return { width: info.width, height: info.height };
      }
      case 'select-result': {
        // Only accept a pointer generated on the known fixture link.
        assert.equal(new URL(tab.url()).searchParams.get('q'), query);
        const bounds = await tab.locator('#link').boundingBox();
        assert.ok(bounds && msg.x >= bounds.x && msg.x < bounds.x + bounds.width &&
          msg.y >= bounds.y && msg.y < bounds.y + bounds.height);
        await tab.mouse.click(msg.x, msg.y);
        await tab.waitForURL(atlas, { timeout: 5000 });
        return { title: await tab.title() };
      }
      case 'check-city': {
        assert.equal(tab.url(), atlas);
        const peek = () => tool('computer_screenshot').execute();
        const observed = await peek();
        const target = observed.text.match(/input "Ciudad" @ (\d+),(\d+)/);
        assert.ok(target);
        assert.equal((await tool('computer_click').execute({ x: Number(target[1]), y: Number(target[2]) })).ok, true);
        assert.equal((await tool('computer_type').execute({ text: 'Arequipa' })).typed, 8);
        assert.doesNotMatch((await peek()).text, /Arequipa/);
        assert.equal((await tool('computer_keypress').execute({ key: 'Enter' })).ok, true);
        assert.match((await peek()).text, /Informe de Arequipa/);
        return { output: await tab.locator('output').textContent() };
      }
      default: throw new Error('unsupported fixture request');
    }
  }

  process.on('message', async msg => {
    if (msg === 'close') return shutdown();
    if (closing) return;
    try {
      const result = await perform(msg);
      if (!closing) process.send({ id: msg.id, result });
    } catch (error) {
      if (!closing) process.send({ id: msg.id, failed: msg.op, reason: error.code || error.name });
    }
  });
  process.send({ port });
}

process.once('disconnect', shutdown);
start().catch(async error => {
  if (process.connected) process.send({ failed: 'startup', reason: error.code || error.name });
  process.exitCode = 1;
  await shutdown();
});
