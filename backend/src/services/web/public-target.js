'use strict';

// Shared by the public reader, web_fetch and the Markdown read_url skill.
// Treat each hop separately. Once DNS has been checked the connection must
// use ONLY those records, retaining the hostname for TLS and the Host header.
const net = require('node:net');
const { Agent } = require('undici');
const { isPrivateOrReservedAddress, resolveAndAssertSafe, WebFetchError } = require('../connectors/web-fetch');
const { SENSITIVE_QUERY_KEYS, redactString } = require('../../utils/secret-redactor');

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data', // EC2 IMDS alias
  'metadata.azure.com',
]);

/** Throws WebFetchError when the URL is not a safe public http(s) target. */
function assertSafeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch (_) {
    throw new WebFetchError('web_fetch_invalid_url', 400, 'url is not a parseable absolute URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebFetchError('web_fetch_unsupported_scheme', 400, `only http and https are supported (got ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new WebFetchError('web_fetch_credentials_rejected', 400, 'URLs with embedded credentials are not allowed');
  }
  // URL normalizes an explicitly specified protocol-default port to "".
  // Any remaining port is non-standard (including https:80 / http:443) and
  // would turn this public-page reader into a service/port scanner.
  if (parsed.port) {
    throw new WebFetchError(
      'web_fetch_nonstandard_port_rejected',
      400,
      'only the default HTTP/HTTPS ports are reachable from this tool',
    );
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new WebFetchError('web_fetch_no_host', 400, 'url has no host component');
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new WebFetchError('web_fetch_blocked_host', 400, `host "${host}" is not reachable from this tool`);
  }
  if (net.isIP(host)) {
    // Hostnames are required even for globally routed addresses. Besides
    // reducing abuse, this prevents hairpin/NAT routes to a host's own public
    // IP from bypassing an external firewall.
    throw new WebFetchError(
      isPrivateOrReservedAddress(host) ? 'web_fetch_blocked_host' : 'web_fetch_ip_literal_rejected',
      400,
      'IP literal targets are not reachable from this tool',
    );
  }
  return parsed;
}

async function assertSafeTarget(parsedUrl, lookup) {
  const host = parsedUrl.hostname.replace(/^\[|\]$/g, '');
  const family = net.isIP(host);
  if (family) throw new WebFetchError('web_fetch_ip_literal_rejected', 400, 'a public hostname is required');
  const addresses = await resolveAndAssertSafe(host, lookup);
  if (addresses.some(row => !net.isIP(row.address) || row.family !== net.isIP(row.address))) {
    throw new WebFetchError('web_fetch_dns_invalid', 502, 'DNS returned an invalid address');
  }
  return addresses;
}

// DNS doesn't accept an AbortSignal. Release the turn immediately, and never
// start a request if a cancelled lookup completes later.
async function resolveTarget(url, signal, lookup) {
  signal.throwIfAborted();
  const stopped = Promise.withResolvers();
  const onAbort = () => stopped.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const addresses = await Promise.race([assertSafeTarget(url, lookup), stopped.promise]);
    signal.throwIfAborted();
    return addresses;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function createPinnedLookup(expectedHost, records) {
  const host = String(expectedHost || '').toLowerCase();
  const safeRecords = (Array.isArray(records) ? records : [])
    .map((record) => ({
      address: String(record?.address || ''),
      family: Number(record?.family) || net.isIP(String(record?.address || '')),
    }))
    .filter((record) => record.address && [4, 6].includes(record.family));
  if (!host || !safeRecords.length) throw new WebFetchError('web_fetch_dns_empty', 502, 'DNS returned no usable addresses');

  return (hostname, options, callback) => {
    if (String(hostname || '').toLowerCase() !== host) {
      const error = new Error('pinned DNS hostname mismatch');
      error.code = 'EAI_FAIL';
      callback(error);
      return;
    }
    const opts = options && typeof options === 'object' ? options : {};
    const requestedFamily = Number(opts.family) || 0;
    const candidates = requestedFamily
      ? safeRecords.filter((record) => record.family === requestedFamily)
      : safeRecords;
    const selected = candidates.length ? candidates : safeRecords;
    if (opts.all) {
      callback(null, selected.map((record) => ({ ...record })));
      return;
    }
    callback(null, selected[0].address, selected[0].family);
  };
}

function createPinnedDispatcher(host, records) {
  return new Agent({
    connect: {
      lookup: createPinnedLookup(host, records),
    },
  });
}

function assertPublicAddress(value, maxLength = 2048) {
  const rejected = () => new WebFetchError('web_fetch_not_public', 400, 'a public URL without private parameters is required');
  if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f]/.test(value)) throw rejected();
  const url = assertSafeUrl(value);
  if (!url.hostname.includes('.') || url.hostname.endsWith('.') || url.hostname.endsWith('.lan')) throw rejected();
  for (const key of url.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.includes(key.toLowerCase()) || /(?:token|secret|password|api[-_]?key|signature|^key$)/i.test(key)) throw rejected();
  }
  url.hash = '';
  if (redactString(url.href) !== url.href) throw rejected();
  return url;
}

function publicAddress(value) {
  try { return assertPublicAddress(value); }
  catch { return null; }
}

// Search queries are sent to search providers. Never infer a query from
// a rejected address, pasted credentials, an email or an internal URL.
function canSearch(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  // The search engine normalizes compatibility characters and trims
  // punctuation. Check both forms before forwarding terms or previewing them.
  const terms = value.normalize('NFKC').replace(/^[¿¡\s]+/, '').replace(/[?!.\s]+$/, '');
  return publicTerms(value) && (terms === value || (Boolean(terms) && publicTerms(terms)));
}

function publicTerms(value) {
  if (/[\u0000-\u001f]|[a-z][\w+.-]{0,40}:\/\/|(?:^|\s)(?:localhost\b|\/\/|file:|javascript:|data:)|\S@\S+\.\S/i.test(value)) return false;
  if (/(?:^|\s)(?:\d+\.){3}\d+(?:[/:?#\s]|$)|(?:^|\s)[^\s/]+\.[^\s/]+[/?#][^\s]+/i.test(value)) return false;
  if (/\.(?:lan|local|internal|localhost)\b|\b(?:access[-_]?token|token|secret|password|contrase[ñn]a|clave|api[-_]?key|authorization)\s*[:=]\s*\S/i.test(value)) return false;
  return redactString(value) === value;
}

module.exports = {
  assertSafeUrl, assertSafeTarget, resolveTarget, assertPublicAddress, createPinnedLookup, createPinnedDispatcher, publicAddress, canSearch,
};
