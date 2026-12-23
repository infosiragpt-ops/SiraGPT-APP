'use strict';

// Run only inside a dedicated test process. Start an isolated Chromium
// profile, not an existing desktop. All navigations are fulfilled in memory.
// Express, the orchestrator's HTTP/WS proxy, CDP transport and browser are real.
// The Docker API is a Unix socket double. It never executes a command.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createOrchestrator } = require('../../../services/computer-orchestrator/server');
const { containerNameFor } = require('../../../services/computer-orchestrator/session-store');
const { resolveSessionIdentity } = require('../../src/services/computer/member-key');

const listen = (server, ...address) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(...address, () => { server.off('error', reject); resolve(); });
});

function createEngine(container, port, errors) {
  const ready = new Set();
  const engine = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1.44/containers/' + container + '/exec') {
      res.writeHead(404).end();
      return;
    }
    for await (const _chunk of req) { /* Never execute Docker instructions. */ }
    const id = randomUUID().replace(/-/g, '').repeat(2);
    ready.add(id);
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ Id: id }));
  });

  engine.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const stream = async () => {
      const id = req.url.match(/^\/v1\.44\/exec\/([a-f0-9]{64})\/start$/)?.[1];
      assert.ok(ready.delete(id));
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      const length = Number(req.headers['content-length']);
      assert.ok(length > 0 && length < 1024);
      let input = Buffer.concat([...chunks, head]);
      while (input.length < length) input = Buffer.concat([input, (await once(socket, 'data'))[0]]);
      assert.deepEqual(JSON.parse(input.subarray(0, length)), { Detach: false, Tty: false });
      const target = net.connect(port, '127.0.0.1');
      target.on('error', () => socket.destroy());
      target.on('close', () => socket.destroy());
      socket.on('close', () => target.destroy());
      await once(target, 'connect');
      socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
      if (input.length > length) target.write(input.subarray(length));
      socket.pipe(target);
      target.on('data', bytes => {
        const header = Buffer.alloc(8);
        header[0] = 1;
        header.writeUInt32BE(bytes.length, 4);
        if (!socket.write(Buffer.concat([header, bytes]))) target.pause();
      });
      socket.on('drain', () => target.resume());
    };
    stream().catch(error => { errors.push(error.name); socket.destroy(); });
  });
  return engine;
}

async function desktop(t, pageFor, { userId = 'local-reader', conversationId = 'atlas-room' } = {}) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Isolated test process required');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sira-local-browser-'));
  const servers = [];
  const sockets = new Set();
  const errors = [];
  const env = {
    DOCKER_HOST_SOCKET: path.join(directory, 'engine.sock'),
    SIRAGPT_AGENT_COMPUTER: '1',
    AGENT_COMPUTER_API_KEY: randomUUID(), // ephemeral, for this fixture only
    AGENT_COMPUTER_ORCHESTRATOR_URL: '',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const auth = require.resolve('../../src/middleware/auth');
  const oldAuth = require.cache[auth];
  const persistent = require('../../src/services/computer/persistent');
  const oldExec = persistent.dockerExec;
  const oldPeek = persistent.peekExisting;
  let browser, chrome;
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await browser?.close().catch(() => {});
    await chrome?.close();
    if (oldAuth) require.cache[auth] = oldAuth;
    else delete require.cache[auth];
    persistent.dockerExec = oldExec;
    persistent.peekExisting = oldPeek;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(directory, { force: true, recursive: true, maxRetries: 2 });
    assert.deepEqual(errors, []);
  });
  // launchPersistentContext enables focus emulation on every tab.
  // Use a fresh test process and attach both clients without overrides.
  chrome = await chromium.launchServer({
    ...(process.env.SIRA_TEST_CHROMIUM ? { executablePath: process.env.SIRA_TEST_CHROMIUM } : {}),
    headless: true, host: '127.0.0.1',
    env: { LANG: 'C.UTF-8', HOME: directory, PATH: process.env.PATH || '' },
    args: ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server', '--disable-background-networking'],
  });
  const prefix = '--user-data-dir=';
  const profile = chrome.process().spawnargs.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
  assert.ok(profile, 'Playwright did not create a temporary profile');
  let port;
  for (let i = 0; i < 200 && chrome.process().exitCode == null && !port; i++) {
    const endpoint = await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    port = Number(endpoint.split('\n')[0]);
    if (!port) await delay(50);
  }
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true });
  const context = browser.contexts()[0];
  if (!context.pages().length) await context.newPage();
  const visits = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    const body = pageFor(url);
    if (typeof body !== 'string') return route.abort();
    visits.push(url.href);
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'Cache-Control': 'no-store' }, body });
  });
  const member = resolveSessionIdentity({ id: userId }, conversationId, env);
  const container = containerNameFor(member.userId);
  const engine = createEngine(container, port, errors);
  const clips = [];
  const orch = createOrchestrator({
    env, driver: 'docker',
    runtime: {
      async ensureContainer(name) { assert.equal(name, container); return { info: {} }; },
      containerIp: () => '127.0.0.1',
    },
    async execImpl(name, cmd) {
      // Chromium's viewport and tab resizing are real. There is no X server
      // in this fixture. Only acknowledge the exact expected x11vnc clip.
      const match = /^x11vnc -sync -remote 'clip:(?:(\d+)x(\d+)\+0\+0)?'$/.exec(cmd);
      assert.equal(name, container);
      assert.ok(match, 'unrecognized desktop action');
      clips.push(match[1] ? [Number(match[1]), Number(match[2])] : null);
      return { stdout: '', stderr: '' };
    },
  });
  for (const server of [engine, orch.server]) {
    servers.push(server);
    server.on('connection', socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
  }
  await listen(engine, env.DOCKER_HOST_SOCKET);
  await listen(orch.server, 0, '127.0.0.1');
  env.AGENT_COMPUTER_ORCHESTRATOR_URL = 'http://127.0.0.1:' + orch.server.address().port;
  Object.assign(process.env, env);
  // Keep a browser startup failure local too. This test never relaunches a VM.
  persistent.dockerExec = async () => { throw new Error('local fixture has no container'); };
  persistent.peekExisting = async () => ({ url: null, title: '', text: '' });
  require.cache[auth] = { id: auth, filename: auth, loaded: true, exports: {
    authenticateToken(req, res, next) {
      const viewer = req.get('fixture-viewer');
      if (!viewer) return res.sendStatus(401);
      req.user = { id: viewer };
      next();
    },
  } };
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/agent-computer', require('../../src/routes/agent-computer'));
  return { app, env, userId, conversationId, context, visits, clips };
}

module.exports = { desktop };
