'use strict';

/**
 * Búsqueda rápida — the default low-latency web search engine for agents.
 *
 * One call returns ranked, de-duplicated, structured results (title, url,
 * snippet, date, domain, favicon) as fast as the fastest configured provider
 * can answer:
 *
 *   1. Normalise the query and consult the two-tier cache (in-process LRU,
 *      then Redis when REDIS_URL is set). Hits answer in microseconds and do
 *      not count against the per-user rate limit.
 *   2. Race a provider ladder with *hedging*: the first rung starts at once;
 *      if it has not answered within `hedgeMs` (800 ms) the next rung starts
 *      in parallel, and an empty/failed rung escalates immediately. The first
 *      answer with at least one eligible public hit wins. Only then stop
 *      the other in-flight requests.
 *      Ladder: Perplexity Search → Brave → Tavily → Exa (each only when its
 *      key exists) → the free key-less aggregate (DuckDuckGo, Wikipedia,
 *      Stack Exchange…, via web-search.searchMany) which is always last.
 *   3. Canonicalise URLs (tracking params, www, trailing slash), drop
 *      duplicates, apply domain allow/deny filters and a per-domain cap.
 *   4. Record latency per provider (ring buffer → p50/p95) for
 *      GET /api/admin/health/web-search, and audit without the raw query.
 *
 * The academic multi-database path (task-tools web_search → runAgenticBatch)
 * is intentionally separate: that is deep research, this is the fast lookup.
 */

const { createHash } = require('node:crypto');
const { publicAddress } = require('../../web/public-target');
const auditLog = require('../audit-log');
const perplexity = require('./providers/perplexity');
const brave = require('./providers/brave');

const { normalizeDomainList, resolveSearchScope, siteAllowed, providerQuery } = require('../../web/search-scope');
const { canonicalUrl, readable, resultFields } = require('./result-identity');
const { createSearchFlights } = require('./search-flights');
const { runWithTimeout } = require('./provider-deadline');
const flights = createSearchFlights();
const lookups = createSearchFlights();

const HEDGE_MS = Number.parseInt(process.env.SIRAGPT_FAST_SEARCH_HEDGE_MS || '', 10) || 800;
const PREMIUM_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_FAST_SEARCH_PROVIDER_TIMEOUT_MS || '', 10) || 2500;
const FREE_TIMEOUT_MS = Number.parseInt(process.env.SIRAGPT_FAST_SEARCH_FREE_TIMEOUT_MS || '', 10) || 3000;
const DEADLINE_MS = Number.parseInt(process.env.SIRAGPT_FAST_SEARCH_DEADLINE_MS || '', 10) || 6000;
const USER_RPM = Number.parseInt(process.env.SIRAGPT_FAST_SEARCH_USER_RPM || '', 10) || 60;
const MEMORY_MAX = 500;
const METRIC_SAMPLES = 500;
const REDIS_GET_BUDGET_MS = 120;
const PER_DOMAIN_CAP = 3;

// ── query + url normalisation ───────────────────────────────────────────
function normalizeQuery(query, limit = 400) {
  return String(query || '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[¿¡\s]+/, '')
    .replace(/[?!.\s]+$/, '')
    .slice(0, limit);
}

function shapeResults(list, { maxResults, domains, excludeDomains, provider }, status) {
  const seen = new Set();
  const perDomain = new Map();
  const out = [];
  for (const r of Array.isArray(list) ? list.slice(0, 120) : []) {
    if (!r || typeof r.url !== 'string' || typeof r.title !== 'string') continue;
    const url = publicAddress(r.url);
    if (!url) continue;
    const canon = canonicalUrl(url.href);
    if (!canon || seen.has(canon)) continue;
    const domain = url.hostname.replace(/^www\./, '');
    if (!domain) continue;
    if (status) status.public = true;
    if (!siteAllowed(url.hostname, domains, excludeDomains)) continue;
    const used = perDomain.get(domain) || 0;
    // Explicit allow-lists mean the caller wants that site: no diversity cap.
    if (!domains.length && used >= PER_DOMAIN_CAP) continue;
    seen.add(canon);
    perDomain.set(domain, used + 1);
    out.push({
      ...resultFields(r, url, provider),
      domain,
      favicon: `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(domain)}`,
    });
    if (out.length >= maxResults) break;
  }
  return out;
}

// ── provider ladder ─────────────────────────────────────────────────────
async function tavilySearch(query, { maxResults, freshness, domains, excludeDomains, signal, fetchImpl = globalThis.fetch }) {
  const key = String(process.env.TAVILY_API_KEY || '').trim();
  if (!key) return [];
  const days = { pd: 1, day: 1, pw: 7, week: 7, pm: 31, month: 31, py: 365, year: 365 }[String(freshness || '').toLowerCase()];
  const res = await fetchImpl('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      query,
      max_results: Math.min(maxResults, 20),
      search_depth: 'basic',
      ...(days ? { days, topic: days <= 7 ? 'news' : 'general' } : {}),
      ...(domains.length ? { include_domains: domains } : {}),
      ...(excludeDomains.length ? { exclude_domains: excludeDomains } : {}),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`tavily http ${res.status}`);
  const body = await res.json();
  return (body.results || []).map((r) => ({
    title: r.title || r.url, url: r.url, snippet: r.content || '',
    ...(r.published_date ? { date: r.published_date } : {}), source: 'tavily',
  }));
}

async function exaSearch(query, { maxResults, domains, excludeDomains, signal, fetchImpl = globalThis.fetch }) {
  const key = String(process.env.EXA_API_KEY || '').trim();
  if (!key) return [];
  const res = await fetchImpl('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({
      query,
      numResults: Math.min(maxResults, 20),
      type: 'fast',
      contents: { highlights: { numSentences: 2 } },
      ...(domains.length ? { includeDomains: domains } : {}),
      ...(excludeDomains.length ? { excludeDomains } : {}),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`exa http ${res.status}`);
  const body = await res.json();
  return (body.results || []).map((r) => ({
    title: r.title || r.url, url: r.url,
    snippet: Array.isArray(r.highlights) && r.highlights.length ? r.highlights.join(' ') : (r.text || ''),
    ...(r.publishedDate ? { date: r.publishedDate } : {}), source: 'exa',
  }));
}

async function freeAggregateSearch(query, { maxResults, locale, freshness, signal, userId, domains, excludeDomains, deadlineAt }) {
  // eslint-disable-next-line global-require
  const webSearch = require('./index');
  if (signal?.aborted) return [];
  const out = await webSearch.searchMany(query, {
    maxResults: Math.max(maxResults, 8),
    // Reaching this rung means our shorter per-query TTL already expired
    // or the account has no hit. A stale aggregate must not renew it.
    _force: true,
    userId, signal, domains, excludeDomains, deadlineAt,
    locale,
    freshness: freshness || undefined,
    timeoutMs: Math.max(800, FREE_TIMEOUT_MS - 300),
  });
  signal?.throwIfAborted();
  // A transport outage must not look like a successful zero-match answer.
  if (!out?.results?.length && out?.attempts?.length && !out.attempts.some(a => a.ok)) {
    throw new Error(out.attempts.every(a => a.error === 'timeout') ? 'aggregate timeout' : 'aggregate unavailable');
  }
  const list = (out?.results || []).map((r) => ({ ...r, source: r.source || 'free' }));
  // Keep the aggregate's own label ("aggregate:3") for callers and audits.
  if (out?.provider) Object.defineProperty(list, 'provider', { value: out.provider, enumerable: false });
  return list;
}

const LADDER = [
  { id: 'perplexity', tier: 'premium', enabled: () => perplexity.enabled, run: (q, o) => perplexity.search(q, o) },
  { id: 'brave', tier: 'premium', enabled: () => brave.enabled, run: (q, o) => brave.search(providerQuery('brave', q, o.domains || []), { ...o, includeNews: Boolean(o.freshness) }) },
  { id: 'tavily', tier: 'premium', enabled: () => Boolean(String(process.env.TAVILY_API_KEY || '').trim()), run: tavilySearch },
  { id: 'exa', tier: 'premium', enabled: () => Boolean(String(process.env.EXA_API_KEY || '').trim()), run: exaSearch },
  { id: 'free', tier: 'free', enabled: () => true, run: freeAggregateSearch },
];

function configuredProviders() {
  return LADDER.filter((p) => p.enabled()).map((p) => p.id);
}

// ── hedged race ─────────────────────────────────────────────────────────
function classify(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  if (/timeout/.test(msg)) return 'timeout';
  if (/abort/.test(msg)) return 'aborted';
  const m = msg.match(/http\s*(\d{3})/);
  if (m) return Number(m[1]) >= 500 ? 'http_5xx' : (m[1] === '429' ? 'rate_limited' : 'http_4xx');
  return 'error';
}

/**
 * Race `ladder` rungs with hedging. Resolves `{ provider, results, attempts }`
 * for the first non-empty rung, or `{ provider: null, results: [], attempts }`.
 */
function hedgedRace(ladder, execute, { hedgeMs = HEDGE_MS, deadlineMs = DEADLINE_MS, signal } = {}) {
  return new Promise((resolve) => {
    const deadline = Date.now() + deadlineMs;
    const attempts = [];
    const inflight = new Map();
    let next = 0;
    let settled = false;
    let hedgeTimer = null;
    let deadlineTimer = null;

    const finish = (winner) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      clearTimeout(deadlineTimer);
      for (const [id, ctrl] of inflight) {
        try { ctrl.abort(signal?.reason); } catch (_) { /* noop */ }
        attempts.push({ id, ok: false, ms: null, error: 'cancelled' });
      }
      inflight.clear();
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ provider: winner?.provider || null, results: winner?.results || [], attempts });
    };
    const onAbort = () => finish(null);

    const launch = () => {
      if (settled) return;
      if (Date.now() >= deadline) return finish(null);
      if (next >= ladder.length) {
        if (inflight.size === 0) finish(null);
        return;
      }
      const rung = ladder[next++];
      const start = Date.now();
      const { ctrl, promise } = execute(rung);
      inflight.set(rung.id, ctrl);
      clearTimeout(hedgeTimer);
      hedgeTimer = setTimeout(launch, hedgeMs);
      if (typeof hedgeTimer.unref === 'function') hedgeTimer.unref();
      promise.then((results) => {
        if (settled) return;
        if (Date.now() >= deadline) return finish(null);
        inflight.delete(rung.id);
        const list = Array.isArray(results) ? results : [];
        attempts.push({ id: rung.id, ok: true, ms: Date.now() - start, count: list.length });
        if (list.length) finish({ provider: list.provider || rung.id, results: list });
        else launch();
      }, (err) => {
        if (settled) return;
        if (Date.now() >= deadline) return finish(null);
        inflight.delete(rung.id);
        attempts.push({ id: rung.id, ok: false, ms: Date.now() - start, error: classify(err) });
        launch();
      });
    };

    if (signal) {
      if (signal.aborted) { finish(null); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    deadlineTimer = setTimeout(() => finish(null), deadlineMs);
    if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
    launch();
  });
}

// ── caches ──────────────────────────────────────────────────────────────
const memory = new Map();
let nextSearch = 0;

function memoryGet(key, now = Date.now()) {
  const hit = memory.get(key);
  if (!hit) return null;
  if (now >= hit.expiresAt) { memory.delete(key); return null; }
  memory.delete(key);
  memory.set(key, hit);
  return hit;
}

// Redis observations are older than a local provider result. A later
// successful lookup wins even if two unshared calls started in the same ms.
// A null value blocks an old Redis response without caching a zero-hit answer.
function memorySet(key, value, ttlMs, now = Date.now(), order = 0) {
  const current = memory.get(key);
  if (current && current.expiresAt > now && current.order > order) return false;
  memory.delete(key);
  memory.set(key, { value: value && copyPayload(value), expiresAt: now + ttlMs, order });
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value);
  return true;
}

// Result objects may be annotated by a downstream ranker or UI. Neither
// cache is a place to share mutable notes, attempt details or error flags.
function copyPayload({ query, provider, providers, results }) {
  return { query, provider, providers: [...providers], results: results.map(r => ({ ...r })) };
}

function cachedSearch(entry, key, query, options, now) {
  if (!entry || entry.key !== key || !Number.isSafeInteger(entry.expiresAt) ||
      entry.expiresAt <= now || entry.expiresAt > now + cacheTtlMs(options.freshness) ||
      !Array.isArray(entry.results) || !entry.results.length || entry.results.length > options.maxResults) return null;
  const provider = readable(entry.provider, 64);
  if (!provider) return null;
  const results = shapeResults(entry.results, { ...options, provider });
  if (results.length !== entry.results.length) return null;
  const providers = Array.from(new Set(results.map(r => r.source))).slice(0, 8);
  return { query, provider, providers, results };
}

let redisStore;
function getRedisStore() {
  if (redisStore !== undefined) return redisStore;
  try {
    // eslint-disable-next-line global-require
    const { createRedisStore } = require('../../../cache/RedisStore');
    redisStore = createRedisStore(process.env, { prefix: 'sira:fastsearch:v2:' });
  } catch (_) {
    redisStore = null;
  }
  return redisStore;
}

async function redisGet(store, key, signal, remaining) {
  if (!store) return null;
  try {
    // Never disconnect a shared store to cancel one reader. Ignore late data.
    const budget = Math.min(REDIS_GET_BUDGET_MS, remaining);
    return await runWithTimeout(() => store.get(key), budget, signal).promise;
  } catch (_) {
    signal?.throwIfAborted();
    return null;
  }
}

function cacheTtlMs(freshness) {
  const f = String(freshness || '').toLowerCase();
  if (f === 'pd' || f === 'day') return 90 * 1000;
  if (f === 'pw' || f === 'week') return 5 * 60 * 1000;
  return 10 * 60 * 1000;
}

// Only misses that reach the provider reserve an order. Issue the command
// in parallel with the search, never as an extra round trip on the hot path.
function reserveOrder(store, key, ttl, signal) {
  if (!store?.reserveOrder || !store.setIfNewer) return null;
  return runWithTimeout(() => store.reserveOrder(key, ttl + 60_000), REDIS_GET_BUDGET_MS, signal)
    .promise.catch(() => null);
}

async function publish(request, payload, ttl, ticket) {
  const { cacheKey, store, order } = request;
  const now = Date.now();
  if (!memorySet(cacheKey, payload, ttl, now, order) || !store) return;
  const stored = payload && {
    key: cacheKey, expiresAt: now + ttl, provider: payload.provider,
    results: payload.results.map(row => ({ ...row })),
  };
  if (!ticket) {
    // Compatibility with injected stores implementing only get/set/delete.
    if (stored) await store.set(cacheKey, stored, ttl);
    else await store.delete?.(cacheKey);
    return;
  }
  const rank = await ticket;
  // A disconnected Redis must not turn into an unconditional stale write.
  const applied = rank && await store.setIfNewer(cacheKey, stored, ttl, rank);
  if (applied === false) {
    counters.supersededWrites++;
    // A peer won. Discard only our own losing copy, never a newer local one.
    if (memory.get(cacheKey)?.order === order) memory.delete(cacheKey);
  } else if (applied !== true) counters.cacheWriteErrors++;
}

// ── per-user rate limit (sliding window) ────────────────────────────────
const userWindows = new Map();

function allowUser(userKey, limit = USER_RPM, now = Date.now()) {
  const windowStart = now - 60 * 1000;
  const list = (userWindows.get(userKey) || []).filter((t) => t > windowStart);
  if (list.length >= limit) {
    userWindows.set(userKey, list);
    return false;
  }
  list.push(now);
  userWindows.set(userKey, list);
  if (userWindows.size > 5000) userWindows.delete(userWindows.keys().next().value);
  return true;
}

// ── metrics ─────────────────────────────────────────────────────────────
const samples = [];
const counters = { calls: 0, memoryHits: 0, redisHits: 0, sharedCalls: 0, rateLimited: 0, empty: 0,
  supersededWrites: 0, cacheWriteErrors: 0 };

function recordSample(sample) {
  samples.push({ ...sample, at: Date.now() });
  if (samples.length > METRIC_SAMPLES) samples.shift();
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(list) {
  const ms = list.map((s) => s.ms).filter((v) => Number.isFinite(v));
  return { count: list.length, p50Ms: percentile(ms, 50), p95Ms: percentile(ms, 95) };
}

function getMetrics() {
  const network = samples.filter((s) => !s.cached);
  const byProvider = {};
  for (const s of network) {
    const id = s.provider || 'none';
    (byProvider[id] = byProvider[id] || []).push(s);
  }
  const providers = {};
  for (const [id, list] of Object.entries(byProvider)) providers[id] = summarize(list);
  return {
    engine: 'fast-search',
    configured: configuredProviders(),
    hedgeMs: HEDGE_MS,
    overall: summarize(samples),
    network: summarize(network),
    providers,
    counters: { ...counters },
    cache: { memoryEntries: memory.size, redis: Boolean(getRedisStore()) },
    sampleWindow: samples.length,
  };
}

// ── entry point ─────────────────────────────────────────────────────────
async function fastSearch(query, opts = {}) {
  opts.signal?.throwIfAborted();
  const started = Date.now();
  // Resolve scope before truncation, quota, cache or shared-flight lookup.
  const requested = normalizeQuery(query, Infinity);
  const scope = resolveSearchScope(requested, opts);
  const q = requested.slice(0, 400);
  const maxResults = Math.max(1, Math.min(Number(opts.maxResults) || 8, 20));
  const empty = (extra = {}) => ({ query: q, results: [], provider: null, providers: [], cached: false, latencyMs: Date.now() - started, attempts: [], ...extra });
  if (!scope) return empty({ invalidScope: true });
  // Preserve the caller's display query separately from provider terms.
  const terms = scope.query === requested ? q : normalizeQuery(scope.query);
  if (terms.length < 2) return empty();

  counters.calls += 1;
  const locale = typeof opts.locale === 'string' && opts.locale.trim() ? opts.locale.trim() : null;
  const freshness = typeof opts.freshness === 'string' && opts.freshness.trim() ? opts.freshness.trim().toLowerCase() : null;
  const { domains, excludeDomains } = scope;
  const aggregateOnly = opts.aggregateOnly === true;
  const cacheKey = createHash('sha256')
    .update(JSON.stringify([opts.userId || null, q, locale, freshness, domains, excludeDomains, maxResults, aggregateOnly,
      ...(terms !== q ? [terms] : [])]))
    .digest('hex')
    .slice(0, 40);

  const refresh = opts.refresh === true;
  const fromMemory = refresh ? null : memoryGet(cacheKey);
  if (fromMemory?.value) {
    counters.memoryHits += 1;
    const latencyMs = Date.now() - started;
    recordSample({ ms: latencyMs, provider: fromMemory.value.provider, cached: true });
    return { ...copyPayload(fromMemory.value), cached: true, latencyMs, attempts: [] };
  }
  const order = ++nextSearch;
  // Share only the default provider/store policy. An unsubscribed, anonymous
  // or custom caller must never inherit another caller's execution policy.
  const userId = opts.userId;
  const shared = typeof userId === 'string' && userId.trim() && opts.ladder === undefined &&
    opts.redis === undefined && opts.userRpm === undefined && opts.hedgeMs === undefined && opts.deadlineMs === undefined;
  const deadline = started + (Number.isFinite(opts.deadlineMs) ? opts.deadlineMs : DEADLINE_MS);
  const store = opts.redis !== undefined ? opts.redis : getRedisStore();
  const busy = () => {
    counters.rateLimited += 1;
    return empty({ rateLimited: true, note: 'Hay demasiadas búsquedas en curso. Vuelve a intentarlo en unos segundos.' });
  };

  // Refresh bypasses both cache tiers. A simultaneous normal cache miss can
  // share its provider request, but never satisfy the refresh with a Redis hit.
  if (!refresh && !fromMemory && store) {
    const lookup = signal => redisGet(store, cacheKey, signal, deadline - Date.now());
    const wait = shared ? lookups.join(cacheKey, opts.signal, lookup) : null;
    if (shared && !wait) return busy();
    const entry = await (wait ? wait.answer : lookup(opts.signal));
    opts.signal?.throwIfAborted();
    const now = Date.now();
    if (now >= deadline) return empty();
    // A refresh may already have published a newer result while Redis waited.
    const recent = memoryGet(cacheKey, now);
    const hit = recent ? recent.value : cachedSearch(entry, cacheKey, q, { maxResults, domains, excludeDomains, freshness }, now);
    if (hit) {
      if (recent) counters.memoryHits += 1;
      else {
        counters.redisHits += 1;
        memorySet(cacheKey, hit, entry.expiresAt - now, now);
      }
      const latencyMs = now - started;
      recordSample({ ms: latencyMs, provider: hit.provider, cached: true });
      return { ...copyPayload(hit), cached: true, latencyMs, attempts: [] };
    }
  } else if (!shared) {
    // Even without a cache lookup, unshared requests must yield before
    // reserving quota and dispatching. Stop and the deadline can win here.
    await Promise.resolve();
  }
  const request = { cacheKey, q, terms, started, maxResults, empty, locale, freshness, domains, excludeDomains, aggregateOnly,
    deadline, store, order, refresh };
  if (!shared) return resolveSearch(request, opts);
  const flight = flights.join(cacheKey, opts.signal,
    (signal, hasRefresh) => resolveSearch(request, { userId, signal }, hasRefresh), refresh);
  if (!flight) return busy();
  if (flight.joined) counters.sharedCalls += 1;
  const answer = await flight.answer;
  opts.signal?.throwIfAborted();
  // Every consumer may annotate/rerank results without mutating a peer's
  // evidence. Preserve the cache flag: one shared network call isn't a hit.
  return { ...answer, ...copyPayload(answer), attempts: answer.attempts.map(row => ({ ...row })) };
}

async function resolveSearch(request, opts, hasRefresh = () => request.refresh) {
  const { cacheKey, q, started, maxResults, empty, locale, freshness, domains, excludeDomains, aggregateOnly, deadline, store } = request;
  opts.signal?.throwIfAborted();
  if (Date.now() >= deadline) return empty();

  const userKey = String(opts.userId || 'anon');
  if (!allowUser(userKey, opts.userRpm || USER_RPM)) {
    counters.rateLimited += 1;
    return empty({
      rateLimited: true,
      note: 'Límite de búsquedas por minuto alcanzado. Espera unos segundos o reutiliza los resultados anteriores.',
    });
  }

  const ladder = (Array.isArray(opts.ladder) ? opts.ladder : LADDER)
    .filter(p => (!aggregateOnly || p.tier === 'free') && p.enabled());
  const ttl = cacheTtlMs(freshness);
  const ticket = ladder.length ? reserveOrder(store, cacheKey, ttl, opts.signal) : null;
  const runOpts = { maxResults, locale, freshness, domains, excludeDomains, userId: opts.userId, deadlineAt: deadline };
  const raced = await hedgedRace(
    ladder,
    (rung) => runWithTimeout(
      async (signal) => {
        const rows = await rung.run(request.terms, { ...runOpts, signal });
        signal.throwIfAborted();
        if (!Array.isArray(rows)) throw new Error('invalid response');
        const provider = readable(rows.provider, 64) || rung.id;
        const status = { public: false };
        const hits = shapeResults(rows, { maxResults, domains, excludeDomains, provider }, status);
        // An empty eligible set advances to the next provider. Distinguish
        // no matches on allowed domains from a completely unusable response.
        if (rows.length && !status.public) throw new Error('invalid response');
        Object.defineProperty(hits, 'provider', { value: provider });
        return hits;
      },
      Math.min(deadline - Date.now(), rung.tier === 'free' ? FREE_TIMEOUT_MS : PREMIUM_TIMEOUT_MS),
      opts.signal,
    ),
    { hedgeMs: opts.hedgeMs ?? HEDGE_MS, deadlineMs: deadline - Date.now(), signal: opts.signal },
  );

  opts.signal?.throwIfAborted();
  const results = raced.results;
  const latencyMs = Date.now() - started;
  const providers = Array.from(new Set(results.map((r) => r.source))).slice(0, 8);
  const payload = { query: q, results, provider: raced.provider, providers };
  recordSample({ ms: latencyMs, provider: raced.provider, cached: false });
  if (!results.length) counters.empty += 1;

  // Only a confirmed empty refresh supersedes the previous answer. Keep
  // it on cancellation, provider errors and quota exhaustion.
  if (results.length || (hasRefresh() && raced.attempts.length && raced.attempts.every(attempt => attempt.ok))) {
    publish(request, results.length ? payload : null, ttl, ticket).catch(() => { counters.cacheWriteErrors++; });
  }

  try {
    auditLog.audit({
      event: 'web_search_fast',
      provider: raced.provider,
      hits: results.length,
      durationMs: latencyMs,
      queryLen: q.length,
      locale,
      attempts: raced.attempts.map(({ id, ok, ms, count, error }) => ({ id, ok, ms, count, error })),
      cached: false,
    });
  } catch (_) { /* audit is best effort */ }

  return { ...payload, cached: false, latencyMs, attempts: raced.attempts };
}

function _resetForTests() {
  memory.clear();
  userWindows.clear();
  samples.length = 0;
  for (const k of Object.keys(counters)) counters[k] = 0;
  redisStore = undefined;
}

module.exports = {
  fastSearch,
  shapeResults,
  getMetrics,
  configuredProviders,
  LADDER,
  _internal: {
    normalizeQuery, canonicalUrl, shapeResults, hedgedRace, runWithTimeout,
    allowUser, percentile, cacheTtlMs, normalizeDomainList, _resetForTests,
  },
};
