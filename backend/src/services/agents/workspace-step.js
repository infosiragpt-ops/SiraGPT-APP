'use strict';

// A single model step for the Apps SDK. No filesystem handle, network tool,
// arbitrary URL, model name or executable schema crosses this endpoint. The
// authenticated Next route retains its own workspace and tool allowlist.
const { once } = require('node:events');
const { setSseHeaders } = require('../../utils/sse-headers');
const { getDeepSeekTurnConfig, defaultCreateClient, toOpenAITools } = require('../codex/deepseek-turn');
const roles = require('./workspace-roles.json');
const specs = require('./workspace-tools.json');

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value);
const MAX_CALLS = 8;
const MAX_OUTPUT = 160_000;

function validCall(call, allowed) {
  const fn = call?.function;
  if (!validId(call?.id) || call.type !== 'function' || !allowed.has(fn?.name) || typeof fn.arguments !== 'string') return false;
  const spec = specs.find(tool => tool.name === fn.name);
  try {
    const args = JSON.parse(fn.arguments);
    return isObject(args) && spec.parameters.required.every(key => typeof args[key] === 'string')
      && Object.entries(args).every(([key, value]) => Object.hasOwn(spec.parameters.properties, key) && typeof value === 'string');
  } catch { return false; }
}

function prepareStep(body) {
  if (!isObject(body) || Object.keys(body).some(key => !['agent', 'mode', 'messages', 'tools'].includes(key))) return null;
  const { agent, mode, messages, tools } = body;
  if (typeof agent !== 'string' || !Object.hasOwn(roles, agent) || !['plan', 'auto', 'build'].includes(mode)) return null;
  const role = roles[agent];
  if (!Array.isArray(tools) || tools.length > role.tools.length || new Set(tools).size !== tools.length
    || tools.some(name => !role.tools.includes(name)) || (mode === 'plan' && tools.length)) return null;
  if (!Array.isArray(messages) || messages.length < 2 || messages.length > 128
    || Buffer.byteLength(JSON.stringify(messages)) > 384 * 1024) return null;
  const allowed = new Set(tools);
  const transcript = [];
  const pending = new Set();
  const seen = new Set();
  for (const [index, m] of messages.entries()) {
    if (!isObject(m) || typeof m.content !== 'string') return null;
    if (index < 2) {
      if (m.role !== (index === 0 ? 'system' : 'user') || !m.content.trim()) return null;
      transcript.push({ role: m.role, content: m.content });
    } else if (m.role === 'assistant' && !pending.size) {
      const calls = m.tool_calls;
      if (!Array.isArray(calls) || !calls.length || calls.length > MAX_CALLS) return null;
      const checked = [];
      for (const call of calls) {
        if (!validCall(call, allowed) || seen.has(call.id)) return null;
        seen.add(call.id);
        pending.add(call.id);
        checked.push({ type: 'function', id: call.id, function: { name: call.function.name, arguments: call.function.arguments } });
      }
      transcript.push({ role: 'assistant', content: m.content, tool_calls: checked });
    } else if (m.role === 'tool' && pending.delete(m.tool_call_id)) {
      transcript.push({ role: 'tool', tool_call_id: m.tool_call_id, content: m.content });
    } else return null;
  }
  if (pending.size) return null;
  return { role, allowed, seen, transcript };
}

function providerRequest({ role, allowed, transcript }, config) {
  const tools = toOpenAITools(specs.filter(spec => allowed.has(spec.name)));
  return {
    model: config.model,
    messages: transcript,
    ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
    temperature: role.temperature,
    max_tokens: Math.min(role.maxTokens, config.maxTokens),
    // Follow-up messages carry verified tool results only, never private
    // reasoning. Use the provider's non-thinking tool transcript format.
    thinking: { type: 'disabled' },
    stream: true, stream_options: { include_usage: true },
  };
}

async function consumeStep(stream, input, signal, emit) {
  const partial = new Map();
  let length = 0;
  let text = '';
  let finish;
  let usage;
  for await (const chunk of stream) {
    signal.throwIfAborted();
    if (chunk?.usage) usage = chunk.usage;
    if (!Array.isArray(chunk?.choices) || chunk.choices.length > 1) throw Error('invalid_chunk');
    const choice = chunk.choices[0];
    if (!choice) continue;
    if (finish || (choice.index != null && choice.index !== 0)) throw Error('invalid_choice');
    const delta = choice.delta || {};
    if (delta.content) {
      if (typeof delta.content !== 'string') throw Error('invalid_text');
      length += delta.content.length;
      if (length > MAX_OUTPUT) throw Error('output_limit');
      text += delta.content;
      await emit({ type: 'token', text: delta.content });
    }
    for (const part of delta.tool_calls || []) {
      if (!Number.isInteger(part?.index) || part.index < 0 || part.index >= MAX_CALLS) throw Error('invalid_tool_index');
      const slot = partial.get(part.index) || { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (part.id) {
        if (!validId(part.id) || (slot.id && slot.id !== part.id)) throw Error('invalid_call_id');
        slot.id = part.id;
      }
      if (part.type && part.type !== 'function') throw Error('invalid_call_type');
      for (const key of ['name', 'arguments']) {
        const piece = part.function?.[key] ?? '';
        if (typeof piece !== 'string') throw Error('invalid_call_fragment');
        length += piece.length;
        if (length > MAX_OUTPUT) throw Error('output_limit');
        slot.function[key] += piece;
      }
      partial.set(part.index, slot);
    }
    finish = choice.finish_reason || null;
  }
  signal.throwIfAborted();
  if (finish !== (partial.size ? 'tool_calls' : 'stop') || (!partial.size && !text.trim())) throw Error('incomplete_turn');
  const calls = [];
  for (let i = 0; i < partial.size; i++) {
    const call = partial.get(i);
    if (!validCall(call, input.allowed) || input.seen.has(call.id)) throw Error('invalid_call');
    input.seen.add(call.id);
    calls.push(call);
  }
  const tokens = usage?.total_tokens ?? (usage?.prompt_tokens + usage?.completion_tokens);
  if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > 2_000_000) throw Error('missing_usage');
  return { calls, tokens };
}

function createWorkspaceStep({
  configFor = tier => getDeepSeekTurnConfig({ tier }),
  complete = (body, options) => defaultCreateClient({}).chat.completions.create(body, options),
  record = entry => require('../plan-quota').recordApiUsage({ ...entry, prisma: require('../../config/database') }),
  timeoutMs = 120_000,
} = {}) {
  return async function workspaceStep(req, res) {
    if (!req.user?.id) return res.status(401).json({ error: 'auth_required' });
    const input = prepareStep(req.body);
    if (!input) return res.status(400).json({ error: 'invalid_workspace_step' });
    const config = configFor(input.role.tier);
    if (!config.enabled || !config.tierEligible) return res.status(503).json({ error: 'model_unavailable' });
    const disconnected = new AbortController();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([disconnected.signal, timeout]);
    const close = () => disconnected.abort();
    res.once('close', close);
    let seq = 0;
    async function emit(event) {
      signal.throwIfAborted();
      if (!res.write('data: ' + JSON.stringify({ ...event, seq: ++seq }) + '\n\n')) {
        await once(res, 'drain', { signal });
      }
    }
    try {
      setSseHeaders(res);
      res.flushHeaders();
      // Some SDK adapters don't settle a pending read immediately on
      // disconnect. End the response promptly even in that case.
      const step = async () => {
        const stream = await complete(providerRequest(input, config), { signal, maxRetries: 0 });
        signal.throwIfAborted();
        return consumeStep(stream, input, signal, emit);
      };
      const cancelled = new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      const { calls, tokens } = await Promise.race([step(), cancelled]);
      signal.throwIfAborted();
      // One successful model call is one usage entry. Tool suggestions
      // cannot reach the executor until the backend has accounted for it.
      await Promise.race([record({ userId: req.user.id, model: config.model, tokens }), cancelled]);
      await emit({ type: 'complete', calls });
    } catch {
      if (!res.destroyed && !res.writableEnded && !disconnected.signal.aborted) {
        const code = timeout.aborted ? 'timeout' : 'incomplete_step';
        res.write('data: ' + JSON.stringify({ type: 'error', code, seq: ++seq }) + '\n\n');
      }
    } finally {
      res.off('close', close);
      disconnected.abort();
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  };
}

module.exports = { createWorkspaceStep, prepareStep, consumeStep };
