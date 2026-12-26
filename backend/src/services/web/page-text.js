'use strict';

/**
 * A web page as text for the model. Finding the article of a page is heavy work:
 * it is done in a thread of its own, and the server goes on answering meanwhile.
 */

const { Semaphore } = require('../../utils/async-semaphore');
const { inThread } = require('../../utils/in-thread');

const WORKER = require.resolve('../../workers/page-text.worker.js');
const LIMIT_MS = 10_000;
const threads = new Semaphore(2);

/**
 * @param {'article'|'markdown'} reader  one of workers/page-text.worker.js
 * @returns {Promise<{ title: string|null, text: string, byline?: string, readable?: boolean }>}
 *   everything that the page says when its article cannot be read or takes too long
 */
function pageText(reader, html, url, { signal, limitMs = LIMIT_MS } = {}) {
  const read = (page) => inThread(WORKER, page, { signal, limitMs });
  return threads.run(() => read({ reader, html, url }).catch(() => read({ reader: 'everything', html })), { signal });
}

module.exports = { pageText };
