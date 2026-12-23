'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fast = require('../src/services/agents/web-search/fast-search');
const { executeAgentWebFetch } = require('../src/services/agent-harness/tools/web-fetch-tool');

afterEach(() => fast._internal._resetForTests());

test('search caches never replay a previous account query and an aborted request never starts a provider', async () => {
  let requests = 0;
  const opts = { redis: null, ladder: [{ id: 'fixture', enabled: () => true, run: async () =>
    [{ title: 'Informe ' + ++requests, url: 'https://docs.example.org/one' }] }] };
  const run = (userId, query, signal) => fast.fastSearch(query, { ...opts, userId, signal });
  await run('alice', 'Energía solar');
  assert.equal((await run('alice', 'Energía solar')).cached, true);
  const other = await run('bob', 'energía solar');
  assert.equal(other.query, 'energía solar');
  assert.equal(other.cached, false);
  assert.equal(requests, 2);
  await assert.rejects(run('bob', 'energía solar', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(requests, 2);
});

test('Stop propagates to pinned page reads and cannot start another redirect', async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = executeAgentWebFetch({ url: 'https://public.example.org/' }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    signal: controller.signal,
    fetch: async () => {
      calls++;
      controller.abort();
      return new Response('', { status: 302, headers: { location: '/a' } });
    },
  });
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(calls, 1);
});

async function server(t, deps) {
  const { createReaderHandler } = require('../src/services/web/browser-reader');
  const app = express();
  app.use(express.json());
  app.post('/api/search/reader', (req, res, next) => {
    if (req.headers['fixture-user']) req.user = { id: req.headers['fixture-user'] };
    next();
  }, createReaderHandler(deps));
  const instance = app.listen(0, '127.0.0.1');
  await new Promise(resolve => instance.once('listening', resolve));
  t.after(() => new Promise(resolve => instance.close(resolve)));
  return async (body, user = 'alice', suffix = '') => {
    const response = await fetch('http://127.0.0.1:' + instance.address().port + '/api/search/reader' + suffix, {
      method: 'POST', headers: { 'content-type': 'application/json', 'fixture-user': user },
      body: JSON.stringify(body),
    });
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    return { status: response.status, data: await response.json() };
  };
}

test('HTTP refresh preserves the scope, bypasses warm results and observes a real rate-limit decision', async t => {
  let calls = 0;
  const request = await server(t, { search(query, opts) {
    return fast.fastSearch(query, { ...opts, userRpm: 2, redis: null, ladder: [{ id: 'fixture', enabled: () => true,
      run: async () => [{ title: 'Informe ' + ++calls, url: 'https://docs.example.org/solar' }] }] });
  } });
  const body = { kind: 'search', value: 'mapas solares', site: 'docs.example.org', freshness: 'week' };
  const first = await request(body);
  assert.equal(first.data.results[0].title, 'Informe 1');
  for (const flag of ['', '?refresh=0', '?refresh=true', '?refresh=1&refresh=1']) {
    assert.deepEqual(await request(body, 'alice', flag), first);
  }
  assert.equal((await request({ ...body, refresh: true })).status, 400);
  assert.equal((await request(body, '', '?refresh=1')).status, 401);
  const next = await request(body, 'alice', '?refresh=1');
  assert.equal(next.data.results[0].title, 'Informe 2');
  assert.equal(next.data.site, body.site);
  assert.equal(next.data.freshness, body.freshness);
  assert.equal((await request(body, 'alice', '?refresh=1')).status, 429);
  assert.deepEqual(await request(body), next);
  assert.equal(calls, 2);
  assert.equal((await request(body, 'bob', '?refresh=1')).data.results[0].title, 'Informe 3');
});

test('HTTP reader validates input and identity, strips provider internals and unsafe results', async t => {
  const calls = [];
  const request = await server(t, { search: async (query, opts) => {
    calls.push([query, opts.userId]);
    return { provider: 'internal', results: [
      { url: 'https://docs.example.org/uno', title: 'Uno', snippet: 'Texto' },
      { url: 'https://docs.example.org/uno#fragment', title: 'Duplicado' },
      { url: 'file:///datos', title: 'Local' },
      { url: 'http://127.0.0.1/', title: 'Local' },
      { url: 'https://docs.example.org/?token=fixture', title: 'Privado' },
    ] };
  }, read: () => assert.fail('no page fetch') });
  assert.equal((await request({ kind: 'search', value: 'hola' }, '')).status, 401);
  for (const body of [{}, { kind: 'search', value: ' ' }, { kind: 'search', value: 'x'.repeat(401) },
    { kind: 'search', value: 'ok', userId: 'bob' }, { kind: 'page', value: 'http://localhost:3010' },
    { kind: 'page', value: 'https://user:pwd@site.example.org' }, { kind: 'page', value: 'ftp://site.example.org' },
    { kind: 'page', value: 'https://site.example.org/?signature=fake' }]) {
    assert.equal((await request(body)).status, 400);
  }
  const result = await request({ kind: 'search', value: '   Energía solar   ' });
  assert.deepEqual(calls, [['Energía solar', 'alice']]);
  assert.equal(result.status, 200);
  assert.equal(result.data.kind, 'search');
  assert.equal(result.data.results.length, 1);
  assert.equal(result.data.results[0].url, 'https://docs.example.org/uno');
  assert.doesNotMatch(JSON.stringify(result.data), /fixture|internal|provider|favicon/);
});

test('HTTP reader uses the actual extractor and revalidates redirects with synthetic DNS and transport', async t => {
  let visits = 0;
  const request = await server(t, { read: (args, opts) => executeAgentWebFetch(args, {
    ...opts, lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async url => {
      visits++;
      if (url.includes('redirect')) return new Response('', { status: 302, headers: { location: 'http://localhost/private' } });
      if (url.includes('binary')) return new Response('zip', { headers: { 'content-type': 'application/zip' } });
      return new Response('<html><head><title>Atlas</title></head><body><main><p>Texto solar del sur.</p><script>invisible()</script></main></body></html>',
        { headers: { 'content-type': 'text/html' } });
    },
  }) });
  const article = await request({ kind: 'page', value: 'https://docs.example.org/uno' });
  assert.equal(article.status, 200);
  assert.match(article.data.text, /Texto solar/);
  assert.doesNotMatch(article.data.text, /invisible|script>/);
  assert.equal((await request({ kind: 'page', value: 'https://docs.example.org/redirect' })).status, 400);
  assert.equal((await request({ kind: 'page', value: 'https://docs.example.org/binary' })).status, 415);
  assert.equal(visits, 3);
});

test('an empty search, unavailable provider and exhausted budget have distinct outcomes', async t => {
  const query = value => ({ kind: 'search', value });
  const request = await server(t, { search: async q => {
    if (q === 'límite') return { rateLimited: true, results: [] };
    if (q === 'caído') return { results: [], attempts: [{ ok: false }] };
    if (q === 'error') throw new Error('private diagnostic');
    return { results: [], attempts: [{ ok: true }] };
  } });
  assert.equal((await request(query('vacío'))).status, 200);
  assert.equal((await request(query('límite'))).status, 429);
  for (const q of ['caído', 'error']) {
    const result = await request(query(q));
    assert.equal(result.status, 502);
    assert.equal(result.data.error, 'E_PROVIDER');
    assert.doesNotMatch(JSON.stringify(result), /private diagnostic/);
  }
});

test('addresses, credentials and private links never fall through to the search provider', async t => {
  let calls = 0;
  const request = await server(t, { search: async () => { calls++; return { results: [] }; } });
  for (const value of ['https://person:example@public.example.org', 'visita http://localhost/private',
    'contacto person@example.org', 'https://public.example.org/?code=private', 'texto https://docs.example.org/?key=one',
    'autor\nsegundo', 'file:///tmp/example', '127.0.0.1', 'sitio.test/?secret=fixture',
    'visita 192.168.0.1', 'mi token=fixture', 'buscar host.internal', 'https://user:pass@host']) {
    assert.equal((await request({ kind: 'search', value })).status, 400, value);
  }
  assert.equal(calls, 0);
});

test('reader records every cut and does not mix a tool-generated notice with the quoted text', async t => {
  const value = 'https://read.example.org/data';
  const text = 'A'.repeat(35999) + '🪐' + 'rest';
  const request = await server(t, {
    read: async (args, opts) => {
      if (args.url === value) return { text, status: 200, truncated: false };
      return executeAgentWebFetch(args, {
        ...opts, lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetch: async () => new Response(text, { headers: { 'content-type': 'text/plain' } }),
      });
    },
  });
  for (const url of [value, value + '2']) {
    const result = await request({ kind: 'page', value: url });
    assert.equal(result.status, 200);
    assert.equal(result.data.truncated, true);
    assert.equal(result.data.text.length, 35999);
    assert.equal(result.data.text, 'A'.repeat(35999));
  }
});

test('marks provider clipping while avoiding unnecessary partial notices on an exact fit', async t => {
  const request = await server(t, {
    read: async args => ({ text: 'é'.repeat(36000), status: 200, truncated: args.url.endsWith('part') }),
  });
  for (const tail of ['full', 'part']) {
    const result = await request({ kind: 'page', value: 'https://read.example.org/' + tail });
    assert.equal(result.data.truncated, tail === 'part');
    assert.equal(result.data.text.length, 36000);
  }
});

test('HTTP reader tries another provider when all links are rejected and reports a failed ladder separately', async t => {
  const calls = [];
  const ladder = [
    { id: 'bad', enabled: () => true, async run() {
      calls.push('bad');
      return [{ title: 'Private', url: 'http://localhost/notes' }];
    } },
    { id: 'docs', enabled: () => true, async run(q) {
      calls.push('docs');
      if (q === 'no source') throw new Error('unavailable');
      return [{ title: 'Public', url: 'https://docs.example.org/report#top' }];
    } },
  ];
  const request = await server(t, { search: (q, opts) => fast.fastSearch(q, { ...opts, redis: null, ladder }) });
  const result = await request({ kind: 'search', value: 'Solar panel' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.results, [
    { title: 'Public', domain: 'docs.example.org', url: 'https://docs.example.org/report', snippet: '' },
  ]);
  assert.deepEqual(calls, ['bad', 'docs']);
  const down = await request({ kind: 'search', value: 'no source' });
  assert.equal(down.status, 502);
  assert.equal(down.data.error, 'E_PROVIDER');
  assert.deepEqual(calls, ['bad', 'docs', 'bad', 'docs']);
});

test('HTTP reader distinguishes a failed aggregate search from a successful search with no matches', async t => {
  const aggregate = require('../src/services/agents/web-search');
  t.after(() => { aggregate.resetProviders(); aggregate.clearCache(); });
  aggregate.setProviders([{ id: 'fixture', async search(q) {
    if (q === 'Solar panel') throw new Error('timeout');
    return [];
  } }]);
  const ladder = fast.LADDER.filter(r => r.id === 'free');
  const request = await server(t, { search: (q, opts) => fast.fastSearch(q, { ...opts, redis: null, ladder }) });
  const outage = await request({ kind: 'search', value: 'Solar panel' });
  assert.equal(outage.status, 502);
  assert.equal(outage.data.error, 'E_PROVIDER');
  const empty = await request({ kind: 'search', value: 'Solar collector' });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.results, []);
});

test('HTTP reader scopes both the provider call and returned links to a public site', async t => {
  const calls = [];
  const request = await server(t, { search: async (q, { domains, freshness }) => {
    calls.push({ q, domains, freshness });
    return { results: [
      { url: 'https://docs.example.org.fake.org/solar', title: 'Fuera' },
      { url: 'https://fake-docs.example.org/solar', title: 'Parecido' },
      { url: 'https://example.org/solar', title: 'Superior' },
      { url: 'https://docs.example.org/solar', title: 'Sol', date: '2026-06-01' },
      { url: 'https://sub.docs.example.org/reports', title: 'Datos', date: 'ayer' },
      { url: 'https://www.docs.example.org/latest', title: 'Actual', date: { bad: 1 } },
    ] };
  } });
  const result = await request({ kind: 'search', value: 'energía solar', site: 'Docs.Example.ORG', freshness: 'week' });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [{ q: 'energía solar', domains: ['docs.example.org'], freshness: 'week' }]);
  assert.equal(result.data.site, 'docs.example.org');
  assert.equal(result.data.freshness, 'week');
  assert.deepEqual(result.data.results.map(row => [row.title, row.date]),
    [['Sol', '2026-06-01'], ['Datos', 'ayer'], ['Actual', undefined]]);
  const sub = await request({ kind: 'search', value: 'índice', site: 'www.docs.example.org' });
  assert.deepEqual(sub.data.results.map(r => r.title), ['Actual']);
  const empty = await request({ kind: 'search', value: 'índice', site: 'missing.example.org' });
  assert.deepEqual(empty.data.results, []);
});

test('rejected search scopes are never sent to a provider or interpreted as a page', async t => {
  const request = await server(t, { search: async () => assert.fail('unexpected search'), read: async () => assert.fail('unexpected page') });
  const base = { kind: 'search', value: 'energía solar' };
  for (const site of ['127.0.0.1', 'localhost', 'solo', '127.1', 'foo.local', 'host.internal', 'privado.lan',
    'foo@example.org', 'a.com?token=test', 'example.org/report', 'https://example.org/secret', '.example.org',
    'example.org.', 'a..com', '%65xample.org', 'ex ample.org', '*.example.org', 'a.org:443', 'example-.org',
    'a'.repeat(64) + '.org', 'site:example.org', 'a.example.org#private', '', null, 4]) {
    assert.equal((await request({ ...base, site })).status, 400, String(site));
  }
  for (const field of [{ freshness: 'yesterday' }, { freshness: null }, { domains: ['example.org'] },
    { kind: 'page', value: 'https://example.org/', site: 'example.org' },
    { kind: 'page', value: 'https://example.org/', freshness: 'day' }]) {
    assert.equal((await request({ ...base, ...field })).status, 400);
  }
});
