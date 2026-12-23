'use strict';

/**
 * web_search (harness-native definition) — thin wrapper over the Búsqueda
 * rápida engine (agents/web-search/fast-search: Perplexity → Brave → Tavily →
 * Exa → free key-less aggregate).
 *
 * The interactive chat toolset already ships a web_search tool; attachHarness
 * only registers THIS definition when the turn's toolset lacks one (API
 * callers, tests, future standalone runners), so there is exactly one
 * web_search per turn and it is always backed by the same provider chain.
 */

const { z } = require('zod');
const { canSearch } = require('../../web/public-target');

const inputSchema = z.object({
  query: z.string().min(2).max(400).describe('Free-text search query'),
  maxResults: z.number().int().min(1).max(10).optional().describe('How many results (default 5)'),
  site: z.string().min(1).max(253).optional()
    .describe('Public domain and its subdomains, without a path (e.g. docs.example.org)'),
  freshness: z.enum(['day', 'week', 'month', 'year']).optional()
    .describe('Prefer recent results when supported. Verify dates on the source page.'),
}).strict();

function buildWebSearchTool() {
  return {
    name: 'web_search',
    description: [
      'Search the public web and return ranked results (title, url, snippet, source).',
      'WHEN TO USE: facts that may have changed, current events, prices, versions, niche topics, or anything you are not certain about.',
      'WHEN NOT TO USE: content you must READ in full (call web_fetch on a result url afterwards); private/user documents (use the RAG/document tools).',
    ].join(' '),
    inputSchema,
    permissionTier: 'auto',
    humanDescription: (args = {}) => canSearch(args.query) ? `Buscando «${String(args.query || '').slice(0, 60)}»` : 'Buscando en la web',
    abortOnTimeout: true,
    execute: async (args, ctx) => {
      if (!canSearch(args.query)) return { error: 'private_or_url_query', results: [] };
      // Same Búsqueda rápida engine as the chat web_search tool.
      const { fastSearch } = require('../../agents/web-search/fast-search');
      const result = await fastSearch(args.query, {
        maxResults: args.maxResults || 5,
        ...(args.site !== undefined ? { domains: [args.site] } : {}),
        ...(args.freshness ? { freshness: args.freshness } : {}),
        userId: ctx?.userId || null,
        signal: ctx?.callSignal || ctx?.signal,
      });
      if (result.invalidScope) return { error: 'E_PARAMS', message: 'Usa un dominio público sin ruta.', results: [] };
      if (result.rateLimited) return { error: 'E_QUOTA', message: result.note, results: [] };
      if (!result.results?.length && result.attempts?.length && !result.attempts.some(attempt => attempt.ok)) {
        return { error: 'E_PROVIDER', message: 'La búsqueda no respondió. Reintenta la consulta.', results: [] };
      }
      return {
        engine: 'fast',
        provider: result.provider || null,
        latencyMs: result.latencyMs,
        cached: Boolean(result.cached),
        results: (result.results || []).slice(0, args.maxResults || 5),
      };
    },
  };
}

module.exports = { buildWebSearchTool };
