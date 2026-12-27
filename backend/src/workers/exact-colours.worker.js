'use strict';

/**
 * Colours that were given by their code, exactly. An image model paints
 * «#E4002B» as a red that is nearly that one: what is that red moves to its
 * code, what is only near it moves less, and the rest stays as it is.
 */

const { isMainThread, parentPort, workerData } = require('node:worker_threads');

const SAME = 18; // in levels of 255: this near, it is that colour
const OTHER = 66; // and from here on, another one

/**
 * @param {Uint8Array} data  the points of a picture; they change in place
 * @param {number} channels
 * @param {Array<{ from: number[], to: number[] }>} moves  what each colour was painted as, and what it has to be
 */
function move(data, channels, moves) {
  const ways = moves.map(({ from, to }) => ({ from, by: to.map((value, k) => value - from[k]) }));
  for (let i = 0; i < data.length; i += channels) {
    let least = OTHER * OTHER;
    let way = null;
    for (const one of ways) {
      const [r, g, b] = [data[i] - one.from[0], data[i + 1] - one.from[1], data[i + 2] - one.from[2]];
      const far = r * r + g * g + b * b;
      if (far < least) { least = far; way = one; }
    }
    if (!way) continue;
    const part = least <= SAME * SAME ? 1 : (OTHER - Math.sqrt(least)) / (OTHER - SAME);
    for (let k = 0; k < 3; k += 1) data[i + k] = Math.max(0, Math.min(255, Math.round(data[i + k] + way.by[k] * part)));
  }
  return data;
}

if (!isMainThread && workerData?.moves) {
  const data = move(workerData.data, workerData.channels, workerData.moves);
  parentPort.postMessage({ data }, [data.buffer]);
}

module.exports = { move };
