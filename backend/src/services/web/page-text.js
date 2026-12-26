'use strict';

/**
 * A web page as text for the model. Finding the article of a page is heavy work:
 * it is done in a thread of its own, and the server goes on answering meanwhile.
 */

const { Worker } = require('node:worker_threads');
const { Semaphore } = require('../../utils/async-semaphore');

const LIMIT_MS = 10_000;
const HEAP_MB = 768;
const threads = new Semaphore(2);

function inThread(page, signal, limitMs) {
  return new Promise((resolve, reject) => {
    const thread = new Worker(require.resolve('../../workers/page-text.worker.js'), {
      workerData: page, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
    });
    const end = (settle, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      settle(value);
      void thread.terminate();
    };
    const stop = () => end(reject, signal.reason);
    const timer = setTimeout(() => end(reject, new Error('it takes too long')), limitMs);
    thread.once('message', (text) => end(resolve, text));
    thread.once('error', (error) => end(reject, error));
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * @param {'article'|'markdown'} reader  one of workers/page-text.worker.js
 * @returns {Promise<{ title: string|null, text: string, byline?: string, readable?: boolean }>}
 *   everything that the page says when its article cannot be read or takes too long
 */
function pageText(reader, html, url, { signal, limitMs = LIMIT_MS } = {}) {
  return threads.run(() => inThread({ reader, html, url }, signal, limitMs).catch(() => {
    signal?.throwIfAborted();
    return inThread({ reader: 'everything', html }, signal, limitMs);
  }), { signal });
}

module.exports = { pageText };
