'use strict';

/**
 * codex/llm-provider — resolves the best available LLM for the codex agent
 * loop and exposes a single provider-agnostic `chatComplete()`.
 *
 * Explicit models stay on their own connection. Internal calls without a
 * model retain the default ladder (override with CODEX_LLM_PROVIDER):
 *   1. deepseek   — DEEPSEEK_API_KEY   (DeepSeek V4 Flash/Pro — the product's
 *      only sanctioned models; native tool use lives in deepseek-turn, this
 *      rung is the prompted-protocol fallback)
 *   2. anthropic  — ANTHROPIC_API_KEY  (Claude; the loop keeps the prompted
 *      tool protocol, so no native tool_calls are needed)
 *   3. openrouter — OPENROUTER_API_KEY (OpenAI-compatible)
 *   4. cerebras   — CEREBRAS_API_KEY   (FlashGPT free tier; previous default)
 *
 * For an unselected internal call, a failed provider is quarantined for
 * FAILOVER_TTL_MS and the call is
 * retried on the next rung, so a bad key / quota blip degrades quality instead
 * of failing the run. All clients are lazy-required and injectable for tests.
 */

const { inferProviderFromModelId, providerConnectionReady, PROVIDER_UNAVAILABLE_MESSAGE } = require('../ai/provider-inference');
const { stripVendorPrefix } = require('../ai/first-party-chat-clients');
const { stripUnsupportedSampling } = require('../ai/openai-sampling-params');
const billingFailover = require('../ai/billing-failover');
const { asPicked } = require('../ai/model-versions');
const { getCerebrasConfig, createCerebrasClient } = require('../ai/cerebras-client');
const { toAnthropicMessages, cacheStableTranscriptPrefix, cacheEnabled } = require('./anthropic-turn');
const {
  getDeepSeekTurnConfig,
  normalizeDeepSeekModel,
  defaultCreateClient: createDeepSeekClient,
  DEFAULT_MODEL_FLASH: DEFAULT_DEEPSEEK_MODEL,
} = require('./deepseek-turn');

const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-6';
const DEFAULT_OPENROUTER_MODEL = 'anthropic/claude-sonnet-4.6';
const FAILOVER_TTL_MS = 5 * 60 * 1000;
const BILLING_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const WARN_DEBOUNCE_MS = 30 * 60 * 1000;
// Anthropic silently ignores cache breakpoints on prefixes under ~1024 tokens,
// and each request only gets 4 breakpoints — don't spend one on a system
// prompt too small to ever cache. Codex system prompts are many KB in practice.
const CACHE_MIN_SYSTEM_CHARS = 1024;

const LADDER = ['deepseek', 'anthropic', 'openrouter', 'cerebras'];
const INTERNAL_LAST_RESORT_MODELS = Object.freeze([
  { name: 'xai', model: 'x-ai/grok-4.7' },
  { name: 'gemini', model: 'gemini-2.5-flash' },
]);

// provider → epoch-ms until which it is quarantined. Module-level on purpose:
// one bad key shouldn't be re-probed on every single agent step.
const quarantine = new Map();
const billingQuarantine = new Map();
const billingSnapshot = new Map();
const billingKeySnapshot = new Map();
const billingWarnedKey = new Map();
const warnMemo = new Map();

function isBillingExhaustedError(err) {
  if (!err) return false;
  const status = Number(err.status || err.statusCode || (err.response && err.response.status) || 0);
  if (status === 402) return true;
  const msg = `${err.code || ''} ${err.message || ''} ${(err.error && err.error.message) || ''}`.toLowerCase();
  return /insufficient[_ ]balance|credit balance is too low|insufficient[_ ]credits|no credits remaining|payment[_ ]required|insufficient[_ ]quota|billing|quota exceeded/i.test(msg)
    && !/rate ?limit|too many requests|tokens per minute|requests per minute/i.test(msg);
}

function billingCooldownMs(env = process.env) {
  const n = Number(env && env.CODEX_BILLING_COOLDOWN_MS);
  return Number.isFinite(n) && n >= 1000 ? n : BILLING_COOLDOWN_MS;
}

function clean(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function keyForRung(name, env = process.env) {
  if (!env) return '';
  if (name === 'deepseek') return clean(env.DEEPSEEK_API_KEY) || clean(env.SIRA_DEEPSEEK_API_KEY);
  if (name === 'anthropic') return clean(env.ANTHROPIC_API_KEY) || clean(env.SIRA_ANTHROPIC_API_KEY);
  if (name === 'openrouter') return clean(env.OPENROUTER_API_KEY);
  if (name === 'cerebras') return clean(env.CEREBRAS_API_KEY);
  if (name === 'xai') return clean(env.XAI_API_KEY);
  if (name === 'gemini') return clean(env.GEMINI_API_KEY) || clean(env.GOOGLE_GENERATIVE_AI_API_KEY);
  return billingFailover.currentKeyFor(name, env);
}

function syncKeyRotation(name, env) {
  const prevKey = billingKeySnapshot.get(name);
  if (prevKey !== undefined && prevKey !== keyForRung(name, env)) {
    quarantine.delete(name);
    billingQuarantine.delete(name);
    billingSnapshot.delete(name);
    billingKeySnapshot.delete(name);
    billingWarnedKey.delete(name);
    warnMemo.delete(name);
  }
}

function selectedProviderForModel(model) {
  const requested = clean(model);
  if (!requested) return null;
  if (normalizeDeepSeekModel(requested)) return 'deepseek';
  return inferProviderFromModelId(requested).toLowerCase();
}

function selectedProviderError() {
  const error = new Error(PROVIDER_UNAVAILABLE_MESSAGE);
  error.code = 'E_PROVIDER';
  return error;
}

function providerConfigured(name, env) {
  if (name === 'deepseek') return getDeepSeekTurnConfig({ env }).enabled;
  if (name === 'anthropic') return Boolean(clean(env.ANTHROPIC_API_KEY) || clean(env.SIRA_ANTHROPIC_API_KEY));
  if (name === 'openrouter') return Boolean(clean(env.OPENROUTER_API_KEY));
  if (name === 'cerebras') return getCerebrasConfig({ env }).enabled;
  return providerConnectionReady(name, env);
}

function modelFor(name, env, override = null) {
  const requested = clean(override);
  if (requested && selectedProviderForModel(requested) !== name) throw selectedProviderError();
  if (name === 'deepseek') {
    const normalized = normalizeDeepSeekModel(requested);
    if (requested && !/^sira[\s_-]*(?:pro|r[aá]pido)$/i.test(requested)
      && normalized !== requested.replace(/^deepseek\//i, '').toLowerCase()) throw selectedProviderError();
    return normalized || clean(env.CODEX_DEEPSEEK_MODEL) || DEFAULT_DEEPSEEK_MODEL;
  }
  if (requested) {
    if (name === 'anthropic') {
      const native = stripVendorPrefix(requested, ['anthropic/']);
      if (!/^claude-[a-z0-9._-]+$/i.test(native)) throw selectedProviderError();
      return native;
    }
    if (name === 'openrouter' && requested.includes('/')) return requested;
    if (name === 'cerebras' && !requested.includes('/') && !/^claude-/i.test(requested) && !normalizeDeepSeekModel(requested)) return requested;
  }
  if (name === 'anthropic') return clean(env.CODEX_ANTHROPIC_MODEL) || DEFAULT_ANTHROPIC_MODEL;
  if (name === 'openrouter') return clean(env.CODEX_OPENROUTER_MODEL) || DEFAULT_OPENROUTER_MODEL;
  return getCerebrasConfig({ env }).model;
}

/** Higher-capability providers get more room to write whole files. */
function defaultMaxTokensFor(name) {
  if (name === 'cerebras') return 2048;
  // Anthropic gets extra room: 8192 still truncated big write_file payloads.
  return name === 'anthropic' ? 16384 : 8192;
}

/**
 * Ordered candidate list for this call: the forced provider alone, or every
 * configured rung of the ladder with quarantined ones pushed to the back
 * (still tried — better a quarantined provider than no answer at all).
 * `exclude` drops rungs the caller already tried natively this step (a
 * failed deepseek-turn must not be re-hit in prompted mode a second later).
 */
function resolveCandidates({ env = process.env, now = Date.now, exclude = [], model = null } = {}) {
  const skip = new Set((Array.isArray(exclude) ? exclude : []).map((n) => String(n || '').toLowerCase()));
  // A caller's explicit choice outranks tier/env defaults and quarantine.
  // Exclusion or missing credentials cannot authorize another provider.
  const selected = selectedProviderForModel(model);
  if (selected) return providerConfigured(selected, env) && !skip.has(selected) ? [selected] : [];
  const forced = clean(env.CODEX_LLM_PROVIDER).toLowerCase();
  if (forced) {
    return LADDER.includes(forced) && providerConfigured(forced, env) && !skip.has(forced) ? [forced] : [];
  }
  const configured = LADDER.filter((name) => {
    syncKeyRotation(name, env);
    return providerConfigured(name, env) && !skip.has(name);
  });
  const t = now();
  const healthy = configured.filter((name) => (quarantine.get(name) || 0) <= t);
  const sick = configured.filter((name) => (quarantine.get(name) || 0) > t);
  return [...healthy, ...sick];
}

/** Anthropic requires alternating roles: coalesce runs of same-role messages. */
function toAnthropicPayload(messages) {
  const { system, turns } = toAnthropicMessages(messages);
  return { system, messages: turns };
}

function anthropicTextFrom(resp) {
  const blocks = Array.isArray(resp?.content) ? resp.content : [];
  return blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

function toOpenAICompatibleMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    if (!Array.isArray(message?.content)) return message;
    const content = message.content.map((block) => {
      if (!block || typeof block !== 'object') return null;
      if (block.type === 'text' && typeof block.text === 'string') return { ...block };
      if (block.type === 'image_url') return { ...block };
      if (block.type !== 'image') return null;
      const source = block.source;
      if (
        source?.type !== 'base64'
        || !/^image\/(?:jpeg|png|webp|gif)$/.test(String(source.media_type || ''))
        || typeof source.data !== 'string'
      ) return null;
      return {
        type: 'image_url',
        image_url: {
          url: `data:${source.media_type};base64,${source.data.replace(/\s/g, '')}`,
        },
      };
    }).filter(Boolean);
    return {
      ...message,
      content: content.length ? content : '[Adjunto no compatible; usa el texto extraído disponible.]',
    };
  });
}

async function callAnthropic({
  messages,
  temperature,
  maxTokens,
  signal,
  env,
  ctor,
  onTextDelta = null,
  onReasoningDelta = null,
  modelOverride = null,
  effort = null,
}) {
  const apiKey = clean(env.ANTHROPIC_API_KEY) || clean(env.SIRA_ANTHROPIC_API_KEY);
  // eslint-disable-next-line global-require
  const Anthropic = ctor || require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey });
  const model = modelFor('anthropic', env, modelOverride);
  const { system, messages: turns } = toAnthropicPayload(messages);
  // Prompt caching (CODEX_PROMPT_CACHE, default ON — GA, no beta header):
  // breakpoint on the system block plus the last completed turn of the stable
  // transcript prefix, so each agent step re-reads the shared prefix from
  // cache instead of re-processing it as full-price input.
  const useCache = cacheEnabled(env);
  const cacheSystem = useCache && typeof system === 'string' && system.length >= CACHE_MIN_SYSTEM_CHARS;
  const request = {
    model,
    system: system
      ? (cacheSystem
        ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }]
        : system)
      : undefined,
    messages: useCache ? cacheStableTranscriptPrefix(turns) : turns,
    temperature,
    max_tokens: maxTokens,
  };
  if (['low', 'medium', 'high'].includes(String(effort || '').toLowerCase())) {
    request.output_config = { effort: String(effort).toLowerCase() };
  }
  let resp;
  let emitted = false;
  try {
    if ((typeof onTextDelta === 'function' || typeof onReasoningDelta === 'function') && typeof client.messages.stream === 'function') {
      const stream = client.messages.stream(request, signal ? { signal } : undefined);
      let pending = Promise.resolve();
      const enqueue = (callback, value) => {
        if (typeof callback !== 'function' || !value) return;
        emitted = true;
        pending = pending.then(() => Promise.resolve(callback(value))).catch(() => {});
      };
      stream.on('text', (delta) => enqueue(onTextDelta, delta));
      stream.on('thinking', (delta) => enqueue(onReasoningDelta, delta));
      resp = await stream.finalMessage();
      await pending;
    } else {
      resp = await client.messages.create(request, signal ? { signal } : undefined);
    }
  } catch (error) {
    if (emitted) error.partialResponse = true;
    throw error;
  }
  return {
    content: anthropicTextFrom(resp),
    reasoning: '',
    usage: {
      tokensIn: Number(resp?.usage?.input_tokens ?? 0) || 0,
      tokensOut: Number(resp?.usage?.output_tokens ?? 0) || 0,
      provider: 'Anthropic',
      model,
      generationId: resp?.id || null,
    },
  };
}

async function callOpenAICompatible({
  messages,
  temperature,
  maxTokens,
  signal,
  model,
  client,
  providerLabel,
  onTextDelta = null,
  onReasoningDelta = null,
  effort = null,
}) {
  const shouldStream = typeof onTextDelta === 'function' || typeof onReasoningDelta === 'function';
  let resp;
  let emitted = false;
  try {
    const reasoning = ['low', 'medium', 'high'].includes(String(effort || '').toLowerCase()) && providerLabel === 'OpenRouter'
      ? { effort: String(effort).toLowerCase() }
      : null;
    const request = {
      model,
      messages: toOpenAICompatibleMessages(messages),
      temperature,
      max_tokens: maxTokens,
      ...(reasoning ? { reasoning } : {}),
      ...(shouldStream ? { stream: true } : {}),
      ...(shouldStream && (providerLabel === 'OpenRouter' || providerLabel === 'DeepSeek')
        ? { stream_options: { include_usage: true } }
        : {}),
    };
    if (providerLabel === 'OpenAI') {
      stripUnsupportedSampling(model, request);
      request.max_completion_tokens = request.max_tokens;
      delete request.max_tokens;
    }
    resp = await client.chat.completions.create(request, signal ? { signal } : undefined);
  } catch (error) {
    throw error;
  }
  if (shouldStream && resp && typeof resp[Symbol.asyncIterator] === 'function') {
    let content = '';
    let reasoning = '';
    let usage = {};
    let generationId = null;
    try {
      for await (const chunk of resp) {
        generationId = generationId || chunk?.id || null;
        if (chunk?.usage) usage = chunk.usage;
        const delta = chunk?.choices?.[0]?.delta || {};
        const textDelta = typeof delta.content === 'string' ? delta.content : '';
        const reasoningDelta = typeof delta.reasoning === 'string'
          ? delta.reasoning
          : (typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '');
        if (textDelta) {
          emitted = true;
          content += textDelta;
          if (typeof onTextDelta === 'function') await onTextDelta(textDelta);
        }
        if (reasoningDelta) {
          emitted = true;
          reasoning += reasoningDelta;
          if (typeof onReasoningDelta === 'function') await onReasoningDelta(reasoningDelta);
        }
      }
    } catch (error) {
      if (emitted) error.partialResponse = true;
      throw error;
    }
    return {
      content,
      reasoning,
      usage: {
        tokensIn: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0,
        tokensOut: Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0,
        provider: providerLabel,
        model,
        generationId,
      },
    };
  }
  const choice = resp?.choices?.[0]?.message || {};
  const content = typeof choice.content === 'string' ? choice.content : '';
  const reasoning = typeof choice.reasoning === 'string'
    ? choice.reasoning
    : (typeof choice.reasoning_content === 'string' ? choice.reasoning_content : '');
  const u = resp?.usage || {};
  return {
    content,
    reasoning,
    usage: {
      tokensIn: Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0,
      tokensOut: Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0,
      provider: providerLabel,
      model,
      generationId: resp?.id || null,
    },
  };
}

function createOpenRouterClient(env, OpenAICtor) {
  // eslint-disable-next-line global-require
  const OpenAI = OpenAICtor || require('openai');
  return new OpenAI({
    apiKey: clean(env.OPENROUTER_API_KEY),
    baseURL: clean(env.OPENROUTER_BASE_URL) || 'https://openrouter.ai/api/v1',
  });
}

/**
 * One provider-agnostic completion. An explicit model has one candidate and
 * returns its original failure. Without a selection, a throwing
 * provider is quarantined and the next rung is tried. Throws only when every
 * candidate failed (with the first error, the most meaningful one).
 */
const chatComplete = (asked = {}) => (asked.model ? asPicked(asked.model, () => completeOnce(asked)) : completeOnce(asked));

async function completeOnce({
  messages,
  temperature = 0.3,
  maxTokens,
  signal,
  env = process.env,
  now = Date.now,
  clients = {},
  onTextDelta = null,
  onReasoningDelta = null,
  model = null,
  effort = null,
  exclude = [],
} = {}) {
  const selected = selectedProviderForModel(model);
  const candidates = resolveCandidates({ env, now, exclude, model });
  if (candidates.length === 0) {
    if (selected) throw selectedProviderError();
    throw new Error('codex llm-provider: no LLM provider configured (DEEPSEEK_API_KEY / ANTHROPIC_API_KEY / OPENROUTER_API_KEY / CEREBRAS_API_KEY)');
  }

  let firstError = null;
  for (const name of candidates) {
    syncKeyRotation(name, env);
    const tNow = now();
    const requestKey = keyForRung(name, env);
    const sharedMemoReason = !selected && billingFailover.unfundedReason(name, env);
    const hasInjectedClient = Boolean(
      clients && (
        clients[name]
        || (name === 'anthropic' && clients.anthropicCtor)
        || clients.openAICtor
      )
    );
    if (!selected && (sharedMemoReason || (!hasInjectedClient && (billingQuarantine.get(name) || 0) > tNow))) {
      if (!firstError) {
        firstError = billingSnapshot.get(name) || (sharedMemoReason
          ? billingFailover.unfundedMemoError(name)
          : new Error(`codex llm-provider: ${name} in billing cooldown`));
      }
      continue;
    }
    const effectiveMax = maxTokens || defaultMaxTokensFor(name);
    try {
      let out;
      if (name === 'deepseek') {
        const client = clients.deepseek || createDeepSeekClient({ env });
        out = await callOpenAICompatible({
          messages,
          temperature,
          maxTokens: effectiveMax,
          signal,
          model: modelFor('deepseek', env, model),
          client,
          providerLabel: 'DeepSeek',
          onTextDelta,
          onReasoningDelta,
          effort,
        });
      } else if (name === 'anthropic') {
        out = await callAnthropic({
          messages,
          temperature,
          maxTokens: effectiveMax,
          signal,
          env,
          ctor: clients.anthropicCtor,
          onTextDelta,
          onReasoningDelta,
          modelOverride: model,
          effort,
        });
      } else if (name === 'openrouter') {
        const client = clients.openrouter || createOpenRouterClient(env, clients.openAICtor);
        out = await callOpenAICompatible({
          messages,
          temperature,
          maxTokens: effectiveMax,
          signal,
          model: modelFor('openrouter', env, model),
          client,
          providerLabel: 'OpenRouter',
          onTextDelta,
          onReasoningDelta,
          effort,
        });
      } else if (name === 'cerebras') {
        const client = clients.cerebras || createCerebrasClient({ env });
        if (!client?.chat?.completions) throw new Error('cerebras client unavailable');
        out = await callOpenAICompatible({
          messages,
          temperature,
          maxTokens: effectiveMax,
          signal,
          model: modelFor('cerebras', env, model),
          client,
          providerLabel: 'Cerebras',
          onTextDelta,
          onReasoningDelta,
          effort,
        });
      } else {
        // Reuse the chat/structured first-party connection registry for
        // explicit GPT, Grok, Gemini, etc.; never send those IDs to the ladder.
        const { clientForModel } = require('../ai/structured-generation');
        const routed = clientForModel(model, { env, ...(clients.openAICtor ? { OpenAIImpl: clients.openAICtor } : {}) });
        out = await callOpenAICompatible({ messages, temperature, maxTokens: effectiveMax,
          signal, model: routed.model, client: routed.client, providerLabel: routed.provider,
          onTextDelta, onReasoningDelta, effort });
      }
      quarantine.delete(name);
      billingQuarantine.delete(name);
      billingSnapshot.delete(name);
      billingKeySnapshot.delete(name);
      billingWarnedKey.delete(name);
      warnMemo.delete(name);
      // A real answer can prove a top-up. Never clear a replacement key's
      // evidence when an older request finishes after a credential rotation.
      if (clean(out.content) && keyForRung(name, env) === requestKey) {
        billingFailover.noteProviderAnswered(name, env);
      }
      return out;
    } catch (err) {
      if (selected || signal?.aborted) throw err; // an explicit model cannot fail over
      // Once a provider emitted visible deltas, fail closed instead of retrying
      // another rung and splicing two different answers into one transcript.
      if (err?.partialResponse) throw err;
      if (!firstError) firstError = err;
      const errNow = now();
      const isBilling = isBillingExhaustedError(err);
      const currentKey = keyForRung(name, env);
      if (isBilling) {
        const ttl = billingCooldownMs(env);
        quarantine.set(name, errNow + ttl);
        billingQuarantine.set(name, errNow + ttl);
        billingSnapshot.set(name, err);
        billingKeySnapshot.set(name, currentKey);
        if (!hasInjectedClient) {
          try { require('../ai/billing-failover').markOutOfCredit(name, err, env, { ttlMs: ttl }); } catch (_) { /* advisory */ }
        }
      } else {
        quarantine.set(name, errNow + FAILOVER_TTL_MS);
      }
      if (env.NODE_ENV !== 'test') {
        const lastWarnAt = warnMemo.get(name) || 0;
        const alreadyWarnedKey = isBilling && billingWarnedKey.has(name) && billingWarnedKey.get(name) === currentKey;
        if (!alreadyWarnedKey && errNow - lastWarnAt >= WARN_DEBOUNCE_MS) {
          warnMemo.set(name, errNow);
          if (isBilling) billingWarnedKey.set(name, currentKey);
          console.warn(`[codex llm-provider] ${name} failed (${String(err?.message || err).slice(0, 200)}) — trying next provider`);
        }
      }
    }
  }

  // Last-resort fallback for unselected internal background calls (e.g. proactive
  // engine) when every primary ladder rung is out of credit: try funded first-party
  // xAI or Gemini connections if configured in env.
  const hasAnyInjectedClient = Boolean(clients && Object.keys(clients).length > 0);
  if (!selected && !clean(env.CODEX_LLM_PROVIDER) && !hasAnyInjectedClient) {
    const skip = new Set((Array.isArray(exclude) ? exclude : []).map((n) => String(n || '').toLowerCase()));
    for (const fallback of INTERNAL_LAST_RESORT_MODELS) {
      if (skip.has(fallback.name)) continue;
      syncKeyRotation(fallback.name, env);
      if (!providerConfigured(fallback.name, env)) continue;
      if ((billingQuarantine.get(fallback.name) || 0) > now()
        || billingFailover.unfundedReason(fallback.name, env)) continue;
      const requestKey = keyForRung(fallback.name, env);
      try {
        // eslint-disable-next-line global-require
        const { clientForModel } = require('../ai/structured-generation');
        const routed = clientForModel(fallback.model, { env });
        const out = await callOpenAICompatible({
          messages,
          temperature,
          maxTokens: maxTokens || defaultMaxTokensFor(fallback.name),
          signal,
          model: routed.model,
          client: routed.client,
          providerLabel: routed.provider,
          onTextDelta,
          onReasoningDelta,
          effort,
        });
        quarantine.delete(fallback.name);
        billingQuarantine.delete(fallback.name);
        billingSnapshot.delete(fallback.name);
        billingKeySnapshot.delete(fallback.name);
        billingWarnedKey.delete(fallback.name);
        if (clean(out.content) && keyForRung(fallback.name, env) === requestKey) {
          billingFailover.noteProviderAnswered(fallback.name, env);
        }
        return out;
      } catch (err) {
        if (signal?.aborted || err?.partialResponse) throw err;
        if (!firstError) firstError = err;
        if (isBillingExhaustedError(err)) {
          const ttl = billingCooldownMs(env);
          billingQuarantine.set(fallback.name, now() + ttl);
          billingSnapshot.set(fallback.name, err);
          billingKeySnapshot.set(fallback.name, keyForRung(fallback.name, env));
        }
      }
    }
  }

  throw firstError || new Error('codex llm-provider: all providers failed');
}

/** For health/telemetry: which provider+model would serve the next call. */
function describeActiveProvider({ env = process.env, now = Date.now, exclude = [] } = {}) {
  const candidates = resolveCandidates({ env, now, exclude }).filter((name) =>
    (billingQuarantine.get(name) || 0) <= now() && !billingFailover.unfundedReason(name, env));
  if (candidates.length === 0) return { provider: null, model: null };
  return { provider: candidates[0], model: modelFor(candidates[0], env) };
}

/** Test hook: clear the module-level quarantine map. */
function resetQuarantine() {
  quarantine.clear();
  billingQuarantine.clear();
  billingSnapshot.clear();
  billingKeySnapshot.clear();
  billingWarnedKey.clear();
  warnMemo.clear();
}

module.exports = {
  chatComplete,
  resolveCandidates,
  describeActiveProvider,
  toAnthropicPayload,
  defaultMaxTokensFor,
  modelFor,
  providerConfigured,
  selectedProviderForModel,
  selectedProviderError,
  callAnthropic,
  callOpenAICompatible,
  toOpenAICompatibleMessages,
  resetQuarantine,
  isBillingExhaustedError,
  FAILOVER_TTL_MS,
  BILLING_COOLDOWN_MS,
  LADDER,
};
