"use client"

import { taskLaunchLookupPath, taskLaunchReceipt } from "./agent-task-recovery-key"
import { authenticatedFetch, authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "./authenticated-fetch"
import { parseQueuedLaunch, type SaveQueuedLaunch } from "./chat/queued-launch"
import { automaticMemoryRestricted } from "./chat/automatic-memory"
import { getSameOriginApiBaseUrl } from "./api-base-url"
import { streamSseJson, agentTaskResumeHeaders } from "./sse-client"
import { resolveCatalogModel } from "./chat/catalog-model"
import { upsertMonotonicStep } from "./run-trace"
import { withTaskOutcome } from "./agent-task-outcome"

/**
 * agent-task-service — SSE adapter for POST /api/agent/task.
 *
 * The endpoint emits a structured "step card" event stream that the
 * UI consumes to render Claude-style collapsible tiles. We expose:
 *   - runIterator: low-level async generator (for any caller that
 *     wants to drive its own state machine)
 *   - runStream:   callback adapter (used by chat-interface to keep
 *     a single message bubble in sync)
 */

const API_ROOT = getSameOriginApiBaseUrl()

export type AgenticIcon = "python" | "bash" | "search" | "doc" | "verify" | "thought" | "check"

export interface AgentArtifact {
  id: string
  filename: string
  mime: string
  format?: string | null
  category?: string | null
  kind?: string | null
  model?: string | null
  durationSeconds?: number | null
  prompt?: string | null
  sizeBytes: number
  downloadUrl: string
  previewHtml?: string | null
  validation?: Record<string, unknown> | null
  sourceFileId?: string | null
  documentVersion?: { id: string; version: number; sourceFileId: string } | null
}

export interface DocumentPolicy {
  mode: "chat_only" | "doc_suggested" | "doc_required"
  format: "docx" | "xlsx" | "pptx" | "pdf"
  template: string
  complexity?: string
  reason?: string
  autoGenerate?: boolean
  thresholds?: Record<string, unknown>
  palette?: Record<string, unknown>
}

export interface QueueStatus {
  status: "queued" | "running" | "completed" | "cancelled" | "error" | string
  queue?: string
  jobId?: string
  position?: number | null
  estimatedWaitMs?: number | null
  updatedAt?: string
}

export interface AgentFrameworkStatus {
  version?: string
  active?: Record<string, unknown>
  frameworks?: Record<string, any>
}

export interface AgentApprovalState {
  id: string
  status: string
  decision?: "approve" | "reject" | "edit" | string
  tool?: string | null
  action?: string | null
  reason?: string
  payload?: Record<string, unknown> | null
  resolvedBy?: string | null
  ts?: string
}

export type AgentTaskEvent =
  | { type: "queue_status"; taskId?: string; status: QueueStatus["status"]; queue?: string; jobId?: string; position?: number | null; estimatedWaitMs?: number | null; ts?: string; seq?: number }
  | { type: "framework_status"; taskId?: string; version?: string; active?: Record<string, unknown>; frameworks?: Record<string, any>; observability?: Record<string, unknown> | null; ts?: string; seq?: number }
  | { type: "human_approval_required"; taskId?: string; approvalId?: string; tool?: string; action?: string; reason?: string; payload?: Record<string, unknown> | null; ts?: string; seq?: number }
  | { type: "human_approval_resolved"; taskId?: string; approvalId?: string; decision: "approve" | "reject" | "edit" | string; payload?: Record<string, unknown> | null; resolvedBy?: string | null; ts?: string; seq?: number }
  | { type: "checkpoint"; resumedWebSearch?: boolean; id?: string; label?: string; message?: string; status?: string; payload?: Record<string, unknown> | null; ts?: string; seq?: number }
  | { type: "quality_gate"; id?: string; gate?: string; label?: string; passed: boolean; score?: number | null; overallScore?: number | null; summary?: string; message?: string; payload?: Record<string, unknown> | null; ts?: string; seq?: number }
  | { type: "repair_attempt"; attempt?: number; status?: string; message?: string; ts?: string; seq?: number }
  | { type: "document_policy"; policy?: DocumentPolicy; documentPolicy?: DocumentPolicy; seq?: number }
  | { type: "document_analysis"; analysisIds?: string[]; evidenceRefs?: Array<Record<string, unknown>>; summary?: string; ts?: string; seq?: number }
  | { type: "cycle_init"; taskId?: string; stages?: Array<{ id: string; label: string }>; documentType?: string | null; field?: string | null; citationStyle?: string | null; code?: string | null; ts?: string; seq?: number }
  | { type: "cycle_stage"; taskId?: string; stage: string; status: "start" | "done" | string; label?: string; note?: string; ts?: string; seq?: number }
  | { type: "meta"; taskId?: string; goal: string; model: string; runtimeModel?: string; runtimeProvider?: string; tools: string[]; executionProfile?: Record<string, unknown>; intentAlignmentProfile?: Record<string, unknown>; taskPlan?: Record<string, unknown>; frameworks?: AgentFrameworkStatus; assistantMessageId?: string }
  | { type: "activity"; text: string; tool?: string; ts?: string; seq?: number }
  | { type: "research"; step: import("./agentic-search").AgenticEvent; seq?: number }
  | { type: "step_start"; id: string; label: string; icon?: AgenticIcon; reasoning?: string }
  | { type: "step.started"; id: string; label: string; icon?: AgenticIcon; reasoning?: string }
  | { type: "step.updated"; id?: string; stepId?: string; label?: string; reasoning?: string }
  | { type: "step.finished"; id: string; ok?: boolean; summary?: string }
  | { type: "tool_call"; stepId: string; tool: string; preview?: string; language?: string; codePreview?: string }
  | { type: "tool_output"; stepId: string; tool: string; ok: boolean; preview?: string; partial?: boolean }
  | { type: "step_done"; id: string; ok: boolean; summary?: string }
  | { type: "file_artifact"; stepId?: string; artifact: AgentArtifact }
  | { type: "final_text"; markdown: string }
  | { type: "wait"; wait: { startedAt: number; expectedMs: number } }
  | { type: "done"; stoppedReason: string; stats: { steps: number; artifacts: number }; dbMessageId?: string | null }
  | { type: "run.started"; runId?: string; taskId?: string; assistantMessageId?: string }
  | { type: "run.succeeded"; stoppedReason?: string; stats?: { steps?: number; artifacts?: number } }
  | { type: "run.failed"; message?: string }
  | { type: "heartbeat"; at?: number; ts?: string }
  | { type: "error"; message: string }

export interface AgentTaskRunArgs {
  goal: string
  idempotencyKey?: string
  /** Local queue reservation, completed before a single POST leaves this tab. */
  onLaunchReceipt?: SaveQueuedLaunch
  disableMemory?: true
  permission?: import("./chat/composer-session").ComposerPermissionId
  displayGoal?: string
  systemContract?: string
  files?: string[]
  fileMetadata?: any[]
  chatId?: string
  model?: string
  maxSteps?: number
  maxRuntimeMs?: number
  /** Agent Skills picked in the composer («+ → Skills») for this task. */
  skills?: string[]
  signal?: AbortSignal
  /**
   * Abort the SSE stream when the server goes silent for this many
   * milliseconds. Protects the chat composer from hanging forever
   * when a worker stalls upstream of the SSE writer (the failure
   * mode that left the spinner spinning during the contract-resolver
   * outage). Default: 90 s — long enough for a single LLM call to
   * finish even on a slow tool turn, short enough that a stuck task
   * surfaces an error within a reasonable wait.
   */
  idleTimeoutMs?: number
  /**
   * How long to poll the durable task event log when the POST+SSE socket
   * closes before a terminal done/error event. This turns transient proxy or
   * browser stream closes into an agentic reconnect instead of a failed chat.
   * While the task is still queued/running and the #579 snapshot heartbeat
   * is fresh, the deadline refreshes up to `inFlightRecoveryMaxMs`.
   */
  closedStreamRecoveryMs?: number
  /**
   * Hard cap for in-flight resume after an SSE drop. Default matches the
   * PLANIFICAR 8-minute ceiling so a live worker can finish after a proxy
   * close without polling forever.
   */
  inFlightRecoveryMaxMs?: number
  /**
   * Override the POST endpoint (relative to API_ROOT). Defaults to
   * "/agent/task". The professional document cycle uses
   * "/agent/document-cycle", which builds the staged contract server-side
   * and then streams through the same SSE pipeline.
   */
  endpoint?: string
  /** Approved topic — only consumed by the document-cycle endpoint. */
  topic?: string
  /** User-provided folder code — only consumed by the document-cycle endpoint. */
  code?: string
  /** Optional classification overrides for the document cycle. */
  documentType?: string
  field?: string
  citationStyle?: string
  lastArtifactId?: string
}

const DEFAULT_IDLE_TIMEOUT_MS = 90_000
const DEFAULT_CLOSED_STREAM_RECOVERY_MS = 30_000
const DEFAULT_IN_FLIGHT_RECOVERY_MAX_MS = 8 * 60 * 1000
const CLOSED_STREAM_RECOVERY_POLL_MS = 750
const SNAPSHOT_FRESH_MS = 90_000
const TERMINAL_LOOKUP_STATUSES = new Set([401, 403, 404, 410])
const RECOVERABLE_STREAM_DROP_RE =
  /failed to fetch|networkerror|load failed|fetch failed|socket hang up|econnreset|econnrefused|etimedout|epipe|enotfound|network|connection (lost|reset|closed)|incomplete|stream stalled|body.*disturbed|err_network|idle_timeout|AgentTaskIdleTimeoutError/i

export class AgentTaskIdleTimeoutError extends Error {
  readonly code = "idle_timeout"
  constructor(timeoutMs: number) {
    super(`El asistente no envió actualizaciones por ${Math.round(timeoutMs / 1000)} s.`)
    this.name = "AgentTaskIdleTimeoutError"
  }
}

export class AgentTaskEmptyStreamError extends Error {
  readonly code = "empty_stream"
  constructor() {
    super("La respuesta terminó sin texto. Comprueba el resultado de la tarea.")
    this.name = "AgentTaskEmptyStreamError"
  }
}

export function normalizeAgentTaskErrorMessage(err: unknown): string {
  const data = err && typeof err === "object" ? err as { code?: unknown; message?: unknown; name?: unknown } : {}
  const raw = typeof data.message === "string" ? data.message.trim() : typeof err === "string" ? err.trim() : ""
  const code = typeof data.code === "string" ? data.code : ""
  const fallback = "No se pudo completar la tarea. Comprueba su estado antes de continuar."
  const detail = code + " " + raw
  if (/tool_outcome_unknown|queue_outcome_unknown|write_hash_mismatch|retry_outcome_unknown|E_ATTEMPT_UNCONFIRMED/i.test(detail)) {
    return "Se perdió la confirmación de la acción. Revisa el resultado antes de volver a intentarlo."
  }
  if (data.name === "AbortError" || raw === "aborted" || /AbortError|user[_ -]?cancelled|E_CANCELLED/i.test(detail)) {
    return "Tarea detenida."
  }
  if (/failed to fetch|networkerror|load failed|fetch failed|stream_closed_without_done|se perdió la conexión durante la tarea/i.test(detail)) {
    return "Se perdió la conexión. Comprueba el estado de la tarea antes de repetirla."
  }
  if (/redis|redis_url/i.test(detail)) return "La cola de tareas no está disponible. Comprueba el estado de la tarea."
  if (/idle_timeout|AgentTaskIdleTimeoutError|worker_stalled|dejó de responder|dejo de responder|dejó de enviar actualizaciones/i.test(detail)) {
    return "No hay actualizaciones recientes. Comprueba si la tarea sigue en curso."
  }
  if (/empty_stream|AgentTaskEmptyStreamError|cerró la respuesta sin generar texto/i.test(detail)) {
    return "La respuesta terminó sin texto. Comprueba el resultado de la tarea."
  }
  if (/\b401\b|unauthorized|invalid[_ -]?token|jwt[_ -]?(expired|invalid)/i.test(detail)) {
    return "Tu sesión expiró. Inicia sesión de nuevo para continuar."
  }
  if (/insufficient[_ -]?quota|quota[_ -]?exceeded|E_QUOTA/i.test(detail)) {
    return "No hay cuota disponible para esta operación. Comprueba el estado de la tarea."
  }
  if (/\b429\b|rate[_ -]?limit|too many requests/i.test(detail)) {
    return "Hay demasiadas solicitudes. Espera antes de consultar el estado de la tarea."
  }
  if (/\b50[0-9]\b|internal server error|bad gateway|service unavailable/i.test(detail)) {
    return "El servidor no confirmó el resultado. Comprueba el estado de la tarea."
  }
  if (/context[_ -]?length|maximum context length/i.test(detail)) {
    return "El mensaje superó el contexto del modelo. Acórtalo o divide la consulta."
  }
  if (/model.*not.*(?:found|available|exist)|invalid[_ -]?model/i.test(detail)) {
    return "El modelo seleccionado no está disponible. Cámbialo desde el selector y reintenta."
  }
  // Keep short document diagnoses, including quoted selections. Never turn
  // a transport object, provider dump or stack trace into a task label.
  if (!raw || raw.length > 600 || /[\r\n]|^\s*[\[{]|\b(?:openai|anthropic|gemini|deepseek|claude|gpt-[\w.-]+|bearer|sk-|model_id|api[_ -]?key|traceback|stack|ECONN\w*)\b|https?:\/\/|(?:^|\s)\/(?:home|tmp|var|workspace|app)\//i.test(raw)) return fallback
  return raw
}

function authHeader(): Record<string, string> {
  const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null
  return token ? { Authorization: `Bearer ${token}` } : {}
}

function eventSeq(evt: AgentTaskEvent): number {
  const seq = Number((evt as any)?.seq)
  return Number.isFinite(seq) ? seq : 0
}

function eventTaskId(evt: AgentTaskEvent): string | null {
  const taskId = (evt as any)?.taskId
  return typeof taskId === "string" && taskId.trim() ? taskId.trim() : null
}

function isTerminalEvent(evt: AgentTaskEvent): boolean {
  return evt.type === "done" || evt.type === "error" || evt.type === "run.succeeded" || evt.type === "run.failed"
}

export function isInFlightAgentTaskStatus(status?: string | null): boolean {
  const normalized = String(status || "").trim().toLowerCase()
  return normalized === "queued" || normalized === "running"
}

export function isTerminalAgentTaskJobStatus(status?: string | null): boolean {
  const normalized = String(status || "").trim().toLowerCase()
  return normalized === "completed" || normalized === "cancelled" || normalized === "error" || normalized === "failed"
}

export function isFreshAgentTaskSnapshot(
  updatedAt?: string | null,
  now = Date.now(),
  freshMs = SNAPSHOT_FRESH_MS,
): boolean {
  const ts = Date.parse(String(updatedAt || ""))
  return Number.isFinite(ts) && (now - ts) <= freshMs
}

export function isRecoverableAgentTaskStreamDrop(
  err: unknown,
  opts: { timedOut?: boolean } = {},
): boolean {
  if (opts.timedOut) return true
  if (err instanceof AgentTaskIdleTimeoutError) return true
  const code = String((err as { code?: string } | null)?.code || "")
  if (code === "idle_timeout") return true
  const raw = String((err as { message?: string } | null)?.message || err || "")
  return RECOVERABLE_STREAM_DROP_RE.test(raw)
}

export function resolveRecoveredTerminalError(payload: {
  status?: string
  lastError?: string | null
  error?: string | null
  events?: AgentTaskEvent[]
  streamState?: Pick<AgentTaskState, "error"> | null
}): string {
  const lastError = String(payload.lastError || payload.error || "").trim()
  if (lastError) return lastError
  const events = Array.isArray(payload.events) ? payload.events : []
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i]
    if ((evt.type === "error" || evt.type === "run.failed") && "message" in evt && evt.message) {
      return String(evt.message)
    }
  }
  const streamError = String(payload.streamState?.error || "").trim()
  if (streamError) return streamError
  if (payload.status === "cancelled") return "Tarea detenida."
  return "La tarea agéntica falló."
}

function waitForRecoveryPoll(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener("abort", finish)
      resolve()
    }
    timer = setTimeout(finish, ms)
    if (signal) signal.addEventListener("abort", finish, { once: true })
  })
}

async function* recoverClosedStreamEvents(
  taskId: string | null,
  afterSeq: number,
  timeoutMs: number,
  signal?: AbortSignal,
  inFlightMaxMs = DEFAULT_IN_FLIGHT_RECOVERY_MAX_MS,
  queuedChatId?: string,
): AsyncGenerator<AgentTaskEvent> {
  if (!taskId || signal?.aborted || timeoutMs <= 0) return
  const startedAt = Date.now()
  const hardDeadline = startedAt + Math.max(timeoutMs, inFlightMaxMs)
  let deadline = startedAt + timeoutMs
  let cursor = Math.max(0, afterSeq || 0)

  while (!signal?.aborted && Date.now() <= deadline && Date.now() <= hardDeadline) {
    let payload: Awaited<ReturnType<typeof getTaskEvents>> | null = null
    try {
      payload = await getTaskEvents(taskId, cursor, { signal, readOnly: !!queuedChatId })
    } catch {
      payload = null
    }

    if (payload && payload.ok === false) {
      if (TERMINAL_LOOKUP_STATUSES.has(Number(payload.statusCode) || 0)) return
    } else if (payload?.ok) {
      if (queuedChatId && (payload.taskId !== taskId || payload.chatId !== queuedChatId)) return
      const events = Array.isArray(payload.events) ? payload.events : []
      let sawProgress = false
      for (const evt of events) {
        cursor = Math.max(cursor, eventSeq(evt))
        sawProgress = true
        yield evt
        if (isTerminalEvent(evt)) return
      }

      const recovered = payload.streamState
      if (recovered?.done) {
        if (recovered.finalText?.trim()) {
          yield { type: "final_text", markdown: recovered.finalText }
        }
        if (recovered.error) {
          yield { type: "error", message: recovered.error }
        } else {
          yield {
            type: "done",
            stoppedReason: recovered.stoppedReason || payload.status || "recovered",
            stats: {
              steps: Array.isArray(recovered.steps) ? recovered.steps.length : 0,
              artifacts: Array.isArray(recovered.artifacts) ? recovered.artifacts.length : 0,
            },
          }
        }
        return
      }

      if (payload.status === "completed") {
        yield {
          type: "done",
          stoppedReason: "recovered_completed",
          stats: {
            steps: Array.isArray(recovered?.steps) ? recovered!.steps.length : 0,
            artifacts: Array.isArray(recovered?.artifacts) ? recovered!.artifacts.length : 0,
          },
        }
        return
      }
      if (payload.status === "error" || payload.status === "cancelled" || payload.status === "failed") {
        yield {
          type: "error",
          message: resolveRecoveredTerminalError(payload),
        }
        return
      }

      if (
        sawProgress
        || (isInFlightAgentTaskStatus(payload.status) && isFreshAgentTaskSnapshot(payload.updatedAt))
      ) {
        deadline = Math.min(hardDeadline, Date.now() + timeoutMs)
      }
    }

    const remaining = Math.min(deadline, hardDeadline) - Date.now()
    if (remaining <= 0) break
    // Tiny recovery windows also need time for a second poll. Ten ms of
    // slack can be lost to one render or a busy event loop.
    const wait = Math.min(CLOSED_STREAM_RECOVERY_POLL_MS, Math.max(20, Math.floor(remaining / 2)))
    await waitForRecoveryPoll(wait, signal)
  }
}

// A connection can close after the initial POST was accepted and before
// its first frame arrived. Only use authenticated GETs to recover that gap.
async function findAcceptedTask(path: string, serialized: string, ms: number, signal?: AbortSignal, readOnly = false) {
  if (ms <= 0 || signal?.aborted) return null
  const lookup = await taskLaunchLookupPath(path, serialized).catch(() => null)
  if (!lookup || signal?.aborted) return null
  const timeout = Math.min(10_000, ms)
  const stop = new AbortController()
  const onAbort = () => stop.abort()
  const timer = setTimeout(onAbort, timeout)
  const end = Date.now() + timeout
  signal?.addEventListener("abort", onAbort, { once: true })
  try {
    for (let attempt = 0; !stop.signal.aborted && Date.now() < end; attempt++) {
      try {
        const response = await authenticatedFetch(API_ROOT + lookup, {
          method: "GET", credentials: "include", cache: "no-store", headers: authHeader(), signal: stop.signal,
          ...(readOnly ? { redirect: "error" as const } : {}),
        }, { retryTransient: false, singleDispatch: readOnly })
        if (stop.signal.aborted) return null
        if (response.status === 200) {
          const value = await response.json()
          return value?.ok === true && typeof value.taskId === "string" &&
            /^[a-zA-Z0-9_-]{1,120}$/.test(value.taskId) ? value.taskId as string : null
        }
        if (![202, 404, 502, 503, 504].includes(response.status)) return null
        // A missing receipt can be a race with admission. Bound retries on
        // older servers and on requests that never made it to the server.
        if (response.status === 404 && attempt >= 3) return null
      } catch { /* transient transport failure or cancellation */ }
      await waitForRecoveryPoll(Math.min(200 * (attempt + 1), 1000, Math.max(1, end - Date.now())), stop.signal)
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
    stop.abort()
  }
  return null
}

export async function* runIterator(args: AgentTaskRunArgs): AsyncGenerator<AgentTaskEvent> {
  const { signal: parent, idleTimeoutMs, closedStreamRecoveryMs, inFlightRecoveryMaxMs, endpoint, onLaunchReceipt, ...body } = args
  const session = onLaunchReceipt ? captureAuthSession() : null
  const signal = session ? (parent ? AbortSignal.any([parent, authSessionSignal()]) : authSessionSignal()) : parent
  const locked = resolveCatalogModel(body.model || "deepseek-v4-flash")
  body.model = locked.name
  if (automaticMemoryRestricted(authSessionSignal())) body.disableMemory = true
  const postPath = endpoint && endpoint.trim() ? endpoint.trim() : "/agent/task"
  const idleMs = typeof idleTimeoutMs === "number" && idleTimeoutMs > 0
    ? idleTimeoutMs
    : DEFAULT_IDLE_TIMEOUT_MS
  const recoveryMs = typeof closedStreamRecoveryMs === "number" && closedStreamRecoveryMs >= 0
    ? closedStreamRecoveryMs
    : DEFAULT_CLOSED_STREAM_RECOVERY_MS
  const inFlightMaxMs = typeof inFlightRecoveryMaxMs === "number" && inFlightRecoveryMaxMs >= 0
    ? inFlightRecoveryMaxMs
    : DEFAULT_IN_FLIGHT_RECOVERY_MAX_MS

  // Combine the caller's abort signal with our own idle-timeout
  // controller. Either side can stop the read loop without leaving
  // the response body half-read.
  const internal = new AbortController()
  const onUpstreamAbort = () => internal.abort(signal?.reason ?? new DOMException("aborted", "AbortError"))
  if (signal) {
    if (signal.aborted) internal.abort(signal.reason)
    else signal.addEventListener("abort", onUpstreamAbort, { once: true })
  }

  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false

  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      timedOut = true
      // Abort the underlying fetch so reader.read() rejects and we
      // exit the loop instead of waiting on a dead socket.
      internal.abort(new AgentTaskIdleTimeoutError(idleMs))
    }, idleMs)
  }

  let taskId: string | null = null
  let lastSeq = 0
  let terminalSeen = false

  let transportError: unknown
  let indeterminate = false
  try {
    const serialized = JSON.stringify(body)
    if (onLaunchReceipt && session) {
      // Fingerprint the final wire payload after model pinning and the memory
      // veto. Reconstructing this later from current settings is unreliable.
      const valid = () => !signal?.aborted && isAuthSessionCurrent(session) &&
        (body.disableMemory === true || !automaticMemoryRestricted(authSessionSignal()))
      const launch = parseQueuedLaunch(await taskLaunchReceipt(postPath, serialized).catch(() => null), body.chatId || null)
      if (!launch || !valid() || await onLaunchReceipt(launch).catch(() => false) !== true || !valid()) {
        throw new Error("No se pudo reservar la tarea. Revisa el mensaje en la cola.")
      }
    }
    armIdleTimer()
    try {
      const resp = await authenticatedFetch(API_ROOT + postPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeader() },
        body: serialized,
        signal: internal.signal,
        ...(onLaunchReceipt ? { redirect: "error" as const } : {}),
      }, onLaunchReceipt ? { singleDispatch: true, csrfSignal: internal.signal } : undefined)
      if (!resp.ok) {
        indeterminate = [502, 503, 504].includes(resp.status)
        let msg = "HTTP " + resp.status
        try {
          const j = await resp.json()
          if (j?.message) msg = j.message
          else if (j?.error) msg = j.error
          else if (j?.errors?.[0]?.msg) msg = j.errors[0].msg
        } catch { /* non-JSON */ }
        if (!indeterminate) {
          // A definite rejection (including a 409) must never attach an
          // older run merely because its error message mentions a network.
          throw Object.assign(new Error(msg), { rejected: true })
        }
        throw new Error(msg)
      }
      if (resp.body) {
        for await (const event of streamSseJson<AgentTaskEvent>(resp.body, {
          signal: internal.signal,
          onChunk: armIdleTimer,
        })) {
          if (signal?.aborted) return
          taskId = eventTaskId(event) || taskId
          lastSeq = Math.max(lastSeq, eventSeq(event))
          terminalSeen = terminalSeen || isTerminalEvent(event)
          yield event
        }
      }
    } catch (err) {
      if (signal?.aborted) return
      if (terminalSeen) return
      if ((err as { rejected?: boolean })?.rejected ||
          (!indeterminate && !isRecoverableAgentTaskStreamDrop(err, { timedOut }))) throw err
      transportError = err
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
    }

    if (terminalSeen || signal?.aborted) return
    if (!taskId && body.idempotencyKey) {
      taskId = await findAcceptedTask(postPath, serialized, recoveryMs, signal, !!onLaunchReceipt)
    }
    if (signal?.aborted) return
    if (taskId) {
      for await (const event of recoverClosedStreamEvents(taskId, lastSeq, recoveryMs, signal, inFlightMaxMs,
        onLaunchReceipt ? body.chatId : undefined)) {
        if (signal?.aborted) return
        yield event
        if (isTerminalEvent(event)) return
      }
    }
    if (signal?.aborted) return
    if (timedOut) throw new AgentTaskIdleTimeoutError(idleMs)
    if (transportError) throw transportError
    if (body.idempotencyKey) throw new Error("No se pudo confirmar el resultado. Revisa la tarea en el chat antes de reenviarla.")
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
    if (signal) signal.removeEventListener("abort", onUpstreamAbort)
  }
}

export interface AgentTaskState {
  meta?: { taskId?: string; goal?: string; model?: string; runtimeModel?: string; runtimeProvider?: string; tools?: string[]; executionProfile?: Record<string, unknown>; intentAlignmentProfile?: Record<string, unknown>; taskPlan?: Record<string, unknown>; frameworks?: AgentFrameworkStatus; assistantMessageId?: string }
  steps: Array<{
    id: string
    activeStepId?: string
    label: string
    icon?: AgenticIcon
    // The model's natural-language reasoning for this step (1-2 sentences),
    // surfaced in the timeline so the chat shows its thinking like Claude.
    reasoning?: string
    status: "running" | "done" | "error"
    retryCount?: number
    /** Server epoch ms the step started / ended (chat sentinel, live progress). */
    startedAt?: number
    endedAt?: number
    /** One-line note: model + step count, what it decided, results / error category (≤200). */
    detail?: string
    toolCalls: Array<{
      tool: string
      stepId?: string
      preview?: string
      language?: string
      codePreview?: string
      output?: {
        ok: boolean
        preview?: string
        /** Claude-style search trace payload (web_search & friends). */
        resultCount?: number
        sources?: Array<{ title?: string; url?: string }>
      }
    }>
  }>
  artifacts: AgentArtifact[]
  queue?: QueueStatus
  documentPolicy?: DocumentPolicy | null
  documentAnalysisIds?: string[]
  evidenceRefs?: Array<Record<string, unknown>>
  frameworks?: AgentFrameworkStatus | null
  observability?: Record<string, unknown> | null
  approvals: AgentApprovalState[]
  checkpoints: Array<{ resumedWebSearch?: boolean; id: string; label: string; status: string; payload?: Record<string, unknown> | null; ts?: string }>
  qualityGates: Array<{ id: string; label: string; passed: boolean; score?: number | null; summary?: string; payload?: Record<string, unknown> | null; ts?: string }>
  repairs: Array<{ attempt: number; status: string; message: string; ts?: string }>
  finalText: string
  /** When it began and what the last ones like it took (lib/chat/time-left.ts). */
  wait?: { startedAt: number; expectedMs: number } | null
  currentActivity?: string | null
  done: boolean
  stoppedReason?: string
  error?: string
  /** ISO timestamp of the last SSE event seen (heartbeats included). */
  lastEventAt?: string
  /** ISO timestamp of the last transport heartbeat (`: ping` / type:heartbeat). */
  heartbeatAt?: string
}

export function reduceEvent(prevState: AgentTaskState, evt: AgentTaskEvent): AgentTaskState {
  // Liveness stamp — EVERY event (heartbeats included, which otherwise
  // fall through to `default` untouched) refreshes lastEventAt so the
  // UI's stale-stream guard can tell "model thinking quietly" apart
  // from "stream actually dead".
  const state: AgentTaskState = {
    ...prevState,
    lastEventAt: (evt as { ts?: string }).ts || new Date().toISOString(),
  }
  switch (evt.type) {
    case "queue_status":
      return {
        ...state,
        meta: evt.taskId ? { ...(state.meta || {}), taskId: evt.taskId } : state.meta,
        queue: {
          status: evt.status,
          queue: evt.queue,
          jobId: evt.jobId,
          position: evt.position ?? null,
          estimatedWaitMs: evt.estimatedWaitMs ?? null,
          updatedAt: evt.ts || new Date().toISOString(),
        },
      }
    case "document_policy":
      return { ...state, documentPolicy: evt.policy || evt.documentPolicy || null }
    case "document_analysis":
      return {
        ...state,
        documentAnalysisIds: Array.from(new Set([
          ...(state.documentAnalysisIds || []),
          ...((evt.analysisIds || []).map(String).filter(Boolean)),
        ])).slice(-20),
        evidenceRefs: [
          ...(state.evidenceRefs || []),
          ...((evt.evidenceRefs || []).filter(Boolean)),
        ].slice(-40),
      }
    case "framework_status":
      return {
        ...state,
        frameworks: { version: evt.version, active: evt.active, frameworks: evt.frameworks },
        observability: evt.observability || state.observability || null,
      }
    case "human_approval_required":
      return {
        ...state,
        approvals: [...(state.approvals || []), {
          id: evt.approvalId || `approval-${(state.approvals || []).length + 1}`,
          status: "pending",
          tool: evt.tool || null,
          action: evt.action || null,
          reason: evt.reason || "",
          payload: evt.payload || null,
          ts: evt.ts,
        }].slice(-20),
      }
    case "human_approval_resolved": {
      const approvalId = evt.approvalId || `approval-${(state.approvals || []).length + 1}`
      const approvals = state.approvals || []
      const found = approvals.some(a => a.id === approvalId)
      const resolved: AgentApprovalState = {
        id: approvalId,
        status: evt.decision || "resolved",
        decision: evt.decision,
        payload: evt.payload || null,
        resolvedBy: evt.resolvedBy || null,
        ts: evt.ts,
      }
      return {
        ...state,
        approvals: found
          ? approvals.map(a => a.id === approvalId ? { ...a, ...resolved } : a)
          : [...approvals, resolved].slice(-20),
      }
    }
    case "checkpoint":
      return {
        ...state,
        checkpoints: [...(state.checkpoints || []), {
          id: evt.id || `checkpoint-${(state.checkpoints || []).length + 1}`,
          label: evt.label || evt.message || "Checkpoint",
          status: evt.status || "saved",
          ...(evt.status === "resumed" && evt.resumedWebSearch === true ? { resumedWebSearch: true } : {}),
          ts: evt.ts,
        }].slice(-20),
      }
    case "quality_gate":
      return {
        ...state,
        qualityGates: [...(state.qualityGates || []), {
          id: evt.id || `quality-${(state.qualityGates || []).length + 1}`,
          label: evt.label || evt.gate || "Validación",
          passed: Boolean(evt.passed),
          score: evt.score ?? evt.overallScore ?? null,
          summary: evt.summary || evt.message || "",
          ts: evt.ts,
        }].slice(-20),
      }
    case "repair_attempt":
      return {
        ...state,
        repairs: [...(state.repairs || []), {
          attempt: evt.attempt || (state.repairs || []).length + 1,
          status: evt.status || "running",
          message: evt.message || "Reparación automática",
          ts: evt.ts,
        }].slice(-10),
      }
    case "meta":
    case "run.started":
      return {
        ...state,
        meta: {
          ...(state.meta || {}),
          taskId: (evt as { taskId?: string }).taskId || state.meta?.taskId,
          goal: (evt as { goal?: string }).goal || state.meta?.goal,
          model: (evt as { model?: string }).model || state.meta?.model,
          runtimeModel: (evt as { runtimeModel?: string }).runtimeModel || state.meta?.runtimeModel,
          runtimeProvider: (evt as { runtimeProvider?: string }).runtimeProvider || state.meta?.runtimeProvider,
          tools: (evt as { tools?: string[] }).tools || state.meta?.tools,
          assistantMessageId: (evt as { assistantMessageId?: string }).assistantMessageId || state.meta?.assistantMessageId,
        },
      }
    case "heartbeat":
      return {
        ...state,
        heartbeatAt: (evt as { ts?: string }).ts || new Date().toISOString(),
      }
    case "activity":
      return { ...state, currentActivity: evt.text || state.currentActivity || null }
    case "step_start":
    case "step.started":
      return {
        ...state,
        currentActivity: evt.label || state.currentActivity || null,
        steps: upsertMonotonicStep(state.steps, {
          id: evt.id,
          label: evt.label,
          icon: evt.icon,
          ...(evt.reasoning ? { reasoning: evt.reasoning } : {}),
          status: "running" as const,
          retryCount: 1,
          toolCalls: [],
        }),
      }
    case "step.updated": {
      const updateId = String((evt as { id?: string; stepId?: string }).id || (evt as { stepId?: string }).stepId || "")
      if (!updateId) return state
      return {
        ...state,
        steps: state.steps.map((step) =>
          (step.activeStepId || step.id) === updateId && step.status === "running"
            ? {
              ...step,
              label: (evt as { label?: string }).label || step.label,
              reasoning: (evt as { reasoning?: string }).reasoning || step.reasoning,
              status: "running" as const,
            }
            : step
        ),
      }
    }
    case "tool_call": {
      const callStepId = evt.stepId || `tool-${state.steps.length + 1}`
      const callSteps = state.steps.some(s => s.id === callStepId || s.activeStepId === callStepId)
        ? state.steps
        : [...state.steps, {
          id: callStepId,
          label: evt.tool,
          icon: "thought" as AgenticIcon,
          status: "running" as const,
          toolCalls: [],
        }]
      return {
        ...state,
        steps: callSteps.map(s =>
          s.id === callStepId || s.activeStepId === callStepId
            // Keep the preview (e.g. the search query) — the Claude-style
            // trace renders it as the visible line for the tool call.
            ? { ...s, toolCalls: [...s.toolCalls, { tool: evt.tool, preview: evt.preview, ...(s.activeStepId ? { stepId: callStepId } : {}) }] }
            : s
        ),
      }
    }
    case "tool_output": {
      const outputStepId = evt.stepId || `tool-${state.steps.length + 1}`
      const outputSteps = state.steps.some(s => s.id === outputStepId || s.activeStepId === outputStepId)
        ? state.steps
        : [...state.steps, {
          id: outputStepId,
          label: evt.tool,
          icon: "thought" as AgenticIcon,
          status: "running" as const,
          toolCalls: [{ tool: evt.tool }],
        }]
      // Partial provider progress events would overwrite the final
      // output otherwise; only the non-partial event closes the call.
      const isPartial = Boolean((evt as { partial?: boolean }).partial)
      const output = {
        ok: evt.ok,
        preview: (evt as { preview?: string }).preview,
        resultCount: (evt as { resultCount?: number }).resultCount,
        sources: (evt as { sources?: Array<{ title?: string; url?: string }> }).sources,
      }
      return {
        ...state,
        steps: outputSteps.map(s => {
          if (s.id !== outputStepId && s.activeStepId !== outputStepId) return s
          const calls = [...s.toolCalls]
          // Attach the output to the most recent unattached call for this tool.
          let attached = false
          for (let i = calls.length - 1; i >= 0; i--) {
            if (calls[i].tool === evt.tool && (!calls[i].output || isPartial) &&
                (!s.activeStepId || (calls[i].stepId || s.id) === outputStepId)) {
              if (!isPartial) calls[i] = { ...calls[i], output }
              attached = true
              break
            }
          }
          if (!attached && !isPartial) calls.push({ tool: evt.tool, output, ...(s.activeStepId ? { stepId: outputStepId } : {}) })
          return { ...s, toolCalls: calls }
        }),
      }
    }
    case "step_done":
    case "step.finished":
      return {
        ...state,
        steps: state.steps.map(s =>
          (s.activeStepId || s.id) === evt.id ? { ...s, status: (evt as { ok?: boolean }).ok === false ? "error" : "done" } : s
        ),
      }
    case "file_artifact": {
      const artifacts = [...state.artifacts]
      const incomingId = String(evt.artifact.id || "").trim()
      const incomingSourceFileId = String(evt.artifact.sourceFileId || "").trim()
      const filename = String(evt.artifact.filename || "").trim().toLowerCase()
      const format = String(evt.artifact.format || evt.artifact.mime || "").trim().toLowerCase()
      let existingIndex = incomingId
        ? artifacts.findIndex(artifact => String(artifact.id || "").trim() === incomingId)
        : -1

      // A source-preserving batch can legitimately produce the same output
      // filename for multiple input documents. Keep those cards only when
      // both artifacts identify different source files. Generations without
      // source provenance (for example repeated create_document revisions),
      // or a new revision of the same source file, replace the prior card.
      if (existingIndex < 0 && incomingSourceFileId) {
        existingIndex = artifacts.findIndex(artifact => (
          String(artifact.sourceFileId || "").trim() === incomingSourceFileId
        ))
      }
      if (existingIndex < 0 && filename) {
        existingIndex = artifacts.findIndex(artifact => {
          const samePresentation = (
            String(artifact.filename || "").trim().toLowerCase() === filename
            && String(artifact.format || artifact.mime || "").trim().toLowerCase() === format
          )
          if (!samePresentation) return false
          const existingSourceFileId = String(artifact.sourceFileId || "").trim()
          return !incomingSourceFileId || !existingSourceFileId
        })
      }

      if (existingIndex >= 0) artifacts.splice(existingIndex, 1, evt.artifact)
      else artifacts.push(evt.artifact)

      return { ...state, artifacts }
    }
    case "final_text":
      return { ...state, finalText: evt.markdown }
    case "wait":
      return { ...state, wait: evt.wait }
    case "done":
    case "run.succeeded":
      return withTaskOutcome({ ...state, done: true, stoppedReason: evt.stoppedReason, currentActivity: null })
    case "error":
    case "run.failed":
      return { ...state, done: true, error: (evt as { message?: string }).message || "run_failed", currentActivity: null }
    default:
      return state
  }
}

export const initialAgentState: AgentTaskState = {
  steps: [],
  artifacts: [],
  approvals: [],
  checkpoints: [],
  qualityGates: [],
  repairs: [],
  documentAnalysisIds: [],
  evidenceRefs: [],
  finalText: "",
  done: false,
}

export interface RunStreamCallbacks {
  onEvent?: (evt: AgentTaskEvent) => void
  onStateChange?: (state: AgentTaskState) => void
  onFinal?: (state: AgentTaskState) => void
  onError?: (err: Error) => void
}

export async function runStream(args: AgentTaskRunArgs, cbs: RunStreamCallbacks = {}): Promise<AgentTaskState> {
  let state: AgentTaskState = { ...initialAgentState, steps: [], artifacts: [], approvals: [], checkpoints: [], qualityGates: [], repairs: [] }
  try {
    for await (const evt of runIterator(args)) {
      cbs.onEvent?.(evt)
      state = reduceEvent(state, evt)
      cbs.onStateChange?.(state)
    }
    // Stop cancels the SSE reader; that looks like a clean close, not a
    // throw. Do not resume or report stream_closed_without_done.
    if (args.signal?.aborted) {
      state = { ...state, done: true, error: state.error || "aborted" }
      cbs.onFinal?.(state)
      return state
    }
    // The SSE socket closed cleanly. Two failure shapes still need
    // to surface to the user instead of leaving the message bubble
    // empty:
    //   1. Stream emitted no terminal `done`/`error` event.
    //   2. Stream emitted `done` but never produced text or files
    //      (the worker decided it was finalized but had nothing to
    //      hand back — the contract-resolver outage hit this path).
    if (!state.done) {
      state = { ...state, done: true, error: state.error || "stream_closed_without_done" }
    }
    if (!state.error && !state.finalText.trim() && state.artifacts.length === 0) {
      state = { ...state, error: "empty_response" }
    }
    cbs.onFinal?.(state)
    return state
  } catch (err: any) {
    if (args.signal?.aborted) {
      state = { ...state, done: true, error: "aborted" }
      cbs.onFinal?.(state)
      return state
    }
    const wrapped = err instanceof Error ? err : new Error(String(err?.message || err))
    state = { ...state, done: true, error: (err as any)?.code || wrapped.message || "stream_error" }
    cbs.onError?.(wrapped)
    cbs.onFinal?.(state)
    return state
  }
}

export async function cancelTask(taskId: string): Promise<{ ok: boolean; taskId?: string; status?: string; error?: string }> {
  const resp = await authenticatedFetch(`${API_ROOT}/agent/task/${encodeURIComponent(taskId)}/cancel`, {
    method: "POST", credentials: "include", signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json", ...authHeader() },
  })
  let payload: any = null
  try {
    payload = await resp.json()
  } catch {
    payload = null
  }
  if (!resp.ok || payload?.ok === false || payload?.taskId !== taskId || payload?.status !== "cancelled") {
    return { ok: false, error: payload?.error || "cancel_not_confirmed" }
  }
  return { ok: true, taskId, status: payload.status }
}

export type AgentRetryOption = {
  attemptId: string
  mode: "resume" | "restart"
}

/** This is a new execution. Never replay this POST to discover whether it ran. */
export async function retryTask(
  taskId: string, attemptId: string, chatId: string, permission: import("./chat/composer-session").ComposerPermissionId,
  signal?: AbortSignal,
) {
  if (!chatId.trim() || !attemptId.trim() || attemptId.length > 256) return { ok: false as const }
  const response = await authenticatedFetch(`${API_ROOT}/agent/task/${encodeURIComponent(taskId)}/retry`, {
    method: "POST", credentials: "include", signal,
    headers: { "Content-Type": "application/json", ...authHeader() },
    body: JSON.stringify({
      attemptId, chatId, permission,
      ...(automaticMemoryRestricted(authSessionSignal()) ? { disableMemory: true } : {}),
    }),
  }, { singleDispatch: true })
  const receipt = await response.json().catch(() => null)
  if (!response.ok || receipt?.ok !== true || receipt.taskId !== taskId ||
      receipt.status !== "queued" || typeof receipt.jobId !== "string" || !receipt.jobId.trim() ||
      !Number.isSafeInteger(receipt.after) || receipt.after < 0) {
    return { ok: false as const, statusCode: response.status }
  }
  return { ok: true as const, taskId, jobId: receipt.jobId as string, after: receipt.after as number }
}

export async function resolveApproval(
  taskId: string,
  decision: "approve" | "reject" | "edit",
  payload: Record<string, unknown> = {},
): Promise<{ ok: boolean; taskId?: string; approvalId?: string; decision?: string; error?: string }> {
  const resp = await authenticatedFetch(`${API_ROOT}/agent/task/${encodeURIComponent(taskId)}/approval`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeader() },
    body: JSON.stringify({ decision, payload }),
  })
  let data: any = null
  try { data = await resp.json() } catch { data = null }
  if (!resp.ok) return { ok: false, error: data?.error || `HTTP ${resp.status}` }
  return { ok: true, taskId: data?.taskId, approvalId: data?.approvalId, decision: data?.decision }
}

export async function getTaskEvents(
  taskId: string,
  after = 0,
  options: { signal?: AbortSignal; readOnly?: boolean } = {},
): Promise<{
  ok: boolean
  events: AgentTaskEvent[]
  taskId?: string
  chatId?: string | null
  jobId?: string | null
  retry?: { allowed: boolean; mode?: string | null; attemptId?: string; reason?: string }
  status?: string
  statusCode?: number
  streamState?: AgentTaskState
  error?: string
  lastError?: string
  updatedAt?: string
}> {
  const resp = await authenticatedFetch(`${API_ROOT}/agent/task/${encodeURIComponent(taskId)}/events?after=${encodeURIComponent(String(after))}`, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    headers: { ...authHeader(), ...agentTaskResumeHeaders(after ? String(after) : null) },
    signal: options.signal,
    ...(options.readOnly ? { redirect: "error" as const } : {}),
  }, { singleDispatch: options.readOnly })
  let payload: any = null
  try { payload = await resp.json() } catch { payload = null }
  if (!resp.ok || !payload || payload.ok === false) return { ok: false, events: [], statusCode: resp.status, error: payload?.error || `HTTP ${resp.status}` }
  return {
    ok: true,
    taskId: payload?.taskId,
    chatId: payload?.chatId,
    jobId: payload?.jobId,
    retry: payload?.retry,
    events: Array.isArray(payload?.events) ? payload.events : [],
    status: payload?.status,
    streamState: payload?.streamState,
    lastError: typeof payload?.lastError === "string" ? payload.lastError : undefined,
    updatedAt: typeof payload?.updatedAt === "string" ? payload.updatedAt : undefined,
  }
}

export const agentTaskService = {
  runIterator,
  runStream,
  reduceEvent,
  initialAgentState,
  cancelTask,
  retryTask,
  resolveApproval,
  getTaskEvents,
  isRecoverableAgentTaskStreamDrop,
  isInFlightAgentTaskStatus,
  isFreshAgentTaskSnapshot,
  resolveRecoveredTerminalError,
}
