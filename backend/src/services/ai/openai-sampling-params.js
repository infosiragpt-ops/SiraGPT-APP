'use strict';

/**
 * openai-sampling-params — keep OpenAI first-party payloads free of sampling
 * knobs the model rejects.
 *
 * Prod 2026-09-27: `OpenAI:gpt-6-sol attempt 1/2 failed (bad_request): 400
 * Unsupported value: 'temperature' does not support 0.55 with this model.
 * Only the default (1) value is supported.` Reasoning-class models (o1/o3/o4,
 * gpt-5*, gpt-6*) accept only their default temperature/top_p and reject
 * presence/frequency penalties. Two layers:
 *
 *   1. `stripUnsupportedSampling(model, payload)` — omit the knobs up front for
 *      the known families (and for any model this process already saw reject
 *      a parameter).
 *   2. `unsupportedSamplingParamFromError(err)` + `rememberUnsupported` — the
 *      generic guard: a 400 «Unsupported value: 'temperature'» is retried ONCE
 *      without the offending parameter and the model is memoised so later
 *      calls skip it without a round-trip.
 *
 * Function tools have the same two layers. Chat Completions accepts them on
 * the newest reasoning models only at effort "none" («Function tools with
 * reasoning_effort are not supported for gpt-… in /v1/chat/completions. To use
 * function tools, use /v1/responses or set reasoning_effort to 'none'»).
 * Prod 2026-12-23: every agent task on GPT 6 Luna — a deck, the summary of an
 * attached Word — ended in «El modelo elegido no pudo responder», because the
 * task loop sent its tools without that field.
 *
 * `wrapOpenAIChatClient(client)` applies all of it to an OpenAI SDK client
 * whose transport is api.openai.com (never OpenRouter, where
 * `openai/gpt-6-sol` keeps `temperature`).
 */

const { confirmRetry } = require('./request-retry-check');
const SAMPLING_PARAMS = Object.freeze(['temperature', 'top_p', 'presence_penalty', 'frequency_penalty']);
const DEFAULT_ONLY_RE = /^(?:gpt-6|gpt-5|o1|o3|o4)(?:$|[-_.\d])/i;
const UNSUPPORTED_VALUE_RE = /Unsupported (?:value|parameter):?\s*'?(temperature|top_p|presence_penalty|frequency_penalty)'?/i;

const TOOL_EFFORT_RE = /^gpt-6(?:\.\d+)?-(?:sol|luna|astra)(?:$|[-_.])/i;
const TOOL_EFFORT_REJECTED_RE = /function tools? with reasoning_effort|set reasoning_effort to ['"]?none/i;

// model (lowercase, provider prefix stripped) → Set<param>
const remembered = new Map();
// Models this process saw reject function tools at their default effort.
const toolsWithoutEffort = new Set();

function normalizeModel(model) {
  return String(model || '').trim().replace(/^openai\//i, '').toLowerCase();
}

/** True for OpenAI models that only accept their default sampling values. */
function isDefaultTemperatureOnlyModel(model) {
  const name = normalizeModel(model);
  if (!name) return false;
  return DEFAULT_ONLY_RE.test(name);
}

function rememberUnsupported(model, param) {
  const name = normalizeModel(model);
  const key = String(param || '').trim().toLowerCase();
  if (!name || !SAMPLING_PARAMS.includes(key)) return false;
  if (!remembered.has(name)) remembered.set(name, new Set());
  remembered.get(name).add(key);
  return true;
}

function rememberedUnsupported(model) {
  const set = remembered.get(normalizeModel(model));
  return set ? [...set] : [];
}

/**
 * Parameter name a provider 400 complains about, or null. Only the sampling
 * knobs this module manages — a `reasoning_effort` complaint stays with its
 * own guard in ai-service.
 */
function unsupportedSamplingParamFromError(err) {
  if (!err) return null;
  const status = Number(err.status || err.statusCode || (err.response && err.response.status) || 0);
  if (status && status !== 400) return null;
  const nested = err.error && typeof err.error === 'object' ? String(err.error.message || '') : '';
  const text = `${err.message || ''} ${nested}`;
  const match = UNSUPPORTED_VALUE_RE.exec(text);
  if (!match) return null;
  const param = match[1].toLowerCase();
  // "Only the default (1) value is supported" / "does not support 0.55" are
  // the shapes OpenAI uses; a plain "Unsupported value" on another field
  // never matches because the regex names the parameter.
  return SAMPLING_PARAMS.includes(param) ? param : null;
}

/**
 * Remove sampling parameters the model rejects. Mutates and returns
 * `payload`; `payload.__strippedSampling` is never set — callers that need
 * the list use `samplingParamsToStrip`.
 */
function samplingParamsToStrip(model, payload) {
  if (!payload || typeof payload !== 'object') return [];
  const defaultOnly = isDefaultTemperatureOnlyModel(model);
  const memo = new Set(rememberedUnsupported(model));
  const out = [];
  for (const param of SAMPLING_PARAMS) {
    if (!Object.prototype.hasOwnProperty.call(payload, param)) continue;
    if (defaultOnly || memo.has(param)) out.push(param);
  }
  return out;
}

function stripUnsupportedSampling(model, payload) {
  if (!payload || typeof payload !== 'object') return payload;
  for (const param of samplingParamsToStrip(model, payload)) delete payload[param];
  return payload;
}

function carriesFunctionTools(payload) {
  return Boolean(payload && Array.isArray(payload.tools) && payload.tools.length > 0);
}

/** True when this model takes function tools only at effort "none". */
function toolsNeedEffortNone(model) {
  const name = normalizeModel(model);
  return Boolean(name) && (TOOL_EFFORT_RE.test(name) || toolsWithoutEffort.has(name));
}

/** The 400 that names the combination of function tools and reasoning effort. */
function isToolEffortRejection(err) {
  if (!err) return false;
  const status = Number(err.status || err.statusCode || (err.response && err.response.status) || 0);
  if (status && status !== 400) return false;
  const nested = err.error && typeof err.error === 'object' ? String(err.error.message || '') : '';
  return TOOL_EFFORT_REJECTED_RE.test(`${err.message || ''} ${nested}`);
}

/** Copy of the payload without anything this model is known to reject. */
function acceptedPayload(payload) {
  const next = stripUnsupportedSampling(payload.model, { ...payload });
  // The same families take the output cap only as max_completion_tokens.
  if (isDefaultTemperatureOnlyModel(next.model) && next.max_tokens !== undefined) {
    if (next.max_completion_tokens === undefined) next.max_completion_tokens = next.max_tokens;
    delete next.max_tokens;
  }
  if (carriesFunctionTools(next) && toolsNeedEffortNone(next.model)) next.reasoning_effort = 'none';
  return next;
}

/** What to change after a 400 this module understands, or null. */
function repairRejectedPayload(err, payload) {
  const param = unsupportedSamplingParamFromError(err);
  if (param && Object.prototype.hasOwnProperty.call(payload, param)) {
    rememberUnsupported(payload.model, param);
    const next = { ...payload };
    delete next[param];
    return { kind: 'sampling', rejected: `'${param}'`, action: 'without it', next };
  }
  if (carriesFunctionTools(payload) && payload.reasoning_effort !== 'none' && isToolEffortRejection(err)) {
    toolsWithoutEffort.add(normalizeModel(payload.model));
    return { kind: 'tools', rejected: 'function tools at its reasoning effort', action: 'at effort none', next: { ...payload } };
  }
  return null;
}

/**
 * Wrap `client.chat.completions.create` so every OpenAI first-party call
 * leaves out what the model is known to reject, and a 400 that names the
 * problem is repaired and retried: once per kind, never for another cause.
 * Idempotent; returns the same client. Streaming and non-streaming calls
 * behave the same because the 400 is raised before the first byte.
 */
function wrapOpenAIChatClient(client, { provider = 'OpenAI', log = console } = {}) {
  const completions = client && client.chat && client.chat.completions;
  if (!completions || typeof completions.create !== 'function') return client;
  if (completions.__siraSamplingGuard) return client;
  const original = completions.create.bind(completions);
  const guarded = async function create(params, options) {
    if (!params || typeof params !== 'object') return original(params, options);
    let payload = acceptedPayload(params);
    const repaired = new Set();
    for (;;) {
      try {
        return await original(payload, options);
      } catch (err) {
        const repair = repairRejectedPayload(err, payload);
        if (!repair || repaired.has(repair.kind)) throw err;
        repaired.add(repair.kind);
        await confirmRetry(options);
        try {
          log.warn(`[openai-sampling] ${provider}:${payload.model} rejected ${repair.rejected} (${String(err.message || '').slice(0, 120)}); retrying ${repair.action} and memoising the model`);
        } catch (_) { /* logging is advisory */ }
        payload = acceptedPayload(repair.next);
      }
    }
  };
  try {
    Object.defineProperty(completions, 'create', { value: guarded, writable: true, configurable: true });
    Object.defineProperty(completions, '__siraSamplingGuard', { value: true, configurable: true });
  } catch (_) {
    return client;
  }
  return client;
}

function __resetForTests() { remembered.clear(); toolsWithoutEffort.clear(); }

module.exports = {
  acceptedPayload,
  SAMPLING_PARAMS,
  isDefaultTemperatureOnlyModel,
  rememberUnsupported,
  rememberedUnsupported,
  samplingParamsToStrip,
  stripUnsupportedSampling,
  unsupportedSamplingParamFromError,
  toolsNeedEffortNone,
  isToolEffortRejection,
  wrapOpenAIChatClient,
  __resetForTests,
};
