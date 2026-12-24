/**
 * read_url — fetch a URL and return its main readable content as markdown.
 *
 * Pure Node stack, no external services:
 *   - `undici.request` for the fetch (Node 18+ native HTTP client)
 *   - `jsdom` for DOM construction
 *   - `@mozilla/readability` for the article extraction (the same
 *     algorithm Firefox Reader View uses)
 *   - `turndown` for HTML → markdown
 *
 * Constraints (per task #58):
 *   - Hard 8s wall-clock timeout for the entire fetch
 *   - 1 MB cap on raw HTML (response bodies larger are truncated)
 *   - 50 000 char cap on the returned markdown
 *   - Identifiable user-agent ("SiraGPTBot/1.0 (+https://siragpt.com)")
 *   - Basic robots.txt check (User-agent: * / SiraGPTBot disallow rules)
 *   - Do NOT follow cross-domain redirects
 *   - jsdom is closed after each extraction to release memory
 *
 * The handler returns a structured object and NEVER throws — failures
 * are surfaced as { error, error_code } so the agent loop can read the
 * observation and course-correct on the next turn (the same convention
 * web_search uses).
 */

const { request } = require('undici');
const { publicAddress, assertSafeTarget, createPinnedDispatcher, resolveTarget } = require('../../services/web/public-target');
const { isPrivateOrReservedAddress } = require('../../services/connectors/web-fetch');
const net = require('node:net');
const { quietVirtualConsole } = require('../../utils/jsdom-quiet');
const { Readability, isProbablyReaderable } = require('@mozilla/readability');
const TurndownService = require('turndown');

const USER_AGENT = 'SiraGPTBot/1.0 (+https://siragpt.com)';
const HARD_TIMEOUT_MS = 8000;
const HTML_BYTE_CAP = 1 * 1024 * 1024; // 1 MB
const DEFAULT_MAX_CHARS = 12000;
const HARD_MAX_CHARS = 50000;
const ROBOTS_CACHE_MAX = 200;
const ROBOTS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min

// Module-level robots.txt cache. A single chat turn often calls read_url
// on several URLs from the same domain; refetching robots.txt every time
// would double the network load and defeats the point of having a budget.
const robotsCache = new Map(); // origin → { ts, rules }

function normalizeUrl(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u;
}

// The loopback fixture is available to node:test only. The legacy flag
// can never open an arbitrary network in a deployed process.
function testLoopback(hostname) {
  return hostname === '127.0.0.1' && process.env.SIRA_READ_URL_ALLOW_PRIVATE === '1'
    && (process.env.NODE_ENV === 'test' || (process.env.NODE_ENV !== 'production' && Boolean(process.env.NODE_TEST_CONTEXT)));
}

function isPrivateOrReservedIp(ip) {
  return !net.isIP(ip) || isPrivateOrReservedAddress(ip);
}

async function assertHostIsPublic(hostname) {
  if (testLoopback(hostname)) return null;
  const target = publicAddress('https://' + hostname + '/');
  if (!target || target.hostname !== hostname) return hostname;
  try { await assertSafeTarget(target); return null; }
  catch { return hostname; }
}

/**
 * Tiny, deliberate robots.txt parser. We only honor `User-agent: *` and
 * `User-agent: SiraGPTBot` groups, and only the `Disallow:` directive.
 * `Allow:` is intentionally ignored — without it we just err on the side
 * of NOT fetching, which is the polite default for a key-less crawler.
 */
function parseRobots(text) {
  const rules = [];
  if (typeof text !== 'string') return rules;
  const lines = text.split(/\r?\n/);
  let activeGroup = null;
  for (let raw of lines) {
    const hashIdx = raw.indexOf('#');
    if (hashIdx >= 0) raw = raw.slice(0, hashIdx);
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (directive === 'user-agent') {
      const v = value.toLowerCase();
      activeGroup = (v === '*' || v === 'siragptbot') ? v : null;
    } else if (directive === 'disallow' && activeGroup) {
      // RFC 9309 §2.2.2: an EMPTY `Disallow:` value means "allow all"
      // for that user-agent group. Preserve the empty string verbatim
      // — pathDisallowed treats path === '' as a no-op.
      rules.push({ agent: activeGroup, path: value });
    }
  }
  return rules;
}

function pathDisallowed(rules, urlPath) {
  if (!rules.length) return false;
  // SiraGPTBot-specific rules take precedence over `*`. If we have any
  // SiraGPTBot block we only consult those, otherwise we fall back to `*`.
  const hasSpecific = rules.some(r => r.agent === 'siragptbot');
  const applicable = rules.filter(r => r.agent === (hasSpecific ? 'siragptbot' : '*'));
  for (const r of applicable) {
    if (r.path === '') continue; // empty Disallow allows everything for that group
    if (urlPath.startsWith(r.path)) return true;
  }
  return false;
}

async function fetchRobots(origin, signal, send, location = origin + '/robots.txt', redirects = 0) {
  const cached = robotsCache.get(origin);
  if (cached && (Date.now() - cached.ts) < ROBOTS_CACHE_TTL_MS) return cached.rules;
  const { statusCode, body, headers } = await send(location, {
    method: 'GET',
    headers: { 'user-agent': USER_AGENT, accept: 'text/plain,*/*;q=0.5' },
    signal,
    bodyTimeout: 4000,
    headersTimeout: 4000,
  });
  let rules = [];
  if (statusCode >= 200 && statusCode < 300) {
    const { buf, truncated } = await readBodyCapped(body, 256 * 1024);
    if (truncated) return null;
    rules = parseRobots(buf.toString('utf8'));
  } else {
    await body.dump();
    signal.throwIfAborted();
    // A robots move may reuse this exact origin's pin, never any other.
    if (statusCode >= 300 && statusCode < 400 && headers?.location && redirects < 2) {
      const next = new URL(headers.location, location);
      if (next.origin !== origin || next.username || next.password || next.search) return null;
      return fetchRobots(origin, signal, send, next.href, redirects + 1);
    }
    // Never cache a transient failure or a blocked move as an empty policy.
    if (statusCode < 400 || statusCode >= 500 || [401, 403, 408, 429].includes(statusCode)) return null;
  }
  signal.throwIfAborted();
  if (robotsCache.size >= ROBOTS_CACHE_MAX) robotsCache.delete(robotsCache.keys().next().value);
  robotsCache.set(origin, { ts: Date.now(), rules });
  return rules;
}

/**
 * Read the response stream up to HTML_BYTE_CAP bytes. We truncate
 * silently rather than failing — a 2 MB article still produces a useful
 * extract from its first MB, and refusing it would force the agent to
 * give up on the source entirely.
 */
async function readBodyCapped(stream, limit = HTML_BYTE_CAP) {
  const chunks = [];
  let total = 0;
  let truncated = false;
  for await (const chunk of stream) {
    if (total + chunk.length > limit) {
      const remaining = limit - total;
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
      truncated = true;
      total = limit;
      break;
    }
    chunks.push(chunk);
    total += chunk.length;
  }
  return { buf: Buffer.concat(chunks, total), truncated };
}

function decodeBody(buf, contentType) {
  // Best-effort charset detection from Content-Type — falls back to UTF-8.
  // We could read <meta charset> but that requires parsing the body twice;
  // 95%+ of modern pages are UTF-8 and the model is robust to the
  // occasional mis-decoded character.
  const m = /charset=["']?([\w-]+)/i.exec(contentType || '');
  const charset = (m && m[1]) ? m[1].toLowerCase() : 'utf-8';
  try {
    return buf.toString(charset === 'utf8' ? 'utf-8' : charset);
  } catch {
    return buf.toString('utf-8');
  }
}

async function execute(args = {}, ctx = {}) {
  return readPage(args, ctx.callSignal || ctx.signal);
}

async function readPage(args, parentSignal, transport = {}) {
  const url = normalizeUrl(args.url);
  if (!url) {
    return { error: 'invalid_url', message: 'url must be an absolute http(s) URL' };
  }
  const maxChars = Math.min(
    Math.max(500, Number(args.maxChars) || DEFAULT_MAX_CHARS),
    HARD_MAX_CHARS,
  );

  const timeout = AbortSignal.timeout(HARD_TIMEOUT_MS);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  const startedAt = Date.now();
  const dispatchers = [];
  const loopback = testLoopback(url.hostname) && url.protocol === 'http:';
  let dom = null;
  try {
    let currentUrl = url;
    let response;
    for (let hop = 0; hop < 4; hop++) {
      signal.throwIfAborted();
      let dispatcher;
      // Even an in-process test redirect cannot switch to another local port.
      const fixture = loopback && currentUrl.origin === url.origin && !currentUrl.username && !currentUrl.password;
      if (!fixture) {
        const target = publicAddress(currentUrl.href);
        if (!target) return { error: 'host_blocked' };
        currentUrl = target;
        const records = await resolveTarget(currentUrl, signal, transport.lookup);
        signal.throwIfAborted();
        dispatcher = (transport.dispatcher || createPinnedDispatcher)(currentUrl.hostname, records);
        dispatchers.push(dispatcher);
      }
      const send = (address, options) => {
        signal.throwIfAborted();
        return (transport.request || request)(address, { ...options, maxRedirections: 0, dispatcher });
      };
      const rules = await fetchRobots(currentUrl.origin, signal, send);
      signal.throwIfAborted();
      if (!rules) return { error: 'robots_unavailable' };
      if (pathDisallowed(rules, currentUrl.pathname + currentUrl.search)) return { error: 'robots_disallowed' };
      response = await send(currentUrl.href, {
        method: 'GET',
        headers: {
          'user-agent': USER_AGENT,
          'accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'accept-language': 'es,en;q=0.7',
        },
        signal,
        bodyTimeout: HARD_TIMEOUT_MS,
        headersTimeout: HARD_TIMEOUT_MS,
      });
      signal.throwIfAborted();
      if (response.statusCode < 300 || response.statusCode >= 400) break;
      const loc = response.headers.location;
      await response.body.dump();
      signal.throwIfAborted();
      if (!loc) return { error: 'redirect_without_location' };
      if (hop === 3) return { error: 'too_many_redirects' };
      let next;
      try { next = new URL(Array.isArray(loc) ? loc[0] : loc, currentUrl); }
      catch { return { error: 'redirect_invalid_location' }; }
      if (next.hostname !== url.hostname) {
        return { error: 'cross_domain_redirect_blocked', from: currentUrl.hostname, to: next.hostname };
      }
      if (!['http:', 'https:'].includes(next.protocol) || (currentUrl.protocol === 'https:' && next.protocol !== 'https:')) {
        return { error: 'unsafe_redirect_scheme' };
      }
      currentUrl = next;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      await response.body.dump().catch(() => {});
      return {
        error: 'http_error',
        status: response.statusCode,
        source_url: currentUrl.toString(),
      };
    }
    const contentType = String(response.headers['content-type'] || '');
    if (contentType && !/html|xml|text\/plain/i.test(contentType)) {
      await response.body.dump().catch(() => {});
      return {
        error: 'unsupported_content_type',
        content_type: contentType,
        source_url: currentUrl.toString(),
      };
    }

    const { buf, truncated } = await readBodyCapped(response.body);
    signal.throwIfAborted();
    const html = decodeBody(buf, contentType);
    if (!html || html.length < 50) {
      return { error: 'empty_body', source_url: currentUrl.toString() };
    }

    // ── Extraction ────────────────────────────────────────────────────
    // Tool registration also runs on plain chat turns. Load the DOM only
    // once a response has passed the network, policy and body checks.
    const { JSDOM } = require('jsdom');
    // JSDOM with no script execution (we never want to run remote JS).
    // url is passed so Readability resolves relative links sensibly.
    dom = new JSDOM(html, {
      url: currentUrl.toString(),
      contentType: 'text/html',
      runScripts: 'outside-only',
      pretendToBeVisual: false,
      virtualConsole: quietVirtualConsole(),
    });
    const doc = dom.window.document;

    // isProbablyReaderable is a cheap heuristic — if it says no, we skip
    // Readability and fall back to a body-text strip. This avoids hangs
    // on Single-Page Apps where there's only a `<div id="root"/>`.
    let article = null;
    if (isProbablyReaderable(doc)) {
      try {
        article = new Readability(doc.cloneNode(true), {
          charThreshold: 200,
          keepClasses: false,
        }).parse();
      } catch {
        article = null;
      }
    }

    // Markdown conversion: prefer Readability's `content` HTML; fall
    // back to <body> text content stripped to plain prose if Readability
    // couldn't find an article.
    const turndown = new TurndownService({
      headingStyle: 'atx',
      bulletListMarker: '-',
      codeBlockStyle: 'fenced',
      emDelimiter: '_',
    });
    turndown.remove(['script', 'style', 'iframe', 'noscript', 'svg', 'video', 'audio']);
    let markdown = '';
    let titleOut = '';
    let byline = '';
    if (article && article.content) {
      markdown = turndown.turndown(article.content || '');
      titleOut = article.title || doc.title || '';
      byline = article.byline || '';
    } else {
      const body = doc.body ? doc.body.innerHTML : '';
      markdown = turndown.turndown(body);
      titleOut = doc.title || '';
    }

    // Collapse runs of blank lines to keep the markdown compact (helps
    // the downstream LLM stay under its tool-message char cap).
    markdown = markdown.replace(/\n{3,}/g, '\n\n').trim();

    const originalLength = markdown.length;
    let capApplied = false;
    if (markdown.length > maxChars) {
      markdown = markdown.slice(0, maxChars) + '\n\n[…contenido recortado al límite de caracteres…]';
      capApplied = true;
    }

    return {
      title: (titleOut || '').slice(0, 300),
      byline: byline ? String(byline).slice(0, 200) : '',
      content_markdown: markdown,
      length: markdown.length,
      original_length: originalLength,
      source_url: currentUrl.toString(),
      truncated_html: truncated,
      truncated_markdown: capApplied,
      readability: Boolean(article),
      fetched_in_ms: Date.now() - startedAt,
    };
  } catch (err) {
    const failure = parentSignal?.aborted ? 'aborted'
      : signal.aborted || /TIMEOUT/.test(err?.code || '') ? 'timeout'
        : err?.code?.startsWith('web_fetch_') ? 'host_blocked' : 'fetch_failed';
    return { error: failure, fetched_in_ms: Date.now() - startedAt };
  } finally {
    for (const dispatcher of dispatchers) {
      try { await dispatcher.destroy(); } catch { /* no further requests on this pin */ }
    }
    // Free the heavy DOM tree explicitly — jsdom holds a lot of cyclic
    // refs that V8's GC won't reclaim for several minutes otherwise.
    if (dom) {
      try { dom.window.close(); } catch { /* dom already torn down */ }
    }
  }
}

module.exports = {
  execute,
  _internal: {
    readPage,
    parseRobots,
    pathDisallowed,
    normalizeUrl,
    isPrivateOrReservedIp,
    assertHostIsPublic,
  },
};
