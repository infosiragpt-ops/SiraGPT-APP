/**
 * Tests for services/agents/web-search adapter.
 *
 * Real provider calls would hit the live network and be flaky; instead
 * we swap in fake providers via webSearch.setProviders() and assert
 * adapter behaviour:
 *   - priority order (first non-empty wins)
 *   - fallback on timeout / error
 *   - cache hit/miss + cache key normalisation
 *   - normalised result shape across providers
 *   - the raw query never lands in audit-log lines
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const webSearch = require('../src/services/agents/web-search');
const auditLog = require('../src/services/agents/audit-log');
const agentTools = require('../src/services/agents/agent-tools');
const duckduckgo = require('../src/services/agents/web-search/providers/duckduckgo');

let auditCaptured = [];
const originalAudit = auditLog.audit;

beforeEach(() => {
  webSearch.resetProviders();
  webSearch.clearCache();
  auditCaptured = [];
  auditLog.audit = (rec) => { auditCaptured.push(rec); };
});

afterEach(() => {
  auditLog.audit = originalAudit;
  webSearch.resetProviders();
  webSearch.clearCache();
});

function makeProvider({ id, priority = 100, results = [], delay = 0, throws = null }) {
  return {
    id,
    name: id,
    priority,
    enabled: true,
    async search(query, opts) {
      if (delay) {
        await new Promise((r, rj) => {
          const t = setTimeout(r, delay);
          if (opts?.signal) {
            opts.signal.addEventListener('abort', () => { clearTimeout(t); rj(new Error('aborted')); });
          }
        });
      }
      if (throws) throw new Error(throws);
      return results.map((r) => ({ ...r, source: r.source || id }));
    },
  };
}

test('returns the first provider with non-empty results in priority order', async () => {
  webSearch.setProviders([
    makeProvider({ id: 'b', priority: 20, results: [{ title: 'B', url: 'https://b.test', snippet: 'b' }] }),
    makeProvider({ id: 'a', priority: 10, results: [{ title: 'A', url: 'https://a.test', snippet: 'a' }] }),
  ]);
  const out = await webSearch.search('hello', { maxResults: 5 });
  assert.equal(out.provider, 'a');
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].title, 'A');
  assert.equal(out.cached, false);
});

test('skips a provider that returns an empty list and falls through', async () => {
  webSearch.setProviders([
    makeProvider({ id: 'empty', priority: 10, results: [] }),
    makeProvider({ id: 'filled', priority: 20, results: [{ title: 'X', url: 'https://x.test', snippet: 'x' }] }),
  ]);
  const out = await webSearch.search('q');
  assert.equal(out.provider, 'filled');
  assert.equal(out.attempts.length, 2);
  assert.equal(out.attempts[0].ok, true);
  assert.equal(out.attempts[0].count, 0);
});

test('search excludes scientific providers for casual/general-web prompts', async () => {
  let scientificHit = false;
  webSearch.setProviders([
    {
      id: 'openalex',
      name: 'openalex',
      priority: 3,
      enabled: true,
      async search() {
        scientificHit = true;
        return [{ title: 'Unrelated academic paper', url: 'https://doi.org/nope', snippet: 'paper', source: 'openalex' }];
      },
    },
    makeProvider({ id: 'duckduckgo', priority: 10, results: [{ title: 'AI news today', url: 'https://news.test/ai', snippet: 'latest ai news' }] }),
  ]);

  const out = await webSearch.search('últimas noticias inteligencia artificial', { maxResults: 5 });
  assert.equal(scientificHit, false, 'OpenAlex/Crossref tier must not run for casual news prompts');
  assert.equal(out.provider, 'duckduckgo');
  assert.equal(out.results[0].url, 'https://news.test/ai');
});

test('search includes scientific providers for explicit research prompts', async () => {
  let scientificHit = false;
  webSearch.setProviders([
    {
      id: 'openalex',
      name: 'openalex',
      priority: 3,
      enabled: true,
      async search() {
        scientificHit = true;
        return [{ title: 'Cancer study', url: 'https://doi.org/study', snippet: 'study', source: 'openalex' }];
      },
    },
    makeProvider({ id: 'duckduckgo', priority: 10, results: [{ title: 'Cancer overview', url: 'https://web.test/cancer', snippet: 'overview' }] }),
  ]);

  const out = await webSearch.search('estudios sobre cáncer', { maxResults: 5 });
  assert.equal(scientificHit, true, 'scientific tier should run for research prompts');
  assert.equal(out.provider, 'openalex');
});

test('falls through when a provider throws', async () => {
  webSearch.setProviders([
    makeProvider({ id: 'broken', priority: 10, throws: 'http 500 from upstream' }),
    makeProvider({ id: 'ok', priority: 20, results: [{ title: 'T', url: 'https://t.test', snippet: 't' }] }),
  ]);
  const out = await webSearch.search('q');
  assert.equal(out.provider, 'ok');
  assert.equal(out.attempts[0].ok, false);
  // Errors are bucketed into a fixed enum — raw upstream text never leaks.
  assert.equal(out.attempts[0].error, 'http_5xx');
});

test('audit-log never leaks query text via upstream error messages', async () => {
  const secretish = 'patient-record-XYZ-9999';
  // Provider that throws the kind of error node-fetch produces — with
  // the full request URL (containing the raw query) baked into the
  // message. The adapter MUST classify this away before auditing.
  webSearch.setProviders([
    {
      id: 'leaky', name: 'leaky', priority: 10,
      async search(q) {
        throw new Error(`request to https://api.example.com/search?q=${encodeURIComponent(q)} failed, reason: connect ECONNREFUSED`);
      },
    },
    {
      id: 'also-leaky', name: 'also-leaky', priority: 20,
      async search(q) {
        throw new Error(`network error fetching https://other.example.com/?q=${encodeURIComponent(q)}`);
      },
    },
  ]);
  const out = await webSearch.search(secretish);
  assert.deepEqual(out.results, []);
  assert.equal(out.provider, null);
  // Assert no attempt error string contains the raw query.
  for (const a of out.attempts) {
    assert.equal(String(a.error || '').includes(secretish), false, 'raw query leaked in attempts');
  }
  // And the audit record stringified must not contain it either.
  assert.equal(auditCaptured.length, 1);
  const dump = JSON.stringify(auditCaptured[0]);
  assert.equal(dump.includes(secretish), false, 'raw query leaked into audit log via upstream error');
});

test('falls through when a provider exceeds the per-provider timeout', async () => {
  webSearch.setProviders([
    makeProvider({ id: 'slow', priority: 10, delay: 1000, results: [{ title: 'late', url: 'https://late.test', snippet: '' }] }),
    makeProvider({ id: 'fast', priority: 20, results: [{ title: 'fast', url: 'https://fast.test', snippet: '' }] }),
  ]);
  const out = await webSearch.search('q', { timeoutMs: 100 });
  assert.equal(out.attempts[0].ok, false, `expected slow provider to fail, attempts=${JSON.stringify(out.attempts)}`);
  assert.match(out.attempts[0].error || '', /timeout|aborted/);
  assert.equal(out.provider, 'fast');
});

test('returns an empty result set (not 500) when every provider fails or is empty', async () => {
  webSearch.setProviders([
    makeProvider({ id: 'empty', priority: 10, results: [] }),
    makeProvider({ id: 'broken', priority: 20, throws: 'down' }),
  ]);
  const out = await webSearch.search('q');
  assert.deepEqual(out.results, []);
  assert.equal(out.provider, null);
  assert.equal(out.cached, false);
});

test('caches by (query, locale) and the second call returns cached=true', async () => {
  let calls = 0;
  webSearch.setProviders([
    {
      id: 'count',
      name: 'count',
      priority: 10,
      async search() {
        calls++;
        return [{ title: 'X', url: 'https://x.test', snippet: 'x', source: 'count' }];
      },
    },
  ]);
  const first = await webSearch.search(' Hello ', { locale: 'es-ES' });
  assert.equal(first.cached, false);
  assert.equal(calls, 1);
  // Different casing + surrounding whitespace should hit the same key.
  const second = await webSearch.search('hello', { locale: 'es-es' });
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
  // Different locale → different bucket.
  const third = await webSearch.search('hello', { locale: 'en' });
  assert.equal(third.cached, false);
  assert.equal(calls, 2);
});

test('searchMany threads freshness + includeNews through to providers', async () => {
  let received = null;
  webSearch.setProviders([
    {
      id: 'recorder',
      name: 'recorder',
      priority: 10,
      async search(query, opts) {
        received = { ...opts };
        return [{
          title: 'quantum computing breakthrough 2026',
          url: 'https://r.test',
          snippet: 'quantum computing breakthrough coverage',
          source: 'recorder',
        }];
      },
    },
  ]);
  await webSearch.searchMany('quantum computing breakthrough', {
    freshness: 'pw',
    includeNews: true,
  });
  assert.ok(received, 'provider.search should have been invoked');
  assert.equal(received.freshness, 'pw');
  assert.equal(received.includeNews, true);
});

test('searchMany freshness/news calls use distinct cache buckets from plain calls', async () => {
  let calls = 0;
  webSearch.setProviders([
    {
      id: 'count',
      name: 'count',
      priority: 10,
      async search() {
        calls++;
        return [{
          title: 'recent ai news roundup 2026',
          url: 'https://x.test',
          snippet: 'recent ai news roundup coverage',
          source: 'count',
        }];
      },
    },
  ]);
  // Fresh call primes one bucket.
  const fresh = await webSearch.searchMany('recent ai news roundup', { freshness: 'pw' });
  assert.equal(fresh.cached, false);
  assert.equal(calls, 1);
  // Plain call (no freshness) must be a cache MISS — different key.
  const plain = await webSearch.searchMany('recent ai news roundup', {});
  assert.equal(plain.cached, false);
  assert.equal(calls, 2);
  // A second plain call is a HIT (no-freshness key is stable / byte-identical).
  const plainAgain = await webSearch.searchMany('recent ai news roundup', {});
  assert.equal(plainAgain.cached, true);
  assert.equal(calls, 2);
  // A second fresh call is also a HIT on its own bucket.
  const freshAgain = await webSearch.searchMany('recent ai news roundup', { freshness: 'pw' });
  assert.equal(freshAgain.cached, true);
  assert.equal(calls, 2);
});

test('normalises results to {title,url,snippet,source} and caps maxResults', async () => {
  webSearch.setProviders([
    makeProvider({
      id: 'multi',
      priority: 10,
      results: [
        { title: 'A', url: 'https://a.test', snippet: 'a' },
        { title: 'B', url: 'https://b.test', snippet: 'b' },
        { title: 'C', url: 'https://c.test', snippet: 'c' },
      ],
    }),
  ]);
  const out = await webSearch.search('q', { maxResults: 2 });
  assert.equal(out.results.length, 2);
  for (const r of out.results) {
    assert.equal(typeof r.title, 'string');
    assert.equal(typeof r.url, 'string');
    assert.equal(typeof r.snippet, 'string');
    assert.equal(r.source, 'multi');
  }
});

test('audit-log emits provider + queryLen but NOT the raw query', async () => {
  webSearch.setProviders([
    makeProvider({ id: 'a', priority: 10, results: [{ title: 'A', url: 'https://a.test', snippet: 'a' }] }),
  ]);
  const secretish = 'super-secret-payload-1234';
  await webSearch.search(secretish);
  assert.equal(auditCaptured.length, 1);
  const rec = auditCaptured[0];
  assert.equal(rec.event, 'web_search');
  assert.equal(rec.provider, 'a');
  assert.equal(rec.queryLen, secretish.length);
  // Stringify the whole record and assert the query string itself
  // never appears anywhere in it.
  const dump = JSON.stringify(rec);
  assert.equal(dump.includes(secretish), false, 'raw query leaked into audit log');
});

test('empty query short-circuits without touching providers', async () => {
  let touched = false;
  webSearch.setProviders([
    {
      id: 'spy', name: 'spy', priority: 10,
      async search() { touched = true; return []; },
    },
  ]);
  const out = await webSearch.search('   ');
  assert.deepEqual(out.results, []);
  assert.equal(out.provider, null);
  assert.equal(touched, false);
});

test('web_search tool returns structured JSON with normalised shape', async () => {
  webSearch.setProviders([
    makeProvider({ id: 't', priority: 10, results: [{ title: 'Tool', url: 'https://t.test', snippet: 'tool' }] }),
  ]);
  const obs = await agentTools.web_search.handler({ query: 'tool news', maxResults: 3 });
  assert.equal(obs.provider, 'aggregate:1');
  assert.deepEqual(obs.providers, ['t']);
  assert.equal(obs.count, 1);
  assert.equal(obs.results[0].url, 'https://t.test');
  assert.equal(Array.isArray(obs.attempts), true);
});

test('web_search tool rejects missing query with a structured error', async () => {
  const obs = await agentTools.web_search.handler({});
  assert.equal(obs.error, 'missing "query"');
});

test('DuckDuckGo provider parses instant-answer topics', () => {
  const rows = duckduckgo._internal.parseInstantAnswer({
    AbstractText: 'Privacy-focused search engine.',
    AbstractURL: 'https://duckduckgo.com/about',
    Heading: 'DuckDuckGo',
    RelatedTopics: [
      { Text: 'DuckDuckGo - Search engine', FirstURL: 'https://duckduckgo.com/' },
    ],
  }, 5);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, 'DuckDuckGo');
  assert.equal(rows[0].source, 'duckduckgo');
  assert.equal(rows[1].url, 'https://duckduckgo.com/');
});

test('DuckDuckGo provider parses organic HTML results and unwraps redirect URLs', () => {
  const html = `
    <div class="result">
      <a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.com%2Farticle%3Fx%3D1&amp;rut=abc">
        Example <b>Article</b>
      </a>
      <a class="result__snippet">A useful &amp; current result.</a>
    </div>
    <div class="result">
      <a class="result__a" href="javascript:alert(1)">Bad</a>
    </div>
  `;

  const rows = duckduckgo._internal.parseHtmlResults(html, 5);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Example Article');
  assert.equal(rows[0].url, 'https://example.com/article?x=1');
  assert.equal(rows[0].snippet, 'A useful & current result.');
  assert.equal(rows[0].source, 'duckduckgo');
});

test('LRU evicts oldest beyond capacity', () => {
  const c = new webSearch._LruTtlCache({ max: 2, ttlMs: 60000 });
  c.set('a', null, { results: [{}], provider: 'x' });
  c.set('b', null, { results: [{}], provider: 'x' });
  c.set('c', null, { results: [{}], provider: 'x' });
  assert.equal(c.get('a', null), null, 'oldest "a" was evicted');
  assert.notEqual(c.get('b', null), null);
  assert.notEqual(c.get('c', null), null);
});

test('TTL expiry drops stale entries on read', async () => {
  const c = new webSearch._LruTtlCache({ max: 10, ttlMs: 20 });
  c.set('q', null, { results: [{}], provider: 'x' });
  assert.notEqual(c.get('q', null), null);
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(c.get('q', null), null);
});

for (const strategy of ['search', 'searchMany']) {
  test(strategy + ' scopes cache keys to exact account IDs and structured search options', async () => {
    let requests = 0;
    webSearch.setProviders([{
      id: 'fixture',
      async search() { return [{ title: 'Solar panel ' + ++requests, url: 'https://energy.example.org/report' }]; },
    }]);
    const run = (userId, opts = {}) => webSearch[strategy]('Solar panel', { userId, locale: 'es-PE', ...opts });
    const original = await run('TeamA');
    assert.equal(original.results[0].title, 'Solar panel 1');
    assert.equal((await run('TeamA')).cached, true);
    const other = await run('teama');
    assert.equal(other.cached, false);
    assert.equal(other.results[0].title, 'Solar panel 2');
    assert.equal((await run('TeamA', { maxResults: 2 })).cached, false);
    assert.equal((await run('TeamA', { freshness: 'pd' })).cached, false);
    assert.equal((await run('TeamA', { locale: 'es-PE|f=pd' })).cached, false);
    assert.equal((await run('TeamA', { locale: 'es-pe' })).results[0].title, 'Solar panel 1');
  });

  test(strategy + ' hands out isolated result rows and provider lists', async () => {
    webSearch.setProviders([makeProvider({ id: 'test', results: [
      { title: 'Solar panel', url: 'https://energy.example.org/report', snippet: 'Report' },
    ] })]);
    const run = () => webSearch[strategy]('Solar panel', { userId: 'fixture' });
    const fresh = await run();
    fresh.results[0].title = 'Edited';
    fresh.providers?.push('extra');
    const cached = await run();
    assert.equal(cached.results[0].title, 'Solar panel');
    if (cached.providers) assert.deepEqual(cached.providers, ['test']);
    cached.results[0].snippet = 'Modified';
    cached.providers?.splice(0);
    const repeat = await run();
    assert.equal(repeat.results[0].snippet, 'Report');
    if (repeat.providers) assert.deepEqual(repeat.providers, ['test']);
  });
}

test('aggregate results keep distinct report IDs, path case and date hints while coalescing tracking URLs', async () => {
  const paths = ['reports/A', 'reports/a', 'report?id=1', 'report?id=2', 'report?id=1&utm_medium=feed'];
  webSearch.setProviders([makeProvider({ id: 'docs', results: paths.map((path) => ({
    title: 'Solar panel', url: 'https://example.org/' + path, date: '2025-03-12',
  })) })]);
  const found = await webSearch.searchMany('Solar panel');
  assert.equal(found.results.length, 4);
  assert.ok(found.results.every(r => r.date === '2025-03-12'));
});

test('the aggregate keeps ref and si identities across providers without returning tracking duplicates', async () => {
  const base = 'https://docs.example.org/survey';
  const rows = queries => queries.map(q => ({ title: 'Solar report', url: base + q }));
  const main = ['?year=2025&ref=A', '?ref=B&year=2025', '?si=C', '?si=D'];
  webSearch.setProviders([
    makeProvider({ id: 'public', results: rows(main) }),
    makeProvider({ id: 'copy', results: [
      ...rows(['?ref=A&year=2025&utm_campaign=email', '?si=D&fbclid=test']),
      { url: 'https://blocked.docs.example.org/survey', title: 'Solar report' },
    ] }),
  ]);
  const opts = { domains: ['docs.example.org'], excludeDomains: ['blocked.docs.example.org'] };
  const found = await webSearch.searchMany('Solar report', opts);
  assert.equal(found.results.length, 4);
  assert.deepEqual(new Set(found.results.map(r => r.url)), new Set(main.map(q => base + q)));
  assert.deepEqual((await webSearch.searchMany('Solar report', opts)).results, found.results);
  assert.doesNotMatch(JSON.stringify(auditCaptured), /ref=|si=|Solar report|year=|docs\.example/);
});

test('single, unscoped and filtered aggregates reject private links and clean fields before caching', async () => {
  const safe = 'https://docs.example.org/solar?ref=report';
  webSearch.setProviders([makeProvider({ id: 'fixture', results: [
    { url: 'http://localhost/reports', title: 'Solar report' },
    { url: 'https://docs.example.org/reports?token=fixtureValue', title: 'Solar report' },
    { url: safe + '#fragment', title: 'Solar report ?access_token=fixtureValue',
      snippet: 'Solar report ?password=fixtureValue', date: '2025-04-08' },
  ] })]);
  for (const run of [
    () => webSearch.search('Solar report'),
    () => webSearch.searchMany('Solar report'),
    () => webSearch.searchMany('Solar report', { domains: ['docs.example.org'] }),
  ]) {
    const current = await run();
    assert.deepEqual(current.results.map(r => r.url), [safe]);
    assert.match(current.results[0].title, /Solar report/);
    assert.equal(current.results[0].date, '2025-04-08');
    assert.doesNotMatch(JSON.stringify(current), /fixtureValue|localhost|#fragment/);
    const cached = await run();
    assert.equal(cached.cached, true);
    assert.deepEqual(cached.results, current.results);
  }
  assert.doesNotMatch(JSON.stringify(auditCaptured), /fixtureValue|Solar report|ref=|docs\.example/);
});

test('chat and harness searches reject malformed site filters and use the same public scope', async () => {
  const tool = require('../src/services/agent-harness/tools/web-search-tool').buildWebSearchTool();
  const args = { query: 'Solar panel', site: 'docs.example.org', freshness: 'week' };
  let calls = 0;
  webSearch.setProviders([{ id: 'test', async search() {
    calls++;
    return [
      { title: 'Solar panel', url: 'https://outside.example.org/' },
      { title: 'Solar panel', url: 'https://docs.example.org/reference' },
    ];
  } }]);
  assert.equal((await agentTools.web_search.handler({ query: args.query, domains: ['127.0.0.1'] })).error, 'invalid_search_scope');
  assert.equal((await agentTools.web_search.handler({ query: args.query, domains: 'example.org' })).error, 'invalid_search_scope');
  assert.equal((await tool.execute({ ...args, site: 'example.org/login' })).error, 'E_PARAMS');
  assert.equal(calls, 0);
  assert.equal(tool.inputSchema.safeParse(args).success, true);
  const scoped = await tool.execute(args, { userId: 'Owner' });
  assert.deepEqual(scoped.results.map(r => r.url), ['https://docs.example.org/reference']);
  const fromChat = await agentTools.web_search.handler({ query: args.query, domains: [args.site] }, { userId: 'Owner' });
  assert.deepEqual(fromChat.results.map(r => r.url), ['https://docs.example.org/reference']);
});
