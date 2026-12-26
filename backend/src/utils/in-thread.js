'use strict';

const { Worker } = require('node:worker_threads');

/**
 * Runs one piece of heavy work in a thread of its own, which ends with it, and
 * gives back what it posts. The server goes on answering meanwhile.
 *
 * @param {string} file  the worker: it reads `workerData` and posts one message
 * @param {object} workerData
 * @param {{ signal?: AbortSignal, limitMs: number, heapMb?: number, transferList?: ArrayBuffer[] }} options
 */
function inThread(file, workerData, { signal, limitMs, heapMb = 768, transferList }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const thread = new Worker(file, {
      workerData, transferList, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: heapMb },
    });
    const end = (settle, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      settle(value);
      void thread.terminate();
    };
    const stop = () => end(reject, signal.reason);
    const timer = setTimeout(() => end(reject, new Error('it takes too long')), limitMs);
    thread.once('message', (value) => end(resolve, value));
    thread.once('error', (error) => end(reject, error));
    signal?.addEventListener('abort', stop, { once: true });
  });
}

module.exports = { inThread };
