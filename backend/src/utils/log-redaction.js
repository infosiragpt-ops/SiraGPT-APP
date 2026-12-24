'use strict';

/**
 * Shared log redaction helpers.
 *
 * Pino's fast-redact path list is fast but necessarily finite. These helpers
 * add a depth-bounded key-name redaction pass for structured payloads that may
 * contain provider credentials several levels down, and for non-pino agent
 * loggers that serialize JSON directly.
 */

const REDACTION_CENSOR = '[REDACTED]';
const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_ARRAY_ITEMS = 50;

const { redactString } = require('./secret-redactor');

const SENSITIVE_KEYS = new Set([
  'password',
  'passcode',
  'passwd',
  'pwd',
  'token',
  'idtoken',
  'id_token',
  'refreshtoken',
  'refresh_token',
  'accesstoken',
  'access_token',
  'apikey',
  'api_key',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'clientsecret',
  'client_secret',
  'secret',
  'authorization',
  'cookie',
  'set-cookie',
  'privatekey',
  'private_key',
  'secretaccesskey',
  'secret_access_key',
  'webhooksecret',
  'webhook_secret',
  'aadhaar', 'aadhaar_number', 'passport', 'passport_number', 'nino', 'dni', 'dni_pe',
  'bot_token', 'jwt_secret', 'cookie_secret', 'session_secret', 'pkce_verifier',
  'code_verifier', 'smtp_pass', 'smtp_password', 'vault_token', 'signing_secret',
  // Database DSNs are credentials even when the password is absent (remote
  // host/database names and signed Prisma URLs are still sensitive).
  'databaseurl',
  'database_url',
  'directdatabaseurl',
  'direct_database_url',
  'prismadatabaseurl',
  'prisma_database_url',
  'codexdatabasevaultkeys',
  'codex_database_vault_keys',
]);

function normalizeKey(key) {
  return String(key || '').replace(/[\s._-]+/g, '').toLowerCase();
}

const normalizedSensitiveKeys = new Set([...SENSITIVE_KEYS].map(normalizeKey));

function isSensitiveKey(key) {
  const raw = String(key || '').toLowerCase();
  if (SENSITIVE_KEYS.has(raw) || normalizedSensitiveKeys.has(normalizeKey(raw))) return true;
  // Some telemetry adapters flatten nested keys. Match complete path
  // components, not substrings like "tokenCount" or "authorizationMs".
  if (!raw.includes('.')) return false;
  const fields = raw.split('.');
  let suffix = '';
  for (let i = fields.length - 1; i >= Math.max(0, fields.length - 4); i--) {
    suffix = normalizeKey(fields[i]) + suffix;
    if (normalizedSensitiveKeys.has(suffix)) return true;
  }
  return false;
}

function safeString(value, opts) {
  if (!opts.redactor) return redactString(value);
  try {
    const result = opts.redactor(value);
    return typeof result === 'string' ? result : REDACTION_CENSOR;
  } catch {
    return REDACTION_CENSOR;
  }
}

function redactErrorDeep(error, opts, seen, depth) {
  if (depth >= (opts.maxDepth ?? DEFAULT_MAX_DEPTH)) return '[truncated]';
  if (seen.has(error)) return '[circular]';

  seen.add(error);

  // Keep the original prototype so Pino's standard Error serializer retains
  // useful semantics such as `type: "TypeError"`. Copying into a plain object
  // would avoid the leak, but would also silently change the log contract.
  const redacted = Object.create(Object.getPrototypeOf(error));
  for (const key of Object.getOwnPropertyNames(error)) {
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    if (!descriptor) continue;

    let value = opts.censor || REDACTION_CENSOR;
    if (!isSensitiveKey(key)) {
      try { value = redactPayloadDeep(error[key], opts, seen, depth + 1); }
      catch { value = '[unavailable]'; }
    }

    Object.defineProperty(redacted, key, {
      configurable: true,
      enumerable: descriptor.enumerable,
      writable: true,
      value,
    });
  }

  // Some custom Error implementations inherit rather than own these fields.
  // Define safe copies so their prototype getters cannot reintroduce secrets.
  for (const key of ['name', 'message', 'stack']) {
    if (Object.prototype.hasOwnProperty.call(redacted, key)) continue;
    let inherited;
    try {
      inherited = error[key];
    } catch (_err) {
      inherited = '[unavailable]';
    }
    if (inherited == null) continue;
    Object.defineProperty(redacted, key, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: safeString(inherited, opts),
    });
  }

  return redacted;
}

function redactPayloadDeep(value, opts = {}, seen = new WeakSet(), depth = 0) {
  const censor = opts.censor || REDACTION_CENSOR;
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxArrayItems = opts.maxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS;

  if (typeof value === 'string') return safeString(value, opts);
  if (typeof value === 'function') return '[function]';
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value instanceof Date) return opts.jsonOnly ? Date.prototype.toISOString.call(value) : value;
  if (Buffer.isBuffer(value)) return opts.jsonOnly ? '[buffer]' : value;
  if (value instanceof Error && !opts.jsonOnly) return redactErrorDeep(value, opts, seen, depth);
  if (depth >= maxDepth) return '[truncated]';
  if (seen.has(value)) return '[circular]';

  seen.add(value);

  const isArray = Array.isArray(value);
  const out = isArray ? [] : {};
  const keys = isArray
    ? Array.from({ length: Math.min(value.length, maxArrayItems) }, (_, i) => String(i))
    : Object.keys(value);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field) continue;
    // Never call record getters or a custom serializer to extract metadata.
    const child = isSensitiveKey(key) ? censor : !('value' in field) ? '[unavailable]'
      : redactPayloadDeep(field.value, opts, seen, depth + 1);
    Object.defineProperty(out, key, { configurable: true, writable: true, enumerable: true, value: child });
  }
  return out;
}

module.exports = {
  REDACTION_CENSOR,
  SENSITIVE_KEYS,
  isSensitiveKey,
  redactPayloadDeep,
};
