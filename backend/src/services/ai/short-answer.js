'use strict';

/**
 * A short answer from the model the person chose, for something the app has to
 * know before it acts. One attempt, no reasoning or the least the provider
 * allows, and a deadline: the caller always has a rule to fall back on, so a
 * model that did not make it in time rests for a while instead of delaying
 * every message.
 */

const { getProviderRuntimeProfile, resolveProviderEffortFields } = require('../ai-product-os/litellm-gateway');
const { toolsNeedEffortNone } = require('./openai-sampling-params');

const MAX_TOKENS = 1000; // a model that always reasons spends most of it before the answer
const REST_MS = 10 * 60_000;
// The provider refused these words, not the work: the next person's are fine.
const ABOUT_THE_MESSAGE = new Set([400, 413, 422]);
const resting = new Map();

/** The provider's own fields for «do not think about it». */
function leastEffort(provider, model, maxTokens = MAX_TOKENS) {
  // GPT-6 takes an effort of none only by name.
  if (/^openai$/i.test(provider) && toolsNeedEffortNone(model)) return { reasoning_effort: 'none' };
  const at = (thinkingLevel) => resolveProviderEffortFields({ provider, model, thinkingLevel, thinkingLevelExplicit: true, maxTokens });
  const off = at('disabled');
  return Object.keys(off).length ? off : at('minimal');
}

/**
 * @param {{ client: object, provider: string, model: string, system: string, user: string|object[], timeoutMs?: number, maxTokens?: number, temperature?: number, signal?: AbortSignal }} request
 *   `user` can carry pictures, as the content parts of a message; `maxTokens` leaves room for a page of text.
 * @returns {Promise<string|null>} null when the model did not answer in time or could not
 */
async function shortAnswer({ client, provider, model, system, user, timeoutMs = 6000, maxTokens = MAX_TOKENS, temperature = 0, signal, now = Date.now }) {
  // One that is slow to look at pictures or to write a page still says a word at once.
  const key = `${provider}:${model}${Array.isArray(user) ? ':pictures' : ''}${maxTokens > MAX_TOKENS ? ':page' : ''}`;
  if (resting.get(key) > now() || signal?.aborted) return null;
  resting.delete(key);
  const deadline = AbortSignal.timeout(timeoutMs);
  try {
    const response = await client.chat.completions.create({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature,
      stream: false,
      [getProviderRuntimeProfile({ provider, modelId: model }).maxTokensField || 'max_tokens']: maxTokens,
      ...leastEffort(provider, model, maxTokens),
    }, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline, maxRetries: 0 });
    const content = response?.choices?.[0]?.message?.content;
    return typeof content === 'string' && content.trim() ? content : null;
  } catch (error) {
    if (!signal?.aborted && !ABOUT_THE_MESSAGE.has(Number(error?.status))) resting.set(key, now() + REST_MS);
    return null;
  }
}

/**
 * Puts a question with pictures to a model that sees, when the one of the turn does not.
 * @returns {((question: { system: string, user: object[], timeoutMs: number, maxTokens?: number }) => Promise<string|null>)|null} null without one.
 */
function visionReader(signal) {
  const eyes = require('../agent-runner').buildVisionLadderClient();
  return eyes && (async ({ system, user, timeoutMs, maxTokens = MAX_TOKENS }) => {
    const answer = await eyes.chat.completions.create({
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0,
      max_tokens: maxTokens,
    }, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)) }, {
      accept: (response) => Boolean(response?.choices?.[0]?.message?.content),
    });
    return answer?.choices?.[0]?.message?.content || null;
  });
}

/** Who looks at a picture: the model of the turn when it sees, or another one that does. Null when nobody can. */
function pictureReaderOf(runtime, signal) {
  const { modelSupportsVision } = require('./vision-runtime');
  return runtime?.client && modelSupportsVision(runtime.provider, runtime.model)
    ? (question) => shortAnswer({ ...runtime, ...question, signal })
    : visionReader(signal);
}

module.exports = { shortAnswer, leastEffort, visionReader, pictureReaderOf, _resting: resting };
