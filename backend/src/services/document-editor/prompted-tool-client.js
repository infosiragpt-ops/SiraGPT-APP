'use strict';

/**
 * Prompted tool-calling adapter for the document editor.
 *
 * The doc-agent loop speaks OpenAI `tools` / `tool_calls`. A few chat
 * transports in this backend do not carry that envelope end to end (see
 * agent-harness/model-capabilities `supportsNativeToolTransport`). This wraps
 * such a client so the SAME loop still runs on the model the user picked:
 * tools are described in the system prompt, the transcript is made
 * provider-safe, and fenced ```tool_call blocks are parsed back into
 * `tool_calls`.
 *
 * How a run ends depends on who asked:
 *   - a loop with its own closing tool (`finish`, the Word engine) only ever
 *     hears about that one;
 *   - a request for ONE decision (`review_document_edit`, `set_cover`) wants
 *     exactly that call and nothing else;
 *   - every other loop closes with `finalize`, which becomes its plain final
 *     answer.
 * A message that carries work AND the close runs the work: dropping the edits
 * because the model also said goodbye lost whole documents.
 */

const {
  buildPromptedToolsBlock,
  extractBareJsonObjects,
  hasPromptedToolCalls,
  parseCallJson,
  parsePromptedToolCalls,
  toPromptedTranscript,
} = require('../agents/prompted-tool-calling');

const FINALIZE_TOOL = Object.freeze({
  name: 'finalize',
  description: 'Deliver the final answer once the edited file is saved in /workspace/outputs and verified.',
  parameters: {
    type: 'object',
    properties: { answer: { type: 'string', description: 'Short summary of the changes, in the user language' } },
    required: ['answer'],
  },
});

const CLOSING_TOOL = 'finish';
// One call and nothing else. The cover asks again on its own; the review has
// no second chance above this layer.
const DECISION_TOOLS = new Map([['review_document_edit', { askAgain: true }], ['set_cover', { askAgain: false }]]);

function toRegistry(tools) {
  return (Array.isArray(tools) ? tools : [])
    .map((tool) => tool && tool.function)
    .filter((fn) => fn && fn.name)
    .map((fn) => ({ name: fn.name, description: fn.description || '', parameters: fn.parameters || {} }));
}

/** What this request is, and how the protocol must describe its ending. */
function protocolFor(registry) {
  const only = registry.length === 1 ? registry[0] : null;
  if (only && DECISION_TOOLS.has(only.name)) {
    return {
      kind: 'decision',
      tool: only,
      askAgain: DECISION_TOOLS.get(only.name).askAgain,
      registry,
      block: {
        detailed: true,
        maxCalls: 1,
        closingRule: `- Reply with exactly ONE block for \`${only.name}\` and nothing after it. There is no other step and no other tool.`,
        example: ['```tool_call', `{"tool": "${only.name}", "args": { <its args, as listed below> }}`, '```'],
      },
    };
  }
  if (registry.some((tool) => tool.name === CLOSING_TOOL)) {
    return {
      kind: 'loop',
      registry,
      block: {
        detailed: true,
        maxCalls: 12,
        closingRule: `- To end, call the \`${CLOSING_TOOL}\` tool the same way. Text outside a tool_call block changes nothing in the file.`,
        ...(registry.some((tool) => tool.name === 'doc_find') ? { example: [
          'Ubico el campo antes de completarlo.',
          '```tool_call',
          '{"tool": "doc_find", "args": {"query": "Apellidos y nombres"}}',
          '```',
        ] } : {}),
      },
    };
  }
  return { kind: 'open', registry: [...registry, FINALIZE_TOOL], block: {} };
}

function withToolsBlock(messages, block) {
  const out = Array.isArray(messages) ? messages.slice() : [];
  const index = out.findIndex((message) => message && message.role === 'system');
  if (index >= 0) {
    out[index] = { ...out[index], content: `${String(out[index].content || '')}\n\n${block}` };
  } else {
    out.unshift({ role: 'system', content: block });
  }
  return out;
}

function parseArguments(raw) {
  return parseCallJson(raw || '{}') || {};
}

/** A decision answered as a plain JSON object: accept it when it is complete. */
function decisionFromJson(content, tool) {
  const required = Array.isArray(tool.parameters?.required) ? tool.parameters.required : [];
  if (!required.length) return null;
  for (const candidate of extractBareJsonObjects(content)) {
    const args = parseCallJson(candidate);
    if (args && !Array.isArray(args) && required.every((key) => Object.hasOwn(args, key))) {
      return { id: `call_prompted_0_${tool.name}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(args) } };
    }
  }
  return null;
}

/** The model's text as the assistant message the loop expects, or null when no call could be read. */
function readReply(content, protocol) {
  const names = new Set([...protocol.registry.map((tool) => tool.name), 'finalize']);
  const { toolCalls, cleanedContent } = parsePromptedToolCalls(content, names);
  const finalize = toolCalls.find((call) => call.function.name === 'finalize');
  let calls = toolCalls.filter((call) => call.function.name !== 'finalize');
  if (protocol.kind === 'decision' && !calls.length) {
    const read = decisionFromJson(content, protocol.tool);
    if (read) calls = [read];
  }
  if (protocol.kind === 'loop' && finalize && !calls.some((call) => call.function.name === CLOSING_TOOL)) {
    // Habit from other prompts: in this loop the goodbye is `finish`.
    calls.push({ ...finalize, id: `${finalize.id}_${CLOSING_TOOL}`.slice(0, 60), function: { name: CLOSING_TOOL,
      arguments: JSON.stringify({ status: 'done', summary: String(parseArguments(finalize.function.arguments).answer || cleanedContent || '') }) } });
  }
  if (calls.length) return { role: 'assistant', content: cleanedContent || null, tool_calls: calls };
  if (finalize) {
    return { role: 'assistant', content: String(parseArguments(finalize.function.arguments).answer || cleanedContent || '') };
  }
  return null;
}

function createPromptedToolClient(client) {
  if (!client?.chat?.completions?.create) throw new Error('createPromptedToolClient: client is required');
  return {
    chat: {
      completions: {
        async create(payload = {}, requestOptions) {
          const { tools, tool_choice: _toolChoice, messages, ...rest } = payload;
          const protocol = protocolFor(toRegistry(tools));
          const transcript = withToolsBlock(toPromptedTranscript(messages), buildPromptedToolsBlock(protocol.registry, protocol.block));
          let response = await client.chat.completions.create({ ...rest, messages: transcript }, requestOptions);
          let choice = response?.choices?.[0] || {};
          let content = String(choice.message?.content || '');
          let message = readReply(content, protocol);
          // A call was attempted (or a decision was due) and nothing readable
          // arrived. Say exactly that once: the loop above cannot tell an
          // unreadable edit from a model that chose to only talk.
          if (!message && content.trim() && (protocol.askAgain || hasPromptedToolCalls(content))) {
            response = await client.chat.completions.create({ ...rest, messages: [...transcript,
              { role: 'assistant', content },
              { role: 'user', content: protocol.kind === 'decision'
                ? `[SYSTEM] Falta tu decisión. Responde SOLO con un bloque \`\`\`tool_call para ${protocol.tool.name}, con JSON válido.`
                : '[SYSTEM] No pude leer tu bloque tool_call: el JSON no es válido o la herramienta no existe. Reenvíalo completo, con JSON válido (saltos de línea como \\n y comillas escapadas).' },
            ] }, requestOptions);
            choice = response?.choices?.[0] || {};
            content = String(choice.message?.content || '');
            message = readReply(content, protocol);
          }
          if (!message) message = { role: 'assistant', content: parsePromptedToolCalls(content, new Set()).cleanedContent };
          return { ...response, choices: [{ ...choice, message }] };
        },
      },
    },
  };
}

module.exports = { createPromptedToolClient, FINALIZE_TOOL };
