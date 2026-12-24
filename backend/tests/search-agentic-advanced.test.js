'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeQuery } = require('../src/services/research/research-query-intelligence');
const { runAgenticBatch, buildSummaryMarkdown } = require('../src/services/searchBrain/agenticBatch');

test('query intelligence translates gestion administrativa accurately and builds focused variants', () => {
  const plan = analyzeQuery('búscame 2 articulos científicos de la gestion administrativa', { maxQueries: 3 });
  assert.equal(plan.language, 'es');
  assert.equal(plan.discipline.id, 'business_economics');
  assert.ok(['medium', 'high'].includes(plan.discipline.confidence), `unexpected confidence: ${plan.discipline.confidence}`);
  assert.equal(plan.englishQuery, 'administrative management');
  assert.ok(plan.searchQueries.includes('administrative management'));
  assert.ok(plan.conceptGroups.some((group) => group.includes('administrative management')));
  // Expanded query must stay focused so AND-based indexes still match.
  assert.ok(plan.searchQueries[1].split(/\s+/).length <= 8, `variant too broad: ${plan.searchQueries[1]}`);
});

test('round grace deadline prevents a hanging straggler provider from freezing collection', async () => {
  const startedAt = Date.now();
  let slowAborted = false;
  const events = [];

  for await (const evt of runAgenticBatch({
    query: 'administrative management performance',
    target: 10,
    batchSize: 5,
    topK: 2,
    providers: ['openalex', 'crossref', 'doaj', 'redalyc'],
    roundGraceMs: 40,
    resolveDois: false,
    deps: {
      retrieve: async ({ source, signal }) => {
        if (source === 'redalyc') {
          return new Promise((resolve) => {
            const timer = setTimeout(() => resolve([]), 5000);
            signal?.addEventListener('abort', () => {
              slowAborted = true;
              clearTimeout(timer);
              resolve([]);
            }, { once: true });
          });
        }
        return Array.from({ length: 5 }, (_, idx) => ({
          source,
          title: `Administrative management study ${source} ${idx}`,
          abstract: 'Results showed a statistically significant increase in organizational performance (n=180).',
          year: 2024,
          doi: `10.1234/${source}.${idx}`,
          citationCount: 25 + idx,
          openAccess: true,
        }));
      },
      rerank: async ({ results }) => ({ results, reranked: false }),
      sleep: async () => {},
    },
  })) {
    events.push(evt);
  }

  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 1500, `expected straggler grace to finish fast, took ${elapsedMs}ms`);
  assert.equal(slowAborted, true);
  assert.ok(events.some((e) => e.type === 'provider_done' && e.provider === 'redalyc' && e.reason === 'round_deadline'));
  assert.ok(events.some((e) => e.type === 'done' && e.stats.selectedCount === 2));
});

test('agentic batch emits structured synthesis, evidence quality metadata, and comparative matrix markdown', async () => {
  const events = [];
  const papers = [
    {
      source: 'openalex',
      title: 'Administrative management models in public universities',
      authors: ['María López', 'Carlos Pérez'],
      year: 2024,
      journal: 'Journal of Administrative Science',
      doi: '10.1234/admin.2024.1',
      abstract: 'In a sample of n=320 managers, results showed significant improvements in operational efficiency and service quality.',
      citationCount: 42,
      openAccess: true,
    },
    {
      source: 'scielo',
      title: 'Digital transformation and administrative management efficiency',
      authors: ['Ana Torres'],
      year: 2023,
      journal: 'Revista de Gestión Pública',
      doi: '10.1234/admin.2023.2',
      abstract: 'Results demonstrated a positive relationship between administrative management practices and organizational performance (n=150).',
      citationCount: 19,
      openAccess: true,
    },
  ];

  for await (const evt of runAgenticBatch({
    query: 'búscame 2 articulos científicos de la gestion administrativa',
    target: 10,
    batchSize: 5,
    topK: 2,
    providers: ['openalex'],
    resolveDois: false,
    deps: {
      retrieve: async ({ offset }) => (offset === 0 ? papers : []),
      rerank: async ({ results }) => ({ results, reranked: false }),
      sleep: async () => {},
    },
  })) {
    events.push(evt);
  }

  const selected = events.find((e) => e.type === 'selected');
  const synthesis = events.find((e) => e.type === 'synthesis');
  const summary = events.find((e) => e.type === 'summary');
  const done = events.find((e) => e.type === 'done');

  assert.ok(selected && selected.sources.length === 2);
  assert.ok(typeof selected.sources[0].evidenceScore === 'number');
  assert.ok(['high', 'moderate', 'low'].includes(selected.sources[0].evidenceLevel));
  assert.ok(synthesis && typeof synthesis.overview === 'string' && synthesis.overview.length > 20);
  assert.equal(synthesis.stats.count, 2);
  assert.ok(synthesis.qualityBreakdown.high + synthesis.qualityBreakdown.moderate + synthesis.qualityBreakdown.low === 2);
  assert.ok(done.stats.synthesis && done.stats.discipline.id === 'business_economics');
  assert.match(summary.markdown, /## Síntesis de evidencia/);
  assert.match(summary.markdown, /## Artículos encontrados/);
  assert.match(summary.markdown, /### Matriz comparativa rápida/);
  assert.match(summary.markdown, /\*\*Hallazgo clave:\*\*/);

  // Direct buildSummaryMarkdown contract check with synthesis omitted still works cleanly.
  const minimal = buildSummaryMarkdown({
    query: 'test',
    totalCollected: 1,
    dedupedCount: 1,
    top: [selected.sources[0]],
    providerStats: { openalex: { contributed: 1 } },
  });
  assert.match(minimal, /## Artículos encontrados/);
  assert.doesNotMatch(minimal, /### Matriz comparativa rápida/);
});

test('research-library citation-graph accepts inline sources from chat research results', async (t) => {
  const request = require('supertest');
  const { buildRouteTestApp, installAuthSessionMock, reloadModule } = require('./http-test-utils');
  const auth = installAuthSessionMock();
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    if (/filter=cites(?::|%3A)W777/.test(String(url))) {
      return {
        ok: true,
        json: async () => ({
          results: [{ id: 'https://openalex.org/W888', display_name: 'Citing administrative study', publication_year: 2025, cited_by_count: 5 }],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: 'https://openalex.org/W777',
        display_name: 'Administrative management seed',
        publication_year: 2024,
        doi: 'https://doi.org/10.1234/admin.seed',
        cited_by_count: 12,
        referenced_works: ['https://openalex.org/W111'],
      }),
    };
  };
  t.after(() => {
    auth.restore();
    global.fetch = originalFetch;
  });

  const app = buildRouteTestApp('/api/research-library', reloadModule('../src/routes/research-library'));
  const res = await request(app)
    .post('/api/research-library/citation-graph')
    .set('Authorization', auth.authHeader)
    .send({
      sources: [{ title: 'Administrative management seed', doi: '10.1234/admin.seed', year: 2024 }],
      limit: 3,
    });
  assert.equal(res.status, 200);
  assert.ok(res.body.nodes.some((n) => n.id === 'W777' && n.role === 'seed'));
  assert.ok(res.body.nodes.some((n) => n.id === 'W888' && n.role === 'citing'));
  assert.ok(res.body.nodes.some((n) => n.id === 'W111' && n.role === 'reference'));
});
