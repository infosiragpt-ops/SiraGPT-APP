/**
 * rate-limit-policy — pure helpers that turn environment variables
 * into the four numbers the rate-limit middlewares need (window +
 * three caps), plus a key-generator factory that buckets requests by
 * authenticated user-id when present, falling back to IP for
 * anonymous traffic.
 *
 * Why this exists as its own module:
 *   index.js was parsing four `parseInt` expressions inline, each
 *   with a fallback default. Extracting the parsing logic gives us a
 *   single place to assert that defaults kick in for missing /
 *   malformed values and that valid env values are honored — without
 *   booting express-rate-limit just to test integer parsing. The
 *   key-generator lives here for the same reason: testable in
 *   isolation, no express runtime required.
 */

const jwt = require('jsonwebtoken');
const { isProductionLike } = require('../utils/environment');

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const SENSITIVE_POLICY_MODES = new Set(['distributed', 'memory', 'fail-open']);
const DEFAULT_STORE_RETRY_AFTER_SECONDS = 5;

function parsePositiveInt(value, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function resolveRateLimitConfig(env = process.env) {
  return {
    windowMs: parsePositiveInt(env.RATE_LIMIT_WINDOW_MS, FIFTEEN_MINUTES_MS),
    auth: parsePositiveInt(env.RATE_LIMIT_AUTH_MAX, 30),
    // Background-task creation, RAG indexing, doc generation. Bumped
    // from 60 → 180 per 15 min because real users iterating on a
    // document analysis can easily exceed 60 requests/window (regen,
    // follow-up questions, re-uploads). At 180/15min that's 12/min
    // sustained — still hard to abuse, generous enough not to bite.
    expensive: parsePositiveInt(env.RATE_LIMIT_EXPENSIVE_MAX, 180),
    // General `/api/*` surface: model lists, plan status, history,
    // chat generation. Bumped 1000 → 3000 per 15 min so a long
    // document analysis session (which can chain dozens of file
    // polls + chat regenerations) never trips the limiter for a
    // legitimate user.
    api: parsePositiveInt(env.RATE_LIMIT_API_MAX, 3000),
  };
}

function resolveSensitiveRateLimitPolicy(env = process.env) {
  const production = isProductionLike(env);
  const rawMode = String(env.RATE_LIMIT_SENSITIVE_POLICY || '').trim().toLowerCase();
  const explicit = rawMode.length > 0;
  let configuredMode;
  let valid = true;

  if (explicit) {
    if (SENSITIVE_POLICY_MODES.has(rawMode)) {
      configuredMode = rawMode;
    } else {
      configuredMode = 'invalid';
      valid = false;
    }
  } else if (production) {
    configuredMode = 'distributed';
  } else {
    const storeMode = String(env.RATE_LIMIT_STORE || '').trim().toLowerCase();
    configuredMode = storeMode === 'memory' || !env.REDIS_URL
      ? 'memory'
      : 'fail-open';
  }

  const mode = production
    ? 'distributed'
    : (valid ? configuredMode : 'fail-open');
  const retryAfterRaw = Number.parseInt(
    String(env.RATE_LIMIT_STORE_RETRY_AFTER_SECONDS || ''),
    10,
  );
  const retryAfterSeconds = Number.isFinite(retryAfterRaw)
    && retryAfterRaw >= 1
    && retryAfterRaw <= 300
    ? retryAfterRaw
    : DEFAULT_STORE_RETRY_AFTER_SECONDS;

  return {
    configuredMode,
    mode,
    valid,
    explicit,
    requireDistributed: mode === 'distributed',
    failClosed: mode === 'distributed',
    retryAfterSeconds,
  };
}

function resolveStoreRetryAfterSeconds(error, fallback = DEFAULT_STORE_RETRY_AFTER_SECONDS) {
  const fromBreaker = Number(error && error.retryAfterSeconds);
  if (Number.isFinite(fromBreaker) && fromBreaker >= 1 && fromBreaker <= 300) {
    return Math.ceil(fromBreaker);
  }
  const parsedFallback = Number(fallback);
  if (Number.isFinite(parsedFallback) && parsedFallback >= 1 && parsedFallback <= 300) {
    return Math.ceil(parsedFallback);
  }
  return DEFAULT_STORE_RETRY_AFTER_SECONDS;
}

/**
 * Pull a Bearer token off the request without trusting headers blindly.
 * Honors both the Authorization header and the `token` cookie that
 * `authenticateToken` / `optionalAuth` already accept, so the rate-
 * limit bucket matches whatever later auth middleware would see.
 */
function extractBearerToken(req) {
  if (!req || !req.headers) return null;
  const header = req.headers.authorization || req.headers.Authorization;
  if (typeof header === 'string') {
    const [scheme, value] = header.split(' ');
    if (scheme && scheme.toLowerCase() === 'bearer' && value) return value;
  }
  if (req.cookies && typeof req.cookies.token === 'string' && req.cookies.token) {
    return req.cookies.token;
  }
  return null;
}

/**
 * makeJwtAwareKeyGenerator — returns a function suitable as
 * express-rate-limit's `keyGenerator`. Decodes the bearer token using
 * the supplied JWT secret and buckets by `user:<userId>` when the
 * signature verifies. Anonymous and expired-token traffic falls back
 * to `ip:<req.ip>`.
 *
 * Two design choices worth stating explicitly:
 *
 *   1. We DO verify the JWT signature (`jwt.verify`), not just
 *      `jwt.decode`, so an attacker can't pin their abuse to a
 *      victim's bucket by forging a token. Forgeries silently fall
 *      back to the IP bucket.
 *   2. We DO NOT hit the database to confirm the session row still
 *      exists. The auth middleware does that downstream; for rate-
 *      limiting purposes "this request was signed by a known user"
 *      is the right precondition. Removing the DB lookup keeps the
 *      limiter cheap on the hot path (every /api/ request).
 *
 * If `jwtSecret` is missing/empty, the generator degrades gracefully
 * to IP-only bucketing — a misconfigured deploy is rate-limited, not
 * unlimited.
 */
function makeJwtAwareKeyGenerator(jwtSecret) {
  return function keyGenerator(req) {
    if (jwtSecret) {
      const token = extractBearerToken(req);
      if (token) {
        try {
          const decoded = jwt.verify(token, jwtSecret);
          const userId = decoded && (decoded.userId || decoded.id || decoded.sub);
          if (userId) return `user:${userId}`;
        } catch (_err) {
          // Forged / expired / wrong-secret token → drop to IP bucket.
        }
      }
    }
    // Match express-rate-limit's default. index.js applies the validated
    // TRUST_PROXY_HOPS/CIDR policy, so req.ip reflects only trusted proxies.
    return `ip:${req.ip || 'unknown'}`;
  };
}

/**
 * makeSuperAdminBypass — returns a function suitable as the express-
 * rate-limit `skip` option. Decodes the bearer token with the supplied
 * JWT secret and returns true (i.e. SKIP the limiter) when the
 * verified claims include `isSuperAdmin: true`.
 *
 * Rationale: super admins are the operators of the platform; rate-
 * limiting them prevents them from debugging issues that other users
 * report. The signature is verified just like in keyGenerator so an
 * attacker cannot bypass the limiter with a forged claim. Forged or
 * non-super-admin tokens fall through to the limiter normally.
 *
 * If `jwtSecret` is missing/empty, the function returns `() => false`
 * so a misconfigured deploy stays rate-limited (defense in depth).
 */
function makeSuperAdminBypass(jwtSecret) {
  if (!jwtSecret) return () => false;
  return function skipForSuperAdmin(req) {
    const token = extractBearerToken(req);
    if (!token) return false;
    try {
      const decoded = jwt.verify(token, jwtSecret);
      return Boolean(decoded && decoded.isSuperAdmin === true);
    } catch (_err) {
      return false;
    }
  };
}

/**
 * Session-maintenance routes under /api/auth that a logged-in browser hits
 * on every page load / tab (token check, CSRF seed, refresh, session list,
 * logout). They are NOT credential attempts, so they must ride the general
 * API limiter instead of the 30-per-15-min anti-bruteforce bucket — with the
 * strict bucket, one office IP with two people and a few tabs locked everyone
 * out with «Too many auth attempts».
 */
const AUTH_SESSION_MAINTENANCE_RE = /^\/(me|csrf-token|refresh|logout|sessions(?:\/.*)?)(?:\?.*)?$/;

function isAuthSessionMaintenancePath(path) {
  const p = String(path || '').replace(/^\/api\/auth/, '');
  return AUTH_SESSION_MAINTENANCE_RE.test(p);
}

/**
 * Looking up a launch after losing its first acknowledgement, reading a
 * durable task and downloading its artifacts all use the general read quota.
 * Match only the known routes in agent-task.js: an unknown
 * GET (especially artifact/:id/preview.pdf, which can run LibreOffice) keeps
 * its expensive admission limit. Authentication and ownership stay in the
 * route handlers; these requests must still consume the general API quota.
 * Use originalUrl because Express strips /api/agent from req.path at the
 * expensive mount, and strips /api at the general mount.
 */
function isAgentTaskReadRequest(req) {
  if (req?.method !== 'GET' && req?.method !== 'HEAD') return false;
  const pathname = String(req.originalUrl || '').split('?')[0];
  return /^\/api\/agent\/(?:task-launch|artifacts|artifact\/[a-f0-9]{1,40}|task\/[a-z0-9_-]+(?:\/events)?)\/?$/i.test(pathname);
}

// GET replay only reads a prior chat stream. POST (including a legacy
// resume), HEAD and all other /generate paths retain generation admission.
function isGenerateReplayRead(req) {
  if (req?.method !== 'GET' || typeof req.originalUrl !== 'string') return false;
  return /^\/api\/ai\/generate\/replay\/?$/i.test(req.originalUrl.split('?', 1)[0]);
}

// A submitted document may need several status reads and a download
// redirect. None of those operations can create or edit a document. Match
// only the read routes of doc.js and doc-sandbox/api/router.ts. Express
// receives the original path; encodeURIComponent escapes a key's colon.
const DOCUMENT_RECOVERY_READS = [
  /^\/api\/doc\/receipt\/?$/i,
  /^\/api\/docs\/jobs\/by-key\/(?:[\w.:-]|%3a){1,200}\/?$/i,
  /^\/api\/docs\/jobs\/[\w-]{1,128}(?:\/events|\/artifacts\/[\w-]{1,128}(?:\/download)?)?\/?$/i,
];

function isDocumentRecoveryRead(req) {
  if (req?.method !== 'GET' && req?.method !== 'HEAD') return false;
  if (typeof req.originalUrl !== 'string') return false;
  const path = req.originalUrl.split('?', 1)[0];
  return path.length <= 640 && DOCUMENT_RECOVERY_READS.some(pattern => pattern.test(path));
}

// These POSTs only request a running operation to stop. They must remain
// reachable when generation and ordinary traffic have filled both buckets.
// Do not match other actions (resume, approve, retry), arbitrary "cancel"
// suffixes, billing changes or a query string describing another route.
const RUN_STOPS = [
  /^\/api\/docs\/jobs\/[\w-]{1,128}\/cancel\/?$/i,
  /^\/api\/ai\/stop-stream\/?$/i,
  /^\/api\/agent\/task\/[\w-]{1,200}\/cancel\/?$/i,
  /^\/api\/chats\/[\w-]{1,200}\/run\/[\w-]{1,200}\/cancel\/?$/i,
  /^\/api\/codex\/runs\/[\w-]{1,200}\/cancel(?:-family)?\/?$/i,
  /^\/api\/codex\/projects\/[\w-]{1,200}\/(?:swarms\/[\w-]{1,200}\/cancel|preview\/stop)\/?$/i,
  /^\/api\/agentes-coding\/sessions\/[\w-]{1,200}\/harness\/[\w-]{1,200}\/cancel\/?$/i,
  /^\/api\/opencode\/(?:session\/[\w-]{1,200}\/abort|run\/stop)\/?$/i,
  /^\/api\/code-runner\/[\w-]{1,200}\/stop\/?$/i,
  /^\/api\/goals\/[\w-]{1,200}\/cancel\/?$/i,
  /^\/api\/computer-use\/stop\/?$/i,
];

function isRunControlRequest(req) {
  if (req?.method !== 'POST' || typeof req.originalUrl !== 'string') return false;
  const path = req.originalUrl.split('?', 1)[0];
  return path.length <= 500 && RUN_STOPS.some((pattern) => pattern.test(path));
}

module.exports = {
  isRunControlRequest,
  isDocumentRecoveryRead,
  isGenerateReplayRead,
  isAgentTaskReadRequest,
  isAuthSessionMaintenancePath,
  resolveRateLimitConfig,
  resolveSensitiveRateLimitPolicy,
  resolveStoreRetryAfterSeconds,
  makeJwtAwareKeyGenerator,
  makeSuperAdminBypass,
  extractBearerToken,
  FIFTEEN_MINUTES_MS,
  DEFAULT_STORE_RETRY_AFTER_SECONDS,
};
