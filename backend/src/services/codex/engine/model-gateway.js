'use strict';

/**
 * codex/engine/model-gateway — the model the user chose, as the engine sees it.
 *
 * The engine speaks plain Chat Completions. Every request goes to the exact
 * client and model of the turn and comes back whole: nothing of an answer that
 * was cut in the middle ever reaches a tool, and a failure keeps its status.
 * What a provider wants to hear again word for word (signed thinking, its own
 * call ids, `reasoning_content`) stays here for the turn, because the engine
 * only keeps what every provider has in common.
 */

const { randomUUID } = require('node:crypto');
const { guardedRetryOptions, isPermissionDenial } = require('../../ai/request-retry-check');

/** Without a word from the provider. Some think for a long time before the first one. */
const SILENCE_MS = 150_000;
const RESPONSE_MS = 9 * 60_000;
const TEXT_FIELDS = new Set(['text', 'summary', 'data']);

const failure = (code, message, status) => Object.assign(new Error(message), { code, status });

function addCall(calls, part) {
  const index = Number.isInteger(part.index) ? part.index : null;
  let call = index === null ? calls.at(-1) : calls.findLast((item) => item.index === index);
  // Some providers send every call whole, all under the same index or under none.
  if (!call || (part.id && call.sent.id && part.id !== call.sent.id)) {
    call = { index: index ?? calls.length, sent: { id: '', type: 'function', function: { name: '', arguments: '' } } };
    calls.push(call);
  }
  const { index: _index, function: fn = {}, ...rest } = part;
  for (const [key, value] of Object.entries(rest)) if (value != null) call.sent[key] = value;
  if (fn.name && !call.sent.function.name) call.sent.function.name = fn.name;
  if (fn.arguments != null) call.sent.function.arguments += typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments);
}

function addDetails(details, parts) {
  for (const part of parts) {
    const open = details.findLast((item) => item.type === part.type && item.index === part.index);
    if (!open) details.push({ ...part });
    else {
      for (const [key, value] of Object.entries(part)) {
        if (TEXT_FIELDS.has(key) && typeof value === 'string') open[key] = (open[key] ?? '') + value;
        else if (value != null) open[key] = value;
      }
    }
  }
}

/** The answer as the provider would have given it without streaming. */
async function collectResponse(response, onChunk = () => {}) {
  if (!response?.[Symbol.asyncIterator]) {
    const choice = response?.choices?.[0];
    if (!choice?.message) throw failure('model_response_empty', 'the model returned no message', 502);
    return { message: choice.message, finish: choice.finish_reason, usage: response.usage };
  }
  const message = { role: 'assistant', content: '' };
  const calls = [];
  let finish = null;
  let usage;
  for await (const chunk of response) {
    onChunk();
    if (chunk?.usage) usage = chunk.usage;
    if (chunk?._anthropicContent) {
      // Not enumerable, as the client leaves them on a message of its own.
      for (const key of ['_anthropicContent', '_anthropicModel']) Object.defineProperty(message, key, { value: chunk[key] });
    }
    const choice = chunk?.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};
    if (typeof delta.content === 'string') message.content += delta.content;
    for (const field of ['reasoning_content', 'reasoning']) {
      if (typeof delta[field] === 'string') message[field] = (message[field] ?? '') + delta[field];
    }
    if (Array.isArray(delta.reasoning_details)) addDetails(message.reasoning_details ??= [], delta.reasoning_details);
    for (const part of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) addCall(calls, part);
    if (choice.finish_reason != null) finish = choice.finish_reason;
  }
  // The end of the bytes is not the end of the answer.
  if (!finish) throw failure('model_response_incomplete', 'the answer of the model was cut', 502);
  if (calls.length) message.tool_calls = calls.map(({ sent }) => sent);
  return { message, finish, usage };
}

/** Some models write their calls inside the text. */
function withStructuredCalls({ message, finish, usage }) {
  const { hasNativeToolCalls, parseNativeToolCalls } = require('../../react-agent');
  if (!message.tool_calls?.length && hasNativeToolCalls(message.content)) {
    const { cleanedContent, toolCalls } = parseNativeToolCalls(message.content);
    message.content = cleanedContent;
    if (toolCalls.length) message.tool_calls = toolCalls;
  }
  const calls = message.tool_calls?.length > 0;
  const told = finish === 'length' || finish === 'content_filter' ? finish : calls ? 'tool_calls' : 'stop';
  return { message, finish: told, usage };
}

function retryAfterOf(error) {
  const { headers } = error;
  return (typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after']) || null;
}

/**
 * @param {object} options
 * @param {object} options.client        OpenAI-compatible client of the chosen model
 * @param {string} options.model
 * @param {string} options.provider
 * @param {number} options.maxOutput
 * @param {object} [options.effort]      effort fields of this provider
 * @param {boolean} [options.parallel]
 * @param {(call: { main: boolean }) => Promise<{ mayReusePrompt?: Function }|void>} [options.beforeCall]  throws to end the turn
 * @param {(info: object) => void} [options.onCall]
 * @param {(info: object) => void} [options.onResponse]
 * @param {(messages: object[]) => void} [options.onAnswered]  what the main agent had in front when it answered
 * @param {(usage: object) => void} [options.onUsage]          of every answer, also the ones of its helpers
 */
function createModelGateway({
  client, model, provider, maxOutput, effort = {}, parallel = false,
  beforeCall = async () => {}, onCall = () => {}, onResponse = () => {}, onAnswered = () => {}, onUsage = () => {},
  silenceMs = SILENCE_MS, now = Date.now,
}) {
  /** The engine's first call id of an answer → what the provider said, and the ids the engine knows. */
  const spoken = new Map();
  let lastError = null;
  let answered = 0;

  const isDeepSeek = String(provider || '').toLowerCase() === 'deepseek';
  const { maxTokensField = 'max_tokens' } = require('../../ai-product-os/litellm-gateway').getProviderRuntimeProfile({ provider, modelId: model }) || {};

  function transcript(messages) {
    const theirs = new Map();
    return messages.map((message) => {
      if (message.role === 'tool') return { ...message, tool_call_id: theirs.get(message.tool_call_id) ?? message.tool_call_id };
      if (message.role !== 'assistant') return message;
      const said = spoken.get(message.tool_calls?.[0]?.id);
      if (said && said.ids.length === message.tool_calls.length) {
        said.ids.forEach((id, index) => theirs.set(id, said.message.tool_calls[index].id));
        return said.message;
      }
      const { role, content, tool_calls: calls } = message;
      return { role, content, ...(calls?.length ? { tool_calls: calls } : {}) };
    });
  }

  function payloadFor(body) {
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    const asked = Number(body.max_completion_tokens ?? body.max_tokens) || maxOutput;
    const payload = {
      model,
      messages: transcript(body.messages),
      ...(tools ? { tools: body.tools, tool_choice: body.tool_choice ?? 'auto' } : {}),
      ...(tools && parallel ? { parallel_tool_calls: true } : {}),
      temperature: 0.3,
      ...effort,
      [maxTokensField]: Math.min(asked, maxOutput),
      stream: true,
      stream_options: { include_usage: true },
    };
    return isDeepSeek ? require('../../ai/deepseek-billing-failover').prepareDeepSeekDirectToolRequest(payload) : payload;
  }

  function tell(progress, { message, finish, usage }) {
    const base = { id: `sira-${randomUUID()}`, object: 'chat.completion.chunk', created: Math.floor(now() / 1000), model: 'sira' };
    const send = (delta, end = null) => progress({ ...base, choices: [{ index: 0, delta, finish_reason: end }] });
    send({ role: 'assistant', content: message.content || '' });
    const calls = message.tool_calls ?? [];
    // Ids of our own: some providers count again from zero in every answer.
    const ids = calls.map(() => `call_${randomUUID().replaceAll('-', '').slice(0, 24)}`);
    calls.forEach((call, index) => {
      call.id ||= ids[index];
      send({ tool_calls: [{ index, id: ids[index], type: 'function', function: { name: call.function.name, arguments: call.function.arguments || '{}' } }] });
    });
    if (calls.length) spoken.set(ids[0], { message, ids });
    send({}, finish);
    if (usage) progress({ ...base, choices: [], usage });
  }

  function record(outcome, startedAt, firstAt, { usage, error } = {}) {
    try {
      require('../model-telemetry').recordLlmTurn({
        model, provider, agent: 'coding_engine', outcome, ...(error ? { error } : {}),
        durationMs: now() - startedAt, ttftMs: firstAt === null ? null : firstAt - startedAt,
        ...(usage ? { tokensIn: usage.inputTokens, tokensOut: usage.outputTokens } : {}),
      });
    } catch { /* telemetry never changes a turn */ }
  }

  /** `main`: the agent of the chat, not one it started. */
  async function respond({ body, main = true }, { signal, progress }) {
    const control = await beforeCall({ main });
    signal.throwIfAborted();
    const step = main ? answered : null;
    const stop = new AbortController();
    const giveUp = (message) => stop.abort(failure('model_timeout', message, 504));
    let silence;
    const heard = () => {
      clearTimeout(silence);
      silence = setTimeout(giveUp, silenceMs, `no answer from the model in ${Math.round(silenceMs / 1000)} s`);
    };
    const whole = setTimeout(giveUp, RESPONSE_MS, 'the model did not finish its answer in time');
    const startedAt = now();
    let firstAt = null;
    if (main) onCall({ step, toolCount: body.tools?.length ?? 0, stepTimeoutMs: silenceMs, model });
    try {
      heard();
      const limits = { signal: AbortSignal.any([signal, stop.signal]), maxRetries: 0 };
      const response = await client.chat.completions.create(payloadFor(body),
        control?.mayReusePrompt ? guardedRetryOptions(limits, control.mayReusePrompt) : limits);
      const answer = withStructuredCalls(await collectResponse(response, () => {
        firstAt ??= now();
        heard();
      }));
      if (signal.aborted) throw signal.reason;
      if (stop.signal.aborted) throw stop.signal.reason;
      lastError = null;
      if (main) answered++;
      const usage = answer.usage && require('../../react-agent').responseUsage(answer, { model, provider });
      if (usage) onUsage(usage);
      if (main) onAnswered(body.messages);
      record('ok', startedAt, firstAt, { usage });
      tell(progress, answer);
      if (main) onResponse({ step, durationMs: now() - startedAt, toolNames: (answer.message.tool_calls ?? []).map((call) => call.function.name), model });
      return {};
    } catch (cause) {
      const stopped = signal.aborted;
      // An aborted stream can end with any error, or with none of its own.
      const timedOut = !stopped && stop.signal.aborted;
      const error = timedOut ? stop.signal.reason : cause;
      const { failoverReasonFor, recordProviderFailure } = require('../../ai/billing-failover');
      const reason = stopped || timedOut ? null : failoverReasonFor(error);
      record(stopped ? 'cancelled' : 'error', startedAt, firstAt, { error: timedOut ? { code: 'timeout', message: error.message } : error });
      if (main) {
        const progressTexts = require('../../turn-progress');
        onResponse({
          step, durationMs: now() - startedAt, toolNames: [], failed: true, timedOut, aborted: stopped, stepTimeoutMs: silenceMs, model,
          category: stopped ? null : progressTexts.failureCategoryOf(error, { timedOut }),
          retryAfterSeconds: stopped || timedOut ? null : progressTexts.retryAfterSecondsOf(error),
        });
      }
      if (stopped || isPermissionDenial(error)) throw error;
      lastError = error;
      if (reason) recordProviderFailure(provider, error, reason);
      const wait = retryAfterOf(error);
      throw Object.assign(new Error(String(error.message || 'the model could not answer').slice(0, 300)), {
        code: 'model_failed',
        // The engine tries again after a passing failure, never on an account without balance.
        detail: { status: reason && reason !== 'breaker' ? 402 : Number(error.status || error.statusCode) || 502, headers: wait ? { 'retry-after': String(wait) } : {} },
      });
    } finally {
      clearTimeout(silence);
      clearTimeout(whole);
    }
  }

  return { respond, lastError: () => lastError, steps: () => answered };
}

module.exports = { collectResponse, createModelGateway };
