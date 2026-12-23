'use strict';

// The built-in reader is a stateless public-web client. It receives no
// desktop session, connector credentials or model instructions. Results are
// data. Opening a link never authorizes an action or adds it to memory.
const { z } = require('zod');
const { fastSearch } = require('../agents/web-search/fast-search');
const { executeAgentWebFetch } = require('../agent-harness/tools/web-fetch-tool');
const { publicSite, matchesSite } = require('./search-scope');
const { canSearch, publicAddress } = require('./public-target');
const { redactString } = require('../../utils/secret-redactor');
const { bindRequestAbort, signalWithTimeout } = require('../../utils/abort-signal');

const input = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('search'), value: z.string().trim().min(2).max(400),
    site: z.string().trim().min(1).max(253).optional(),
    freshness: z.enum(['day', 'week', 'month', 'year']).optional(),
  }).strict(),
  z.object({ kind: z.literal('page'), value: z.string().trim().min(1).max(2048) }).strict(),
]);

const invalid = [400, 'E_PARAMS', 'Usa una consulta o una dirección web pública sin credenciales.'];
const unavailable = [502, 'E_PROVIDER', 'La fuente no respondió. Prueba otra fuente o vuelve a intentarlo.'];
const timeout = [504, 'E_TIMEOUT', 'Se agotó el tiempo de lectura. Puedes reintentar la consulta.'];
const limited = [429, 'E_QUOTA', 'Espera un minuto antes de volver a buscar.'];
const PAGE_CHARS = 36_000;

// Apply the display cap after redaction and never split a surrogate pair.
// Bounded lookahead includes text immediately beyond the display boundary.
function visibleText(value, limit) {
  const safe = redactString(String(value).slice(0, limit + 4096));
  const text = safe.slice(0, limit).replace(/[\ud800-\udbff]$/, '');
  return { text, truncated: safe.length !== text.length || value.length > limit };
}

function describeResults(hits, site) {
  const unique = new Map();
  for (const hit of hits.slice(0, 20)) {
    const url = publicAddress(hit?.url);
    if (!url || unique.has(url.href) || (site && !matchesSite(url.hostname, site))) continue;
    const date = typeof hit.date === 'string'
      ? visibleText(hit.date, 40).text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
      : '';
    unique.set(url.href, {
      url: url.href,
      title: visibleText(hit.title || url.hostname, 240).text,
      snippet: visibleText(hit.snippet || '', 600).text,
      ...(date ? { date } : {}),
      domain: url.hostname.replace(/^www\./, ''),
    });
    if (unique.size === 10) break;
  }
  return [...unique.values()];
}

function createReaderHandler({ search = fastSearch, read = executeAgentWebFetch } = {}) {
  return async function browse(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    const fail = ([status, error, message]) => res.status(status).json({ error, message });
    const userId = req.user?.id;
    if (!userId) return fail([401, 'E_AUTH', 'Inicia sesión para abrir el navegador.']);
    const parsed = input.safeParse(req.body);
    if (!parsed.success) return fail(invalid);
    const { kind, value } = parsed.data;
    const lifecycle = bindRequestAbort(req, res);
    const signal = signalWithTimeout(lifecycle.signal, 16_000);
    try {
      if (kind === 'search') {
        const site = parsed.data.site && publicSite(parsed.data.site);
        if (!canSearch(value) || (parsed.data.site && !site)) return fail(invalid);
        const time = parsed.data.freshness ? { freshness: parsed.data.freshness } : {};
        const result = await search(value, {
          userId, maxResults: 10, signal, ...(site ? { domains: [site] } : {}), ...time,
          ...(req.query?.refresh === '1' ? { refresh: true } : {}),
        });
        signal.throwIfAborted();
        if (result.rateLimited) return fail(limited);
        if (result.invalidScope) return fail(invalid);
        const results = describeResults(result.results || [], site);
        if (!results.length && result.attempts?.length && !result.attempts.some(a => a.ok)) return fail(unavailable);
        return res.json({ kind, query: value, ...(site ? { site } : {}), ...time, results });
      }
      const address = publicAddress(value);
      if (!address) return fail(invalid);
      // DNS pinning, redirect validation and a bounded text body are shared
      // with the web_fetch tool. Never fall back to arbitrary HTTP or HTML.
      let captured;
      const page = await read({ url: address.href, maxChars: PAGE_CHARS }, {
        signal, validateRedirect: publicAddress,
        // Capture the extractor's text before the agent tool appends its
        // own truncation notice. It must not appear as source material.
        onExtractedText({ text, truncated }) {
          if (typeof text === 'string') captured = { ...visibleText(text, PAGE_CHARS), partial: truncated };
        },
      });
      signal.throwIfAborted();
      if (page.status === 429) return fail(limited);
      if (!(page.status >= 200 && page.status < 300)) return fail(unavailable);
      const display = captured || visibleText(page.text || '', PAGE_CHARS);
      if (!display.text.trim()) return fail([415, 'E_CONTENT', 'No encontré texto legible. Prueba el modo interactivo o descarga el archivo desde su sitio.']);
      const final = publicAddress(page.finalUrl || address.href);
      if (!final) return fail(invalid);
      return res.json({
        kind, url: final.href, domain: final.hostname.replace(/^www\./, ''),
        title: visibleText(page.title || final.hostname, 240).text,
        text: display.text, truncated: Boolean(page.truncated || display.truncated || display.partial),
      });
    } catch (error) {
      if (lifecycle.signal.aborted || res.destroyed) return;
      if (signal.aborted || error?.status === 504 || error?.name === 'TimeoutError') return fail(timeout);
      return fail(error?.status === 400 ? invalid : unavailable);
    } finally {
      lifecycle.cleanup();
    }
  };
}

module.exports = { createReaderHandler, publicAddress };
