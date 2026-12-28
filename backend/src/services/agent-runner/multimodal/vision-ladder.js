'use strict';

/**
 * Vision models for the visual review of office edits (edición milimétrica,
 * Fase C). The loop model is usually text-only, so the before/after image is
 * shown to a separate vision-capable model.
 *
 * Candidate order (only providers with a configured key):
 *   1. SIRAGPT_VISION_VERIFY_MODEL — operator override ("Provider:model" or bare id)
 *   2. the model picked in the composer, when model-capabilities says it sees images
 *   3. DeepSeek `deepseek-flash` — verified live on 2026-09-26 (sees images;
 *      `deepseek-v4-pro` answers "Unknown": text-only)
 *   4. xAI `grok-4.6` (verified live)
 *   5. Gemini `gemini-3.5-flash`, then `gemini-3-flash-preview` (verified live)
 *   6. OpenAI `gpt-5.6-sol`
 *
 * Per call: quota / auth / transport / 5xx errors move to the next candidate;
 * a 400/404/415/422 (this model cannot take the image) also moves on, and
 * demotes that candidate for DEMOTE_MS — a live probe, cached, instead of
 * trusting a capability table. A 404 (no such model) demotes at once; a
 * 400/415/422 only once the candidate failed that way on TWO DIFFERENT
 * images: a model without vision fails on every image, while a broken or
 * mislabeled image (or a content-policy refusal) fails on every model — and
 * demoting them all on one bad upload switched visual review off for every
 * user of the process for six hours. An answer the caller cannot use
 * (`accept` → false: empty content because a reasoning model spent its budget
 * thinking, or no JSON) also moves on, without demotion. When no candidate
 * answers, the verifier returns ok:null and the reply says no visual review ran.
 */

const { LADDER, inferProvider } = require('../../doc-agent/llm-runtime');

const DEMOTE_MS = 6 * 60 * 60 * 1000;
const PLACEHOLDER_KEY_RE = /dummy|not-used|ci-dummy|test-key|^your_|^sk-xxx|^changeme$/i;
const PROVIDER_ALIASES = Object.freeze({
  deepseek: 'DeepSeek', meta: 'Meta', llama: 'Meta', gemini: 'Gemini', google: 'Gemini',
  xai: 'xAI', grok: 'xAI', openrouter: 'OpenRouter', openai: 'OpenAI',
});

// Vision model per provider, env-overridable (verified ids, see header).
const VISION_DEFAULTS = Object.freeze([
  { provider: 'DeepSeek', models: ['deepseek-flash'], env: 'SIRAGPT_DEEPSEEK_VISION_MODEL' },
  { provider: 'xAI', models: ['grok-4.6'], env: 'SIRAGPT_XAI_VISION_MODEL' },
  { provider: 'Gemini', models: ['gemini-3.5-flash', 'gemini-3-flash-preview'], env: 'SIRAGPT_GEMINI_VISION_MODEL' },
  { provider: 'OpenAI', models: ['gpt-5.6-sol'], env: 'SIRAGPT_OPENAI_VISION_MODEL' },
]);

// provider:model → demoted-until timestamp (module lifetime = process lifetime).
const demoted = new Map();
// provider:model → { since, images: Set<fingerprint> } of 400/415/422 answers.
const capabilityStrikes = new Map();
const STRIKES_TO_DEMOTE = 2;

/** Which image(s) a request carries: a hash of its image parts (or of the messages). */
function payloadFingerprint(payload) {
  const urls = [];
  for (const message of (payload && Array.isArray(payload.messages)) ? payload.messages : []) {
    for (const part of Array.isArray(message && message.content) ? message.content : []) {
      const url = part && part.image_url && (typeof part.image_url === 'string' ? part.image_url : part.image_url.url);
      if (url) urls.push(String(url));
    }
  }
  let source;
  try { source = urls.length ? urls.join('\n') : JSON.stringify((payload && payload.messages) || []); } catch (_) { source = String(Date.now()); }
  return require('crypto').createHash('sha256').update(source).digest('hex');
}

/** True when this capability answer should demote the candidate now. */
function recordCapabilityStrike(key, err, payload, at) {
  if (errorStatus(err) === 404) return true;
  let strikes = capabilityStrikes.get(key);
  if (!strikes || at - strikes.since > DEMOTE_MS) {
    strikes = { since: at, images: new Set() };
    capabilityStrikes.set(key, strikes);
  }
  strikes.images.add(payloadFingerprint(payload));
  if (strikes.images.size < STRIKES_TO_DEMOTE) return false;
  capabilityStrikes.delete(key);
  return true;
}

function ladderEntry(provider) {
  return LADDER.find((e) => e.provider === provider) || null;
}

function keyFor(entry, env) {
  for (const name of entry.keys) {
    const value = env && env[name];
    if (value && String(value).trim() && !PLACEHOLDER_KEY_RE.test(String(value).trim())) return String(value).trim();
  }
  return null;
}

function parseSpec(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return null;
  const idx = raw.indexOf(':');
  if (idx > 0 && idx < 24 && !raw.slice(0, idx).includes('/')) {
    const provider = PROVIDER_ALIASES[raw.slice(0, idx).trim().toLowerCase()] || null;
    const model = raw.slice(idx + 1).trim();
    if (provider && model) return { provider, model };
  }
  return { provider: inferProvider(raw), model: raw };
}

function pickedModelSeesImages(model) {
  try {
    const { resolveModelCapabilities } = require('../../agent-harness/model-capabilities');
    const caps = resolveModelCapabilities(model);
    return Boolean(caps && caps.supportsImages);
  } catch (_) {
    return false;
  }
}

/**
 * @returns {Array<{provider, model, apiKey, baseURL, extra, headers}>}
 */
function resolveVisionCandidates({ pickedModel = null, env = process.env, now = Date.now() } = {}) {
  const out = [];
  const seen = new Set();
  const push = (provider, model) => {
    if (!provider || !model) return;
    const key = `${provider}:${model}`;
    if (seen.has(key)) return;
    const until = demoted.get(key);
    if (until && until > now) return;
    const entry = ladderEntry(provider);
    if (!entry) return;
    const apiKey = keyFor(entry, env);
    if (!apiKey) return;
    seen.add(key);
    out.push({
      provider,
      model,
      apiKey,
      baseURL: provider === 'OpenRouter'
        ? ((env && env.OPENROUTER_BASE_URL) || 'https://openrouter.ai/api/v1')
        : entry.baseURL,
      extra: entry.extra || null,
      headers: provider === 'OpenRouter'
        ? { 'HTTP-Referer': (env && env.OPENROUTER_SITE_URL) || 'https://siragpt.app', 'X-Title': 'SiraGPT Visual Review' }
        : null,
    });
  };

  const override = parseSpec(env && env.SIRAGPT_VISION_VERIFY_MODEL);
  if (override && override.model) push(override.provider || 'OpenRouter', override.model);

  const picked = parseSpec(pickedModel);
  if (picked && picked.model && picked.provider && pickedModelSeesImages(picked.model)) {
    push(picked.provider, picked.model);
  }

  for (const d of VISION_DEFAULTS) {
    const pinned = env && env[d.env] ? String(env[d.env]).trim() : '';
    for (const model of pinned ? [pinned] : d.models) push(d.provider, model);
  }
  return out;
}

function errorStatus(err) {
  if (!err) return null;
  const status = Number(err.status || err.statusCode || (err.response && err.response.status));
  return Number.isFinite(status) ? status : null;
}

/** The model cannot handle this request (image input) — try another and remember. */
function isCapabilityError(err) {
  const status = errorStatus(err);
  return status === 400 || status === 404 || status === 415 || status === 422;
}

function isTransientError(err) {
  const status = errorStatus(err);
  if (status !== null) return [401, 402, 403, 408, 409, 425, 429].includes(status) || status >= 500;
  const msg = String((err && err.message) || err || '').toLowerCase();
  return /econn|enotfound|etimedout|eai_again|fetch failed|network|timed? ?out|socket hang up/.test(msg);
}

function defaultCreateClient(candidate) {
  const OpenAI = require('openai');
  const client = new OpenAI({
    apiKey: candidate.apiKey,
    baseURL: candidate.baseURL,
    ...(candidate.headers ? { defaultHeaders: candidate.headers } : {}),
  });
  if (candidate.provider !== 'OpenAI') return client;
  try {
    return require('../../ai/openai-sampling-params').wrapOpenAIChatClient(client, { provider: 'OpenAI' });
  } catch (_) {
    return client;
  }
}

/** One candidate, with its own time. A field of ours that it does not take is left out: the picture is not to blame. */
async function askOne(client, request, own, opts, eachMs) {
  const send = async (body) => {
    if (!eachMs) return client.chat.completions.create(body, opts);
    const limit = AbortSignal.timeout(eachMs);
    try {
      return await client.chat.completions.create(body, { ...opts, signal: opts?.signal ? AbortSignal.any([opts.signal, limit]) : limit });
    } catch (err) {
      if (limit.aborted && !opts?.signal?.aborted) throw Object.assign(new Error(`timed out after ${eachMs} ms`), { status: 408 });
      throw err;
    }
  };
  try {
    return await send(request);
  } catch (err) {
    const fields = Object.keys(own);
    if (!fields.length || errorStatus(err) !== 400 || !fields.some((field) => String(err?.param || err?.message || '').includes(field))) throw err;
    const plain = { ...request };
    for (const field of fields) delete plain[field];
    return send(plain);
  }
}

/**
 * OpenAI-compatible façade over the vision candidates (same shape
 * makeVisionVerifier expects). Returns null when there is no candidate.
 */
function createVisionClient(candidates, {
  createClient = defaultCreateClient,
  onFailover = () => {},
  now = () => Date.now(),
} = {}) {
  let order = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  if (!order.length) return null;
  const clients = new Map();
  let lastUsed = null;
  const clientFor = (c) => {
    const key = `${c.provider}:${c.model}`;
    if (!clients.has(key)) clients.set(key, createClient(c));
    return clients.get(key);
  };
  /**
   * `tune`: the fields that one candidate takes besides the request (how much it thinks). `eachMs`: how long one may
   * take while there is another one to ask. `movesOn`: there are more questions of the same piece of work, so one
   * that did not answer this one is the last to get the next.
   */
  async function create(payload, opts, { accept, tune, eachMs, movesOn = false } = {}) {
    let lastError = null;
    let unusable = null;
    const asked = order;
    const goesLast = (c) => { if (movesOn) order = [...order.filter((one) => one !== c), c]; };
    for (const c of asked) {
      const key = `${c.provider}:${c.model}`;
      const until = demoted.get(key);
      if (until && until > now()) continue;
      try {
        const own = (typeof tune === 'function' && tune(c)) || {};
        const request = { ...payload, model: c.model, ...own, ...(c.extra || {}) };
        if (String(c.provider || '').toLowerCase() === 'openai' && Object.prototype.hasOwnProperty.call(request, 'max_tokens')) {
          if (!Object.prototype.hasOwnProperty.call(request, 'max_completion_tokens')) request.max_completion_tokens = request.max_tokens;
          delete request.max_tokens;
        }
        const response = await askOne(clientFor(c), request, own, opts, c === asked.at(-1) ? 0 : eachMs);
        if (typeof accept === 'function' && !accept(response)) {
          unusable = unusable || response;
          goesLast(c);
          try {
            onFailover({ provider: c.provider, model: c.model, status: 'unusable', demoted: false,
              message: 'respuesta sin veredicto utilizable' });
          } catch (_) { /* observer errors never break the review */ }
          continue;
        }
        lastUsed = { provider: c.provider, model: c.model };
        return response;
      } catch (err) {
        if (opts && opts.signal && opts.signal.aborted) throw err;
        lastError = err;
        const capability = isCapabilityError(err);
        if (!capability && !isTransientError(err)) throw err;
        goesLast(c);
        const demote = capability && recordCapabilityStrike(key, err, payload, now());
        if (demote) demoted.set(key, now() + DEMOTE_MS);
        try {
          onFailover({ provider: c.provider, model: c.model, status: errorStatus(err), demoted: demote,
            message: String((err && err.message) || err).slice(0, 160) });
        } catch (_) { /* observer errors never break the review */ }
      }
    }
    if (unusable) return unusable;
    throw lastError || new Error('no hay modelo de visión disponible');
  }
  return {
    chat: { completions: { create } },
    describe: () => lastUsed,
    candidates: () => order.map((c) => ({ provider: c.provider, model: c.model })),
  };
}

function resetVisionDemotions() {
  demoted.clear();
  capabilityStrikes.clear();
}

module.exports = {
  DEMOTE_MS,
  VISION_DEFAULTS,
  resolveVisionCandidates,
  createVisionClient,
  isCapabilityError,
  isTransientError,
  resetVisionDemotions,
};
