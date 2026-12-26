'use strict';

// Associate a check with a single request, never with a shared client.
// Only normal SDK options leave the application. The SDK copies them on their
// way, so the check is found by a mark that goes with the copy and says
// nothing. Disable SDK retries since they cannot ask permission again between
// attempts.
const checks = new WeakMap();
const MARK = Symbol('retry check');
// An adapter timeout, client abort or coincidentally named provider error
// must still reach its normal handler. Only our own failed grant is final.
const denied = new WeakSet();
function isPermissionDenial(error) { return denied.has(error); }

function guardedRetryOptions(options, allowed) {
  const mark = {};
  checks.set(mark, allowed);
  return { ...options, maxRetries: 0, [MARK]: mark };
}

async function confirmRetry(options) {
  const check = checks.get(options?.[MARK]);
  if (!check) return;
  const error = Object.assign(new Error('llm_failover_denied'), { code: 'LLM_FAILOVER_DENIED' });
  if (options.signal?.aborted) throw error;
  let granted = false;
  try { granted = await check() === true; } catch { /* Fail closed. */ }
  if (!granted) denied.add(error);
  if (!granted || options.signal?.aborted) throw error;
}

module.exports = { guardedRetryOptions, confirmRetry, isPermissionDenial };
