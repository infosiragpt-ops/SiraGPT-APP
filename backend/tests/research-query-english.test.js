'use strict';

// Prod 2026-09-27: «busca papers sobre telemedicina en arxiv» reached arXiv as
// «telemedicina» (the planner read the accentless request as English and had
// no lexicon entry) and arXiv, which only indexes English, returned one
// off-topic record. «telemedicine» returns ten.

const test = require('node:test');
const assert = require('node:assert/strict');
const qi = require('../src/services/research/research-query-intelligence');
const { runAgenticBatch } = require('../src/services/searchBrain/agenticBatch');

test('accentless Spanish requests are Spanish', () => {
  for (const text of ['busca papers sobre telemedicina', 'telemedicina rural en el peru', 'estudios que comparan dos metodos']) {
    assert.equal(qi.detectLanguage(text), 'es', text);
  }
  for (const text of ['federated learning for privacy in hospitals', 'the impact of telehealth on rural care']) {
    assert.equal(qi.detectLanguage(text), 'en', text);
  }
});

test('a Spanish topic gets an English-only query variant', () => {
  for (const [text, english] of [
    ['busca papers sobre telemedicina', 'telemedicine'],
    ['telemedicina rural en el Perú', 'telemedicine rural peru'],
    ['salud mental en adolescentes', 'mental health adolescents'],
    ['calidad de vida en universidades', 'quality of life universities'],
    ['prevalencia de obesidad infantil', 'obesity children prevalence'],
    ['investigacion cualitativa sobre violencia de genero', 'gender violence research qualitative'],
  ]) {
    const plan = qi.analyzeQuery(text, { maxQueries: 3 });
    assert.equal(plan.englishQuery, english, text);
    assert.ok(plan.searchQueries.includes(english), `${text}: ${plan.searchQueries.join(' | ')}`);
    assert.ok(plan.searchQueries[0].length > 0 && plan.searchQueries.length <= 3);
  }
  assert.equal(qi.analyzeQuery('the impact of telehealth on rural care').englishQuery, null);
});

test('«clima laboral» is about people, and the climate is still the climate', () => {
  for (const [text, english] of [
    ['clima laboral en docentes', 'organizational climate teachers'],
    ['artículos sobre el clima organizacional en las empresas', 'business organizational climate'],
    ['clima escolar y convivencia en la escuela', 'school climate convivence escuela'],
    ['cambio climático y agricultura', 'climate change agriculture'],
    ['impacto del clima en la agricultura', 'climate change agriculture impact'],
  ]) {
    const plan = qi.analyzeQuery(text);
    assert.equal(plan.englishQuery, english, text);
    assert.equal(/clim[aá]tico|climate change/i.test(plan.searchQueries.join(' ')), english.includes('climate change'), plan.searchQueries.join(' | '));
  }
  assert.doesNotMatch(qi.analyzeQuery('school climate').searchQueries.join(' '), /climatico|climate change/);
});

test('suffix rules translate productive Latin endings and leave the rest', () => {
  const { suffixToEnglish } = qi._internal;
  for (const [es, en] of [['educacion', 'education'], ['intervenciones', 'interventions'], ['universidad', 'university'],
    ['universidades', 'universities'], ['biologia', 'biology'], ['prevalencia', 'prevalence'], ['tolerancia', 'tolerance'],
    ['autismo', 'autism'], ['administrativa', 'administrative'], ['cualitativa', 'qualitative'], ['cuantitativo', 'quantitative'],
    ['rural', 'rural'], ['covid', 'covid']]) {
    assert.equal(suffixToEnglish(es), en, es);
  }
});

async function lanes(query, providers) {
  const calls = [];
  for await (const _event of runAgenticBatch({
    query, providers, target: 10, batchSize: 5, topK: 3, resolveDois: false,
    deps: {
      retrieve: async ({ source, query: laneQuery }) => { calls.push({ source, query: String(laneQuery) }); return []; },
      rerank: async ({ results }) => ({ results, reranked: false }),
      sleep: async () => {},
    },
  })) { /* drain */ }
  return calls;
}

test('English-only indexes search only the English variant; the rest search every variant', async () => {
  const calls = await lanes('telemedicina rural en el Perú', ['arxiv', 'openalex']);
  const arxiv = calls.filter((call) => call.source === 'arxiv').map((call) => call.query);
  const openalex = calls.filter((call) => call.source === 'openalex').map((call) => call.query);
  assert.ok(arxiv.length > 0 && arxiv.every((q) => q === 'telemedicine rural peru'), arxiv.join(' | '));
  assert.ok(openalex.includes('telemedicina rural peru') && openalex.includes('telemedicine rural peru'), openalex.join(' | '));
  const named = await lanes('busca papers sobre telemedicina en arxiv');
  assert.ok(named.length > 0 && named.every((call) => call.source === 'arxiv' && call.query === 'telemedicine'),
    JSON.stringify(named));
});

test('«5 más»: the articles that the person already has are not given again', async () => {
  const found = [
    { source: 'openalex', title: 'Telemedicina rural en los Andes peruanos', doi: '10.1000/a', year: 2022 },
    { source: 'openalex', title: 'Telemedicina rural y continuidad de la atención', doi: '10.1000/b', year: 2023 },
  ];
  const search = async (given) => {
    const events = [];
    for await (const event of runAgenticBatch({
      query: 'telemedicina rural', providers: ['openalex'], target: 10, batchSize: 5, topK: 5, resolveDois: false, given,
      deps: { retrieve: async ({ offset }) => (offset ? [] : found), rerank: async ({ results }) => ({ results, reranked: false }), sleep: async () => {} },
    })) events.push(event);
    return { titles: (events.find(({ type }) => type === 'selected')?.sources || []).map(({ title }) => title).sort(), report: events.find(({ type }) => type === 'summary').markdown };
  };
  assert.deepEqual((await search()).titles, found.map(({ title }) => title).sort());
  // The same one by its DOI, or by its title when the other index gave none.
  assert.deepEqual((await search([{ doi: 'https://doi.org/10.1000/A' }])).titles, [found[1].title]);
  assert.deepEqual((await search([{ title: found[1].title }])).titles, [found[0].title]);
  const none = await search(found);
  assert.deepEqual(none.titles, []);
  assert.match(none.report, /^## No encontré otros artículos/);
  assert.match((await search([{ doi: '10.1000/z' }])).report, /Telemedicina rural/);
});

test('the years of a request filter the search and are not part of its topic', () => {
  const asked = (text) => { const { filters, topicText } = qi.analyzeQuery(text); return [filters.yearFrom ?? null, filters.yearTo ?? null, topicText]; };
  const now = new Date().getFullYear();
  for (const [text, from, to] of [
    ['artículos sobre clima laboral de 2020 a 2025', 2020, 2025],
    ['artículos sobre clima laboral del 2020 al 2025', 2020, 2025],
    ['artículos sobre clima laboral entre 2020 y 2025', 2020, 2025],
    ['artículos sobre clima laboral 2020-2025', 2020, 2025],
    ['artículos sobre clima laboral desde el año 2022', 2022, null],
    ['artículos sobre clima laboral publicados en 2023', 2023, 2023],
    ['artículos sobre clima laboral de los últimos cinco años', now - 5, null],
  ]) {
    const [a, b, topic] = asked(text);
    assert.deepEqual([a, b], [from, to], text);
    assert.match(topic, /clima laboral/, text);
    assert.doesNotMatch(topic, /20\d\d|años?\b/, text);
  }
  // A year that is the topic stays there.
  const [from, to, topic] = asked('artículos sobre la crisis financiera de 2008');
  assert.deepEqual([from, to], [null, null]);
  assert.match(topic, /2008/);
});
