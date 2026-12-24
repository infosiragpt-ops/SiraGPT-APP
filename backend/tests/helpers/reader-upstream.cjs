'use strict';

// Loaded in a short-lived, allowlisted QA child, before the real search
// router imports its providers. No resolvers or external services are used.
const assert = require('node:assert/strict');
const dns = require('node:dns');
const { Response } = require('undici');
const origin = 'https://docs.example.org';
const article = origin + '/atlas';
const ip = '93.184.216.34';

const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const html = data => new Response(data, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const redirect = location => new Response(null, { status: 302, headers: { location } });

function install({ replaceModule, report }) {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SIRA_QA_READER_HTTP, '1');
  assert.equal(typeof process.send, 'function');
  const unexpected = what => {
    report({ unexpected: what });
    throw new Error('unexpected test request');
  };

  async function provider(input, opts = {}) {
    const { hostname, searchParams } = new URL(input);
    const q = searchParams.get('q') || searchParams.get('query') || searchParams.get('search');
    report({ provider: hostname, query: q });
    opts.signal?.throwIfAborted();
    if (/apagón/.test(q)) return new Response('Unavailable', { status: 503 });
    if (hostname === 'api.duckduckgo.com') {
      if (q === 'atlas solar paralelo') await require('node:timers/promises').setTimeout(180, null, { signal: opts.signal });
      if (q === 'atlas solar en espera') {
        const gate = Promise.withResolvers();
        const release = cmd => { if (cmd === 'release-reader') gate.resolve(); };
        const abort = () => { report({ dropped: q }); gate.reject(opts.signal.reason); };
        process.on('message', release);
        opts.signal.addEventListener('abort', abort, { once: true });
        report({ waiting: q });
        try { await gate.promise; }
        finally {
          process.off('message', release);
          opts.signal.removeEventListener('abort', abort);
        }
      }
      if (!/atlas solar/.test(q)) return json({});
      return json({
        Heading: 'Atlas solar del sur',
        AbstractURL: article,
        AbstractText: 'El atlas solar reúne las mediciones del sur.',
        RelatedTopics: [
          { FirstURL: article + '#tabla', Text: 'Atlas solar del sur con una tabla repetida' },
          { FirstURL: 'http://127.0.0.1/atlas', Text: 'Atlas solar sin acceso público' },
        ],
      });
    }
    if (hostname === 'html.duckduckgo.com') return html('<!DOCTYPE html><body></body>');
    if (hostname === 'api.github.com' || hostname === 'api.stackexchange.com') return json({ items: [] });
    if (hostname === 'search.inetol.net') return json({ results: [] });
    if (hostname === 'hn.algolia.com') return json({ hits: [] });
    if (/^[a-z]{2}\.wikipedia\.org$/.test(hostname)) return json([q, [], [], []]);
    return unexpected(hostname);
  }
  dns.promises.lookup = async (host, opts) => {
    report({ dns: host });
    assert.equal(opts.all, true);
    if (host === 'docs.example.org') return [{ family: 4, address: ip }];
    if (host === 'interno.example.org') return [{ family: 4, address: ip }, { family: 4, address: '10.1.2.3' }];
    return unexpected(host);
  };
  async function fetch(input, opts = {}) {
    opts.signal.throwIfAborted();
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'manual');
    assert.equal(typeof opts.dispatcher?.dispatch, 'function');
    assert.deepEqual(opts.pinnedAddresses, [{ family: 4, address: ip }]);
    const url = new URL(input);
    if (url.origin !== origin) return unexpected(url.hostname);
    report({ read: input });
    switch (url.pathname) {
      case '/ir': return redirect('/atlas#tabla');
      case '/privado': return redirect('https://interno.example.org/archivo');
      case '/cerrado': return new Response('Sitio con sesión', { status: 403 });
      case '/grande': return html('<html><body><article><p>' + 'Luz del sur, '.repeat(3800) + '</p></article></body></html>');
      case '/ocupado': return new Response('Agotado', { status: 429 });
      case '/grafico': return new Response('PNG', { headers: { 'content-type': 'image/png' } });
      case '/atlas': return html(`<!DOCTYPE html>
        <html lang="es"><head><title>Atlas solar del sur</title></head>
        <body><nav>Panel de controles</nav><article>
        <script>window.NO_EJECUTAR = true;</script>
        <style>body { color: red; }</style>
        <p>Lectura integrada del atlas.</p></article></body></html>`);
      default: return unexpected(url.pathname);
    }
  }
  replaceModule('node-fetch', Object.assign(provider, require('node-fetch'), { default: provider }));
  replaceModule('undici', { ...require('undici'), fetch });
  // Other handlers in routes/search.js are unreachable behind the test
  // server's path allowlist. Avoid initializing any of their model clients.
  for (const module of ['searchBrain/chat-stream', 'chat-hybrid-search', 'research/saved-search-alerts', 'searchBrain/agenticBatch']) {
    replaceModule('../../src/services/' + module, {});
  }
}

module.exports = { install };
