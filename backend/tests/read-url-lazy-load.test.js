'use strict';

const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { test } = require('node:test');

test('read_url registers, rejects and reads pages without loading jsdom in the server', async () => {
  // node:test isolates this file in a fresh process. Observe the real module
  // cache without replacing the loader or stubbing any extraction libraries.
  const jsdomPath = require.resolve('jsdom');
  const tools = require('../src/services/agents/agent-tools');
  const { readPage } = require('../src/skills/read_url/handler')._internal;
  assert.equal(typeof tools.read_url.handler, 'function');
  assert.equal(typeof tools.web_extract.handler, 'function');
  assert.equal(Boolean(require.cache[jsdomPath]), false, 'tool registration eagerly loaded jsdom');

  const pages = {
    '/robots.txt': ['text/plain', 'User-agent: *\nDisallow: /blocked'],
    '/binary': ['application/pdf', 'not a web page'],
    '/short': ['text/html', '<p>tiny</p>'],
    '/article': ['text/html', `<!doctype html><title>Fixture</title><body>
      <p>Read the <strong>guide</strong>.</p>
      <script>document.body.textContent = 'script ran'</script>
    </body>`],
  };
  const requests = [];
  let closed = 0;
  const transport = {
    async lookup() { return [{ address: '93.184.216.34', family: 4 }]; },
    dispatcher() { return { async destroy() { closed++; } }; },
    async request(address, options) {
      const { pathname } = new URL(address);
      requests.push(pathname);
      assert.equal(options.maxRedirections, 0);
      const [type, text] = pages[pathname];
      const body = Readable.from([Buffer.from(text)]);
      body.dump = async () => body.resume();
      return { statusCode: 200, headers: { 'content-type': type }, body };
    },
  };
  const read = path => readPage({ url: 'https://lazy.example' + path }, undefined, transport);

  assert.equal((await read('/blocked')).error, 'robots_disallowed');
  assert.equal((await read('/binary')).error, 'unsupported_content_type');
  assert.equal((await read('/short')).error, 'empty_body');
  assert.deepEqual(requests, ['/robots.txt', '/binary', '/short']);
  assert.equal(Boolean(require.cache[jsdomPath]), false, 'rejected pages loaded jsdom');

  const page = await read('/article');
  assert.equal(Boolean(require.cache[jsdomPath]), false, 'a page was read in the thread that answers people');
  assert.equal(page.title, 'Fixture');
  assert.equal(page.content_markdown, 'Read the **guide**.');
  assert.equal(page.source_url, 'https://lazy.example/article');
  assert.equal(closed, 4);
});
