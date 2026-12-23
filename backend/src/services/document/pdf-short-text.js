'use strict';

const { Worker } = require('node:worker_threads');
const { scoreTextLayerPage } = require('./mixed-pdf');
let active = 0;

function inspect(data, signal) {
  if (active >= 2 || signal?.aborted) return Promise.resolve([]);
  return new Promise(resolve => {
    let worker;
    try {
      worker = new Worker(require.resolve('./pdf-short-text-worker.cjs'), {
        env: {}, workerData: data,
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
      });
    } catch { resolve([]); return; }
    active++;
    let finished = false;
    const timer = setTimeout(cancel, 3200);
    function finish(pages) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve(pages);
      void worker.terminate().catch(() => {});
    }
    function cancel() { finish([]); }
    worker.once('exit', () => { active--; cancel(); });
    worker.once('error', cancel);
    worker.once('message', pages => finish(Array.isArray(pages) ? pages : []));
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

// Preserve the existing OCR plan unless a second reader confirms the complete
// short title and the page has no other drawing instructions. A stamp, number
// or garbled layer is never proof that a scanned page can be skipped.
async function verifyShortPages(filename, pages, plan, signal) {
  if (typeof filename !== 'string' || !plan?.counts?.short || pages.length > 32 || signal?.aborted) return plan;
  const candidates = pages.filter(({ page, text }) => plan.reasons[page] === 'short' &&
    !plan.emptyLayerPages.includes(page) && text.length <= 80 && /\p{L}{2,}/u.test(text) &&
    text.trim().length <= 24 && !scoreTextLayerPage(text.trim()).garbled);
  if (!candidates.length || candidates.length > 8) return plan;
  const result = await inspect({ filename, total: pages.length, candidates }, signal);
  const verifiedShortPages = candidates.map(p => p.page).filter(page => result.includes(page));
  if (!verifiedShortPages.length || signal?.aborted) return plan;
  const reasons = { ...plan.reasons };
  for (const page of verifiedShortPages) delete reasons[page];
  const ocrPages = plan.ocrPages.filter(page => !verifiedShortPages.includes(page));
  return { ...plan, reasons, ocrPages, verifiedShortPages, kind: ocrPages.length ? 'mixed' : 'text',
    counts: { ...plan.counts, short: plan.counts.short - verifiedShortPages.length } };
}

module.exports = { verifyShortPages };
