'use strict';

/**
 * What a promise resolves to, or null when it takes longer. What it was doing goes on.
 * @template T
 * @param {number} ms
 * @param {Promise<T>|T} promise
 * @returns {Promise<T|null>}
 */
async function within(ms, promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms, null); })]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { within };
