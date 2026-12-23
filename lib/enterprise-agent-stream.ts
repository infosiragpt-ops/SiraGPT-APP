import { streamSseJson } from "./sse-client"

export type AgentMode = "auto" | "plan" | "build"
export type AgentIndex = {
  session_id: string
  files: string[]
  size: number
  revision: string
}

const agentToolNames = ["read", "write", "edit", "grep", "glob", "web_search", "web_fetch"] as const
export type AgentToolName = typeof agentToolNames[number]
export type AgentToolStep = {
  id: string
  name: AgentToolName
  ok?: boolean
}
export type AgentTurn = { turn: number; text: string; tools: AgentToolStep[] }
export type AgentProgress = { session: string; turns: AgentTurn[] }
export type AgentResult = AgentProgress & { index: AgentIndex; failures: number }

const knownErrors = [
  "workspace_changed", "workspace_missing", "workspace_unavailable", "workspace_busy", "quota_reached",
  "session_required", "unavailable", "context_limit", "timeout", "turn_limit", "incomplete_step",
  "invalid_request", "agent_not_found", "input_too_large", "origin_required", "empty_workspace",
] as const

export class ProjectError extends Error {
  readonly code: typeof knownErrors[number]
  constructor(code: unknown) {
    super("Project request failed")
    this.code = knownErrors.find(value => value === code) ?? "incomplete_step"
  }
}

function invalid(): never {
  throw new ProjectError("incomplete_step")
}

export function validSession(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{8,48}$/.test(value)
}

export function parseAgentIndex(value: unknown, session: string): AgentIndex {
  if (!value || typeof value !== "object") invalid()
  const { files, size, revision, session_id } = value as Partial<AgentIndex>
  if (!validSession(session_id) || session_id !== session || !Array.isArray(files)
    || files.length > 100 || files.length !== new Set(files).size
    || files.some(name => typeof name !== "string" || name.length > 512 || /[\\:*?"<>|\x00-\x1F\x7F]/.test(name)
      || name.split("/").some(s => !s || s === ".." || s === "."))
    || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > 8 * 1024 * 1024
    || (size > 0 && !files.length)
    || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) invalid()
  return { session_id, size, files, revision }
}

export async function requireProjectResponse(response: Response, contentType: string) {
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (response.status === 401) throw new ProjectError("session_required")
    if (response.status === 429) throw new ProjectError("quota_reached")
    if (response.status >= 500) throw new ProjectError("unavailable")
    throw new ProjectError(body?.error)
  }
  if (!response.body || response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== contentType) {
    await response.body?.cancel().catch(() => {})
    invalid()
  }
  return response.body
}

// Protocol for /api/agents/run. A visible step starts on the server.
// A run is complete only after a matching terminal frame and a clean EOF.
export async function readAgentRun(
  response: Response,
  expected: { agent: string; mode: AgentMode; session?: string },
  signal: AbortSignal,
  onProgress: (value: AgentProgress) => void,
): Promise<AgentResult> {
  const body = await requireProjectResponse(response, "text/event-stream")
  signal.throwIfAborted()
  let name: string | undefined
  let session = ""
  let seq = 0
  let failures = 0
  let chars = 0
  let pending: AgentToolStep | undefined
  const seen = new Set<string>()
  let terminal: AgentResult | undefined
  let turns: AgentTurn[] = []

  for await (const data of streamSseJson<Record<string, unknown>>(body, {
    signal, cancelOnReturn: true,
    onEventName: value => { name = value },
    onMalformedMessage: invalid, onParserError: invalid, onDoneMessage: invalid,
  })) {
    signal.throwIfAborted()
    if (terminal || data?.seq !== ++seq) invalid()
    if (name === "heartbeat") continue
    if (name === "error") throw new ProjectError(data.code)
    const last = turns.at(-1)
    if (name === "agent_start") {
      if (session || data.agent !== expected.agent || data.mode !== expected.mode || !validSession(data.session_id)
        || (expected.session && expected.session !== data.session_id)) invalid()
      session = data.session_id
    } else if (!session) invalid()
    else if (name === "step") {
      if (data.turn !== turns.length + 1 || turns.length >= 64 || pending || (last && !last.tools.length)) invalid()
      turns = [...turns, { turn: turns.length + 1, text: "", tools: [] }]
    } else if (!last) invalid()
    else if (name === "token" || name === "plan") {
      const plan = name === "plan"
      const delta = plan ? data.text : data.t
      if (typeof delta !== "string" || (plan && last.text) || last.tools.length
        || plan !== (expected.mode === "plan")) invalid()
      chars += delta.length
      if (chars > 1_000_000) invalid()
      turns = [...turns.slice(0, -1), { ...last, text: last.text + delta }]
    } else if (name === "tool_call") {
      const tool = agentToolNames.find(item => item === data.name)
      if (expected.mode === "plan" || pending || !tool || typeof data.id !== "string"
        || !/^[\w.-]{1,128}$/.test(data.id) || seen.has(data.id) || last.tools.length >= 8) invalid()
      seen.add(data.id)
      pending = { id: data.id, name: tool }
      turns = [...turns.slice(0, -1), { ...last, tools: [...last.tools, pending] }]
    } else if (name === "tool_result") {
      if (!pending || pending.id !== data.id || pending.name !== data.name || typeof data.ok !== "boolean") invalid()
      if (!data.ok) failures++
      const tools = [...last.tools.slice(0, -1), { ...pending, ok: data.ok }]
      turns = [...turns.slice(0, -1), { ...last, tools }]
      pending = undefined
    } else if (name === "done") {
      if (pending || last.tools.length || !last.text.trim() || data.turns !== turns.length || data.failures !== failures) invalid()
      terminal = { index: parseAgentIndex(data, session), session, turns, failures }
      continue
    } else invalid()
    onProgress({ session, turns })
  }
  signal.throwIfAborted()
  if (!terminal) invalid()
  return terminal
}

export async function verifiedArchive(response: Response, revision: string): Promise<Blob> {
  await requireProjectResponse(response, "application/zip")
  const length = Number(response.headers.get("content-length"))
  if (!Number.isSafeInteger(length) || length < 22 || length > 10 * 1024 * 1024
    || response.headers.get("x-sira-project-revision") !== revision) invalid()
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength !== length || new DataView(bytes).getUint32(0) !== 0x504b0304) invalid()
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  const digest = "sha-256=:" + btoa(String.fromCharCode(...new Uint8Array(hash))) + ":"
  if (digest !== response.headers.get("content-digest")) invalid()
  return new Blob([bytes], { type: "application/zip" })
}
