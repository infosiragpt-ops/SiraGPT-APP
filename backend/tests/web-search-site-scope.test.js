'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PassThrough } = require('node:stream');
const search = require('../src/services/agents/web-search');
const fast = require('../src/services/agents/web-search/fast-search');
const { enrichWithWebSearch } = require('../src/orchestration/gateway-adapter');
const { searchFreshContext } = require('../src/orchestration/web-search-tools');

const allowed = ['docs.example.org', 'guides.docs.example.org'];
const outside = ['other.example.org', 'old.docs.example.org', 'notdocs.example.org'];
const hits = [...outside, ...allowed].map(host => ({
  title: 'Panel solar ' + host, url: 'https://' + host + '/guia', snippet: 'Panel solar de prueba.',
}));
const operators = 'site:docs.example.org -site:old.docs.example.org';
const query = 'Panel solar';
const domains = ['docs.example.org'];
const excludeDomains = ['old.docs.example.org'];
const hosts = rows => rows.map(row => new URL(row.url).hostname).sort();
let requests, userId;
beforeEach(t => {
  // clearCache resets the local tiers only. A shared Redis in CI can still
  // serve another test's query. Keep one fresh owner per test, including
  // the Chat/Coding pair that deliberately exercises a same-owner hit.
  userId = 'fixture-' + randomUUID();
  requests = [];
  t.mock.method(require('../src/services/agents/audit-log'), 'audit', () => {});
  search.setProviders([{ id: 'fixture', async search(q) { requests.push(q); return hits; } }]);
});
afterEach(() => {
  search.resetProviders();
  search.clearCache();
  fast._internal._resetForTests();
});

test('Chat and Coding advertise both site filters under a strict schema and dispatch them to the real adapter', async () => {
  const { baseWebTools } = require('../src/services/agentic-chat-stream')._internal;
  const { codingTools } = require('../src/services/codex/chat-coding-workspace');
  const { dispatchTool } = require('../src/services/react-agent');
  const researchTools = baseWebTools();
  for (const tools of [researchTools, codingTools({ researchTools })]) {
    const schema = tools.find(t => t.name === 'web_search').parameters;
    assert.equal(schema.additionalProperties, false);
    const run = args => dispatchTool(tools, 'web_search', { query, ...args }, { userId });
    const out = await run({ domains, excludeDomains });
    assert.equal(out.error, undefined);
    assert.deepEqual(hosts(out.result.results), allowed);
    for (const key of ['domains', 'excludeDomains']) {
      assert.equal(schema.properties[key].maxItems, 20);
      assert.match((await run({ [key]: 'docs.example.org' })).error, /invalid_tool_args/);
      assert.match((await run({ [key]: Array(21).fill(domains[0]) })).error, /invalid_tool_args/);
    }
    assert.match((await run({ fake: true })).error, /invalid_tool_args/);
  }
  assert.equal(requests.length, 1);
});

for (const coding of [false, true]) {
  test((coding ? 'Coding' : 'Chat') + ' keeps user scope when a model rewrites the query and omits the sites', async () => {
    const { runAgenticChat } = require('../src/services/agentic-chat-stream');
    const calls = [];
    const openai = { chat: { completions: { async create(req) {
      calls.push(structuredClone(req));
      const [name, args] = calls.length === 1
        ? ['web_search', { query }]
        : ['finalize', { answer: 'Consulta de prueba.' }];
      return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
        { id: 'fixture-' + calls.length, type: 'function', function: { name, arguments: JSON.stringify(args) } },
      ] } }] };
    } } } };
    const res = new PassThrough();
    res.setHeader = () => {};
    res.resume();
    try {
      await runAgenticChat({
        openai, model: 'gpt-4o', provider: 'OpenAI', res, maxSteps: 2, history: [],
        userQuery: 'Busca en la web información de panel solar ' + operators,
        toolContext: { userId, chatId: 'fixture-chat', permission: 'workspace',
          ...(coding ? { codingWorkspace: { projectId: 'fixture-project' } } : {}) },
      });
      const observation = calls[1].messages.find(m => m.role === 'tool').content;
      assert.deepEqual(hosts(JSON.parse(observation).results), allowed);
      assert.equal(requests.length, 1);
    } finally { res.destroy(); }
  });
}

test('sources and numbered model context filter before counting and slicing, even for a provider ignoring operators', async () => {
  const result = await enrichWithWebSearch('¿Panel solar? ' + operators, {
    env: { SIRAGPT_WEBSEARCH_MAX_SOURCES_DEDICATED: '2', SIRAGPT_WEBSEARCH_PROMPT_SOURCES: '1' },
    mode: 'dedicated', freeSearch: { searchMany: async (q, opts) => {
      requests.push(opts);
      return { provider: 'fixture', results: hits };
    } },
  });
  assert.deepEqual(hosts(result.sources), allowed);
  assert.deepEqual(requests[0].domains, domains);
  assert.deepEqual(requests[0].excludeDomains, excludeDomains);
  assert.deepEqual(result.sources.map(r => r.contextIncluded), [true, false]);
  assert.match(result.block, /\[1\].*https:\/\/docs\.example\.org\/guia/);
  assert.doesNotMatch(result.block, /https:\/\/(old\.|notdocs|other|guides)/);
  assert.equal(Object.values(result.sourceConfidence).reduce((n, v) => n + v, 0), 2);
});

test('zero eligible results never broaden the query or create a citation, direct reader selections remain exact', async () => {
  const outcomes = [];
  const opts = { env: {}, mode: 'dedicated', freeSearch: search, onOutcome: value => outcomes.push(value) };
  assert.equal(await enrichWithWebSearch('Panel solar site:none.example.org', opts), null);
  assert.deepEqual(outcomes, ['empty']);
  const url = hits[0].url;
  const direct = await enrichWithWebSearch(operators + '\nFuente ' + url, { ...opts, directUrlGrounding: true, readerOnly: true,
    webFetch: async ({ url }) => ({ status: 200, url, text: 'Lectura de la página seleccionada.' }),
  });
  assert.deepEqual(direct.sources.map(row => row.url), [url]);
  assert.equal(requests.length, 1);
});

test('all sequential providers enforce the actual returned host even without native operator support', async t => {
  const perplexity = require('../src/services/agents/web-search/providers/perplexity');
  t.mock.getter(perplexity, 'enabled', () => true);
  t.mock.method(perplexity, 'search', async () => hits);
  for (const [provider, field] of [['perplexity', 'PPLX_API_KEY'], ['tavily', 'TAVILY_API_KEY'],
    ['exa', 'EXA_API_KEY'], ['firecrawl', 'FIRECRAWL_API_KEY'], ['searxng', 'SEARXNG_URL']]) {
    const result = await searchFreshContext(query + ' ' + operators, {
      env: { [field]: 'fixture' }, disableFreeTier: true,
      fetchImpl: async () => ({ ok: true, json: async () => ({ results: hits }) }),
    });
    assert.equal(result.provider, provider);
    assert.deepEqual(hosts(result.results), allowed, provider);
  }
});

for (const [name, run] of [['sequential', search.search], ['aggregate', search.searchMany], ['fast', fast.fastSearch]]) {
  test(name + ' isolates scope caches, intersects channel filters and handles negations and quoted literals', async () => {
    const lookup = (q, opts) => run(q, { redis: null, userId, ...opts });
    const results = async (q, opts) => hosts((await lookup(q, opts)).results);
    const raw = query + ' ' + operators;
    assert.deepEqual(await results(query), hosts(hits));
    assert.deepEqual(await results(raw), allowed);
    const cached = await lookup(raw);
    assert.equal(cached.cached, true);
    if (name === 'fast') assert.equal(cached.query, raw);
    assert.deepEqual(await results(raw, { domains: [allowed[1]] }), [allowed[1]]);
    assert.deepEqual(await results(query + ' -site:docs.example.org'), ['notdocs.example.org', 'other.example.org']);
    assert.deepEqual(await results(query + ' site:other.example.org OR site:docs.example.org -site:old.docs.example.org'), [...allowed, outside[0]]);
    assert.deepEqual(await results('¿"Panel solar" SITE:Docs.Example.org, -site:old.docs.example.org?'), allowed);
    for (const literal of ['"site:docs.example.org"', '«-site:docs.example.org»', '`site:docs.example.org`']) {
      assert.deepEqual(await results(query + ' ' + literal), hosts(hits), literal);
    }
    const before = requests.length;
    for (const [q, opts] of [[query + ' site:localhost'], [raw, { domains: ['other.example.org'] }],
      [query + ' site:docs.example.org -site:example.org'], [query + ' site:docs.example.org/path']]) {
      assert.deepEqual(await results(q, opts), []);
    }
    assert.equal(requests.length, before);
  });
}

test('operators are separate from quoted examples, possessives, literal code and words containing site:', () => {
  const { resolveSearchScope } = require('../src/services/web/search-scope');
  for (const text of ['“uso de site:example.org”', '«usa -site:example.org»', "'usa site:example.org',",
    '```js\nsite:example.org\n```', 'website:example.org', 'display 8"', "O'Brien", "students' notes"]) {
    const scope = resolveSearchScope(text + ' site:"Docs.example.org" -SITE:«old.docs.example.org».');
    assert.deepEqual(scope.domains, domains, text);
    assert.deepEqual(scope.excludeDomains, excludeDomains, text);
  }
  const idn = resolveSearchScope('panel solar (site:energía.example.org O site:docs.example.org)');
  assert.deepEqual(idn.domains, [new URL('https://energía.example.org').hostname, ...domains]);
  assert.equal(idn.query, 'panel solar');
  assert.equal(resolveSearchScope(Array.from({ length: 21 }, (_, i) => 'site:a' + i + '.example.org').join(' ')), null);
});

test('scope after the fast query length cap isolates simultaneous requests and respects narrower tool filters', async () => {
  const long = query + ' '.repeat(2) + 'energía '.repeat(65);
  const args = { userId };
  const [broad, narrowed, denied] = await Promise.all([
    fast.fastSearch(long, args),
    fast.fastSearch(long + operators, args),
    fast.fastSearch(long + operators, { ...args, domains: ['other.example.org'] }),
  ]);
  assert.deepEqual(hosts(broad.results), hosts(hits));
  assert.deepEqual(hosts(narrowed.results), allowed);
  assert.deepEqual(denied.results, []);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(q => q.length <= 400));
});

test('a narrowed turn cannot be broadened by later tool arguments or stale filters from a previous turn', async () => {
  const { baseWebTools } = require('../src/services/agentic-chat-stream')._internal;
  const { dispatchTool } = require('../src/services/react-agent');
  const ctx = { userId };
  const narrowed = baseWebTools('Panel solar ' + operators);
  const lookup = (tools, args) => dispatchTool(tools, 'web_search', { query, ...args }, ctx);
  const result = await lookup(narrowed, { domains: ['example.org'] });
  assert.deepEqual(hosts(result.result.results), allowed);
  assert.equal(result.result.cached, false);
  const repeat = await lookup(narrowed, {});
  assert.equal(repeat.result.cached, true);
  assert.deepEqual(hosts(repeat.result.results), allowed);
  const invalid = await lookup(narrowed, { domains: ['other.example.org'] });
  assert.equal(invalid.result.error, 'invalid_search_scope');
  const conflicting = await lookup(narrowed, { query: query + ' site:other.example.org' });
  assert.equal(conflicting.result.error, 'invalid_search_scope');
  assert.equal(requests.length, 1);
  const next = await lookup(baseWebTools('Otra pregunta'), {});
  assert.deepEqual(hosts(next.result.results), hosts(hits));
  assert.equal(next.result.cached, false);
  assert.equal(requests.length, 2);
});

test('typed filters never cause an additional paid request when the provider offers only unrelated links', async () => {
  let calls = 0;
  const result = await searchFreshContext(query + ' ' + operators, {
    env: { TAVILY_API_KEY: 'fixture', EXA_API_KEY: 'fixture' },
    fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ results: hits.slice(0, 3) }) }; },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result.results, []);
  assert.equal(result.responded, 1);
});

test('scope does not authorize a search when vetoed or stopped, and preserves direct provider filtering', async () => {
  const opts = { mode: 'dedicated', env: {}, freeSearch: search };
  assert.equal(await enrichWithWebSearch('Responde sin buscar en la web ' + operators, opts), null);
  const signal = AbortSignal.abort();
  for (const run of [search.search, search.searchMany, fast.fastSearch, searchFreshContext]) {
    await assert.rejects(run(query + ' ' + operators, { ...opts, signal }), { name: 'AbortError' });
  }
  assert.equal(requests.length, 0);
  const { tavilySearch } = require('../src/orchestration/web-search-tools');
  const out = await tavilySearch(query + ' ' + operators, {
    env: { TAVILY_API_KEY: 'fixture' }, fetchImpl: async (url, { body }) => {
      const fields = JSON.parse(body);
      assert.deepEqual(fields.include_domains, domains);
      assert.deepEqual(fields.exclude_domains, excludeDomains);
      assert.equal(fields.query, query);
      return { ok: true, json: async () => ({ results: hits }) };
    },
  });
  assert.deepEqual(hosts(out.results), allowed);
});
