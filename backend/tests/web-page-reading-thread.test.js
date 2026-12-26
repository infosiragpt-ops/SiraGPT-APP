'use strict';

// A web page is read apart: the server answers everybody else meanwhile.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { pageText } = require('../src/services/web/page-text');
const { executeAgentWebFetch } = require('../src/services/agent-harness/tools/web-fetch-tool');
const { readPage } = require('../src/skills/read_url/handler')._internal;

const URL = 'https://site.example/informe';
const SENTENCE = 'La gestión administrativa requiere planificación, organización, dirección y control.';
const pageOf = (sections) => `<title>Informe</title><nav>Menú</nav><article>${
  `<h2>Título</h2><p>${SENTENCE} <a href="/b">enlace</a></p>`.repeat(sections)}</article>`;
const LARGE = pageOf(700); // 100 KB
const HUGE = pageOf(13_000); // 2 MB
const lookup = async () => [{ address: '93.184.216.34', family: 4 }];

/** Does the work and counts the times that the server could answer somebody else. */
async function attending(work) {
  let turns = 0;
  const timer = setInterval(() => { turns++; }, 5);
  try { return { page: await work(), turns }; } finally { clearInterval(timer); }
}

test('web_fetch reads a page while the server keeps answering', async () => {
  const fetch = async () => new Response(LARGE, { headers: { 'content-type': 'text/html' } });
  const { page, turns } = await attending(() => executeAgentWebFetch({ url: URL }, { fetch, lookup }));
  assert.equal(page.title, 'Informe');
  assert.match(page.text, /^## Título\n\nLa gestión administrativa .* \[enlace\]\(https:\/\/site\.example\/b\)/);
  assert.ok(turns > 20, `the server could answer ${turns} times`);
});

test('read_url reads a page while the server keeps answering', async () => {
  const transport = {
    lookup,
    dispatcher: () => ({ async destroy() {} }),
    async request(address) {
      const body = Readable.from([Buffer.from(address.endsWith('/robots.txt') ? '' : LARGE)]);
      body.dump = async () => body.resume();
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body };
    },
  };
  const { page, turns } = await attending(() => readPage({ url: URL }, undefined, transport));
  assert.equal(page.title, 'Informe');
  assert.equal(page.readability, true);
  assert.match(page.content_markdown, /^## Título\n\nLa gestión administrativa/);
  assert.ok(turns > 20, `the server could answer ${turns} times`);
});

test('a page whose article takes too long gives everything that it says', async () => {
  const { page, turns } = await attending(() => pageText('article', HUGE, URL, { limitMs: 3500 }));
  assert.equal(page.title, 'Informe');
  assert.ok(page.text.startsWith(`MenúTítulo${SENTENCE} enlace`), page.text.slice(0, 120));
  assert.ok(turns > 100, `the server could answer ${turns} times`);
});

test('Stop pressed before the reading starts leaves nothing being read', async () => {
  const stop = new AbortController();
  const reason = new Error('stopped by the person');
  const page = pageText('article', LARGE, URL, { signal: stop.signal });
  stop.abort(reason);
  await assert.rejects(page, (error) => error === reason);
});

test('Stop ends the reading at once, also for the pages that wait for their turn', async () => {
  const stop = new AbortController();
  const reason = new Error('stopped by the person');
  const pages = Array.from({ length: 4 }, () => pageText('article', HUGE, URL, { signal: stop.signal }));
  setTimeout(() => stop.abort(reason), 300);
  const started = performance.now();
  for (const page of await Promise.allSettled(pages)) assert.equal(page.reason, reason);
  assert.ok(performance.now() - started < 3000);
  // Their places are free again.
  assert.deepEqual(await pageText('article', '<title>Hola</title><p>Buen día</p>', URL), { title: 'Hola', text: 'Buen día' });
});
