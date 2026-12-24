// Frontend API client for backend integration
import { readGenerateReplay, replayPosition, type GenerateReplay } from "./generate-replay"
import { fetchResumeHeaders, streamSseJson, freshGenerateHeaders, clampDeepSeekModel } from "./sse-client"
import {
  GENERATE_STREAM_CONNECT_MS,
  GENERATE_STREAM_IDLE_MS,
  createGenerateStreamStallError,
  isGenerateStreamStall,
  readWithIdle,
  withTimeout,
} from "./sse-idle"
import { sanitizeFetchHeaders } from "./fetch-sanitize"
import { emitComputerNavigate } from "./computer-navigate"
import { publicLink } from "./chat/browser-reader"
import { automaticMemoryRestricted } from "./chat/automatic-memory"
import {
  authenticatedFetch,
  blockAuthRefresh,
  COOKIE_SESSION_NOTICE,
  clearAuthRefreshBlock,
  authSessionSignal,
  captureAuthSession,
  invalidateAuthSession,
  isAuthSessionCurrent,
  isCsrfInvalid,
  type AuthSessionSnapshot,
  prepareAuthenticatedRequest,
} from "./authenticated-fetch"
import { reportClientLog, type ClientTurnReason } from "./client-logs"
import type {
  AdminTurnFailureList,
  AdminTurnFailureRecent,
  AdminTurnFailureStats,
} from "./admin/turn-failures-types"
import type {
  AdminSystemIssueList,
  AdminSystemIssueRecent,
  AdminSystemIssueStats,
  SystemIssueDetail,
  SystemIssueItem,
  SystemIssueStatus,
} from "./admin/system-issues-types"
import { safeUUID } from "./safe-uuid"
import { streamDocument } from "./document-stream"
import { streamDocumentEdit, type DocumentEditStreamEvent, type PendingDocumentEdit } from "./document-edit-stream"
export type { DocumentEditStreamEvent } from "./document-edit-stream"
import { pinGenerateRequest } from "./chat/catalog-model"
import { findPendingTurnMatch } from "./pending-messages"
import { confirmedTurnPair } from "./chat/turn-review"
import {
  decideEmptyGenerateStreamAction,
  isSseKeepaliveComment,
  shouldRecoverOnKeepalive,
} from "./generate-stream-complete"
import { consumeLoginHandoffSse } from "./computer-login-handoff"
import { parseGithubConnectionPayload, type GithubConnectionPayload } from "./chat/github-connect-handoff"
import { parseCodingWorkspacePayload, type CodingWorkspacePayload } from "./chat/coding-workspace-event"
import { parseCodingPreviewPayload, type CodingPreviewPayload } from "./chat/coding-preview-event"
import {
  attachGenerateHttpError,
  CONNECTION_UNAVAILABLE_MESSAGE,
  PROVIDER_UNAVAILABLE_MESSAGE,
  shouldRetryGenerateHttp,
} from "./generate-stream-errors"
import {
  GENERATE_ERROR_COPY,
  GENERATE_FOLLOWER_CONNECT_MS,
  GENERATE_TOTAL_CONNECT_BUDGET_MS,
  MAX_RATE_LIMITED_RETRIES,
  RESTARTING_ACTIVITY,
  RESTART_MAX_WAIT_MS,
  RESTART_POLL_INTERVAL_MS,
  RETRY_AFTER_CAP_MS,
  TURN_IN_PROGRESS_ACTIVITY,
  TURN_IN_PROGRESS_MAX_WAIT_MS,
  classifyGenerateFailure,
  computeRetryDelayMs,
  createKeyedSingleFlight,
  describeGenerateFailure,
  isHumanErrorCopy,
  isRetryableGenerateKind,
  parseRetryAfterMs,
  type GenerateFailureDecision,
  type GenerateFailureKind,
} from "./generate-retry-policy"
export type MemoryConsolidationReport = {
  id: string
  at: string
  before: number
  after: number
  merged: Array<{ from: Array<{ id: string; text: string }>; to: { text: string; topic: string } }>
  refiled: Array<{ id: string; text: string; from: string; to: string }>
  rewritten: Array<{ id: string; from: string; to: string; topic: string }>
  dropped: Array<{ id: string; text: string; topic: string }>
  kept: number
  notes: string
  reverted: boolean
  revertedAt?: string
  snapshotSize: number
  canRevert?: boolean
  partial?: boolean
  failedBatches?: number
}

export { getNormalizedApiBaseUrl, getSameOriginApiBaseUrl } from "./api-base-url"
import { getNormalizedApiBaseUrl } from "./api-base-url"
// Codegen'd from backend/src/schemas/* — DO NOT edit by hand. Regenerate
// with `node backend/scripts/generate-api-types.js` whenever schemas change.
import type {
  CreateChatRequest,
  LoginRequest,
  RegisterRequest,
  CreatePaymentRequest,
} from "./api-types"
// Re-export response types so app code can reference them without depending
// on the codegen path directly.
export type {
  AuthResponse,
  ChatResponse,
  FileUploadResponse,
  PaymentResponse,
  MessageResponse,
  FileMetadata,
} from "./api-types"

import type {
  AuthResponse,
  ChatResponse,
  FileUploadResponse,
  MessageResponse,
  FileMetadata,
  AuthUser,
} from "./api-types"
import type { ChunkedUploadProgressCallback, ResumableTiming } from "./composer/resumable-upload"

// Wrapper response shapes — the codegen models only the inner record,
// but routes return wrappers. Defined here (cycle 42) so the most-called
// methods can stop returning `any`. Each wrapper allows passthrough
// fields via `[key: string]: unknown` so callers reading optional
// extras still compile.
export type ChatEnvelope = { chat: ChatResponse; [key: string]: unknown }
export type ChatsEnvelope = {
  chats: ChatResponse[]
  total?: number
  page?: number
  limit?: number
  [key: string]: unknown
}
export type CurrentUserEnvelope = { user: AuthUser; [key: string]: unknown }
export type FileEnvelope = { file: FileMetadata; [key: string]: unknown }
export type AddMessageEnvelope = {
  message?: MessageResponse
  chat?: ChatResponse
  [key: string]: unknown
}
export type ShareEnvelope = {
  shareableLink?: string
  shareId?: string
  url?: string
  [key: string]: unknown
}
export type SuccessEnvelope = {
  success?: boolean
  message?: string
  [key: string]: unknown
}
export type ChatRunSummary = {
  runId: string
  chatId: string
  status: "pending" | "running" | "completed" | "failed" | "cancelled" | string
  model: string
  provider: string | null
  messageId: string | null
  startedAt: string | null
  lastChunkAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  cancelReason: string | null
  attempt: number
  snippet: string
}
export type AgentTaskPointer = {
  taskId: string
  chatId?: string | null
  status: "queued" | "running" | "completed" | "cancelled" | "error" | string
  displayGoal?: string | null
  updatedAt?: string | null
}
export type PendingDocumentEditSnapshot = {
  userMessageId: string
  assistantMessageId: string
  streamId: string
  idempotencyKey: string
  startedAt: number
  budgetMs: number
  elapsedMs: number
  stopping: boolean
  trace?: {
    activityTrace?: Array<Record<string, unknown>>
    omitted?: number
    durationMs?: number
    terminal?: string
  } | null
}
export type ChatPendingStreamEnvelope = {
  ok: boolean
  pending: Record<string, unknown> | null
  documentEdit?: PendingDocumentEditSnapshot | PendingDocumentEdit | null
  activeTasks: AgentTaskPointer[]
  latestTask: AgentTaskPointer | null
}

const RECOVERABLE_AGENT_TASK_STATUSES = new Set([
  "queued",
  "running",
  "planning",
  "executing",
  "verifying",
  "shipping",
])

export const MAX_AGENT_TASK_RECOVERY_FAILURES = 8

export function isTerminalAgentTaskRecoveryHttpStatus(statusCode: unknown): boolean {
  return [401, 403, 404, 410].includes(Number(statusCode))
}

export function shouldDetachAgentTaskRecovery(failedPolls: number): boolean {
  return Number.isFinite(failedPolls) && failedPolls >= MAX_AGENT_TASK_RECOVERY_FAILURES
}

/** OLA200_WAVE_G FE-089 — stop ChatPendingStream recovery after 8 failures. */
export function shouldStopPendingStreamRecovery(failedPolls: number): boolean {
  return shouldDetachAgentTaskRecovery(failedPolls)
}


/**
 * Selects the durable task that /chat should reconnect. `latestTask` alone is
 * intentionally insufficient because every historic agent chat has one; a
 * terminal latest task is relevant only while the persisted bubble is still
 * incomplete (the reload-vs-completion race).
 */
export function resolveChatAgentTaskForRecovery(
  envelope: ChatPendingStreamEnvelope,
  localTaskId: string | null,
  hasIncompleteBubble: boolean,
  excludedTaskIds: ReadonlySet<string> = new Set(),
): AgentTaskPointer | null {
  const normalizedLocalTaskId = String(localTaskId || "").trim()
  const activeTasks = (Array.isArray(envelope?.activeTasks) ? envelope.activeTasks : [])
    .filter(task => (
      task?.taskId
      && !excludedTaskIds.has(task.taskId)
      && RECOVERABLE_AGENT_TASK_STATUSES.has(String(task.status || "").toLowerCase())
    ))
  const matchingActiveTask = normalizedLocalTaskId
    ? activeTasks.find(task => task.taskId === normalizedLocalTaskId)
    : null
  if (matchingActiveTask) return matchingActiveTask

  const activeTask = activeTasks[0]
  if (activeTask) return activeTask
  if (!hasIncompleteBubble) return null

  if (normalizedLocalTaskId && !excludedTaskIds.has(normalizedLocalTaskId)) {
    if (envelope?.latestTask?.taskId === normalizedLocalTaskId) return envelope.latestTask
    return { taskId: normalizedLocalTaskId, status: "running" }
  }
  return envelope?.latestTask?.taskId && !excludedTaskIds.has(envelope.latestTask.taskId)
    ? envelope.latestTask
    : null
}
export type ImpersonateEnvelope = {
  token?: string
  user?: AuthUser
  impersonating?: boolean
  [key: string]: unknown
}

const API_BASE_URL = getNormalizedApiBaseUrl()

function sanitizeStreamError(raw: string): string {
  if (/does not support image/i.test(raw)) {
    return "El modelo seleccionado no admite imágenes. Intenta con un modelo compatible con visión o adjunta documentos en lugar de imágenes."
  }
  if (/cannot read.*image/i.test(raw)) {
    return "No se pudieron procesar las imágenes adjuntas con este modelo. Intenta con un modelo compatible con visión."
  }
  if (/image input/i.test(raw)) {
    return "El modelo no soporta entrada de imagen. Intenta con un modelo compatible con visión o adjunta documentos en lugar de imágenes."
  }
  if (/content.*policy|safety/i.test(raw)) {
    return "La solicitud no pudo ser procesada debido a las políticas de contenido."
  }
  if (/unknown parameter/i.test(raw)) {
    return PROVIDER_UNAVAILABLE_MESSAGE
  }
  if (/provider_unavailable|PROVIDER_CONNECTION_UNAVAILABLE/i.test(raw)) {
    if (/no cambié a otro modelo|reconecta el proveedor/i.test(raw)) return raw
    return PROVIDER_UNAVAILABLE_MESSAGE
  }
  if (/^connection_unavailable$/i.test(raw.trim()) || /connection_unavailable/i.test(raw)) {
    if (/no cambié a otro modelo|reconecta el proveedor|\/conexiones/i.test(raw)) return raw
    return CONNECTION_UNAVAILABLE_MESSAGE
  }
  return raw
}

/** One Agent Skill as listed by GET /api/skills (bodies load server-side). */
export type ChatSkillSummary = { name: string; title: string; description: string; source: 'builtin' | 'biblioteca' | 'catalog'; category?: string }

/** A row of Ajustes → Skills «Tuyos». */
export type SkillLibraryItem = ChatSkillSummary & {
  author: string
  enabled: boolean
  updatedAt: string | null
  editable: boolean
  removable: boolean
}

/** A card of Ajustes → Skills «Descubrir». */
export type SkillCatalogItem = {
  name: string
  title: string
  description: string
  category: string
  added: string | null
  featured: boolean
  author: string
  installed: boolean
  personalised?: boolean
}

export type SkillsDiscoverResponse = {
  ok: boolean
  featured: SkillCatalogItem | null
  forYou: SkillCatalogItem[]
  latest: SkillCatalogItem[]
  categories: { name: string; count: number }[]
  items: SkillCatalogItem[]
  total: number
  memoryUsed: boolean
}

export type SkillDetail = ChatSkillSummary & { body: string; enabled?: boolean }

/**
 * What a message wants with a picture: a new one, a change of the one in view,
 * both a picture and words, words about it, or nothing to do with it.
 */
export type PictureIntent = "draw" | "edit" | "both" | "about" | "words"
export type PictureVerdict = { kind: PictureIntent; pictureId?: string | null }

export type GenerateStreamRequest = { provider: string; model: string; prompt: string; chatId?: string; files?: string[], streamId: string, regenerate?: boolean, regenerationAttempt?: number, codingWorkspace?: boolean, workspaceMode?: "chat" | "coding", disableAgentic?: boolean, disableWebSearch?: boolean, codeReviewProjectId?: string, readingExcerpts?: true, enableWebGrounding?: boolean, webGroundingQuery?: string, webSearchMode?: string, reasoningEffort?: string, permission?: string, idempotencyKey?: string, mentionedApps?: string[], pinnedAppIds?: string[]; imageModel?: string; imageProvider?: string; imageQuality?: string; pictureIntent?: string; skills?: string[]; timeZone?: string }

/**
 * The browser's IANA time zone, or undefined when Intl cannot tell (some
 * webviews). Sent with every chat turn so server-side scheduling («mañana a
 * las 9», automations) resolves in the user's local time.
 */
export function resolveClientTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof tz === 'string' && tz.length > 0 && tz.length <= 64 ? tz : undefined
  } catch {
    return undefined
  }
}

/** Error delivered to generate callers: always carries its policy kind. */
export type GenerateStreamError = Error & {
  kind: GenerateFailureKind
  retryable: boolean
  retryAfterMs: number | null
  status?: number
  code?: string
  errorData?: unknown
  /**
   * The client already painted part of the answer before giving up. Such a
   * failure is delivered as non-retryable: an automatic replay would reset
   * the partial answer the user is reading.
   */
  contentDelivered?: boolean
  /** The server may already have performed an action, even without a text token. */
  agentActivity?: boolean
}

function decorateGenerateError(error: Error, decision: GenerateFailureDecision): GenerateStreamError {
  const target = error as GenerateStreamError
  target.kind = decision.kind
  target.retryable = decision.retryable
  target.retryAfterMs = decision.retryAfterMs
  if (decision.code && !target.code) target.code = decision.code
  if (decision.status && !target.status) target.status = decision.status
  return target
}

/** A failure of our own making (empty stream, cut stream…) with its kind. */
function generateError(kind: GenerateFailureKind, message?: string): GenerateStreamError {
  const userMessage = message || GENERATE_ERROR_COPY[kind]
  return decorateGenerateError(new Error(userMessage), {
    kind,
    retryable: isRetryableGenerateKind(kind),
    showUpgrade: kind === 'quota',
    retryAfterMs: null,
    userMessage,
    code: null,
    status: null,
  })
}

/**
 * Give any thrown value its policy kind; a message that is not copy for a
 * person (raw code, «HTTP 502», English transport text…) becomes Spanish.
 */
function withGenerateFailure(error: unknown): GenerateStreamError {
  const base = error instanceof Error ? error : new Error(String((error as any)?.message || error || ''))
  if (typeof (base as any).kind === 'string') return base as GenerateStreamError
  const decision = describeGenerateFailure(error)
  if (!isHumanErrorCopy(base.message)) base.message = decision.userMessage
  return decorateGenerateError(base, decision)
}

function memoryCondition(revision?: string, owner?: string): HeadersInit | undefined {
  if (revision === undefined && owner === undefined) return undefined
  const headers: Record<string, string> = {}
  if (revision !== undefined) {
    if (!/^[a-f0-9]{32}$/.test(revision)) throw new Error("invalid_memory_revision")
    headers["If-Match"] = `"memory-${revision}"`
  }
  if (owner !== undefined) {
    if (typeof owner !== "string" || !owner.trim() || owner.length > 256) throw new Error("invalid_memory_owner")
    headers["X-Memory-Account"] = encodeURIComponent(owner)
  }
  return headers
}

/**
 * Error for a failed request(): a human server `message` (Spanish copy) wins
 * over the `error` field, which is usually a machine code; the code itself is
 * always kept on `error.code`.
 */
function requestError(status: number, errorData: any): Error {
  const data = errorData && typeof errorData === 'object' ? errorData : {}
  const humanMessage = isHumanErrorCopy(data.message) ? String(data.message).trim() : ''
  const fallback = typeof data.error === 'string' && data.error.trim() ? data.error.trim() : ''
  const error = new Error(humanMessage || fallback || `HTTP ${status}`);
  (error as any).status = status;
  (error as any).statusCode = status;
  (error as any).errorData = errorData;
  const code = typeof data.code === 'string' && data.code.trim()
    ? data.code.trim()
    : fallback;
  if (code) (error as any).code = code;
  return error
}

/** Timer that ends early (without throwing) when the caller aborts. */
function waitMs(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted || !(ms > 0)) {
      resolve()
      return
    }
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** Resolves when `promise` settles (either way) or the caller aborts. */
function settledOrAborted(promise: Promise<unknown>, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const done = () => {
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
    promise.then(done, done)
  })
}

// The caller may supply the same turn key in unrelated chats. Never put
// account tokens in the map key. Token rotation preserves the session epoch.
function generateFlightKey(turnKey: string, chatId?: string | null): string {
  return JSON.stringify([captureAuthSession().epoch, chatId || null, turnKey])
}

// One network loop per generate turn key in this tab: a second caller with
// the same idempotency key waits for the first to settle, so the browser
// never has two POSTs for one turn in flight at once.
const generateTurnFlights = createKeyedSingleFlight<void>()
// Only retain a marker on the flight, never the other caller's content.
const agentFlights = new WeakSet<Promise<void>>()
const pendingResumeFlights = new WeakSet<Promise<void>>()

// The server authenticates the opaque stream id against user and chat.
// A replay may advance the position, never switch streams.
function generateCursorOwner(cursor?: string | null): string | null {
  return cursor?.match(/^([^:\s]+):\d+$/)?.[1] ?? null
}

function getResponseHeader(response: Response | { headers?: { get?: (name: string) => string | null } }, name: string): string | null {
  try {
    const get = response?.headers?.get
    return typeof get === "function" ? get.call(response.headers, name) : null
  } catch {
    return null
  }
}

// When the user's paid balance is exhausted, the backend silently serves the
// turn with the free fallback model (Cerebras Llama 3.1) and signals it via
// the `x-sira-fallback: free-ia` response header (see chargeCredits middleware
// + CLAUDE.md "FlashGPT"). The UI used to read NONE of this, so users couldn't
// tell they'd dropped to free-tier quality. Surface it once per response as a
// non-blocking toast. Lazy-imports sonner so this stays out of the SSR bundle
// and never throws if the toast lib is unavailable.
function notifyFreeIaFallback(response: Response | { headers?: { get?: (name: string) => string | null } }): void {
  try {
    if (typeof window === "undefined") return
    if (getResponseHeader(response, "x-sira-fallback") !== "free-ia") return
    const feature = getResponseHeader(response, "x-sira-fallback-feature")
    const detail = feature
      ? `Sin créditos para ${feature}: respondimos con el modelo gratuito ⚡ FlashGPT.`
      : "Sin créditos suficientes: respondimos con el modelo gratuito ⚡ FlashGPT."
    import("sonner")
      .then(({ toast }) => toast.info(detail, { duration: 6000 }))
      .catch(() => { /* toast lib unavailable — silent, header already logged server-side */ })
  } catch {
    /* never let a UX hint break the stream */
  }
}

/** Login/register must not send a stale Bearer token or treat 401 as "refresh session". */
function isCredentialHandshake(endpoint: string, method: string): boolean {
  if (method !== "POST") return false
  const pathOnly = (endpoint.split("?")[0] || "").replace(/\/$/, "")
  return pathOnly === "/auth/login" || pathOnly === "/auth/register"
}

function normalizedEndpointPath(endpoint: string): string {
  const raw = String(endpoint || "").trim()
  let pathOnly = raw
  try {
    pathOnly = new URL(raw, "https://siragpt.local").pathname
  } catch {
    pathOnly = raw.split("?")[0] || raw
  }
  if (pathOnly.startsWith("/api/")) pathOnly = pathOnly.slice(4)
  return pathOnly.replace(/\/$/, "") || "/"
}

// «Not configured» / «feature disabled» answers (no ElevenLabs key, Stripe
// billing off…) are a configuration state, not a failure the user hit. Mirror
// of backend/src/services/observability/config-state.js.
const CONFIG_STATE_RE = /not[\s_-]?configured|no\s+est[aá]\s+configurad[oa]|sin\s+configurar|feature[\s_-]?(?:is[\s_-]?)?disabled|feature[\s_-]?not[\s_-]?enabled|service[\s_-]?disabled|provider_not_configured/i

export function isConfigStateFailure(args: {
  status?: number | null
  message?: string
  extra?: Record<string, unknown> | null
}): boolean {
  if (!(Number(args.status) >= 400)) return false
  return CONFIG_STATE_RE.test(`${args.message || ""} ${JSON.stringify(args.extra || {})}`)
}

/**
 * A 400 `validation_failed` (or «User already exists») is the user's own input
 * on a form, answered with field details the page renders inline. Reporting it
 * filed every typo as «frontend_error_boundary:/auth/register» in Admin →
 * Logs (prod 2026-09-27) and hid real failures behind it.
 */
function isUserInputValidationFailure(args: {
  status?: number | null
  extra?: Record<string, unknown>
}): boolean {
  if (Number(args.status) !== 400) return false
  const code = String(args.extra?.code || "").toLowerCase()
  return code === "validation_failed" || code.startsWith("auth.") || code === "user already exists"
}

function isExpectedAuthApiFailure(args: {
  endpoint: string
  method: string
  status?: number | null
  message?: string
  extra?: Record<string, unknown>
}): boolean {
  const status = Number(args.status)
  if (status !== 401 && status !== 403) return false

  const pathOnly = normalizedEndpointPath(args.endpoint)
  const text = `${args.message || ""} ${JSON.stringify(args.extra || {})}`.toLowerCase()

  if (status === 401 && pathOnly === "/auth/me") return true

  if (
    status === 401 &&
    isCredentialHandshake(args.endpoint, args.method) &&
    /invalid credentials|invalid_credentials/.test(text)
  ) {
    return true
  }

  if (
    /invalid or expired token|jwt expired|token expired|\binvalid token\b|missing token|access token required|unauthorized|not authenticated|authentication required|session revoked|re-?authentication required/.test(text)
  ) {
    return true
  }

  return false
}

// A benign 404 on GET /chats/<id> (chat deleted, or a stale id restored from
// localStorage) is expected — don't report it as an api error. Kept narrow:
// GET only, 404 only, EXACT /chats/<id> (never nested routes like
// /chats/:id/messages), so genuine failures still surface.
function isExpectedMissingChat(args: {
  endpoint: string
  method: string
  status?: number | null
}): boolean {
  if (Number(args.status) !== 404) return false
  if (String(args.method || "GET").toUpperCase() !== "GET") return false
  return /^\/chats\/[^/]+$/.test(normalizedEndpointPath(args.endpoint))
}

export type WebSource = {
  readerIndex?: number
  urlWithheld?: boolean
  contextIncluded?: boolean
  truncated?: boolean
  title: string
  url: string
  snippet?: string
  domain?: string
  confidence?: string
}

export type WebSourcesPayload = {
  readerCoverage?: import("./chat/reader-sources").ReaderCoverage
  provider?: string
  query?: string
  elapsedMs?: number
  sources: WebSource[]
}

export type ResearchCollectionRecord = {
  id: string
  name: string
  description?: string | null
  folder?: string | null
  tags: string[]
  createdAt: string
  updatedAt: string
  _count?: { items: number; comments?: number }
  scope?: 'personal' | 'organization'
  organizationId?: string | null
  accessLevel?: 'VIEW' | 'EDIT'
  canEdit?: boolean
  isOwner?: boolean
  user?: { id: string; name: string; avatar?: string | null } | null
}

export type ResearchReferenceRecord = {
  id: string
  title: string
  doi?: string | null
  authors?: Array<{ name?: string; orcid?: string | null } | string> | null
  year?: number | null
  venue?: string | null
  abstract?: string | null
  url?: string | null
  pdfUrl?: string | null
  source?: string | null
  sources: string[]
  tags: string[]
  note?: string | null
  citationCount?: number | null
  openAccess?: boolean | null
  publicationStage?: string | null
  peerReviewStatus?: string | null
  studyType?: string | null
  integrityStatus?: string | null
  collectionItems?: Array<{ collectionId: string }>
  updatedAt: string
  isOwned?: boolean
}

export type ResearchLibraryEnvelope = {
  references: ResearchReferenceRecord[]
  collections: ResearchCollectionRecord[]
  pendingConflicts: number
  page: number
  limit: number
  total: number
  totalPages: number
  scope?: 'personal' | 'organization'
  organizationId?: string | null
  role?: OrganizationRole | null
}

export type ResearchCollectionCommentRecord = {
  id: string
  collectionId: string
  organizationId: string
  body: string
  mentionedUserIds: string[]
  createdAt: string
  updatedAt: string
  author: { id: string; name: string; avatar?: string | null }
}

export type ResearchTemplateRecord = {
  id: string
  organizationId: string
  name: string
  description?: string | null
  query: string
  filters?: Record<string, unknown> | null
  methodology?: Record<string, unknown> | null
  tags: string[]
  isDefault: boolean
  createdAt: string
  updatedAt: string
  createdBy?: { id: string; name: string; avatar?: string | null } | null
  canManage?: boolean
}

export type FileVersionRecord = {
  id: string
  artifactId?: string
  version: number
  filename: string
  summary?: string | null
  validationPassed: boolean
  createdAt: string
  downloadUrl?: string | null
}

export type FileVersionHistory = {
  fileId: string
  latestVersion?: number
  versions: FileVersionRecord[]
  restoreReceipt?: { versionId: string; sourceVersionId: string } | null
}

export type FileRestoreRequest = {
  requestId: string
  expectedVersion: number
}

export type FileRestoreResult = {
  sourceVersion: number
  version: FileVersionRecord
  reused?: boolean
}

export type ResearchSavedSearchRecord = {
  id: string
  name: string
  query: string
  kind: 'scientific' | 'general'
  filters?: Record<string, unknown> | null
  schedule: 'manual' | 'daily' | 'weekly'
  active: boolean
  notifyInApp: boolean
  lastRunAt?: string | null
  nextRunAt?: string | null
  lastResultCount: number
  lastNewCount: number
  lastError?: string | null
  createdAt: string
  updatedAt: string
}

export type MemoryItem = {
  id?: string
  fact: string
  category?: string
  tier?: string
  polarity?: string
  confidence?: number | null
  relevance?: number | null
  matchedTopics?: string[]
  semantic?: number | null
  why?: string
  ageMs?: number | null
  strength?: number | null
  score?: number | null
}

export type MemoryPayload = {
  reason?: string
  confidence?: number | null
  items: MemoryItem[]
}

// ── Agent harness (Phase 1) typed SSE events ───────────────────────────────
// Every frame carries a globally monotonic `seq` plus a `blockIndex` (one
// block per tool call), so the store renders deterministically regardless of
// frame interleaving or stream reconnects.
export type AgentToolCallStartEvent = {
  type: 'tool_call_start'
  seq: number
  blockIndex: number
  id: string
  name: string
  humanDescription?: string
  args?: string
  permissionTier?: 'auto' | 'confirm'
}
export type AgentToolExecutingEvent = {
  type: 'tool_executing'
  seq: number
  blockIndex: number
  id: string
  name?: string
}
export type AgentToolResultEvent = {
  type: 'tool_result'
  seq: number
  blockIndex: number
  id: string
  name?: string
  preview?: string
  isError?: boolean
  durationMs?: number
  status?: string
  /** Búsqueda rápida summary for web_search results (count, latency, sources). */
  search?: AgentSearchSummary
}
export type AgentSearchSummary = {
  count: number
  latencyMs?: number
  provider?: string
  cached?: boolean
  sources: Array<{ title?: string; url: string }>
}
export type AgentPermissionRequestEvent = {
  type: 'permission_request'
  allowChatScope?: boolean
  seq: number
  blockIndex: number
  id: string
  permissionId: string
  name: string
  humanDescription?: string
  args?: string
  expiresInMs?: number
}
export type AgentPermissionResolvedEvent = {
  type: 'permission_resolved'
  permissionId?: string
  seq: number
  blockIndex: number
  id: string
  decision?: string
  scope?: string
  cached?: boolean
}
export type AgentDoneEvent = {
  type: 'agent_done'
  status?: "completed" | "failed" | "interrupted"
  seq: number
  blockIndex?: number
  steps?: number
  toolCalls?: number
  errors?: number
  durationMs?: number
  tokensEstimate?: number
  costUsdEstimate?: number | null
  stoppedReason?: string | null
  interrupted?: boolean
}
export type CoworkRunStartedEvent = {
  type: 'cowork_run_started'
  run: {
    id: string
    workspaceId: string
    status: string
    maxSteps: number
    maxCostUsd?: number | string | null
    checklist?: Array<{ id?: string; text: string; status: string; note?: string | null }>
  }
}
export type CoworkChecklistEvent = {
  type: 'cowork_checklist'
  runId: string
  checklist: Array<{ id?: string; text: string; status: string; note?: string | null }>
}
export type CoworkRunFinishedEvent = {
  type: 'cowork_run_finished'
  run: {
    id: string
    workspaceId: string
    status: string
    currentStep: number
    maxSteps: number
    costUsd?: number | string | null
    tokensEstimate?: number | null
    lastEvent?: string | null
  }
}
export type CoworkModelFallbackEvent = {
  type: 'cowork_model_fallback'
  runId: string
  model: string
  provider: string
  reason: 'cost_budget_guard' | string
}
export type AgentStreamEvent =
  | AgentToolCallStartEvent
  | AgentToolExecutingEvent
  | AgentToolResultEvent
  | AgentPermissionRequestEvent
  | AgentPermissionResolvedEvent
  | AgentDoneEvent
  | CoworkRunStartedEvent
  | CoworkChecklistEvent
  | CoworkModelFallbackEvent
  | CoworkRunFinishedEvent

/** Registered external MCP server (headers never leave the backend). */
export type McpServerInfo = {
  id: string
  name: string
  url: string
  transport: 'streamable-http' | 'sse'
  enabled: boolean
  hasHeaders: boolean
  createdAt?: string
  updatedAt?: string
}

const AGENT_STREAM_EVENT_TYPES = new Set([
  'tool_call_start',
  'tool_executing',
  'tool_result',
  'permission_request',
  'permission_resolved',
  'agent_done',
  'cowork_run_started',
  'cowork_checklist',
  'cowork_model_fallback',
  'cowork_run_finished',
])

/**
 * Canonical token/cost telemetry emitted by an AI stream.
 *
 * Providers and older SiraGPT routes use two wire shapes: flat
 * (`tokensIn`/`tokensOut`) and nested (`tokens: { in, out }`). Consumers
 * should only depend on this normalized shape. Cache cost is deliberately
 * optional: most providers do not expose it and the client must never invent
 * a zero-cost cache hit.
 */
export type AIUsagePayload = {
  tokensIn: number
  tokensOut: number
  model?: string
  contextTokens?: number
  contextWindow?: number
  costTotalUsd?: number
  costInputUsd?: number
  costOutputUsd?: number
  costCacheReadUsd?: number
  costOriginalUsd?: number
  costAppliedUsd?: number
}

type UnknownRecord = Record<string, unknown>

function asUnknownRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null
}

function firstFiniteNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  }
  return undefined
}

/** Normalize both legacy flat and current nested `usage` SSE frames. */
export function normalizeAIUsageFrame(frame: unknown): AIUsagePayload | null {
  const root = asUnknownRecord(frame)
  if (!root || root.type !== 'usage') return null

  const tokens = asUnknownRecord(root.tokens) || {}
  const usage = asUnknownRecord(root.usage) || {}
  const usageTokens = asUnknownRecord(usage.tokens) || {}
  const costs = asUnknownRecord(root.costs) || asUnknownRecord(root.cost) || {}
  const usageCosts = asUnknownRecord(usage.costs) || asUnknownRecord(usage.cost) || {}

  const tokensIn = firstFiniteNumber(
    root.tokensIn,
    root.inputTokens,
    tokens.in,
    tokens.input,
    usage.tokensIn,
    usage.inputTokens,
    usageTokens.in,
    usageTokens.input,
  )
  if (tokensIn === undefined) return null

  const tokensOut = firstFiniteNumber(
    root.tokensOut,
    root.outputTokens,
    tokens.out,
    tokens.output,
    usage.tokensOut,
    usage.outputTokens,
    usageTokens.out,
    usageTokens.output,
  ) ?? 0

  const model = [root.model, usage.model]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
  const contextTokens = firstFiniteNumber(
    root.contextTokens,
    tokens.context,
    usage.contextTokens,
    usageTokens.context,
  )
  const contextWindow = firstFiniteNumber(
    root.contextWindow,
    root.contextLength,
    usage.contextWindow,
    usage.contextLength,
  )
  const costOriginalUsd = firstFiniteNumber(root.costOriginalUsd, usage.costOriginalUsd)
  const costAppliedUsd = firstFiniteNumber(root.costAppliedUsd, usage.costAppliedUsd)
  const costTotalUsd = firstFiniteNumber(
    root.costTotalUsd,
    root.costUSD,
    root.costUsd,
    usage.costTotalUsd,
    usage.costUSD,
    usage.costUsd,
    costs.totalUsd,
    costs.totalUSD,
    usageCosts.totalUsd,
    usageCosts.totalUSD,
    costAppliedUsd,
    costOriginalUsd,
  )
  const costInputUsd = firstFiniteNumber(
    root.costInputUsd,
    root.inputCostUsd,
    usage.costInputUsd,
    usage.inputCostUsd,
    costs.inputUsd,
    costs.inputUSD,
    usageCosts.inputUsd,
    usageCosts.inputUSD,
  )
  const costOutputUsd = firstFiniteNumber(
    root.costOutputUsd,
    root.outputCostUsd,
    usage.costOutputUsd,
    usage.outputCostUsd,
    costs.outputUsd,
    costs.outputUSD,
    usageCosts.outputUsd,
    usageCosts.outputUSD,
  )
  const costCacheReadUsd = firstFiniteNumber(
    root.costCacheReadUsd,
    root.cacheReadCostUsd,
    usage.costCacheReadUsd,
    usage.cacheReadCostUsd,
    costs.cacheReadUsd,
    costs.cacheReadUSD,
    usageCosts.cacheReadUsd,
    usageCosts.cacheReadUSD,
  )

  return {
    tokensIn,
    tokensOut,
    ...(model ? { model: model.trim() } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(costTotalUsd !== undefined ? { costTotalUsd } : {}),
    ...(costInputUsd !== undefined ? { costInputUsd } : {}),
    ...(costOutputUsd !== undefined ? { costOutputUsd } : {}),
    ...(costCacheReadUsd !== undefined ? { costCacheReadUsd } : {}),
    ...(costOriginalUsd !== undefined ? { costOriginalUsd } : {}),
    ...(costAppliedUsd !== undefined ? { costAppliedUsd } : {}),
  }
}

/**
 * What the backend understood from the user's message this turn
 * (services/request-brief `publicRequestBrief`): shown as «Entendí: …» with a
 * one-click correction, and persisted in the assistant metadata.
 */
export type RequestBriefPayload = {
  version: number
  source: string
  action: string
  summary: string
  confidence: number
  trivial: boolean
  plane?: string
  ruleId?: string
  deliverable: { kind: string | null; format: string | null }
  target: { kind: string; name: string | null; format: string | null }
  constraints: Array<{ kind: string; value: string }>
  ambiguity: { score: number; ask: boolean; question?: string; note?: string; options: Array<{ label: string }> }
}

/** A clarifying question the turn ended with, plus its option chips. */
export type ClarifyOptionsPayload = {
  question: string
  options: Array<{ label: string }>
  source?: string
}

export function parseRequestBriefPayload(raw: unknown): RequestBriefPayload | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (typeof record.summary !== 'string' || typeof record.action !== 'string') return null
  const deliverable = (record.deliverable && typeof record.deliverable === 'object' ? record.deliverable : {}) as Record<string, unknown>
  const target = (record.target && typeof record.target === 'object' ? record.target : {}) as Record<string, unknown>
  const ambiguity = (record.ambiguity && typeof record.ambiguity === 'object' ? record.ambiguity : {}) as Record<string, unknown>
  const asOptions = (list: unknown) => (Array.isArray(list)
    ? list.map((o) => (o && typeof o === 'object' && typeof (o as { label?: unknown }).label === 'string' ? { label: (o as { label: string }).label } : null)).filter((o): o is { label: string } => Boolean(o))
    : [])
  return {
    version: typeof record.version === 'number' ? record.version : 1,
    source: typeof record.source === 'string' ? record.source : 'heuristic',
    action: record.action,
    summary: record.summary,
    confidence: typeof record.confidence === 'number' ? record.confidence : 0,
    trivial: record.trivial === true,
    ...(typeof record.plane === 'string' && record.plane.trim() ? { plane: record.plane.trim() } : {}),
    ...(typeof record.ruleId === 'string' && record.ruleId.trim() ? { ruleId: record.ruleId.trim() } : {}),
    deliverable: {
      kind: typeof deliverable.kind === 'string' ? deliverable.kind : null,
      format: typeof deliverable.format === 'string' ? deliverable.format : null,
    },
    target: {
      kind: typeof target.kind === 'string' ? target.kind : 'none',
      name: typeof target.name === 'string' ? target.name : null,
      format: typeof target.format === 'string' ? target.format : null,
    },
    constraints: Array.isArray(record.constraints)
      ? record.constraints
        .map((c) => (c && typeof c === 'object' && typeof (c as { value?: unknown }).value === 'string'
          ? { kind: String((c as { kind?: unknown }).kind || 'other'), value: (c as { value: string }).value }
          : null))
        .filter((c): c is { kind: string; value: string } => Boolean(c))
      : [],
    ambiguity: {
      score: typeof ambiguity.score === 'number' ? ambiguity.score : 0,
      ask: ambiguity.ask === true,
      ...(typeof ambiguity.question === 'string' ? { question: ambiguity.question } : {}),
      ...(typeof ambiguity.note === 'string' ? { note: ambiguity.note } : {}),
      options: asOptions(ambiguity.options),
    },
  }
}

export type PersistedTurnRead = {
  attempts?: number
  /** Only a heartbeat races the next live SSE data. Commit a confirmed
   * receipt only if that read wins while this turn is still active. */
  signal?: AbortSignal
  defer?: (commit: () => boolean) => void
}

type AIStreamOptions = {
  /** The composer owns this send. Only its authenticated cursor may reconnect. */
  fromComposerQueue?: boolean
  /** Local-only scope for an authenticated degraded-stream history read. */
  queuedOwnerId?: string
  /** This turn is now resume-only. This is not a completion receipt. */
  onTurnAccepted?: () => void
  /** A history check found the turn even though its HTTP acknowledgement was lost. */
  isTurnAccepted?: () => boolean
  // What the backend understood from this message (request-brief frame).
  onRequestBrief?: (brief: RequestBriefPayload) => void
  // The turn ended with a clarifying question: its option chips.
  onClarifyOptions?: (payload: ClarifyOptionsPayload) => void
  onGithubConnectionRequired?: (payload: GithubConnectionPayload) => void
  onCodingWorkspace?: (payload: CodingWorkspacePayload) => void
  onCodingPreviewReady?: (payload: CodingPreviewPayload) => void
  onReplace?: (content: string) => void
  /** The server sealed the partial response, including a Stop from another tab. */
  onTurnStopped?: () => void
  onSources?: (payload: WebSourcesPayload) => void
  onMemory?: (payload: MemoryPayload) => void
  // Claude-style extended thinking. `onReasoning` receives each
  // chain-of-thought delta while the model is in its thinking phase;
  // `onReasoningDone` fires once with the total thinking duration when the
  // first visible token arrives (or the stream ends thought-only).
  onReasoning?: (delta: string) => void
  onReasoningDone?: (durationMs: number) => void
  // Tool-call deltas surfaced by reasoning models mid-stream: `name` arrives
  // on the first frame for an index, `argsDelta` carries argument fragments.
  onToolCall?: (payload: { index: number; name?: string; argsDelta?: string }) => void
  // Agent harness: typed tool-call / permission / done frames (AgentTrace).
  onAgentEvent?: (event: AgentStreamEvent) => void
  onAgentActivity?: () => void
  onAgentEnd?: () => void
  finish?: () => void
  // Claude-style live activity (tool / thinking beat). One Spanish line.
  onActivity?: (text: string, event?: { type?: string; tool?: string; label?: string }) => void
  // Real token usage (+ optional USD cost) emitted once at stream end, so a
  // caller can show an honest "Agent Usage" figure. costOriginalUsd is the
  // provider list price; costAppliedUsd is after the plan policy (struck-through
  // original → applied when they differ).
  onUsage?: (payload: AIUsagePayload) => void
  // When the model already persisted but this tab painted no tokens
  // ([DONE] / socket close), recover that row immediately. `attempts` caps
  // the chat reads of one check (the in-progress / restart waits use 1).
  tryRecoverPersistedTurn?: (options?: PersistedTurnRead) => Promise<boolean>
}

export type GrokVoiceSessionSnapshot = {
  version: string
  id: string
  chatId: string | null
  mode: 'advanced_voice' | 'dictation' | 'hands_free'
  status: string
  createdAt: string
  updatedAt: string
  expiresAt: string
  lastTurnId: string | null
  turnCount: number
  capabilities: {
    persistentWhileChatting?: boolean
    chatComposerRemainsUsable?: boolean
    supportsDesktopActionPlanning?: boolean
    desktopBridge?: unknown
  }
}

export type GrokVoiceTurn = {
  id: string
  sessionId: string
  source: 'stt' | 'typed' | 'system'
  transcript: string
  route: 'chat_message' | 'desktop_action' | 'empty'
  responseMode: string
  chatDispatch?: {
    enabled: boolean
    text?: string
    chatId?: string | null
    mode?: string
    canUseComposerConcurrently?: boolean
    reason?: string
  }
  desktopAction?: unknown
  createdAt: string
}

export type GrokVoiceAssistantReply = {
  provider: string
  model: string
  configured: boolean
  text: string
  spoken?: boolean
  errorCode?: string
  ttsConfigured?: boolean
  ttsErrorCode?: string
  audio?: {
    provider: string
    voice?: string
    language?: string
    format: string
    mimeType: string
    base64: string
  }
}

export type GrokVoiceTranscriptEnvelope = {
  success: boolean
  provider: string
  model: string
  text: string
}

export type GrokVoiceSessionEnvelope = {
  success: boolean
  session: GrokVoiceSessionSnapshot
}

export type GrokVoiceTurnEnvelope = {
  success: boolean
  session: GrokVoiceSessionSnapshot
  turn: GrokVoiceTurn
  assistant?: GrokVoiceAssistantReply
}

export type OrganizationRole = "VIEWER" | "MEMBER" | "ADMIN" | "OWNER"

export type OrganizationSummary = {
  id: string
  name: string
  slug?: string | null
  billingPlan?: string | null
  ownerId?: string | null
  monthlyQuota?: string | number | null
  usedThisMonth?: string | number | null
  createdAt?: string | null
  role?: OrganizationRole
  joinedAt?: string | null
}

export type MyOrganizationsEnvelope = {
  items: OrganizationSummary[]
}

export type OrganizationMember = {
  id: string
  role: OrganizationRole
  joinedAt: string
  user: { id: string; email: string; name: string; avatar?: string | null } | null
}

export type OrganizationInvitation = {
  id: string
  email: string
  role: Exclude<OrganizationRole, "OWNER">
  token: string
  magicLink: string
  expiresAt: string
}

export type UserNotification = {
  id: string
  type: string
  title: string
  message: string
  severity?: "info" | "warning" | "critical"
  read: boolean
  readAt?: string | null
  createdAt: string
  orgId?: string | null
  metadata?: Record<string, any> | null
}

export type UserNotificationsEnvelope = {
  items: UserNotification[]
  total: number
  unreadCount: number
  nextCursor?: string | null
}

export type OrganizationInvitationAcceptResult = {
  ok: boolean
  needs_verification?: boolean
  expiresAt?: string
  message?: string
  organization?: OrganizationSummary
  role?: OrganizationRole
}

// ── Sira Voz (VoiceStudio) contracts ─────────────────────────────────────
export interface VoiceStudioStatus {
  configured: boolean;
  ok: boolean;
  status: string;
  device?: string | null;
  version?: string | null;
  voices?: number;
  limits?: { cloneSampleMb: number; directMediaMb: number; bookFileMb: number; speechPreviewChars: number; maxVoices: number; maxActiveJobs: number };
  features?: { clone: boolean; dub: boolean; transcribe: boolean; audiobook: boolean; free: boolean; local: boolean };
}

export interface VoiceStudioVoice {
  id: string;
  name: string;
  language: string;
  kind: string;
  createdAt: string;
  previewUrl: string;
}

export interface VoiceStudioTranscription {
  ok: boolean;
  text: string;
  language: string | null;
  duration: number | null;
  segments: Array<{ start: number; end: number; text: string }>;
  srt: string;
  model: string;
}

export interface VoiceStudioJob {
  id: string;
  kind: 'dub' | 'audiobook' | string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | string;
  stage: string | null;
  progress: number;
  title: string | null;
  chatId: string | null;
  input: Record<string, unknown> | null;
  result: {
    kind?: string;
    filename?: string;
    mime?: string;
    sizeBytes?: number;
    downloadUrl?: string;
    summary?: string;
    title?: string;
    chapters?: number;
    segments?: number;
    durationSeconds?: number | null;
    targetLanguage?: string;
    format?: string;
    messageId?: string | null;
  } | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

const AUTH_TOKEN_STORAGE_KEY = 'auth-token';

/**
 * `localStorage` throws (SecurityError) in Safari private mode, in webviews
 * with storage blocked and when the quota is exhausted. The ApiClient is
 * constructed at module load, so an unguarded read used to take the whole
 * app down with it. The in-memory token still serves this tab.
 */
function readStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredAuthToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    else window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    /* storage blocked: the token lives in memory for this tab */
  }
}

// URLSearchParams(record) stringifies even an explicit undefined. Do not
// turn an omitted category or project into a literal server-side filter.
function listQuery(params?: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value != null) query.set(key, String(value))
  }
  return query.toString()
}

class ApiClient {
  private baseURL: string;
  private token: string | null = null;

  // Retry config — transient network blips shouldn't fail the UI.
  // Only retries on network errors / 5xx; 4xx passes through immediately
  // EXCEPT for 429 / 503 which are retryable (Retry-After honored).
  private readonly MAX_RETRIES = 2;
  private readonly BASE_RETRY_DELAY_MS = 500;
  private readonly DEFAULT_TIMEOUT_MS = 30000; // 30s
  // Hard ceiling on any single Retry-After wait. Without this, a
  // server returning Retry-After: 3600 would lock the UI for an hour.
  private readonly RETRY_AFTER_MAX_MS = 30000; // 30s

  // Refresh-token state — when a 401 fires, we attempt /auth/refresh once
  // and queue concurrent requests until it resolves.
  private _refreshing: Promise<boolean> | null = null;
  private _lastRefreshSession: AuthSessionSnapshot | null = null;
  // After a refresh fails, every polling 401 retried it (prod 2026-09-27:
  // «POST /api/auth/refresh → 403» every ~15 s from one Safari tab). One
  // failure closes the session and blocks new attempts for a minute.
  private _refreshBlockedUntil = 0;
  private readonly REFRESH_FAILURE_COOLDOWN_MS = 60_000;

  constructor(baseURL: string) {
    this.baseURL = baseURL;

    // Get token from localStorage on client side (never throws).
    this.token = readStoredAuthToken();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", event => {
        if (event.key === null || event.key === "auth-token" || event.key === COOKIE_SESSION_NOTICE) {
          this.token = readStoredAuthToken();
        }
      });
    }
  }

  private _getAccessTokenSnapshot(): string | null {
    const stored = readStoredAuthToken();
    if (stored) this.token = stored;
    // Preserve token-only/private-mode clients when storage is unavailable
    // or deliberately empty; explicit logout goes through setToken(null).
    return this.token;
  }

  private _reportApiFailure(args: {
    endpoint: string
    method: string
    status?: number | null
    requestId?: string | null
    message?: string
    extra?: Record<string, unknown>
  }): void {
    if (args.endpoint.startsWith("/telemetry")) return
    if (isExpectedAuthApiFailure(args)) return
    if (isUserInputValidationFailure(args)) return
    if (isExpectedMissingChat(args)) return
    // A stable "not configured" answer (Stripe billing off, ElevenLabs without
    // a key…) is an expected config state, whatever the status — never a
    // user-facing error.
    if (isConfigStateFailure(args)) return
    reportClientLog({
      source: "api",
      severity: args.status && args.status >= 500 ? "error" : "warn",
      action: "api_request_failed",
      endpoint: args.endpoint,
      method: args.method,
      status: args.status ?? null,
      requestId: args.requestId || null,
      message: args.message || "API request failed",
      extra: args.extra || null,
    })
  }

  /**
   * Core request method with timeout + retry.
   * Throws on final failure with status, statusCode, and errorData attached.
   *
   * Reliability primitives wired here (phase 8u):
   *
   *   - Auto Idempotency-Key on POST/PUT/PATCH. A v4 UUID is minted
   *     ONCE per logical call and stays stable across retries, so the
   *     backend's idempotency middleware (phase 8n) sees the same key
   *     on the original + every retry and replays the cached 2xx
   *     response instead of re-executing the operation. The key is
   *     skipped on GET/HEAD/OPTIONS (idempotent by HTTP semantics) and
   *     never overwritten if the caller passed one explicitly.
   *
   *   - Retry-After honor on 429 / 503. Previously the 4xx-immediate-
   *     fail block treated 429 as a hard failure; now the wrapper
   *     reads the Retry-After header (delta-seconds OR HTTP-date),
   *     waits, and retries up to MAX_RETRIES. The cap is bounded by
   *     RETRY_AFTER_MAX_MS so a misbehaving server with a 1-hour
   *     Retry-After can't pin the UI for an hour.
   */
  private async request(endpoint: string, options: RequestInit & {
    timeoutMs?: number; maxRetries?: number; suppressFailureLog?: boolean; timeoutThroughJson?: boolean
  } = {}, singleDispatch = false) {
    const { timeoutThroughJson, ...fetchOptions } = options;
    const url = `${this.baseURL}${endpoint}`;
    let requestSession = captureAuthSession();
    let authRefreshAttempted = false;
    const timeoutMs = options.timeoutMs ?? this.DEFAULT_TIMEOUT_MS;
    const callerSignal = options.signal as AbortSignal | undefined;
    const makeAbortError = () => {
      if (typeof DOMException !== 'undefined') return new DOMException('Request aborted', 'AbortError');
      const error = new Error('Request aborted');
      error.name = 'AbortError';
      return error;
    };
    // Per-request retry override. Expensive, non-idempotent generations
    // (image/video) pass 0: an automatic retry of a timed-out generation
    // triples the provider spend and multiplies the user's wait — the
    // caller recovers via chat polling instead.
    const maxRetries = singleDispatch ? 0 : (options.maxRetries ?? this.MAX_RETRIES);

    // Build headers once (they don't change between retries — and
    // Idempotency-Key MUST stay stable across retries for the
    // backend dedup to work).
    const headers = new Headers(sanitizeFetchHeaders(options.headers as any));

    const method = String((options.method || "GET")).toUpperCase()

    const bearerToken = this._getAccessTokenSnapshot()
    if (bearerToken && !isCredentialHandshake(endpoint, method)) {
      headers.set("Authorization", `Bearer ${bearerToken}`)
    }

    // Only set Content-Type for non-FormData requests
    if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    // Idempotency-Key auto-injection. Only for mutating verbs and
    // only when the caller didn't supply one. When the JSON body already
    // carries the application-level key, mirror that exact value into the
    // header; sending an unrelated generated header would make the server
    // correctly reject the request as an ambiguous identity.
    const isMutating = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    if (isMutating && method !== 'DELETE' && !headers.has('Idempotency-Key') && !headers.has('idempotency-key')) {
      let bodyIdempotencyKey = '';
      if (typeof options.body === 'string') {
        try {
          const parsedBody = JSON.parse(options.body);
          let parsedMetadata = parsedBody?.metadata;
          if (typeof parsedMetadata === 'string') {
            try {
              parsedMetadata = JSON.parse(parsedMetadata);
            } catch {
              parsedMetadata = null;
            }
          }
          const rawKey = parsedBody?.idempotencyKey ?? parsedMetadata?.idempotencyKey;
          if (typeof rawKey === 'string' && rawKey.trim()) bodyIdempotencyKey = rawKey.trim();
        } catch { /* non-JSON body: generate a transport key below */ }
      }
      headers.set('Idempotency-Key', bodyIdempotencyKey || safeUUID());
    }

    // Track last error for re-throw on final failure
    let lastError: Error & { status?: number; statusCode?: number; errorData?: any } | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (captureAuthSession().epoch !== requestSession.epoch) throw requestError(401, { error: "session_changed" });
      if (!isCredentialHandshake(endpoint, method)) {
        const currentToken = this._getAccessTokenSnapshot();
        if (currentToken) headers.set("Authorization", `Bearer ${currentToken}`);
        else headers.delete("Authorization");
      }
      if (callerSignal?.aborted) {
        throw makeAbortError();
      }

      // AbortController for timeout
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      const abortFromCaller = () => controller.abort();
      if (callerSignal) {
        callerSignal.addEventListener('abort', abortFromCaller, { once: true });
      }

      try {
        const config: RequestInit = {
          ...fetchOptions,
          // Snapshot headers per attempt. The canonical `headers` object is
          // intentionally mutated after refresh (new Authorization), but each
          // fetch call should see the headers as they were at dispatch time.
          headers: new Headers(headers),
          credentials: 'include',
          signal: controller.signal as AbortSignal,
        };

        const response = await authenticatedFetch(url, config, {
          bearerToken: isCredentialHandshake(endpoint, method)
            ? null
            : this._getAccessTokenSnapshot(),
          // This loop owns the 429/503 (Retry-After) and 5xx backoff policy;
          // the transport's own refetch doubled every attempt against a
          // server that had just asked for relief.
          retryTransient: false,
          // A cancellable reader POST can stall before dispatch. Bind its
          // preparation to this attempt without changing its retry policy.
          ...(singleDispatch || (timeoutThroughJson && callerSignal && method === "POST")
            ? { singleDispatch, csrfSignal: controller.signal } : {}),
          onTokenRefreshed: token => { this.token = token; },
        });

        // A version receipt can stall after headers. Keep the attempt timer
        // active through its JSON body and release it in finally. Other callers
        // retain their headers-only deadline.
        const readJson = () => {
          if (!timeoutThroughJson) clearTimeout(timeoutId);
          return response.json();
        };
        // HTTP-level success (2xx)
        if (response.ok) {
          // Handle 204 No Content
          if (response.status === 204) return null;
          return await readJson();
        }

        // 429 — rate limited / quota exceeded. Honor Retry-After
        // header per RFC 9110 and retry up to MAX_RETRIES. We
        // intentionally branch on 429 BEFORE the generic 4xx block
        // because 429 IS retryable (unlike 400, 403, 404, 409).
        if (response.status === 429 || response.status === 503) {
          if (attempt < maxRetries) {
            clearTimeout(timeoutId);
            const retryAfterMs = this._parseRetryAfter(getResponseHeader(response, 'retry-after'));
            const waitMs = retryAfterMs !== null
              ? Math.min(retryAfterMs, this.RETRY_AFTER_MAX_MS)
              // No header → fall back to exponential backoff so the
              // server still gets relief if its rate limiter forgot
              // to send Retry-After.
              : this.BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
            await new Promise(r => setTimeout(r, waitMs));
            continue;
          }
          // Out of retries — fall through to the 4xx error path so
          // the caller sees the structured response body.
          const errorData = await readJson().catch(() => ({ error: 'Rate limited' }));
          const error = requestError(response.status, errorData);
          if (!options.suppressFailureLog) {
            this._reportApiFailure({
              endpoint,
              method,
              status: response.status,
              requestId: getResponseHeader(response, "X-Request-Id"),
              message: error.message,
              extra: { code: errorData.code || errorData.error || null },
            })
          }
          throw error;
        }

        // 4xx — client error, don't retry (except 401 with refresh)
        if (response.status >= 400 && response.status < 500) {
          // 401 — attempt token refresh once before failing
          if (
            response.status === 401 &&
            !singleDispatch &&
            this.token &&
            !authRefreshAttempted &&
            endpoint !== '/auth/logout' &&
            isAuthSessionCurrent(requestSession) &&
            !isCredentialHandshake(endpoint, method)
          ) {
            authRefreshAttempted = true;
            const refreshed = await this._tryRefresh();
            if (refreshed && this._lastRefreshSession
              && requestSession.epoch === this._lastRefreshSession.epoch
              && isAuthSessionCurrent(this._lastRefreshSession)) {
              requestSession = this._lastRefreshSession;
              // Update Authorization header with new token
              headers.set('Authorization', `Bearer ${this.token}`);
              clearTimeout(timeoutId);
              // Reset attempt counter so this doesn't consume a retry slot
              attempt = -1;
              continue;
            }
          }

          const errorData = await readJson().catch(() => ({ error: 'Request failed' }));
          const error = requestError(response.status, errorData);
          if (!options.suppressFailureLog) {
            this._reportApiFailure({
              endpoint,
              method,
              status: response.status,
              requestId: getResponseHeader(response, "X-Request-Id"),
              message: error.message,
              extra: { code: errorData.code || errorData.error || null },
            })
          }
          throw error;
        }

        // 5xx — server error, retry with backoff
        lastError = new Error(`HTTP ${response.status}`);
        (lastError as any).status = response.status;
        (lastError as any).statusCode = response.status;

        // If it's the last attempt, try to parse the body for better error
        if (attempt === maxRetries) {
          const errorData = await readJson().catch(() => ({ error: 'Server error' }));
          lastError!.message = errorData.error || lastError!.message;
          (lastError as any).errorData = errorData;
        }
      } catch (error: any) {
        clearTimeout(timeoutId);

        // AbortError (timeout) — retry
        if (error.name === 'AbortError') {
          if (callerSignal?.aborted) {
            throw makeAbortError();
          }
          lastError = new Error(`Request timed out after ${timeoutMs}ms`);
          (lastError as any).status = 408;
          (lastError as any).statusCode = 408;
          continue;
        }

        // TypeError (network error, CORS, etc.) — retry
        if (error instanceof TypeError || error.message === 'Failed to fetch' || error.message?.includes('NetworkError')) {
          lastError = error;
          (lastError as any).status = 0;
          (lastError as any).statusCode = 0;
          // Not the last attempt — retry
          if (attempt < maxRetries) {
            const delay = this.BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
            await new Promise(r => setTimeout(r, delay));
            continue;
          }
        }

        // For errors thrown inside our block (4xx, already handled), re-throw
        throw error;
      } finally {
        clearTimeout(timeoutId);
        if (callerSignal) {
          callerSignal.removeEventListener('abort', abortFromCaller);
        }
      }

      // Exponential backoff before retry
      if (attempt < maxRetries) {
        const delay = this.BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
        await new Promise(r => setTimeout(r, delay));
      }
    }

    // All retries exhausted
    const finalError = lastError || new Error('Request failed after retries');
    if (!options.suppressFailureLog) {
      console.error(`[ApiClient] Request failed after ${maxRetries + 1} attempts:`, endpoint, finalError.message);
      this._reportApiFailure({
        endpoint,
        method,
        status: (finalError as any).status ?? null,
        requestId: (finalError as any).errorData?.requestId || null,
        message: finalError.message,
      })
    }
    throw finalError;
  }

  // Public getter for baseURL
  get apiBaseURL() {
    return this.baseURL;
  }

  private authenticatedFetch(input: RequestInfo | URL, init: RequestInit = {}, singleDispatch = false): Promise<Response> {
    return authenticatedFetch(input, init, {
      bearerToken: this._getAccessTokenSnapshot(),
      onTokenRefreshed: token => { this.token = token; },
      ...(singleDispatch ? { singleDispatch, csrfSignal: init.signal || undefined } : {}),
    });
  }

  /**
   * Compatibility seam for non-ApiClient streaming callers that still own
   * their response reader. Preparation delegates to the same shared manager,
   * so cookie sessions and ApiClient requests cannot drift on CSRF behavior.
   */
  prepareMutatingFetch(init: RequestInit = {}): Promise<RequestInit> {
    return prepareAuthenticatedRequest(this.baseURL, init, {
      bearerToken: this._getAccessTokenSnapshot(),
    });
  }

  /**
   * _parseRetryAfter — turn an RFC 9110 Retry-After header value into
   * a millisecond delay relative to "now". Returns null when the
   * header is missing or unparseable so the caller falls back to
   * exponential backoff.
   *
   * Two valid formats per spec:
   *   - delta-seconds: `Retry-After: 30`
   *   - HTTP-date:     `Retry-After: Fri, 31 Dec 2030 23:59:59 GMT`
   *
   * Negative deltas (server clock skew) are clamped to 0; the caller
   * separately enforces the upper bound via RETRY_AFTER_MAX_MS.
   */
  private _parseRetryAfter(headerValue: string | null): number | null {
    if (!headerValue) return null;
    const trimmed = headerValue.trim();
    if (/^\d+$/.test(trimmed)) {
      const seconds = Number.parseInt(trimmed, 10);
      if (Number.isFinite(seconds) && seconds >= 0) {
        return seconds * 1000;
      }
    }
    const epoch = Date.parse(trimmed);
    if (!Number.isNaN(epoch)) {
      return Math.max(0, epoch - Date.now());
    }
    return null;
  }

  /**
   * Try to refresh the JWT token by calling /auth/refresh.
   * Ensures only one refresh is in-flight at a time.
   * Returns true if successful, false otherwise.
   */
  async _tryRefresh(): Promise<boolean> {
    // If a refresh is already in progress, wait for it
    if (this._refreshing) {
      return this._refreshing;
    }
    if (Date.now() < this._refreshBlockedUntil) return false;
    this._getAccessTokenSnapshot();
    const session = captureAuthSession();

    // Only an authentication rejection proves the session is over. A CSRF
    // failure must remain recoverable without erasing the user's credentials.
    let lastRefreshStatus: number | null = null;
    let csrfRejected = false;
    const tryRefreshRequest = async (includeBearer: boolean): Promise<boolean> => {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      if (includeBearer && this.token) {
        headers.set('Authorization', `Bearer ${this.token}`);
      }
      try {
        if (typeof window !== 'undefined') {
          const family = window.localStorage.getItem('siragpt:refresh-family');
          const version = window.localStorage.getItem('siragpt:refresh-version');
          if (family) headers.set('x-refresh-family', family);
          if (version) headers.set('x-refresh-version', version);
        }
      } catch { /* private mode */ }

      try {
        const res = await authenticatedFetch(`${this.baseURL}/auth/refresh`, {
          method: 'POST',
          headers,
        }, {
          bearerToken: includeBearer ? this.token : null,
        });

        if (!isAuthSessionCurrent(session)) return false;
        if (!res.ok) {
          lastRefreshStatus = Number(res.status) || null;
          csrfRejected = await isCsrfInvalid(res);
          return false;
        }

        const data = await res.json();
        if (!data?.token || !isAuthSessionCurrent(session)) return false;
        // Rotation stays in the same identity generation. Public setToken
        // is reserved for login/logout and invalidates pending old work.
        this.token = data.token;
        writeStoredAuthToken(data.token);
        this._refreshBlockedUntil = 0;
        clearAuthRefreshBlock();
        this._lastRefreshSession = captureAuthSession();
        return true;
      } catch {
        return false;
      }
    };

    const refreshing = (async () => {
      // Legacy/browser clients can have a stale localStorage `auth-token`
      // while the httpOnly/session cookie is still valid (common after
      // deploys, mobile Safari restores, or older token refresh bugs). The
      // backend intentionally gives Authorization precedence over cookies, so
      // a stale Bearer poisons /auth/refresh and protected feature calls with
      // "Invalid or expired token". Preserve the old Bearer-first behavior for
      // token-only clients, then fall back once to cookie-only refresh.
      const refreshedWithBearer = this.token ? await tryRefreshRequest(true) : false;
      if (refreshedWithBearer) return true;
      if (csrfRejected || !isAuthSessionCurrent(session)) return false;

      const refreshedWithCookie = await tryRefreshRequest(false);
      if (refreshedWithCookie) return true;
      if (csrfRejected || !isAuthSessionCurrent(session)) return false;

      // Refresh failed — clear stale localStorage token so the next request
      // does not keep sending a poisoned Authorization header, and tell the
      // auth context the session is over so pollers stop instead of retrying.
      this.setToken(null);
      this._refreshBlockedUntil = Date.now() + this.REFRESH_FAILURE_COOLDOWN_MS;
      // The transport's own guard was armed for the stale bearer; the token
      // is gone now, so arm it for the bearer-less polls that follow (one
      // definitive answer, not one refresh per 401 until the next login).
      if (lastRefreshStatus === 401 || lastRefreshStatus === 403) blockAuthRefresh(null);
      if (typeof window !== 'undefined') {
        try { window.dispatchEvent(new CustomEvent('siragpt:session-expired')); } catch { /* noop */ }
      }
      return false;
    })();

    this._refreshing = refreshing;
    try { return await refreshing; }
    finally { if (this._refreshing === refreshing) this._refreshing = null; }
  }

  setToken(token: string | null) {
    invalidateAuthSession();
    this.token = token;
    if (token) {
      this._refreshBlockedUntil = 0;
      clearAuthRefreshBlock();
    }
    writeStoredAuthToken(token);
  }

  // Auth endpoints
  // NOTE: return type kept loose for backward-compatibility with consumer
  // types (e.g. `User` in chat-context-integrated.tsx narrows `id` to
  // `string`). The codegen'd `AuthResponse` is a structural superset and
  // is documented in `api-types.ts` for refs and FE i18n lookups.
  // Returns AuthResponse at runtime but typed `any` so the consuming
  // auth-context (which uses a narrower local User type with `id: string`)
  // doesn't need a refactor in this cycle.
  async register(data: RegisterRequest): Promise<any> {
    invalidateAuthSession();
    const session = captureAuthSession();
    const result = await this.request('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    });

    if (captureAuthSession().epoch !== session.epoch) throw requestError(401, { error: "session_changed" });
    if (result?.token) {
      this.setToken(result.token);
    }

    return result;
  }

  async login(data: LoginRequest): Promise<any> {
    invalidateAuthSession();
    const session = captureAuthSession();
    const result = await this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    });

    if (captureAuthSession().epoch !== session.epoch) throw requestError(401, { error: "session_changed" });
    if (result?.token) {
      this.setToken(result.token);
    }

    return result;
  }

  async logout() {
    invalidateAuthSession();
    const session = captureAuthSession();
    await this.request('/auth/logout', { method: 'POST' });
    if (captureAuthSession().epoch === session.epoch) this.setToken(null);
  }

  // Super Admin Impersonation. Backend requires a `reason` (min 10 chars)
  // for the audit log; default to a generic admin-investigation reason
  // so existing call sites keep working without UI changes.
  async impersonateUser(userId: string, reason: string = 'Admin investigation / user support session'): Promise<ImpersonateEnvelope> {
    return (await this.request(`/auth/impersonate/${userId}`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })) as ImpersonateEnvelope;
  }

  // Returns CurrentUserEnvelope at runtime, but typed as `any` because the
  // local User type in auth-context narrows `id` to `string` while the
  // codegen accepts `string | number`. Callers cast at consumption sites.
  async getCurrentUser(): Promise<any> {
    return this.request('/auth/me');
  }

  // Chat endpoints
  // Returns ChatsEnvelope at runtime — kept as `any` because consumers
  // store the result in the local Chat[] state (id: string only).
  async getChats(params?: { page?: number; limit?: number; projectId?: string; includeProjects?: boolean; includeArchived?: boolean; search?: string }): Promise<any> {
    const query = listQuery(params);
    return this.request(`/chats${query ? `?${query}` : ''}`, { timeoutThroughJson: true });
  }

  // Full-text search across the user's chat history (server-side Postgres
  // tsvector + GIN, see backend/src/routes/search.js). Returns ranked
  // message hits with chat context and <mark>-highlighted snippets.
  async searchChats(q: string, params?: { limit?: number; chatId?: string; signal?: AbortSignal }): Promise<{
    query: string;
    lang?: string;
    total?: number;
    results?: Array<{
      messageId: string;
      chatId: string;
      chatTitle: string;
      role: string;
      snippet: string;
      timestamp: string;
      rank: number;
    }>;
    fallback?: string;
  }> {
    const query = new URLSearchParams({
      q,
      ...(params?.limit ? { limit: String(params.limit) } : {}),
      ...(params?.chatId ? { chatId: params.chatId } : {}),
    }).toString();
    return this.request(`/search?${query}`, { signal: params?.signal });
  }

  // getChat / createChat / updateChat all return ChatEnvelope at runtime,
  // but the consumers store the result in the local `Chat` interface
  // (which narrows `id` to `string`). Cycle 42 keeps these as `any` to
  // avoid a 50+ callsite refactor; revisit after the local Chat type is
  // generated from ChatResponse.
  async createChat(data: CreateChatRequest, options: { fromComposerQueue?: boolean } = {}): Promise<any> {
    const queued = options.fromComposerQueue === true
    if (queued && !data.idempotencyKey?.trim()) throw new Error('Missing queued turn identity')
    return this.request('/chats', {
      method: 'POST',
      body: JSON.stringify(data),
      ...(queued ? { redirect: 'error' as const, signal: authSessionSignal() } : {}),
    }, queued);
  }

  async getChat(id: string, options?: { signal?: AbortSignal; cache?: 'no-store'; readOnly?: boolean }): Promise<any> {
    const readOnly = options?.readOnly === true
    if (readOnly && (!id || id === "." || id === ".." || id.length > 255 || /[/?#%\\\p{Cc}\p{Cs}]/u.test(id))) {
      throw new Error("Invalid chat identity")
    }
    return this.request(`/chats/${encodeURIComponent(id)}`, {
      signal: options?.signal, cache: options?.cache,
      ...(readOnly ? { cache: 'no-store' as const, redirect: "error" as const, suppressFailureLog: true, timeoutThroughJson: true } : {}),
    }, readOnly);
  }

  async getChatWorkSummary(ids: readonly string[], signal: AbortSignal): Promise<unknown> {
    const query = new URLSearchParams({ ids: ids.join(",") })
    return this.request("/chats/work/summary?" + query.toString(), {
      method: "GET", signal, cache: "no-store", redirect: "error", timeoutMs: 12_000,
      maxRetries: 0, suppressFailureLog: true, timeoutThroughJson: true,
    }, true)
  }

  /**
   * Durable work associated with a chat. In addition to ordinary streamed
   * completions, the endpoint exposes queued/running agent tasks so /chat can
   * reconnect its UI after a reload without restarting or cancelling work.
   */
  async getChatPendingStream(chatId: string, signal?: AbortSignal): Promise<ChatPendingStreamEnvelope> {
    // Recovery already controls its own backoff. A response that stops
    // after headers must release the queue just like a connection timeout.
    return this.request(`/chats/${encodeURIComponent(chatId)}/pending-stream`, {
      method: "GET", cache: "no-store", redirect: "error", signal,
      timeoutMs: 12_000, timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true,
    });
  }

  /**
   * «Detener» on the transcriptions a chat handed off («te aviso aquí cuando
   * termine»). The server closes those deliveries, stops their recordings
   * unless another open request needs them, and leaves one line in the chat
   * that settles the pending turn.
   */
  async cancelMediaDeliveries(chatId: string, deliveryIds: string[] = [], fileIds: string[] = []): Promise<{
    ok: boolean
    cancelled: number
    results: Array<{ id: string; outcome: string; messageId?: string | null }>
  }> {
    return this.request('/media-deliveries/cancel', {
      method: 'POST',
      body: JSON.stringify({ chatId, ...(deliveryIds.length ? { deliveryIds } : {}), ...(fileIds.length ? { fileIds } : {}) }),
    });
  }

  async updateChat(id: string, data: { title?: string; model?: string }): Promise<any> {
    return this.request(`/chats/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteChat(id: string): Promise<{ success?: boolean; [key: string]: unknown } | null> {
    return (await this.request(`/chats/${id}`, { method: 'DELETE' })) as
      | { success?: boolean; [key: string]: unknown }
      | null;
  }

  /** Forget a single recalled memory by id (powers the "Olvidar" action). */
  async forgetMemory(id: string, signal?: AbortSignal): Promise<boolean> {
    if (!id || signal?.aborted) return false;
    try {
      await this.request(`/cowork/memory/${encodeURIComponent(id)}`, {
        method: 'DELETE', signal, maxRetries: 0, suppressFailureLog: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  async pinChat(id: string, pinned: boolean): Promise<{ chat: { id: string; isPinned: boolean; pinnedAt: string | null } }> {
    return (await this.request(`/chats/${id}/pin`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned }),
    })) as { chat: { id: string; isPinned: boolean; pinnedAt: string | null } };
  }

  async archiveChat(id: string, archived: boolean): Promise<{ chat: { id: string; isArchived: boolean } }> {
    return (await this.request(`/chats/${id}/archive`, {
      method: 'PATCH',
      body: JSON.stringify({ archived }),
    })) as { chat: { id: string; isArchived: boolean } };
  }

  // Returns AddMessageEnvelope at runtime — kept as `any` because the
  // local Message interface narrows `id` to `string`.
  async addMessage(chatId: string, data: { role: string; content: string; files?: string[]; metadata?: string | Record<string, unknown>; idempotencyKey?: string; pinnedAppIds?: string[] }): Promise<any> {
    return this.request(`/chats/${chatId}/messages`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  /** Replace the conversation's pinned apps. Throws with { code, appId } on rejection. */
  async setChatPins(chatId: string, pinnedAppIds: string[], expectedRevision: number): Promise<string[]> {
    const res = await this.request(`/chats/${chatId}/pins`, {
      method: 'PUT',
      headers: { 'If-Match': `"pins-${expectedRevision}"` },
      body: JSON.stringify({ pinnedAppIds }),
    });
    return Array.isArray(res?.pinnedAppIds) ? res.pinnedAppIds.map(String) : [];
  }

  async clearChat(chatId: string): Promise<SuccessEnvelope | null> {
    return (await this.request(`/chats/${chatId}/messages`, { method: 'DELETE' })) as SuccessEnvelope | null;
  }



  async clearMessageById(
    messageId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<SuccessEnvelope | null> {
    return (await this.request(`/chats/messages/${messageId}/deleteMessage`, {
      method: 'DELETE',
      signal: options.signal,
    })) as SuccessEnvelope | null;
  }

  async handleFeedbackLikeDislike(messageId: string, feedbackType: 'liked' | 'disliked'): Promise<SuccessEnvelope> {
    return (await this.request(`/chats/messages/${messageId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback: feedbackType }),
    })) as SuccessEnvelope;
  }

  // Share complete chat
  async handleShare(chatId: String): Promise<ShareEnvelope> {
    return (await this.request(`/chats/${chatId}/share`, {
      method: 'POST',
      // body: JSON.stringify({}),
    })) as ShareEnvelope;
  }

  // Share individual message with its context
  async shareMessage(messageId: String, chatId: String): Promise<ShareEnvelope> {
    return (await this.request(`/chats/${chatId}/messages/${messageId}/share`, {
      method: 'POST',
      // body: JSON.stringify({}),
    })) as ShareEnvelope;
  }

  // Get shared chat content — returns shared chat payload (chat + meta).
  async shareChatIdLink(shareId: string, signal?: AbortSignal): Promise<{
    chat?: { title?: string; [key: string]: unknown }
    chatTitle?: string
    [key: string]: unknown
  }> {
    return (await this.request(`/public/share/${encodeURIComponent(shareId)}`, {
      method: 'GET', signal, cache: 'no-store', redirect: 'error', suppressFailureLog: true,
    })) as { chat?: { title?: string; [key: string]: unknown }; chatTitle?: string; [key: string]: unknown };
  }

  // Get shared message content
  async shareMessageIdLink(shareId: string, signal?: AbortSignal): Promise<{
    chat?: { title?: string; [key: string]: unknown }
    chatTitle?: string
    [key: string]: unknown
  }> {
    return (await this.request(`/public/share/message/${encodeURIComponent(shareId)}`, {
      method: 'GET', signal, cache: 'no-store', redirect: 'error', suppressFailureLog: true,
    })) as { chat?: { title?: string; [key: string]: unknown }; chatTitle?: string; [key: string]: unknown };
  }

  // Save shared content to user's account
  async saveSharedContent(shareType: 'message' | 'complete', shareData: unknown, title?: string,
    options?: { recipientId: string; signal: AbortSignal }): Promise<SuccessEnvelope & { chatId?: string; reused?: boolean }> {
    return (await this.request('/chats/save-shared', {
      method: 'POST', signal: options?.signal, redirect: 'error', cache: 'no-store', suppressFailureLog: true,
      body: JSON.stringify({
        shareType,
        shareData,
        recipientId: options?.recipientId,
        title
      }),
    })) as SuccessEnvelope & { chatId?: string; reused?: boolean };
  }

  async editUserMessage(
    messageId: string,
    data: { content: string },
    options: { signal?: AbortSignal } = {},
  ) {
    return this.request(`/chats/messages/${messageId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
      signal: options.signal,
    });
  }


  // File endpoints
  async getUploadReceipt(intent: { key: string; chatId?: string }, signal: AbortSignal): Promise<unknown> {
    const query = listQuery({ chatId: intent.chatId })
    return this.request("/files/upload/receipt" + (query ? "?" + query : ""), {
      method: "GET", headers: { "Idempotency-Key": intent.key }, cache: "no-store",
      redirect: "error", timeoutMs: 12_000, maxRetries: 0, suppressFailureLog: true, signal,
    }, true)
  }

  /**
   * Upload files to the backend with REAL progress (XHR-based — `fetch`
   * has no upload progress events as of late-2025 Safari/Firefox).
   *
   * @param files          FileList from picker / drop / paste
   * @param opts.sourceChannel  Telemetry tag: where the file came from
   *                            ('picker' | 'drop' | 'paste-files' | …)
   * @param opts.idempotencyKey  Stable per-batch key — server can dedupe
   *                            retries against the SAME upload attempt
   * @param opts.onProgress  Called with (percent 0-100, loadedBytes,
   *                         totalBytes) — wire to the chip's progress bar
   * @param opts.signal      AbortSignal — cancel mid-upload
   */
  async uploadFiles(
    files: FileList,
    opts: {
      sourceChannel?: string
      idempotencyKey?: string
      uploadReceipt?: { chatId?: string }
      asyncProcessing?: boolean
      onProgress?: (percent: number, loadedBytes: number, totalBytes: number) => void
      signal?: AbortSignal
      /** Per uploaded file name: the source it was extracted from in the browser (lib/media/client-audio-extract). */
      /**
       * What the browser extracted, aligned with `files` (null for a file it
       * sent as it is). See lib/media/client-audio-extract.
       */
      clientExtracted?: Array<Record<string, unknown> | null>
    } = {}
  ): Promise<FileUploadResponse> {
    const formData = new FormData();
    // Directory-picked Files may otherwise serialize webkitRelativePath as the
    // multipart filename. Keep the original basename; folder paths are metadata.
    Array.from(files).forEach((file) => formData.append('files', file, file.name));
    if (opts.sourceChannel) formData.append('sourceChannel', opts.sourceChannel);
    if (opts.asyncProcessing) formData.append('asyncProcessing', '1');
    if (opts.uploadReceipt && opts.asyncProcessing && opts.idempotencyKey) {
      formData.append("uploadReceipt", "1")
      if (opts.uploadReceipt.chatId) formData.append("chatId", opts.uploadReceipt.chatId)
    }
    if (opts.clientExtracted && opts.clientExtracted.some(Boolean)) formData.append('clientExtracted', JSON.stringify(opts.clientExtracted));

    const url = `${this.baseURL}/files/upload`;
    const prepared = await prepareAuthenticatedRequest(url, {
      method: 'POST',
      headers: opts.idempotencyKey
        ? { 'Idempotency-Key': opts.idempotencyKey }
        : undefined,
    }, {
      bearerToken: this._getAccessTokenSnapshot(),
    });
    const preparedHeaders = new Headers(prepared.headers);

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      preparedHeaders.forEach((value, name) => xhr.setRequestHeader(name, value));
      xhr.withCredentials = true;
      // Don't set Content-Type — XHR sets it with boundary for FormData.

      if (opts.onProgress && xhr.upload) {
        xhr.upload.onprogress = (ev) => {
          if (!ev.lengthComputable) return;
          const pct = Math.round((ev.loaded / ev.total) * 100);
          opts.onProgress!(pct, ev.loaded, ev.total);
        };
      }

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText) as FileUploadResponse); }
          catch { resolve(xhr.responseText as unknown as FileUploadResponse); }
        } else {
          let msg = `HTTP ${xhr.status}`;
          try { msg = JSON.parse(xhr.responseText).error || msg; } catch {}
          // A gateway error can arrive after the server committed the files.
          const uploadUnconfirmed = xhr.status === 0 || xhr.status >= 500 || [408, 409, 425, 499].includes(xhr.status)
          reject(Object.assign(new Error(msg), { status: xhr.status, uploadUnconfirmed }));
        }
      };
      xhr.onerror = () => reject(Object.assign(new Error('Network error during upload'), { uploadUnconfirmed: true }));
      xhr.ontimeout = () => reject(Object.assign(new Error('Upload timed out'), { uploadUnconfirmed: true }));
      xhr.onabort = () => reject(Object.assign(new Error('Upload aborted'), { name: 'AbortError' }));

      if (opts.signal) {
        if (opts.signal.aborted) {
          reject(Object.assign(new Error('Upload aborted'), { name: 'AbortError' }));
          return;
        }
        const cancel = () => xhr.abort()
        opts.signal.addEventListener('abort', cancel, { once: true })
        xhr.onloadend = () => opts.signal?.removeEventListener('abort', cancel)
      }

      xhr.send(formData);
    });
  }

  /**
   * The browser announces the file (init) and sends parts of at most 8 MiB
   * in parallel. Final assembly (complete) runs the async upload pipeline
   * and returns the same `{ files: [...] }` as multipart. A resumed larger
   * index uses smaller PUTs only when the status route advertises support.
   *
   * Transient failures (network, offline, 408/425/429, 5xx, a stalled
   * connection) pause the upload — up to ~45 min, woken early by `online` or
   * the tab becoming visible — and it resumes with the chunks the server is
   * missing (GET status). The server session is deleted only on a user cancel
   * or a non-retriable 4xx. A reload or a re-attach of the same file resumes
   * via a localStorage record. `onProgress` gets bytes/s, ETA and a Spanish
   * label as a 4th argument (see `./composer/resumable-upload`).
   */
  async uploadFileChunked(
    file: File,
    opts: {
      sourceChannel?: string
      chunkBytes?: number
      onProgress?: ChunkedUploadProgressCallback
      signal?: AbortSignal
      /** Consecutive generic HTTP 500s tolerated before stopping (no delete). */
      maxRetries?: number
      /** Chunks in flight (default NEXT_PUBLIC_CHUNKED_UPLOAD_PARALLEL, 3). */
      parallel?: number
      /** false: do not remember/resume this upload across reloads. */
      resume?: boolean
      /** Account, workspace and conversation only used by the local resume key. */
      resumeScope?: string
      /** Explicit request after the user reviewed an unconfirmed upload. */
      createAnotherCopy?: boolean
      /** Backoff / pause budget overrides (tests, diagnostics). */
      timing?: Partial<ResumableTiming>
      /** The audio was extracted in the browser from this source (lib/media/client-audio-extract). */
      clientExtracted?: Record<string, unknown> | null
    } = {}
  ): Promise<FileUploadResponse> {
    const [{ CHUNKED_UPLOAD_CHUNK_BYTES, CHUNKED_UPLOAD_PARALLEL }, engine] = await Promise.all([
      import('./composer/chunked-upload'),
      import('./composer/resumable-upload'),
    ]);
    // Shared authenticated transport (bearer/CSRF/refresh handling) — the
    // frontend contract forbids raw fetch for Sira endpoints. Chunk PUTs go
    // through XHR (upload progress) with the same prepared credentials.
    const transport = engine.createHttpChunkTransport<FileUploadResponse>({
      baseURL: this.baseURL,
      fetch: (path, init) => this.authenticatedFetch(`${this.baseURL}${path}`, init),
      prepare: (url, init) => prepareAuthenticatedRequest(url, init, { bearerToken: this._getAccessTokenSnapshot() }),
      refreshCsrf: () => authenticatedFetch.csrfManager.getToken(true),
    });
    return engine.runResumableUpload<FileUploadResponse>({
      file,
      transport,
      chunkBytes: Math.min(opts.chunkBytes || CHUNKED_UPLOAD_CHUNK_BYTES, CHUNKED_UPLOAD_CHUNK_BYTES),
      parallel: opts.parallel ?? CHUNKED_UPLOAD_PARALLEL,
      signal: opts.signal,
      onProgress: opts.onProgress,
      sourceChannel: opts.sourceChannel ?? null,
      clientExtracted: opts.clientExtracted ?? null,
      resumeStore: opts.resume === false ? null : undefined,
      resumeScope: opts.resumeScope,
      createAnotherCopy: opts.createAnotherCopy,
      timing: {
        ...(opts.maxRetries !== undefined ? { serverErrorRetries: Math.max(0, opts.maxRetries) } : {}),
        ...(opts.timing || {}),
      },
    });
  }

  async getFilesProcessingStatus(ids: string[], options: { signal?: AbortSignal } = {}): Promise<any> {
    return this.request(`/files/processing-status?ids=${encodeURIComponent(ids.join(','))}`, { timeoutMs: 20_000, maxRetries: 0, signal: options.signal });
  }

  async retryFileProcessing(id: string): Promise<any> {
    return this.request(`/files/${encodeURIComponent(id)}/retry-processing`, { method: 'POST', timeoutMs: 20_000, maxRetries: 0 });
  }

  async getFile(id: string): Promise<FileEnvelope> {
    return (await this.request(`/files/${id}`)) as FileEnvelope;
  }

  async deleteFile(id: string) {
    return this.request(`/files/${id}`, { method: 'DELETE' });
  }

  async getFileContent(id: string): Promise<string> {
    const url = `${this.baseURL}/files/${id}/content`;
    const response = await authenticatedFetch(url, {}, {
      bearerToken: this._getAccessTokenSnapshot(),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Network error' }));
      throw new Error(error.error || `HTTP ${response.status}`);
    }

    return response.text();
  }

  async getFileVersions(id: string, restoreRequestId?: string): Promise<FileVersionHistory> {
    const query = restoreRequestId ? "?restoreRequestId=" + encodeURIComponent(restoreRequestId) : ""
    return (await this.request(`/files/${encodeURIComponent(id)}/versions${query}`, {
      cache: 'no-store', suppressFailureLog: true, timeoutThroughJson: true,
    })) as FileVersionHistory
  }

  async restoreFileVersion(fileId: string, versionId: string, request?: FileRestoreRequest | string): Promise<FileRestoreResult> {
    const body = typeof request === 'string' ? { chatId: request } : request
    // One mutation. A lost acknowledgment is checked against the file's
    // read-only history, never by dispatching a second restore.
    return (await this.request(`/files/${encodeURIComponent(fileId)}/versions/${encodeURIComponent(versionId)}/restore`, {
      method: 'POST',
      headers: typeof request === 'object' ? { 'Idempotency-Key': request.requestId } : undefined,
      body: JSON.stringify(body || {}),
      suppressFailureLog: true, timeoutThroughJson: true,
    }, true)) as FileRestoreResult
  }

  // AI endpoints
  // async generateAI(data: { model: string; prompt: string; chatId?: string; files?: string[] }) {
  //   return this.request('/ai/generate', {
  //     method: 'POST',
  //     body: JSON.stringify(data),
  //   });
  // }

  async stopAIStream(streamId: string, chatId?: string | null, scope?: 'chat' | 'document' | 'webdev' | 'image', idempotencyKey?: string) {
    return this.request('/ai/stop-stream', {
      method: 'POST',
      ...(scope === 'chat' || scope === 'image' ? { timeoutMs: 6500, maxRetries: 0, suppressFailureLog: true } : {}),
      body: JSON.stringify({ streamId, ...(chatId ? { chatId } : {}), ...(scope ? { scope } : {}),
        ...(scope === 'chat' && idempotencyKey ? { idempotencyKey } : {}) }),
    });
  }

  /** Stop can overtake the request it ends: ask again while the server has not seen it. */
  async stopDocument(streamId: string, chatId: string) {
    let reply: { stopped?: boolean } | undefined
    for (const wait of [0, 800, 1600]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait))
      reply = await this.stopAIStream(streamId, chatId, 'document')
      if (reply?.stopped) break
    }
    return reply
  }

  /**
   * Answer a pending agent tool-permission request (permission_request SSE
   * frame). `allow` resumes the paused tool call, `always_allow_in_chat`
   * additionally whitelists the tool for the rest of the chat, `deny` feeds
   * a permission-denied tool result back to the model.
   */
  async resolveAgentPermission(permissionId: string, decision: 'allow' | 'always_allow_in_chat' | 'deny',
    options?: { singleDispatch?: boolean }): Promise<{ ok: boolean; decision: string; resumeScheduled?: boolean }> {
    const session = options?.singleDispatch ? authSessionSignal() : null
    try {
      return await this.request('/agent/permission', {
        method: 'POST', maxRetries: 0, suppressFailureLog: true,
        ...(session ? { signal: session, redirect: "error" as const } : {}),
        body: JSON.stringify({ permissionId, decision }),
      }, !!session)
    } catch (error) {
      const failure = error as { status?: number; code?: string }
      if (session && !session.aborted && failure?.status === 403 && failure.code === "csrf_invalid" &&
        !this._getAccessTokenSnapshot()) {
        // Only refresh the CSRF token for a future explicit decision.
        void authenticatedFetch.csrfManager.getToken(true, session).catch(() => {})
      }
      throw error
    }
  }

  async getAgentActivity(scope: import("./chat/agent-activity").ActionScope, signal: AbortSignal): Promise<unknown> {
    const params = new URLSearchParams({ chatId: scope.chatId, messageId: scope.messageId })
    return this.request('/agent-runs/' + encodeURIComponent(scope.traceId) + '/activity?' + params, {
      method: 'GET', signal, cache: 'no-store', maxRetries: 0, timeoutMs: 10_000, suppressFailureLog: true,
    })
  }

  // ── External MCP servers (agent harness) ─────────────────────────────────
  // Registered servers join every agent turn as mcp__<server>__<tool> with
  // the 'confirm' permission tier. Auth headers are encrypted server-side
  // and NEVER returned by the API (the list only carries `hasHeaders`).

  /** Agent Skills catalog for the composer «+ → Skills» and «/» (enabled skills only). */
  async listChatSkills(): Promise<{ ok: boolean; skills: ChatSkillSummary[] }> {
    return this.request('/skills', { method: 'GET', suppressFailureLog: true });
  }

  /** Ajustes → Skills «Tuyos»: own skills + SiraGPT skills (built-in and installed). */
  async getSkillLibrary(): Promise<{ ok: boolean; mine: SkillLibraryItem[]; partners: SkillLibraryItem[] }> {
    return this.request('/skills/library', { method: 'GET' });
  }

  /** Ajustes → Skills «Descubrir»: catalog, «Para ti» (ranked with memory) and categories. */
  async discoverSkills(params: { q?: string; category?: string } = {}): Promise<SkillsDiscoverResponse> {
    const qs = new URLSearchParams()
    if (params.q) qs.set('q', params.q)
    if (params.category) qs.set('category', params.category)
    if (automaticMemoryRestricted(authSessionSignal())) qs.set('disableMemory', '1')
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    return this.request(`/skills/discover${suffix}`, { method: 'GET', cache: 'no-store' });
  }

  async getSkill(name: string): Promise<{ ok: boolean; skill: SkillDetail }> {
    return this.request(`/skills/${encodeURIComponent(name)}`, { method: 'GET' });
  }

  /** «Escribir instrucciones» ({ name, description, body }) or «Subir una skill» ({ content, filename }). */
  async createSkill(data: { name: string; description: string; body: string } | { content: string; filename?: string }): Promise<{ ok: boolean; skill: SkillDetail }> {
    return this.request('/skills', { method: 'POST', body: JSON.stringify(data), maxRetries: 0 });
  }

  async updateSkill(name: string, data: { description: string; body: string }): Promise<{ ok: boolean; skill: SkillDetail }> {
    return this.request(`/skills/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify(data), maxRetries: 0 });
  }

  async setSkillEnabled(name: string, enabled: boolean): Promise<{ ok: boolean; name: string; enabled: boolean }> {
    return this.request(`/skills/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ enabled }), maxRetries: 0 });
  }

  async installSkill(name: string): Promise<{ ok: boolean; name: string; installed: boolean }> {
    return this.request(`/skills/${encodeURIComponent(name)}/install`, { method: 'POST', body: JSON.stringify({}), maxRetries: 0 });
  }

  async removeSkill(name: string): Promise<{ ok: boolean; name: string; deleted?: boolean; uninstalled?: boolean }> {
    return this.request(`/skills/${encodeURIComponent(name)}`, { method: 'DELETE', maxRetries: 0 });
  }

  async listMcpServers(): Promise<{ servers: McpServerInfo[] }> {
    return this.request('/agent/mcp-servers', { method: 'GET' });
  }

  async createMcpServer(data: {
    name: string
    url: string
    transport?: 'streamable-http' | 'sse'
    headers?: Record<string, string>
    enabled?: boolean
  }): Promise<{ server: McpServerInfo }> {
    return this.request('/agent/mcp-servers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateMcpServer(id: string, data: {
    name?: string
    url?: string
    transport?: 'streamable-http' | 'sse'
    headers?: Record<string, string>
    enabled?: boolean
  }): Promise<{ server: McpServerInfo }> {
    return this.request(`/agent/mcp-servers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async deleteMcpServer(id: string): Promise<{ ok: boolean }> {
    return this.request(`/agent/mcp-servers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }


  // Stream chat completions from /ai/generate. Resilient by design:
  // automatically reconnects at the transport layer before the user sees
  // any tokens (HTTP 429, 5xx, network errors), and resumes mid-stream from
  // the server cursor when content was already rendered. Mid-stream
  // interruptions surface only after the cursor retry budget is exhausted.
  async generateAIStream(
    data: GenerateStreamRequest,
    onData: (chunk: string) => void,
    onClose: () => void,
    onError: (error: Error) => void,
    signal?: AbortSignal,
    options: AIStreamOptions = {}
  ) {
    const locked = pinGenerateRequest({ model: data.model, provider: data.provider });
    const turnKey = typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim()
      ? data.idempotencyKey.trim()
      : safeUUID();
    const session = authSessionSignal()
    data = {
      ...data,
      ...(automaticMemoryRestricted(session) ? { disableMemory: true } : {}),
      provider: locked.provider,
      model: clampDeepSeekModel(locked.model) || locked.model,
      idempotencyKey: turnKey,
    };
    const flightKey = generateFlightKey(turnKey, data.chatId)
    const caller = signal
    const linked = new AbortController()
    const abort = () => linked.abort()
    if (caller?.aborted || session.aborted) abort()
    else {
      caller?.addEventListener("abort", abort, { once: true })
      session.addEventListener("abort", abort, { once: true })
    }
    signal = linked.signal
    const reportError = (error: Error) => onError(session.aborted
      ? Object.assign(new Error("Session changed"), { name: "AbortError", code: "session_changed", retryable: false })
      : error)
    // History recovery may finish after logout, even after the reader
    // reached EOF. Never report that stale success to a new workspace.
    let closing: Promise<void> | undefined
    const reportClose = () => {
      if (session.aborted) return reportError(new Error("Request aborted"))
      if (!options.fromComposerQueue) return onClose()
      // Keep the flight registered until a queued caller finishes its
      // read-only check, even if a parser callback itself cannot await it.
      closing ??= Promise.resolve(onClose())
    }
    // Single flight per turn key in this tab: a second caller with the same
    // key (a pending replay racing the original send) waits for the first
    // network loop to settle instead of opening a parallel POST.
    try {
      while (generateTurnFlights.has(flightKey)) {
        const current = generateTurnFlights.get(flightKey);
        if (current) await settledOrAborted(current, signal);
        if (signal.aborted) { reportError(new Error('Request aborted')); return; }
        if (current && (options.fromComposerQueue || agentFlights.has(current) || pendingResumeFlights.has(current))) {
          // Don't reissue a completed/ambiguous action on behalf of a
          // concurrent caller. Query only this caller's persisted turn.
          const agentStarted = agentFlights.has(current);
          if (agentStarted) options.onAgentActivity?.();
          else if (!options.fromComposerQueue) options.onTurnAccepted?.();
          let found = false;
          try { found = Boolean(await options.tryRecoverPersistedTurn?.({ attempts: 1 })); } catch { /* ambiguous */ }
          if (found && !signal?.aborted) { await onClose(); return; }
          const uncertain = generateError('transport');
          uncertain.retryable = false;
          if (agentStarted) uncertain.agentActivity = true;
          reportError(uncertain);
          return;
        }
      }
      const flight: Promise<void> = generateTurnFlights.run(
        flightKey,
        async () => {
          const accepted = () => {
            if (pendingResumeFlights.has(flight)) return;
            pendingResumeFlights.add(flight);
            if (!options.fromComposerQueue) options.onTurnAccepted?.();
          };
          await this.streamGenerateTurn(data, turnKey, onData, reportClose, reportError, signal, {
            ...options,
            onResumePending: accepted,
            onAgentActivity: () => {
              agentFlights.add(flight);
              options.onAgentActivity?.();
            },
          })
          // A lost acknowledgement can be recovered by history without
          // another loop iteration. A waiting caller must only read its
          // own receipt even in that case.
          if (!options.fromComposerQueue && options.isTurnAccepted?.()) accepted();
          if (closing) await closing
        },
      );
      if (options.fromComposerQueue) pendingResumeFlights.add(flight);
      await flight;
    } finally {
      caller?.removeEventListener("abort", abort)
      session.removeEventListener("abort", abort)
      options.finish?.();
      options.onAgentEnd?.();
    }
  }

  /** True while this tab is already streaming the generate turn `key`. */
  isGenerateTurnInFlight(key: string | null | undefined, chatId?: string | null): boolean {
    const normalized = typeof key === 'string' ? key.trim() : '';
    return Boolean(normalized) && generateTurnFlights.has(generateFlightKey(normalized, chatId));
  }

  /**
   * Backend restart (deploy) wait for generate: poll HEAD /api/health/ready
   * about every 3 s — the first wait honours Retry-After — until it answers,
   * the budget (≤ RESTART_MAX_WAIT_MS, 120 s) ends or the caller aborts.
   * 'first' means it was already up at the first poll (not a restart).
   * /health/ready (not /health/live) because where /api is served by Next,
   * Next's own /health/live reports the FRONTEND; its /health/ready pings the
   * backend, and the backend serves /api/health/ready itself too.
   */
  private async waitForBackendLive(options: {
    firstDelayMs?: number | null
    maxWaitMs: number
    signal?: AbortSignal
  }): Promise<'first' | 'ready' | 'timeout' | 'aborted'> {
    const budgetMs = Math.max(0, Math.min(RESTART_MAX_WAIT_MS, options.maxWaitMs));
    const deadline = Date.now() + budgetMs;
    const firstDelay = Number(options.firstDelayMs);
    // Never poll sooner than 1 s, even with a tiny Retry-After.
    let delay = Number.isFinite(firstDelay) && firstDelay > 0
      ? Math.min(RETRY_AFTER_CAP_MS, Math.max(1_000, firstDelay))
      : RESTART_POLL_INTERVAL_MS;
    let polls = 0;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return 'timeout';
      await waitMs(Math.min(delay, remaining), options.signal);
      if (options.signal?.aborted) return 'aborted';
      polls += 1;
      if (await this.probeBackendLive(options.signal)) return polls === 1 ? 'first' : 'ready';
      delay = RESTART_POLL_INTERVAL_MS;
    }
  }

  private async probeBackendLive(signal?: AbortSignal): Promise<boolean> {
    try {
      const response = await withTimeout(
        (probeSignal) => this.authenticatedFetch(`${this.baseURL}/health/ready`, {
          method: 'HEAD',
          cache: 'no-store',
          signal: probeSignal,
        }),
        {
          ms: 5_000,
          signal,
          createError: () => createGenerateStreamStallError('connect'),
        },
      );
      return Boolean(response && response.ok);
    } catch {
      return false;
    }
  }

  private async streamGenerateTurn(
    data: GenerateStreamRequest,
    turnKey: string,
    onData: (chunk: string) => void,
    onClose: () => void,
    onError: (error: Error) => void,
    signal: AbortSignal | undefined,
    options: AIStreamOptions & { onResumePending: () => void },
  ): Promise<void> {
    const url = `${this.baseURL}/ai/generate`;
    const baseConfig: RequestInit = {
      method: 'POST',
      ...(options.fromComposerQueue ? { redirect: 'error' as const } : {}),
      headers: {
        'Content-Type': 'application/json',
      },
      // progressProtocol 2: this client renders stage progress / result
      // frames (stageId, detail, elapsedMs); older clients get begin-only frames.
      // timeZone: the user's local zone for scheduling tools (automations).
      body: JSON.stringify({ ...data, progressProtocol: 2, timeZone: data.timeZone ?? resolveClientTimeZone() }),
      ...(signal && { signal }),
    };

    // Robustness contract for /api/ai/generate streaming. Every failure is
    // classified (lib/generate-retry-policy.ts) and its KIND sets the budget:
    //  - transport (network, stall, connect timeout, 408, other 5xx): up to
    //    5 attempts with full-jitter backoff
    //  - rate_limited (429 rate/queue, capacity): at most 4 retries
    //  - turn_in_progress (409, the turn is still running): spends no
    //    attempt; polls the persisted reply between tries; 10 min budget
    //  - restarting (502/504/52x without a JSON code, server_restarting):
    //    spends no attempt while HEAD /api/health/ready says the backend is
    //    coming back (an explicit server_restarting drain always waits,
    //    backing off, without spending one); 120 s budget
    //  - quota, provider, conflict, invalid: never retried
    //  - Retry-After / retryAfterSeconds are a floor, never undercut
    //  - Never retry after content without a cursor; cursor retries replay
    //    only the missing tail and therefore do not duplicate rendered text
    //  - Never retry AbortError when our Stop controller aborted
    //  - Safari/Cloudflare AbortError without that signal is a transport cut
    //  - Per-attempt timing is logged so we can audit recovery cost
    const MAX_CONNECT_ATTEMPTS = 5;
    let hasDeliveredAnyContent = false;
    let hasAgentActivity = false;
    let resumeOnly = false;
    let replay: GenerateReplay | null = null;
    let liveTailOnly = false;
    const requireExistingStream = () => {
      if (resumeOnly) return;
      resumeOnly = true;
      options.onResumePending();
    };
    let lastError: any = null;
    // A fresh turn never starts from a stored cursor: resuming the PREVIOUS
    // turn's stream on a reconnect replays only its [DONE] and closes this
    // turn contentless. This turn's cursor comes from the response headers
    // and `id:` frames below.
    let lastEventId: string | null = null;
    // The server deliberately replays the last received position inclusively.
    // Count positions within this turn, never words. Equal adjacent tokens are
    // valid and the server stops assigning ids beyond its bounded replay ring.
    const consumedEvents = new Set<string>();
    let batchBuffer = '';
    let terminalErrorDelivered = false;
    let streamFinished = false;
    // Short replies ("Hola, Luis…") used to sit in batchBuffer until [DONE],
    // which the backend only emits after persistence. Paint the tail on a
    // short timer so the answer shows as soon as the model stops talking.
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const clearFlushTimer = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    // Turn failure tracker (Admin → Logs → «Fallos de respuesta»): what the
    // browser saw fail is reported once per reason, ids only (never the
    // prompt/answer). The server merges it into its own row for this turn.
    const turnStartedAt = Date.now();
    let lastTurnActivityAt = turnStartedAt;
    const reportedTurnReasons = new Set<string>();
    const reportTurn = (reason: ClientTurnReason, message: string, extra: { status?: number | null; idleMs?: number } = {}) => {
      if (reportedTurnReasons.has(reason) || signal?.aborted) return;
      reportedTurnReasons.add(reason);
      try {
        reportClientLog({
          source: "api",
          severity: "error",
          action: `turn_${reason}`,
          message,
          endpoint: "/ai/generate",
          status: extra.status ?? null,
          turn: {
            reason,
            chatId: data.chatId || null,
            streamId: data.streamId || null,
            idempotencyKey: turnKey,
            model: data.model || null,
            hasContent: hasDeliveredAnyContent,
            elapsedMs: Date.now() - turnStartedAt,
            ...(extra.idleMs != null ? { idleMs: extra.idleMs } : {}),
          },
        });
      } catch { /* observability never affects the stream */ }
    };
    // «Pensando» with no real frame (heartbeat comments don't count) for
    // 90 s is reported live, before the turn eventually ends.
    const NO_ACTIVITY_REPORT_MS = 90_000;
    const scheduleActivityWatch = () => {
      const timer: any = setTimeout(() => {
        if (streamFinished || terminalErrorDelivered || signal?.aborted) return;
        const idle = Date.now() - lastTurnActivityAt;
        if (idle >= NO_ACTIVITY_REPORT_MS) {
          reportTurn('no_activity', `Sin actividad durante ${Math.round(idle / 1000)} s`, { idleMs: idle });
          return;
        }
        scheduleActivityWatch();
      }, 15_000);
      if (timer && typeof timer.unref === 'function') timer.unref();
    };
    scheduleActivityWatch();

    const deliverStreamError = (error: Error) => {
      if (terminalErrorDelivered || streamFinished) return;
      terminalErrorDelivered = true;
      // Every error the caller sees carries its kind / code / status /
      // retryable, and Spanish copy (a user Stop keeps its abort error).
      const delivered: Error = signal?.aborted ? error : withGenerateFailure(error);
      if (!signal?.aborted) {
        const decorated = delivered as GenerateStreamError;
        // Gave up after painting content: terminal for the caller too (a
        // durable replay would wipe the partial answer on screen).
        if (hasDeliveredAnyContent) {
          decorated.contentDelivered = true;
          decorated.retryable = false;
        }
        if (hasAgentActivity) {
          decorated.agentActivity = true;
          decorated.retryable = false;
        }
        // A replica has confirmed that this turn exists. The durable draft
        // must not send it afresh if the cursor or the wait budget expires.
        if (resumeOnly) decorated.retryable = false;
        // The 10-min wait for a live turn is never started again by a replay.
        if (turnInProgressExhausted && decorated.kind === 'turn_in_progress') {
          decorated.retryable = false;
        }
      }
      reportTurn(
        /No se pudo conectar/i.test(String(delivered?.message || '')) ? 'connect_failed' : 'stream_error',
        String(delivered?.message || 'stream error'),
      );
      onError(delivered);
    };

    // The live owner can continue after its replay ring fills. If the
    // socket breaks, only the persisted turn can confirm the entire answer.
    // A correction can be shorter than the draft: replace it, never append.
    const recoverDegradedStream = async () => {
      requireExistingStream();
      const chatId = data.chatId;
      let replacement: string | undefined;
      if (chatId && !signal?.aborted && (!hasDeliveredAnyContent || options.onReplace)) {
        try {
          const read = withTimeout(
            (readSignal) => this.getChat(chatId, { signal: readSignal, ...(options.fromComposerQueue || replay ? { cache: "no-store" as const, readOnly: true } : {}) }),
            { ms: GENERATE_STREAM_CONNECT_MS, signal, createError: () => createGenerateStreamStallError('connect') },
          );
          await settledOrAborted(read, signal);
          if (!signal?.aborted) {
            const response = await read;
            const chat = response?.chat ?? response;
            // No legacy stream-id fallback: both rows must carry this turn key.
            const match = findPendingTurnMatch(chat?.messages, { idempotencyKey: turnKey });
            if (options.fromComposerQueue) {
              replacement = confirmedTurnPair(chat, {
                owner: options.queuedOwnerId || "", chatId, key: turnKey, prompt: data.prompt,
              })?.answer.content
            } else if (chat?.id === chatId && match.hasAssistantReply) {
              const user = chat.messages[match.userIndex];
              const assistant = chat.messages[match.assistantIndex];
              const metadata = typeof assistant.metadata === 'string' ? JSON.parse(assistant.metadata) : assistant.metadata;
              const agent = typeof assistant.agentMetadata === 'string' ? JSON.parse(assistant.agentMetadata) : assistant.agentMetadata;
              if ((user.chatId == null || user.chatId === chatId) && (assistant.chatId == null || assistant.chatId === chatId)
                && !user.deletedAt && !assistant.deletedAt && !assistant.isError && !assistant.isStreaming
                && !metadata?.stoppedByUser && !metadata?.error && !metadata?.modelError
                && (agent?.status == null || agent.status === 'completed')) {
                replacement = assistant.content;
              }
            }
          }
        } catch { /* The partial answer remains visible if history is unavailable. */ }
      }
      if (signal?.aborted) {
        deliverStreamError(Object.assign(new Error('Request aborted'), { name: 'AbortError' }));
        return;
      }
      if (replacement) {
        if (options.onReplace) options.onReplace(replacement);
        else onData(replacement);
        hasDeliveredAnyContent = true;
        streamFinished = true;
        onClose();
        return;
      }
      const error = generateError('transport', 'La conexión se cortó y no pude verificar la respuesta completa. Revisa el historial de este chat.');
      error.code = 'stream_resume_degraded';
      deliverStreamError(error);
    };

    const retryDelay = (attempt: number, retryAfterMs?: number | null) =>
      computeRetryDelayMs({ attempt, retryAfterMs: retryAfterMs ?? null });
    const sleep = (ms: number) => waitMs(ms, signal);
    // One chat read per wait (never a burst of reads every few seconds).
    const recoverPersistedTurn = async (): Promise<boolean> => {
      if (hasDeliveredAnyContent || !options.tryRecoverPersistedTurn) return false;
      try { return await options.tryRecoverPersistedTurn({ attempts: 1 }); } catch { return false; }
    };

    // Per-kind budgets (see the contract above).
    let rateLimitedRetries = 0;
    let turnInProgressSince: number | null = null;
    let turnInProgressTries = 0;
    let turnInProgressExhausted = false;
    let restartingSince: number | null = null;
    let restartTries = 0;
    let restartNotified = false;
    let connectTimedOutLastAttempt = false;
    let connectSpentMs = 0;
    let loopGuard = 0;

    // What the attempt loop does after a classified failure: 'spend' retries
    // using an attempt, 'free' retries without spending one, 'recovered' the
    // persisted reply was found, 'stop' delivers the error.
    const planRetry = async (
      failure: { kind: GenerateFailureKind; retryable: boolean; retryAfterMs: number | null; code?: string | null },
      attempt: number,
    ): Promise<'spend' | 'free' | 'recovered' | 'stop'> => {
      if (signal?.aborted || !failure.retryable) return 'stop';
      if (options.fromComposerQueue && !generateCursorOwner(lastEventId)) {
        return await recoverPersistedTurn() ? 'recovered' : 'stop';
      }
      const now = Date.now();
      if (failure.kind === 'turn_in_progress') {
        turnInProgressSince ??= now;
        if (now - turnInProgressSince >= TURN_IN_PROGRESS_MAX_WAIT_MS) {
          turnInProgressExhausted = true;
          return 'stop';
        }
        turnInProgressTries += 1;
        if (turnInProgressTries === 1) options.onActivity?.(TURN_IN_PROGRESS_ACTIVITY);
        // Never a tight re-POST loop: each POST parks a server follower.
        const floorMs = Math.min(15_000, 2_000 * 2 ** (turnInProgressTries - 1));
        const delay = retryDelay(turnInProgressTries, Math.max(failure.retryAfterMs ?? 0, floorMs));
        const remaining = TURN_IN_PROGRESS_MAX_WAIT_MS - (now - turnInProgressSince);
        await sleep(resumeOnly ? Math.min(delay, remaining) : delay);
        if (signal?.aborted) return 'stop';
        if (resumeOnly && Date.now() - turnInProgressSince >= TURN_IN_PROGRESS_MAX_WAIT_MS) return 'stop';
        if (await recoverPersistedTurn()) return 'recovered';
        return 'free';
      }
      if (failure.kind === 'restarting') {
        restartingSince ??= now;
        const remaining = RESTART_MAX_WAIT_MS - (now - restartingSince);
        if (remaining > 0) {
          if (!restartNotified) {
            restartNotified = true;
            options.onActivity?.(RESTARTING_ACTIVITY);
          }
          restartTries += 1;
          // An explicit `server_restarting` (graceful drain) is authoritative:
          // the old process still answers health while it drains, so a
          // healthy first probe proves nothing. Wait at least Retry-After,
          // backing off 3 → 6 → 12 → 15 s, and retry without spending an
          // attempt until the restart budget ends.
          const explicitRestart = String(failure.code || '').toLowerCase() === 'server_restarting';
          const firstDelayMs = explicitRestart
            ? Math.max(failure.retryAfterMs ?? 0, Math.min(15_000, RESTART_POLL_INTERVAL_MS * 2 ** (restartTries - 1)))
            : failure.retryAfterMs;
          const live = await this.waitForBackendLive({ firstDelayMs, maxWaitMs: remaining, signal });
          if (live === 'aborted' || signal?.aborted) return 'stop';
          if (await recoverPersistedTurn()) return 'recovered';
          // Code-less gateway status: free only when the backend was really
          // down and came back. Up at the very first poll (not a restart
          // after all) or still down at the end of the budget: this retry
          // spends a transport attempt.
          if (live === 'ready' || (explicitRestart && live === 'first')) return 'free';
          return attempt < MAX_CONNECT_ATTEMPTS ? 'spend' : 'stop';
        }
        // Restart budget exhausted: the transport budget decides.
      }
      if (failure.kind === 'rate_limited') {
        rateLimitedRetries += 1;
        if (rateLimitedRetries > MAX_RATE_LIMITED_RETRIES) return 'stop';
      }
      if (attempt >= MAX_CONNECT_ATTEMPTS) return 'stop';
      const delay = retryDelay(attempt, failure.retryAfterMs);
      console.warn(`[ai-stream] ${failure.kind} on attempt ${attempt}/${MAX_CONNECT_ATTEMPTS} — retrying in ${delay}ms`);
      await sleep(delay);
      return signal?.aborted ? 'stop' : 'spend';
    };

    for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt++) {
      if (signal?.aborted) { onError(new Error('Request aborted')); return; }
      // Hard stop for free retries (each one already waits ≥ 2 s).
      if (++loopGuard > 400) break;
      // Total time waiting for response headers, across attempts.
      const connectRemainingMs = GENERATE_TOTAL_CONNECT_BUDGET_MS - connectSpentMs;
      if (connectRemainingMs <= 0) break;
      // Right after a connect timeout the server may hold this POST as a
      // silent follower of the live turn: outlive that wait once instead of
      // stacking one more follower.
      const connectMs = Math.min(
        connectTimedOutLastAttempt ? GENERATE_FOLLOWER_CONNECT_MS : GENERATE_STREAM_CONNECT_MS,
        connectRemainingMs,
      );
      connectTimedOutLastAttempt = false;

      try {
        // A negotiated replay never inherits a body, content type or redirect
        // policy from the mutation, including on free retries or token expiry.
        const replayRequest: GenerateReplay | null = replay;
        const config: RequestInit = replayRequest
          ? { method: 'GET', cache: 'no-store', redirect: 'error' }
          : baseConfig;
        const requestHeaders = new Headers(config.headers);
        // Leftover: fresh POST must not send Last-Event-ID (would resume a prior turn).
        if (loopGuard > 1 && !resumeOnly && !options.fromComposerQueue && options.isTurnAccepted?.()) {
          requireExistingStream();
        }
        const extraHeaders = attempt === 1 && !hasAgentActivity && !resumeOnly ? freshGenerateHeaders() : fetchResumeHeaders(lastEventId);
        const resumeOwner = generateCursorOwner(extraHeaders['Last-Event-ID']);
        // No fresh POST after the first tool/permission frame, even on
        // "free" retries that did not consume the first attempt.
        if ((hasAgentActivity && !extraHeaders['Last-Event-ID']) || (resumeOnly && !resumeOwner)
          || (replayRequest && replayPosition(replayRequest.owner, lastEventId) == null)) {
          deliverStreamError(generateError('transport'));
          return;
        }
        // From the first dispatch onward the queue can only read history
        // or follow this exact stream. Even a free retry must carry its cursor.
        if (options.fromComposerQueue) resumeOnly = true;
        for (const [key, value] of Object.entries(extraHeaders)) requestHeaders.set(key, value);
        const connectStartedAt = Date.now();
        let response: Response;
        try {
          response = await withTimeout(
            (connectSignal) => this.authenticatedFetch(replayRequest?.url ?? url, {
              ...config,
              headers: requestHeaders,
              signal: connectSignal,
            }, Boolean(replayRequest) || options.fromComposerQueue),
            {
              ms: connectMs,
              signal,
              createError: () => createGenerateStreamStallError("connect"),
            },
          );
        } finally {
          connectSpentMs += Date.now() - connectStartedAt;
        }
        if (signal?.aborted) { onError(new Error('Request aborted')); return; }

        if (!response.ok) {
          let details: any = {};
          try { details = await response.json(); } catch { }
          if (!details || typeof details !== 'object') details = {};
          const message = String(details.message || details.error || '');

          try {
            if (typeof window !== 'undefined' && message && (/free (monthly|daily)/.test(message.toLowerCase()))) {
              window.dispatchEvent(new CustomEvent('open-upgrade-modal', { detail: { message } }));
            }
          } catch (e) {
            console.warn('Failed to dispatch open-upgrade-modal event', e);
          }

          const retryAfterMs = parseRetryAfterMs(getResponseHeader(response, 'retry-after'), details);
          const err = attachGenerateHttpError(response.status, details, retryAfterMs);

          // Empty-body 503 / connection_unavailable / quota / provider /
          // conflict stop Pensando now. CSRF 403 is force-refreshed once in
          // authenticatedFetch and must not land here as a spent attempt.
          const retriable = shouldRetryGenerateHttp(response.status, details, {
            hasDeliveredAnyContent,
            hasResumeCursor: Boolean(lastEventId),
          });
          if (retriable) {
            lastError = err;
            const next = await planRetry(err, attempt);
            if (next === 'recovered') { streamFinished = true; onClose(); return; }
            if (next === 'free') { attempt--; continue; }
            if (next === 'spend') continue;
          }
          throw err;
        }

        if (signal?.aborted) throw new Error('Request aborted');

        // Surface a silent paid→free model fallback (header set by the
        // backend chargeCredits middleware) before we start streaming tokens.
        notifyFreeIaFallback(response);

        // The server only opts in after accepting a personal chat turn.
        // Keep old servers and scoped POST followers on their existing path.
        // Once advertised, even a bad response must not trigger a fresh turn.
        if (replayRequest || getResponseHeader(response, 'x-stream-replay') === 'get') {
          requireExistingStream();
          replay = readGenerateReplay(url, data.chatId, response, replayRequest);
          if (!replay) {
            void response.body?.cancel().catch(() => {});
            deliverStreamError(generateError('transport'));
            return;
          }
        }
        const responseStreamId = getResponseHeader(response, 'x-stream-id');
        const responseCursor = getResponseHeader(response, 'x-stream-cursor');
        const streamOwner = resumeOwner || responseStreamId || generateCursorOwner(responseCursor);
        if (streamOwner && ((responseStreamId && responseStreamId !== streamOwner)
          || (responseCursor && generateCursorOwner(responseCursor) !== streamOwner))) {
          requireExistingStream();
          void response.body?.cancel().catch(() => {});
          deliverStreamError(generateError('transport'));
          return;
        }
        // A reconnect header describes the server head, including bytes
        // this reader has not received. Only complete frames advance our cursor.
        if (!lastEventId) {
          if (responseCursor) {
            lastEventId = responseCursor;
          } else if (responseStreamId) {
            lastEventId = `${responseStreamId}:0`;
          }
        }

        const reader = response.body?.getReader();
        if (!reader) throw new Error('Response body is not readable');

        // A search or browser action can legitimately take many heartbeats.
        // Keep reading live frames while ONE read-only receipt check runs.
        // A comment alone neither advances the cursor nor restarts that GET.
        type Probe = { controller: AbortController; result: Promise<boolean>; commit?: () => boolean }
        let probe: Probe | undefined;
        let checking = false;
        const discardProbe = () => {
          probe?.controller.abort();
          probe = undefined;
        };
        const checkHeartbeat = () => {
          const check = options.tryRecoverPersistedTurn;
          if (!check || probe || checking || signal?.aborted || batchBuffer.trim() ||
              !shouldRecoverOnKeepalive({ hasDeliveredAnyContent, streamFailed: false })) return;
          const controller = new AbortController();
          const { signal: pending } = controller;
          checking = true;
          const result = Promise.resolve().then(() => !pending.aborted && !signal?.aborted && check({
            attempts: 1, signal: pending,
            defer: commit => { if (probe?.controller === controller) probe.commit = commit; },
          })).catch(() => false).finally(() => { checking = false; });
          probe = { controller, result };
        };
        const nextFrame = () => {
          const incoming = reader.read();
          const active = probe;
          if (!active) return incoming;
          return Promise.race([incoming, active.result]).then(result => {
            if (typeof result !== 'boolean') return result;
            if (probe !== active || signal?.aborted) return incoming;
            let accepted = result;
            if (accepted && active.commit) {
              try { accepted = active.commit() } catch { accepted = false }
            }
            discardProbe();
            return accepted ? null : incoming;
          });
        };

        const decoder = new TextDecoder('utf-8');
        // Sticky cross-read buffer — TCP packetization can split a single
        // SSE frame (`data: ...\n\n`) across two reader.read() calls, and
        // `[DONE]` / `replace` events arriving on the boundary used to be
        // dropped because we re-`split('\n\n')`-ed every chunk in isolation.
        // We now accumulate raw bytes and only consume up to the last
        // observed `\n\n`, leaving any partial trailing frame for the next
        // iteration.
        let frameBuffer = '';
        // Armed by a contentless [DONE]: break out of the read loop so the
        // outer attempt loop reconnects (mirrors the abrupt-close retry).
        let retryEmptyStream = false;
        // A retryable SSE error frame before any content: 'spend' / 'free'
        // re-POSTs via the outer attempt loop (see planRetry).
        let sseErrorRetry: 'spend' | 'free' | null = null;
        let doneMessageSeen = false;
        let processedChunks = 0;
        const batchProcessingDelay = 20;
        let lastProcessTime = Date.now();

        // Replay always uses lastEventId, advanced for every accepted frame.
        // Coalesce only uninterrupted synchronous text. Persist before any
        // callback or yield, including an unpainted tail before the next read.
        let pendingCursor: string | null = null;
        const persistCursor = () => {
          const id = pendingCursor;
          pendingCursor = null;
          if (!id || !data.chatId) return;
          try {
            if (typeof sessionStorage !== "undefined") {
              sessionStorage.setItem(`siragpt:lastEventId:${data.chatId}`, id);
            }
          } catch { /* quota / private mode */ }
        };
        const flushBatch = () => {
          persistCursor();
          clearFlushTimer();
          if (batchBuffer.trim()) {
            onData(batchBuffer);
            hasDeliveredAnyContent = true;
            batchBuffer = '';
            lastProcessTime = Date.now();
          }
        };

        while (true) {
          let done: boolean
          let value: Uint8Array | undefined
          try {
            if (signal?.aborted) throw new Error('Request aborted')
            const frame = await readWithIdle(nextFrame, {
              idleMs: GENERATE_STREAM_IDLE_MS,
              signal,
            })
            if (signal?.aborted) throw new Error('Request aborted')
            if (frame === null) {
              streamFinished = true;
              try { void Promise.resolve(reader.cancel()).catch(() => {}) } catch { /* already closed */ }
              onClose();
              return;
            }
            ;({ done, value } = frame)
          } catch (idleErr: any) {
            discardProbe();
            // Retain every complete frame before the transport drops, even
            // when the 40 ms paint timer has not fired yet.
            if (!signal?.aborted) flushBatch();
            if (signal?.aborted || isGenerateStreamStall(idleErr)) {
              try { void Promise.resolve(reader.cancel()).catch(() => {}) } catch { /* already closed */ }
            }
            throw idleErr
          }
          if (done) {
            discardProbe();
            flushBatch();
            if (liveTailOnly && !doneMessageSeen) {
              await recoverDegradedStream();
              return;
            }
            if (!hasDeliveredAnyContent && options.tryRecoverPersistedTurn) {
              try {
                if (await options.tryRecoverPersistedTurn()) {
                  streamFinished = true;
                  onClose();
                  return;
                }
              } catch { /* persist poll failed; fall through */ }
            }
            const emptyAction = decideEmptyGenerateStreamAction({
              seenDone: doneMessageSeen,
              hasDeliveredAnyContent,
              persistedAssistant: false,
              hasResumeCursor: Boolean(lastEventId),
            });
            if (emptyAction === "close") {
              streamFinished = true;
              onClose();
              return;
            }
            if (!doneMessageSeen && lastEventId && attempt < MAX_CONNECT_ATTEMPTS) {
              const delay = retryDelay(attempt);
              console.warn(`[ai-stream] stream ended before [DONE] on attempt ${attempt}/${MAX_CONNECT_ATTEMPTS} — resuming in ${delay}ms`);
              await sleep(delay);
              lastError = generateError('transport', 'El stream terminó antes de completar la respuesta.');
              break;
            }
            if (!doneMessageSeen) {
              deliverStreamError(generateError('transport', 'El stream terminó antes de completar la respuesta.'));
              return;
            }
            if (!hasDeliveredAnyContent) {
              // Persist poll already ran. Do not spend the 3–4 min
              // reconnect budget on a contentless [DONE].
              if (emptyAction === "retry" && attempt < MAX_CONNECT_ATTEMPTS && Boolean(lastEventId)) {
                const delay = retryDelay(attempt);
                console.warn(`[ai-stream] empty stream on attempt ${attempt}/${MAX_CONNECT_ATTEMPTS} — auto-reconnecting in ${delay}ms`);
                await sleep(delay);
                lastError = generateError('empty');
                break;
              }
              reportTurn('empty_close', 'El stream cerró sin contenido');
              streamFinished = true;
              onClose();
              return;
            }
            streamFinished = true;
            onClose();
            return;
          }

          frameBuffer = (frameBuffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
          const lastBoundary = frameBuffer.lastIndexOf('\n\n');
          // A split event already belongs to the live response. Do not
          // replace it while waiting for the rest of its bytes.
          if (probe && frameBuffer.slice(lastBoundary === -1 ? 0 : lastBoundary + 2).trim()) discardProbe();
          if (lastBoundary === -1) continue;
          const consumable = frameBuffer.slice(0, lastBoundary);
          frameBuffer = frameBuffer.slice(lastBoundary + 2);
          const lines = consumable.split('\n\n');

          let checkOnIdle = false;
          for (const line of lines) {
            if (signal?.aborted) break;
            const eventLines = line.split(/\r?\n/);
            let eventId: string | null = null;
            let dataLine: string | null = null;
            let isKeepalive = false;
            for (const eventLine of eventLines) {
              if (eventLine.startsWith('id:')) {
                eventId = eventLine.substring(3).trim();
              } else if (eventLine.startsWith('data:')) {
                dataLine = eventLine.slice(5).replace(/^ /, '');
              } else if (isSseKeepaliveComment(eventLine)) {
                isKeepalive = true;
              }
            }
            if (dataLine != null) {
              checkOnIdle = false;
              if (probe) discardProbe();
            }
            if (eventId && dataLine != null) {
              if ((streamOwner && generateCursorOwner(eventId) !== streamOwner)
                || (replay && replayPosition(replay.owner, eventId) == null)) {
                persistCursor();
                requireExistingStream();
                flushBatch();
                void reader.cancel().catch(() => {});
                deliverStreamError(generateError('transport'));
                return;
              }
              if (consumedEvents.has(eventId)) continue;
              consumedEvents.add(eventId);
              lastEventId = eventId;
              pendingCursor = eventId;
            }
            if (dataLine == null) {
              if (isKeepalive) checkOnIdle = true;
              continue;
            }
            const payload = dataLine;
            lastTurnActivityAt = Date.now();
            // Sentinel the backend emits at the very end of every stream,
            // including error / recovered cases. Flush pending buffer,
            // close, and return — anything after is a leftover from a
            // broken proxy or a retransmit.
            if (payload === '[DONE]') {
              flushBatch();
              doneMessageSeen = true;
              if (!hasDeliveredAnyContent && options.tryRecoverPersistedTurn) {
                try {
                  if (await options.tryRecoverPersistedTurn()) {
                    streamFinished = true;
                    onClose();
                    return;
                  }
                } catch { /* persist poll failed; still close — [DONE] is terminal */ }
              }
              if (options.fromComposerQueue && !hasDeliveredAnyContent) {
                deliverStreamError(generateError('unconfirmed'));
                return;
              }
              const doneAction = decideEmptyGenerateStreamAction({
                seenDone: true,
                hasDeliveredAnyContent,
                persistedAssistant: false,
                hasResumeCursor: Boolean(lastEventId),
              });
              // [DONE] is emitted after persist. Never spend the reconnect
              // budget on a contentless terminator — recover or close now.
              if (doneAction !== "retry" || hasDeliveredAnyContent || !lastEventId) {
                if (!hasDeliveredAnyContent) reportTurn('empty_close', 'El stream cerró sin contenido');
                streamFinished = true;
                onClose();
                return;
              }
              if (attempt < MAX_CONNECT_ATTEMPTS) {
                try { await reader.cancel(); } catch { /* already closed */ }
                const delay = retryDelay(attempt);
                console.warn(`[ai-stream] contentless [DONE] on attempt ${attempt}/${MAX_CONNECT_ATTEMPTS} — auto-reconnecting in ${delay}ms`);
                await sleep(delay);
                lastError = generateError('empty');
                retryEmptyStream = true;
                break;
              }
              streamFinished = true;
              onClose();
              return;
            }
            try {
              const jsonData = JSON.parse(payload);
              if ((jsonData.type !== 'text_delta' && jsonData.type !== 'token')
                || jsonData.replace || typeof jsonData.content !== 'string' || !jsonData.content) persistCursor();
              if (jsonData.type === 'stream_resume_degraded') {
                // A warning on the intact socket is not a terminal error.
                liveTailOnly = true;
                requireExistingStream();
                continue;
              }
              if (jsonData.type === 'error' && jsonData.error === 'stream_resume_degraded') {
                flushBatch();
                void reader.cancel().catch(() => {});
                await recoverDegradedStream();
                return;
              }
              if (jsonData.type === 'turn_stopped' && jsonData.stoppedByUser === true) {
                // Stop is terminal even with no tokens. A lost final sentinel
                // must not turn an intentional cancellation into a new POST.
                flushBatch();
                streamFinished = true;
                options.onTurnStopped?.();
                onClose();
                return;
              }
              if (jsonData.replace && typeof jsonData.content === 'string') {
                flushBatch();
                if (options.onReplace) {
                  options.onReplace(jsonData.content);
                }
                // A replay usually sends text_delta followed by a matching
                // snapshot. Keep Safari's onData fallback for a lone snapshot
                // without appending a second copy to an already painted reply.
                if (jsonData.type === 'duplicate_turn_replay' ? !hasDeliveredAnyContent : !options.onReplace) {
                  onData(jsonData.content);
                }
                hasDeliveredAnyContent = true;
                lastProcessTime = Date.now();
              } else if (
                (jsonData.type === 'text_delta' || jsonData.type === 'token' || jsonData.content)
                && typeof jsonData.content === 'string'
                && jsonData.content
              ) {
                batchBuffer += jsonData.content;
                processedChunks++;

                const timeSinceLastProcess = Date.now() - lastProcessTime;
                const shouldProcess =
                  batchBuffer.length >= 150 ||
                  timeSinceLastProcess >= batchProcessingDelay ||
                  jsonData.content.includes('\n');

                if (shouldProcess) flushBatch();
                else if (!flushTimer) {
                  flushTimer = setTimeout(() => {
                    flushTimer = null;
                    if (!streamFinished && !terminalErrorDelivered && !signal?.aborted) flushBatch();
                  }, 40);
                }
              } else if (jsonData.type === 'github_connection_required') {
                const handoff = parseGithubConnectionPayload(jsonData);
                if (handoff && handoff.chatId === data.chatId) options.onGithubConnectionRequired?.(handoff);
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'coding_workspace') {
                const workspace = parseCodingWorkspacePayload(jsonData);
                if (workspace && workspace.chatId === data.chatId) options.onCodingWorkspace?.(workspace);
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'computer_navigate' && typeof jsonData.url === 'string') {
                // A tool (transcribe_url behind a login) opened a page in the
                // chat computer: show that panel so the user can sign in.
                const target = publicLink(jsonData.url)
                if (target && data.chatId && (!jsonData.chatId || jsonData.chatId === data.chatId)) {
                  emitComputerNavigate({ url: target, conversationId: data.chatId, tool: typeof jsonData.tool === 'string' ? jsonData.tool : undefined })
                }
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'coding_preview_ready') {
                const preview = parseCodingPreviewPayload(jsonData);
                if (preview && preview.chatId === data.chatId) options.onCodingPreviewReady?.(preview);
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'request_brief') {
                const brief = parseRequestBriefPayload(jsonData.brief)
                if (brief && options.onRequestBrief) options.onRequestBrief(brief)
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'intent.clarify_options' && typeof jsonData.question === 'string') {
                if (options.onClarifyOptions) {
                  const clarifyOptions = Array.isArray(jsonData.options)
                    ? jsonData.options
                      .map((o: unknown) => (o && typeof o === 'object' && typeof (o as { label?: unknown }).label === 'string' ? { label: (o as { label: string }).label } : null))
                      .filter((o: { label: string } | null): o is { label: string } => Boolean(o))
                    : []
                  options.onClarifyOptions({
                    question: jsonData.question,
                    options: clarifyOptions,
                    ...(typeof jsonData.source === 'string' ? { source: jsonData.source } : {}),
                  })
                }
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'computer_login_handoff') {
                consumeLoginHandoffSse(jsonData)
                lastProcessTime = Date.now();
              } else if ((jsonData.type === 'activity' || jsonData.type === 'stage')
                && (jsonData.text || jsonData.label || (jsonData.type === 'stage' && typeof jsonData.stageId === 'string' && jsonData.stageId))) {
                // A stage v3 progress / result frame may carry no label: it
                // still updates or settles its row (the reducer keeps the label).
                if (options.onActivity) {
                  options.onActivity(String(jsonData.text || jsonData.label || ''), jsonData);
                }
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'reasoning_delta' && typeof jsonData.reasoning === 'string') {
                // Chain-of-thought delta (ThinkingTrace). Deliberately keyed
                // `reasoning` (not `content`) so legacy parsers ignore it.
                if (options.onReasoning) options.onReasoning(jsonData.reasoning);
                lastProcessTime = Date.now();
              } else if (jsonData.type === 'reasoning_done') {
                if (options.onReasoningDone) {
                  options.onReasoningDone(typeof jsonData.durationMs === 'number' ? jsonData.durationMs : 0);
                }
              } else if (jsonData.type === 'tool_call_delta') {
                if (options.onToolCall) {
                  options.onToolCall({
                    index: typeof jsonData.index === 'number' ? jsonData.index : 0,
                    ...(jsonData.name ? { name: jsonData.name } : {}),
                    ...(jsonData.argsDelta ? { argsDelta: jsonData.argsDelta } : {}),
                  });
                }
              } else if (typeof jsonData.type === 'string' && AGENT_STREAM_EVENT_TYPES.has(jsonData.type)) {
                // Agent harness typed frames (tool_call_start / tool_executing /
                // tool_result / permission_request / permission_resolved /
                // agent_done) — ordered by seq/blockIndex in the store.
                if (!hasAgentActivity) {
                  hasAgentActivity = true;
                  options.onAgentActivity?.();
                }
                if (options.onAgentEvent) {
                  options.onAgentEvent(jsonData as AgentStreamEvent);
                }
              } else if (jsonData.type === 'usage') {
                // Real token usage (+ optional USD cost) for the Worked Summary.
                const usage = normalizeAIUsageFrame(jsonData)
                if (usage && options.onUsage) options.onUsage(usage)
              } else if (jsonData.type === 'web_sources' && Array.isArray(jsonData.sources)) {
                // ChatGPT-style searched-sources frame. Surface to the UI
                // so it can render the "Fuentes" chip + Activity panel.
                if (options.onSources) {
                  options.onSources({
                    provider: jsonData.provider,
                    query: jsonData.query,
                    elapsedMs: jsonData.elapsedMs,
                    sources: jsonData.sources,
                    ...(jsonData.readerCoverage ? { readerCoverage: jsonData.readerCoverage } : {}),
                  });
                }
              } else if (jsonData.type === 'memory' && Array.isArray(jsonData.items)) {
                // Autonomous-memory frame: the turn decided to recall stored
                // facts. Surface them so the UI shows the "MEMORIA" section.
                if (options.onMemory) {
                  options.onMemory({
                    reason: jsonData.reason,
                    items: jsonData.items,
                  });
                }
              } else if (jsonData.error || jsonData.type === 'error') {
                // When the backend recovered the turn with a localized
                // fallback message, we've already delivered a useful
                // reply to the user — don't surface a red toast on top.
                if (jsonData.recovered) {
                  console.warn('[ai-stream] recovered from provider error:', jsonData.error);
                } else {
                  // Preserve the already-buffered tail before surfacing the
                  // terminal error. Returning here is essential: a later
                  // [DONE]/reader close must not turn fail into complete.
                  flushBatch();
                  const userFacing = String(jsonData.message || jsonData.error || '');
                  // The frame's own `status` matters: the token-budget
                  // preflight sends 402 quota / 413 context overflow here.
                  const frameStatus = Number(jsonData.status);
                  const frameDecision = classifyGenerateFailure({
                    status: Number.isFinite(frameStatus) && frameStatus > 0 ? frameStatus : null,
                    code: jsonData.code,
                    error: jsonData.error,
                    message: sanitizeStreamError(userFacing),
                    retryable: jsonData.retryable,
                    retryAfterMs: parseRetryAfterMs(null, jsonData),
                    upgradeRequired: jsonData.upgradeRequired,
                  });
                  const frameError = decorateGenerateError(new Error(frameDecision.userMessage), frameDecision);
                  // Another replica can have a durable prefix but no local
                  // subscriber. Wait under the live-turn budget and reconnect
                  // only to the same stream, retaining its inclusive replay ids.
                  if (jsonData.error === 'stream_resume_pending' || frameDecision.code === 'stream_resume_pending') {
                    requireExistingStream();
                    void reader.cancel().catch(() => {});
                    if (resumeOwner && !eventId && jsonData.type === 'error' && jsonData.error === 'stream_resume_pending'
                      && (jsonData.code == null || jsonData.code === jsonData.error)
                      && (jsonData.chatId == null || jsonData.chatId === data.chatId)
                      && (jsonData.retryable === undefined || jsonData.retryable === true)
                      && jsonData.status == null && frameDecision.kind === 'transport' && frameDecision.retryable) {
                      lastError = frameError;
                      const wait = planRetry({ ...frameDecision, kind: 'turn_in_progress' }, attempt);
                      await settledOrAborted(wait, signal);
                      if (signal?.aborted) {
                        deliverStreamError(Object.assign(new Error('Request aborted'), { name: 'AbortError' }));
                        return;
                      }
                      const next = await wait;
                      if (next === 'recovered') { streamFinished = true; onClose(); return; }
                      if (next === 'free') { sseErrorRetry = next; break; }
                    }
                    deliverStreamError(frameError);
                    return;
                  }
                  // Explicitly retryable (capacity, restart, turn still
                  // running) and nothing painted yet: re-POST fresh. After
                  // content it is terminal.
                  if (jsonData.retryable === true && frameDecision.retryable && !hasDeliveredAnyContent && !hasAgentActivity && !resumeOnly) {
                    try { await reader.cancel('retry'); } catch { /* already closed */ }
                    lastError = frameError;
                    lastEventId = null;
                    consumedEvents.clear();
                    batchBuffer = '';
                    const next = await planRetry(frameDecision, attempt);
                    if (next === 'recovered') { streamFinished = true; onClose(); return; }
                    if (next === 'spend' || next === 'free') {
                      sseErrorRetry = next;
                      break;
                    }
                  }
                  deliverStreamError(frameError);
                  try { await reader.cancel('stream error'); } catch { /* already closed */ }
                  return;
                }
              }
            } catch (e) {
              persistCursor();
              console.warn('Failed to parse streaming data:', e);
            }
          }
          persistCursor();
          if (retryEmptyStream || sseErrorRetry) break; // reconnect via the outer attempt loop
          // A proxy can deliver the ping, sources and reply in one read.
          if (checkOnIdle && !frameBuffer.trim()) checkHeartbeat();
        }
        if (sseErrorRetry === 'free') attempt--;
      } catch (error: any) {
        lastError = error;
        clearFlushTimer();
        if (signal?.aborted) {
          deliverStreamError(error);
          return;
        }
        if (liveTailOnly) {
          await recoverDegradedStream();
          return;
        }

        // Transport-layer network failure BEFORE any content reached
        // the user? Reconnect with exponential backoff. "Failed to
        // fetch" (TypeError) is the most common one — happens when the
        // backend SSE socket drops mid-handshake, the wifi/network
        // hiccups, or a reverse proxy returns nothing.
        // Safari/Cloudflare also abort the fetch as AbortError without
        // aborting our Stop controller — retry that, don't freeze Pensando.
        const isBrowserAbort = error?.name === 'AbortError';
        // An HTTP failure we already classified is never a network error.
        const isClassifiedHttp = typeof error?.kind === 'string' && typeof error?.status === 'number';
        const isNetworkError = !isClassifiedHttp && (isBrowserAbort
          || error?.name === 'TypeError'
          || isGenerateStreamStall(error)
          || /fetch failed|failed to fetch|network|socket|ECONN|ETIMEDOUT|ENOTFOUND|empty model stream|520|stream stalled|stream connect timeout/i.test(error?.message || ''));
        if (error?.code === 'stream_connect_timeout') connectTimedOutLastAttempt = true;
        const canResume = Boolean(lastEventId);
        // A transport cut with nothing painted usually means the backend
        // already persisted the reply (the run keeps going detached). Ask for
        // it BEFORE spending a reconnect slot — that is what turns minutes of
        // Pensando into about a second.
        if (isNetworkError && !hasDeliveredAnyContent && options.tryRecoverPersistedTurn) {
          try {
            if (await options.tryRecoverPersistedTurn()) {
              streamFinished = true;
              onClose();
              return;
            }
          } catch { /* not persisted yet — keep reconnecting */ }
        }
        // Cookie/CSRF transport reconnect: first-byte Failed to fetch
        // (and mid-stream resume WITH a cursor) stay retryable.
        // User Stop (signal.aborted) already returned above. HTTP 503
        // connection_unavailable is handled in the !response.ok path.
        if (isNetworkError && options.fromComposerQueue && !generateCursorOwner(lastEventId)) {
          deliverStreamError(generateError('unconfirmed'));
          return;
        }
        if (isNetworkError && attempt < MAX_CONNECT_ATTEMPTS && (canResume || !hasDeliveredAnyContent)
          && (canResume || !hasAgentActivity)) {
          const delay = retryDelay(attempt);
          console.warn(`[ai-stream] network error on attempt ${attempt}/${MAX_CONNECT_ATTEMPTS}: "${error.message}" — ${canResume ? 'resuming' : 'reconnecting'} in ${delay}ms`);
          await sleep(delay);
          continue;
        }

        console.error('API stream failed:', error);
        // Convert raw "Failed to fetch" into a human-friendly message.
        if (isNetworkError && !hasDeliveredAnyContent) {
          deliverStreamError(generateError('transport', 'No se pudo conectar con el modelo después de varios intentos. Verifica tu conexión o reintenta en unos segundos.'));
          return;
        }
        deliverStreamError(isNetworkError ? generateError('transport', 'La conexión con el modelo se cortó antes de terminar la respuesta. Vuelve a intentarlo.') : error);
        return;
      }
    }

    // Fallthrough: loop exited without a successful return. This path
    // is taken when all attempts ended in retriable HTTP errors or
    // empty streams — surface the last captured error to the UI with
    // a clean message.
    if (lastError) {
      if (!hasDeliveredAnyContent && options.tryRecoverPersistedTurn) {
        try {
          if (await options.tryRecoverPersistedTurn()) {
            streamFinished = true;
            onClose();
            return;
          }
        } catch { /* fall through to the error below */ }
      }
      // The last failure's kind decides the copy (never a raw «HTTP nnn»).
      deliverStreamError(withGenerateFailure(lastError));
    }
  }
  /** What a message wants with a picture, read by the model the person picked. Null when it did not answer. */
  async pictureIntent(
    data: { prompt: string; provider: string; model: string; chatId?: string; repliedId?: string; attachedIds?: string[] },
    signal?: AbortSignal,
  ): Promise<PictureVerdict | null> {
    try {
      const said = await this.request('/ai/intent/picture', {
        method: 'POST', body: JSON.stringify(data), signal, timeoutMs: 8000, maxRetries: 0, suppressFailureLog: true,
      });
      return said?.kind ? said : null;
    } catch {
      return null;
    }
  }

  async generateImage(
    // Without a model, the server picks an active one that can do the job.
    data: { prompt: string; chatId?: string; streamId?: string; provider?: string; model?: string; fileId?: string; referenceFileIds?: string[]; operation?: 'generate' | 'edit' | 'reframe'; background?: 'transparent'; aspectRatio?: string; quality?: string; imageCount?: number; selection?: { kind?: string; x: number; y: number; width: number; height: number }; maskDataUrl?: string; replyToImage?: boolean },
    options: { signal?: AbortSignal } = {},
  ) {
    const timeoutMs = 210000;
    const imageRequestStartedAt = Date.now();
    const requestPromise = this.request('/ai/generate-image', {
      method: 'POST',
      body: JSON.stringify(data.model ? pinGenerateRequest(data) : data),
      signal: options.signal,
      // Image generation routinely takes 60-180s (gpt-image-2, Seedream,
      // Imagen). The backend enforces its own 200s deadline and answers
      // with a real result or error by then — waiting 210s (> 200s)
      // guarantees that verdict arrives within a single attempt instead
      // of the client aborting at 180s while the server is still working.
      timeoutMs: 210000,
      // Never auto-retry: a retried generation is a NEW paid generation
      // (3x provider spend) and 3x the wait. On timeout the caller falls
      // back to waitForGeneratedImage(), which picks up the image the
      // backend persists to the chat.
      maxRetries: 0,
      suppressFailureLog: true,
    });
    const response = await this.resolveImageRequestWithChatRecovery(requestPromise, {
      chatId: data.chatId,
      sinceMs: imageRequestStartedAt,
      signal: options.signal,
      timeoutMs,
    });
    // El backend ahora envía cabeceras 200 al inicio (para no morir
    // en el proxy de 30 s) y, si la generación falla después, devuelve
    // `{ error, code }` con status 200. Sin esta comprobación, la UI
    // trataría el fallo como éxito.
    if (response && typeof response === 'object' && (response as any).error) {
      const err: any = new Error((response as any).error);
      err.code = (response as any).code;
      throw err;
    }
    return response;
  }

  private async resolveImageRequestWithChatRecovery(
    requestPromise: Promise<any>,
    options: { chatId?: string; sinceMs: number; signal?: AbortSignal; timeoutMs: number },
  ): Promise<any> {
    const chatId = String(options.chatId || '').trim();
    if (!chatId) return requestPromise;

    let requestSettled = false;
    const trackedRequest = requestPromise.finally(() => {
      requestSettled = true;
    });

    const edgeRecoveryDelayMs = Math.min(31_000, Math.max(0, options.timeoutMs - 1_000));
    const recoveryPromise = (async () => {
      await new Promise((resolve) => setTimeout(resolve, edgeRecoveryDelayMs));
      if (requestSettled || options.signal?.aborted) return null;

      const outcome = await this.waitForGeneratedImage(chatId, options.sinceMs, {
        signal: options.signal,
        timeoutMs: Math.max(1_000, options.timeoutMs - edgeRecoveryDelayMs),
        intervalMs: 2000,
      });

      if (outcome === 'image') return { recoveredFromChat: true as const };
      if (outcome === 'error') {
        return {
          error: 'No se pudo generar la imagen. Inténtalo de nuevo.',
          code: 'image_generation_failed',
        };
      }
      return null;
    })();

    try {
      return await Promise.race([
        trackedRequest,
        recoveryPromise.then((recovered) => recovered ?? trackedRequest),
      ]);
    } catch (error: any) {
      const status = Number(error?.status ?? error?.statusCode);
      const message = String(error?.message || '');
      const isTimeout = status === 408 || /timed out|timeout/i.test(message);
      if (!isTimeout) throw error;

      const finalOutcome = await this.waitForGeneratedImage(chatId, options.sinceMs, {
        signal: options.signal,
        timeoutMs: 15_000,
        intervalMs: 2_000,
      });
      if (finalOutcome === 'image') return { recoveredFromChat: true as const };
      if (finalOutcome === 'error') {
        return {
          error: 'No se pudo generar la imagen. Inténtalo de nuevo.',
          code: 'image_generation_failed',
        };
      }

      const friendly: any = new Error('La generación de imagen tardó demasiado. Inténtalo de nuevo o baja la calidad/cantidad.');
      friendly.status = 408;
      friendly.statusCode = 408;
      friendly.code = 'image_generation_timeout';
      throw friendly;
    }
  }

  // El Load Balancer de la Reserved VM corta la petición a los ~30s, pero el
  // backend sigue generando y persiste la imagen (o un mensaje de error) en el
  // chat. Cuando el POST se corta, sondeamos el chat hasta que aparezca un
  // mensaje del asistente con una imagen posterior a `sinceMs` (o se agote el
  // tiempo). Devuelve 'image' si la imagen está lista, 'error' si el backend
  // persistió un fallo, o 'timeout' si se agotó el tiempo / se canceló.
  async waitForGeneratedImage(
    chatId: string,
    sinceMs: number,
    options: { signal?: AbortSignal; timeoutMs?: number; intervalMs?: number } = {},
  ): Promise<'image' | 'error' | 'timeout'> {
    const timeoutMs = options.timeoutMs ?? 210000;
    const intervalMs = options.intervalMs ?? 3000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) return 'timeout';
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      if (options.signal?.aborted) return 'timeout';
      try {
        const resp: any = await this.getChat(chatId);
        const messages: any[] = resp?.chat?.messages || [];
        for (const m of messages) {
          if (String(m?.role || '').toUpperCase() !== 'ASSISTANT') continue;
          const ts = m?.timestamp ? new Date(m.timestamp).getTime() : 0;
          if (ts && ts < sinceMs - 5000) continue;
          let files: any = m?.files;
          if (typeof files === 'string') {
            try { files = JSON.parse(files); } catch { files = []; }
          }
          const hasImage = Array.isArray(files)
            && files.some((f: any) => f && f.type === 'image' && (f.url || f.fileId));
          if (hasImage) return 'image';
          // El backend persiste los fallos post-desconexión como un mensaje
          // del asistente con este texto; lo detectamos para salir rápido en
          // vez de esperar al timeout completo.
          const content = typeof m?.content === 'string' ? m.content : '';
          if (content.includes('No se pudo generar la imagen')) return 'error';
        }
      } catch {
        /* transient network/auth hiccup — keep polling */
      }
    }
    return 'timeout';
  }

  async generateGmailResponse(data: { prompt: string; chatId?: string; model: string; type: string }) {
    const response = await this.request('/ai/generate-gmail', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model }),
    });

    return response;
  }

  // ✅ Word Document Generation Stream - Specialized for Word Connector
  async generateWordStream(
    data: { provider: string; model: string; prompt: string; chatId?: string; files?: string[], streamId: string, mode?: 'create' | 'rewrite', selectedText?: string },
    onData: (chunk: string) => void,
    onClose: () => void,
    onError: (error: Error) => void,
    signal?: AbortSignal
  ) {
    const url = `${this.baseURL}/document-ai/generate-word`;

    try {
      const config = await this.prepareMutatingFetch({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...freshGenerateHeaders() },
        body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model, provider: 'DeepSeek' }),
        ...(signal && { signal }),
      });
      const response = await this.authenticatedFetch(url, config);

      if (!response.ok) {
        let details: any = {};
        try { details = await response.json(); } catch { }
        const message = details.error || `HTTP ${response.status}`;

        if (typeof window !== 'undefined' && message && (/free (monthly|daily)/.test(message.toLowerCase()))) {
          window.dispatchEvent(new CustomEvent('open-upgrade-modal', { detail: { message } }));
        }

        const error: any = new Error(message);
        if (details.code) error.code = details.code;
        throw error;
      }

      if (signal?.aborted) {
        throw new Error('Request aborted');
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('Response body is not readable');
      }

      const decoder = new TextDecoder('utf-8');
      let batchBuffer = '';
      // Accumulate across reads: a `data: {...}\n\n` frame can straddle two
      // reader.read() calls; splitting each chunk in isolation dropped the
      // partial frame. Mirror generateAIStream's frameBuffer parser.
      let frameBuffer = '';
      let lastProcessTime = Date.now();
      const batchProcessingDelay = 20;

      while (true) {
        if (signal?.aborted) {
          reader.cancel();
          throw new Error('Request aborted');
        }

        const { done, value } = await reader.read();

        if (done) {
          if (batchBuffer.trim()) {
            onData(batchBuffer);
          }
          throw new Error('La generación del documento se interrumpió antes de confirmar el guardado. Vuelve a intentarlo.');
        }

        frameBuffer += decoder.decode(value, { stream: true });
        const lastBoundary = frameBuffer.lastIndexOf('\n\n');
        if (lastBoundary === -1) continue;
        const consumable = frameBuffer.slice(0, lastBoundary);
        frameBuffer = frameBuffer.slice(lastBoundary + 2);
        const lines = consumable.split('\n\n');

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            let jsonData: any;
            try {
              jsonData = JSON.parse(line.substring(6));
            } catch (e) {
              console.warn('Failed to parse streaming data:', e);
              continue;
            }
            if (jsonData.content) {
              batchBuffer += jsonData.content;
              const timeSinceLastProcess = Date.now() - lastProcessTime;
              const shouldProcess =
                batchBuffer.length >= 150 ||
                timeSinceLastProcess >= batchProcessingDelay ||
                jsonData.content.includes('\n');

              if (shouldProcess && batchBuffer.trim()) {
                onData(batchBuffer);
                batchBuffer = '';
                lastProcessTime = Date.now();
              }
            } else if (jsonData.error) {
              await reader.cancel().catch(() => {});
              throw new Error(jsonData.error);
            } else if (jsonData.done === true) {
              if (batchBuffer.trim()) {
                onData(batchBuffer);
              }
              onClose();
              return;
            }
          }
        }
      }
    } catch (error: any) {
      console.error('Word Document API stream failed:', error);
      onError(error);
    }
  }

  // ✅ Excel Workbook Generation - Simple POST request (no streaming)
  async generateExcel(
    data: { provider: string; model: string; prompt: string; chatId?: string; files?: string[] },
    signal?: AbortSignal
  ): Promise<{ success: boolean; data: any }> {
    const url = `${this.baseURL}/ai/generate-excel`;

    try {
      const config = await this.prepareMutatingFetch({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...freshGenerateHeaders() },
        body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model, provider: 'DeepSeek' }),
        ...(signal && { signal }),
      });
      const response = await this.authenticatedFetch(url, config);

      if (!response.ok) {
        let details: any = {};
        try { details = await response.json(); } catch { }
        const message = details.error || `HTTP ${response.status}`;

        if (typeof window !== 'undefined' && message && (/free (monthly|daily)/.test(message.toLowerCase()))) {
          window.dispatchEvent(new CustomEvent('open-upgrade-modal', { detail: { message } }));
        }

        const error: any = new Error(message);
        if (details.code) error.code = details.code;
        throw error;
      }

      if (signal?.aborted) {
        throw new Error('Request aborted');
      }

      const result = await response.json();
      return result;
    } catch (error: any) {
      console.error('Excel generation API failed:', error);
      throw error;
    }
  }

  /*async generateAI(data: { model: string; messages: any[]; chatId?: string; files?: string[] }) {
    return this.request('/ai/generate', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }*/

  // async getAIModels() {
  //   return this.request('/ai/models');
  // }
  async getAIModels(type?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'MUSIC' | 'VOICE') { // type ko optional parameter banayein
    const endpoint = type ? `/ai/models?type=${type}` : '/ai/models';
    // Always read the live list: the picker must reflect an admin model
    // activation immediately, so bypass the 5-min server response-cache
    // (response-cache honours Cache-Control: no-cache → forced MISS).
    return this.request(endpoint, { headers: { 'Cache-Control': 'no-cache' } });
  }

  // Admin connections — CRUD + test
  async getAdminConnections() {
    return this.request('/admin/connections');
  }
  async createAdminConnection(payload: any) {
    return this.request('/admin/connections', { method: 'POST', body: JSON.stringify(payload) });
  }
  async updateAdminConnection(id: string, payload: any) {
    return this.request(`/admin/connections/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }
  async deleteAdminConnection(id: string) {
    return this.request(`/admin/connections/${id}`, { method: 'DELETE' });
  }
  async testAdminConnection(id: string) {
    return this.request(`/admin/connections/${id}/test`, { method: 'POST' });
  }
  async healthCheckAdminConnections() {
    return this.request('/admin/connections/health-check', { method: 'POST' });
  }

  // Payment endpoints
  async createStripePayment(data: { plan: string }) {
    return this.request('/payments/stripe', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async verifyPaymentSession(sessionId: string) {
    return this.request('/payments/verify-session', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId }),
    });
  }

  async getSubscriptionInfo() {
    return this.request('/payments/subscription');
  }

  async createBillingPortal(): Promise<{ url: string }> {
    return this.request('/payments/portal', { method: 'POST' });
  }

  async cancelSubscription() {
    return this.request('/payments/subscription/cancel', {
      method: 'POST',
    });
  }

  async reactivateSubscription() {
    return this.request('/payments/subscription/reactivate', {
      method: 'POST',
    });
  }

  async previewPlanChange(data: { newPlan: string }) {
    return this.request('/payments/plan-change/preview', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async executePlanChange(data: { newPlan: string; immediate: boolean }) {
    return this.request('/payments/plan-change/execute', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async cancelScheduledPlanChange() {
    return this.request('/payments/plan-change/cancel', {
      method: 'POST',
    });
  }



  async getSubscriptionAnalytics(period = '30d') {
    return this.request(`/payments/analytics?period=${period}`);
  }

  async getNotifications(limit = 50): Promise<UserNotificationsEnvelope> {
    return (await this.request(`/users/me/notifications?filter=all&limit=${limit}`)) as UserNotificationsEnvelope;
  }

  async markNotificationRead(notificationId: string) {
    return this.request(`/users/me/notifications/${encodeURIComponent(notificationId)}/read`, {
      method: 'POST',
    });
  }

  async markAllNotificationsRead() {
    return this.request('/users/me/notifications/read-all', {
      method: 'POST',
    });
  }

  async getPayments(params?: { page?: number; limit?: number }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/payments${query ? `?${query}` : ''}`);
  }

  // Organization / team endpoints
  async listMyOrganizations(): Promise<MyOrganizationsEnvelope> {
    return (await this.request('/orgs/me')) as MyOrganizationsEnvelope;
  }

  async listOrganizationMembers(orgId: string): Promise<{ items: OrganizationMember[] }> {
    return (await this.request(`/orgs/${encodeURIComponent(orgId)}/members`)) as { items: OrganizationMember[] };
  }

  async createOrganization(data: { name: string; slug?: string }): Promise<OrganizationSummary> {
    return (await this.request('/orgs', {
      method: 'POST',
      body: JSON.stringify(data),
    })) as OrganizationSummary;
  }

  async inviteOrganizationMember(
    orgId: string,
    data: {
      email: string
      role?: Exclude<OrganizationRole, "OWNER">
      projectName?: string
      workspaceUrl?: string
    },
  ): Promise<OrganizationInvitation> {
    return (await this.request(`/orgs/${encodeURIComponent(orgId)}/invite`, {
      method: 'POST',
      body: JSON.stringify({ role: 'MEMBER', ...data }),
    })) as OrganizationInvitation;
  }

  async acceptOrganizationInvitation(token: string): Promise<OrganizationInvitationAcceptResult> {
    return (await this.request(`/orgs/invitation/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
    })) as OrganizationInvitationAcceptResult;
  }

  async updateUserProfile(data: { name?: string; email?: string; avatar?: string }) {
    return this.request('/users/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // Task 18 — narrow PATCH for email-notification opt-outs (see
  // backend/src/routes/users.js#patch /me/settings). Only the
  // `notifications` subtree is accepted server-side and only keys in
  // `VALID_CATEGORIES` (email-preferences.js) survive the merge.
  async updateNotificationPreferences(notifications: Record<string, boolean>) {
    return this.request('/users/me/settings', {
      method: 'PATCH',
      body: JSON.stringify({ notifications }),
    });
  }

  async getUserSessions() {
    return this.request('/users/sessions');
  }

  async revokeOtherSessions() {
    return this.request('/users/sessions/revoke-others', { method: 'POST' });
  }

  async getChatStats() {
    return this.request('/users/chat-stats');
  }

  async archiveAllChats() {
    return this.request('/users/chats/archive-all', { method: 'POST' });
  }

  async clearChatHistory() {
    return this.request('/users/chats/clear-history', { method: 'POST' });
  }

  async readWeb(input: import("./chat/browser-reader").ReaderRequest, signal: AbortSignal, refresh = false): Promise<import("./chat/browser-reader").ReaderResponse> {
    // The flag is transport-only. Older readers accept the same strict body.
    const path = refresh && input.kind === "search" ? "/search/reader?refresh=1" : "/search/reader"
    return this.request(path, {
      method: "POST", body: JSON.stringify(input), signal,
      timeoutMs: 18_000, timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true,
    })
  }

  // ── Memory document (per-user, auto-learned + editable) ──────────
  async getMemoryLinks(signal: AbortSignal, confirmAccount = false, owner?: string): Promise<{ links: string[]; truncated: boolean; account?: string }> {
    return this.request(confirmAccount ? '/memory/links?confirmAccount=1' : '/memory/links', {
      signal, headers: memoryCondition(undefined, owner), cache: 'no-store', timeoutMs: 10_000, timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true,
    })
  }

  async getMemoryStatus(owner: string): Promise<{ stats: { total: number } }> {
    if (owner == null) throw new Error("invalid_memory_owner")
    return this.request('/memory/status', { headers: memoryCondition(undefined, owner), cache: 'no-store', timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true })
  }
  async getMemory(owner?: string): Promise<{ entries: any[]; markdown: string; stats: { total: number; byCategory: Record<string, number> } }> {
    return this.request('/memory', { headers: memoryCondition(undefined, owner), cache: 'no-store', timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true });
  }
  // One dispatch, including during session refresh. A missing receipt can
  // mean the change already took effect. Let the caller reconcile by reading.
  private async writeMemory(endpoint: string, options: RequestInit & { timeoutMs?: number }) {
    try {
      return await this.request(endpoint, {
        ...options, redirect: 'error', timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true,
      }, true);
    } catch (cause) {
      const error = cause as { name?: string; status?: number; code?: string; errorData?: unknown };
      if (error.status === 0 || (error.status === 408 && !error.code) || error.name === 'SyntaxError') {
        throw requestError(error.status ?? 502, { error: 'memory_write_unconfirmed' });
      }
      // The generic 5xx path retains the JSON but omits its machine code.
      // Preserve explicit partial-clear results for the settings panel.
      if (error.status && error.status >= 500 && error.errorData && !error.code) {
        throw requestError(error.status, error.errorData);
      }
      throw cause;
    }
  }
  async addMemoryEntry(text: string, category?: string, expectedAccount?: string): Promise<{ entry: any; created?: boolean; bookmarkPreserved?: boolean }> {
    return this.writeMemory('/memory', {
      method: 'POST',
      headers: memoryCondition(undefined, expectedAccount), body: JSON.stringify({ text, category }),
    });
  }
  async updateMemoryEntry(id: string, patch: { text?: string; category?: string }, revision?: string, owner?: string): Promise<{ entry: any }> {
    return this.writeMemory(`/memory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: memoryCondition(revision, owner), body: JSON.stringify(patch),
    });
  }
  async deleteMemoryEntry(id: string, revision?: string, owner?: string): Promise<{ ok: boolean }> {
    return this.writeMemory(`/memory/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: memoryCondition(revision, owner),
    });
  }
  async clearMemory(owner?: string): Promise<{ ok: boolean }> {
    return this.writeMemory('/memory', { method: 'DELETE', headers: memoryCondition(undefined, owner) });
  }
  async getMemoryConsolidation(owner?: string): Promise<{ enabled: boolean; reports: MemoryConsolidationReport[] }> {
    return this.request('/memory/consolidation', { headers: memoryCondition(undefined, owner), cache: 'no-store', timeoutThroughJson: true, maxRetries: 0, suppressFailureLog: true });
  }
  async runMemoryConsolidation(owner?: string): Promise<{ ok: boolean; skipped: string | null; report: MemoryConsolidationReport | null }> {
    return this.writeMemory('/memory/consolidation/run', { method: 'POST', headers: memoryCondition(undefined, owner), timeoutMs: 180_000 });
  }
  async revertMemoryConsolidation(id: string, owner?: string): Promise<{ ok: boolean; restored: number; report: MemoryConsolidationReport }> {
    return this.writeMemory(`/memory/consolidation/${encodeURIComponent(id)}/revert`, { method: 'POST', headers: memoryCondition(undefined, owner) });
  }

  async changePassword(data: { currentPassword: string; newPassword: string }) {
    return this.request('/users/password', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // Invoice endpoints
  async listStripeInvoices() {
    return this.request('/payments/stripe/invoices');
  }

  async downloadInvoice(paymentId: string) {
    const response = await this.authenticatedFetch(`${this.baseURL}/payments/invoice/${paymentId}`, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Network error' }));
      throw new Error(error.error || `HTTP ${response.status}`);
    }

    return response.blob();
  }

  async downloadStripeInvoice(invoiceId: string) {
    const response = await this.authenticatedFetch(`${this.baseURL}/payments/stripe/invoice/${invoiceId}`, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Network error' }));
      throw new Error(error.error || `HTTP ${response.status}`);
    }

    return response.blob();
  }

  // Admin endpoints
  async getUsers(params?: { page?: number; limit?: number; search?: string; plan?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/users${query ? `?${query}` : ''}`);
  }

  async updateUser(id: string, data: { plan?: string; isAdmin?: boolean; monthlyLimit?: number }) {
    return this.request(`/admin/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteUser(id: string) {
    return this.request(`/admin/users/${id}`, { method: 'DELETE' });
  }

  async createUserAdmin(data: { name: string; email: string; password: string; plan?: string; isAdmin?: boolean; monthlyLimit?: number }) {
    // Calls admin POST /admin/users - requires admin session token
    return this.request('/admin/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
  async getAnalytics() {
    return this.request('/admin/analytics');
  }

  async getRlhfStats() {
    return this.request('/rlhf/stats');
  }

  async getRlcdStats() {
    return this.request('/rlcd/stats');
  }

  async getRlcdDecisions(params?: { limit?: number; kind?: string }) {
    const q = new URLSearchParams();
    if (params?.limit) q.set('limit', String(params.limit));
    if (params?.kind) q.set('kind', params.kind);
    const qs = q.toString();
    return this.request(`/rlcd/decisions${qs ? `?${qs}` : ''}`);
  }

  async postRlcdPersist() {
    return this.request('/rlcd/persist', { method: 'POST' });
  }

  async postRlhfTrain(scope?: string) {
    return this.request('/rlhf/train', {
      method: 'POST',
      body: JSON.stringify(scope ? { scope } : {}),
    });
  }

  async postRlhfBackfill(body?: { userId?: string; limit?: number }) {
    return this.request('/rlhf/backfill', {
      method: 'POST',
      body: JSON.stringify(body || {}),
    });
  }

  async postRlhfTrainJob(format: 'sft' | 'dpo' = 'sft') {
    return this.request('/rlhf/jobs', {
      method: 'POST',
      body: JSON.stringify({ format, scope: 'global', includeRlaif: false }),
    });
  }

  async getRlhfTrainJobs() {
    return this.request('/rlhf/jobs');
  }

  async getAllPayments(params?: { page?: number; limit?: number; status?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/payments${query ? `?${query}` : ''}`);
  }

  async getSystemStats() {
    return this.request('/admin/stats');
  }

  async getAdminUserStats(params?: { from?: string; to?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/stats/users${query ? `?${query}` : ''}`);
  }

  async getAdminUsageStats(params?: { from?: string; to?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/stats/usage${query ? `?${query}` : ''}`);
  }

  async getAdminProductQualityStats(params?: { from?: string; to?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/stats/product-quality${query ? `?${query}` : ''}`);
  }

  async getAdminServiceHealth() {
    return this.request('/admin/health/services');
  }

  async getAdminAuditLogs(params?: {
    page?: number
    limit?: number
    userId?: string
    action?: string
    resource?: string
    resourceId?: string
    tags?: string
    from?: string
    to?: string
    order?: "asc" | "desc"
  }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/audit-logs${query ? `?${query}` : ''}`);
  }

  async searchAdminAuditLogs(params: {
    q: string
    page?: number
    limit?: number
    tags?: string
    from?: string
    to?: string
    order?: "asc" | "desc"
  }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/audit-logs/search?${query}`);
  }

  async exportAdminAuditLogsCsv(params?: {
    userId?: string
    action?: string
    resource?: string
    resourceId?: string
    tags?: string
    from?: string
    to?: string
    order?: "asc" | "desc"
    limit?: number
  }) {
    const query = new URLSearchParams(params as any).toString();
    const response = await this.authenticatedFetch(`${this.baseURL}/admin/audit-logs.csv${query ? `?${query}` : ''}`, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });

    if (!response.ok) {
      const error = await response.text().catch(() => 'Failed to export audit logs');
      throw new Error(error || `HTTP ${response.status}`);
    }

    return response.text();
  }

  // ── Turn failure tracker (Admin → Logs → «Fallos de respuesta») ─────────
  private _cleanParams(params?: Record<string, unknown>): string {
    const entries = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')
    return new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()
  }

  async getAdminTurnFailures(params?: {
    id?: string
    page?: number
    limit?: number
    category?: string
    model?: string
    user?: string
    q?: string
    from?: string
    to?: string
  }): Promise<AdminTurnFailureList> {
    const query = this._cleanParams(params)
    return this.request(`/admin/turn-failures${query ? `?${query}` : ''}`)
  }

  async getAdminTurnFailureStats(): Promise<AdminTurnFailureStats> {
    return this.request('/admin/turn-failures/stats')
  }

  // Background poll of the admin-wide listener: a failure is retried on the
  // next tick and must never raise telemetry of its own.
  async getAdminTurnFailuresRecent(since?: string | null): Promise<AdminTurnFailureRecent> {
    const query = this._cleanParams({ since: since || undefined })
    return this.request(`/admin/turn-failures/recent${query ? `?${query}` : ''}`, { suppressFailureLog: true, maxRetries: 0 })
  }

  // «Errores del sistema» — backend/frontend errors grouped into issues.
  async getAdminSystemIssues(params?: {
    status?: string
    kind?: string
    q?: string
    from?: string
    to?: string
    sort?: string
    page?: number
    limit?: number
  }): Promise<AdminSystemIssueList> {
    const query = this._cleanParams(params || {})
    return this.request(`/admin/system-issues${query ? `?${query}` : ''}`)
  }

  async getAdminSystemIssueStats(): Promise<AdminSystemIssueStats> {
    return this.request('/admin/system-issues/stats')
  }

  async getAdminSystemIssuesRecent(since?: string | null): Promise<AdminSystemIssueRecent> {
    const query = this._cleanParams({ since: since || undefined })
    return this.request(`/admin/system-issues/recent${query ? `?${query}` : ''}`, { suppressFailureLog: true, maxRetries: 0 })
  }

  async getAdminSystemIssue(id: string): Promise<{ item: SystemIssueDetail }> {
    return this.request(`/admin/system-issues/${encodeURIComponent(id)}`)
  }

  async setAdminSystemIssueStatus(id: string, status: SystemIssueStatus): Promise<{ item: SystemIssueItem }> {
    return this.request(`/admin/system-issues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
      maxRetries: 0,
    })
  }

  // Backend log lines of one request (Admin → Logs «Registros en vivo»).
  // A 404 means that view is not deployed (or has nothing for the id): the
  // caller hides its button, so the probe must never raise telemetry.
  async getAdminRequestLogs(reqId: string): Promise<unknown> {
    return this.request(`/admin/logs/request/${encodeURIComponent(reqId)}`, { suppressFailureLog: true, maxRetries: 0 })
  }

  async exportAdminTurnFailuresCsv(params?: {
    category?: string
    model?: string
    user?: string
    q?: string
    from?: string
    to?: string
  }): Promise<string> {
    const query = this._cleanParams(params)
    const response = await this.authenticatedFetch(`${this.baseURL}/admin/turn-failures.csv${query ? `?${query}` : ''}`, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    })
    if (!response.ok) {
      const error = await response.text().catch(() => 'No se pudo exportar')
      throw new Error(error || `HTTP ${response.status}`)
    }
    return response.text()
  }

  // Admin invoices
  async getAdminStripeInvoices(params?: { limit?: number; starting_after?: string }) {
    const query = new URLSearchParams(params as any).toString();
    return this.request(`/admin/stripe/invoices${query ? `?${query}` : ''}`);
  }

  async downloadAdminStripeInvoice(invoiceId: string) {
    const response = await this.authenticatedFetch(`${this.baseURL}/admin/stripe/invoice/${invoiceId}`, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Network error' }));
      throw new Error(error.error || `HTTP ${response.status}`);
    }

    return response.blob();
  }

  async exportUsersCsv() {
    const response = await this.authenticatedFetch(`${this.baseURL}/admin/users/export/csv`, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });

    if (!response.ok) {
      const error = await response.text().catch(() => 'Failed to export users');
      throw new Error(error || `HTTP ${response.status}`);
    }

    return response.text();
  }

  // Download endpoints: the server renders a message as a file of the given kind.
  private async downloadMessageExport(kind: 'excel' | 'csv' | 'text' | 'word' | 'powerpoint', messageId: string, filename?: string) {
    const config = await this.prepareMutatingFetch({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId, filename }),
    });

    const response = await this.authenticatedFetch(`${this.baseURL}/download/${kind}`, config);

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Network error' }));
      throw new Error(error.error || `HTTP ${response.status}`);
    }

    return response.blob();
  }

  downloadExcel(messageId: string, filename?: string) {
    return this.downloadMessageExport('excel', messageId, filename);
  }

  downloadCSV(messageId: string, filename?: string) {
    return this.downloadMessageExport('csv', messageId, filename);
  }

  downloadText(messageId: string, filename?: string) {
    return this.downloadMessageExport('text', messageId, filename);
  }

  downloadWord(messageId: string, filename?: string) {
    return this.downloadMessageExport('word', messageId, filename);
  }

  downloadPowerPoint(messageId: string, filename?: string) {
    return this.downloadMessageExport('powerpoint', messageId, filename);
  }

  // ── Sira Voz — VoiceStudio (open source, local, free) ─────────────────
  async getVoiceStudioStatus(): Promise<VoiceStudioStatus> {
    return this.request('/voice-studio/status', { suppressFailureLog: true });
  }

  async listVoiceStudioVoices(): Promise<{ voices: VoiceStudioVoice[] }> {
    return this.request('/voice-studio/voices');
  }

  async cloneVoiceStudioVoice(data: { audio: Blob; filename?: string; name: string; language?: string; refText?: string }): Promise<{ voice: VoiceStudioVoice }> {
    const formData = new FormData();
    formData.append('audio', data.audio, data.filename || 'muestra.webm');
    formData.append('name', data.name);
    if (data.language) formData.append('language', data.language);
    if (data.refText) formData.append('refText', data.refText);
    return this.request('/voice-studio/voices/clone', { method: 'POST', body: formData, timeoutMs: 180000, maxRetries: 0 });
  }

  async deleteVoiceStudioVoice(voiceId: string): Promise<{ ok: boolean }> {
    return this.request(`/voice-studio/voices/${encodeURIComponent(voiceId)}`, { method: 'DELETE' });
  }

  /** Reference clip of a cloned voice, as a Blob (needs the auth header, so never a bare <audio src>). */
  async fetchVoiceStudioVoicePreview(voiceId: string): Promise<Blob> {
    const response = await this.authenticatedFetch(`${this.baseURL}/voice-studio/voices/${encodeURIComponent(voiceId)}/preview`, {
      headers: { ...(this.token && { Authorization: `Bearer ${this.token}` }) },
    });
    if (!response.ok) throw new Error('No se pudo cargar la muestra de la voz');
    return response.blob();
  }

  /** Short, non-persisted synthesis to audition a voice (≤ 600 chars). */
  async previewVoiceStudioSpeech(data: { text: string; voiceId?: string | null; language?: string | null; speed?: number }): Promise<Blob> {
    const response = await this.authenticatedFetch(`${this.baseURL}/voice-studio/speech/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.token && { Authorization: `Bearer ${this.token}` }) },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      let message = 'No se pudo generar la prueba de voz';
      try { const body = await response.json(); if (body?.error) message = body.error; } catch { /* non-JSON */ }
      throw new Error(message);
    }
    return response.blob();
  }

  async transcribeWithVoiceStudio(data: { media?: Blob; filename?: string; fileId?: string; language?: string }): Promise<VoiceStudioTranscription> {
    if (data.media) {
      const formData = new FormData();
      formData.append('media', data.media, data.filename || 'audio.webm');
      if (data.language) formData.append('language', data.language);
      return this.request('/voice-studio/transcriptions', { method: 'POST', body: formData, timeoutMs: 30 * 60 * 1000, maxRetries: 0 });
    }
    return this.request('/voice-studio/transcriptions', {
      method: 'POST',
      body: JSON.stringify({ fileId: data.fileId, language: data.language }),
      timeoutMs: 30 * 60 * 1000,
      maxRetries: 0,
    });
  }

  async startVoiceStudioDub(data: { media?: Blob; filename?: string; fileId?: string; targetLanguage: string; sourceLanguage?: string; voiceId?: string | null; numSpeakers?: number | null; keepBackground?: boolean; chatId?: string | null }): Promise<{ job: VoiceStudioJob }> {
    const formData = new FormData();
    if (data.media) formData.append('media', data.media, data.filename || 'video.mp4');
    if (data.fileId) formData.append('fileId', data.fileId);
    formData.append('targetLanguage', data.targetLanguage);
    if (data.sourceLanguage) formData.append('sourceLanguage', data.sourceLanguage);
    if (data.voiceId) formData.append('voiceId', data.voiceId);
    if (data.numSpeakers) formData.append('numSpeakers', String(data.numSpeakers));
    if (data.keepBackground === false) formData.append('keepBackground', 'false');
    if (data.chatId) formData.append('chatId', data.chatId);
    return this.request('/voice-studio/jobs/dub', { method: 'POST', body: formData, timeoutMs: 10 * 60 * 1000, maxRetries: 0 });
  }

  async startVoiceStudioAudiobook(data: { text?: string; file?: Blob; filename?: string; fileId?: string; title?: string; author?: string; voiceId?: string | null; language?: string; format?: 'm4b' | 'mp3'; chatId?: string | null }): Promise<{ job: VoiceStudioJob }> {
    const formData = new FormData();
    if (data.file) formData.append('file', data.file, data.filename || 'libro.txt');
    if (data.fileId) formData.append('fileId', data.fileId);
    if (data.text) formData.append('text', data.text);
    if (data.title) formData.append('title', data.title);
    if (data.author) formData.append('author', data.author);
    if (data.voiceId) formData.append('voiceId', data.voiceId);
    if (data.language) formData.append('language', data.language);
    if (data.format) formData.append('format', data.format);
    if (data.chatId) formData.append('chatId', data.chatId);
    return this.request('/voice-studio/jobs/audiobook', { method: 'POST', body: formData, timeoutMs: 10 * 60 * 1000, maxRetries: 0 });
  }

  async listVoiceStudioJobs(): Promise<{ jobs: VoiceStudioJob[] }> {
    return this.request('/voice-studio/jobs', { suppressFailureLog: true });
  }

  async getVoiceStudioJob(jobId: string): Promise<{ job: VoiceStudioJob }> {
    return this.request(`/voice-studio/jobs/${encodeURIComponent(jobId)}`, { suppressFailureLog: true });
  }

  async cancelVoiceStudioJob(jobId: string): Promise<{ job: VoiceStudioJob }> {
    return this.request(`/voice-studio/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
  }

  async downloadVoiceStudioJob(jobId: string): Promise<Blob> {
    const response = await this.authenticatedFetch(`${this.baseURL}/voice-studio/jobs/${encodeURIComponent(jobId)}/download`, {
      headers: { ...(this.token && { Authorization: `Bearer ${this.token}` }) },
    });
    if (!response.ok) throw new Error('El resultado todavía no está disponible');
    return response.blob();
  }

  async downloadVoiceStudioSubtitles(jobId: string): Promise<Blob> {
    const response = await this.authenticatedFetch(`${this.baseURL}/voice-studio/jobs/${encodeURIComponent(jobId)}/subtitles`, {
      headers: { ...(this.token && { Authorization: `Bearer ${this.token}` }) },
    });
    if (!response.ok) throw new Error('Este trabajo no tiene subtítulos');
    return response.blob();
  }

  // ElevenLabs endpoints
  async getVoices() {
    return this.request('/elevenlabs/voices');
  }

  async getModels() {
    return this.request('/elevenlabs/models');
  }

  // ── ElevenLabs PVC — Clon de voz profesional (oficial) ───────────────────
  // Paso 1: crear el shell. Devuelve { voice_id, ... }.
  async createElevenLabsPvcVoice(data: { name: string; language?: string }): Promise<{ voice_id: string } & Record<string, unknown>> {
    return this.request('/elevenlabs/pvc/voices', { method: 'POST', body: JSON.stringify(data), timeoutMs: 60000, maxRetries: 0 });
  }

  // Paso 2: subir muestras (audio o vídeo, ≤ 25 MB cada uno, ≥ 30 min en total).
  async uploadElevenLabsPvcSamples(voiceId: string, files: File[], opts: { removeBackgroundNoise?: boolean } = {}): Promise<unknown> {
    const formData = new FormData();
    for (const file of files) formData.append('files', file, file.name);
    formData.append('remove_background_noise', opts.removeBackgroundNoise ? 'true' : 'false');
    return this.request(`/elevenlabs/pvc/voices/${encodeURIComponent(voiceId)}/samples`, { method: 'POST', body: formData, timeoutMs: 10 * 60 * 1000, maxRetries: 0 });
  }

  // Paso 3: entrenar (~5 minutos en ElevenLabs).
  async trainElevenLabsPvcVoice(voiceId: string, opts: { modelId?: string } = {}): Promise<{ status?: string } & Record<string, unknown>> {
    return this.request(`/elevenlabs/pvc/voices/${encodeURIComponent(voiceId)}/train`, {
      method: 'POST',
      body: JSON.stringify(opts.modelId ? { model_id: opts.modelId } : {}),
      timeoutMs: 10 * 60 * 1000,
      maxRetries: 0,
    });
  }

  // Paso 4: estado (.fine_tuning.state: queued | fine_tuning | fine_tuned | failed | delayed).
  async getElevenLabsPvcVoice(voiceId: string): Promise<Record<string, unknown>> {
    return this.request(`/elevenlabs/pvc/voices/${encodeURIComponent(voiceId)}`, { suppressFailureLog: true });
  }

  async requestElevenLabsPvcVerification(voiceId: string): Promise<Record<string, unknown>> {
    return this.request(`/elevenlabs/pvc/voices/${encodeURIComponent(voiceId)}/verification`, { method: 'POST', body: JSON.stringify({}), maxRetries: 0 });
  }

  async getOfficeSoundscape(
    soundId:
      | 'coast-day'
      | 'coast-night'
      | 'terrace-steps'
      | 'work-start'
      | 'work-complete'
      | 'approval-ready'
      | 'attention',
    options: { signal?: AbortSignal } = {},
  ): Promise<{
    ok: boolean;
    soundId: string;
    audio_url: string;
    filename: string;
    cached: boolean;
    loop: boolean;
    durationSeconds: number;
    provider: 'elevenlabs';
    version: number;
    fallback: boolean;
  }> {
    return this.request(`/elevenlabs/office-soundscapes/${encodeURIComponent(soundId)}`, {
      method: 'POST',
      signal: options.signal,
      timeoutMs: 100000,
      // Sound generation is billable. The server-side cache and in-flight
      // dedupe make the operation idempotent, but the browser still avoids
      // transport retries so it never creates parallel provider work.
      maxRetries: 0,
      suppressFailureLog: true,
    });
  }

  async textToSpeech(data: {
    text: string;
    voice_id?: string;
    model_id?: string;
    voice_settings?: {
      stability?: number;
      similarity_boost?: number;
      style?: number;
      use_speaker_boost?: boolean;
    };
  }) {
    return this.request('/elevenlabs/text-to-speech', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Deterministic text-to-speech for the chat composer's Voice mode. Unlike the
  // agentic path (which depended on a weak model choosing to call a tool), this
  // always produces playable audio and persists it as a "Generation N" artifact.
  async generateSpeechMessage(data: {
    text: string;
    chatId?: string | null;
    voiceId?: string;
    modelId?: string;
    model?: string;
    language?: string;
    accent?: string;
    effect?: string;
    stability?: number;
    regenerate?: boolean;
    voiceSettings?: {
      stability?: number;
      similarity_boost?: number;
      style?: number;
      use_speaker_boost?: boolean;
    };
  }, options: { signal?: AbortSignal } = {}): Promise<{
    ok: boolean;
    artifact: { id: string; filename: string; mime: string; downloadUrl: string; sizeBytes: number; kind?: string; model?: string };
    content: string;
    state: any;
    assistantMessageId: string | null;
    chatId: string | null;
    provider?: string;
    model?: string;
  }> {
    return this.request('/ai/generate-speech', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify(pinGenerateRequest(data)),
      signal: options.signal,
      // Long narrations can legitimately take longer than the generic 30s
      // API ceiling. Keep the browser alive slightly longer than the
      // provider-side timeout while still allowing immediate user aborts.
      timeoutMs: 150000,
      // Speech generation is billable. A transport retry could create a
      // second audio file after the first provider call already succeeded.
      maxRetries: 0,
    });
  }

  /**
   * Edit the attached (or latest) document of a chat with the picked model.
   * Streams progress stages and ends with one `done` event carrying the
   * persisted answer and the edited file cards. Never retried: the server
   * keeps working after a dropped socket and persists the result itself.
   */
  async editDocumentStream(
    data: {
      prompt: string; chatId: string; fileIds: string[]; model: string; provider: string
      streamId: string; idempotencyKey: string; permission?: string
      followLatest?: boolean; attachmentIds?: string[]; sourceVersion?: "attached"
    },
    onEvent: (event: DocumentEditStreamEvent) => void,
    signal?: AbortSignal,
    options: { fromComposerQueue?: boolean } = {},
  ): Promise<void> {
    // Same picker pinning as generateAIStream: the model the user chose reaches the server unchanged.
    const locked = pinGenerateRequest({ model: data.model, provider: data.provider });
    const body = JSON.stringify({ ...data, provider: locked.provider, model: clampDeepSeekModel(locked.model) || locked.model });
    return streamDocumentEdit(data, onEvent, {
      ...this.documentEditReader(data.chatId, signal, options.fromComposerQueue),
      open: attempt => this.authenticatedFetch(`${this.baseURL}/ai/document-edit`, {
        method: 'POST', signal: attempt, cache: 'no-store', redirect: 'error', body,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...freshGenerateHeaders() },
      }, options.fromComposerQueue),
    });
  }

  followDocumentEdit(edit: PendingDocumentEdit, onEvent: (event: DocumentEditStreamEvent) => void, signal?: AbortSignal) {
    return streamDocumentEdit(edit, onEvent, this.documentEditReader(edit.chatId, signal));
  }

  private documentEditReader(chatId: string, signal?: AbortSignal, singleDispatch = false) {
    return {
      signal,
      read: (init: RequestInit) => this.authenticatedFetch(
        `${this.baseURL}/chats/${encodeURIComponent(chatId)}/document-edit/receipt`, init, singleDispatch),
      refusal: (status: number, details: unknown) => {
        const error = withGenerateFailure(requestError(status, details));
        error.retryable = false;
        return error;
      },
    };
  }

  async generateMusicMessage(data: {
    text: string;
    chatId?: string | null;
    durationSeconds?: number;
    style?: string;
    mood?: string;
    effect?: string;
    influence?: number;
    model?: string;
  }, options: { signal?: AbortSignal } = {}): Promise<{
    ok: boolean;
    provider?: string;
    model?: string;
    artifact: { id: string; filename: string; mime: string; downloadUrl: string; sizeBytes: number; kind?: string; model?: string };
    content: string;
    state: any;
    assistantMessageId: string | null;
    chatId: string | null;
  }> {
    return this.request('/ai/generate-music', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify(pinGenerateRequest(data)),
      signal: options.signal,
      // Music generation runs synchronously inside the request and can take a
      // while for long (3–4 min) tracks. Give it a generous ceiling and never
      // retry — a retry would double-bill ElevenLabs credits.
      timeoutMs: 300000,
      maxRetries: 0,
    });
  }

  async speechToText(audioFile: File, model_id?: string) {
    const formData = new FormData();
    formData.append('audio', audioFile);
    if (model_id) {
      formData.append('model_id', model_id);
    }

    return this.request('/elevenlabs/speech-to-text', {
      method: 'POST',
      body: formData,
    });
  }

  async transcribeGrokVoice(audioFile: File, data: { model?: string; language?: string } = {}): Promise<GrokVoiceTranscriptEnvelope> {
    const formData = new FormData();
    formData.append('audio', audioFile);
    if (data.model) formData.append('model', data.model);
    if (data.language) formData.append('language', data.language);

    return this.request('/voice/grok/transcribe', {
      method: 'POST',
      body: formData,
    });
  }

  async createGrokVoiceSession(data: {
    chatId?: string | null
    mode?: 'advanced_voice' | 'dictation' | 'hands_free'
  } = {}): Promise<GrokVoiceSessionEnvelope> {
    return this.request('/voice/grok/sessions', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async sendGrokVoiceTurn(
    sessionId: string,
    data: {
      text: string
      chatId?: string | null
      source?: 'stt' | 'typed' | 'system'
      respond?: boolean
    },
  ): Promise<GrokVoiceTurnEnvelope> {
    return this.request(`/voice/grok/sessions/${encodeURIComponent(sessionId)}/turn`, {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: 60000,
    });
  }

  async stopGrokVoiceSession(sessionId: string): Promise<GrokVoiceSessionEnvelope> {
    return this.request(`/voice/grok/sessions/${encodeURIComponent(sessionId)}/stop`, {
      method: 'POST',
    });
  }



  async getAudioFile(filename: string) {
    const response = await this.request(`/elevenlabs/audio/${filename}`);
    return response.blob();
  }
  // ...existing code...

  // ElevenLabs Music Generation
  async generateMusic(data: {
    text: string;
    duration?: number;
    prompt_influence?: number;
    normalize_output?: boolean;
  }) {
    return this.request('/elevenlabs/generate-music', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getMusicStyles() {
    return this.request('/elevenlabs/music-styles');
  }


  // Update the video generation method
  // Update the generateVideo method:

  async generateVideo(data: {
    prompt: string;
    aspect_ratio?: 'auto' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9';
    resolution?: '480p' | '720p' | '1080p';
    duration?: 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30;
    target_duration?: number;
    audio?: boolean;
    negative_prompt?: string;
    chatId?: string;
    files?: string[];
    image_url?: string;
    image_urls?: string[];
    video_url?: string;
    video_urls?: string[];
    audio_url?: string;
    audio_urls?: string[];
    model?: string;
  }, opts?: { signal?: AbortSignal }) {
    return this.request('/ai/generate-video', {
      method: 'POST',
      body: JSON.stringify(pinGenerateRequest({
        ...data,
        model: data.model,
        provider: (data as { provider?: string }).provider,
      })),
      signal: opts?.signal,
      timeoutMs: 120000, // video submit + first-frame can exceed 30s
    });
  }
  // async getVideoStatus(operationId: string) {
  //   return this.request(`/video/status/${operationId}`);
  // }

  // ...existing code...
  async getVideoStatus(operationId: string) {
    // Was: return this.request(`/video/status/${operationId}`);
    return this.request(`/ai/video-status/${operationId}`);
  }
  async cancelVideoGeneration(operationId: string) {
    return this.request(`/ai/video-cancel/${encodeURIComponent(operationId)}`, {
      method: 'POST',
      body: JSON.stringify({}),
      timeoutMs: 15000,
      maxRetries: 0,
      suppressFailureLog: true,
    });
  }

  getVideoFile(filename: string) {
    return `${this.apiBaseURL}/video/watch/${filename}`;
  }

  async downloadVideo(filename: string) {
    const url = `${this.apiBaseURL}/video/download/${filename}`;
    const response = await this.authenticatedFetch(url, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });
    if (!response.ok) {
      throw new Error('Failed to download video');
    }
    return response.blob();
  }

  async getMediaLibrary(params?: { page?: number; limit?: number; type?: 'image' | 'video' | 'audio' | 'music' | 'webapp' | 'mobileapp' }) {
    const query = listQuery(params);
    return this.request(`/library/media-library${query ? `?${query}` : ''}`);
  }

  async saveImageAsset(fileId: string, data: { chatId: string; messageId?: string; operation: 'annotate' | 'comment' | 'resize'; sourceImageDataUrl?: string; comments?: Array<{ id: string; text: string; x: number; y: number }>; width?: number; height?: number }) {
    return this.request(`/images/assets/${encodeURIComponent(fileId)}`, {
      method: 'POST', body: JSON.stringify(data), maxRetries: 0,
    }) as Promise<{ files: any[]; messageId: string; chatId: string }>;
  }

  async hideImageAsset(fileId: string, data: { chatId: string; messageId: string }) {
    return this.request(`/images/assets/${encodeURIComponent(fileId)}/hide`, {
      method: 'POST', body: JSON.stringify(data), maxRetries: 0,
    });
  }

  async getResearchLibrary(params?: { page?: number; limit?: number; search?: string; collectionId?: string; organizationId?: string }) {
    const query = new URLSearchParams(Object.entries(params || {}).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => [key, String(value)])).toString();
    return (await this.request(`/research-library${query ? `?${query}` : ''}`)) as ResearchLibraryEnvelope;
  }

  async saveResearchReferences(data: { sources: unknown[]; collectionId?: string; collectionName?: string; folder?: string; tags?: string[]; note?: string; organizationId?: string }) {
    return this.request('/research-library/references', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateResearchReference(id: string, data: { note?: string | null; tags?: string[]; title?: string }) {
    return this.request(`/research-library/references/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) });
  }

  async deleteResearchReference(id: string) {
    return this.request(`/research-library/references/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async createResearchCollection(data: { name: string; description?: string; folder?: string; tags?: string[]; organizationId?: string }) {
    return this.request('/research-library/collections', { method: 'POST', body: JSON.stringify(data) });
  }

  async shareResearchCollection(collectionId: string, organizationId: string, access: 'VIEW' | 'EDIT') {
    return this.request(`/research-library/collections/${encodeURIComponent(collectionId)}/share`, {
      method: 'POST',
      body: JSON.stringify({ organizationId, access }),
    });
  }

  async getResearchCollectionComments(collectionId: string, organizationId: string): Promise<{ items: ResearchCollectionCommentRecord[]; canComment: boolean; canEdit: boolean }> {
    return (await this.request(`/research-library/collections/${encodeURIComponent(collectionId)}/comments?organizationId=${encodeURIComponent(organizationId)}`)) as { items: ResearchCollectionCommentRecord[]; canComment: boolean; canEdit: boolean };
  }

  async createResearchCollectionComment(collectionId: string, data: { organizationId: string; body: string; mentionedUserIds?: string[] }) {
    return this.request(`/research-library/collections/${encodeURIComponent(collectionId)}/comments`, {
      method: 'POST',
      body: JSON.stringify(data),
    }) as Promise<ResearchCollectionCommentRecord>;
  }

  async getResearchTemplates(organizationId: string): Promise<{ items: ResearchTemplateRecord[]; role: OrganizationRole }> {
    return (await this.request(`/research-library/templates?organizationId=${encodeURIComponent(organizationId)}`)) as { items: ResearchTemplateRecord[]; role: OrganizationRole };
  }

  async createResearchTemplate(data: { organizationId: string; name: string; description?: string; query: string; filters?: Record<string, unknown>; methodology?: Record<string, unknown>; tags?: string[]; isDefault?: boolean }) {
    return this.request('/research-library/templates', { method: 'POST', body: JSON.stringify(data) }) as Promise<ResearchTemplateRecord>;
  }

  async exportResearchReferences(data: { collectionId?: string; referenceIds?: string[]; format: 'bibtex' | 'ris'; organizationId?: string }) {
    const response = await this.authenticatedFetch(`${this.baseURL}/research-library/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error(`No se pudieron exportar las referencias (${response.status})`);
    return response.blob();
  }

  async auditResearchReferences(data: { text: string; collectionId?: string; referenceIds?: string[]; organizationId?: string }) {
    return this.request('/research-library/audit', { method: 'POST', body: JSON.stringify(data) });
  }

  async getResearchCitationGraph(data: {
    collectionId?: string
    referenceIds?: string[]
    sources?: Array<{ title?: string | null; doi?: string | null; year?: number | null; url?: string | null; citationCount?: number | null }>
    limit?: number
    organizationId?: string
  }) {
    return this.request('/research-library/citation-graph', { method: 'POST', body: JSON.stringify(data), timeoutMs: 60000 });
  }

  async getResearchReferenceConflicts(status: 'pending' | 'resolved' = 'pending') {
    return this.request(`/research-library/conflicts?status=${status}`);
  }

  async resolveResearchReferenceConflict(id: string, action: 'keep_existing' | 'keep_candidate' | 'merge') {
    return this.request(`/research-library/conflicts/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ action }) });
  }

  async syncResearchCollectionToZotero(data: { collectionId?: string; referenceIds?: string[]; apiKey: string; zoteroUserId: string; zoteroCollectionKey?: string; collectionName?: string; organizationId?: string }) {
    return this.request('/research-library/sync/zotero', { method: 'POST', body: JSON.stringify(data), timeoutMs: 90000, maxRetries: 0 });
  }

  async syncResearchCollectionToMendeley(data: { collectionId?: string; referenceIds?: string[]; accessToken: string; mendeleyFolderId?: string; collectionName?: string; organizationId?: string }) {
    return this.request('/research-library/sync/mendeley', { method: 'POST', body: JSON.stringify(data), timeoutMs: 90000, maxRetries: 0 });
  }

  async getResearchSavedSearches() {
    return (await this.request('/search/saved?kind=scientific')) as { items: ResearchSavedSearchRecord[] };
  }

  async createResearchSavedSearch(data: { name: string; query: string; filters?: Record<string, unknown>; schedule?: 'manual' | 'daily' | 'weekly'; active?: boolean; notifyInApp?: boolean }) {
    return (await this.request('/search/saved', {
      method: 'POST',
      body: JSON.stringify({ ...data, kind: 'scientific' }),
    })) as ResearchSavedSearchRecord;
  }

  async updateResearchSavedSearch(id: string, data: { name?: string; query?: string; filters?: Record<string, unknown>; schedule?: 'manual' | 'daily' | 'weekly'; active?: boolean; notifyInApp?: boolean }) {
    return (await this.request(`/search/saved/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })) as ResearchSavedSearchRecord;
  }

  async deleteResearchSavedSearch(id: string) {
    return this.request(`/search/saved/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async runResearchSavedSearch(id: string) {
    return this.request(`/search/saved/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({}),
      timeoutMs: 60000,
      maxRetries: 0,
    });
  }

  // Fetch an agent-artifact (audio/music/web-app) as a Blob with the bearer
  // token attached. Plain <audio>/<iframe> tags can't send the Authorization
  // header and the artifact route is owner-scoped, so the library loads these
  // files here and renders them via object URLs. `downloadUrl` arrives as
  // "/api/agent/artifact/<id>?name=…"; the client baseURL already carries the
  // /api prefix, so strip it to avoid requesting /api/api/….
  async getMediaArtifactBlob(downloadUrl: string): Promise<Blob> {
    const path = downloadUrl.replace(/^\/api(?=\/)/, '');
    const res = await this.authenticatedFetch(`${this.baseURL}${path}`, {
      headers: this.token ? { Authorization: `Bearer ${this.token}` } : undefined,
      credentials: 'include',
    });
    if (!res.ok) throw new Error(`No se pudo cargar el archivo (${res.status})`);
    return res.blob();
  }

  async generateChart(
    data: { prompt: string; displayPrompt?: string; chatId?: string, fileId?: string },
    options: { signal?: AbortSignal } = {},
  ) {
    return this.request('/ai/generate-chart', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify(data),
      signal: options.signal,
    });
  }

  async generateFigmaFlowchart(
    data: { prompt: string; displayPrompt?: string; chatId?: string; conversationHistory?: any[] },
    options: { signal?: AbortSignal } = {},
  ) {
    return this.request('/figma/generate_flowchart', {
      headers: { ...freshGenerateHeaders() },
      method: 'POST',
      body: JSON.stringify(data),
      signal: options.signal,
    });
  }

  async generatePlan(data: { prompt: string; chatId?: string; model?: string }) {
    return this.request('/plan/generate', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model, provider: 'DeepSeek' }),
    });
  }

  // SSE streamer for the plan generator. The server emits progress events
  // so the chat can render live feedback instead of a silent spinner.
  // Events: { type: 'stage'|'tokens'|'final'|'error', ... }
  async solveMathStream(
    data: { prompt: string; displayPrompt?: string; chatId?: string; model?: string },
    onEvent: (ev: any) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    return this._sseStream('/math/solve', data, onEvent, opts);
  }

  async generateVizStream(
    data: { prompt: string; displayPrompt?: string; chatId?: string; model?: string },
    onEvent: (ev: any) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    return this._sseStream('/viz/generate', data, onEvent, opts);
  }

  async generateDocStream(
    data: {
      prompt: string;
      displayPrompt?: string;
      chatId?: string;
      model?: string;
      idempotencyKey?: string;
      /** Names the turn, so its document is made to the end and can be followed or stopped after a reload. */
      streamId?: string;
      /** The files of this message, among those the document may use. */
      attachmentIds?: string[];
      inputScope?: "standalone";
      researchExport?: { title: string; query: string; slideCount?: number };
      format?: 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'svg' | 'csv' | 'html' | 'md' | 'markdown';
      template?: string;
      complexity?: 'simple' | 'standard' | 'high' | 'stress';
      files?: string[];
      lastArtifactId?: string;
      /** Agent Skills picked in the composer («+ → Skills»). */
      skills?: string[];
      outline?: string[];
      researchSources?: Array<{
        title?: string | null;
        abstract?: string | null;
        authors?: Array<{ name?: string | null } | string> | null;
        year?: number | null;
        journal?: string | null;
        venue?: string | null;
        doi?: string | null;
        url?: string | null;
        htmlUrl?: string | null;
        pdfUrl?: string | null;
        citations?: number | null;
        citationCount?: number | null;
        studyType?: string | null;
        peerReviewStatus?: string | null;
        integrityStatus?: string | null;
        sampleSize?: number | string | null;
        sampleSizes?: Array<number | string> | null;
        keyFinding?: string | null;
        keyFindings?: Array<string | { sentence?: string | null }> | null;
        evidence?: { topFinding?: string | null; findings?: Array<{ sentence?: string | null }> | null } | null;
      }>;
    },
    onEvent: (ev: any) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const request = !data.inputScope && automaticMemoryRestricted(authSessionSignal())
      ? { ...data, disableMemory: true } : data
    return streamDocument(request, onEvent, {
      signal: opts.signal,
      open: async init => this.authenticatedFetch(this.baseURL + '/doc/generate', await this.prepareMutatingFetch(init)),
      read: (chatId, init) => this.authenticatedFetch(this.baseURL + '/doc/receipt?chatId=' + encodeURIComponent(chatId), init),
      refresh: () => this._tryRefresh(),
    });
  }

  async generateArtifactStream(
    data: { prompt: string; displayPrompt?: string; chatId?: string; model?: string },
    onEvent: (ev: any) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    return this._sseStream('/artifact/generate', data, onEvent, opts);
  }

  async generatePlanStream(
    data: { prompt: string; displayPrompt?: string; chatId?: string; model?: string },
    onEvent: (ev: any) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    return this._sseStream('/plan/generate', data, onEvent, opts);
  }

  // Shared SSE reader for POST-body → event-stream endpoints. Extracted
  // so the plan + math streamers share one implementation and any new
  // streaming route (compute, agent-step, etc.) can reuse it.
  async _sseStream(
    path: string,
    data: any,
    onEvent: (ev: any) => void,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    let retriedAfterRefresh = false;
    let res: Response;

    while (true) {
      const config = await this.prepareMutatingFetch({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...freshGenerateHeaders(),
        },
        body: JSON.stringify({
          ...data,
          model: clampDeepSeekModel(data?.model) || data?.model,
          provider: data?.provider,
        }),
        signal: opts.signal,
      });
      res = await this.authenticatedFetch(`${this.baseURL}${path}`, config);

      // A gateway error can follow a completed mutation. Never issue a
      // fresh generation after an ambiguous acknowledgement.
      if (res.ok) break;

      if (res.status === 401 && !retriedAfterRefresh && !isCredentialHandshake(path, 'POST')) {
        retriedAfterRefresh = true;
        const refreshed = await this._tryRefresh();
        if (refreshed) continue;
      }

      let msg = `HTTP ${res.status}`;
      try { const j = await res.json(); msg = j.error || msg; } catch {}
      throw new Error(msg);
    }

    if (!res.body) throw new Error('Stream body missing');
    for await (const event of streamSseJson(res.body, {
      signal: opts.signal, stopOnDoneMessage: true, flushAtEof: true, cancelOnReturn: true,
      onMalformedMessage() { throw new Error("La respuesta llegó incompleta."); },
    })) {
      if (opts.signal?.aborted) break;
      onEvent(event);
    }
  }

  // Web Development Streaming endpoint
  async generateWebDevStream(
    data: {
      prompt: string;
      displayPrompt?: string;
      chatId: string;
      provider?: string;
      model?: string;
      files?: string[];
      streamId: string;
    },
    onData: (chunk: string) => void,
    onClose: () => void,
    onError: (error: Error) => void,
  ) {
    const url = `${this.baseURL}/ai/generate-webdev`;
    const config = await this.prepareMutatingFetch({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...freshGenerateHeaders() },
      body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model, provider: 'DeepSeek' }),
    });

    try {
      const response = await this.authenticatedFetch(url, config);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: response.statusText }));
        throw new Error(errorData.error || `HTTP ${response.status}: ${response.statusText}`);
      }

      if (!response.body) {
        throw new Error('Response body is null');
      }

      for await (const event of streamSseJson<any>(response.body, {
        stopOnDoneMessage: true,
        onMalformedMessage: (_raw, parseError) => {
          console.warn('Failed to parse SSE data:', parseError);
        },
      })) {
        if (event.content) {
          onData(event.content);
        }
        if (event.error) {
          onError(new Error(event.error));
          return;
        }
      }

      onClose();
    } catch (error) {
      console.error('WebDev streaming error:', error);
      onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  // Vector PPT Generation endpoint (Gamma-style, pure vector graphics)
  async generateVectorPPT(data: {
    prompt: string;
    displayPrompt?: string;
    chatId: string;
    provider?: string;
    model?: string;
    files?: string[];
  }) {
    return this.request('/ai/generate-vector-ppt', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model, provider: 'DeepSeek' }),
    });
  }

  // PPT Generation endpoint (WITH IMAGES - OLD VERSION)
  async generatePPT(data: {
    prompt: string;
    displayPrompt?: string;
    chatId: string;
    provider?: string;
    model?: string;
  }) {
    return this.request('/ai/generate-ppt', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify({ ...data, model: clampDeepSeekModel(data.model) || data.model, provider: 'DeepSeek' }),
    });
  }

  // Download PPT file
  async downloadPPT(filename: string) {
    const url = `${this.apiBaseURL}/uploads/presentations/${filename}`;
    const response = await this.authenticatedFetch(url, {
      headers: {
        ...(this.token && { Authorization: `Bearer ${this.token}` }),
      },
    });

    if (!response.ok) {
      throw new Error('Failed to download presentation');
    }

    return response.blob();
  }

  async connectGmail() {
    return this.request('/gmail/connect');
  }

  async deleteGmailEmail(emailId: string) {
    return this.request(`/gmail/email/${emailId}`, {
      method: 'DELETE',
    });
  }

  // Mark email read/unread
  async markGmailEmail(messageId: string, read: boolean) {
    return this.request(`/gmail/email/${messageId}/mark`, {
      method: 'PATCH',
      body: JSON.stringify({ read })
    });
  }

  // Reply to an email (threaded)
  async replyGmail(data: { threadId: string; messageId: string; body: string }) {
    return this.request('/gmail/reply', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  }

  // Star/unstar email
  async starGmailEmail(messageId: string, starred: boolean) {
    return this.request(`/gmail/email/${messageId}/star`, {
      method: 'PATCH',
      body: JSON.stringify({ starred })
    });
  }

  // Archive/unarchive email
  async archiveGmailEmail(messageId: string, archive: boolean) {
    return this.request(`/gmail/email/${messageId}/archive`, {
      method: 'PATCH',
      body: JSON.stringify({ archive })
    });
  }

  async generateGoogleServicesResponse(data: { prompt: string; chatId?: string; model: string }) {
    const userTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    const payload = {
      ...data,
      timeZone: userTimeZone // <-- Har request ke sath timezone bhejein
    };

    return this.request('/ai/generate-google-services', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify({ ...payload, model: clampDeepSeekModel(payload.model) || payload.model }),
    });
  }

  // Spotify endpoints
  async getSpotifyAuthUrl() {
    return this.request('/spotify/connect');
  }

  async processSpotifyCommand(data: { prompt: string; chatId?: string }) {
    return this.request('/spotify/command', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getSpotifyStatus() {
    return this.request('/spotify/status');
  }

  async startComputerUseChatIntegration(data: { message: string; chatId: string; sessionId?: string; mode?: 'browser' | 'chrome' | 'computer' }) {
    return this.request('/computer-use/chat-integration', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Professional document cycle (Ciclo profesional de agentes para documentos)
  async classifyDocumentCycle(data: {
    topic: string;
    documentType?: string;
    field?: string;
  }) {
    return this.request('/agent/document-cycle/classify', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Thesis Generation endpoints
  async generateThesis(data: { topics: string[]; chatId?: string }) {
    return this.request('/thesis/generate', {
      method: 'POST',
      headers: { ...freshGenerateHeaders() },
      body: JSON.stringify(data),
    });
  }

  async getThesisStatus(sessionId: string) {
    return this.request(`/thesis/status/${sessionId}`);
  }

  async saveOfficeDraft(chatId: string, kind: 'word' | 'excel', content: unknown, expectedContent: unknown) {
    return this.request(`/chats/${encodeURIComponent(chatId)}/${kind}-content`, {
      method: 'PUT',
      body: JSON.stringify({ content, expectedContent }),
    });
  }

  async downloadThesis(sessionId: string) {
    const url = `${this.baseURL}/thesis/download/${sessionId}`;
    const headers = new Headers();
    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }

    const response = await this.authenticatedFetch(url, {
      method: 'GET',
      headers,
      credentials: 'include',
    });

    if (!response.ok) {
      throw new Error('Failed to download thesis');
    }

    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `thesis-${sessionId}.docx`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(downloadUrl);
    document.body.removeChild(a);
  }

  async listAccountingJournalEntries(params: { from?: string; to?: string; take?: number } = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString();
    return this.request(`/accounting/journal-entries${qs ? `?${qs}` : ''}`);
  }
  async listAccountingInvoices(params: { docType?: string; status?: string; take?: number } = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString();
    return this.request(`/accounting/invoices${qs ? `?${qs}` : ''}`);
  }
  async getAccountingIncomeStatement(params: { from?: string; to?: string } = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    return this.request(`/accounting/reports/income-statement${qs ? `?${qs}` : ''}`);
  }
  async getAccountingBalanceSheet(params: { asOf?: string } = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v)).toString();
    return this.request(`/accounting/reports/balance-sheet${qs ? `?${qs}` : ''}`);
  }
  /** Download an accounting export (xlsx/pdf) with auth, triggering a browser save. */
  async downloadAccountingExport(path: string, filename: string) {
    const headers = new Headers();
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    const response = await this.authenticatedFetch(`${this.baseURL}/accounting/export/${path}`, { method: 'GET', headers, credentials: 'include' });
    if (!response.ok) throw new Error('No se pudo generar la exportación');
    const blob = await response.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(downloadUrl);
    document.body.removeChild(a);
  }
}

export const apiClient = new ApiClient(API_BASE_URL);

export default apiClient;
