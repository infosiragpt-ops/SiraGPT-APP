'use strict';

const { publicAddress, canSearch } = require('./public-target');
const { resolveSearchScope, siteAllowed } = require('./search-scope');
const { canonicalUrl, resultFields } = require('../agents/web-search/result-identity');
const { classifySource } = require('../search/source-confidence');

function sourceLimit(dedicated, env = process.env) {
  const configured = Number.parseInt(dedicated ? env.SIRAGPT_WEBSEARCH_MAX_SOURCES_DEDICATED : env.SIRAGPT_WEBSEARCH_MAX_SOURCES, 10);
  return Number.isFinite(configured) ? Math.max(1, Math.min(500, configured)) : dedicated ? 100 : 40;
}

function searchSource(row, contextIncluded) {
  const address = publicAddress(row?.url);
  if (!address) return null;
  return {
    title: row.title || 'Source',
    url: row.url,
    snippet: (row.content || row.snippet || '').slice(0, 280),
    contextIncluded,
    domain: address.hostname.replace(/^www\./, ''),
    confidence: classifySource({ url: row.url }).confidence,
  };
}

// A single live /ai/generate invocation owns this selection. A tool name,
// a string in the transcript or a cached checkpoint is never proof of a hit.
// Only the built-in handler registers results, after policy and postfiltering.
function createTurnSearchSources({ userId, chatId, signal, prompt, initial, dedicated, env }) {
  const limit = sourceLimit(dedicated, env);
  const sources = Array.isArray(initial) ? initial.slice() : [];
  const positions = new Map();
  for (const [index, row] of sources.entries()) {
    const key = canonicalUrl(row.url);
    if (key && !positions.has(key)) positions.set(key, index);
  }
  const authorized = new WeakMap();
  const pending = new Map();
  let changed = false;
  const active = () => userId && signal && !signal.aborted;

  function register(result, args, ctx) {
    if (!active() || ctx?.signal !== signal || ctx?.callSignal?.aborted || ctx.userId !== userId ||
        (ctx.chatId || null) !== (chatId || null) || ctx.disableWebSearch ||
        result?.error || result?.rateLimited || !Array.isArray(result?.results) || !result.results.length) return;
    const requested = resolveSearchScope(prompt, args);
    const scope = requested && resolveSearchScope(args.query, requested);
    if (scope) authorized.set(result, scope);
  }

  // Resolve parallel results in tool-call order, immediately before their
  // observations enter ReAct. Annotate the model copy, never the trace or
  // the cached provider payload. Existing indices are permanent for the turn.
  function prepare(result, message, maxChars) {
    const scope = authorized.get(result);
    if (!active() || !scope) return;
    authorized.delete(result);
    const indices = new Set();
    const results = result.results.map(row => {
      const address = publicAddress(row?.url);
      if (!address || !siteAllowed(address.hostname, scope.domains, scope.excludeDomains)) return row;
      const key = canonicalUrl(address.href);
      if (!key) return row;
      if (!positions.has(key)) {
        if (sources.length >= limit) return row;
        const clean = resultFields(row, address, 'web');
        positions.set(key, sources.length);
        sources.push(searchSource(clean, false));
        changed = true;
      }
      const index = positions.get(key);
      indices.add(index);
      return { ...row, citationIndex: index + 1 };
    });
    if (!indices.size) return;
    const content = JSON.stringify({ ...result, results, citationNote:
      'Cite each search result as [citationIndex]. A result without a citationIndex has no numbered reference.' });
    if (content.length > maxChars) return;
    message.content = content;
    pending.set(message, { content, indices });
  }

  // Only a subsequent model call with the complete observation establishes
  // inclusion. A parallel finalize, truncation or compaction is not enough.
  function delivered(messages) {
    if (!active() || !pending.size) return;
    for (const message of messages) {
      const receipt = pending.get(message);
      if (!receipt || message.content !== receipt.content) continue;
      for (const index of receipt.indices) {
        if (sources[index].contextIncluded === false) {
          sources[index] = { ...sources[index], contextIncluded: true };
          changed = true;
        }
      }
    }
    pending.clear();
  }

  function snapshot() {
    if (!active() || !changed) return null;
    // Never copy a model reformulation (possibly derived from private context)
    // to the transcript. Keep only an eligible original display query.
    return { sources: sources.slice(), query: canSearch(prompt) ? prompt.slice(0, 200) : '' };
  }
  return { register, prepare, delivered, snapshot };
}

module.exports = { createTurnSearchSources, sourceLimit, searchSource };
