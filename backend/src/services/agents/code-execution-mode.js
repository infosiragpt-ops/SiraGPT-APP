'use strict';

/**
 * Where code written by a person or a model runs: `isolated` in production,
 * `host` on a developer's machine and in CI. SIRAGPT_CODE_SANDBOX chooses.
 */
function resolveCodeExecutionMode(env = process.env) {
  const raw = String(env.SIRAGPT_CODE_SANDBOX || 'auto').trim().toLowerCase();
  if (raw === 'isolated' || raw === 'container') return 'isolated';
  if (raw === 'host') return 'host';
  return String(env.NODE_ENV || '').trim().toLowerCase() === 'production' ? 'isolated' : 'host';
}

module.exports = { resolveCodeExecutionMode };
