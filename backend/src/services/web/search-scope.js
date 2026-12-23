'use strict';

const { publicAddress } = require('./public-target');

// A search site is a DNS name, never an address, path, wildcard, operator
// expression or credential. Match the actual host (including a typed www.).
function publicSite(value) {
  if (typeof value !== 'string') return null;
  const host = value.trim();
  if (!host || host.length > 253 || /[^\p{L}\p{M}0-9.-]/u.test(host)) return null;
  const name = publicAddress('https://' + host)?.hostname;
  if (!name || name.length > 253 || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name)) return null;
  if (name.split('.').some(part => part.length > 63 || part.startsWith('-') || part.endsWith('-'))) return null;
  return name;
}

function normalizeDomainList(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > 20) return null;
  const names = new Set();
  for (const item of list) {
    const host = typeof item === 'string' && item.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
    const site = publicSite(host);
    if (!site) return null;
    names.add(site);
  }
  return [...names];
}

function matchesSite(host, site) {
  return host === site || host.endsWith('.' + site);
}

function siteAllowed(host, domains, excludeDomains) {
  return (!domains.length || domains.some(site => matchesSite(host, site))) &&
    !excludeDomains.some(site => matchesSite(host, site));
}

// Only standalone operators constrain discovery. A quoted example, a
// snippet of code or "sitio web" in Spanish is not a site selection.
const QUOTE_PAIRS = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’', '«': '»' };
function quoteAfter(word, close) {
  for (const { 0: char, index } of word.matchAll(/["'`“”‘’«»]/gu)) {
    const inWord = index && /[\p{L}\p{N}]/u.test(word[index - 1]);
    // O'Brien, students' notes and an 8" screen do not open a quote.
    if (!close && !inWord) close = QUOTE_PAIRS[char];
    else if (close === char && !(char === "'" && inWord && /[\p{L}\p{N}]/u.test(word[index + 1] || ''))) close = '';
  }
  return close;
}

// Constraints from distinct callers intersect. [] means unrestricted,
// so an empty intersection must never be represented by an empty list.
function intersectSites(allowed, selected) {
  if (!allowed.length) return selected;
  if (!selected.length) return allowed;
  const sites = new Set([
    ...allowed.filter(host => selected.some(site => matchesSite(host, site))),
    ...selected.filter(host => allowed.some(site => matchesSite(host, site))),
  ]);
  return sites.size && sites.size <= 20 ? [...sites] : null;
}

function resolveSearchScope(query, { domains, excludeDomains } = {}) {
  let allowed = normalizeDomainList(domains);
  const denied = normalizeDomainList(excludeDomains);
  if (!allowed || !denied) return null;
  if (/(?:^|[\s¿¡(])-?site:/iu.test(query)) {
    const sites = new Set();
    const terms = [];
    let close = '';
    let lastSite;
    for (const [word] of query.matchAll(/\S+/gu)) {
      const op = !close && /^[¿¡(]*(-?)site:(.+)$/iu.exec(word);
      if (!op) {
        close = quoteAfter(word, close);
        terms.push(word);
        continue;
      }
      // Bound punctuation stripping before validating the DNS name.
      if (op[2].length > 260) return null;
      let host = op[2].replace(/[),.;:?!]+$/u, '');
      if (QUOTE_PAIRS[host[0]] === host.at(-1)) host = host.slice(1, -1);
      const site = publicSite(host);
      if (!site) return null;
      if (op[1]) {
        if (!denied.includes(site)) denied.push(site);
      } else sites.add(site);
      if (sites.size > 20 || denied.length > 20) return null;
      // "site:a OR site:b": the connector is not a relevance keyword.
      if (lastSite !== undefined && terms.length === lastSite + 1 && /^(?:OR|O)$/i.test(terms.at(-1))) terms.pop();
      lastSite = terms.length;
    }
    if (lastSite !== undefined && terms.length) query = terms.join(' ');
    allowed = intersectSites(allowed, [...sites]);
    if (!allowed) return null;
  }
  if (allowed.length && allowed.every(host => !siteAllowed(host, [], denied))) return null;
  return { query, domains: allowed, excludeDomains: denied };
}

// Use site: for engines supporting a single site. Always enforce scope
// separately on the returned URLs, independent of provider behaviour.
function providerQuery(providerId, query, domains) {
  return domains.length === 1 && ['brave', 'duckduckgo'].includes(providerId)
    ? query + ' site:' + domains[0]
    : query;
}

module.exports = { publicSite, normalizeDomainList, matchesSite, siteAllowed, providerQuery, resolveSearchScope };
