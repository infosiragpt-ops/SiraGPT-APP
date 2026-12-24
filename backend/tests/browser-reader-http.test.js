'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const article = 'https://docs.example.org/atlas';

async function setup(t, rpm = 60) {
  const home = await mkdtemp(join(tmpdir(), 'sira-reader-'));
  const proc = fork(join(__dirname, 'helpers/workspace-http.cjs'), [], {
    env: {
      PATH: process.env.PATH, HOME: home, NODE_ENV: 'test',
      SIRAGPT_COWORK_STORE_DIR: home, SIRA_QA_READER_HTTP: '1',
      SIRAGPT_FAST_SEARCH_USER_RPM: String(rpm),
    },
    execArgv: ['--require', join(__dirname, '../../scripts/workspace-qa/loopback.cjs')],
  });
  const events = [];
  proc.on('message', msg => { if (!msg.port) events.push(msg); });
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) {
      const end = once(proc, 'exit');
      const timer = setTimeout(() => proc.kill(), 3000);
      if (proc.connected) proc.disconnect();
      try { await end; } finally { clearTimeout(timer); }
    }
    await rm(home, { recursive: true, force: true });
    assert.deepEqual(events.filter(e => e.unexpected || e.failure || e.executed), []);
  });
  const [init] = await once(proc, 'message', { signal: AbortSignal.timeout(16_000) });
  assert.ok(init.port > 0);
  async function post(data, status, other = false, refresh = false) {
    const suffix = refresh ? '?refresh=1' : '';
    const response = await fetch('http://127.0.0.1:' + init.port + '/api/search/reader' + suffix, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(other ? { 'x-test-viewer': 'other' } : {}) },
      body: JSON.stringify(data), signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body).slice(0, 220));
    assert.match(response.headers.get('cache-control'), /private, no-store/);
    return body;
  }
  return { events, post, page: (path, status = 200) => post({ kind: 'page', value: 'https://docs.example.org/' + path }, status) };
}


test('the actual reader router fans out through adapters, scopes, deduplicates and meters uncached searches per actor', async t => {
  const { post, events } = await setup(t, 2);
  const query = { kind: 'search', value: 'atlas solar' };
  const ddg = () => events.filter(e => e.provider === 'api.duckduckgo.com').map(e => e.query);
  const a = await post(query, 200);
  assert.equal(a.results.length, 1);
  assert.equal(a.results[0].url, article);
  assert.equal(a.results[0].title, 'Atlas solar del sur');
  assert.deepEqual(await post(query, 200), a);
  assert.deepEqual(ddg(), ['atlas solar']);
  assert.deepEqual((await post({ ...query, site: 'otro.example.org' }, 200)).results, []);
  assert.equal((await post({ ...query, value: 'energía renovable' }, 429)).error, 'E_QUOTA');
  assert.deepEqual(await post(query, 200), a); // hit allowed after exhaustion
  assert.deepEqual(ddg(), ['atlas solar', 'atlas solar site:otro.example.org']);
  assert.deepEqual(await post(query, 200, true), a); // the other actor needs its own upstream lookup
  assert.deepEqual(ddg(), ['atlas solar', 'atlas solar site:otro.example.org', 'atlas solar']);
});

test('reader refresh reaches the scoped upstream again, while a denied refresh and a normal hit do not', async t => {
  const { post, events } = await setup(t, 2);
  const query = { kind: 'search', value: 'atlas solar', site: 'docs.example.org', freshness: 'week' };
  const upstream = () => events.filter(e => e.provider === 'api.duckduckgo.com').map(e => e.query);
  const initial = await post(query, 200);
  assert.equal(initial.results[0].url, article);
  assert.deepEqual(await post(query, 200), initial);
  assert.deepEqual(upstream(), ['atlas solar site:docs.example.org']);
  assert.deepEqual(await post(query, 200, false, true), initial);
  assert.equal((await post(query, 429, false, true)).error, 'E_QUOTA');
  assert.deepEqual(await post(query, 200), initial);
  assert.deepEqual(upstream(), Array(2).fill('atlas solar site:docs.example.org'));
  assert.deepEqual(await post(query, 200, true, true), initial);
  assert.deepEqual(upstream(), Array(3).fill('atlas solar site:docs.example.org'));
});

test('upstream outage differs from zero matches and invalid input never reaches a provider', async t => {
  const { post, events } = await setup(t);
  const query = { kind: 'search', value: 'atlas solar' };
  for (const data of [{ ...query, site: '127.0.0.1' }, { ...query, userId: 'other' },
    { kind: 'page', value: 'http://localhost/archivo' }, { kind: 'page', value: article + '?token=fiction' }]) {
    assert.equal((await post(data, 400)).error, 'E_PARAMS');
  }
  assert.deepEqual(events.filter(e => e.provider || e.read || e.dns), []);
  assert.deepEqual((await post({ ...query, value: 'café molido' }, 200)).results, []);
  assert.equal((await post({ ...query, value: 'apagón global' }, 502)).error, 'E_PROVIDER');
});

test('redirect through pinned fetch and article extraction returns only visible text and final public URL', async t => {
  const { page, events } = await setup(t);
  assert.deepEqual(await page('ir'), {
    kind: 'page', url: article, domain: 'docs.example.org', title: 'Atlas solar del sur',
    text: 'Lectura integrada del atlas.', truncated: false,
  });
  assert.deepEqual(events.filter(e => e.dns || e.read), [
    { dns: 'docs.example.org' }, { read: 'https://docs.example.org/ir' },
    { dns: 'docs.example.org' }, { read: article },
  ]);
  const capped = await page('grande');
  assert.equal(capped.truncated, true);
  assert.ok(capped.text.length > 35_000 && capped.text.length <= 36_000);
  assert.ok('Luz del sur, '.repeat(3800).startsWith(capped.text), 'no assistant notice in cited article');
});

test('a mixed public/private lookup stops before the second fetch and binary or failed pages stay out of evidence', async t => {
  const { page, events } = await setup(t);
  assert.equal((await page('privado', 400)).error, 'E_PARAMS');
  assert.deepEqual(events.filter(e => e.dns || e.read), [
    { dns: 'docs.example.org' }, { read: 'https://docs.example.org/privado' }, { dns: 'interno.example.org' },
  ]);
  for (const [path, status, error] of [['grafico', 415, 'E_CONTENT'], ['ocupado', 429, 'E_QUOTA'], ['cerrado', 502, 'E_PROVIDER']]) {
    const failure = await page(path, status);
    assert.equal(failure.error, error);
    assert.equal('text' in failure, false);
  }
});

test('six reader tabs can join one in-flight search even when only one upstream lookup fits the budget', async t => {
  const { post, events } = await setup(t, 1);
  const query = { kind: 'search', value: 'atlas solar paralelo' };
  const calls = await Promise.allSettled(Array.from({ length: 6 }, () => post(query, 200)));
  assert.equal(events.filter(e => e.lookup === query.value).length, 6);
  assert.equal(events.filter(e => e.provider === 'api.duckduckgo.com').length, 1);
  assert.equal(calls.filter(r => r.status === 'fulfilled').length, 6, 'every tab must get a result');
  for (const call of calls) assert.equal(call.value.results[0].url, article);
  assert.equal((await post({ ...query, value: 'another query' }, 429)).error, 'E_QUOTA');
});
