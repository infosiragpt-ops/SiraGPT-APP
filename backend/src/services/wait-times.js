'use strict';

/**
 * How long each kind of job really takes, learned from the last ones that
 * ended well. The page tells it while the next one is made: «42 % · faltan
 * 18 s». A name goes from wide to narrow (['image', 'edit', 'gpt-image-2']);
 * with few of the narrow one, the wider one answers. They stay in a small file
 * of the uploads folder, so a restart does not forget them.
 */

const fs = require('node:fs');
const path = require('node:path');

const LAST = 20;
const ENOUGH = 3;
const MOST_NAMES = 400;
/** Three of every four end before what was said: early is good news, late is not. */
const SAFE = 0.75;
/** Before any was measured. */
const USUAL_S = {
  image: 35, 'image/edit': 45, 'image/joined': 6, video: 120, 'video/gif': 20, music: 50, speech: 12,
  webdev: 80, viz: 30, math: 25, plan: 45, artifact: 60, research: 40, document: 150,
  model3d: 90, 'model3d/same': 12, 'model3d/flat': 15, 'model3d/flat-drawn': 60, 'model3d/solid': 90, 'model3d/solid-drawn': 140,
};
const USUAL_OTHER_S = 45;

/** «image», «image/edit», «image/edit/gpt-image-2». */
const widening = (names) => names.filter(Boolean).map((_, index, all) => all.slice(0, index + 1).join('/'));

/** @param {{ file?: string|null }} [options] without a file nothing outlives the process (tests) */
function createWaitTimes({ file = null } = {}) {
  let times = null;
  let saving = Promise.resolve();

  function known() {
    if (times) return times;
    times = new Map();
    try {
      for (const [name, list] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
        times.set(name, list.map(Number).filter((ms) => ms > 0).slice(-LAST));
      }
    } catch { /* the first time, or a file cut in half: it learns again */ }
    return times;
  }

  function save() {
    if (!file) return;
    saving = saving.then(async () => {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(`${file}.tmp`, JSON.stringify(Object.fromEntries(times)));
      await fs.promises.rename(`${file}.tmp`, file);
    }).catch((error) => console.warn('[wait-times] not saved:', error.code || error.message));
  }

  return {
    /** Milliseconds that a job like this takes. `units`: how many times the work of one (a set of pictures). */
    expected(names, units = 1) {
      const all = widening(names).reverse();
      const measured = all.map((name) => known().get(name)).find((list) => list?.length >= ENOUGH);
      const one = measured
        ? [...measured].sort((a, b) => a - b)[Math.ceil(measured.length * SAFE) - 1]
        : 1000 * (USUAL_S[all.find((name) => USUAL_S[name])] ?? USUAL_OTHER_S);
      return Math.round(one * Math.max(1, units));
    },
    measured(names, ms, units = 1) {
      if (!(ms > 0)) return;
      for (const name of widening(names)) {
        const list = [...(known().get(name) || []), Math.round(ms / Math.max(1, units))].slice(-LAST);
        // The last used goes last: the first one is the one to forget.
        times.delete(name);
        times.set(name, list);
      }
      while (times.size > MOST_NAMES) times.delete(times.keys().next().value);
      save();
    },
    saved: () => saving,
  };
}

const waitTimes = createWaitTimes({
  file: process.env.NODE_ENV === 'test' ? null : path.join(path.resolve(process.env.UPLOAD_DIR || 'uploads'), '.wait-times.json'),
});

module.exports = { createWaitTimes, waitTimes };
