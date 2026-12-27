'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('node:crypto');

const {
  exaSearch,
  listWebSearchProviders,
  needsFreshWebContext,
  searchFreshContext,
  tavilySearch,
} = require('../src/orchestration/web-search-tools');
const { looksLikeCalculation } = require('../src/services/prompt-shape');

test('needsFreshWebContext detects time-sensitive queries', () => {
  assert.equal(needsFreshWebContext(''), false);
  assert.equal(needsFreshWebContext('qué pasó hoy en bolsa'), true);
  assert.equal(needsFreshWebContext('latest research papers 2026'), true);
  assert.equal(needsFreshWebContext('noticias actuales de IA'), true);
  assert.equal(needsFreshWebContext('precio del bitcoin ahora'), true);
  assert.equal(needsFreshWebContext('últimos avances en medicina'), true);
  assert.equal(needsFreshWebContext('búscame ofertas de prendas de vestir de mujer'), true);
  assert.equal(needsFreshWebContext('¿cuánto cuesta un iPhone?'), true);
  assert.equal(needsFreshWebContext('consulta los precios actualizados del dólar'), true);
  assert.equal(needsFreshWebContext('busca descuentos en tiendas online'), true);
  assert.equal(needsFreshWebContext('hoy hay remates en Gamarra'), true);
  assert.equal(needsFreshWebContext('where can I find the best deals'), true);
  assert.equal(needsFreshWebContext('explica el teorema de Pitágoras'), false);
  assert.equal(needsFreshWebContext('cómo hacer una tesis'), false);
});

// Prod 2026-09-27: «ahora resuelve 3x + 5 = 20» searched the web (10 sources)
// because «ahora» counted as freshness; «el resultado de…» would too.
test('needsFreshWebContext: follow-up «ahora» and calculations are not freshness', () => {
  for (const prompt of ['ahora resuelve 3x + 5 = 20', 'ahora hazlo en inglés', '¿cuánto es 2+2?',
    'dame el resultado de 5*8', 'resuelve 2x - 4 = 10 para hoy', 'calcula la derivada de x^2 + 3x',
    'resuelve la ecuación 5 = 2x + 1 del ejercicio de hoy']) {
    assert.equal(needsFreshWebContext(prompt), false, prompt);
  }
  // Events, live data and dates still ground on the web.
  for (const prompt of ['resultados de las elecciones en Perú', 'resultado del partido Perú vs Chile',
    'results of the election 2026', 'precio del dólar hoy por 3.5 * 2', 'qué pasó el 27/09/2026',
    'noticias del 2026-09-27', 'qué clima hace hoy en Lima', 'quién ganó el partido de hoy']) {
    assert.equal(needsFreshWebContext(prompt), true, prompt);
  }
});

// Its words count in what is asked to be told, not in a text to write, to change or to explain.
test('needsFreshWebContext: «hoy», «precio» or «último» in what is told or written is not a search', () => {
  for (const prompt of ['Redacta aquí el acta del comité de hoy con tres acuerdos inventados', 'Hoy me levanté tarde, dame ánimo',
    'traduce: mañana sube el precio del euro', 'Escribe un correo para pedir un descuento', 'haz un poema sobre el clima de Lima',
    '¿Qué es la inflación?', 'explica qué es una elección en matemáticas', 'crea un cuadro de precios: pan 1, leche 4',
    '¿Cómo se calcula el precio de venta?', 'corrige: el precio actual es alto', '¿qué significa «latest» en español?',
    'mañana expongo, dame tres consejos', 'resume el último capítulo que te mandé', 'mi último trabajo fue de cajero, mejora mi CV',
    'cuál es la fórmula de excel para el margen si el costo está en B2 y el precio en C2', '¿quién gana si los consumidores quieren comprar más?',
    '¿cuánto cuesta el dólar hoy? No busques en internet, dime lo que sepas']) {
    assert.equal(needsFreshWebContext(prompt), false, prompt);
  }
  for (const prompt of ['¿Cuáles son los últimos modelos de iPhone?', '¿qué laptops recomiendas comprar este año?', 'recomiéndame un hotel en Cusco',
    '¿a qué hora abre el museo Larco?', '¿salió ya la película de Mario?', '¿quién es el actual presidente de Perú?', '¿Cuánto vale un Toyota Yaris usado?',
    'dame las noticias de hoy', 'requisitos para sacar el pasaporte en Perú 2026', 'what time does the Louvre close?', '¿dónde puedo comprar tela de yute?']) {
    assert.equal(needsFreshWebContext(prompt), true, prompt);
  }
});

test('looksLikeCalculation: arithmetic or a math verb with numbers, never a date', () => {
  for (const prompt of ['3x + 5 = 20', '2+2', '(a+b)^2 = 49', 'calcula el 15% de 80', 'solve 4y = 12']) {
    assert.equal(looksLikeCalculation(prompt), true, prompt);
  }
  for (const prompt of ['27/09/2026', '2026-09-27', 'cómo resolver el tráfico de Lima', 'explica las derivadas']) {
    assert.equal(looksLikeCalculation(prompt), false, prompt);
  }
});

test('a direct search strips URL queries and private results before returning its first provider page', async () => {
  const calls = [];
  const data = await searchFreshContext('Contrasta https://atlas.example.org/reports_(lac)?region=fixtureValue', {
    env: { SEARXNG_URL: 'https://search.example.org' },
    fetchImpl: async url => {
      calls.push(String(url));
      return { ok: true, json: async () => ({ results: [
        { url: 'https://docs.example.org/reports?token=fixtureValue', title: 'Private' },
        { url: 'http://localhost/reports', title: 'Local' },
        { url: 'https://docs.example.org/reports?ref=annual', title: 'Report ?access_token=fixtureValue',
          content: 'Chart ?password=fixtureValue', raw: 'fixtureValue' },
      ] }) };
    },
    freeSearch: { search: async () => assert.fail('must not repeat the request') },
  });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0], /region|fixtureValue|reports_/);
  assert.equal(data.provider, 'searxng');
  assert.deepEqual(data.results.map(r => r.url), ['https://docs.example.org/reports?ref=annual']);
  assert.match(data.results[0].title, /Report/);
  assert.match(data.results[0].content, /Chart/);
  assert.doesNotMatch(JSON.stringify(data), /localhost|fixtureValue|Private/);
});

test('filtering a provider response never resubmits a turn, returns an empty result for private rows', async () => {
  let requests = 0;
  let fallbacks = 0;
  const page = await searchFreshContext('Solar', {
    env: { SEARXNG_URL: 'https://search.example.org' },
    fetchImpl: async () => {
      requests++;
      return { ok: true, json: async () => ({ results: [{ url: 'http://localhost/', title: 'Invalid' }] }) };
    },
    freeSearch: { search: async () => { fallbacks++; return { results: [] }; } },
  });
  assert.equal(requests, 1);
  assert.equal(fallbacks, 0);
  assert.deepEqual(page.results, []);
});

test('direct engine exports apply the same query and result policy', async () => {
  const { searxngSearch } = require('../src/orchestration/web-search-tools');
  let sent = '';
  const page = await searxngSearch('Contrasta https://atlas.example.org/reports?region=fixtureValue', {
    env: { SEARXNG_URL: 'https://search.example.org' },
    fetchImpl: async url => {
      sent = String(url);
      return { ok: true, json: async () => ({ results: [
        { url: 'http://localhost/', title: 'Private' },
        { url: 'https://atlas.example.org/report', title: 'Report ?password=fixtureValue', content: 'Data' },
      ] }) };
    },
  });
  assert.equal(page.results.length, 1);
  assert.equal(page.results[0].content, 'Data');
  assert.doesNotMatch(sent + JSON.stringify(page), /fixtureValue|localhost|Private/);
});

test('provider diagnostics keep HTTP status but never carry a failed URL or raw server text', async () => {
  const { searxngSearch } = require('../src/orchestration/web-search-tools');
  const opts = {
    env: { SEARXNG_URL: 'https://search.example.org' },
    disableFreeTier: true,
    fetchImpl: async () => {
      throw Object.assign(new Error('fixtureValue at /search?q=fixtureValue'), { status: 503 });
    },
  };
  const response = await searchFreshContext('test', opts);
  assert.equal(response.errors.length, 1);
  assert.equal(response.errors[0].provider, 'searxng');
  assert.match(response.errors[0].message, /503/);
  assert.doesNotMatch(JSON.stringify(response), /fixtureValue/);
  await assert.rejects(searxngSearch('test', opts), error =>
    error.status === 503 && !error.message.includes('fixtureValue'));
});

test('tavilySearch returns empty when not configured', async () => {
  const result = await tavilySearch('test query', { env: {} });
  assert.deepEqual(result, { provider: 'tavily', configured: false, results: [] });
});

test('tavilySearch fails gracefully on network errors', async () => {
  const fetchImpl = async () => { throw new Error('network error'); };
  await assert.rejects(
    () => tavilySearch('test', { env: { TAVILY_API_KEY: 'test-key' }, fetchImpl }),
    /network error/,
  );
});

test('exaSearch returns empty when not configured', async () => {
  const result = await exaSearch('test query', { env: {} });
  assert.deepEqual(result, { provider: 'exa', configured: false, results: [] });
});

test('listWebSearchProviders exposes DuckDuckGo as key-less fallback', () => {
  const providers = listWebSearchProviders({});
  assert.equal(providers.duckduckgo, true);
  assert.equal(providers.tavily, false);
  assert.equal(providers.exa, false);
  assert.equal(providers.firecrawl, false);
  assert.equal(providers.searxng, false);
});

test('exaSearch fails gracefully on network errors', async () => {
  const fetchImpl = async () => { throw new Error('network error'); };
  await assert.rejects(
    () => exaSearch('test', { env: { EXA_API_KEY: 'test-key' }, fetchImpl }),
    /network error/,
  );
});

test('searchFreshContext returns tavily results when configured', async () => {
  const mockResults = [{ title: 'Test', url: 'https://example.com', content: 'test content' }];
  const fetchImpl = async (url) => {
    if (url.includes('tavily')) {
      return { ok: true, json: async () => ({ results: mockResults }) };
    }
    return { ok: false, status: 500 };
  };
  const result = await searchFreshContext('test', {
    env: { TAVILY_API_KEY: 'test-key' },
    fetchImpl,
  });
  assert.equal(result.provider, 'tavily');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].title, 'Test');
});

test('searchFreshContext falls back to exa when tavily fails', async () => {
  const mockResults = [{ title: 'Exa Result', url: 'https://exa.com', content: 'exa content' }];
  const fetchImpl = async (url) => {
    if (url.includes('tavily')) throw new Error('tavily down');
    if (url.includes('exa')) {
      return { ok: true, json: async () => ({ results: mockResults }) };
    }
    return { ok: false, status: 500 };
  };
  const result = await searchFreshContext('test', {
    env: { TAVILY_API_KEY: 'test-key', EXA_API_KEY: 'test-key' },
    fetchImpl,
  });
  assert.equal(result.provider, 'exa');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].title, 'Exa Result');
});

test('searchFreshContext returns empty when paid and free tiers all fail', async () => {
  const fetchImpl = async () => { throw new Error('all down'); };
  // Stub the free tier so this stays hermetic (no real DuckDuckGo/Wikipedia call).
  const freeSearch = { search: async () => ({ results: [], provider: null }) };
  const result = await searchFreshContext('test', {
    env: { TAVILY_API_KEY: 'test-key', EXA_API_KEY: 'test-key' },
    fetchImpl,
    freeSearch,
  });
  assert.equal(result.provider, 'none');
  assert.equal(result.results.length, 0);
  assert.ok(result.errors.length >= 2);
});

test('searchFreshContext falls back to free key-less tier when no paid keys configured', async () => {
  const freeSearch = {
    search: async () => ({
      results: [{ title: 'Hoy', url: 'https://example.org/hoy', snippet: 'fecha actual' }],
      provider: 'duckduckgo',
    }),
  };
  const result = await searchFreshContext('qué día es hoy', { env: {}, freeSearch });
  assert.equal(result.provider, 'free:duckduckgo');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].title, 'Hoy');
  assert.equal(result.results[0].content, 'fecha actual');
});

test('searchFreshContext skips free tier when disableFreeTier is set', async () => {
  let called = false;
  const freeSearch = { search: async () => { called = true; return { results: [], provider: null }; } };
  const result = await searchFreshContext('qué día es hoy', { env: {}, freeSearch, disableFreeTier: true });
  assert.equal(result.provider, 'none');
  assert.equal(called, false);
});

test('Stop prevents the fallback chain from issuing more requests', async () => {
  const controller = new AbortController();
  const calls = [];
  let child;
  await assert.rejects(searchFreshContext('solar', {
    env: { TAVILY_API_KEY: 'fixture', EXA_API_KEY: 'fixture' },
    signal: controller.signal,
    fetchImpl: async (url, init) => {
      calls.push(url);
      child = init.signal;
      controller.abort();
      throw controller.signal.reason;
    },
    freeSearch: { search: async () => { calls.push('free'); return { results: [] }; } },
  }), { name: 'AbortError' });
  assert.equal(calls.length, 1);
  assert.notEqual(child, controller.signal);
  assert.equal(child.aborted, true);
  assert.equal(child.reason, controller.signal.reason);
});

test('the free discovery tier keeps the account cache scope and abort signal', async () => {
  const controller = new AbortController();
  const captured = [];
  await searchFreshContext('viento', { env: {}, signal: controller.signal, userId: 'owner-1',
    freeSearch: { searchMany: async (_, options) => { captured.push(options); return { results: [] }; } } });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].userId, 'owner-1');
  const child = captured[0].signal;
  assert.notEqual(child, controller.signal);
  assert.equal(child.aborted, false);
  controller.abort();
  assert.equal(child.aborted, false, 'finished providers detach from the caller');
});

test('SearXNG receives one properly encoded GET without a request body', async () => {
  const calls = [];
  const { searxngSearch } = require('../src/orchestration/web-search-tools');
  const result = await searxngSearch('Perú & 2026', {
    env: { SEARXNG_URL: 'https://example.test/' },
    fetchImpl: async (url, init) => {
      calls.push([new URL(url), init]);
      return { ok: true, json: async () => ({ results: [{ url: 'https://example.test/page' }] }) };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].searchParams.get('q'), 'Perú & 2026');
  assert.equal(calls[0][1].body, undefined);
  assert.equal(result.results.length, 1);
});

test('an unavailable aggregate is not counted as a successful empty lookup', async () => {
  for (const attempts of [[{ ok: false, error: 'network_error' }], [{ ok: false }, { ok: true }], [{ ok: true }]]) {
    const result = await searchFreshContext('Panel solar', { env: {},
      freeSearch: { searchMany: async () => ({ results: [], attempts }) },
    });
    const responded = attempts.some(entry => entry.ok);
    assert.equal(result.responded, Number(responded));
    assert.equal(result.errors.length, Number(!responded));
    assert.deepEqual(result.results, []);
  }
});
