import { streamSseJson } from "../../lib/sse-client"

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool"
  content: string
  tool_call_id?: string
  tool_calls?: LlmToolCall[]
}

export interface LlmToolCall {
  id: string
  type: "function"
  function: { name: string; arguments: string }
}

export type WorkspaceTransport = { url: string; headers: Headers; signal: AbortSignal }

type StepEvent =
  | { seq: number; type: "token"; text: string }
  | { seq: number; type: "complete"; calls: LlmToolCall[] }
  | { seq: number; type: "error"; code: string }

export class AgentStepError extends Error {
  constructor(readonly code: string = "incomplete_step") {
    super("El paso del agente no se completó.")
  }
}

function badStep(): never {
  throw new AgentStepError()
}

function checkedCalls(value: unknown, names: Set<string>, ids: Set<string>): LlmToolCall[] {
  if (!Array.isArray(value) || value.length > 8) badStep()
  for (const call of value) {
    if (call?.type !== "function" || typeof call.id !== "string" || !/^[\w.-]{1,128}$/.test(call.id)
      || ids.has(call.id) || !names.has(call.function?.name) || typeof call.function.arguments !== "string"
      || call.function.arguments.length > 160_000) badStep()
    try {
      const args = JSON.parse(call.function.arguments)
      if (!args || typeof args !== "object" || Array.isArray(args)) badStep()
    } catch { badStep() }
    ids.add(call.id)
  }
  return value
}

// The private backend owns provider selection, tool schemas and usage.
// Strict sequence and a terminal frame are required before releasing tools.
// In particular an EOF or a truncated JSON frame cannot trigger a write.
export async function streamLlmCall(
  target: WorkspaceTransport,
  params: { agent: string; mode: string; messages: LlmMessage[]; tools: string[] },
  onToken: (text: string) => void,
): Promise<{ content: string; toolCalls: LlmToolCall[] }> {
  const headers = new Headers(target.headers)
  headers.set("Accept", "text/event-stream")
  headers.set("Content-Type", "application/json")
  const signal = AbortSignal.any([target.signal, AbortSignal.timeout(130_000)])
  signal.throwIfAborted()
  const body = JSON.stringify(params)
  if (Buffer.byteLength(body) > 400 * 1024) throw new AgentStepError("context_limit")
  const res = await fetch(target.url, { method: "POST", headers, body, signal, redirect: "error", cache: "no-store" })
  if (!res.ok || !res.body || !/^text\/event-stream\b/i.test(res.headers.get("content-type") || "")) {
    await res.body?.cancel().catch(() => {})
    if ([401, 403].includes(res.status)) throw new AgentStepError("session_required")
    if (res.status === 429) throw new AgentStepError("quota_reached")
    if (res.status === 503) throw new AgentStepError("unavailable")
    badStep()
  }
  const ids = new Set(params.messages.flatMap(message => message.tool_calls?.map(call => call.id) || []))
  let seq = 0
  let content = ""
  let toolCalls: LlmToolCall[] | undefined
  for await (const event of streamSseJson<StepEvent>(res.body, {
    signal, cancelOnReturn: true, onMalformedMessage: badStep, onParserError: badStep, onDoneMessage: badStep,
  })) {
    signal.throwIfAborted()
    if (toolCalls || event?.seq !== ++seq) badStep()
    if (event.type === "token" && typeof event.text === "string") {
      content += event.text
      if (content.length > 160_000) badStep()
      onToken(event.text)
    } else if (event.type === "complete") {
      toolCalls = checkedCalls(event.calls, new Set(params.tools), ids)
    } else if (event.type === "error" && event.code === "timeout") {
      throw new AgentStepError("timeout")
    } else badStep()
  }
  signal.throwIfAborted()
  if (!toolCalls || (!toolCalls.length && !content.trim())) badStep()
  return { content, toolCalls }
}
