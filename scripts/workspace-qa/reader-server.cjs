'use strict';

// Use the product's reader, web extraction, generation and history routes.
// Only the upstream results, DNS, page bytes, model and account are fixtures.
// Keep the app helper's process-wide isolation in its own disposable child.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { agentClient, load } = require('./private-store.cjs');

const lookup = 'mapas de energía solar';
const prompt = 'Compara ambas mediciones y cita sus fuentes.';
// The path is part of the selected source. It must not trigger the generic
// "what file should I create?" question or a colour constraint.
const sources = [
  { url: 'https://atlas.example.org/archivo/rojo/sierra', title: 'Atlas de la sierra', fact: 'La sierra aportó 71 MWh.' },
  { url: 'https://datos.example.org/costa', title: 'Informe de la costa', fact: 'La costa aportó 39 MWh.' },
];
const question = prompt + sources.map(page => '\nFuente ' + page.url).join('');
const answer = 'La sierra aportó 71 MWh [1] y la costa 39 MWh [2]. La diferencia fue de 32 MWh.';
const broadcast = data => { if (process.connected) process.send(data); };

function installReader(app, executeAgentWebFetch) {
  const { fastSearch } = load('./src/services/agents/web-search/fast-search');
  const docs = new Map(sources.map(page => [page.url, page]));
  const hosts = new Set(sources.map(page => new URL(page.url).hostname));
  const addresses = [{ family: 4, address: '93.184.216.34' }];
  const local = {
    async lookup(host, options) {
      assert.ok(hosts.has(host));
      assert.equal(options.all, true);
      return addresses;
    },
    async fetch(url, options) {
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'manual');
      assert.deepEqual(options.pinnedAddresses, addresses);
      options.signal.throwIfAborted();
      const page = docs.get(url);
      assert.ok(page);
      broadcast({ fetched: url });
      const html = '<!doctype html><html lang="es"><head><title>' + page.title + '</title></head>' +
        '<body><article><h1>' + page.title + '</h1><p>' + page.fact + '</p>' +
        '<p>Medición de junio en una instalación de prueba.</p></article>' +
        '<script>window.PRIVATE_FIXTURE_SCRIPT = true</script></body></html>';
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    },
  };
  const provider = {
    id: 'fixture', enabled: () => true,
    async run(query, { userId, freshness, domains, signal }) {
      signal.throwIfAborted();
      broadcast({ query, userId, domains, freshness });
      return [
        ...sources.map(({ title, url }) => ({ title, url, snippet: 'Resultado de prueba.' })),
        { url: sources[0].url + '#repetido', title: 'Resultado duplicado' },
        { url: 'https://revista.example.net/sur', title: 'Fuera de ámbito' },
      ];
    },
  };
  const read = (args, options) => executeAgentWebFetch(args, { ...options, ...local });
  // routes/search constructs its reader at import time. Bind the existing
  // handler with its provider injection points, then restore its export.
  const reader = load('./src/services/web/browser-reader');
  const create = reader.createReaderHandler;
  reader.createReaderHandler = () => create({
    search: (term, opts) => fastSearch(term, { ...opts, redis: null, ladder: [provider] }),
    read: (args, opts) => { broadcast({ preview: args.url }); return read(args, opts); },
  });
  try { app.use('/api/search', load('./src/routes/search')); }
  finally { reader.createReaderHandler = create; }
  return (url, signal) => read({ url }, { signal });
}

async function serve(socket, dir) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.cwd(), dir);
  assert.equal(path.dirname(dir), socket);
  assert.match(path.basename(dir), /^reader-[a-zA-Z0-9]{6}$/);
  const db = agentClient(socket);
  await db.$connect();
  const { executeAgentWebFetch } = load('./src/services/agent-harness/tools/web-fetch-tool');
  const { generateHttpApp } = load('./tests/helpers/generate-http-app');
  const h = await generateHttpApp(broadcast, { traceDatabase: db });
  for (const name of ['message', 'chat', 'file', 'agentStep']) h.prisma[name] = db[name];
  h.prisma.$transaction = db.$transaction.bind(db);
  h.control.read = installReader(h.app, executeAgentWebFetch);
  h.control.reply = async ({ send, context }) => {
    const grounded = sources.every(page => context.includes(page.fact));
    const clean = !context.includes('PRIVATE_FIXTURE_SCRIPT');
    const scoped = context.includes('las 2 fuentes seleccionadas')
      && context.includes('solo el contenido recuperado por el lector')
      && !context.includes('Léelo con la herramienta adecuada');
    broadcast({ grounded, clean, scoped });
    assert.ok(grounded && clean && scoped);
    send(answer);
    return answer;
  };
  // installAuthSessionMock normally permits a single fixture session at a
  // time. Keep both valid so overlapping reads check the actual owner.
  const firstSession = h.prisma.session.findUnique;
  const alternate = load('./tests/http-test-utils').installAuthSessionMock({ id: 'other' });
  const secondSession = h.prisma.session.findUnique;
  h.prisma.session.findUnique = async args => (await secondSession(args)) ?? firstSession(args);
  const accounts = new Map([['owner', h.auth.authHeader], ['other', alternate.authHeader]]);
  let submissions = 0;
  const proxy = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return res.writeHead(403).end();
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    const viewer = req.headers['x-reader-fixture'];
    const endpoint = req.url;
    const generate = req.url === '/api/ai/generate';
    const allowed = (req.method === 'GET' && /^\/api\/chats\/(?:chat-1|peer-chat|other-chat)(?:\/pending-stream)?$/.test(req.url)) ||
      (req.method === 'POST' && (req.url === '/api/search/reader' || generate));
    if (req.socket.remoteAddress !== '127.0.0.1' || !accounts.has(viewer) || !allowed) return res.writeHead(404).end();
    if (generate && (viewer !== 'owner' || ++submissions !== 1)) {
      broadcast({ failure: 'unexpected_generation' });
      return res.writeHead(409).end();
    }
    req.headers.authorization = accounts.get(viewer);
    delete req.headers.cookie;
    res.once('finish', () => broadcast({ path: endpoint, viewer, status: res.statusCode,
      models: h.generations.length, ...h.counts }));
    h.app(req, res);
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  process.once('disconnect', async () => {
    proxy.closeAllConnections();
    await new Promise(resolve => proxy.close(resolve));
    alternate.restore();
    await h.close();
    await db.$disconnect();
    process.exit(0);
  });
  broadcast({ port: proxy.address().port });
}

async function startReader(t, socket) {
  const dir = fs.mkdtempSync(path.join(socket, 'reader-'));
  const child = fork(__filename, [socket, dir], {
    cwd: dir, execArgv: ['--require', path.join(__dirname, 'loopback.cjs')],
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NODE_ENV: 'test', LANG: 'C.UTF-8', TZ: 'UTC',
      ...(process.env.SIRA_QA_PRISMA_DIR ? { SIRA_QA_PRISMA_DIR: process.env.SIRA_QA_PRISMA_DIR } : {}) },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill(), 7_000);
    try { assert.deepEqual(await exit, [0, null]); } finally { clearTimeout(timer); }
  });
  const events = [];
  child.on('message', msg => { if (!msg.port) events.push(msg); });
  const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(25_000) });
  assert.ok(Number.isInteger(ready.port) && ready.port > 0);
  return { base: 'http://127.0.0.1:' + ready.port, events };
}

if (require.main === module && process.send) {
  serve(...process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1); });
}

module.exports = { startReader, lookup, prompt, sources, question, answer };
