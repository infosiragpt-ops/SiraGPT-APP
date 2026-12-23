'use strict';

const { redactString } = require('../../../utils/secret-redactor');

// Both ranking and provider selection must agree on which links are the same.
const TRACKING_PARAM_RE = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_[a-z]+|ref_src|igshid)$/i;
const SHARE_ID_HOST = /^(?:(?:(?:music|m)\.)?youtube\.com|youtu\.be|open\.spotify\.com)$/;

function canonicalUrl(raw) {
  try {
    const u = new URL(String(raw));
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    // ref and si can identify a document. Only discard a service-specific
    // share identifier on the hosts that use it for tracking.
    const params = new URLSearchParams();
    for (const [key, value] of u.searchParams) {
      if (TRACKING_PARAM_RE.test(key) || (/^si$/i.test(key) && SHARE_ID_HOST.test(u.hostname))) continue;
      params.append(key, value);
    }
    // Stable by key: keep the order and multiplicity of repeated values.
    params.sort();
    let out = `${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname.replace(/\/+$/, '')}`;
    const qs = params.toString();
    if (qs) out += `?${qs}`;
    // Paths and parameter values can be case-sensitive document IDs.
    return out;
  } catch (_) {
    return null;
  }
}

function readable(value, limit) {
  if (typeof value !== 'string') return '';
  return redactString(value.slice(0, limit + 4096))
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, limit).replace(/[\ud800-\udbff]$/, '');
}

// Both adapters receive a validated publicAddress. A canonical key is
// only for comparison; a result must keep the provider's actual address.
function resultFields(row, address, provider) {
  return {
    title: readable(row.title, 240) || address.hostname.replace(/^www\./, ''),
    url: row.url === address.origin ? address.origin : address.href,
    snippet: readable(row.snippet || row.content, 600),
    ...(row.date || row.age ? { date: readable(row.date || row.age, 40) } : {}),
    source: readable(row.source, 64) || provider,
  };
}

module.exports = { canonicalUrl, readable, resultFields };
