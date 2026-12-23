/**
 * Unit tests for the read_url skill.
 *
 * We spin up a tiny in-process HTTP server so the tests don't depend
 * on the open internet (slow, flaky, blocked in some CI sandboxes).
 * The server simulates: HTML pages, 404s, redirects (same- and cross-
 * domain), robots.txt blocks, hanging requests (timeout), and
 * oversized bodies (truncation cap).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

// The skill blocks any fetch whose hostname resolves to a private or
// reserved IP. The test suite spins up loopback HTTP servers, so we
// opt into the test-only escape hatch BEFORE loading the module.
process.env.SIRA_READ_URL_ALLOW_PRIVATE = '1';

const skill = require('../src/skills/read_url/handler');
const {
  parseRobots,
  pathDisallowed,
  normalizeUrl,
  isPrivateOrReservedIp,
  assertHostIsPublic,
} = skill._internal;

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('normalizeUrl rejects non-http schemes and bad input', () => {
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('file:///etc/passwd'), null);
  assert.equal(normalizeUrl(''), null);
  assert.equal(normalizeUrl(null), null);
  assert.ok(normalizeUrl('https://example.com/'));
});

test('parseRobots handles wildcard groups and Disallow paths', () => {
  const rules = parseRobots([
    'User-agent: *',
    'Disallow: /private',
    'Allow: /public  # ignored',
    '',
    'User-agent: SiraGPTBot',
    'Disallow: /no-bots',
  ].join('\n'));
  assert.deepEqual(rules, [
    { agent: '*', path: '/private' },
    { agent: 'siragptbot', path: '/no-bots' },
  ]);
});

test('parseRobots preserves empty Disallow as allow-all (RFC 9309)', () => {
  // An empty Disallow value means "allow everything for this group" —
  // the opposite of a Disallow: / line. parseRobots must keep the
  // empty string verbatim, and pathDisallowed must treat it as a no-op.
  const rules = parseRobots('User-agent: *\nDisallow:');
  assert.deepEqual(rules, [{ agent: '*', path: '' }]);
  assert.equal(pathDisallowed(rules, '/anything'), false);
  assert.equal(pathDisallowed(rules, '/'), false);
});

test('pathDisallowed prefers SiraGPTBot-specific rules over wildcard', () => {
  const rules = [
    { agent: '*', path: '/everywhere' },
    { agent: 'siragptbot', path: '/no-bots' },
  ];
  // Wildcard rule must NOT apply once a SiraGPTBot section exists.
  assert.equal(pathDisallowed(rules, '/everywhere'), false);
  assert.equal(pathDisallowed(rules, '/no-bots'), true);
  // Empty Disallow allows everything.
  assert.equal(pathDisallowed([{ agent: '*', path: '' }], '/anything'), false);
});

test('read_url returns Readability markdown for a normal HTML page', async () => {
  const html = `<!doctype html><html><head><title>Hola Mundo</title></head><body>
    <header>Nav · Menu · About</header>
    <article>
      <h1>Título principal</h1>
      <p>Esto es un párrafo largo con suficiente texto para superar el umbral de Readability y producir un extract limpio de la página de prueba que escribimos para validar el skill read_url. Necesita más texto para activar el extractor: rellenamos con palabras hasta cruzar el charThreshold y aseguramos que la versión markdown contenga el contenido principal sin la navegación lateral ni el footer del documento.</p>
      <p>Segundo párrafo con un <a href="/otra">enlace interno</a>.</p>
    </article>
    <footer>© 2026</footer>
  </body></html>`;
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  try {
    const out = await skill.execute({ url: `${baseUrl}/articulo` });
    assert.equal(out.error, undefined);
    assert.equal(out.title, 'Hola Mundo');
    assert.match(out.content_markdown, /Título principal/);
    assert.match(out.content_markdown, /Segundo párrafo/);
    // The footer should be stripped by Readability.
    assert.doesNotMatch(out.content_markdown, /© 2026/);
    assert.equal(out.source_url, `${baseUrl}/articulo`);
  } finally {
    await closeServer(server);
  }
});

test('read_url surfaces a 404 as http_error', async () => {
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
    res.writeHead(404); res.end('not found');
  });
  try {
    const out = await skill.execute({ url: `${baseUrl}/missing` });
    assert.equal(out.error, 'http_error');
    assert.equal(out.status, 404);
  } finally {
    await closeServer(server);
  }
});

test('read_url blocks cross-domain redirects', async () => {
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
    if (req.url === '/jump') {
      res.writeHead(302, { location: 'https://evil.example/landing' });
      res.end();
      return;
    }
    res.writeHead(200); res.end('ok');
  });
  try {
    const out = await skill.execute({ url: `${baseUrl}/jump` });
    assert.equal(out.error, 'cross_domain_redirect_blocked');
    assert.equal(out.to, 'evil.example');
  } finally {
    await closeServer(server);
  }
});

test('read_url allows same-domain redirects', async () => {
  const html = '<html><head><title>Final</title></head><body><article><h1>Final</h1><p>' +
    'x'.repeat(400) + '</p></article></body></html>';
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
    if (req.url === '/start') {
      res.writeHead(302, { location: '/end' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
  });
  try {
    const out = await skill.execute({ url: `${baseUrl}/start` });
    assert.equal(out.error, undefined);
    assert.equal(out.source_url, `${baseUrl}/end`);
  } finally {
    await closeServer(server);
  }
});

test('read_url honors robots.txt Disallow', async () => {
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /private');
      return;
    }
    res.writeHead(200); res.end('<html><body>secret</body></html>');
  });
  try {
    const out = await skill.execute({ url: `${baseUrl}/private/leak` });
    assert.equal(out.error, 'robots_disallowed');
  } finally {
    await closeServer(server);
  }
});

test('read_url times out on a hanging server', async () => {
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
    // Send headers then hang — exercises the 8 s wall-clock cap.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<html><body>');
    // never end
  });
  try {
    const t0 = Date.now();
    const out = await skill.execute({ url: `${baseUrl}/hang` });
    const elapsed = Date.now() - t0;
    assert.equal(out.error, 'timeout');
    // Must not exceed the hard cap by more than a small grace period
    // (jsdom teardown, robots fetch jitter).
    assert.ok(elapsed < 11000, `elapsed ${elapsed}ms`);
  } finally {
    server.closeAllConnections?.();
    await closeServer(server);
  }
});

test('isPrivateOrReservedIp blocks loopback, private, link-local, metadata, IPv6', () => {
  // IPv4
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('172.16.5.5'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true); // AWS metadata
  assert.equal(isPrivateOrReservedIp('0.0.0.0'), true);
  assert.equal(isPrivateOrReservedIp('255.255.255.255'), true);
  assert.equal(isPrivateOrReservedIp('224.0.0.1'), true);       // multicast
  // Public IPv4
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
  // IPv6
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);          // unique local
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);          // link-local
  assert.equal(isPrivateOrReservedIp('ff02::1'), true);          // multicast
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true); // mapped loopback
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false); // public Cloudflare
  // Garbage → fail closed
  assert.equal(isPrivateOrReservedIp(''), true);
  assert.equal(isPrivateOrReservedIp(null), true);
});

test('read_url refuses literal private/reserved IPs', async () => {
  // Bypass the env override for this single call so the production
  // guard is exercised verbatim. Then restore it for the other tests
  // that depend on loopback servers.
  const prev = process.env.SIRA_READ_URL_ALLOW_PRIVATE;
  delete process.env.SIRA_READ_URL_ALLOW_PRIVATE;
  try {
    const targets = [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://[::1]/healthz',
    ];
    for (const u of targets) {
      const out = await skill.execute({ url: u });
      assert.equal(out.error, 'host_blocked', `expected host_blocked for ${u}, got ${out.error}`);
    }
    // Hostname "localhost" must also be refused even if DNS would
    // resolve it to a public IP (defence-in-depth).
    const lh = await skill.execute({ url: 'http://localhost/admin' });
    assert.equal(lh.error, 'host_blocked');
  } finally {
    if (prev !== undefined) process.env.SIRA_READ_URL_ALLOW_PRIVATE = prev;
    else process.env.SIRA_READ_URL_ALLOW_PRIVATE = '1';
  }
});

test('assertHostIsPublic respects the test-only env override', async () => {
  // With the override active (set at the top of this file), a literal
  // loopback IP must be accepted — otherwise none of the loopback
  // server tests below would work.
  assert.equal(await assertHostIsPublic('127.0.0.1'), null);
});

test('read_url applies the maxChars cap', async () => {
  const big = '<html><head><title>Big</title></head><body><article><h1>Big</h1><p>' +
    'lorem '.repeat(5000) + '</p></article></body></html>';
  const { server, baseUrl } = await listen((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(big);
  });
  try {
    const out = await skill.execute({ url: `${baseUrl}/big`, maxChars: 500 });
    assert.equal(out.error, undefined);
    assert.ok(out.truncated_markdown, 'expected truncated_markdown=true');
    assert.ok(out.content_markdown.length <= 600); // 500 + truncation notice
    assert.match(out.content_markdown, /recortado/);
  } finally {
    await closeServer(server);
  }
});

function reply(statusCode, payload = '', location) {
  const body = require('node:stream').Readable.from([Buffer.from(payload)]);
  body.dump = async () => body.resume();
  return { statusCode, body, headers: { 'content-type': 'text/html', location } };
}

function transport(handler) {
  const pins = [];
  const requests = [];
  const lookups = [];
  return {
    pins, requests, lookups,
    async lookup(host) {
      lookups.push(host);
      return [{ address: '93.184.216.34', family: 4 }];
    },
    dispatcher(host, records) {
      const pin = { host, records, destroyed: false, async destroy() { this.destroyed = true; } };
      pins.push(pin);
      return pin;
    },
    async request(address, options) {
      const { pathname } = new URL(address);
      requests.push(pathname);
      assert.equal(options.maxRedirections, 0);
      assert.equal(options.dispatcher, pins.at(-1));
      assert.ok(options.signal instanceof AbortSignal);
      return handler(pathname);
    },
  };
}

test('read_url checks robots through the same pin and rechecks the path on each redirect', async () => {
  const adapter = transport(path => {
    if (path === '/robots.txt') return reply(302, '', '/rules');
    if (path === '/rules') return reply(200, 'User-agent: *\nDisallow: /deny');
    return reply(301, '', '/deny');
  });
  const result = await skill._internal.readPage({ url: 'https://policy.example/start' }, undefined, adapter);
  assert.equal(result.error, 'robots_disallowed');
  assert.deepEqual(adapter.requests, ['/robots.txt', '/rules', '/start']);
  assert.deepEqual(adapter.lookups, ['policy.example', 'policy.example']);
  assert.equal(adapter.pins.length, 2);
  assert.ok(adapter.pins.every(pin => pin.destroyed));
});

test('read_url retries unavailable robots without caching failures or moving off origin', async () => {
  const adapter = transport(() => [
    reply(429), reply(302, '', 'https://other.example/rules'), reply(200, 'User-agent: *\nDisallow: /'),
  ][adapter.requests.length - 1]);
  for (const error of ['robots_unavailable', 'robots_unavailable', 'robots_disallowed']) {
    const result = await skill._internal.readPage({ url: 'https://retry.example/test' }, undefined, adapter);
    assert.equal(result.error, error);
  }
  assert.deepEqual(adapter.requests, ['/robots.txt', '/robots.txt', '/robots.txt']);
  assert.ok(adapter.pins.every(pin => pin.destroyed));
});

test('read_url validates the complete address set before connecting after a redirect', async () => {
  const adapter = transport(path => path === '/robots.txt' ? reply(404) : reply(302, '', '/next'));
  let lookups = 0;
  adapter.lookup = async () => [
    { address: '93.184.216.34', family: 4 },
    ...(lookups++ ? [{ address: '127.0.0.1', family: 4 }] : []),
  ];
  const out = await skill._internal.readPage({ url: 'https://moving.example/start' }, undefined, adapter);
  assert.equal(out.error, 'host_blocked');
  assert.equal(lookups, 2);
  assert.deepEqual(adapter.requests, ['/robots.txt', '/start']);
  assert.equal(adapter.pins.length, 1);
  assert.ok(adapter.pins[0].destroyed);
});

test('read_url does not send or echo private links, even on a same-site move', async () => {
  for (const url of [
    'https://private.example/?token=dummy', 'https://private.example:8443/test',
    'http://dummy@private.example/', 'http://127.0.0.2/', 'http://intranet/', 'http://company.lan/',
  ]) {
    const adapter = transport(() => reply(404));
    assert.deepEqual(await skill._internal.readPage({ url }, undefined, adapter), { error: 'host_blocked' });
    assert.deepEqual(adapter.lookups, []);
    assert.deepEqual(adapter.requests, []);
  }
  for (const [kind, url, error] of [
    ['same', '/page?code=dummy', 'host_blocked'],
    ['other', 'https://elsewhere.example/page?code=dummy', 'cross_domain_redirect_blocked'],
    ['downgrade', 'http://downgrade.example/dummy', 'unsafe_redirect_scheme'],
  ]) {
    const adapter = transport(path => path === '/robots.txt' ? reply(404) : reply(302, '', url));
    const out = await skill._internal.readPage({ url: 'https://' + kind + '.example/start' }, undefined, adapter);
    assert.equal(out.error, error);
    assert.doesNotMatch(JSON.stringify(out), /dummy/);
    assert.deepEqual(adapter.requests, ['/robots.txt', '/start']);
  }
});

test('read_url never connects when cancelled before or during DNS', { timeout: 1500 }, async () => {
  const adapter = transport(() => reply(404));
  const args = { url: 'https://cancel.example/page' };
  const stopped = new AbortController();
  stopped.abort();
  assert.equal((await skill._internal.readPage(args, stopped.signal, adapter)).error, 'aborted');
  assert.deepEqual(adapter.lookups, []);
  const during = new AbortController();
  const pending = Promise.withResolvers();
  adapter.lookup = async () => {
    queueMicrotask(() => during.abort());
    return pending.promise;
  };
  assert.equal((await skill._internal.readPage(args, during.signal, adapter)).error, 'aborted');
  pending.resolve([{ address: '93.184.216.34', family: 4 }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(adapter.pins, []);
  assert.deepEqual(adapter.requests, []);
});

const tools = require('../src/services/agents/agent-tools');
for (const phase of ['robots', 'headers', 'body']) {
  test('agent cancels a live loopback read during ' + phase, { timeout: 3500 }, async () => {
    const controller = new AbortController();
    const closed = Promise.withResolvers();
    const requests = [];
    const { server, baseUrl } = await listen((req, res) => {
      requests.push(req.url);
      if (phase !== 'robots' && req.url === '/robots.txt') {
        res.writeHead(404);
        res.end();
        return;
      }
      req.once('close', () => closed.resolve());
      if (phase !== 'headers') res.write('Partial content, still streaming');
      setTimeout(() => controller.abort(), 20);
    });
    try {
      const tool = phase === 'body' ? tools.web_extract : tools.read_url;
      const context = phase === 'headers' ? { callSignal: controller.signal } : { signal: controller.signal };
      const result = await tool.handler({ url: baseUrl + '/article' }, context);
      assert.equal(result.error, 'aborted');
      await closed.promise;
      assert.deepEqual(requests, phase === 'robots' ? ['/robots.txt'] : ['/robots.txt', '/article']);
    } finally {
      server.closeAllConnections();
      await closeServer(server);
    }
  });
}
