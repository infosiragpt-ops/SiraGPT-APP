'use strict';

// Totals and split counts describe the same response. Avoid both double
// accounting and accepting an incorrectly low total. No currency conversion.
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;

function reportedTokens(usage) {
  return Math.max(count(usage?.total_tokens),
    count(usage?.prompt_tokens) + count(usage?.completion_tokens),
    count(usage?.input_tokens) + count(usage?.output_tokens));
}

function turnStop(code) {
  return code === 'token_budget' || code === 'credit_ceiling' || code === 'token_usage_unavailable';
}

module.exports = { reportedTokens, turnStop };
