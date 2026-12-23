'use strict';

const { performance } = require('node:perf_hooks');
const { reportedTokens } = require('./token-usage');

const valid = n => Number.isSafeInteger(n) && n >= 0;
const add = (a, b) => Math.min(Number.MAX_SAFE_INTEGER, a + b);

// A turn can retry a truncated call or repair an output in another loop.
// Keep only reported counters, separate from the budget and legacy estimates.
// attempts > responses means the model did not return before Stop. reports
// and splits explain which totals and input/output pairs are actually known.
function createTurnCancellation() {
  const counters = { attempts: 0, responses: 0, reports: 0, splits: 0,
    promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let failure;
  const started = performance.now();
  let firstContentMs = null;
  const snapshot = () => Object.freeze({ ...counters });
  return {
    // The runner receives complete messages. Measure when text or a tool
    // request actually becomes available, never an inferred network TTFT.
    content(message) {
      if (failure || firstContentMs !== null) return;
      if ((typeof message?.content === 'string' && message.content.trim())
        || (Array.isArray(message?.tool_calls) && message.tool_calls.length)) {
        firstContentMs = performance.now() - started;
      }
    },
    // A repair loop shares this turn. Each returned view is cumulative and
    // independent, and finishing a loop does not mark the turn as cancelled.
    snapshot() {
      return {
        usage: snapshot(),
        firstContentMs,
        firstTokenMs: firstContentMs, // legacy buffered response measurement
        turnEndMs: performance.now() - started,
      };
    },
    start() { if (!failure) counters.attempts++; },
    response(usage) {
      if (failure) return;
      counters.responses++;
      const pairs = [[usage?.prompt_tokens, usage?.completion_tokens], [usage?.input_tokens, usage?.output_tokens]];
      const split = pairs.filter(([a, b]) => valid(a) && valid(b))
        .sort(([a, b], [c, d]) => c + d - (a + b))[0];
      if (split) {
        counters.splits++;
        counters.promptTokens = add(counters.promptTokens, split[0]);
        counters.completionTokens = add(counters.completionTokens, split[1]);
      }
      const total = reportedTokens(usage);
      if (split || total || valid(usage?.total_tokens)) {
        counters.reports++;
        counters.totalTokens = add(counters.totalTokens, total);
      }
    },
    // Never attach fields to signal.reason. It may be frozen or shared
    // between unrelated parallel jobs stopped by the same controller.
    stop(signal, legacy) {
      if (failure) return failure;
      const reason = signal?.reason instanceof Error ? signal.reason : null;
      failure = new Error(reason?.message || 'operation_aborted', reason ? { cause: reason } : {});
      failure.name = reason?.name || 'AbortError';
      failure.code = reason?.code ?? 'ABORTED';
      failure.usage = snapshot();
      if (legacy) failure.cancelUsage = legacy;
      return failure;
    },
  };
}

// Optional, in-process only. No default filesystem deletion and no paths
// accepted from tool arguments. The actual sandbox owner still destroys it
// in its own finally block. A slow observer cannot hold that cleanup hostage.
async function finishCancellation({ onCleanup, tmpfsPaths, tmpfsUnlink }) {
  const work = [];
  if (typeof onCleanup === 'function') work.push(Promise.resolve().then(() => onCleanup()));
  if (typeof tmpfsUnlink === 'function' && Array.isArray(tmpfsPaths)) {
    for (const path of new Set(tmpfsPaths.slice(0, 64))) {
      if (typeof path !== 'string' || !/^\/tmp\/sira-[A-Za-z0-9_-][\w.-]{0,126}$/.test(path)) continue;
      work.push(Promise.resolve().then(() => tmpfsUnlink(path)));
    }
  }
  if (!work.length) return;
  let timer;
  try {
    await Promise.race([Promise.allSettled(work), new Promise(resolve => { timer = setTimeout(resolve, 200); })]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { createTurnCancellation, finishCancellation };
