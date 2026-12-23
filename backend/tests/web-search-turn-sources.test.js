'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTurnSearchSources, sourceLimit } = require('../src/services/web/turn-search-sources');

const base = 'https://docs.example.org';
const original = { title: 'Ficha', url: base + '/ficha?ref=A', contextIncluded: true };
const query = 'Busca paneles site:docs.example.org -site:old.docs.example.org';
const args = { query: 'referencia de paneles' };
const row = path => ({ url: base + path, title: 'Otra ficha', snippet: 'Solo un ejemplo.', confidence: 'verified' });
const frame = () => ({ role: 'tool', content: 'raw' });
function fixture(changes = {}) {
  const controller = new AbortController();
  const ctx = { signal: controller.signal, userId: 'user-a', chatId: 'chat-a' };
  const sources = createTurnSearchSources({ ...ctx, prompt: query, initial: [original], env: {}, ...changes });
  const prepare = (result, request = args, override = {}, limit = 8000) => {
    sources.register(result, request, { ...ctx, ...override });
    const message = frame();
    sources.prepare(result, message, limit);
    return message;
  };
  return { controller, ctx, sources, prepare };
}

test('a new lookup keeps each prior index and distinguishes documents with their own ref', () => {
  const { prepare, sources } = fixture();
  const results = [row('/ficha?ref=B'), row('/ficha?utm_source=test&ref=A'), row('/ficha?ref=B#section')];
  const before = structuredClone(results);
  const message = prepare({ results });
  assert.deepEqual(JSON.parse(message.content).results.map(r => r.citationIndex), [2, 1, 2]);
  assert.equal(sources.snapshot().sources[1].contextIncluded, false);
  sources.delivered([message]);
  assert.deepEqual(results, before, 'the shared provider response must stay unmodified');
  assert.deepEqual(sources.snapshot().sources, [original, {
    title: 'Otra ficha', url: base + '/ficha?ref=B', snippet: 'Solo un ejemplo.',
    confidence: 'unverified', contextIncluded: true, domain: 'docs.example.org',
  }]);
  assert.equal(sources.snapshot().query, query);
});

test('only the real observation can promote a previously found source, once, without mutating it', () => {
  const found = { ...original, contextIncluded: false };
  const { prepare, sources } = fixture({ initial: [found] });
  const message = prepare({ results: [row('/ficha?ref=A')] });
  assert.equal(sources.snapshot(), null);
  sources.delivered([message]);
  assert.equal(sources.snapshot().sources[0].contextIncluded, true);
  assert.equal(found.contextIncluded, false);
  const confirmed = fixture();
  confirmed.sources.delivered([confirmed.prepare({ results: [row('/ficha?ref=A')] })]);
  assert.equal(confirmed.sources.snapshot(), null, 'no duplicate SSE for identical information');
});

test('parallel completions use call order, preserve the selected cap and never mint indices beyond it', () => {
  for (const dedicated of [false, true]) {
    const env = { SIRAGPT_WEBSEARCH_MAX_SOURCES: '2', SIRAGPT_WEBSEARCH_MAX_SOURCES_DEDICATED: '3' };
    const { sources, ctx } = fixture({ dedicated, env });
    const a = { results: [row('/a')] };
    const b = { results: [row('/b'), row('/c'), row('/ficha?ref=A')] };
    sources.register(b, args, ctx);
    sources.register(a, args, ctx);
    const first = frame(), second = frame();
    sources.prepare(a, first, 8000);
    sources.prepare(b, second, 8000);
    sources.delivered([first, second]);
    assert.equal(sources.snapshot().sources.length, dedicated ? 3 : 2);
    assert.equal(sources.snapshot().sources[1].url, base + '/a');
    assert.equal(JSON.parse(first.content).results[0].citationIndex, 2);
    assert.deepEqual(JSON.parse(second.content).results.map(r => r.citationIndex), [dedicated ? 3 : undefined, undefined, 1]);
  }
  assert.equal(sourceLimit(true, {}), 100);
  assert.equal(sourceLimit(false, {}), 40);
  assert.equal(sourceLimit(true, { SIRAGPT_WEBSEARCH_MAX_SOURCES_DEDICATED: '999' }), 500);
});

test('a result outside the intersection, private destination or malformed site never enters the selection', () => {
  const { prepare, sources } = fixture();
  const hidden = ['https://other.example.org/test', 'https://old.docs.example.org/test', base + '/page?token=fake', 'http://localhost/a'];
  prepare({ results: hidden.map(url => ({ url, title: 'Out of scope' })) });
  prepare({ results: [row('/foo')] }, { ...args, domains: ['sub.docs.example.org'] });
  prepare({ results: [row('/foo')] }, { query: 'panel site:third.example.org' });
  prepare({ results: [row('/foo')] }, { ...args, excludeDomains: ['docs.example.org'] });
  prepare({ results: [row('/foo')] }, { ...args, domains: ['docs.example.org/path'] });
  assert.equal(sources.snapshot(), null);
});

test('account, conversation, signal, permission, quota and object identity are checked before selection', () => {
  const { prepare, sources, ctx } = fixture();
  const results = [row('/nueva')];
  for (const override of [{ userId: 'user-b' }, { chatId: 'chat-b' }, { signal: new AbortController().signal },
    { disableWebSearch: true }, { callSignal: AbortSignal.abort() }]) {
    prepare({ results }, args, override);
  }
  prepare({ error: 'tool_denied', results });
  prepare({ rateLimited: true, results });
  const approved = { results };
  sources.register(approved, args, ctx);
  sources.prepare(structuredClone(approved), frame(), 8000);
  const anotherTurn = fixture();
  anotherTurn.sources.prepare(approved, frame(), 8000);
  assert.equal(anotherTurn.sources.snapshot(), null);
  assert.equal(sources.snapshot(), null);
});

test('Stop discards an unconfirmed search and does not allow a late result to reopen the selection', () => {
  const { controller, prepare, sources } = fixture();
  const pending = prepare({ results: [row('/nueva')] });
  controller.abort();
  sources.delivered([pending]);
  assert.equal(sources.snapshot(), null);
  assert.equal(prepare({ results: [row('/tardia')] }).content, 'raw');
  assert.equal(sources.snapshot(), null);
});

test('truncated, compacted and replaced observations never claim delivery to the model', () => {
  for (const stage of ['oversized', 'compacted', 'replaced']) {
    const { prepare, sources } = fixture();
    const message = prepare({ results: [row('/nueva')] }, args, {}, stage === 'oversized' ? 50 : 8000);
    if (stage === 'oversized') assert.equal(message.content, 'raw');
    if (stage === 'replaced') message.content = '[shortened]';
    sources.delivered(stage === 'compacted' ? [{ ...message }] : [message]);
    assert.equal(sources.snapshot().sources[1].contextIncluded, false);
  }
});

test('a private draft or rewritten tool query does not become search activity', () => {
  const { prepare, sources } = fixture({ initial: [], prompt: 'Lee https://docs.example.org/nota?token=fake\ny revisa el proyecto' });
  const message = prepare({ results: [row('/nueva')] });
  sources.delivered([message]);
  assert.equal(sources.snapshot().query, '');
  assert.doesNotMatch(JSON.stringify(sources.snapshot()), /nota|token=fake|referencia de paneles/);
});
