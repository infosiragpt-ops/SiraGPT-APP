/**
 * web_search — OpenAI search-preview model wrapped as an agent skill.
 *
 * Why search-preview and not a direct web API? The search-preview
 * models already do retrieval + reranking + snippet extraction, and
 * return structured JSON. Using them here means we don't maintain a
 * separate crawler/ranker stack just to have a `web_search` tool.
 *
 * Tradeoffs:
 *   - Cost: each call is one LLM call. Bounded by maxSteps at the
 *     agent loop.
 *   - Freshness: whatever the preview model's index cutoff is.
 *   - Opacity: we can't inspect the retrieval process. If we ever need
 *     citations with per-fact provenance, a dedicated search backend
 *     (Serper, Brave) should be added as a sibling skill.
 *
 * ctx requirements:
 *   ctx.openai — an OpenAI client (commonly created per-request in the
 *                route handler and passed through skill invocation).
 */

const { declinesWebSearch } = require('../../services/computer/web-search-directive');
const { composeSignals, raceWithAbort, makeAbortError } = require('../../services/agent-runner/browser/untrusted');
const { canonicalUrl, resultFields } = require('../../services/agents/web-search/result-identity');

const DEFAULT_K = 5;
const DEFAULT_MODEL = 'gpt-4o-mini-search-preview-2025-03-11';
const DEFAULT_MAX_TOKENS = 1800;

async function execute({ query, k = DEFAULT_K }, ctx) {
  const signal = composeSignals(ctx?.signal, ctx?.callSignal);
  if (signal?.aborted) throw makeAbortError();
  if (ctx?.disableWebSearch === true || declinesWebSearch(query)) {
    return { sources: [], error: 'web_search_disabled' };
  }
  const { canSearch, publicAddress } = require('../../services/web/public-target');
  if (!canSearch(query)) return { sources: [], error: 'private_or_url_query' };
  if (!ctx?.openai) {
    throw new Error('web_search: ctx.openai is required');
  }
  const take = Math.max(1, Math.min(Math.trunc(Number(k) || DEFAULT_K), 8));

  const system =
    `You are a web search backend. Return the ${take} most credible, relevant ` +
    `sources for the user's query as STRICT JSON: ` +
    `{"sources":[{"title":"","url":"","snippet":"","source":"","date":""}]}. ` +
    `Only real, accessible URLs — never fabricate.`;

  const request = {
    model: DEFAULT_MODEL,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: query },
    ],
    max_tokens: DEFAULT_MAX_TOKENS,
  };
  let resp;
  try {
    // Install the Stop listener before starting the request. An SDK that
    // ignores the signal must not hold up the skill or publish late output.
    resp = await raceWithAbort(Promise.resolve().then(() => {
      if (signal?.aborted) throw makeAbortError();
      return ctx.openai.chat.completions.create(request, { signal });
    }), signal);
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw makeAbortError();
    // The runner records error messages. Provider text can contain inputs.
    throw new Error('web_search: provider unavailable');
  }
  if (signal?.aborted) throw makeAbortError();

  const raw = (resp.choices?.[0]?.message?.content || '')
    .replace(/^```json\s*/i, '')
    .replace(/```$/g, '')
    .trim();

  try {
    const parsed = JSON.parse(raw);
    const sources = [];
    const seen = new Set();
    for (const row of Array.isArray(parsed?.sources) ? parsed.sources : []) {
      const address = publicAddress(row?.url);
      if (!address) continue;
      const key = canonicalUrl(address.href);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      sources.push(resultFields(row, address, 'web_search'));
      if (sources.length >= take) break;
    }
    return { sources };
  } catch {
    // Non-JSON is rare for this model but has happened on rate-limited
    // retries. Return an empty result with a warning so the agent can
    // decide to re-ask or fall back to another source.
    return { sources: [], warning: 'web_search: non-JSON response from model' };
  }
}

module.exports = { execute };
