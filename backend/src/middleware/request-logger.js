/**
 * request-logger — structured one-line JSON access log + request id.
 *
 * Emits a single JSON line per response with method, path, status,
 * duration, user id (if authenticated), request id, ip, user agent.
 * Generates `req.id` via crypto.randomUUID() if no upstream middleware
 * has set it (so this middleware can sit BEFORE body-parser without
 * depending on pino-http to mint the id).
 *
 * Designed for production log shippers — one event per response, JSON
 * encoded, no ANSI colors, never throws. Errors during logging are
 * silently swallowed so logging cannot break a request.
 */

'use strict';

const crypto = require('node:crypto');
const { normalizeRequestId } = require('./request-id');
const { redactPreviewUrl } = require('../utils/preview-url-redaction');

function _safeUuid() {
  try {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  // Fallback for ancient Node — base16 from random bytes.
  return crypto.randomBytes(16).toString('hex');
}

function _clientIp(req) {
  try {
    if (req.ip) return String(req.ip);
    const xff = req.headers && req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
    if (req.socket && req.socket.remoteAddress) return String(req.socket.remoteAddress);
  } catch { /* swallow */ }
  return '';
}

function _userId(req) {
  if (!req) return null;
  if (req.user && (req.user.id || req.user.userId)) {
    return String(req.user.id || req.user.userId);
  }
  return null;
}

function _emit(logger, payload) {
  if (typeof logger === 'function') {
    try { logger(payload); } catch { /* swallow */ }
    return;
  }
  try {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } catch { /* swallow */ }
}

/**
 * Build the middleware. Tests can inject a custom logger to capture
 * payloads without monkey-patching stdout.
 *
 * @param {object} [opts]
 * @param {Function} [opts.logger] - logger(payload) callback
 * @param {Function} [opts.now] - clock (defaults to Date.now)
 * @returns Express middleware (req, res, next)
 */
// Lazy PII-mask require — only loaded when body logging is enabled,
// keeping the hot path free of an extra require + regex compile.
let _piiMask = null;
function _maskForLog(text) {
  if (typeof text !== 'string' || text.length === 0) return text;
  try {
    if (!_piiMask) _piiMask = require('../utils/pii-mask');
    return _piiMask.mask(text);
  } catch (_) {
    return text;
  }
}

function buildRequestLogger(opts = {}) {
  const logger = typeof opts.logger === 'function' ? opts.logger : null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  // Body logging is OFF by default. When the operator opts in via env
  // (SIRAGPT_LOG_REQUEST_BODY=1) we run the body through the PII mask
  // before emitting it to logs.
  const logBody = typeof opts.logBody === 'boolean'
    ? opts.logBody
    : process.env.SIRAGPT_LOG_REQUEST_BODY === '1';

  return function requestLogger(req, res, next) {
    const start = now();

    const incomingRequestId = normalizeRequestId(req.id)
      || normalizeRequestId(req.headers && req.headers['x-request-id']);
    if (incomingRequestId) {
      req.id = incomingRequestId;
    } else {
      try { req.id = _safeUuid(); } catch { req.id = ''; }
    }

    let finished = false;
    function finalize() {
      if (finished) return;
      finished = true;
      const durMs = Math.max(0, now() - start);
      const payload = {
        ts: new Date().toISOString(),
        level: 'info',
        method: req.method || '',
        path: redactPreviewUrl((req.originalUrl || req.url || '').split('?')[0]),
        status: res.statusCode,
        durMs,
        userId: _userId(req),
        reqId: req.id ? String(req.id) : '',
        ip: _clientIp(req),
        ua: (req.headers && req.headers['user-agent']) ? String(req.headers['user-agent']) : '',
      };
      // 'close' before 'finish' = the client (or a proxy) went away mid-
      // response. An SSE turn cut at 40 s otherwise logs exactly like a
      // completed one (`→ 200 (40000 ms)`).
      if (res.writableFinished === false) payload.aborted = true;
      // Why a message was not taken (services/turn-refusals): its code, never its words.
      if (res.statusCode >= 400 && res.locals?.refusal?.code) payload.refusal = res.locals.refusal.code;
      if (logBody && req.body) {
        try {
          const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
          payload.body = _maskForLog(raw).slice(0, 4000);
        } catch { /* swallow */ }
      }
      _emit(logger, payload);
    }

    res.on('finish', finalize);
    res.on('close', finalize);

    next();
  };
}

// Default export is a ready-to-mount middleware that writes to stdout.
const requestLogger = buildRequestLogger();

module.exports = requestLogger;
module.exports.buildRequestLogger = buildRequestLogger;
module.exports.default = requestLogger;
