'use strict';

const rateLimit = require('express-rate-limit');
const {
  isAgentTaskReadRequest,
  isDocumentRecoveryRead,
  isGenerateReplayRead,
  isAuthSessionMaintenancePath,
  isRunControlRequest,
} = require('./rate-limit-policy');

/**
 * One request spends at most one API admission, separate from plan quota,
 * CSRF, ownership checks and idempotency. Express chooses the actual mount.
 * Mark the request only if a specific limiter claims it. This avoids keeping
 * a second prefix list in sync with Express and overmatching sibling paths.
 * All four stores get their own namespace from the same user/IP key factory.
 */
function createApiAdmission({ config, common, bypass }) {
  const admitted = new WeakSet();

  function limiter(bucket, max, accepts, message) {
    return rateLimit({
      ...common(bucket),
      windowMs: config.windowMs,
      max,
      skip(req) {
        if (admitted.has(req) || !accepts(req)) return true;
        admitted.add(req);
        return bypass(req);
      },
      message,
    });
  }

  return {
    // Routine session reads consume the general allowance.
    authLimiter: limiter('auth', config.auth, req => !isAuthSessionMaintenancePath(req.path),
      'Too many auth attempts, please try again later.'),
    expensiveLimiter: limiter('expensive', config.expensive,
      req => !isAgentTaskReadRequest(req) && !isDocumentRecoveryRead(req) && !isGenerateReplayRead(req) && !isRunControlRequest(req),
      'Too many expensive operations, please slow down.'),
    // Stop uses an independent bounded allowance. Do not accidentally
    // charge it to a quota the in-flight generation could already have filled.
    controlLimiter: limiter('run-control', config.expensive, isRunControlRequest,
      'Too many run control requests, please slow down.'),
    apiLimiter: limiter('api', config.api, () => true, 'Too many requests, please try again later.'),
  };
}

module.exports = { createApiAdmission };
