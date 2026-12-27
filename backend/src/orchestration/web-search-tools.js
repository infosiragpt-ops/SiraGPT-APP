'use strict';

const { looksLikeCalculation } = require('../services/prompt-shape');
const { askedToKnow, readNeeds } = require('../services/agents/request-needs');
const { declinesWebSearch } = require('../services/computer/web-search-directive');
const { runWithTimeout } = require('../services/agents/web-search/provider-deadline');
const { resultFields } = require('../services/agents/web-search/result-identity');
const { resolveSearchScope, siteAllowed } = require('../services/web/search-scope');
const { sanitizeWebSearchQuery } = require('./web-address');

// Keep this path sequential: never hedge paid queries. Leave the free tier
// enough time to rank hits after its own 2.5 s parallel provider budget.
const PROVIDER_TIMEOUT_MS = 2500;
const FREE_TIMEOUT_MS = 3000;
const SEARCH_DEADLINE_MS = 6000;

// Read in what the message asks to be told (askedToKnow), without accents.
// What it names has changed since any model was trained:
const CHANGED_RE = /\b(?:noticias?|news|ultim[oa]s? (?:avances?|noticias?|novedades|modelos?|version(?:es)?|papers?|articulos?|estudios?|investigaciones|tendencias|cifras|datos|resultados?|lanzamientos?)|latest|recent(?:ly)?|recientes?|recientemente|20(?:2[5-9]|[3-9]\d)|weather|clima|pronostico|sismos?|terremotos?|elecciones|elections?|marcador|en vivo|bitcoin|tipo de cambio|a que hora (?:abren?|cierran?|atienden?|juegan?|empiezan?|comienzan?)|(?:salio|salieron|se estreno|estrenaron)(?: ya)? (?:la|el|los|las) (?:nuev[oa]s? )?(?:pelicula|serie|temporada|disco|album|cancion|libro|juego|videojuego|version|actualizacion|convocatoria|lista|resultados?)|what time (?:does|do) .{1,60}? (?:open|close|start)|(?:recom\w+|suger\w+|sugier\w+|recommend|suggest) (?:un[oa]?s? |a |an |some )?(?:\w+ )?(?:hotel(?:es|s)?|hostal(?:es)?|hostels?|restaurantes?|restaurants?|vuelos?|flights?))\b/;
// «¿cuánto cuesta un iPhone?», «ofertas de ropa»: worthless without the price of today. Not «el precio en C2» nor «mi liquidación».
const FOR_SALE_RE = /\b(?:precios? (?:de|del|actual\w*|promedio|en el mercado)|cotizacion (?:del?|actual)|cuanto (?:cuestan?|valen?)|ofertas|descuentos?|promociones|rebajas?|outlet|remates?|cupones|(?:donde|que|cual|cuando|conviene|recom\w+|quiero|necesito|puedo|voy a|vale la pena) (?:(?:me|nos|puedo|podria|se puede|debo|deberia|recomiendas?|conviene) ){0,2}comprar(?:me|lo|la)?|(?:best|good|any) deals?|deals (?:on|for)|discounts?|cheapest|shopping)\b/;
// «resultado» is what every calculation asks for: it counts next to an event.
const EVENT_RESULTS_RE = /\b(?:resultados?|results?) (?:\w+ ){0,3}?(?:elecci(?:on|ones)|elections?|comicios|votaci(?:on|ones)|encuestas?|partidos?|match(?:es)?|sorteos?|loterias?|liga|champions|mundial|copa|carreras?|gran premio|examen(?:es)?|admision)\b/;

/**
 * Whether the web is read before answering: what the message asks to be told
 * changes with time. «Redacta el acta del comité de hoy» and «traduce: el precio
 * subió» have those words and ask for none of it. «Busca en la web cómo…» is
 * for the agent of the turn, which chooses what to look for, and when.
 */
function needsFreshWebContext(prompt = '') {
  const text = String(prompt || '');
  if (declinesWebSearch(text)) return false;
  if (readNeeds(text).today) return true;
  if (looksLikeCalculation(text)) return false;
  return askedToKnow(text).some((asked) => CHANGED_RE.test(asked) || FOR_SALE_RE.test(asked) || EVENT_RESULTS_RE.test(asked));
}

async function tavilySearch(query, { env = process.env, fetchImpl = globalThis.fetch, maxResults = 5, signal, domains, excludeDomains } = {}) {
  if (!env.TAVILY_API_KEY) return { provider: 'tavily', configured: false, results: [] };
  const res = await fetchImpl('https://api.tavily.com/search', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ api_key: env.TAVILY_API_KEY, query, max_results: maxResults, search_depth: 'advanced',
      ...(domains.length ? { include_domains: domains } : {}),
      ...(excludeDomains.length ? { exclude_domains: excludeDomains } : {}) }),
  });
  if (!res.ok) throw Object.assign(new Error(`Tavily search failed: ${res.status}`), { status: res.status });
  const body = await res.json();
  return { provider: 'tavily', configured: true, results: body.results || [] };
}

async function exaSearch(query, { env = process.env, fetchImpl = globalThis.fetch, maxResults = 5, signal, domains, excludeDomains } = {}) {
  if (!env.EXA_API_KEY) return { provider: 'exa', configured: false, results: [] };
  const res = await fetchImpl('https://api.exa.ai/search', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-api-key': env.EXA_API_KEY },
    body: JSON.stringify({ query, numResults: maxResults, type: 'neural',
      ...(domains.length ? { includeDomains: domains } : {}),
      ...(excludeDomains.length ? { excludeDomains } : {}) }),
  });
  if (!res.ok) throw Object.assign(new Error(`Exa search failed: ${res.status}`), { status: res.status });
  const body = await res.json();
  return { provider: 'exa', configured: true, results: body.results || [] };
}

async function firecrawlSearch(query, { env = process.env, fetchImpl = globalThis.fetch, maxResults = 5, signal } = {}) {
  if (!env.FIRECRAWL_API_KEY) return { provider: 'firecrawl', configured: false, results: [] };
  const baseUrl = env.FIRECRAWL_HOST || 'https://api.firecrawl.dev';
  const res = await fetchImpl(`${baseUrl}/v1/search`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${env.FIRECRAWL_API_KEY}` },
    body: JSON.stringify({ query, limit: maxResults }),
  });
  if (!res.ok) throw Object.assign(new Error(`Firecrawl search failed: ${res.status}`), { status: res.status });
  const body = await res.json();
  const results = (body.data || body.results || []).map(r => ({
    title: r.title || r.metadata?.title || '',
    url: r.url || r.metadata?.sourceURL || '',
    content: r.content || r.markdown || r.text || '',
  }));
  return { provider: 'firecrawl', configured: true, results };
}

async function searxngSearch(query, { env = process.env, fetchImpl = globalThis.fetch, maxResults = 5, signal } = {}) {
  const url = env.SEARXNG_URL;
  if (!url) return { provider: 'searxng', configured: false, results: [] };
  const params = new URLSearchParams({ q: query, format: 'json', categories: 'general,science', pageno: '1' });
  const res = await fetchImpl(`${url.replace(/\/$/, '')}/search?${params.toString()}`, {
    method: 'GET', signal, headers: { Accept: 'application/json' }, redirect: 'manual',
  });
  if (!res.ok) throw Object.assign(new Error(`SearXNG search failed: ${res.status}`), { status: res.status });
  const body = await res.json();
  return {
    provider: 'searxng',
    configured: true,
    results: (body.results || []).slice(0, maxResults).map(r => ({
      title: r.title || '',
      url: r.url || '',
      content: r.content || r.snippet || '',
    })),
  };
}

// Free, key-less fallback (DuckDuckGo / Wikipedia / scientific tier). This is
// what makes "fresh web context" work for everyone even when no paid search
// keys are configured — without it, a deployment with no TAVILY/EXA/FIRECRAWL
// keys would silently never inject web results and the model would answer
// time-sensitive questions ("¿qué día es hoy?", "precio actual…") from stale
// training data.
async function freeTierSearch(query, { maxResults = 30, locale, freeSearch, includeScientific, signal, userId, deadlineAt, domains, excludeDomains } = {}) {
  // `freeSearch` is injectable so unit tests stay hermetic (no real network);
  // production lazy-requires the agent web-search adapter so this module stays
  // loadable in contexts where that adapter isn't present.
  // eslint-disable-next-line global-require
  const freeAdapter = freeSearch || require('../services/agents/web-search');
  // Prefer the aggregating, relevance-ranked path (`searchMany`): it fans out
  // to every relevant provider in parallel, merges + de-duplicates, and drops
  // irrelevant hits — so the chat "Fuentes" panel gets many GOOD sources
  // instead of the first provider's possibly-irrelevant list. Injected test
  // stubs that only implement `.search` transparently fall back to it.
  const out = typeof freeAdapter.searchMany === 'function'
    ? await freeAdapter.searchMany(query, { maxResults, locale, includeScientific, signal, userId, deadlineAt, domains, excludeDomains })
    : await freeAdapter.search(query, { maxResults, locale, signal, userId, domains, excludeDomains });
  // The aggregate returns attempts, not a thrown transport error. Preserve
  // the distinction between no matches and no provider answering at all.
  if (!out?.results?.length && out?.attempts?.length && !out.attempts.some(attempt => attempt.ok)) {
    throw new Error('aggregate unavailable');
  }
  const results = (out?.results || []).map((r) => ({
    title: r.title || '',
    url: r.url || '',
    content: r.snippet || r.content || '',
  }));
  return { provider: out?.provider ? `free:${out.provider}` : 'free', configured: true, results };
}

async function perplexitySearch(query, { maxResults = 5, locale, freshness, fetchImpl, signal, env = process.env, domains, excludeDomains } = {}) {
  // eslint-disable-next-line global-require
  const perplexity = require('../services/agents/web-search/providers/perplexity');
  if (!(env.PERPLEXITY_API_KEY || env.PPLX_API_KEY) || !perplexity.enabled) return { provider: 'perplexity', configured: false, results: [] };
  const hits = await perplexity.search(query, { maxResults, locale, freshness, signal, domains, excludeDomains, ...(fetchImpl ? { fetchImpl } : {}) });
  return {
    provider: 'perplexity',
    configured: true,
    results: hits.map((r) => ({ title: r.title, url: r.url, content: r.snippet })),
  };
}

// Paid providers, self-hosted search and the free aggregate must expose
// the same public subset. Never forward raw provider metadata to the model.
function publicPage(page, { domains, excludeDomains }) {
  if (!Array.isArray(page.results) || !page.results.length) return { ...page, results: [] };
  const { publicAddress } = require('../services/web/public-target');
  const results = [];
  for (const row of page.results) {
    const address = publicAddress(row?.url);
    if (!address || !siteAllowed(address.hostname, domains, excludeDomains)) continue;
    const { title, url, snippet } = resultFields({
      url: row.url, title: row.title, snippet: row.content || row.snippet || row.text,
    }, address, page.provider);
    results.push({ title, url, content: snippet });
  }
  return { provider: page.provider, configured: page.configured, results };
}

// A transport error may contain the failed URL, request or server text.
// Retain the adapter's deadline and HTTP diagnostics only.
function publicSearchError(error) {
  if (typeof error?.message === 'string' && /^timeout after \d{1,5}ms$/.test(error.message)) {
    return Object.assign(new Error(error.message), { name: 'TimeoutError', code: 'OPERATION_TIMEOUT' });
  }
  if (Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599) {
    return Object.assign(new Error(`HTTP ${error.status}`), { status: error.status });
  }
  return new Error('network error');
}

// Keep operators in the text sent to engines without native site options.
// Provider hints never replace checking the host on the returned URL.
function searchRequest(search, query, scope, opts) {
  const textOnly = search === firecrawlSearch || search === searxngSearch;
  return search(textOnly ? query : scope.query, {
    ...opts, domains: scope.domains, excludeDomains: scope.excludeDomains,
  });
}

async function searchFreshContext(input, opts = {}) {
  opts.signal?.throwIfAborted();
  const query = sanitizeWebSearchQuery(input);
  const scope = resolveSearchScope(query, opts);
  if (!scope) return { provider: 'none', configured: false, results: [], errors: [], responded: 0, invalidScope: true };
  const errors = [];
  const deadline = Date.now() + SEARCH_DEADLINE_MS;
  // Configured providers that answered (even with no results): with none and
  // errors recorded, the search FAILED rather than found nothing.
  let responded = 0;
  const providers = [
    ['perplexity', perplexitySearch],
    ['tavily', tavilySearch],
    ['exa', exaSearch],
    ['firecrawl', firecrawlSearch],
    ['searxng', searxngSearch],
  ];
  if (opts.disableFreeTier !== true) providers.push(['free', freeTierSearch]);
  for (const [provider, search] of providers) {
    opts.signal?.throwIfAborted();
    const start = Date.now();
    const remaining = deadline - start;
    if (remaining <= 0) break;
    try {
      const free = provider === 'free';
      const budget = Math.min(remaining, free ? FREE_TIMEOUT_MS : PROVIDER_TIMEOUT_MS);
      const result = await runWithTimeout(signal => searchRequest(search, query, scope, {
        ...opts, signal, ...(free ? { maxResults: opts.limit || 24, deadlineAt: start + budget } : {}),
      }), budget, opts.signal).promise;
      opts.signal?.throwIfAborted();
      if (result && result.configured !== false) responded++;
      if (result?.results?.length) {
        // A privacy filter must not trigger another (possibly paid) search.
        const page = publicPage(result, scope);
        if (!page.results.length) page.responded = responded;
        return errors.length ? { ...page, errors } : page;
      }
    } catch (error) {
      // Cancellation must not send the query again to the next provider.
      opts.signal?.throwIfAborted();
      errors.push({ provider, message: publicSearchError(error).message });
    }
  }

  return { provider: 'none', configured: false, results: [], errors, responded };
}

function listWebSearchProviders(env = process.env) {
  return {
    duckduckgo: true,
    perplexity: Boolean(env.PERPLEXITY_API_KEY || env.PPLX_API_KEY),
    tavily: Boolean(env.TAVILY_API_KEY),
    exa: Boolean(env.EXA_API_KEY),
    firecrawl: Boolean(env.FIRECRAWL_API_KEY),
    searxng: Boolean(env.SEARXNG_URL),
  };
}

// Keep direct exports under the same policy as the sequential adapter.
function publicProvider(search) {
  return async (input, opts) => {
    try {
      opts?.signal?.throwIfAborted();
      const query = sanitizeWebSearchQuery(input);
      const scope = resolveSearchScope(query, opts);
      if (!scope) return { provider: 'none', configured: false, results: [], invalidScope: true };
      return publicPage(await searchRequest(search, query, scope, opts), scope);
    } catch (error) {
      opts?.signal?.throwIfAborted();
      throw publicSearchError(error);
    }
  };
}

module.exports = {
  listWebSearchProviders, needsFreshWebContext, searchFreshContext,
  exaSearch: publicProvider(exaSearch), perplexitySearch: publicProvider(perplexitySearch),
  firecrawlSearch: publicProvider(firecrawlSearch), searxngSearch: publicProvider(searxngSearch),
  tavilySearch: publicProvider(tavilySearch),
};
