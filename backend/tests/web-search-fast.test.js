'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const fast = require('../src/services/agents/web-search/fast-search');
const perplexity = require('../src/services/agents/web-search/providers/perplexity');
const { searchSummaryOf } = require('../src/services/agent-harness/event-stream');

const { normalizeQuery, canonicalUrl, shapeResults, allowUser, percentile, _resetForTests } = fast._internal;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function rung(id, impl, tier = 'premium') {
  return { id, tier, enabled: () => true, run: impl };
}

function hit(url, title = url) {
  return { title, url, snippet: `snippet ${title}` };
}

test.beforeEach(() => _resetForTests());

test('normalizeQuery collapses whitespace and strips Spanish question marks', () => {
  assert.equal(normalizeQuery('  ¿Qué   es\tRAG?  '), 'Qué es RAG');
  assert.equal(normalizeQuery('precio dólar hoy!!'), 'precio dólar hoy');
});

test('canonicalUrl drops tracking params, www, hash and trailing slash', () => {
  assert.equal(
    canonicalUrl('https://www.Example.com/a/b/?utm_source=x&id=7#top'),
    canonicalUrl('https://example.com/a/b?id=7'),
  );
  assert.equal(canonicalUrl('javascript:alert(1)'), null);
});

test('document identifiers survive sorting, tracking and stable repeated parameters', () => {
  const base = 'https://docs.example.org/report';
  for (const key of ['ref', 'si']) {
    const url = base + '?' + key + '=A';
    assert.notEqual(canonicalUrl(url), canonicalUrl(base + '?' + key + '=a'));
    assert.notEqual(canonicalUrl(url), canonicalUrl(base));
    assert.equal(canonicalUrl(url + '&year=2025&utm_source=feed&ref_src=test'),
      canonicalUrl(base + '?year=2025&' + key + '=A'));
  }
  assert.equal(canonicalUrl(base + '?ref=A&year=1&ref=B'), canonicalUrl(base + '?year=1&ref=A&ref=B'));
  assert.notEqual(canonicalUrl(base + '?ref=A&ref=B'), canonicalUrl(base + '?ref=B&ref=A'));
  assert.notEqual(canonicalUrl(base + '?ref=A&ref=A'), canonicalUrl(base + '?ref=A'));
  for (const host of ['youtu.be', 'www.youtube.com', 'open.spotify.com']) {
    const page = 'https://' + host + '/track/abc';
    assert.equal(canonicalUrl(page + '?si=share'), canonicalUrl(page));
  }
  const unrelated = 'https://youtube.com.example.org/catalog';
  assert.notEqual(canonicalUrl(unrelated + '?si=A'), canonicalUrl(unrelated));
});

test('site-filtered reader results keep separate ref/si documents and their original addresses', () => {
  const base = 'https://docs.example.org/survey';
  const queries = ['?year=2025&ref=A', '?ref=B&year=2025', '?si=C', '?si=D'];
  const list = [...queries, '?ref=A&year=2025&utm_campaign=email', '?si=D&fbclid=test'].map(q => hit(base + q));
  list.unshift(hit('https://blocked.docs.example.org/private'), hit(base + '?token=fixture'));
  const rows = shapeResults(list, { maxResults: 10, domains: ['docs.example.org'],
    excludeDomains: ['blocked.docs.example.org'], provider: 'fixture' });
  assert.deepEqual(rows.map(r => r.url), queries.map(q => base + q));
});

test('shapeResults dedupes, filters domains and caps per domain', () => {
  const list = [
    hit('https://a.com/1'), hit('https://www.a.com/1/'), hit('https://a.com/2'),
    hit('https://a.com/3'), hit('https://a.com/4'), hit('https://b.org/x'), hit('https://spam.net/y'),
  ];
  const out = shapeResults(list, { maxResults: 10, domains: [], excludeDomains: ['spam.net'], provider: 'p' });
  assert.deepEqual(out.map((r) => r.url), ['https://a.com/1', 'https://a.com/2', 'https://a.com/3', 'https://b.org/x']);
  assert.equal(out[0].domain, 'a.com');
  assert.match(out[0].favicon, /s2\/favicons\?sz=64&domain=a\.com/);
  const only = shapeResults(list, { maxResults: 10, domains: ['b.org'], excludeDomains: [], provider: 'p' });
  assert.deepEqual(only.map((r) => r.domain), ['b.org']);
});

test('fast premium rung answers alone; no hedge is launched', async () => {
  let secondCalled = false;
  const out = await fast.fastSearch('fast query one', {
    redis: null,
    ladder: [
      rung('p1', async () => [hit('https://one.com/a')]),
      rung('p2', async () => { secondCalled = true; return [hit('https://two.com/b')]; }),
    ],
  });
  assert.equal(out.provider, 'p1');
  assert.equal(secondCalled, false);
  assert.equal(out.results.length, 1);
  assert.equal(out.cached, false);
  assert.ok(Number.isFinite(out.latencyMs));
});

test('slow first rung is hedged: the next rung starts after hedgeMs and wins', async () => {
  let aborted = false;
  const out = await fast.fastSearch('hedge query', {
    redis: null,
    hedgeMs: 30,
    ladder: [
      rung('slow', (q, { signal }) => new Promise((resolve) => {
        const t = setTimeout(() => resolve([hit('https://slow.com/x')]), 500);
        signal.addEventListener('abort', () => { aborted = true; clearTimeout(t); resolve([]); });
      })),
      rung('quick', async () => { await sleep(5); return [hit('https://quick.com/y')]; }),
    ],
  });
  assert.equal(out.provider, 'quick');
  assert.equal(aborted, true, 'the losing in-flight request is aborted');
  assert.ok(out.latencyMs < 400, `hedged answer should be fast, got ${out.latencyMs}ms`);
  assert.ok(out.attempts.some((a) => a.id === 'slow' && a.error === 'cancelled'));
});

test('empty or failing rungs escalate immediately to the next one', async () => {
  const started = Date.now();
  const out = await fast.fastSearch('escalate query', {
    redis: null,
    hedgeMs: 5000,
    ladder: [
      rung('empty', async () => []),
      rung('broken', async () => { throw new Error('perplexity http 503'); }),
      rung('free', async () => [hit('https://free.com/z')], 'free'),
    ],
  });
  assert.equal(out.provider, 'free');
  assert.ok(Date.now() - started < 1000, 'escalation must not wait for the hedge timer');
  const broken = out.attempts.find((a) => a.id === 'broken');
  assert.equal(broken.error, 'http_5xx');
});

test('all rungs empty → empty result, not a throw; deadline bounds a hung ladder', async () => {
  const none = await fast.fastSearch('nothing query', { redis: null, ladder: [rung('e', async () => [])] });
  assert.deepEqual(none.results, []);
  assert.equal(none.provider, null);

  const started = Date.now();
  const hung = await fast.fastSearch('hung query', {
    redis: null,
    hedgeMs: 5000,
    deadlineMs: 60,
    ladder: [rung('hang', () => new Promise(() => {}))],
  });
  assert.deepEqual(hung.results, []);
  assert.ok(Date.now() - started < 1000);
});

test('memory cache serves repeats without touching providers', async () => {
  let calls = 0;
  const ladder = [rung('p', async () => { calls += 1; return [hit('https://c.com/1')]; })];
  await fast.fastSearch('cache me', { redis: null, ladder });
  const again = await fast.fastSearch('  ¿cache   me? ', { redis: null, ladder });
  assert.equal(calls, 1);
  assert.equal(again.cached, true);
  assert.equal(again.results[0].url, 'https://c.com/1');
  assert.equal(fast.getMetrics().counters.memoryHits, 1);
});

test('redis tier is read on memory miss and written after a network answer', async () => {
  const store = new Map();
  const redis = {
    get: async (k) => store.get(k),
    set: async (k, v) => { store.set(k, v); return true; },
  };
  const ladder = [rung('p', async () => [hit('https://r.com/1')])];
  await fast.fastSearch('redis query', { redis, ladder });
  assert.equal(store.size, 1);
  _resetForTests(); // wipe memory only (redis map survives)
  let providerCalled = false;
  const out = await fast.fastSearch('redis query', {
    redis,
    ladder: [rung('p', async () => { providerCalled = true; return []; })],
  });
  assert.equal(providerCalled, false);
  assert.equal(out.cached, true);
  assert.equal(out.results[0].url, 'https://r.com/1');
});

test('per-user rate limit rejects bursts but cache hits stay free', async () => {
  assert.equal(allowUser('u1', 2), true);
  assert.equal(allowUser('u1', 2), true);
  assert.equal(allowUser('u1', 2), false);
  assert.equal(allowUser('u2', 2), true);

  _resetForTests();
  const ladder = [rung('p', async (q) => [hit(`https://x.com/${encodeURIComponent(q)}`)])];
  await fast.fastSearch('first query', { redis: null, ladder, userId: 'u9', userRpm: 1 });
  const limited = await fast.fastSearch('second query', { redis: null, ladder, userId: 'u9', userRpm: 1 });
  assert.equal(limited.rateLimited, true);
  assert.deepEqual(limited.results, []);
  const cachedRepeat = await fast.fastSearch('first query', { redis: null, ladder, userId: 'u9', userRpm: 1 });
  assert.equal(cachedRepeat.cached, true);
});

test('metrics expose p50/p95 per provider without queries', async () => {
  assert.equal(percentile([10, 20, 30, 40, 100], 50), 30);
  assert.equal(percentile([10, 20, 30, 40, 100], 95), 100);
  for (const q of ['m one', 'm two', 'm three']) {
    await fast.fastSearch(q, { redis: null, ladder: [rung('pp', async () => [hit(`https://m.com/${q.length}${q}`)])] });
  }
  const m = fast.getMetrics();
  assert.equal(m.engine, 'fast-search');
  assert.equal(m.providers.pp.count, 3);
  assert.ok(Number.isFinite(m.providers.pp.p50Ms));
  assert.ok(Number.isFinite(m.network.p95Ms));
  assert.doesNotMatch(JSON.stringify(m), /m one|m two/);
  assert.ok(m.configured.includes('free'));
});

test('perplexity provider: request body, auth and result mapping', async () => {
  const prev = process.env.PERPLEXITY_API_KEY;
  process.env.PERPLEXITY_API_KEY = 'pplx-test-key';
  try {
    let seen;
    const fetchImpl = async (url, init) => {
      seen = { url, init, body: JSON.parse(init.body) };
      return {
        ok: true,
        json: async () => ({ results: [
          { title: 'Uno', url: 'https://uno.pe/a', snippet: ' hola  mundo ', date: '2026-09-20' },
          { title: 'bad', url: 'ftp://nope' },
        ] }),
      };
    };
    const out = await perplexity.search('dólar hoy', {
      fetchImpl, maxResults: 5, freshness: 'pd', locale: 'es-PE', domains: ['bcrp.gob.pe'], excludeDomains: ['spam.com'],
    });
    assert.equal(seen.url, 'https://api.perplexity.ai/search');
    assert.equal(seen.init.headers.Authorization, 'Bearer pplx-test-key');
    assert.equal(seen.body.query, 'dólar hoy');
    assert.equal(seen.body.max_results, 5);
    assert.equal(seen.body.search_recency_filter, 'day');
    assert.equal(seen.body.country, 'PE');
    assert.deepEqual(seen.body.search_domain_filter, ['bcrp.gob.pe', '-spam.com']);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0], { title: 'Uno', url: 'https://uno.pe/a', snippet: 'hola mundo', date: '2026-09-20', source: 'perplexity' });
    assert.equal(perplexity.enabled, true);
  } finally {
    if (prev === undefined) delete process.env.PERPLEXITY_API_KEY; else process.env.PERPLEXITY_API_KEY = prev;
  }
  assert.equal(perplexity.enabled, Boolean(process.env.PERPLEXITY_API_KEY || process.env.PPLX_API_KEY));
});

test('perplexity without a key makes no network call', async () => {
  const prev = process.env.PERPLEXITY_API_KEY;
  const prevAlias = process.env.PPLX_API_KEY;
  delete process.env.PERPLEXITY_API_KEY;
  delete process.env.PPLX_API_KEY;
  try {
    let called = false;
    const out = await perplexity.search('x y', { fetchImpl: async () => { called = true; } });
    assert.deepEqual(out, []);
    assert.equal(called, false);
  } finally {
    if (prev !== undefined) process.env.PERPLEXITY_API_KEY = prev;
    if (prevAlias !== undefined) process.env.PPLX_API_KEY = prevAlias;
  }
});

test('tool_result search summary carries count, latency and sources only', () => {
  const summary = searchSummaryOf('web_search', {
    provider: 'perplexity', latencyMs: 183.4, cached: false, count: 2,
    results: [
      { title: 'A', url: 'https://a.com/1', snippet: 'secret-ish snippet' },
      { title: 'B', url: 'javascript:alert(1)' },
    ],
  });
  assert.deepEqual(summary, {
    count: 2, latencyMs: 183, provider: 'perplexity', cached: false,
    sources: [{ title: 'A', url: 'https://a.com/1' }],
  });
  assert.equal(searchSummaryOf('read_url', { results: [] }), null);
  assert.equal(searchSummaryOf('web_search', 'not json'), null);
});

test('eligible results win after domain filtering, even when the first provider reports rows', async () => {
  const calls = [];
  const out = await fast.fastSearch('energía solar', {
    redis: null, domains: ['investigacion.example.org'], hedgeMs: 5000,
    ladder: [
      rung('outside', async () => { calls.push('A'); return [hit('https://otro.example.org/uno')]; }),
      rung('inside', async () => { calls.push('B'); return [hit('https://datos.investigacion.example.org/estudio')]; }),
    ],
  });
  assert.deepEqual(calls, ['A', 'B']);
  assert.equal(out.provider, 'inside');
  assert.equal(out.results[0].title, 'https://datos.investigacion.example.org/estudio');
  assert.deepEqual(out.attempts.map(a => [a.id, a.ok, a.count]), [['outside', true, 0], ['inside', true, 1]]);
});

test('malformed and unreadable hits cannot cancel a slower useful source', async () => {
  const out = await fast.fastSearch('serie comparada', { redis: null, hedgeMs: 5000, ladder: [
    rung('malformed', async () => [{ url: 'incomplete' }]),
    rung('local', async () => [hit('https://datos.internal/serie')]),
    rung('real', async () => [hit('https://estudio.example.org/serie', 'Serie pública')]),
  ] });
  assert.equal(out.provider, 'real');
  assert.equal(out.results[0]?.title, 'Serie pública');
  assert.deepEqual(out.attempts.map(a => a.ok), [false, false, true]);
});

test('an exact path and the query parameter value can differ by case', () => {
  const urls = ['https://docs.example.org/Report', 'https://docs.example.org/report',
    'https://study.example.org/?id=AB12', 'https://study.example.org/?id=ab12'];
  const rows = shapeResults(urls.map(url => hit(url)), { maxResults: 10, domains: [], excludeDomains: [], provider: 'qa' });
  assert.deepEqual(rows.map(row => row.url), urls);
});

test('a search cache must not replay a different user, eligibility filter, query or expired answer', async () => {
  let stored, calls = 0;
  const redis = { get: async () => stored, set: async (_k, v) => { stored = v; } };
  const ladder = [rung('qa', async () => [hit('https://docs.example.org/' + ++calls)])];
  const search = (userId, text, domains) => fast.fastSearch(text, { userId, redis, ladder, domains });
  const initial = await search('alice', 'región norte');
  const first = stored;
  assert.equal(initial.cached, false);
  for (const args of [['bob', 'región norte'], ['alice', 'región sur'], ['alice', 'región norte', ['docs.example.org']]]) {
    _resetForTests();
    stored = first;
    const next = await search(...args);
    assert.equal(next.cached, false);
    assert.notEqual(next.results[0].url, initial.results[0].url);
  }
  stored = { ...first, expiresAt: Date.now() - 100 };
  _resetForTests();
  assert.equal((await search('alice', 'región norte')).cached, false);
  assert.equal(calls, 5);
});

test('mutating one returned page or cached metadata cannot change a later search', async () => {
  const get = () => fast.fastSearch('serie anual', { redis: null, ladder: [
    rung('qa', async () => [hit('https://datos.example.org/annual', 'Datos')]),
  ] });
  for (let n = 0; n < 3; n++) {
    const out = await get();
    assert.equal(out.cached, n > 0);
    assert.equal(out.results[0]?.title, 'Datos');
    assert.deepEqual(out.providers, ['qa']);
    out.results[0].title = 'Nota privada de la sesión';
    out.providers.pop();
    out.results.length = 0;
  }
});

test('a corrupt cache row or failing cache writer cannot replace or reject a fresh result', async () => {
  let stored, requests = 0, fail = false;
  const redis = { async get() { return stored; }, set(_k, value) {
    if (fail) throw new Error('offline');
    stored = value;
    return Promise.resolve();
  } };
  const run = () => fast.fastSearch('materia', { redis, userId: 'analyst', ladder: [
    rung('fresh', async () => [hit('https://docs.example.org/' + ++requests)]),
  ] });
  await run();
  _resetForTests();
  stored = { ...stored, results: [hit('https://private.internal/hidden')] };
  fail = true;
  const latest = await run();
  assert.equal(latest.cached, false);
  assert.equal(latest.results[0].url, 'https://docs.example.org/2');
});

test('Stop before the provider microtask suppresses the request', async () => {
  let calls = 0;
  const parent = new AbortController();
  const { promise } = fast._internal.runWithTimeout(async () => { calls++; return [1]; }, 500, parent.signal);
  parent.abort();
  await assert.rejects(promise, { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('a filtered batch preserves the aggregate provider and rechecks all URLs before taking the requested count', async () => {
  const rows = [
    hit('https://bad.internal/a'), hit('https://noise.example.org/r'),
    hit('https://docs.example.org/una#fragment', 'a'.repeat(239) + '🌿'),
    hit('https://docs.example.org/dos', 'Resultados'),
  ];
  Object.defineProperty(rows, 'provider', { value: 'aggregate:2' });
  const out = await fast.fastSearch('mapas de vegetación', { redis: null, maxResults: 2, excludeDomains: ['noise.example.org'],
    ladder: [rung('free', async () => rows, 'free')] });
  assert.equal(out.provider, 'aggregate:2');
  assert.deepEqual(out.results.map(r => r.url), ['https://docs.example.org/una', 'https://docs.example.org/dos']);
  assert.equal(out.results[0].title, 'a'.repeat(239));
  assert.equal(out.attempts[0].count, 2);
});

test('the longer aggregate cache cannot extend a daily search after its freshness boundary', async t => {
  const aggregate = require('../src/services/agents/web-search');
  t.after(() => { aggregate.resetProviders(); aggregate.clearCache(); });
  const time = t.mock.method(Date, 'now', () => 1_750_000_000_000);
  let requests = 0;
  aggregate.setProviders([{ id: 'fixture', async search() {
    return [hit('https://energy.example.org/' + ++requests, 'Solar panel')];
  } }]);
  const run = () => fast.fastSearch('Solar panel', {
    redis: null, freshness: 'pd', userId: 'fixture', ladder: fast.LADDER.filter(r => r.id === 'free'),
  });
  assert.equal((await run()).results[0].url, 'https://energy.example.org/1');
  time.mock.mockImplementation(() => 1_750_000_089_999);
  assert.equal((await run()).cached, true);
  time.mock.mockImplementation(() => 1_750_000_090_000);
  const fresh = await run();
  assert.equal(fresh.cached, false);
  assert.equal(fresh.results[0].url, 'https://energy.example.org/2');
  assert.equal(requests, 2);
});

test('scoped aggregate searches send a site hint only where supported and filter before ranking', async t => {
  const aggregate = require('../src/services/agents/web-search');
  t.after(() => { aggregate.resetProviders(); aggregate.clearCache(); });
  const seen = [];
  aggregate.setProviders(['duckduckgo', 'brave', 'wikipedia'].map(id => ({
    id,
    async search(q, { freshness }) {
      seen.push([id, q, freshness]);
      return [
        ...Array.from({ length: 15 }, (_, i) => hit('https://other' + i + '.org/solar', 'Solar panel')),
        hit('https://docs.example.org/public', 'Solar panel measurements'),
        hit('https://help.docs.example.org/public', 'Solar panel help'),
      ];
    },
  })));
  const run = (domains, excludeDomains = []) => fast.fastSearch('Solar panel', {
    redis: null, userId: 'test', freshness: 'week', domains, excludeDomains, maxResults: 2,
    ladder: fast.LADDER.filter(r => r.id === 'free'),
  });
  const result = await run(['Docs.example.org'], ['help.docs.example.org']);
  assert.deepEqual(result.results.map(row => row.url), ['https://docs.example.org/public']);
  assert.deepEqual(seen.sort(), [
    ['brave', 'Solar panel site:docs.example.org', 'week'],
    ['duckduckgo', 'Solar panel site:docs.example.org', 'week'],
    ['wikipedia', 'Solar panel', 'week'],
  ]);
  assert.equal((await run(['www.docs.example.org'])).results.length, 0);
  const unrestricted = await aggregate.searchMany('Solar panel', { userId: 'test', freshness: 'week', maxResults: 8 });
  assert.equal(unrestricted.cached, false);
  assert.ok(unrestricted.results.some(row => row.url.includes('other')));
});

test('invalid domain policies fail closed before cache lookups or provider calls', async () => {
  let calls = 0;
  const run = (domains, excludeDomains) => fast.fastSearch('Solar panel', { domains, excludeDomains,
    redis: null, ladder: [rung('canary', async () => {
      calls++;
      return [hit('https://docs.example.org/solar')];
    })],
  });
  assert.equal((await run()).results.length, 1);
  for (const domains of [['localhost'], [null], ['bad test'], ['docs.example.org', '127.0.0.1'],
    ['public.example.org?token=fixture'], Array(21).fill('docs.example.org')]) {
    const result = await run(domains);
    assert.equal(result.invalidScope, true);
    assert.deepEqual(result.results, []);
    assert.equal((await run([], domains)).invalidScope, true);
  }
  assert.equal(calls, 1);
});

test('aggregate-only searches cannot use a cached answer from the premium ladder', async () => {
  const calls = [];
  const ladder = ['premium', 'free'].map(tier => rung(tier, async () => {
    calls.push(tier);
    return [hit('https://' + tier + '.example.org/report')];
  }, tier));
  const run = aggregateOnly => fast.fastSearch('solar report', { redis: null, userId: 'Team', ladder, aggregateOnly });
  assert.equal((await run(false)).provider, 'premium');
  assert.equal((await run(true)).provider, 'free');
  assert.equal((await run(false)).provider, 'premium');
  assert.equal((await run(true)).provider, 'free');
  assert.deepEqual(calls, ['premium', 'free']);
});
