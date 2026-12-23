"use client"

// KaTeX styles for rendered LaTeX inside markdown chat messages. Imported
// here (where katex is actually used) instead of in app/layout.tsx so the
// stylesheet doesn't bloat the global layout chunk past the Replit dev
// proxy's response size cap.
import "katex/dist/katex.min.css"
import React from "react"
import { stoppedEmpty } from "./chat/stopped-reply"
import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from "react"
import { useAuth } from "./auth-context-integrated"
import { createUploadNavigation, type UploadSignal } from "@/hooks/use-composer-uploads"
import { authSessionSignal } from "./authenticated-fetch"
import { apiClient, type AIUsagePayload, type ClarifyOptionsPayload, type PersistedTurnRead, type RequestBriefPayload } from "./api"
import { resolveVideoReferenceUrls } from "./chat/video-references"
import { shouldRecoverImageGenerationViaPolling } from "./image-generation-recovery"
import { pollPersistedAssistantTurn, shouldRecoverPersistedGenerate } from "./recover-persisted-turn"
import { appendActivity, finalizeActivity, type ActivityEvent, type ActivityStep } from "./chat/activity-log"
import { shouldPollPersistedTurnOnStreamClose } from "./generate-stream-complete"
import { resolvePickerBadgeSource } from "./chat/reply-badge-model"
import { aiService, buildProfessionalCapabilityPrompt, isLightweightConversationalPrompt, shouldUseExistingDocumentFileContext, type ChatIntent } from "./ai-service"
import { buildDocumentChatRequest } from "./document-chat-request"
import { deliverDocumentTurn, documentDelivery } from "./document-delivery"
import { buildResearchExport, type ResearchArtifactRequest } from "./research-artifacts"
import { looksLikeExplicitDocumentEdit } from "./document-sandbox-client"
import { isQuoteTurn } from "./agentes-coding/quote-message"
import { documentRevision, isDocumentReply } from "./document-revisions"
import { buildAgentFileMetadata, collectMessageFileIds, snapshotComposerFilesForMessage } from "./chat/composer-files"
import { deriveSmartChatTitle } from "./chat/smart-chat-title"
import { filterTextCatalogModels, isActiveCatalogSelection, pickPreferredCatalogModel, resolveCatalogModel } from "./chat/catalog-model"
import { canReplayComposerRequest, composerGenerateFlags, composerRevision, sameComposerRevision } from "./chat/composer-session"
import { emitGithubConnectionRequired, GITHUB_CONNECTION_TURN_SETTLED_EVENT } from "./chat/github-connect-handoff"
import { emitCodingWorkspaceReady } from "./chat/coding-workspace-event"
import { emitCodingPreviewReady } from "./chat/coding-preview-event"
import {
  COMPOSER_EFFORT_SCALE,
  COMPOSER_EFFORT_SCALE_KEY,
  COMPOSER_EFFORT_STORAGE_KEY,
  DEFAULT_COMPOSER_EFFORT,
  migrateStoredComposerEffort,
  normalizeComposerEffort,
} from "./chat/composer-effort"
import { getLastModel, getPinnedModel } from "./chat/model-preference"
import { setComposerPrefill } from "./chat/chat-actions"
import { hasCompletedAgentTaskAssistantContent, mergeChatPreservingUserMessages, parseAgentTaskContent } from "./message-preservation"
import { toast } from "sonner"
import { useBackgroundStreams } from "./background-streams-context"
import {
  save as savePending,
  buildPendingGeneratePayload,
  canCheckPendingTurn,
  clear as clearPending,
  clearTurn as clearPendingTurn,
  clearTurnsForMessages,
  prepareTurnDispatch,
  deferComposerQueueReplay,
  findPendingTurnMatch,
  getAll as getAllPending,
  getTurn as getPendingTurn,
  isTurnLeaseLive,
  isTurnLeasedByAnotherTab,
  markTurnInFlight,
  markTurnTerminal,
  pendingTurnReplayState,
  refreshTurnLease,
  releaseTurnLease,
  retryAll,
  retryPendingDiscard,
  samePendingSubmission,
  scheduleTurnRetry,
  subscribeOnlineRetry,
  supersedeOtherTurns,
  type PendingAIRequestEnvelope,
  type PendingMessage,
  type PendingRetryResult,
} from "./pending-messages"
import { GENERATE_ERROR_COPY, describeGenerateFailure, type GenerateFailureKind } from "./generate-retry-policy"
import { attachOptimisticReply, confirmedTurnPair, currentReview, recoverReviewedTurn, reviewForFailure, type OptimisticTurn, type TurnReview } from "./chat/turn-review"
import { contextRetry, checkContextRetry, type ContextRetry } from "./chat/context-retry"
import { devLog } from "./dev-log"
import { emitComputerNavigate } from "./computer-navigate"
import { createAgentTraceHandlers, settledTrace } from "./chat/agent-trace-events"
import { liveProjectPermission, resumeProjectPermission, type LiveProjectPermission } from "./chat/live-project-permission"
import { refreshMemoryStatus } from "./chat/use-memory-status"
import { createStreamBuffer, type StreamBuffer } from "./stream-buffer"
import { safeUUID } from "./safe-uuid"
import { hydrateTrailingAssistant } from "./hydrate-streaming-chat"
import { createPollingRegistry, type PollingRegistry } from "./polling-registry"
import { startSerializedPreviewPoll, type SerializedPreviewPollController } from "./code-preview-poll"
import { pendingMediaDeliveries, pendingMediaDeliveryRefreshKey } from "./media-delivery-refresh"
import { awaitCancellableChatStep } from "./chat/turn-cancellation"
import { mentionPayloadForGenerate } from "./apps-mentions"

// Only the USER's own plan quota / credits may open the upgrade prompt. A
// bare 429 (rate limit, queue, capacity) or a provider's billing failure
// never does: those are retried or explained, not sold.
const isPlanQuotaFailure = (error: unknown): boolean => describeGenerateFailure(error).kind === 'quota';

// A streaming turn refreshes its cross-tab lease this often (lease TTL is
// 150 s; the per-tab id lives in lib/pending-messages). Stream activity
// (tokens, activity lines) also refreshes it, at most every
// TURN_LEASE_TOUCH_MS, because hidden tabs throttle timers to ~1/min.
const TURN_LEASE_REFRESH_MS = 15_000;
const TURN_LEASE_TOUCH_MS = 10_000;
// A retryable failure waits at least this long before its automatic replay.
const PENDING_REPLAY_MIN_DELAY_MS = 30_000;

const normalizeChatError = (raw: string): string => {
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
  if (/context.*(window|length|token|exceed)/i.test(raw)) {
    return "El mensaje es demasiado largo para el modelo seleccionado. Intenta reducir el contenido o usar un modelo con mayor capacidad de contexto."
  }
  if (/quota|billing|payment|subscription/i.test(raw)) {
    return "Se alcanzó el límite de uso del proveedor. Intenta más tarde o usa un modelo diferente."
  }
  if (/429|rate.?limit|too many/i.test(raw)) {
    return "El servidor está procesando muchas solicitudes. Intenta de nuevo en unos segundos."
  }
  if (/auth|api.?key|401|403|invalid.*key/i.test(raw)) {
    return "Error de configuración del servicio. Por favor contacta al administrador."
  }
  if (/ECONNREFUSED|ENOTFOUND|model.?not found|unknown model|does not exist/i.test(raw)) {
    return "No se pudo usar el modelo seleccionado. No se cambió a otro modelo. Revisa la conexión o elige otro modelo."
  }
  if (/timeout|timed.?out|ETIMEDOUT/i.test(raw)) {
    return "La solicitud tardó demasiado. Intenta de nuevo."
  }
  if (/provider_unavailable|PROVIDER_CONNECTION_UNAVAILABLE|no cambié a otro modelo/i.test(raw)) {
    return raw
  }
  if (/\/conexiones/i.test(raw) && /github/i.test(raw)) {
    return raw
  }
  if (/^conexión no disponible$/i.test(raw.trim()) || /^connection_unavailable$/i.test(raw.trim())) {
    return "Conexión no disponible"
  }
  if (/failed to fetch|network|ECONN|ETIMEDOUT|ENOTFOUND/i.test(raw)) {
    return "No se pudo conectar con el modelo. Verifica tu conexión e intenta de nuevo."
  }
  return raw
};

/**
 * Text for a failed turn. An error produced by the generate client already
 * carries its kind and Spanish copy — including the server's transparent
 * provider message («DeepSeek V4 Pro no pudo responder: …») — and is shown
 * verbatim; anything else goes through normalizeChatError.
 */
const chatErrorText = (error: any, fallback: string): string => {
  if (error && typeof error.kind === 'string' && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  const normalized = normalizeChatError(String(error?.message || fallback));
  return describeGenerateFailure({ ...(error || {}), message: normalized }).userMessage || normalized;
};

/** Plan-quota copy (Spanish), with a neutral usage hint when available. */
const planQuotaMessage = (errorData?: any): string => {
  const usageInfo = errorData && errorData.usage
    ? ' Tu actividad del mes ya alcanzó el máximo disponible para tu plan.'
    : '';
  return `${GENERATE_ERROR_COPY.quota}${usageInfo}`;
};

// Helper function to trigger upgrade modal (plan quota / credits only)
const triggerUpgradeModal = (errorMessage: string, errorData?: any) => {
  if (typeof window !== 'undefined') {
    // Trigger upgrade modal
    window.dispatchEvent(new CustomEvent('open-upgrade-modal'));
    toast.error(planQuotaMessage(errorData));
  }
};

const resolveAttachmentId = (file: any): string | null => {
  if (!file) return null;
  if (typeof file === 'string') return file;
  return file.id || file.fileId || file.attachmentId || null;
};

const normalizeMessageAttachment = (file: any) => {
  if (!file || typeof file === 'string') return file;
  const [snapshot] = snapshotComposerFilesForMessage([file]);
  return snapshot || file;

};

const DOCUMENT_CONTEXT_EXT_RE = /\.(?:docx?|pdf|xlsx?|csv|pptx?|txt|md)$/i;
const DOCUMENT_CONTEXT_MIME_RE =
  /(?:application\/(?:pdf|msword|vnd\.openxmlformats-officedocument|vnd\.ms-|vnd\.oasis\.opendocument)|text\/(?:plain|markdown|csv)|application\/csv)/i;

const parseMessageFiles = (files: any): any[] => {
  if (!files) return [];
  if (Array.isArray(files)) return files;
  if (typeof files === 'string') {
    try {
      const parsed = JSON.parse(files);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const isDocumentContextAttachment = (file: any) => {
  if (!file) return false;
  if (typeof file === 'string') return DOCUMENT_CONTEXT_EXT_RE.test(file);
  const mimeType = String(file.mimeType || file.type || file.contentType || '');
  const name = String(file.name || file.originalName || file.filename || file.path || '');
  if (mimeType.startsWith('image/') || file.type === 'image') return false;
  return DOCUMENT_CONTEXT_EXT_RE.test(name) || DOCUMENT_CONTEXT_MIME_RE.test(mimeType);
};

const collectRecentDocumentContextIds = (messages: any[] = []) => {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const message of [...messages].reverse()) {
    for (const file of parseMessageFiles(message?.files)) {
      if (!isDocumentContextAttachment(file)) continue;
      const id = resolveAttachmentId(file);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= 4) return ids;
    }
  }
  return ids;
};

export interface Message {
  /** Ephemeral research progress stays outside the message body. */
  academic?: import("./chat/academic-history").ResearchBadge
  id: string
  chatId: string
  role: "USER" | "ASSISTANT"
  content: string
  tokens?: number
  timestamp: string
  files?: any[]
  videoData?: {
    operationId: string
    status: 'processing' | 'completed' | 'failed'
    filename?: string
    prompt?: string
    error?: string
  }
  thesisData?: {
    sessionId: string
    status: 'initializing' | 'searching' | 'generating' | 'completed' | 'error'
    progress: number
    message: string
    topics: string[]
    sourcesCount?: number
    documentPath?: string
    documentFilename?: string
    error?: string
  }
  presentation?: string // Add this line
  error?: any
  contextRetry?: ContextRetry
  turnReview?: TurnReview
  metadata?: string | Record<string, unknown>
  sources?: Array<{
    readerIndex?: number
    urlWithheld?: boolean
    contextIncluded?: boolean
    truncated?: boolean
    title: string
    url: string
    snippet?: string
    domain?: string
    confidence?: string
  }>
  searchActivity?: {
    readerCoverage?: import("./chat/reader-sources").ReaderCoverage
    provider?: string
    query?: string
    elapsedMs?: number
  }
  memory?: Array<{
    fact: string
    category?: string
    tier?: string
    strength?: number | null
    score?: number | null
  }>
  memoryMeta?: {
    reason?: string
    recalled?: number
  }
  // Claude-style extended thinking (ThinkingTrace). Live streams accumulate
  // `reasoning` from `reasoning_delta` frames with `reasoningStreaming: true`
  // until `reasoning_done` arrives with the duration; historical messages get
  // `reasoning` straight from the persisted column and the duration from
  // metadata.reasoningDurationMs.
  reasoning?: string
  reasoningStreaming?: boolean
  reasoningDurationMs?: number | null
  reasoningToolCalls?: Array<{ index: number; name?: string; args?: string }>
  // Claude-style live activity (backend `stage` frames: leyendo adjuntos,
  // buscando en la web, analizando la imagen, pensando…). Live only — the
  // persisted row keeps reasoningDurationMs in metadata instead.
  activityLog?: ActivityStep[]
  // What the backend understood from the user's message (request-brief
  // frame). Live only — a reloaded row carries it in metadata.requestBrief.
  requestBrief?: RequestBriefPayload | null
  thinkingStartedAt?: number
  thinkingEndedAt?: number | null
  // Agent harness (AgentTrace). Live streams accumulate `agentSteps` from the
  // typed tool_call_start / tool_executing / tool_result frames (ordered by
  // blockIndex+seq) until `agent_done` closes `agentRun`; historical messages
  // hydrate both from the persisted `agentMetadata` column (see
  // extractAgentTrace in chat/agent-trace-events).
  agentSteps?: AgentStepClient[]
  agentRun?: AgentRunClient | null
  agentPermission?: AgentPermissionClient | null
  agentMetadata?: any
  generationUsage?: AIUsagePayload & { total: number }
  model?: { name?: string | null; displayName?: string | null; provider?: string | null } | string
}

export interface AgentStepClient {
  id: string
  blockIndex: number
  seq: number
  type: 'tool_call'
  name: string
  humanDescription?: string
  args?: string
  preview?: string
  status: 'planned' | 'executing' | 'completed' | 'error' | 'denied' | 'interrupted'
  isError?: boolean
  durationMs?: number
  /** Structured web search summary (Búsqueda rápida). */
  search?: {
    count: number
    latencyMs?: number
    provider?: string
    cached?: boolean
    sources: Array<{ title?: string; url: string }>
  }
}

export interface AgentRunClient {
  /** Only present when the saved message contains a partial step history. */
  history?: import("./chat/agent-activity").HistoryPreview
  status: 'queued' | 'running' | 'paused' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  id?: string
  workspaceId?: string
  currentStep?: number
  maxSteps?: number
  maxCostUsd?: number | string | null
  checklist?: Array<{
    id?: string
    text: string
    status: 'pending' | 'in_progress' | 'completed' | 'blocked' | string
    note?: string | null
  }>
  toolCalls?: number
  errors?: number
  durationMs?: number
  tokensEstimate?: number
  costUsdEstimate?: number | null
  stoppedReason?: string | null
  fallbackModel?: string | null
}

export interface AgentPermissionClient {
  permissionId: string
  allowChatScope?: boolean
  id: string
  name: string
  humanDescription?: string
  args?: string
}

type PendingReceipt = Parameters<typeof confirmedTurnPair>[1]
function hasAcceptedQuestion(history: Chat, receipt: PendingReceipt) {
  if (history?.id !== receipt.chatId || history.userId !== receipt.owner || !Array.isArray(history.messages)) return false
  return history.messages.some(row => {
    if (!row?.id || row.chatId !== receipt.chatId || row.role !== 'USER' ||
        row.content !== receipt.prompt || ('deletedAt' in row && row.deletedAt)) return false
    const meta = parseMessageMetadata(row.metadata)
    return meta.idempotencyKey === receipt.key && meta.source !== 'agent-task' &&
      meta.source !== 'agent-task-user' && meta.source !== 'document-editor'
  })
}

// Older regenerations wrote no key on the replacement assistant. Retire
// that automatic draft only on an explicit regeneration of its own exact
// question. This is never a delivery receipt for the original generation.
function hasLegacyRegeneration(history: Chat, receipt: PendingReceipt, userIndex: number) {
  if (!hasAcceptedQuestion(history, receipt)) return false
  const question = history.messages[userIndex]
  const answer = history.messages[userIndex + 1]
  if (!question || parseMessageMetadata(question.metadata).idempotencyKey !== receipt.key ||
      history.messages.some((row, i) => i !== userIndex && parseMessageMetadata(row?.metadata).idempotencyKey === receipt.key) ||
      !answer?.id || answer.id === question.id || answer.role !== 'ASSISTANT' || answer.chatId !== receipt.chatId ||
      typeof answer.content !== 'string' || !answer.content.trim() || answer.agentMetadata != null) return false
  for (const row of [question, answer]) {
    const meta = parseMessageMetadata(row.metadata)
    if (row.error || ('isError' in row && row.isError) || row.turnReview || ('deletedAt' in row && row.deletedAt) ||
        ('isStreaming' in row && row.isStreaming) || meta.error || meta.modelError || meta.stoppedByUser ||
        meta.source === 'agent-task' || meta.source === 'agent-task-user' || meta.source === 'document-editor' ||
        meta.documentEdit || meta.documentResult) return false
  }
  const meta = parseMessageMetadata(answer.metadata)
  const attempt = meta.regeneration?.attempt ?? meta.regenerationAttempt ?? meta.regenerateAttempt
  return meta.idempotencyKey == null && Number.isSafeInteger(attempt) && attempt > 0 && attempt <= 999
}

function parseMessageMetadata(metadata: unknown): Record<string, any> {
  if (!metadata) return {}
  if (typeof metadata === 'object') return metadata as Record<string, any>
  if (typeof metadata !== 'string') return {}
  try {
    const parsed = JSON.parse(metadata)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Per-stream reasoning handlers for the typed SSE frames (reasoning_delta /
 * reasoning_done / tool_call_delta). All chat-state writes go through
 * functional `setChat` updates keyed by the placeholder message id, so
 * interleaved text/reasoning/tool deltas can never clobber each other; the
 * delta accumulator itself is closure-local to ONE stream. Reasoning deltas
 * are flushed on a short timer (~80ms) instead of per-token to keep the
 * markdown re-render cost bounded.
 */
function createReasoningHandlers(opts: {
  setChat: (updater: (prev: any) => any) => void
  messageId: string
  isCancelled: () => boolean
  signal: AbortSignal
  session: AbortSignal
}) {
  const { setChat, messageId, isCancelled, signal, session } = opts
  let reasoningAcc = ''
  let reasoningPending = false
  let live = false
  let toolsPending = false
  let finished = false
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  const toolCalls = new Map<number, { index: number; name?: string; args: string }>()

  const patchMessage = (patch: Partial<Message>) => {
    setChat((chat: Chat) => {
      const index = chat.messages.findIndex(msg => msg.id === messageId && msg.role === 'ASSISTANT')
      if (index < 0) return chat
      const messages = chat.messages.slice()
      messages[index] = { ...messages[index], ...patch }
      return { ...chat, messages }
    })
  }

  const cancelTimer = () => {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  }
  const flush = (streaming: boolean, durationMs?: number) => {
    cancelTimer()
    if (isCancelled() || finished) return
    const patch: Partial<Message> = {}
    // An arguments-only batch must not reopen a completed reasoning section.
    if (reasoningPending || (!streaming && live) || durationMs !== undefined) {
      patch.reasoning = reasoningAcc
      live = streaming
      patch.reasoningStreaming = streaming
      if (durationMs !== undefined) patch.reasoningDurationMs = durationMs
      reasoningPending = false
    }
    if (toolsPending) {
      patch.reasoningToolCalls = Array.from(toolCalls.values())
      toolsPending = false
    }
    if (Object.keys(patch).length) patchMessage(patch)
  }
  const schedule = () => {
    if (!flushTimer) flushTimer = setTimeout(() => flush(true), 80)
  }
  // Stop can detach the buffer before onClose/onError and the transport may
  // remain suspended. Disarm synchronously, without publishing after Stop.
  const dispose = () => {
    finished = true
    cancelTimer()
    signal.removeEventListener('abort', dispose)
    session.removeEventListener('abort', dispose)
  }
  if (isCancelled()) dispose()
  else {
    signal.addEventListener('abort', dispose, { once: true })
    session.addEventListener('abort', dispose, { once: true })
  }

  return {
    onReasoning: (delta: string) => {
      if (isCancelled() || finished) return
      reasoningAcc += delta
      reasoningPending = true
      schedule()
    },
    onReasoningDone: (durationMs: number) => flush(false, durationMs),
    finish: () => {
      if (finished) return
      flush(false)
      dispose()
    },
    onToolCall: (payload: { index: number; name?: string; argsDelta?: string }) => {
      if (isCancelled() || finished) return
      const previous = toolCalls.get(payload.index)
      const name = payload.name || previous?.name
      if (previous && name === previous.name && !payload.argsDelta) return
      // Never mutate objects already passed to React. Publish a new call
      // or its name immediately, batch subsequent argument fragments.
      toolCalls.set(payload.index, {
        index: payload.index, name, args: (previous?.args || '') + (payload.argsDelta || ''),
      })
      if (!previous || name !== previous.name) {
        patchMessage({ reasoningToolCalls: Array.from(toolCalls.values()) })
        toolsPending = false
      } else {
        toolsPending = true
        schedule()
      }
    },
    onUsage: (payload: AIUsagePayload) => {
      if (isCancelled() || finished) return
      patchMessage({
        generationUsage: {
          ...payload,
          total: payload.tokensIn + payload.tokensOut,
        },
        ...(payload.model ? { model: payload.model } : {}),
      })
    },
  }
}

/**
 * Live activity handlers for the backend `stage` / `activity` SSE frames.
 * Same functional-setChat discipline as createReasoningHandlers: the steps
 * live on the placeholder message (`activityLog`) so the thinking timeline
 * can show "Leyendo el archivo adjunto → Buscando en la web → Pensando".
 */
function createActivityHandlers(opts: {
  setChat: (updater: (prev: any) => any) => void
  messageId: string
  isCancelled: () => boolean
}) {
  const { setChat, messageId, isCancelled } = opts
  const patchPlaceholder = (patch: (msg: any) => any) => {
    setChat((prevChat: any) => {
      if (!prevChat) return prevChat
      const newMessages = prevChat.messages.map((msg: any) => (msg.id === messageId ? patch(msg) : msg))
      return { ...prevChat, messages: newMessages }
    })
  }
  return {
    // «Entendí: …» — the brief rides the placeholder; the row of the thinking
    // timeline is closed by the backend with the same label.
    onRequestBrief: (brief: RequestBriefPayload) => {
      if (isCancelled()) return
      patchPlaceholder((msg: any) => ({ ...msg, requestBrief: brief }))
    },
    // The turn ended with a clarifying question: the decision panel above
    // the composer reads `metadata.kind === "clarification"` (lib/chat-work-
    // status), the same shape the backend persists for a reload.
    onClarifyOptions: (payload: ClarifyOptionsPayload) => {
      if (isCancelled()) return
      patchPlaceholder((msg: any) => {
        let metadata: Record<string, unknown> = {}
        try {
          metadata = typeof msg.metadata === 'string' ? JSON.parse(msg.metadata) : (msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : {})
        } catch { metadata = {} }
        return {
          ...msg,
          metadata: { ...metadata, kind: 'clarification', question: payload.question, options: payload.options },
        }
      })
    },
    onActivity: (text: string, event?: ActivityEvent) => {
      if (isCancelled()) return
      setChat((prevChat: any) => {
        if (!prevChat) return prevChat
        const newMessages = prevChat.messages.map((msg: any) => {
          if (msg.id !== messageId) return msg
          const label = String(event?.label || text || '').trim()
          // The whole stage frame: stage v2 pairs a tool result with its call
          // (callId) and carries the phrase, icon family, detail and thumbnails.
          const activityLog = appendActivity(msg.activityLog, { ...(event || {}), label })
          return { ...msg, activityLog, progressStage: label || msg.progressStage }
        })
        return { ...prevChat, messages: newMessages }
      })
    },
  }
}

/** Nothing is "active" once text paints or the stream closes. */
function settleActivity(msg: any, endedAt: number = Date.now()) {
  const activityLog = finalizeActivity(msg?.activityLog)
  if (activityLog === msg?.activityLog && msg?.thinkingEndedAt) return msg
  return {
    ...msg,
    activityLog,
    thinkingEndedAt: msg?.thinkingEndedAt || endedAt,
  }
}

/** The assistant bubble shows something besides «Pensando». */
function hasVisibleAssistantOutput(msg: any): boolean {
  if (typeof msg?.content === 'string' && msg.content.trim()) return true
  if (typeof msg?.reasoning === 'string' && msg.reasoning.trim()) return true
  if (Array.isArray(msg?.agentSteps) && msg.agentSteps.length > 0) return true
  if (Array.isArray(msg?.files) && msg.files.length > 0) return true
  return false
}

/**
 * Terminal state of an assistant placeholder, whatever ended the turn:
 * activity settled, reasoning no longer streaming, no progress stage left —
 * so «Pensando» can never outlive the request. With `error` the bubble shows
 * it; with `markEmpty` a turn that produced nothing says so in Spanish.
 */
function finalizeAssistantPlaceholder(msg: any, opts: { error?: string | null; markEmpty?: boolean; contextRetry?: ContextRetry; turnReview?: TurnReview } = {}) {
  const settled = settledTrace(settleActivity(msg), opts.error ? "transport_closed" : "cancelled")
  const next = { ...settled, reasoningStreaming: false, progressStage: undefined }
  if (opts.error) return { ...next, error: opts.error, contextRetry: opts.contextRetry, turnReview: opts.turnReview }
  if (opts.markEmpty && !next.error && !hasVisibleAssistantOutput(next)) {
    return { ...next, error: GENERATE_ERROR_COPY.empty }
  }
  return next
}

function getRegenerationAttempt(message?: Message | null): number {
  const meta = parseMessageMetadata(message?.metadata)
  const raw = meta?.regeneration?.attempt ?? meta?.regenerationAttempt ?? meta?.regenerateAttempt
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.min(999, Math.floor(value)) : 0
}

type VideoGenerationTerminalStatus = 'completed' | 'failed' | 'cancelled' | 'timeout' | 'error'

type VideoGenerationOptions = {
  resolution?: '480p' | '720p'
  aspectRatio?: 'auto' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9'
  duration?: 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15
  targetDuration?: number
  audio?: boolean
  model?: string
  sourceImageUrls?: string[]
  sourceImageFiles?: any[]
  // Optional cancel signal so the composer can abort the kickoff request,
  // mirroring the dedicated AbortController image generation already uses.
  signal?: AbortSignal
  onOperationStarted?: (operationId: string) => void
  onGenerationSettled?: (status: VideoGenerationTerminalStatus, payload?: any) => void
}

// Update the Chat interface around line 24

export interface Chat {
  id: string
  userId: string
  title: string
  model: string
  isWordConnectorChat?: boolean
  wordContent?: string
  isExcelConnectorChat?: boolean
  excelContent?: any
  createdAt: string
  updatedAt: string
  messages: Message[]
  customGptId?: string
  projectId?: string | null
  project?: {
    id: string
    name: string
    description?: string | null
    instructions?: string | null
    isStarred?: boolean
    shareId?: string | null
    createdAt?: string
    updatedAt?: string
    files?: Array<{
      id: string
      originalName: string
      mimeType: string
      size: number
      createdAt?: string
    }>
    documents?: Array<{
      id: string
      title: string
      updatedAt?: string
    }>
    _count?: {
      files: number
      chats: number
      memories: number
      documents: number
    }
  } | null
  customGpt?: {
    id: string
    creatorId?: string
    name: string
    description?: string
    iconUrl?: string
    instructions?: string
    greetingMessage?: string
    conversationStarters?: string[]
    modelName?: string
    temperature?: number
    capabilities?: {
      webBrowsing?: boolean
      dataAnalysis?: boolean
      imageGeneration?: boolean
      codeInterpreter?: boolean
      documents?: boolean
      agentMode?: "off" | "auto" | "always"
      skillsEnabled?: boolean
      skillIds?: string[]
      multipleArtifacts?: boolean
      maxArtifactsPerTurn?: number
    }
    visibility?: string
    shareId?: string
    creator?: {
      id: string
      name?: string | null
      avatar?: string | null
    }
    knowledgeFiles?: Array<{
      id: string
      originalName: string
      extractedText?: string
    }>
  }
}
export type ChatPageResult = "loaded" | "failed" | "ignored"
interface PaginationInfo {
  page: number
  limit: number
  total: number
  pages: number
}
interface AddMessageOptions {
  /** Explicit selection from the active conversation's research dialog. */
  researchArtifact?: ResearchArtifactRequest
  /** Standalone regeneration never borrows another attachment from history. */
  documentRevision?: boolean
  /** Summaries must not start a tool action based on the supplied text. */
  answerOnly?: boolean
  /** A pasted excerpt for a text-only review of an already bound project. */
  codeReviewProjectId?: string
  readingExcerpts?: true
  /** Opaque local equality check. Never transmitted as a grant. */
  accessRevision?: string
  /** Automatic account handoffs must not consume files from a new unsent draft. */
  preserveComposerAttachments?: boolean
  codingWorkspace?: boolean
  workspaceMode?: "chat" | "coding"
  imageModel?: string
  imageProvider?: string
  imageQuality?: string
  idempotencyKey?: string
  /** The durable composer queue owns replay and manual review for this turn. */
  fromComposerQueue?: boolean
  streamId?: string
  reusePending?: boolean
  /** UI-only IDs for the pair already displayed by this composer. */
  optimisticTurn?: OptimisticTurn
  requestEnvelope?: PendingAIRequestEnvelope
  mentionedApps?: string[]
  /** Persistent app pins — included in the turn payload so the agentic
      loop loads those apps' tools on every message, not just when the
      user types an explicit @mention. */
  pinnedAppIds?: string[]
  /** «Búsqueda web» chip on a non-academic ask: the turn searches the web
      before answering, whatever the wording. */
  webSearchMode?: 'dedicated'
  /** Agent Skills picked in the composer («+ → Skills») for this turn. */
  skills?: string[]
}
interface NewChatOptions extends Pick<AddMessageOptions, "answerOnly" | "accessRevision" | "codingWorkspace" | "workspaceMode" | "idempotencyKey" | "fromComposerQueue" |
  "pinnedAppIds" | "imageModel" | "imageProvider" | "imageQuality" | "webSearchMode" | "skills"> {
  skipInitialProcessing?: boolean
  /** Background creation must not navigate away from a different chat. */
  shouldSelect?: () => boolean
  isWordConnectorChat?: boolean
  isExcelConnectorChat?: boolean
  projectId?: string
  initialIntent?: ChatIntent
  model?: string
  /** An optimistic text composer already detached the submitted files. */
  temporaryChatId?: string
  // Bind only this request's queue before waiting for pins or navigation.
  onChatCreated?: (chatId: string) => void
  onCreated?: (chatId: string, background?: boolean) => void
}
/** Called only after an authenticated history read, never from the preview.
 * Recheck the same visit before applying a composer handoff after render. */
type ChatVisitReady = (stillSelected: () => boolean) => void
interface ChatContextType {
  chats: Chat[]
  currentChat: Chat | null
  setCurrentChat: React.Dispatch<React.SetStateAction<Chat | null>>
  createNewChat: (
    type?: 'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis',
    content?: string,
    files?: any[],
    options?: NewChatOptions
  ) => Promise<any>
  selectChat: (chatId: string, onReady?: ChatVisitReady) => void
  addMessage: (content: string, files?: any[], chat?: any, skipUserMessage?: boolean, intentOverride?: ChatIntent, options?: AddMessageOptions) => Promise<boolean>
  addVideoMessage: (prompt: string, fileIds?: string[], chat?: any, options?: VideoGenerationOptions) => Promise<void>
  addThesisMessage: (topics: string[]) => Promise<void>
  clearCurrentChat: () => void
  deleteChat: (chatId: string) => Promise<boolean> | boolean
  renameChat: (chatId: string, title: string) => Promise<boolean>
  selectedModel: string
  setSelectedModel: (model: string) => void
  selectedEffort: string
  setSelectedEffort: (effort: string) => void
  selectProvider: string
  setSelectedProivder: (model: string) => void
  isLoading: boolean
  availableModels: any[]
  refreshModels: () => void | Promise<void>
  chatType: 'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis'
  uploadedFiles: any[]
  setChatType: React.Dispatch<React.SetStateAction<'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis'>>
  setUploadedFiles: React.Dispatch<React.SetStateAction<any[]>>
  getUploadSignal?: UploadSignal
  regenerateLastMessage: () => void
  regenerateMessage: (messageId?: string) => void
  editAndRegenerate: (messageId: string, newContent: string, files?: any[]) => void
  updateMessageInChat: (messageId: string, newContent: string) => void
  pollVideoStatus: (operationId: string, messageId: string) => void,

  isStreaming: boolean;
  activeStreamingChatIds: string[];
  pendingStop: boolean;
  stopStreaming: () => void;
  pagination: PaginationInfo | null
  isLoadingMore: boolean
  hasMoreChats: boolean
  loadMoreChats: () => Promise<ChatPageResult>
  resetChats: () => void
}

const ChatContext = createContext<ChatContextType | undefined>(undefined)

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated } = useAuth()
  // Mirror streaming state into the BackgroundStreams context so
  // the sidebar can show an "N chats in progress" pill and streams
  // keep advertising progress even when the user navigates to a
  // different chat. The actual network call still lives here.
  const bg = useBackgroundStreams()
  const [chats, setChats] = useState<Chat[]>([])
  const [currentChat, commitCurrentChat] = useState<Chat | null>(null)
  const latestSelectedChatIdRef = useRef<string | null>(null)
  const activeVisitRef = useRef<symbol | null>(null)
  const historyReadsRef = useRef(new Map<string, symbol>())
  const [uploadNavigation] = useState(() => createUploadNavigation(() => {
    const target = latestSelectedChatIdRef.current
    return target && historyReadsRef.current.has(target) ? target : null
  }))
  const noticeSerial = useRef(0)
  const deliveryNotice = useRef<{ owner: string; chatId: string; close: () => void } | null>(null)
  useEffect(() => {
    const notice = deliveryNotice.current
    if (notice && (!isAuthenticated || notice.owner !== user?.id || notice.chatId !== currentChat?.id)) notice.close()
  }, [user?.id, isAuthenticated, currentChat?.id])
  // A direct replacement (including "Nuevo agente") ends the previous visit.
  // In-place stream/draft updates must not invalidate a history read.
  const setCurrentChat = useCallback<React.Dispatch<React.SetStateAction<Chat | null>>>(action => {
    if (action === null) {
      latestSelectedChatIdRef.current = null
      uploadNavigation.cancel()
    } else if (typeof action !== "function") {
      latestSelectedChatIdRef.current = action.id
    }
    if (typeof action !== "function") {
      deliveryNotice.current?.close()
      activeVisitRef.current = null
    }
    commitCurrentChat(action)
  }, [uploadNavigation])
  const [selectedModel, setSelectedModel] = useState("")
  const selectedModelRef = useRef(selectedModel)
  selectedModelRef.current = selectedModel
  // Composer reasoning effort (Bajo/Medio/Alto/Extra/Máx), chosen at the foot
  // of the model menu. Persisted so the choice survives reloads; sent to the
  // backend as `reasoningEffort` and mapped there to the compute plan and the
  // provider's native thinking knob. Values stored by the old four-stop
  // slider ("Extra" = High, "Max" = Extra high) are migrated once.
  const [selectedEffort, setSelectedEffortState] = useState<string>(DEFAULT_COMPOSER_EFFORT)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(COMPOSER_EFFORT_STORAGE_KEY)
      const scale = window.localStorage.getItem(COMPOSER_EFFORT_SCALE_KEY)
      if (saved) setSelectedEffortState(migrateStoredComposerEffort(saved, scale))
      if (scale !== COMPOSER_EFFORT_SCALE) {
        if (saved) window.localStorage.setItem(COMPOSER_EFFORT_STORAGE_KEY, migrateStoredComposerEffort(saved, scale))
        window.localStorage.setItem(COMPOSER_EFFORT_SCALE_KEY, COMPOSER_EFFORT_SCALE)
      }
    } catch { /* ignore */ }
  }, [])
  const setSelectedEffort = useCallback((effort: string) => {
    const next = normalizeComposerEffort(effort)
    setSelectedEffortState(next)
    try {
      window.localStorage.setItem(COMPOSER_EFFORT_STORAGE_KEY, next)
      window.localStorage.setItem(COMPOSER_EFFORT_SCALE_KEY, COMPOSER_EFFORT_SCALE)
    } catch { /* ignore */ }
  }, [])
  const [selectProvider, setSelectedProivder] = useState("")
  const [availableModels, setAvailableModels] = useState<any[]>([])
  const [isMediaLoading, setMediaLoading] = useState(false)
  const [uploadedFiles, setUploadedFiles] = useState<any[]>([])
  const [hasInitialized, setHasInitialized] = useState(false)
  const [chatType, setChatType] = useState<'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis'>('text')
  const pollingRegistryRef = useRef<PollingRegistry | null>(null)
  if (!pollingRegistryRef.current) pollingRegistryRef.current = createPollingRegistry()
  const pollingRegistry = pollingRegistryRef.current
  const providerMountedRef = useRef(true)
  const [pagination, setPagination] = useState<PaginationInfo | null>(null)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  // First-page chat-list fetch in flight (initial load / resetChats). Kept
  // apart from `isLoading`, which tracks message streaming: the sidebar
  // skeleton must show while the list loads, not during every reply.
  const [isLoadingChatList, setIsLoadingChatList] = useState(false)
  const [failedListSession, setFailedListSession] = useState<AbortSignal | null>(null)
  const chatListOwner = useRef<string | null>(null)
  const [listedOwner, setListedOwner] = useState<string | null>(null)
  const chatListRequest = useRef<object | null>(null)
  const chatListPage = useRef<PaginationInfo | null>(null)
  const [hasMoreChats, setHasMoreChats] = useState(true)
  // One controller per conversation, including classification, attachments,
  // regenerations and edits. Derive both indicators from the same snapshot.
  // Only /ai/generate has a server-side chat controller. Documents,
  // plans and other dedicated endpoints cancel with their own signal.
  const chatRequests = useRef(new WeakSet<AbortController>())
  const detachedStreams = useRef(new WeakSet<AbortController>())
  const streamControllersRef = useRef(new Map<string, {
    streamId: string; controller: AbortController; idempotencyKey?: string; projectPermission?: LiveProjectPermission
  }>())
  const [activeStreamingChatIds, setActiveStreamingChatIds] = useState<string[]>([])
  const isStreaming = activeStreamingChatIds.length > 0
  const isLoading = isStreaming || isMediaLoading

  const pendingStopsRef = useRef(new Map<string, AbortController>())
  const [stoppingChatIds, setStoppingChatIds] = useState<string[]>([])
  const pendingStop = Boolean(currentChat && stoppingChatIds.includes(currentChat.id))
  const releasePendingStop = useCallback((chatId: string, controller?: AbortController) => {
    const pending = pendingStopsRef.current.get(chatId)
    if (!pending || (controller && pending !== controller)) return
    pendingStopsRef.current.delete(chatId)
    setStoppingChatIds(Array.from(pendingStopsRef.current.keys()))
  }, [])

  // Per-chat stream buffers — replaces the old global streamBufferRef
  // singleton. Previously, starting a new stream in chat B disposed
  // chat A's buffer via `streamBufferRef.current?.dispose()`, losing
  // any queued tokens that hadn't flushed yet. Now each chat has its
  // own buffer entry; only the SAME chat's old buffer is disposed.
  const streamBuffersRef = useRef<Map<string, StreamBuffer>>(new Map());
  // Corrections can arrive mid-stream (including an empty reset before a
  // retry). Keep the same buffer alive so later deltas still reach the UI.
  const applyStreamChange = bg.appendChunk
  const replaceStreamContent = useCallback((
    chatId: string, messageId: string, controller: AbortController, buffer: StreamBuffer, replacement: string,
  ) => {
    if (pendingStopsRef.current.has(chatId) || streamBuffersRef.current.get(chatId) !== buffer) return
    buffer.reset()
    applyStreamChange(chatId, replacement, { controller, replace: true })
    setCurrentChat(prev => {
      if (!prev || prev.id !== chatId) return prev
      return {
        ...prev, messages: prev.messages.map(message =>
          message.id === messageId ? { ...message, content: replacement } : message),
      }
    })
  }, [applyStreamChange, setCurrentChat])
  const getBackgroundStream = bg.get
  const markStreamStopped = useCallback((chatId: string, messageId: string, buffer: StreamBuffer) => {
    // The key is the live buffer, not just the conversation. A delayed
    // follower must not settle the next run's placeholder.
    if (streamBuffersRef.current.get(chatId) !== buffer) return
    buffer.flush()
    const partial = getBackgroundStream(chatId)?.partialContent
    const settle = (chat: Chat): Chat => {
      if (chat.id !== chatId) return chat
      const index = chat.messages?.findIndex(message => message.id === messageId && message.role === "ASSISTANT") ?? -1
      if (index < 0) return chat
      const messages = [...chat.messages]
      const message = messages[index]
      const content = partial ?? message.content ?? ""
      messages[index] = {
        ...finalizeAssistantPlaceholder(message),
        metadata: { ...parseMessageMetadata(message.metadata), stoppedByUser: true, stoppedEmpty: !content.trim() },
        content: content.trim() ? content : stoppedEmpty,
      }
      return { ...chat, messages }
    }
    setCurrentChat(previous => previous && settle(previous))
    setChats(previous => previous.map(chat => chat ? settle(chat) : chat))
  }, [getBackgroundStream, setCurrentChat])
  const chatsRef = useRef<Chat[]>([])
  const currentChatRef = useRef<Chat | null>(null)
  const currentUserIdRef = useRef<string | null>(isAuthenticated && user?.id ? String(user.id) : null)
  // All live annotations belong to the same placeholder and authenticated
  // session. React may apply the queued update after navigating or logging out.
  const traceTarget = useCallback((conversationId: string, messageId: string, signal: AbortSignal, session: AbortSignal) => {
    const owner = user?.id ? String(user.id) : null
    const sameOwner = () => !!owner && owner === currentUserIdRef.current && !session.aborted
    const isCancelled = () => !sameOwner() || signal.aborted || pendingStopsRef.current.has(conversationId)
    return {
      conversationId, messageId, signal, session, isCancelled,
      onLivePermission(request: AgentPermissionClient | undefined) {
        const live = streamControllersRef.current.get(conversationId)
        if (!live || live.controller.signal !== signal) return
        live.projectPermission = owner && !isCancelled()
          ? liveProjectPermission(request, owner, conversationId, messageId, session) : undefined
      },
      setChat(update: (chat: Chat) => Chat | null) {
        if (isCancelled()) return
        setCurrentChat(prev => {
          if (!prev || prev.id !== conversationId || !sameOwner() || (prev.userId && prev.userId !== owner)) return prev
          return update(prev)
        })
      },
    }
  }, [setCurrentChat, user?.id])

  const refreshOwnMemory = useCallback(() => {
    const owner = user?.id ? String(user.id) : null
    if (owner && owner === currentUserIdRef.current) void refreshMemoryStatus(owner, { invalidate: true })
  }, [user?.id])

  useEffect(() => {
    // React StrictMode intentionally runs setup → cleanup → setup in dev, so
    // ownership must be restored on every setup rather than only initialized
    // once by useRef.
    providerMountedRef.current = true
    return () => {
      // An in-flight serialized read can settle after timers are cleared. The
      // ownership fence makes its post-await isCurrent() false, preventing both
      // setState-after-unmount and a freshly re-armed timeout.
      providerMountedRef.current = false
      pollingRegistry.clearAll()
    }
  }, [pollingRegistry])

  useEffect(() => { chatsRef.current = chats }, [chats])
  useEffect(() => { currentChatRef.current = currentChat }, [currentChat])
  useEffect(() => {
    currentUserIdRef.current = isAuthenticated && user?.id ? String(user.id) : null
  }, [isAuthenticated, user?.id])

  const pendingMediaDeliveryKey = useMemo(
    () => pendingMediaDeliveryRefreshKey(currentChat?.messages), [currentChat?.messages],
  )
  const currentChatIsStreaming = Boolean(currentChat?.id && activeStreamingChatIds.includes(currentChat.id))
  useEffect(() => {
    const chatId = currentChat?.id
    const ownerId = user?.id ? String(user.id) : null
    if (!chatId || !ownerId || !isAuthenticated || !pendingMediaDeliveryKey || currentChatIsStreaming) return

    let disposed = false
    let poll: SerializedPreviewPollController | null = null
    const ownsChat = () => !disposed && providerMountedRef.current
      && currentUserIdRef.current === ownerId && currentChatRef.current?.id === chatId
      && !streamControllersRef.current.has(chatId) && document.visibilityState !== 'hidden'
    const stop = () => { poll?.stop(); poll = null }
    const start = () => {
      stop()
      if (!ownsChat()) return
      let consecutiveErrors = 0
      // Long recordings may take hours. Keep checking durable results while
      // this chat is visible, without starting another model turn or task.
      poll = startSerializedPreviewPoll({
        intervalMs: 30_000,
        read: async (signal) => {
          const response = await apiClient.getChat(chatId, { signal })
          if (!response?.chat || response.chat.id !== chatId || !Array.isArray(response.chat.messages)) {
            throw new Error('Invalid chat refresh response')
          }
          return response
        },
        isCurrent: ownsChat,
        onValue: (response) => {
          consecutiveErrors = 0
          const freshChat = response.chat
          const localChat = currentChatRef.current
          if (!localChat || !ownsChat()) return false
          const merged = mergeChatPreservingUserMessages(freshChat, localChat)
          setCurrentChat(prev => prev?.id === chatId ? mergeChatPreservingUserMessages(freshChat, prev) : prev)
          setChats(prev => prev.map(chat => chat.id === chatId ? mergeChatPreservingUserMessages(freshChat, chat) : chat))
          return Boolean(pendingMediaDeliveryRefreshKey(merged.messages))
        },
        onError: (error: any) => {
          const status = error?.status ?? error?.statusCode ?? error?.response?.status
          if (error?.name === 'AbortError' || [401, 403, 404, 410].includes(status)) return false
          // Back off failed reads without abandoning a durable result or
          // retrying its work. Focus/connectivity recovery can resume sooner.
          consecutiveErrors += 1
          return true
        },
        schedule: (callback, delayMs) => setTimeout(callback, consecutiveErrors > 0
          ? Math.min(120_000, 30_000 * (2 ** Math.min(3, consecutiveErrors - 1)))
          : delayMs),
        clear: (timer) => clearTimeout(timer),
      })
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') stop(); else start() }
    start()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', start)
    window.addEventListener('online', start)
    return () => {
      disposed = true
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', start)
      window.removeEventListener('online', start)
    }
  }, [currentChat?.id, user?.id, isAuthenticated, pendingMediaDeliveryKey, currentChatIsStreaming, setCurrentChat])

  const syncActiveStreamingState = useCallback(() => {
    setActiveStreamingChatIds(Array.from(streamControllersRef.current.keys()))
  }, [])

  const markChatStreaming = useCallback((chatId: string, streamId: string, controller: AbortController, idempotencyKey?: string) => {
    // A previous history check can return *after* this entire turn. A
    // live-controller check alone would then overwrite the newer reply.
    historyReadsRef.current.delete(chatId)
    if (latestSelectedChatIdRef.current === chatId) activeVisitRef.current = null
    if (deliveryNotice.current?.chatId === chatId) deliveryNotice.current.close()
    releasePendingStop(chatId)
    streamControllersRef.current.set(chatId, { streamId, controller, idempotencyKey })
    syncActiveStreamingState()
  }, [releasePendingStop, syncActiveStreamingState])

  const markChatIdle = useCallback((chatId: string, streamId: string, controller: AbortController) => {
    const tracked = streamControllersRef.current.get(chatId)
    // A retry can reuse a stream id. Only the exact local owner may release it.
    if (tracked?.controller !== controller || tracked.streamId !== streamId) return
    streamControllersRef.current.delete(chatId)
    syncActiveStreamingState()
  }, [syncActiveStreamingState])

  // All three streaming paths reconcile persisted IDs after delivery. A
  // response arriving after another turn, deletion or sign-out is obsolete.
  const cancelBackgroundStream = bg.cancel
  const syncCompletedTurn = useCallback((chatId: string, controller: AbortController, receiptOnly = false) => {
    const owner = currentUserIdRef.current
    const current = () => owner && owner === currentUserIdRef.current && !controller.signal.aborted &&
      !streamControllersRef.current.has(chatId) && getBackgroundStream(chatId)?.controller === controller
    const syncIds = async (attempt = 1) => {
      if (!current()) return
      try {
        const { chat } = receiptOnly
          ? await apiClient.getChat(chatId, { signal: controller.signal, cache: 'no-store', readOnly: true })
          : await apiClient.getChat(chatId)
        if (!current() || chat?.id !== chatId || (receiptOnly && chat.userId !== owner)) return
        setCurrentChat(prev => prev?.id === chatId && current() ? mergeChatPreservingUserMessages(chat, prev) : prev)
        setChats(prev => current() ? prev.map(item => item?.id === chatId
          ? mergeChatPreservingUserMessages(chat, item) : item) : prev)
      } catch {
        if (attempt < 3 && current()) setTimeout(() => syncIds(attempt + 1), 2000 * attempt)
      }
    }
    setTimeout(() => syncIds(), 2000)
  }, [getBackgroundStream, setCurrentChat])

  // The retry leader reads one turn at a time. A chat deletion must cancel
  // only that read, without tearing down retries for the owner's other chats.
  const retryReadRef = useRef<{ chatId: string; owner: string; controller: AbortController } | null>(null)
  const discardActiveStreamForChat = useCallback(
    (chatId: string, options: { notifyBackend?: boolean } = {}) => {
      if (!chatId) return

      const tracked = streamControllersRef.current.get(chatId)
      const streamIdToStop = tracked?.streamId
      try { tracked?.controller.abort() } catch { /* already aborted */ }
      streamControllersRef.current.delete(chatId)
      releasePendingStop(chatId)
      const owner = currentUserIdRef.current
      if (owner) clearPending(chatId, owner)
      const read = retryReadRef.current
      if (read?.chatId === chatId && read.owner === owner) read.controller.abort()
      bg.cancel(chatId)

      // Dispose this chat's buffer (per-chat, won't touch other chats')
      const buf = streamBuffersRef.current.get(chatId)
      if (buf) { buf.dispose(); streamBuffersRef.current.delete(chatId) }

      syncActiveStreamingState()

      if (options.notifyBackend && streamIdToStop && tracked && chatRequests.current.has(tracked.controller)) {
        apiClient.stopAIStream(streamIdToStop, chatId, "chat", tracked?.idempotencyKey)
          .catch((error) => {
            console.error("Failed to stop deleted chat stream:", error)
          })
      }
    },
    [bg, releasePendingStop, syncActiveStreamingState],
  )

  // Stable, identity-preserving snapshot getter for consumers that
  // need the full current chat occasionally (e.g. exporting from the
  // sidebar) without subscribing to its updates. Used by ChatList
  // consumers so the sidebar stays inert during token streams.
  const getCurrentChatSnapshot = useCallback(() => currentChatRef.current, [])

  // Detach before the background provider's passive cleanup can abort a
  // stream and run its callbacks. An explicit Stop already removed its
  // controller from the live map and must keep its terminal semantics.
  React.useLayoutEffect(() => {
    const buffers = streamBuffersRef.current;
    const controllers = streamControllersRef.current;
    const detached = detachedStreams.current
    const historyReads = historyReadsRef.current
    return () => {
      currentUserIdRef.current = null;
      currentChatRef.current = null
      chatsRef.current = []
      deliveryNotice.current?.close()
      activeVisitRef.current = null
      historyReads.clear()
      for (const buffer of buffers.values()) {
        buffer.dispose();
      }
      buffers.clear();
      for (const { controller } of controllers.values()) {
        detached.add(controller)
        controller.abort()
      }
      controllers.clear()
    };
  }, []);

  // This provider can stay mounted across login changes. A continuation
  // for A must never populate B's list, or a later visit to A.
  useEffect(() => {
    const owner = isAuthenticated && user?.id ? String(user.id) : null
    if (chatListOwner.current !== owner) {
      chatListOwner.current = owner
      setListedOwner(owner)
      setFailedListSession(null)
      chatListRequest.current = null
      chatListPage.current = null
      setChats([])
      setPagination(null)
      setHasMoreChats(true)
      setIsLoadingMore(false)
      setIsLoadingChatList(false)
      if (owner && hasInitialized) void loadUserChats()
    }
    if (owner && !hasInitialized) void initializeChat()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isAuthenticated])

  const initializeChat = async () => {
    if (hasInitialized) return

    // Chats and models are independent: start the sidebar list now so it
    // doesn't wait a models round-trip, and still loads if /ai/models fails.
    // loadUserChats catches its own errors, so this promise never rejects.
    const chatsPromise = loadUserChats()

    try {
      const modelsResponse = await apiClient.getAIModels(
        chatType.toString().toUpperCase() as 'TEXT' | 'IMAGE' | 'VIDEO'
      )
      devLog("modelsResponse", modelsResponse);

      const catalogModels = Array.isArray(modelsResponse?.models) ? modelsResponse.models : []
      const activeModels = chatType === 'text' ? filterTextCatalogModels(catalogModels) : catalogModels
      setAvailableModels(activeModels)

      const preferred = pickPreferredCatalogModel(activeModels, {
        current: selectedModelRef.current,
        pinned: getPinnedModel(),
        last: getLastModel(),
      })
      if (preferred?.name) {
        devLog("default model selected:", preferred)
        setSelectedModel(preferred.name)
        if (preferred.provider) setSelectedProivder(preferred.provider)
      } else {
        setSelectedModel("")
        setSelectedProivder("")
      }
    } catch (error) {
      // Transient catalog failure (deploy, 5xx, network blip): initialization
      // still completes so refreshModels (focus / picker open / online) and
      // the chatType effect can retry the catalog later.
      console.error("Failed to initialize chat models:", error)
    }

    await chatsPromise
    setHasInitialized(true)
  }

  useEffect(() => {
    const loadModelsForType = async () => {
      // Skip until the initial setup is complete.
      if (!hasInitialized) return;

      devLog(`chat type changed, fetching models for: ${chatType.toUpperCase()}`);

      try {
        const modelsResponse = await apiClient.getAIModels(
          chatType.toString().toUpperCase() as 'TEXT' | 'IMAGE' | 'VIDEO'
        );

        const catalogModels = Array.isArray(modelsResponse?.models) ? modelsResponse.models : [];
        const activeModels = chatType === 'text' ? filterTextCatalogModels(catalogModels) : catalogModels;
        setAvailableModels(activeModels);
        const preferred = pickPreferredCatalogModel(activeModels, {
          current: selectedModelRef.current,
          pinned: getPinnedModel(),
          last: getLastModel(),
        });
        if (preferred?.name) {
          setSelectedModel(preferred.name);
          setSelectedProivder(preferred.provider || "");
          devLog(`${activeModels.length} models loaded.`, activeModels);
        } else {
          setSelectedModel("");
          setSelectedProivder("");
          console.warn(`>>> Is type (${chatType}) ke liye koi models nahi mile.`);
        }
      } catch (e) {
        console.error(">>> Models load karte waqt error:", chatType, e);
      }
    };

    loadModelsForType();
  }, [chatType, hasInitialized]);

  // Re-fetch the available models on demand (used when the picker opens and
  // when the tab regains focus) so admin changes show up WITHOUT a full page
  // reload. Reconcile the selected row too: a model removed from this active
  // catalog must disappear from the selector immediately.
  const refreshModels = useCallback(async () => {
    if (!hasInitialized) return;
    try {
      const r = await apiClient.getAIModels(
        chatType.toString().toUpperCase() as 'TEXT' | 'IMAGE' | 'VIDEO'
      );
      if (Array.isArray(r?.models)) {
        const activeModels = chatType === 'text' ? filterTextCatalogModels(r.models) : r.models;
        setAvailableModels(activeModels);
        const preferred = pickPreferredCatalogModel(activeModels, {
          current: selectedModelRef.current,
          pinned: getPinnedModel(),
          last: getLastModel(),
        });
        setSelectedModel(preferred?.name || "");
        setSelectedProivder(preferred?.provider || "");
      }
    } catch {
      /* best-effort: keep the existing list on a transient failure */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatType, hasInitialized]);

  // Pick up admin model changes when the user tabs back to the app.
  useEffect(() => {
    if (!hasInitialized) return;
    const onFocus = () => { void refreshModels(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshModels(); };
    const onOnline = () => { void refreshModels(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [refreshModels, hasInitialized]);

  const loadUserChats = async (page = 1, limit = 20): Promise<ChatPageResult> => {
    const owner = chatListOwner.current
    const session = authSessionSignal()
    const first = page === 1
    if (!owner || owner !== currentUserIdRef.current || session.aborted) return "ignored"
    if (!first && chatListRequest.current) return "ignored"
    const request = {}
    chatListRequest.current = request
    const live = () => providerMountedRef.current && owner === currentUserIdRef.current &&
      owner === chatListOwner.current && !session.aborted && chatListRequest.current === request

    const failed = (): ChatPageResult => {
      if (!live()) return "ignored"
      if (first) {
        setFailedListSession(session)
        setHasMoreChats(false)
      }
      return "failed"
    }

    if (first) {
      setFailedListSession(null)
      chatListPage.current = null
      setIsLoadingMore(false)
      setIsLoadingChatList(true)
    } else setIsLoadingMore(true)

    try {
      const response = await apiClient.getChats({ page, limit })
      if (!live()) return "ignored"
      if (!Array.isArray(response?.chats)) return failed()
      // Legacy flat lists are a complete first page. No continuation can
      // advance the cursor without an explicit matching page and limit.
      const cursor = response.pagination ?? (first
        ? { page, limit, total: response.chats.length, pages: 1 } : null)
      if (cursor?.page !== page ||
          (cursor.limit !== limit && !(first && cursor.limit == null)) ||
          !Number.isSafeInteger(cursor.pages) || cursor.pages < 0 ||
          !Number.isSafeInteger(cursor.total) || cursor.total < 0) return failed()

      // Only the old authenticated flat list omitted owners. Paginated
      // responses always identify the account, including page one. Check
      // that before deduplication so an orphan cannot displace a valid id.
      const legacyFlatList = first && response.pagination == null
      const rows: Chat[] = response.chats.filter((c: Chat & { deletedAt?: unknown; isArchived?: boolean }) =>
        typeof c?.id === "string" && c.id && (c.userId === owner || (legacyFlatList && c.userId == null)) &&
        !c.deletedAt && !c.isArchived && !c.projectId)
      setChats(prev => {
        // A new chat can shift the offset while the request is in flight.
        // Check the current list and repeated IDs within this page together.
        const kept = first ? [] : prev
        const seen = new Set(kept.map(c => c?.id))
        const next = [...kept]
        for (const c of rows) {
          if (!seen.has(c.id)) {
            seen.add(c.id)
            next.push(c)
          }
        }
        return next
      })
      chatListPage.current = { page, limit, pages: cursor.pages, total: cursor.total }
      setPagination(chatListPage.current)
      setHasMoreChats(page < cursor.pages)
      return "loaded"
    } catch {
      return failed()
    } finally {
      if (chatListRequest.current === request) {
        chatListRequest.current = null
        if (first) setIsLoadingChatList(false)
        else setIsLoadingMore(false)
      }
    }
  }

  // Load more chats for infinite scroll, search, and the task dialog. A ref
  // closes the gap between two calls in one render or a just-completed GET.
  const loadMoreChats = useCallback(async (): Promise<ChatPageResult> => {
    const cursor = chatListPage.current
    if (!cursor || cursor.page >= cursor.pages) return "ignored"
    return loadUserChats(cursor.page + 1, cursor.limit)
  }, [])

  // A retry is only a read. Never clear an active draft, reset a newer
  // page or allow a click in both the dialog and sidebar to start two GETs.
  const retryChatList = useCallback(() => {
    if (!failedListSession || failedListSession.aborted || !providerMountedRef.current ||
        !listedOwner || listedOwner !== chatListOwner.current || chatListPage.current || chatListRequest.current) return
    void loadUserChats()
  }, [failedListSession, listedOwner])

  const resetChats = useCallback(() => {
    setChats([])
    setPagination(null)
    setHasMoreChats(true)
    void loadUserChats()
  }, [])

  const stopStreaming = useCallback(() => {
    const targetChatId = currentChatRef.current?.id
    if (!targetChatId) return
    const target = streamControllersRef.current.get(targetChatId)
    if (!target) return
    const { controller, streamId: streamIdToStop } = target
    pendingStopsRef.current.set(targetChatId, controller)
    setStoppingChatIds(Array.from(pendingStopsRef.current.keys()))
    markChatIdle(targetChatId, streamIdToStop, controller)
    controller.abort()

    // Flush any tokens still in the per-frame buffer so the user sees
    // the last batch before setting the stopped status. Dispose the buffer
    // so no queued update can overwrite the settled message.
    const buf = streamBuffersRef.current.get(targetChatId)
    if (buf) {
      buf.flush()
      buf.dispose()
      streamBuffersRef.current.delete(targetChatId)
    }
    const background = getBackgroundStream(targetChatId)
    const partial = background?.controller === controller ? background.partialContent : undefined
    cancelBackgroundStream(targetChatId, controller)

    // Update the last AI message to show it was stopped, and settle the
    // placeholder (activity steps, reasoning, progress stage) so nothing
    // keeps shimmering "live" after Stop.
    const settleStop = (prevChat: Chat) => {
      if (prevChat.id !== targetChatId) return prevChat;
      const lastMessageIndex = (prevChat.messages?.length ?? 0) - 1;
      if (lastMessageIndex >= 0 && prevChat.messages[lastMessageIndex].role === 'ASSISTANT') {
        const lastMessage = prevChat.messages[lastMessageIndex];
        const current = partial ?? (typeof lastMessage.content === 'string' ? lastMessage.content : '');
        // Generación detenida is a status, separate from copyable text.
        const updatedMessages = [...prevChat.messages];
        updatedMessages[lastMessageIndex] = {
          ...finalizeAssistantPlaceholder(lastMessage),
          metadata: { ...parseMessageMetadata(lastMessage.metadata), stoppedByUser: true, stoppedEmpty: !current.trim() },
          content: current.trim() ? current : stoppedEmpty,
        };
        return { ...prevChat, messages: updatedMessages };
      }
      return prevChat;
    }
    setCurrentChat(prevChat => prevChat && settleStop(prevChat))
    setChats(prev => prev.map(chat => chat ? settleStop(chat) : chat))

    if (!chatRequests.current.has(controller)) {
      releasePendingStop(targetChatId, controller)
      return
    }

    // An older Stop acknowledgement cannot clear a newer stop in this chat.
    const unconfirmed = () => {
      if (pendingStopsRef.current.get(targetChatId) !== controller) return
      const mark = (chat: Chat) => {
        if (chat.id !== targetChatId) return chat
        const last = chat.messages?.at(-1)
        const metadata = parseMessageMetadata(last?.metadata)
        if (last?.role !== "ASSISTANT" || metadata.stoppedByUser !== true) return chat
        return { ...chat, messages: [...chat.messages.slice(0, -1),
          { ...last, metadata: { ...metadata, stopUnconfirmed: true } }] }
      }
      setCurrentChat(prev => prev && mark(prev))
      setChats(prev => prev.map(chat => chat ? mark(chat) : chat))
    }
    void apiClient.stopAIStream(streamIdToStop, targetChatId, "chat", target.idempotencyKey)
      .then(result => { if ((result as { stopped?: boolean })?.stopped !== true) unconfirmed() })
      .catch(unconfirmed)
      .finally(() => releasePendingStop(targetChatId, controller))
  }, [cancelBackgroundStream, getBackgroundStream, markChatIdle, releasePendingStop, setCurrentChat])

  const addMessage = useCallback(
    async (content: string, fileIds?: any[], chat?: any, skipUserMessage?: boolean, intentOverride?: ChatIntent, options?: AddMessageOptions) => { // Added skipUserMessage and forceFlowChartDiagram parameters
      const activeChat = chat || currentChat; // Use provided chat or fallback to currentChat
      if (!activeChat || !user || !isAuthenticated) return false;
      const owner = String(user.id)
      const accessRevision = options?.accessRevision ?? composerRevision(owner)
      if (currentUserIdRef.current !== owner) return false
      if ((options?.researchArtifact || options?.documentRevision) && (streamControllersRef.current.has(activeChat.id)
        || currentChatRef.current?.id !== activeChat.id || intentOverride !== 'doc')) return false
      if (!sameComposerRevision(owner, accessRevision) ||
        (options?.requestEnvelope && !canReplayComposerRequest(owner, options.requestEnvelope))) {
        throw new Error("Cambiaron los permisos o el modo rápido. Revisa el mensaje antes de volver a enviarlo.")
      }
      if (chatType === 'text' && !isActiveCatalogSelection(selectedModel, availableModels)) {
        toast.error('No hay modelos activos. Activa uno desde Administración e inténtalo de nuevo.');
        return false;
      }
      const displayFiles = Array.isArray(fileIds)
        ? fileIds.filter(Boolean).map(normalizeMessageAttachment)
        : [];
      const normalizedFileIds = displayFiles
        .map(resolveAttachmentId)
        .filter((id): id is string => Boolean(id));
      const conversationForRouting = activeChat.messages || [];
      const historicalDocumentFileIds = !options?.reusePending && !options?.documentRevision && !options?.researchArtifact && !options?.answerOnly && !options?.codingWorkspace && normalizedFileIds.length === 0 && shouldUseExistingDocumentFileContext(content, conversationForRouting)
        ? collectRecentDocumentContextIds(conversationForRouting)
        : [];
      const requestFileIds = normalizedFileIds.length > 0 ? normalizedFileIds : historicalDocumentFileIds;
      const folderFileMetadata = buildAgentFileMetadata(displayFiles).flatMap((file) => (
        file.relativePath ? [{ id: file.id, relativePath: file.relativePath }] : []
      ));

      // Generate/persist the backend turn identity BEFORE the first attempt.
      // Offline/reload retries pass reusePending=true and reuse this exact key
      // instead of replacing the durable draft with a fresh stream identity.
      const catalogModel = resolveCatalogModel(selectedModel, availableModels, selectProvider);
      const pickerBadge = resolvePickerBadgeSource(catalogModel.name, availableModels, catalogModel.provider);
      if (catalogModel.replaced) {
        setSelectedModel(catalogModel.name);
        if (catalogModel.provider) setSelectedProivder(catalogModel.provider);
      }

      const requestedIdempotencyKey = typeof options?.idempotencyKey === 'string'
        ? options.idempotencyKey.trim()
        : '';
      const fromComposerQueue = options?.fromComposerQueue === true
      if (fromComposerQueue && !requestedIdempotencyKey) return false
      const optimisticTurn = options?.optimisticTurn
      if (optimisticTurn && (!skipUserMessage || options?.reusePending || !requestedIdempotencyKey ||
          !optimisticTurn.userMessageId || !optimisticTurn.assistantMessageId ||
          optimisticTurn.userMessageId === optimisticTurn.assistantMessageId ||
          (activeChat.userId !== undefined && activeChat.userId !== owner))) return false
      // The transport id is part of Stop ownership, not just presentation.
      // Persist/reuse it across reload followers so POST /stop-stream targets
      // the original server-side owner rather than a newly minted follower id.
      const requestedStreamId = typeof options?.streamId === 'string' && options.streamId.trim()
        ? options.streamId.trim()
        : safeUUID();
      const lightweightTurn = isLightweightConversationalPrompt(content)
      const requestEnvelope: PendingAIRequestEnvelope = options?.requestEnvelope
        ? { ...options.requestEnvelope }
        : {
            provider: catalogModel.provider,
            model: catalogModel.name,
            ...(options?.imageModel ? { imageModel: options.imageModel } : {}),
            ...(options?.imageProvider ? { imageProvider: options.imageProvider } : {}),
            ...(options?.imageQuality ? { imageQuality: options.imageQuality } : {}),
            reasoningEffort: selectedEffort,
            ...(folderFileMetadata.length ? { fileMetadata: folderFileMetadata } : {}),
            ...composerGenerateFlags(owner),
            ...(options?.workspaceMode ? { workspaceMode: options.workspaceMode } : {}),
            ...(options?.codingWorkspace ? { codingWorkspace: true } : {}),
            ...((options?.answerOnly || (lightweightTurn && !options?.codingWorkspace && options?.webSearchMode !== "dedicated") || composerGenerateFlags(owner).disableAgentic) ? { disableAgentic: true } : {}),
            ...(options?.codeReviewProjectId || options?.readingExcerpts ? {
              ...(options.readingExcerpts ? { readingExcerpts: true as const } : { codeReviewProjectId: options.codeReviewProjectId }),
              disableWebSearch: true, disableAgentic: true,
            } : mentionPayloadForGenerate(content, options?.mentionedApps || [])),
            ...(Array.isArray(options?.pinnedAppIds) && options.pinnedAppIds.length
              ? { pinnedAppIds: options.pinnedAppIds.slice(0, 4) }
              : {}),
            ...(options?.webSearchMode === 'dedicated' ? { webSearchMode: 'dedicated' } : {}),
            ...(Array.isArray(options?.skills) && options.skills.length
              ? { skills: options.skills.slice(0, 3) }
              : {}),
          };
      // A queued send already has its own durable owner. A second pending
      // draft could be replayed by another tab after this tab's lease expires.
      const pendingMessage = options?.reusePending || fromComposerQueue
        ? null
        : savePending(
            content,
            activeChat.id,
            requestFileIds?.length ? requestFileIds : undefined,
            intentOverride,
            requestedIdempotencyKey || undefined,
            requestEnvelope,
            String(user.id),
            requestedStreamId,
          );
      const turnIdempotencyKey = pendingMessage?.idempotencyKey
        || requestedIdempotencyKey
        || safeUUID();
      const streamId = pendingMessage?.streamId || requestedStreamId;
      const pendingOwnerId = String(user.id);
      const receipt = { owner: pendingOwnerId, chatId: activeChat.id, key: turnIdempotencyKey, prompt: content }
      const pendingIdentity = fromComposerQueue ? { idempotencyKey: turnIdempotencyKey } : {
        idempotencyKey: turnIdempotencyKey, turnKey: turnIdempotencyKey, streamId,
      }
      let turnAccepted = false
      const staleProbe = (signal?: AbortSignal) => signal && (
        signal.aborted || streamControllersRef.current.get(receipt.chatId)?.controller !== controller
      )
      const readTurnHistory = async (id: string, probe?: AbortSignal) => {
        if (staleProbe(probe) || currentUserIdRef.current !== owner || id !== receipt.chatId) return null
        const response = await apiClient.getChat(id, { cache: 'no-store', readOnly: true,
          ...(probe ? { signal: AbortSignal.any([controller.signal, traceSession, probe]) }
            : !fromComposerQueue && { signal: AbortSignal.any([controller.signal, traceSession]) }) })
        const chat = response?.chat ?? response
        if (staleProbe(probe) || currentUserIdRef.current !== owner || traceSession.aborted || controller.signal.aborted ||
            chat?.id !== id || chat?.userId !== owner || chat.deletedAt) return null
        // Losing the HTTP acknowledgement does not imply the question was
        // lost. Only the authenticated history can prove that it landed.
        if (!fromComposerQueue && hasAcceptedQuestion(chat, receipt)) rememberAcceptance()
        if ((fromComposerQueue || turnAccepted) && !confirmedTurnPair(chat, receipt)) return null
        return response
      }
      const reviewFailure = (kind: GenerateFailureKind, error: unknown): TurnReview | undefined => {
        const review = reviewForFailure(kind, error, receipt)
        if (review || (!fromComposerQueue && !turnAccepted)) return review
        // The failed bubble must not offer a second path through regenerate.
        return ['transport', 'empty', 'restarting'].includes(kind)
          ? reviewForFailure('unconfirmed', error, receipt)
          : { mode: 'blocked' }
      }
      const retryForContext = () => contextRetry(turnIdempotencyKey, {
        owner: pendingOwnerId, chatId: activeChat.id, streamId,
        revision: accessRevision, fileIds: requestFileIds, envelope: requestEnvelope,
      });
      const pendingVersion = {
        ownerId: pendingOwnerId,
        expected: pendingMessage ?? getPendingTurn(activeChat.id, turnIdempotencyKey, pendingOwnerId),
      }
      if (pendingVersion.expected?.content !== content) pendingVersion.expected = undefined
      const clearThisPendingTurn = () => clearPendingTurn(
        activeChat.id,
        turnIdempotencyKey,
        pendingVersion,
      );
      const rememberAcceptance = () => {
        if (turnAccepted || fromComposerQueue || traceSession.aborted || controller.signal.aborted ||
            currentUserIdRef.current !== owner || (activeChat.userId && activeChat.userId !== owner)) return
        turnAccepted = true
        // A reload or another tab must not need the in-memory flight map to
        // recognise a live answer. Never persist a replay cursor or token.
        // If the update fails, the pre-dispatch pause still protects the
        // draft. It must remain available for an explicit history check.
        markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingVersion, 'turn_accepted')
      }
      // Remove a second draft left by an older tab, never the queue entry.
      if (fromComposerQueue) clearThisPendingTurn()
      const turnMetadata = JSON.stringify({
        ...(requestEnvelope.codeReviewProjectId ? { source: "coding.quote" } : {}),
        ...(requestEnvelope.readingExcerpts ? { source: "reader.quotes" } : {}),
        idempotencyKey: turnIdempotencyKey,
        ...(intentOverride === "doc" || intentOverride === "ppt" ? {
          source: "doc.generate",
          documentInput: options?.researchArtifact ? "sources" : requestFileIds.length ? "files"
            : options?.skills?.length ? "skills" : options?.documentRevision ? "request" : "context",
        } : {}),
      });
      // A new turn in this chat: older drafts of the chat are never replayed
      // after it (that would answer an old prompt out of order). Replays of
      // this very turn (reusePending) keep the others as they are.
      if (!options?.reusePending) {
        supersedeOtherTurns(activeChat.id, turnIdempotencyKey, pendingOwnerId);
      }

      // STEP 1: User ka message UI mein dikhayein (agar already nahi dikhaya gaya)
      if (!skipUserMessage) {
        const userMessage: Message = {
          id: `msg-user-${safeUUID()}`,
          chatId: activeChat.id,
          role: 'USER',
          content,
          timestamp: new Date().toISOString(),
          files: displayFiles.length ? displayFiles : undefined,
          metadata: turnMetadata,
        };

        // Update chat with user message. Never steal focus: if the user already
        // switched to another chat (background send / queue drain), only touch
        // the chats cache — the active view must stay on what they're reading.
        const updatedMessages = [...activeChat.messages, userMessage];
        const updatedChat = { ...activeChat, messages: updatedMessages };

        setCurrentChat((prev) => (prev?.id === activeChat.id ? updatedChat : prev));
        setChats((prev) => prev.filter(c => c && c.id).map((c) => (c.id === activeChat.id ? updatedChat : c)));
      }

      // STEP 2: AI ke jawab ke liye placeholder.
      // Collision-proof + chat-scoped id: `Date.now()` alone collides when two
      // chats start in the same millisecond (e.g. a queue-drain burst), and the
      // reasoning/agent-trace SSE handlers patch by message id — a collision
      // rendered chat A's thinking trace + tool timeline inside chat B.
      const existingTurn = options?.reusePending
        ? findPendingTurnMatch(activeChat.messages || [], {
            idempotencyKey: turnIdempotencyKey,
          })
        : { assistantIndex: -1 };
      const existingPlaceholder = existingTurn.assistantIndex >= 0
        ? activeChat.messages?.[existingTurn.assistantIndex]
        : null;
      const aiMessagePlaceholder: Message = existingPlaceholder
        ? {
            ...existingPlaceholder,
            content: '',
            error: undefined,
            contextRetry: undefined,
            turnReview: undefined,
            metadata: turnMetadata,
            model: pickerBadge,
          }
        : {
            id: `msg-ai-${activeChat.id}-${safeUUID()}`,
            chatId: activeChat.id,
            role: 'ASSISTANT',
            content: '',
            timestamp: new Date().toISOString(),
            metadata: turnMetadata,
            model: pickerBadge,
            activityLog: [],
            thinkingStartedAt: Date.now(),
          };
      const reuseAssistantPlaceholder = Boolean(existingPlaceholder);
      // Match the placeholder that the composer already painted, including
      // when React has not committed it to the history cache yet.
      const projectedQuestion: Message | null = optimisticTurn ? {
        id: optimisticTurn.userMessageId, chatId: activeChat.id, role: "USER", content,
        timestamp: aiMessagePlaceholder.timestamp, metadata: turnMetadata,
        files: displayFiles.length ? displayFiles : undefined,
      } : null
      const beginReply = (target: Chat) => {
        if (target.id !== activeChat.id) return target
        if (optimisticTurn && projectedQuestion) {
          return attachOptimisticReply(target, receipt, optimisticTurn, projectedQuestion, aiMessagePlaceholder)
        }
        const messages = target.messages || []
        return {
          ...target,
          messages: reuseAssistantPlaceholder
            ? messages.map(message => message.id === aiMessagePlaceholder.id ? aiMessagePlaceholder : message)
            : [...messages, aiMessagePlaceholder],
        }
      }
      setCurrentChat(prev => prev ? beginReply(prev) : prev)
      setChats(prev => prev.filter(c => c && c.id).map(beginReply))

      if (!options?.preserveComposerAttachments) setUploadedFiles([]);
      const controller = new AbortController();
      const traceSession = authSessionSignal()
      markChatStreaming(activeChat.id, streamId, controller, turnIdempotencyKey);
      let streamFailed = false;
      let terminalSucceeded = false;
      let waitsForDefaultStreamTerminal = false;
      // Cross-tab in-flight lease on this turn's pending draft (default branch).
      let turnLeaseTimer: ReturnType<typeof setInterval> | null = null;
      const throwIfTurnCancelled = () => {
        if (!controller.signal.aborted && !pendingStopsRef.current.has(activeChat.id)) return;
        const cancelled = new Error('Request aborted');
        cancelled.name = 'AbortError';
        throw cancelled;
      };
      try {
        const intent = intentOverride || await aiService.classifyIntent(content, conversationForRouting);
        throwIfTurnCancelled();
        if (currentUserIdRef.current !== owner || !sameComposerRevision(owner, accessRevision)) {
          markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingVersion, "preferences_changed")
          throw new Error("Cambiaron los permisos o el modo rápido. Revisa el mensaje antes de volver a enviarlo.")
        }
        const professionalPrompt = buildProfessionalCapabilityPrompt(intent, content);
        devLog('intent', intent);

        if (intent === 'chart') {
          const fileId = normalizedFileIds.length > 0 ? normalizedFileIds[0] : undefined;
          throwIfTurnCancelled();
          const chartResponse = await apiClient.generateChart({
            prompt: professionalPrompt,
            displayPrompt: content,
            chatId: activeChat.id,
            fileId,
          }, { signal: controller.signal });
          throwIfTurnCancelled();

          const { assistantMessage } = chartResponse;

          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg) =>
              msg.id === aiMessagePlaceholder.id ? assistantMessage : msg
            );
            return { ...prevChat, messages: newMessages };
          });

        } else if (intent === 'figma') {
          // Handle Figma flowchart generation
          throwIfTurnCancelled();
          const figmaResponse = await apiClient.generateFigmaFlowchart({
            prompt: professionalPrompt,
            displayPrompt: content,
            chatId: activeChat.id,
            conversationHistory: activeChat.messages || [],
          }, { signal: controller.signal });
          throwIfTurnCancelled();

          const { assistantMessage } = figmaResponse;

          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg) =>
              msg.id === aiMessagePlaceholder.id ? assistantMessage : msg
            );
            return { ...prevChat, messages: newMessages };
          });

        } else if (intent === 'artifact') {
          // Interactive React artefact — calculators, simulators,
          // quizzes, dashboards with inputs. Server emits JSX; front
          // mounts it in a sandboxed iframe with React + Babel +
          // curated CDN libs.
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);
          let finalMsg: any = null;
          let lastStage = 'Diseñando el artefacto';
          let lastPct = 0;
          const renderProgress = () => {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id
                  ? { ...m, content: '', progressStage: lastStage, progressPct: lastPct }
                  : m
              );
              return { ...prev, messages: msgs };
            });
          };
          try {
            throwIfTurnCancelled();
            await apiClient.generateArtifactStream(
              { prompt: professionalPrompt, displayPrompt: content, chatId: activeChat.id, model: catalogModel.name },
              (ev: any) => {
                if (controller.signal.aborted) return;
                if (ev.type === 'stage') {
                  lastStage = ev.label || lastStage;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  renderProgress();
                } else if (ev.type === 'final') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: ev.content || 'Listo.',
                    files: ev.file ? [ev.file] : [],
                  };
                } else if (ev.type === 'error') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: `No pude generar el artefacto: ${ev.error || 'error desconocido'}.`,
                    files: [],
                  };
                }
              },
              { signal: controller.signal },
            );
          } catch (err: any) {
            if (err?.name !== 'AbortError') {
              finalMsg = finalMsg || {
                id: aiMessagePlaceholder.id,
                role: 'ASSISTANT',
                content: `No pude generar el artefacto: ${err?.message || 'error de red'}.`,
                files: [],
              };
            }
          }
          throwIfTurnCancelled();
          if (finalMsg) {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id ? finalMsg : m
              );
              return { ...prev, messages: msgs };
            });
          }

        } else if ((intent === 'doc' || intent === 'ppt') && !options?.researchArtifact && looksLikeExplicitDocumentEdit(content)) {
          // Verified edits must go through F1 /api/docs/jobs. Never recreate
          // the file on the legacy /api/doc/generate path.
          const blocked = {
            id: aiMessagePlaceholder.id,
            role: 'ASSISTANT' as const,
            content: 'Adjunta o exporta el documento original para aplicar la edición verificada. No se usó el editor anterior.',
            files: [],
          };
          setCurrentChat((prev) => {
            if (!prev) return prev;
            const msgs = prev.messages.map((m: any) =>
              m.id === aiMessagePlaceholder.id ? blocked : m
            );
            return { ...prev, messages: msgs };
          });

        } else if (intent === 'doc' || intent === 'ppt') {
          // Document generation — Word, Excel, PowerPoint, PDF and exports
          // share cancellation, visible progress and the owned turn receipt.
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);
          let finalMsg: any = null;
          let lastStage = 'Generando documento';
          let lastPct = 0;
          // The AgentRunner's step rows (stage v2) → the same timeline as chat turns.
          let docActivity: ActivityStep[] = [];
          const updateDocument = (patch: (chat: Chat) => Chat) => {
            const apply = (chat: Chat) => currentUserIdRef.current === owner && chat?.id === activeChat.id
              && !controller.signal.aborted ? patch(chat) : chat;
            setCurrentChat(prev => prev ? apply(prev) : prev);
            setChats(prev => prev.map(apply));
          };
          const renderProgress = () => {
            const step = { progressStage: lastStage, progressPct: lastPct, activityLog: docActivity };
            updateDocument(chat => ({
              ...chat, messages: (chat.messages || []).map(row => row.id === aiMessagePlaceholder.id
                ? { ...row, content: '', ...step } : row),
            }));
          };
          try {
            const payload = options?.researchArtifact
              ? buildResearchExport(options.researchArtifact)
              : buildDocumentChatRequest({
                  prompt: content, chatId: activeChat.id, model: catalogModel.name, fileIds: requestFileIds,
                });
            const docRequest = {
              ...payload, chatId: activeChat.id, model: catalogModel.name, idempotencyKey: turnIdempotencyKey,
              ...(options?.documentRevision ? { inputScope: "standalone" as const } : {}),
              ...(!options?.researchArtifact && options?.skills?.length ? { skills: options.skills.slice(0, 3) } : {}),
            };
            throwIfTurnCancelled();
            await apiClient.generateDocStream(
              docRequest,
              (ev: any) => {
                if (controller.signal.aborted) return;
                if (ev.type === 'stage') {
                  lastStage = ev.label || lastStage;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  if (ev.tool || ev.callId) docActivity = appendActivity(docActivity, ev);
                  renderProgress();
                } else if (ev.type === 'final' || ev.type === 'error') {
                  finalMsg = documentDelivery(ev, aiMessagePlaceholder, turnIdempotencyKey);
                }
              },
              { signal: controller.signal },
            );
          } catch (err: any) {
            if (err?.name === 'AbortError') throw err;
            finalMsg = documentDelivery({
              type: 'error', message: err?.message || 'No pude confirmar la entrega del documento.',
            }, aiMessagePlaceholder, turnIdempotencyKey);
          }
          throwIfTurnCancelled();
          if (currentUserIdRef.current !== owner) return false;
          if (finalMsg) {
            const delivered = docActivity.length && !finalMsg.activityLog?.length
              ? { ...finalMsg, activityLog: finalizeActivity(docActivity), thinkingStartedAt: aiMessagePlaceholder.thinkingStartedAt, thinkingEndedAt: Date.now() }
              : finalMsg;
            updateDocument(chat => deliverDocumentTurn(chat, aiMessagePlaceholder.id, delivered));
          }

        } else if (intent === 'viz') {
          // Data-visualisation dispatch. The server picks the best
          // renderer (matplotlib PNG for static reports, Plotly for
          // interactive, Chart.js / Recharts for dashboards, D3 for
          // custom visuals, Mermaid for diagrams) and emits an
          // assistant message with a single `viz`-typed file. Inline
          // rendering is handled by <VizArtifactDisplay/>.
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);
          let finalMsg: any = null;
          let lastStage = 'Generando visualización';
          let lastPct = 0;
          const renderProgress = () => {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id
                  ? { ...m, content: '', progressStage: lastStage, progressPct: lastPct }
                  : m
              );
              return { ...prev, messages: msgs };
            });
          };
          try {
            throwIfTurnCancelled();
            await apiClient.generateVizStream(
              { prompt: professionalPrompt, displayPrompt: content, chatId: activeChat.id, model: catalogModel.name },
              (ev: any) => {
                if (controller.signal.aborted) return;
                if (ev.type === 'stage') {
                  lastStage = ev.label || lastStage;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  renderProgress();
                } else if (ev.type === 'final') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: ev.content || 'Listo.',
                    files: ev.file ? [ev.file] : [],
                  };
                } else if (ev.type === 'error') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: `No pude generar la visualización: ${ev.error || 'error desconocido'}.`,
                    files: [],
                  };
                }
              },
              { signal: controller.signal },
            );
          } catch (err: any) {
            if (err?.name !== 'AbortError') {
              finalMsg = finalMsg || {
                id: aiMessagePlaceholder.id,
                role: 'ASSISTANT',
                content: `No pude generar la visualización: ${err?.message || 'error de red'}.`,
                files: [],
              };
            }
          }
          throwIfTurnCancelled();
          if (finalMsg) {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id ? finalMsg : m
              );
              return { ...prev, messages: msgs };
            });
          }

        } else if (intent === 'math') {
          // Math / science solver via SSE. The backend streams staging
          // events ("Analizando el problema → Consultando modelo →
          // Ejecutado Python en 340 ms → Formateando respuesta con
          // LaTeX") then emits the final markdown string, which the
          // existing ReactMarkdown + remark-math + rehype-katex
          // pipeline renders with KaTeX automatically.
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);

          let finalMsg: any = null;
          let lastStage = 'Resolviendo';
          let lastPct = 0;

          const renderProgress = () => {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id
                  ? { ...m, content: '', progressStage: lastStage, progressPct: lastPct }
                  : m
              );
              return { ...prev, messages: msgs };
            });
          };

          try {
            throwIfTurnCancelled();
            await apiClient.solveMathStream(
              { prompt: professionalPrompt, displayPrompt: content, chatId: activeChat.id, model: catalogModel.name },
              (ev: any) => {
                if (controller.signal.aborted) return;
                if (ev.type === 'stage') {
                  lastStage = ev.label || lastStage;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  renderProgress();
                } else if (ev.type === 'final') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: ev.content || 'Listo.',
                    files: [],
                  };
                } else if (ev.type === 'error') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: `No pude resolver el problema: ${ev.error || 'error desconocido'}.`,
                    files: [],
                  };
                }
              },
              { signal: controller.signal },
            );
          } catch (err: any) {
            if (err?.name !== 'AbortError') {
              finalMsg = finalMsg || {
                id: aiMessagePlaceholder.id,
                role: 'ASSISTANT',
                content: `No pude resolver el problema: ${err?.message || 'error de red'}.`,
                files: [],
              };
            }
          }

          throwIfTurnCancelled();
          if (finalMsg) {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id ? finalMsg : m
              );
              return { ...prev, messages: msgs };
            });
          }

        } else if (intent === 'plan') {
          // Architectural floor-plan DXF generation via SSE. The server
          // emits progress events (stage / tokens) so the user sees
          // "Consultando modelo · 2.3k tokens · 45%" instead of a silent
          // spinner for 30-60s. On `final`/`error` we swap the
          // placeholder for the assistant message returned by the
          // backend (which is already persisted in the DB).
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);

          let finalMsg: any = null;
          let lastStage = 'Generando plano';
          let lastPct = 0;
          let tokenCount = 0;

          const renderProgress = () => {
            // When the LLM is streaming tokens, append a compact
            // counter to the stage so the user sees motion even
            // while pct hovers in one band.
            const stageLabel = tokenCount
              ? `${lastStage} · ${(tokenCount / 1000).toFixed(1)}k tokens`
              : lastStage;
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id
                  ? { ...m, content: '', progressStage: stageLabel, progressPct: lastPct }
                  : m
              );
              return { ...prev, messages: msgs };
            });
          };

          try {
            throwIfTurnCancelled();
            await apiClient.generatePlanStream(
              { prompt: professionalPrompt, displayPrompt: content, chatId: activeChat.id, model: catalogModel.name },
              (ev: any) => {
                if (controller.signal.aborted) return;
                if (ev.type === 'stage') {
                  lastStage = ev.label || lastStage;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  renderProgress();
                } else if (ev.type === 'tokens') {
                  tokenCount = ev.count || tokenCount;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  renderProgress();
                } else if (ev.type === 'final') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: 'Plano generado.',
                    files: [{ type: 'plan', dxf: ev.dxf, plan: ev.plan }],
                  };
                } else if (ev.type === 'error') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: `No pude generar el plano: ${ev.error || 'error desconocido'}.`,
                    files: [],
                  };
                }
              },
              { signal: controller.signal },
            );
          } catch (err: any) {
            if (err?.name !== 'AbortError') {
              finalMsg = finalMsg || {
                id: aiMessagePlaceholder.id,
                role: 'ASSISTANT',
                content: `No pude generar el plano: ${err?.message || 'error de red'}.`,
                files: [],
              };
            }
          }

          throwIfTurnCancelled();
          if (finalMsg) {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id ? finalMsg : m
              );
              return { ...prev, messages: msgs };
            });
          }

        } else {
          waitsForDefaultStreamTerminal = true;
          // This branch is protected by the backend's turn-idempotency
          // contract. Persist both the resolved intent and the exact original
          // model/provider envelope before opening the socket so a reload
          // cannot retry the same key using the user's newer model selection.
          const retryablePending = fromComposerQueue ? undefined : prepareTurnDispatch(
            activeChat.id,
            turnIdempotencyKey,
            intent,
            requestEnvelope,
            pendingVersion,
          );
          if (retryablePending) pendingVersion.expected = retryablePending
          else if (options?.reusePending && !fromComposerQueue) {
            // A retry cannot leave its old automatic row behind. A first
            // direct send still works when storage is entirely unavailable.
            throw Object.assign(new Error(GENERATE_ERROR_COPY.unconfirmed), { kind: "unconfirmed", retryable: false })
          }
          // This tab now streams the turn: other tabs (and this tab's own
          // online/heartbeat replays) must not re-send it meanwhile. The
          // lease is refreshed while streaming and released in `finally`.
          markTurnInFlight(activeChat.id, turnIdempotencyKey, pendingVersion);
          turnLeaseTimer = setInterval(() => {
            refreshTurnLease(activeChat.id, turnIdempotencyKey, pendingVersion);
          }, TURN_LEASE_REFRESH_MS);
          let turnLeaseTouchedAt = Date.now();
          const touchTurnLease = () => {
            const now = Date.now();
            if (now - turnLeaseTouchedAt < TURN_LEASE_TOUCH_MS) return;
            turnLeaseTouchedAt = now;
            refreshTurnLease(activeChat.id, turnIdempotencyKey, pendingVersion);
          };
          const activeRequestEnvelope = retryablePending?.requestEnvelope || requestEnvelope;

          // Register this chat's stream in the BackgroundStreams
          // context so it keeps accruing tokens even if the user
          // switches to a different chat. The sidebar pill reads
          // from there to show "N chats en progreso".
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);

          // Per-frame buffer: accumulate SSE chunks and apply to React
          // state once per animation frame. Without this, a long answer
          // does hundreds of full-chat re-renders per second.
          // Per-chat: only dispose THIS chat's old buffer, never another
          // chat's active buffer (parallel conversations safe).
          streamBuffersRef.current.get(activeChat.id)?.dispose();
          const fgBuffer = createStreamBuffer({
            onFlush: (joined) => {
              setCurrentChat((prevChat) => {
                if (!prevChat) return prevChat;
                if (prevChat.id !== activeChat.id) return prevChat;
                // Use the background-streams partialContent as the authoritative
                // running text when available. bg.appendChunk (above) always runs
                // before fgBuffer.append, so partialContent is a superset of what
                // has been flushed — this both avoids the double-append race that
                // naive selectChat hydration would introduce and lets the answer
                // survive a switch-away/switch-back. Falls back to the local
                // append when the bg entry was already garbage-collected.
                const authoritative = bg.get(activeChat.id)?.partialContent;
                const newMessages = prevChat.messages.map((msg) => {
                  if (msg.id === aiMessagePlaceholder.id) {
                    return settleActivity({
                      ...msg,
                      content: authoritative ?? (msg.content + joined),
                    });
                  }
                  return msg;
                });
                return { ...prevChat, messages: newMessages };
              });
            },
          });
          streamBuffersRef.current.set(activeChat.id, fgBuffer);

          // A queue entry is unblocked only by a non-empty live answer with a
          // completed run, or by the authenticated receipt for this exact turn.
          // HTTP 200 and [DONE] also terminate interrupted and failed runs.
          let receivedText = false
          let receivedHistory = false
          let awaitingAgent = false
          let failedAgent = false
          const recoverPersistedTurnNow = async (recoverOptions?: PersistedTurnRead) => {
            const cancelled = () => staleProbe(recoverOptions?.signal) || controller.signal.aborted || traceSession.aborted ||
              currentUserIdRef.current !== owner || pendingStopsRef.current.has(activeChat.id);
            const recovered = await pollPersistedAssistantTurn({
              getChat: id => readTurnHistory(id, recoverOptions?.signal),
              chatId: activeChat.id,
              pending: pendingIdentity,
              attempts: recoverOptions?.attempts ?? 4,
              delayMs: 0,
              isCancelled: cancelled,
            });
            if (!recovered?.chat || cancelled()) return false;
            const commit = () => {
              if (cancelled()) return false;
              receivedHistory = true
              setCurrentChat((prev) => {
                if (!prev || prev.id !== activeChat.id) return prev;
                return mergeChatPreservingUserMessages(recovered.chat, prev);
              });
              setChats((prev) => prev.filter((c) => c && c.id).map((c) => (
                c.id === activeChat.id ? mergeChatPreservingUserMessages(recovered.chat, c) : c
              )));
              return true;
            };
            if (!recoverOptions?.defer) return commit();
            recoverOptions.defer(commit);
            return true;
          };

          const trace = traceTarget(activeChat.id, aiMessagePlaceholder.id, controller.signal, traceSession)
          const reasoningStreamHandlers = createReasoningHandlers(trace)
          const { finish: finishReasoning } = reasoningStreamHandlers
          let stopAcknowledged = false
          const isUserStopped = () => stopAcknowledged || controller.signal.aborted || pendingStopsRef.current.has(activeChat.id);
          const finalizePlaceholder = (opts: { error?: string | null; markEmpty?: boolean; contextRetry?: ContextRetry; turnReview?: TurnReview }) => {
            setCurrentChat((prevChat) => {
              if (!prevChat || prevChat.id !== activeChat.id) return prevChat;
              return {
                ...prevChat,
                messages: prevChat.messages.map((msg) => (
                  msg.id === aiMessagePlaceholder.id ? finalizeAssistantPlaceholder(msg, opts) : msg
                )),
              };
            });
          };

          // STEP 3: Nayi streaming API call karein
          throwIfTurnCancelled();
          chatRequests.current.add(controller)
          await apiClient.generateAIStream(
            buildPendingGeneratePayload({
              pending: retryablePending,
              fallbackEnvelope: activeRequestEnvelope,
              prompt: content,
              chatId: activeChat.id,
              files: requestFileIds,
              streamId: streamId,
              idempotencyKey: turnIdempotencyKey,
            }),
            (chunk) => {
              touchTurnLease();
              if (chunk.trim()) receivedText = true
              // Always accumulate in the background-streams store so
              // the user sees progress even if they navigated away.
              bg.appendChunk(activeChat.id, chunk, { controller });

              // User Stop still drops foreground tokens. Safari abort after a
              // completed Mini turn must still paint replayed content.
              if (pendingStopsRef.current.has(activeChat.id)) {
                return;
              }

              // Queue the chunk; the buffer flushes once per frame.
              fgBuffer.append(chunk);
            },
            async function onChatReplyClose() {
              // A previous socket may finish after Stop and a new send.
              if (streamBuffersRef.current.get(activeChat.id) !== fgBuffer) return
              const mustCheck = fromComposerQueue && !receivedHistory && (!receivedText || awaitingAgent)
              terminalSucceeded = !fromComposerQueue || (!isUserStopped() && !mustCheck && !failedAgent)
              finishReasoning();
              fgBuffer.flush();
              fgBuffer.dispose();
              streamBuffersRef.current.delete(activeChat.id);
              // The stream is over: no activity step stays "active".
              setCurrentChat((prevChat) => {
                if (!prevChat || prevChat.id !== activeChat.id) return prevChat;
                return {
                  ...prevChat,
                  messages: prevChat.messages.map((msg) => (msg.id === aiMessagePlaceholder.id ? settleActivity(msg) : msg)),
                };
              });
              // A contentless [DONE] can follow an interrupted accepted
              // stream. The parser already tried history before closing.
              if (turnAccepted && !receivedText && !receivedHistory && !isUserStopped()) {
                terminalSucceeded = false
                streamFailed = true
                bg.fail(activeChat.id, 'turn_unconfirmed', controller)
                finalizePlaceholder({ error: GENERATE_ERROR_COPY.unconfirmed,
                  turnReview: reviewForFailure('unconfirmed', undefined, receipt) })
                return
              }
              clearThisPendingTurn();
              if (terminalSucceeded) bg.complete(activeChat.id, controller);
              // Fold final partial into chats list so a background-finished
              // chat is fully readable when the user re-opens it.
              const finalPartial = bg.get(activeChat.id)?.partialContent;
              if (finalPartial) {
                setChats((prev) =>
                  prev.filter((c) => c && c.id).map((c) => {
                    if (c.id !== activeChat.id) return c;
                    return {
                      ...c,
                      messages: hydrateTrailingAssistant(c.messages || [], finalPartial),
                    };
                  }),
                );
              }
              let recoveredOnClose = receivedHistory;
              if (fromComposerQueue) {
                if (!isUserStopped() && !failedAgent && mustCheck) {
                  try { recoveredOnClose = await recoverPersistedTurnNow({ attempts: 1 }) } catch { /* leave for review */ }
                  terminalSucceeded = recoveredOnClose && !isUserStopped()
                  if (terminalSucceeded) bg.complete(activeChat.id, controller)
                }
                if (!terminalSucceeded) {
                  streamFailed = true
                  if (isUserStopped()) bg.cancel(activeChat.id, controller)
                  else bg.fail(activeChat.id, 'queue_unconfirmed', controller)
                }
              } else if (!stopAcknowledged && !receivedHistory && !receivedText && shouldPollPersistedTurnOnStreamClose({
                deliveredContent: finalPartial,
                seenDone: true,
                streamFailed,
              })) {
                try { recoveredOnClose = await recoverPersistedTurnNow(); } catch { /* getChat failed; finally still idles */ }
              }
              // A close with nothing delivered and nothing recovered must not
              // leave «Pensando» on screen: settle the bubble and, when it is
              // really empty, say so (a later sync still replaces it).
              if (!finalPartial && !recoveredOnClose && !isUserStopped()) {
                finalizePlaceholder({ markEmpty: true });
              }
              if (!controller.signal.aborted && !pendingStopsRef.current.has(activeChat.id)) {
                syncCompletedTurn(activeChat.id, controller, turnAccepted || fromComposerQueue)
              }
            },
            function onChatReplyError(error) {
              if (streamBuffersRef.current.get(activeChat.id) !== fgBuffer) return
              streamFailed = true;
              console.error("Streaming failed:", error);
              // Flush whatever made it through before the error so the
              // partial answer is visible, then dispose.
              fgBuffer.flush();
              fgBuffer.dispose();
              streamBuffersRef.current.delete(activeChat.id);
              // Preserve the authoritative background partial before moving
              // the entry to error. Otherwise switching away/back hydrates
              // the stale chat cache and the visible partial disappears.
              const failedPartial = bg.get(activeChat.id)?.partialContent;
              if (failedPartial) {
                setCurrentChat((prev) => {
                  if (!prev || prev.id !== activeChat.id) return prev;
                  return { ...prev, messages: hydrateTrailingAssistant(prev.messages || [], failedPartial) };
                });
                setChats((prev) => prev.filter((chat) => chat && chat.id).map((chat) => (
                  chat.id === activeChat.id
                    ? { ...chat, messages: hydrateTrailingAssistant(chat.messages || [], failedPartial) }
                    : chat
                )));
              }
              // Mirror the outcome into BackgroundStreams: a user Stop clears
              // the entry (no error dot); a real failure shows the error state.
              if (isUserStopped()) {
                bg.cancel(activeChat.id, controller);
              } else {
                bg.fail(activeChat.id, error?.message || 'stream failed', controller);
              }
              finishReasoning();

              // One classification drives everything: the upgrade prompt is
              // only for the user's own plan quota / credits, never a bare 429.
              const errorMessage = error?.message || '';
              const errorData = (error as any)?.errorData;
              const failure = describeGenerateFailure(error);
              const userStopped = isUserStopped() || error.name === 'AbortError';

              // The durable draft follows the failure kind: a retryable one
              // (network, rate limit, restart…) replays automatically no
              // sooner than the server hint; anything else waits for a manual
              // «Reintentar» and is never auto-replayed. A failure after part
              // of the answer was painted is never replayed (the replay would
              // reset what the user is reading).
              if (!userStopped && !turnAccepted) {
                if (!fromComposerQueue && failure.retryable && !(error as any)?.contentDelivered) {
                  scheduleTurnRetry(activeChat.id, turnIdempotencyKey, pendingVersion, {
                    retryAfterMs: failure.retryAfterMs,
                    minDelayMs: PENDING_REPLAY_MIN_DELAY_MS,
                    lastError: failure.kind,
                  });
                } else {
                  markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingVersion, failure.kind);
                }
              }

              if (failure.kind === 'quota') {

                devLog('Plan quota error detected in streaming');
                triggerUpgradeModal(errorMessage, errorData);

                // Update message with the plan-quota error (Spanish)
                if (!userStopped) {
                  const quotaMessage = planQuotaMessage(errorData);
                  setCurrentChat((prevChat) => {
                    if (!prevChat) return prevChat;
                    const newMessages = prevChat.messages.map((msg) => {
                      if (msg.id === aiMessagePlaceholder.id) {
                        return {
                          ...finalizeAssistantPlaceholder(msg, { error: quotaMessage, turnReview: reviewFailure(failure.kind, error) }),
                          content: msg.content?.trim() ? msg.content : quotaMessage,
                        };
                      }
                      return msg;
                    });
                    return { ...prevChat, messages: newMessages };
                  });
                }

                return;
              }

              // Only update UI if not manually stopped
              if (!controller.signal.aborted && !pendingStopsRef.current.has(activeChat.id)) {

                if (error.name !== 'AbortError') {
                  finalizePlaceholder({
                    error: (fromComposerQueue || turnAccepted) && failure.kind === 'transport' ? GENERATE_ERROR_COPY.unconfirmed
                      : chatErrorText(error, 'Ocurrió un error al generar la respuesta.'),
                    contextRetry: !fromComposerQueue && !turnAccepted && failure.kind === 'context' ? retryForContext() : undefined,
                    turnReview: reviewFailure(failure.kind, error),
                  });
                }
              }
            },
            controller.signal, // Pass the abort signal
            {
              fromComposerQueue,
              queuedOwnerId: fromComposerQueue ? pendingOwnerId : undefined,
              onTurnAccepted: rememberAcceptance,
              isTurnAccepted: () => turnAccepted,
              onGithubConnectionRequired: (payload) => {
                if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) return;
                emitGithubConnectionRequired(payload, pendingOwnerId, activeChat.id);
              },
              onCodingWorkspace: (payload) => {
                if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) return;
                emitCodingWorkspaceReady(payload, pendingOwnerId, activeChat.id);
              },
              onCodingPreviewReady: (payload) => {
                if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) return;
                emitCodingPreviewReady(payload, pendingOwnerId, activeChat.id);
              },
              ...reasoningStreamHandlers,
              ...(() => {
                const activityHandlers = createActivityHandlers(trace);
                return {
                  ...activityHandlers,
                  onActivity: (text: string, event?: ActivityEvent) => {
                    touchTurnLease();
                    activityHandlers.onActivity(text, event);
                  },
                };
              })(),
              onAgentActivity: () => {
                awaitingAgent = true
                // A tab close during approval/execution must never turn into
                // a fresh POST after the cross-tab lease expires.
                markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingVersion, "agent_started");
              },
              ...createAgentTraceHandlers({
                onNavigate: emitComputerNavigate, onMemoryChange: refreshOwnMemory,
                ...trace,
                onTerminal(status) {
                  awaitingAgent = false
                  if (status !== "completed") failedAgent = true
                },
              }),
              onTurnStopped: () => {
                stopAcknowledged = true
                markStreamStopped(activeChat.id, aiMessagePlaceholder.id, fgBuffer)
              },
              onReplace: (replacement) => {
                receivedText = Boolean(replacement.trim())
                replaceStreamContent(activeChat.id, aiMessagePlaceholder.id, controller, fgBuffer, replacement)
              },
              onSources: (payload) => {
                if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) return;
                setCurrentChat((prevChat) => {
                  if (!prevChat || prevChat.id !== activeChat.id) return prevChat;
                  const newMessages = prevChat.messages.map((msg) => {
                    if (msg.id === aiMessagePlaceholder.id) {
                      return {
                        ...msg,
                        sources: payload.sources,
                        searchActivity: {
                          readerCoverage: payload.readerCoverage,
                          provider: payload.provider,
                          query: payload.query,
                          elapsedMs: payload.elapsedMs,
                        },
                      };
                    }
                    return msg;
                  });
                  return { ...prevChat, messages: newMessages };
                });
              },
              onMemory: (payload) => {
                if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) return;
                setCurrentChat((prevChat) => {
                  if (!prevChat || prevChat.id !== activeChat.id) return prevChat;
                  const newMessages = prevChat.messages.map((msg) => {
                    if (msg.id === aiMessagePlaceholder.id) {
                      return {
                        ...msg,
                        memory: payload.items,
                        memoryMeta: { reason: payload.reason, recalled: payload.items?.length },
                      };
                    }
                    return msg;
                  });
                  return { ...prevChat, messages: newMessages };
                });
              },
              tryRecoverPersistedTurn: recoverPersistedTurnNow,
            }
          );
          throwIfTurnCancelled();
        }
        const userStopped = controller.signal.aborted || pendingStopsRef.current.has(activeChat.id);
        if (waitsForDefaultStreamTerminal && !terminalSucceeded && !userStopped && !streamFailed) {
          const recovered = await pollPersistedAssistantTurn({
            getChat: readTurnHistory,
            chatId: activeChat.id,
            pending: pendingIdentity,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id),
          });
          if (recovered?.chat) {
            setCurrentChat((prev) => {
              if (!prev || prev.id !== activeChat.id) return prev;
              return mergeChatPreservingUserMessages(recovered.chat, prev);
            });
            setChats((prev) => prev.filter((c) => c && c.id).map((c) => (
              c.id === activeChat.id ? mergeChatPreservingUserMessages(recovered.chat, c) : c
            )));
            terminalSucceeded = true;
            streamFailed = false;
            clearThisPendingTurn();
            bg.complete(activeChat.id, controller);
          }
        }
        // Synchronous intent endpoints are terminal when their awaited call
        // returns. The default SSE branch is terminal only after onClose.
        if (!waitsForDefaultStreamTerminal && !streamFailed) {
          terminalSucceeded = true;
        }
        if (terminalSucceeded) {
          clearThisPendingTurn();
        }
      } catch (error: any) {
        streamFailed = true;
        // Leaving a session closes its transport locally, not the accepted
        // turn. Preserve the receipt for a read-only check by its owner.
        if (detachedStreams.current.has(controller)) return false
        if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) {
          // Explicit Stop is terminal user intent, not a transport failure.
          // Remove the durable draft so online recovery cannot resurrect a
          // billable operation the user already cancelled.
          clearThisPendingTurn();
          terminalSucceeded = !fromComposerQueue;
          return terminalSucceeded;
        }
        if (shouldRecoverPersistedGenerate(error, { signal: controller.signal })) {
          const recovered = await pollPersistedAssistantTurn({
            getChat: readTurnHistory,
            chatId: activeChat.id,
            pending: pendingIdentity,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id),
          });
          if (recovered?.chat) {
            setCurrentChat((prev) => {
              if (!prev || prev.id !== activeChat.id) return prev;
              return mergeChatPreservingUserMessages(recovered.chat, prev);
            });
            setChats((prev) => prev.filter((c) => c && c.id).map((c) => (
              c.id === activeChat.id ? mergeChatPreservingUserMessages(recovered.chat, c) : c
            )));
            terminalSucceeded = true;
            streamFailed = false;
            clearThisPendingTurn();
            bg.complete(activeChat.id, controller);
            return true;
          }
        }
        console.error("Failed to start AI stream:", error);

        // The settled turn itself is authoritative after a post-DONE socket
        // error. A different chat may still be streaming at this point.
        if (terminalSucceeded) {
          clearThisPendingTurn()
          return true
        }

        // Only the user's own plan quota / credits opens the upgrade prompt.
        const errorMessage = error?.message || '';
        const errorData = (error as any)?.errorData;
        const failure = describeGenerateFailure(error);
        // A failure a replay cannot fix is never auto-replayed.
        if (!failure.retryable && !turnAccepted) {
          markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingVersion, failure.kind);
        }

        if (failure.kind === 'quota') {

          devLog('Plan quota error detected in catch block');
          triggerUpgradeModal(errorMessage, errorData);

          const quotaMessage = planQuotaMessage(errorData);
          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg) => {
              if (msg.id === aiMessagePlaceholder.id) {
                return {
                  ...finalizeAssistantPlaceholder(msg, { error: quotaMessage, turnReview: reviewFailure(failure.kind, error) }),
                  content: msg.content?.trim() ? msg.content : quotaMessage,
                };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          });
        } else {
          // Handle other errors normally — only if placeholder doesn't already have real content
          const failureText = (fromComposerQueue || turnAccepted) && failure.kind === 'transport' ? GENERATE_ERROR_COPY.unconfirmed
            : chatErrorText(error, 'Ocurrió un error al generar la respuesta.');
          const retry = !fromComposerQueue && !turnAccepted && failure.kind === 'context' ? retryForContext() : undefined;
          const review = reviewFailure(failure.kind, error)
          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg) => {
              if (msg.id === aiMessagePlaceholder.id) {
                return finalizeAssistantPlaceholder(msg, { error: failureText, contextRetry: retry, turnReview: review });
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          });
        }

      } finally {
        if (turnLeaseTimer) clearInterval(turnLeaseTimer);
        window.dispatchEvent(new CustomEvent(GITHUB_CONNECTION_TURN_SETTLED_EVENT, { detail: { userId: pendingOwnerId, chatId: activeChat.id } }));
        if (waitsForDefaultStreamTerminal) {
          releaseTurnLease(activeChat.id, turnIdempotencyKey, pendingVersion);
        }
        if (streamControllersRef.current.get(activeChat.id)?.controller === controller) {
          streamBuffersRef.current.get(activeChat.id)?.dispose()
          streamBuffersRef.current.delete(activeChat.id)
        }
        markChatIdle(activeChat.id, streamId, controller);
        // Mark the background stream as done for non-default intents
        // (the default branch already calls bg.complete in onClose).
        if (!streamFailed && terminalSucceeded) {
          bg.complete(activeChat.id, controller);
        } else if (controller.signal.aborted) {
          bg.cancel(activeChat.id, controller)
        } else {
          bg.fail(activeChat.id, 'stream failed', controller)
        }
      }
      return terminalSucceeded;
    },
    // bg / pendingStop / selectChat / selectProvider are intentionally
    // omitted — they're either refs, secondary helpers, or recreated
    // per render. The hook is scoped to the user-facing inputs
    // (chat, auth, model, files) that matter for the send action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentChat, user, isAuthenticated, selectedModel, selectedEffort, selectProvider, availableModels, uploadedFiles, chatType, markChatStreaming, markChatIdle, markStreamStopped, replaceStreamContent, syncCompletedTurn, traceTarget]
  );

  const retrySignalRef = useRef<AbortSignal | null>(null)
  const retryPendingMessage = useCallback(async (msg: PendingMessage): Promise<PendingRetryResult> => {
    let signal = retrySignalRef.current
    const current = () => signal && !signal.aborted && msg.ownerId === currentUserIdRef.current
    try {
      // Legacy drafts and non-default deliverables are intentionally manual:
      // their paid provider operations do not participate in /ai/generate's
      // idempotency contract, so an automatic replay could double-bill.
      if (msg.retryPolicy !== 'automatic' || !msg.requestEnvelope) return 'defer'
      if (!msg.ownerId || msg.ownerId !== currentUserIdRef.current) return 'defer'
      if (!signal || signal.aborted) return 'defer'

      // If the original send is still streaming, the pending draft is not
      // actually stale yet. Retrying now would call addMessage() again,
      // creating a second ASSISTANT placeholder/stream for the same USER turn.
      if (streamControllersRef.current.has(msg.chatId)) return 'defer'

      // Another tab is streaming this turn (live lease), or this tab's
      // generate client already runs this key: never a second POST.
      const pendingTurnKey = msg.idempotencyKey || msg.turnKey || msg.id
      if (isTurnLeasedByAnotherTab(msg.chatId, pendingTurnKey, msg.ownerId)) return 'defer'
      if (apiClient.isGenerateTurnInFlight(pendingTurnKey, msg.chatId)) return 'defer'

      // A list preview or an optimistic local echo cannot determine that a
      // fresh POST is safe. Check the server before every prospective replay.
      let targetChat: Chat | undefined
      const read = { chatId: msg.chatId, owner: msg.ownerId, controller: new AbortController() }
      signal = AbortSignal.any([signal, read.controller.signal, authSessionSignal()])
      retryReadRef.current = read
      try {
        const response = await apiClient.getChat(msg.chatId, { signal, cache: 'no-store', readOnly: true })
        targetChat = response.chat
      } finally {
        if (retryReadRef.current === read) retryReadRef.current = null
      }

      // Even a return to the same account is a different retry subscription.
      // Do not let an obsolete GET settle or replay a replacement draft.
      if (!current() || targetChat?.id !== msg.chatId || targetChat.userId !== msg.ownerId ||
          ('deletedAt' in targetChat && targetChat.deletedAt) ||
          !Array.isArray(targetChat.messages)) return 'defer'
      const storedTurn = getPendingTurn(msg.chatId, pendingTurnKey, msg.ownerId)
      if (!storedTurn || !samePendingSubmission(storedTurn, msg) || storedTurn.terminalKind ||
          storedTurn.retryPolicy !== 'automatic' || storedTurn.nextRetryAt !== msg.nextRetryAt ||
          storedTurn.attempts !== msg.attempts || isTurnLeaseLive(storedTurn) ||
          apiClient.isGenerateTurnInFlight(pendingTurnKey, msg.chatId)) return 'defer'

      const messages: any[] = targetChat.messages || []
      const pendingTurn = findPendingTurnMatch(messages, msg)
      let alreadyEchoed = pendingTurn.userIndex !== -1

      // A completed retry is recognized by the persisted turn identity on
      // both USER and ASSISTANT rows. A different response can prevent
      // replay, but never establishes that our own operation succeeded.
      const replayState = pendingTurnReplayState(messages, msg)
      const receipt = { chatId: msg.chatId, owner: msg.ownerId, key: pendingTurnKey, prompt: msg.content }
      if (replayState === 'answered' && confirmedTurnPair(targetChat, receipt)) {
        return 'success'
      }
      const version = { ownerId: msg.ownerId, expected: msg }
      if (replayState === 'answered' && pendingTurn.assistantIndex === -1 &&
          hasLegacyRegeneration(targetChat, receipt, pendingTurn.userIndex)) {
        clearPendingTurn(msg.chatId, pendingTurnKey, version)
        return 'defer'
      }
      if (replayState === 'superseded') {
        markTurnTerminal(msg.chatId, pendingTurnKey, version, 'superseded')
        return 'defer'
      }
      if (msg.inFlightTabId || alreadyEchoed ||
          messages.some(row => parseMessageMetadata(row?.metadata).idempotencyKey === pendingTurnKey)) {
        // Covers older clients and a write failure during acceptance. A USER
        // row or an abandoned lease can stop replay but never proves success.
        markTurnTerminal(msg.chatId, pendingTurnKey, version,
          hasAcceptedQuestion(targetChat, receipt)
            ? 'turn_accepted' : 'unconfirmed')
        return 'defer'
      }

      // A negative server check permits replay, but the active chat may
      // already contain this turn's optimistic question and placeholder.
      const local = currentChatRef.current?.id === msg.chatId
        ? currentChatRef.current : chatsRef.current.find(chat => chat?.id === msg.chatId)
      if (local?.userId === msg.ownerId && Array.isArray(local.messages)) {
        const echo = findPendingTurnMatch(local.messages, msg)
        if (echo.userIndex !== -1) {
          if (local.messages[echo.userIndex]?.content !== msg.content ||
              pendingTurnReplayState(local.messages, msg) !== 'replay') return 'defer'
          targetChat = local
          alreadyEchoed = true
        }
      }

      // The await above may have raced a «Reintentar», an edit or a newer
      // send: re-check that this turn is still ours to replay.
      if (streamControllersRef.current.has(msg.chatId)) return 'defer'
      if (deferComposerQueueReplay(storedTurn)) return 'defer'
      if (!canReplayComposerRequest(msg.ownerId, msg.requestEnvelope)) return 'defer'

      const terminal = await addMessage(
        msg.content,
        msg.fileIds,
        targetChat,
        alreadyEchoed,
        msg.intentOverride as ChatIntent | undefined,
        {
          idempotencyKey: msg.idempotencyKey || msg.turnKey || msg.id,
          reusePending: true,
          requestEnvelope: msg.requestEnvelope,
          streamId: msg.streamId,
        },
      )
      if (!current()) return 'defer'
      return terminal === true ? 'success' : 'failure'
    } catch (error) {
      if (!current()) return 'defer'
      console.warn("Pending message retry failed:", error)
      return 'failure'
    }
  }, [addMessage])

  const retryPendingMessageRef = useRef(retryPendingMessage)
  useEffect(() => {
    retryPendingMessageRef.current = retryPendingMessage
  }, [retryPendingMessage])

  const retryOwnerId = user?.id ? String(user.id) : ''
  useEffect(() => {
    if (!retryOwnerId || !isAuthenticated) return
    const controller = new AbortController()
    retrySignalRef.current = controller.signal
    const retryWithLatestContext = (message: PendingMessage): Promise<PendingRetryResult> =>
      controller.signal.aborted || message.ownerId !== retryOwnerId
        ? Promise.resolve('defer') : retryPendingMessageRef.current(message)
    const retryOptions = { ownerId: retryOwnerId }
    void retryAll(retryWithLatestContext, retryOptions)
    const unsubscribe = subscribeOnlineRetry(retryWithLatestContext, retryOptions)
    return () => { controller.abort(); unsubscribe() }
  }, [retryOwnerId, isAuthenticated])

  const handleNewChatWithPlaceholder = useCallback(async (newChat: Chat, initialContent: string, placeholderContent: string, uploadedFiles: any[]) => {
    const displayFiles = Array.isArray(uploadedFiles)
      ? uploadedFiles.filter(Boolean).map(normalizeMessageAttachment)
      : [];
    const userMessage = {
      id: `msg-user-${safeUUID()}`,
      chatId: newChat.id,
      role: 'USER' as const,
      content: initialContent,
      timestamp: new Date().toISOString(),
      files: displayFiles,
    };

    const assistantPlaceholder = {
      id: `msg-assistant-processing-${Date.now()}`,
      chatId: newChat.id,
      role: 'ASSISTANT' as const,
      content: placeholderContent,
      timestamp: new Date().toISOString(),
    };

    setCurrentChat(prevChat => {
      if (!prevChat) return prevChat;
      const updatedMessages = [...(prevChat.messages || []), userMessage, assistantPlaceholder];
      return { ...prevChat, messages: updatedMessages };
    });
  }, [setCurrentChat]);

  const createNewChat = useCallback(async (
    type: 'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis' = 'text',
    initialContent?: string,
    initialFiles?: any[],
    options?: NewChatOptions
  ) => {
    const chatModel = options?.model || selectedModel;
    if (!user || !isAuthenticated || !chatModel) return;
    if (options?.fromComposerQueue && !options.idempotencyKey?.trim()) return
    const session = authSessionSignal()
    const subscription = retrySignalRef.current
    const owner = String(user.id)
    const current = () => currentUserIdRef.current === owner && !subscription?.aborted && !session.aborted
    if (!current()) return
    setChatType(type);
    try {
      const response = await apiClient.createChat({
        title: deriveSmartChatTitle(initialContent, initialFiles, "Nuevo chat"),
        model: chatModel,
        isWordConnectorChat: options?.isWordConnectorChat || false,
        isExcelConnectorChat: options?.isExcelConnectorChat || false,
        projectId: options?.projectId,
        idempotencyKey: options?.idempotencyKey,
      }, { fromComposerQueue: options?.fromComposerQueue });
      const newChat = response.chat;
      if (!current() || (newChat?.userId != null && String(newChat.userId) !== owner)) return
      if (newChat?.id) {
        options?.onChatCreated?.(newChat.id);
      }
      // Migrate draft pins into the new conversation on the very first turn.
      const draftPins = Array.isArray(options?.pinnedAppIds) ? options.pinnedAppIds.slice(0, 4) : [];
      if (draftPins.length && newChat?.id) {
        try {
          // A newly created chat starts at revision zero. Finish migration
          // before selecting it so pin hydration cannot race an empty row.
          // A 412 keeps any concurrently saved real-chat pins untouched.
          await apiClient.setChatPins(newChat.id, draftPins, 0)
        } catch {
          toast.error("No se pudieron guardar las aplicaciones seleccionadas. Puedes volver a fijarlas en este chat.")
        }
      }
      if (!current()) return
      newChat.messages = [];

      setChats((prev) => [newChat, ...prev.filter(chat => chat?.id !== newChat.id)]);
      if (options?.skipInitialProcessing && options.shouldSelect && !options.shouldSelect()) return newChat;
      // A first turn still belongs to its original chat after navigation.
      // Only the exact temporary conversation can take over the composer.
      const optimistic = type === 'text' && !options?.skipInitialProcessing &&
        Boolean(options?.temporaryChatId?.startsWith('temp-chat-'))
      const background = optimistic && latestSelectedChatIdRef.current !== options?.temporaryChatId
      if (background) {
        options?.onCreated?.(newChat.id, true)
      } else {
        try { localStorage.setItem('currentChatId', newChat.id) } catch { /* storage blocked/full */ }
        options?.onCreated?.(newChat.id)
        setCurrentChat(newChat)
        if (!optimistic) setUploadedFiles([])
      }

      if (initialContent && !options?.skipInitialProcessing) {
        try {
          switch (type) {
            case 'image':
              await handleNewChatWithPlaceholder(newChat, initialContent, '[GENERATING_IMAGE]', uploadedFiles);

              const imageCatalog = resolveCatalogModel(chatModel, availableModels, selectProvider);
              const imageGenerationPayload = {
                prompt: initialContent,
                chatId: newChat.id,
                provider: imageCatalog.provider,
                model: imageCatalog.name,
              };
              if (initialFiles && initialFiles.length > 0) {
                (imageGenerationPayload as any).fileId = resolveAttachmentId(initialFiles[0]);
              }
              {
                const imageRequestStartedAt = Date.now();
                try {
                  await apiClient.generateImage(imageGenerationPayload);
                } catch (genError: any) {
                  const elapsed = Date.now() - imageRequestStartedAt;
                  // El edge proxy de la Reserved VM corta la conexión a los
                  // ~30s mientras el backend sigue generando y persiste la
                  // imagen en el chat; en ese caso sondeamos hasta que aparezca
                  // y recargamos el chat. Cualquier otro error se propaga.
                  const connectionCut = shouldRecoverImageGenerationViaPolling(genError, imageRequestStartedAt, {
                    nowMs: imageRequestStartedAt + elapsed,
                  });
                  if (!connectionCut) {
                    throw genError;
                  }
                  const outcome = await apiClient.waitForGeneratedImage(newChat.id, imageRequestStartedAt);
                  if (outcome === 'timeout') {
                    throw genError;
                  }
                  // 'image' o 'error' ya quedaron persistidos en el chat;
                  // recargamos para que el usuario vea la imagen o el aviso.
                  await selectChat(newChat.id);
                }
              }
              break;
            case 'video':
              await addVideoMessage(initialContent, [], newChat);
              break;
            case 'gmail':
              await handleNewChatWithPlaceholder(newChat, initialContent, '[PROCESSING_GMAIL]', uploadedFiles);

              await apiClient.generateGmailResponse({
                prompt: initialContent,
                chatId: newChat.id,
                model: selectedModel,
                type: 'gmail',
              });
              break;
            case 'google_services':
              const isCalendarAction = initialContent.toLowerCase().includes('event') || initialContent.toLowerCase().includes('meeting') || initialContent.toLowerCase().includes('calendar');
              const loadingContent = isCalendarAction ? '[PROCESSING_CALENDAR_ACTION]' : '[PROCESSING_DRIVE_ACTION]';

              await handleNewChatWithPlaceholder(newChat, initialContent, loadingContent, uploadedFiles);

              await apiClient.generateGoogleServicesResponse({
                prompt: initialContent,
                chatId: newChat.id,
                model: selectedModel,
              });
              break;
            case 'spotify':
              await handleNewChatWithPlaceholder(newChat, initialContent, '[PROCESSING_SPOTIFY]', uploadedFiles);

              await apiClient.processSpotifyCommand({
                prompt: initialContent,
                chatId: newChat.id,
              });
              break;
            case 'computer-use':
              await handleNewChatWithPlaceholder(newChat, initialContent, '[STARTING_COMPUTER_USE]', uploadedFiles);

              // Start Computer Use session
              try {
                const response = await apiClient.startComputerUseChatIntegration({
                  message: initialContent,
                  chatId: newChat.id,
                  sessionId: `chat-${newChat.id}-${Date.now()}`
                });

                if (response.ok) {
                  const result = await response.json();
                  devLog('Computer Use session started:', result);
                } else {
                  console.error('Failed to start Computer Use session:', response.statusText);
                  await handleNewChatWithPlaceholder(newChat, initialContent, '[COMPUTER_USE_ERROR]', uploadedFiles);
                }
              } catch (cuError) {
                console.error('Failed to start Computer Use session:', cuError);
                // Update the message to show error
                await handleNewChatWithPlaceholder(newChat, initialContent, '[COMPUTER_USE_ERROR]', uploadedFiles);
              }
              break;
            case 'thesis':
              // Handle thesis generation with topics (comma-separated)
              const topics = initialContent ? initialContent.split(',').map(t => t.trim()).filter(t => t.length > 0) : []
              if (topics.length >= 1) {
                // Call addThesisMessage directly - it should be available from context
                // If it's not available, the error will be caught in the outer try-catch
                await addThesisMessage(topics, newChat);
              } else {
                await handleNewChatWithPlaceholder(newChat, initialContent || '', '[THESIS_ERROR: Need at least 1 topic]', uploadedFiles);
              }
              break;
            default: {
              const delivered = await addMessage(initialContent, initialFiles, newChat, false, options?.initialIntent, {
                preserveComposerAttachments: optimistic,
                answerOnly: options?.answerOnly, accessRevision: options?.accessRevision, workspaceMode: options?.workspaceMode,
                codingWorkspace: options?.codingWorkspace, pinnedAppIds: options?.pinnedAppIds, idempotencyKey: options?.idempotencyKey,
                fromComposerQueue: options?.fromComposerQueue, imageModel: options?.imageModel, imageProvider: options?.imageProvider,
                imageQuality: options?.imageQuality, webSearchMode: options?.webSearchMode, skills: options?.skills,
              });
              if (options?.fromComposerQueue && !delivered) return
              break;
            }
          }
        } catch (error) {
          console.error(`${type} processing failed during chat creation:`, error);
          throw error;
        }
        return newChat;
      }
      // Return newChat even if no initialContent
      return newChat;
    } catch (error) {
      console.error("Failed to create chat:", error);
      throw error; // Re-throw to allow error handling in caller
    }
    // addThesisMessage / addVideoMessage / selectChat are defined later
    // and adding them here would be use-before-define. Latest closure is
    // captured at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isAuthenticated, selectedModel, availableModels, setChatType, addMessage, handleNewChatWithPlaceholder, selectProvider, uploadedFiles]);

  const applyChatModelSelection = useCallback((chat: { model?: string | null } | null | undefined) => {
    const name = String(chat?.model || "").trim()
    const preferred = pickPreferredCatalogModel(availableModels, {
      current: name,
      pinned: getPinnedModel(),
      last: getLastModel(),
    })
    setSelectedModel(preferred?.name || "")
    setSelectedProivder(preferred?.provider || "")
  }, [availableModels])

  const selectChat = useCallback(
    async (chatId: string, onReady?: ChatVisitReady) => {
      deliveryNotice.current?.close()
      const isChangingChat = currentChatRef.current?.id !== chatId;
      if (isChangingChat || latestSelectedChatIdRef.current !== chatId) uploadNavigation.cancel()
      // Clear once at navigation start, never when an async refresh completes:
      // new attachments may already belong to the visible conversation's draft.
      if (isChangingChat) setUploadedFiles([]);
      // A → New → A can have two reads for the same id in flight. An older
      // read for a *different* chat can still populate that chat's cache.
      const owner = currentUserIdRef.current
      const session = authSessionSignal()
      const visit = Symbol(chatId)
      latestSelectedChatIdRef.current = chatId
      activeVisitRef.current = visit
      const reads = historyReadsRef.current
      reads.delete(chatId)
      const sameAccount = () => !!owner && owner === currentUserIdRef.current && !session.aborted
      const focused = () => activeVisitRef.current === visit && sameAccount()
      const targetIsStreaming = streamControllersRef.current.has(chatId)
        || bg.get(chatId)?.status === "streaming"
      const cachedChat = chatsRef.current.find(chat => chat?.id === chatId)
      // Startup restore of the saved id (not a click): a dead id is cleared
      // silently instead of greeting the user with an error toast.
      let restoredFromStorage = false
      try { restoredFromStorage = !cachedChat && localStorage.getItem('currentChatId') === chatId } catch { /* private mode */ }
      if (cachedChat) {
        setCurrentChat(prev => {
          if (!focused()) return prev
          if (prev?.id === chatId && (prev.messages?.length || 0) > 0) {
            // Re-hydrate trailing assistant if this chat is streaming — the
            // in-view copy can lag the background partial by a frame.
            if (targetIsStreaming) {
              const hydrated = hydrateTrailingAssistant(
                prev.messages,
                bg.get(chatId)?.partialContent,
              )
              if (hydrated !== prev.messages) return { ...prev, messages: hydrated }
            }
            return prev
          }
          const restored = { ...cachedChat, messages: cachedChat.messages || [] }
          // Switching back to a chat that is still streaming: the cached copy
          // may hold a stale (or empty) trailing assistant message because the
          // mid-stream token flush targets the *current* chat only. Hydrate the
          // trailing assistant bubble from the background-streams partialContent
          // so the in-progress answer is visible and keeps growing. The helper
          // length-guards against regressing already-longer content.
          if (targetIsStreaming) {
            restored.messages = hydrateTrailingAssistant(
              restored.messages,
              bg.get(chatId)?.partialContent,
            )
            const live = streamControllersRef.current.get(chatId)
            if (live && !live.controller.signal.aborted && !pendingStopsRef.current.has(chatId)) {
              return resumeProjectPermission(restored, live.projectPermission, owner, session)
            }
          }
          return restored
        })
        try { localStorage.setItem('currentChatId', chatId) } catch { /* storage blocked/full */ }
        applyChatModelSelection(cachedChat)
      }

      // If this specific chat is still streaming, keep the optimistic
      // client copy. Fetching it now can race persistence and replace a
      // growing answer with an older DB snapshot. Other chats remain
      // selectable so one background generation never locks the app.
      if (targetIsStreaming) return

      reads.set(chatId, visit)
      try {
        // Capture the version before the asynchronous GET. A replacement
        // with the same key or text must not be retired by this response.
        const checks = owner ? getAllPending(owner).filter(row => canCheckPendingTurn(row, owner, chatId)) : []
        const response = checks.length
          ? await apiClient.getChat(chatId, { signal: session, cache: 'no-store', readOnly: true })
          : await apiClient.getChat(chatId)
        if (reads.get(chatId) !== visit || !sameAccount()) return
        const chat = response.chat
        if (!chat || chat.id !== chatId || (chat.userId && chat.userId !== owner)) throw new Error("Unexpected chat identity")
        setCurrentChat(prev => {
          if (latestSelectedChatIdRef.current !== chatId || !focused()) return prev
          if (!prev || prev.id !== chatId) return mergeChatPreservingUserMessages(chat, prev)

          // Re-check this chat in case it started streaming while the
          // API call was in flight.
          if (streamControllersRef.current.has(chatId)) return prev;

          // NEVER overwrite a local chat that has more assistant content
          // than the server returned — the backend may not have persisted
          // the last turn yet (common with document uploads).
          const prevAssistantContent = prev.messages
            ?.filter((m: any) => m?.role?.toUpperCase() !== 'USER' && m?.content)
            .reduce((sum: number, m: any) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0) || 0
          const serverAssistantContent = (chat.messages || [])
            .filter((m: any) => m?.role?.toUpperCase() !== 'USER' && m?.content)
            .reduce((sum: number, m: any) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0) || 0

          if (
            prevAssistantContent > serverAssistantContent &&
            !hasCompletedAgentTaskAssistantContent(chat.messages || [])
          ) {
            return prev
          }

          return mergeChatPreservingUserMessages(chat, prev)
        })

        setChats((prev) => {
          const existingIndex = prev.findIndex(c => c && c.id === chatId)
          if (existingIndex >= 0) {
            return prev.filter(c => c && c.id).map((c) =>
              c.id === chatId ? mergeChatPreservingUserMessages(chat, c) : c
            )
          } else {
            return [chat, ...prev]
          }
        })

        if (!focused()) return
        if (latestSelectedChatIdRef.current === chatId) {
          try { localStorage.setItem('currentChatId', chatId) } catch { /* storage blocked/full */ }
          applyChatModelSelection(chat)
        }

        // Background completion catch-up: if the last turn is still a lone
        // USER message (server kept generating after tab/nav detach), poll a
        // few times so the finished answer appears without a full refresh.
        const msgs = chat.messages || []
        const last = msgs[msgs.length - 1]
        const lastIsLonelyUser =
          last && String(last.role || "").toUpperCase() === "USER"
        const receiptFor = (row: PendingMessage) => ({ owner: row.ownerId!, chatId,
          key: row.idempotencyKey, prompt: row.content })
        const clearAccepted = (row: PendingMessage) => clearPendingTurn(
          chatId, row.idempotencyKey, { ownerId: row.ownerId!, expected: row })
        const stillPending = (row: PendingMessage) => {
          if (!owner || !focused() || chat.userId !== owner || chat.deletedAt ||
              streamControllersRef.current.has(chatId)) return false
          const pending = getPendingTurn(chatId, row.idempotencyKey, owner)
          return !!pending && canCheckPendingTurn(pending, owner, chatId) && samePendingSubmission(pending, row)
        }
        const unresolved = checks.filter(row => {
          if (!stillPending(row)) return false
          if (!confirmedTurnPair(chat, receiptFor(row))) return true
          clearAccepted(row)
          return false
        })
        const draft = unresolved.find(row => row.idempotencyKey === parseMessageMetadata(last?.metadata).idempotencyKey)
          ?? unresolved.at(-1)
        if (draft && owner) {
          // A closing toast can still receive a click. Bind both actions
          // and dismissal to one visit, even across A → B → A navigation.
          const id = `pending-reply-${JSON.stringify([owner, chatId])}-${++noticeSerial.current}`
          const retire = (): boolean => {
            if (deliveryNotice.current?.close !== close) return false
            deliveryNotice.current = null
            session.removeEventListener('abort', close)
            window.removeEventListener('storage', changed)
            return true
          }
          const close = (): void => { if (retire()) toast.dismiss(id) }
          const changed = () => { if (!stillPending(draft)) close() }
          deliveryNotice.current = { owner, chatId, close }
          session.addEventListener('abort', close, { once: true })
          window.addEventListener('storage', changed)
          const usable = () => deliveryNotice.current?.close === close && providerMountedRef.current && stillPending(draft) &&
            currentChatRef.current?.id === chatId && currentChatRef.current?.userId === owner
          const buttonStyle = {
            marginInline: 0, flex: '1 1 146px', minHeight: 44, justifyContent: 'center', fontSize: 13, borderRadius: 10,
          }
          toast.info("Aún falta confirmar la respuesta. Revisa el historial antes de volver a enviar la pregunta.", {
            id,
            duration: 15000,
            onDismiss: retire, onAutoClose: retire,
            icon: null,
            style: { width: 'min(356px, calc(100vw - 32px))', flexWrap: 'wrap', gap: 8, fontSize: 13 },
            actionButtonStyle: buttonStyle, cancelButtonStyle: buttonStyle,
            action: { label: "Comprobar entrega", onClick: () => {
              if (usable()) void selectChatRef.current(chatId)
              else close()
            } },
            cancel: { label: "Recuperar borrador", onClick: () => {
              if (usable()) setComposerPrefill(draft.content)
              close()
            } },
          })
        }
        if (lastIsLonelyUser) {
          const accepted = draft && receiptFor(draft)
          const pollBg = async (attempt = 1) => {
            if (!focused() || currentChatRef.current?.id !== chatId) return
            if (streamControllersRef.current.has(chatId)) return
            try {
              const again = await apiClient.getChat(chatId, { signal: session, cache: 'no-store', readOnly: true })
              if (!focused() || streamControllersRef.current.has(chatId)) return
              const server = again.chat
              if (server?.id !== chatId || (server.userId && server.userId !== owner)) return
              const sMsgs = server?.messages || []
              const hasAssistantTail = accepted ? confirmedTurnPair(server, accepted) : sMsgs.some(
                (m: any, i: number) =>
                  i >= msgs.length - 1 &&
                  String(m?.role || "").toUpperCase() === "ASSISTANT" &&
                  typeof m?.content === "string" &&
                  m.content.trim().length > 0,
              )
              if (hasAssistantTail) {
                if (draft) {
                  clearAccepted(draft)
                  if (deliveryNotice.current?.chatId === chatId) deliveryNotice.current.close()
                }
                setCurrentChat((prev) => {
                  if (!focused() || !prev || prev.id !== chatId) return prev
                  return mergeChatPreservingUserMessages(server, prev)
                })
                setChats((prev) =>
                  prev.filter((c) => c && c.id).map((c) =>
                    c.id === chatId ? mergeChatPreservingUserMessages(server, c) : c,
                  ),
                )
                return
              }
            } catch { /* retry */ }
            if (attempt < 4 && focused()) {
              setTimeout(() => { void pollBg(attempt + 1) }, 1500 * attempt)
            }
          }
          setTimeout(() => { void pollBg() }, 1200)
        }
        if (onReady && chat.userId === owner && !chat.deletedAt && focused() && latestSelectedChatIdRef.current === chatId) {
          onReady(() => focused() && latestSelectedChatIdRef.current === chatId)
        }
      } catch (error) {
        if (reads.get(chatId) !== visit || !focused()) return
        console.error("Failed to load chat:", error)
        const status = (error as any)?.status ?? (error as any)?.statusCode
        const stillSelected = latestSelectedChatIdRef.current === chatId
        // Stale/deleted chat id (e.g. restored from localStorage) → clear the
        // dead pointer so it isn't re-requested (and re-logged) on every load.
        if (status === 404) {
          try { if (localStorage.getItem('currentChatId') === chatId) localStorage.removeItem('currentChatId') } catch { /* private mode */ }
          setCurrentChat((prev: any) => (prev?.id === chatId ? null : prev))
          setChats((prev: any[]) => prev.filter((c) => c && c.id !== chatId))
          if (stillSelected && !restoredFromStorage) {
            toast.error("Esta conversación ya no existe o no tienes acceso.", { id: `chat-load-${chatId}` })
          }
        } else if (stillSelected) {
          // Otherwise the user is left with the 240-char list preview only.
          toast.error("No se pudo cargar la conversación completa.", {
            id: `chat-load-${chatId}`,
            action: { label: "Reintentar", onClick: () => { if (focused()) void selectChatRef.current(chatId) } },
          })
        }
      } finally {
        if (reads.get(chatId) === visit) reads.delete(chatId)
      }
    },
    // bg is read to hydrate a mid-stream chat's partial answer on switch-back.
    // Safe to include: exported consumers call through selectChatRef, so the
    // callback identity churn does not cause extra renders.
    [applyChatModelSelection, bg, uploadNavigation, setCurrentChat],
  )

  const clearCurrentChat = useCallback(async () => {
    const owner = user?.id
    if (!isAuthenticated || !owner || !currentChat?.id || currentChat.userId !== owner) return
    const chatId = currentChat.id
    const visit = activeVisitRef.current
    const identity = authSessionSignal()
    const session = retrySignalRef.current
    const sameVisit = () => !!session && !session.aborted && !identity.aborted &&
      currentUserIdRef.current === owner && activeVisitRef.current === visit &&
      latestSelectedChatIdRef.current === chatId && currentChatRef.current?.id === chatId &&
      currentChatRef.current.userId === owner && !streamControllersRef.current.has(chatId) &&
      !historyReadsRef.current.has(chatId)
    if (!sameVisit() || currentChatRef.current?.messages !== currentChat.messages) return
    const listed = chatsRef.current.find(chat => chat?.id === chatId && chat.userId === owner)

    try {
      const cleared = await apiClient.clearChat(chatId)
      if (!cleared || !sameVisit() || currentChatRef.current?.messages !== currentChat.messages) return
      // Only the history was cleared. The unsent draft and uploads are
      // independent and the user may have changed them while waiting.
      const updatedAt = new Date().toISOString()
      const empty = (chat: Chat): Chat => ({ ...chat, title: "Nuevo chat", messages: [], updatedAt })
      setCurrentChat(prev => sameVisit() && prev?.id === chatId && prev.userId === owner &&
        prev.messages === currentChat.messages ? empty(prev) : prev)
      if (listed) setChats(prev => sameVisit() ? prev.map(chat => chat === listed ? empty(chat) : chat) : prev)
    } catch (error) {
      console.error("Failed to clear chat:", error)
    }
  }, [currentChat, isAuthenticated, setCurrentChat, user?.id])

  // Rename used by the /agentes header title menu. Patches the sidebar
  // list and the open chat optimistically, then persists and re-syncs the
  // chat from the server (same flow the sidebar's inline editor follows).
  const renameChat = useCallback(async (chatId: string, rawTitle: string): Promise<boolean> => {
    const title = (rawTitle || "").trim()
    if (!isAuthenticated || !chatId || !title) return false
    let previousTitle: string | undefined
    setChats((prev) => prev.filter((chat) => chat && chat.id).map((chat) => {
      if (chat.id !== chatId) return chat
      previousTitle = chat.title
      return { ...chat, title }
    }))
    setCurrentChat((prev) => (prev && prev.id === chatId ? { ...prev, title } : prev))
    try {
      await apiClient.updateChat(chatId, { title })
      try {
        const refreshed = (await apiClient.getChat(chatId))?.chat
        if (refreshed?.id === chatId) {
          setCurrentChat((prev) => (prev && prev.id === chatId ? { ...prev, title: refreshed.title ?? title } : prev))
        }
      } catch { /* optimistic title stays */ }
      return true
    } catch (error) {
      console.error("Failed to rename chat:", error)
      const revert = previousTitle
      if (typeof revert === "string") {
        setChats((prev) => prev.map((chat) => (chat.id === chatId ? { ...chat, title: revert } : chat)))
        setCurrentChat((prev) => (prev && prev.id === chatId ? { ...prev, title: revert } : prev))
      }
      return false
    }
  }, [isAuthenticated, setCurrentChat])

  const deleteChat = useCallback(
    async (chatId: string): Promise<boolean> => {
      const owner = currentUserIdRef.current
      const session = retrySignalRef.current
      if (!isAuthenticated || !chatId || !owner || !session || session.aborted) return false
      const identity = authSessionSignal()
      const current = () => !session.aborted && !identity.aborted && owner === currentUserIdRef.current

      const wasCurrentChat = currentChatRef.current?.id === chatId
      discardActiveStreamForChat(chatId, { notifyBackend: true })

      try {
        await apiClient.deleteChat(chatId)
        if (!current()) return false
        historyReadsRef.current.delete(chatId)
        if (latestSelectedChatIdRef.current === chatId) {
          activeVisitRef.current = null
          latestSelectedChatIdRef.current = null
        }
        setChats((prev) => prev.filter((chat) => chat.id !== chatId))
        setCurrentChat(prev => (prev?.id === chatId ? null : prev))
        if (wasCurrentChat && currentChatRef.current?.id === chatId && !latestSelectedChatIdRef.current) {
          uploadNavigation.cancel()
          try { localStorage.removeItem('currentChatId') } catch { /* ignore storage failures */ }
          setUploadedFiles([])
        } else {
          try {
            if (localStorage.getItem('currentChatId') === chatId) {
              localStorage.removeItem('currentChatId')
            }
          } catch { /* ignore storage failures */ }
        }
        return true
      } catch (error) {
        console.error("Failed to delete chat:", error)
        return false
      } finally {
        // Even a failed DELETE must respect the separate intent to stop.
        if (current()) retryPendingDiscard(chatId, owner)
      }
    },
    [discardActiveStreamForChat, isAuthenticated, uploadNavigation, setCurrentChat],
  )

  const reviewingTurns = useRef(new Set<TurnReview>())
  const mediaDeliveryRefreshesRef = useRef(new Set<string>());

  const regenerateMessageImpl = async (messageId?: string) => {
    // Per-chat guard (NOT the global isLoading aggregate): regenerating in an
    // idle chat must work even while another chat streams in the background.
    if (!currentChat || streamControllersRef.current.has(currentChat.id)) return;

    let targetAiMessageIndex = -1;

    if (messageId) {
      // Find the specific message to regenerate
      targetAiMessageIndex = currentChat.messages.findIndex(m => m.id === messageId && m.role === 'ASSISTANT');
    } else {
      // Find the last AI message if no messageId provided (for backward compatibility)
      for (let i = currentChat.messages.length - 1; i >= 0; i--) {
        if (currentChat.messages[i].role === 'ASSISTANT') {
          targetAiMessageIndex = i;
          break;
        }
      }
    }

    if (targetAiMessageIndex === -1) {
      console.warn("No AI message found to regenerate.");
      return;
    }

    const targetAssistant = currentChat.messages[targetAiMessageIndex];
    // A document is an independently owned receipt. Only a reviewed new turn
    // may generate another version. Also guard keyboard / programmatic callers.
    if (isDocumentReply(targetAssistant)) {
      toast.info("Revisa la instrucción del documento para solicitar otra copia.")
      return
    }
    if (targetAssistant.turnReview) {
      // Never fall through to deletion or another POST, including when this
      // action is invoked by a shortcut or a stale event after navigation.
      const ticket = targetAssistant.turnReview
      const owner = currentUserIdRef.current
      const chatId = currentChat.id
      if (!owner || owner !== String(user?.id) || ticket.mode !== "history" || reviewingTurns.current.has(ticket)) return
      const initial = currentReview(ticket, owner, currentChatRef.current)
      if (!initial) return
      const session = authSessionSignal()
      const draft = getPendingTurn(chatId, initial.receipt.key, owner)
      const eligible = () => !session.aborted && currentUserIdRef.current === owner &&
        Boolean(currentReview(ticket, owner, currentChatRef.current))
      reviewingTurns.current.add(ticket)
      try {
        const response = await apiClient.getChat(chatId, { signal: session, cache: 'no-store', readOnly: true })
        const loaded = response?.chat ?? response
        const latest = currentChatRef.current
        if (!latest || !eligible()) return
        const review = currentReview(ticket, owner, latest)
        const recovered = recoverReviewedTurn(ticket, owner, latest, loaded)
        if (!review || !recovered) {
          toast.info("Aún no hay una respuesta confirmada para este mensaje.")
          return
        }
        if (draft?.content === review.receipt.prompt) {
          clearPendingTurn(chatId, review.receipt.key, { ownerId: owner, expected: draft })
        }
        setCurrentChat(prev => prev && currentUserIdRef.current === owner ?
          recoverReviewedTurn(ticket, owner, prev, loaded) ?? prev : prev)
        setChats(prev => currentUserIdRef.current !== owner ? prev : prev.map(chat =>
          chat.id === chatId ? recoverReviewedTurn(ticket, owner, chat, loaded) ?? chat : chat))
      } catch {
        if (eligible()) toast.error("No se pudo comprobar el historial. Puedes volver a consultarlo.")
      } finally {
        reviewingTurns.current.delete(ticket)
      }
      return
    }
    if (targetAssistant.contextRetry) {
      // A rejected prefetch did not persist the question or run tools.
      // Retry that send rather than deleting the rest of the conversation.
      const ticket = targetAssistant.contextRetry
      const owner = currentUserIdRef.current
      if (!owner || owner !== String(user?.id) || currentChatRef.current?.id !== currentChat.id ||
          pendingStopsRef.current.has(currentChat.id)) return
      const draft = getPendingTurn(currentChat.id, ticket.key, owner)
      const original = checkContextRetry(ticket, draft, {
        owner, chatId: currentChat.id, messages: currentChat.messages, revision: composerRevision(owner),
      })
      if (!original || !draft || !canReplayComposerRequest(owner, original.envelope)) {
        toast.info("El pedido cambió o dejó de ser el último. Revisa la pregunta y envíala como mensaje nuevo.")
        return
      }
      if (isTurnLeasedByAnotherTab(currentChat.id, ticket.key, owner) ||
          apiClient.isGenerateTurnInFlight(ticket.key, currentChat.id)) {
        toast.info("Esta pregunta ya está en curso.")
        return
      }
      try {
        // This retry always enters the original /ai/generate path. Never
        // route to a document or media endpoint based on a stored intent.
        await addMessage(draft.content, original.fileIds, currentChat, true, "text", {
          reusePending: true, preserveComposerAttachments: true,
          accessRevision: original.revision, requestEnvelope: original.envelope,
          streamId: original.streamId, idempotencyKey: ticket.key,
        })
      } catch {
        toast.error("No se pudo reintentar. Revisa la pregunta y los permisos del chat.")
      }
      return
    }
    if (isQuoteTurn(targetAssistant)) return
    const targetMetadata = parseMessageMetadata(targetAssistant.metadata);
    const targetTask = parseAgentTaskContent(targetAssistant.content);
    // A follow-up folded into that job («Anotado: …») acknowledged it too:
    // regenerating would ask a text model to answer it with no transcript.
    // A copy in another chat (a branch, a saved share) owns no job: it regenerates.
    const isMediaHandoff = targetMetadata.mediaDeliveryCopy !== true && ((typeof targetMetadata.mediaDeliveryHandoff === 'string'
      && targetMetadata.mediaDeliveryHandoff.trim().length > 0)
      || (typeof targetMetadata.mediaDeliveryAmended === 'string' && targetMetadata.mediaDeliveryAmended.trim().length > 0)
      || targetMetadata.stoppedReason === 'media_delivery_handoff'
      || targetMetadata.stoppedReason === 'media_delivery_amended'
      || (targetTask.done && !targetTask.error
        && (targetTask.stoppedReason === 'media_delivery_handoff' || targetTask.stoppedReason === 'media_delivery_amended')));
    if (isMediaHandoff) {
      // This answer acknowledged a durable job; it was not the transcript.
      // Deleting it (and later turns) then calling /ai/generate loses the
      // delivery context and asks a text model to invent a replacement.
      // Refresh the origin chat instead: the same job owns its final files.
      const chatId = currentChat.id;
      if (mediaDeliveryRefreshesRef.current.has(chatId)) return;
      mediaDeliveryRefreshesRef.current.add(chatId);
      try {
        const response = await apiClient.getChat(chatId);
        if (!response?.chat || response.chat.id !== chatId) throw new Error('chat_refresh_unavailable');
        const freshChat = response.chat;
        setCurrentChat(prev => prev?.id === chatId ? mergeChatPreservingUserMessages(freshChat, prev) : prev);
        setChats(prev => prev.map(chat => chat.id === chatId ? mergeChatPreservingUserMessages(freshChat, chat) : chat));
        if (currentChatRef.current?.id === chatId) {
          // Only a job that still runs keeps the request: once it was
          // delivered, failed or stopped («Detener»), nothing else arrives.
          const jobId = [targetMetadata.mediaDeliveryHandoff, targetMetadata.mediaDeliveryAmended]
            .find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim() || '';
          const stillPending = pendingMediaDeliveries(Array.isArray(freshChat.messages) ? freshChat.messages : [])
            .some(delivery => !jobId || delivery.deliveryId === jobId);
          if (stillPending) {
            toast.info('Conversación actualizada. Se conserva la solicitud de transcripción sin reiniciar el trabajo.');
          } else {
            toast.info('Esa transcripción ya terminó o se detuvo. Si la necesitas, pídela de nuevo.');
          }
        }
      } catch {
        if (currentChatRef.current?.id === chatId) {
          toast.error('No se pudo actualizar la conversación. Tu solicitud de transcripción se conserva; puedes volver a intentarlo.');
        }
      } finally {
        mediaDeliveryRefreshesRef.current.delete(chatId);
      }
      return;
    }

    if (!isActiveCatalogSelection(selectedModel, availableModels)) {
      toast.error('No hay modelos activos. Activa uno desde Administración e inténtalo de nuevo.');
      return;
    }

    const targetUserMessageIndex = targetAiMessageIndex - 1;
    if (targetUserMessageIndex < 0 || currentChat.messages[targetUserMessageIndex].role !== 'USER') {
      console.error("Could not find the corresponding user message.");
      return;
    }

    const originalUserMessage = currentChat.messages[targetUserMessageIndex];
    // Standard regeneration deletes later messages and re-routes the prompt.
    // Recovery above may only replay the unchanged, scoped envelope.
    if (isQuoteTurn(originalUserMessage)) return
    const nextRegenerationAttempt = getRegenerationAttempt(currentChat.messages[targetAiMessageIndex]) + 1;

    // Keep only messages up to (and including) the user message we want to regenerate from
    const messagesBeforeRegeneration = currentChat.messages.slice(0, targetAiMessageIndex);

    // Get messages that need to be deleted from backend (AI message + all subsequent messages)
    const messagesToDelete = currentChat.messages.slice(targetAiMessageIndex);

    // «Reintentar» owns the retry of this turn from now on: its durable
    // draft (and those of the turns deleted below) must never be replayed
    // after the regeneration — that would answer the same prompt twice.
    clearTurnsForMessages(
      currentChat.id,
      [originalUserMessage, ...messagesToDelete],
      user?.id ? String(user.id) : undefined,
    );

    devLog('Regenerating message at index:', targetAiMessageIndex);
    devLog('Messages before regeneration:', messagesBeforeRegeneration.length);
    devLog('Messages to delete from backend:', messagesToDelete.length);
    devLog('Original total messages:', currentChat.messages.length);

    const streamId = safeUUID();
    const controller = new AbortController();
    const traceSession = authSessionSignal()
    const isRegenerationCancelled = () => (
      controller.signal.aborted || pendingStopsRef.current.has(currentChat.id)
    );
    const throwIfRegenerationCancelled = () => {
      if (!isRegenerationCancelled()) return;
      const cancelled = new Error('Request aborted');
      cancelled.name = 'AbortError';
      throw cancelled;
    };

    // Own the Stop controller before the first destructive await. A user can
    // press Stop while a slow delete is in flight; the post-await fence below
    // then prevents the generation request and every late UI mutation.
    markChatStreaming(currentChat.id, streamId, controller);
    bg.register(currentChat.id, currentChat.title || 'Chat', controller);

    // STEP 1: Delete messages from backend first
    try {
      devLog('Deleting messages from backend:', messagesToDelete.map(m => m.id));
      for (const msg of messagesToDelete) {
        if (msg.id && !msg.id.includes('temp-') && !msg.id.includes('ai-regen-')) {
          await awaitCancellableChatStep({
            signal: controller.signal,
            isPendingStop: () => pendingStopsRef.current.has(currentChat.id),
            run: () => apiClient.clearMessageById(msg.id, { signal: controller.signal }),
          });
          devLog('Deleted message from backend:', msg.id);
        }
      }
    } catch (error) {
      const cancelled = isRegenerationCancelled() || (error as any)?.name === 'AbortError';
      if (!cancelled) {
        console.error('Error deleting messages from backend:', error);
        toast.error('Failed to delete previous messages. Please try again.');
        bg.fail(currentChat.id, (error as any)?.message || 'delete failed', controller);
      } else {
        bg.cancel(currentChat.id, controller);
      }
      markChatIdle(currentChat.id, streamId, controller);
      return;
    }

    // STEP 2: Update UI state and start regeneration
    if (isRegenerationCancelled()) {
      bg.cancel(currentChat.id, controller);
      markChatIdle(currentChat.id, streamId, controller);
      return;
    }

    const aiMessagePlaceholder: Message = {
      id: `ai-regen-${safeUUID()}`,
      chatId: currentChat.id,
      role: 'ASSISTANT',
      content: "",
      tokens: 0,
      timestamp: new Date().toISOString(),
      files: undefined,
      metadata: JSON.stringify({ regeneration: { attempt: nextRegenerationAttempt } }),
    };

    // Update chat to include messages before regeneration + new placeholder
    setCurrentChat(prev => {
      if (isRegenerationCancelled()) return prev;
      if (prev?.id !== currentChat.id) return prev;
      const newState = {
        ...prev,
        messages: [...messagesBeforeRegeneration, aiMessagePlaceholder]
      };
      devLog('Setting chat state with messages:', newState.messages.length);
      return newState;
    });

    // Per-frame buffer (regenerate path) — per-chat, won't dispose
    // another chat's active buffer.
    streamBuffersRef.current.get(currentChat.id)?.dispose();
    const regenBuffer = createStreamBuffer({
      onFlush: (joined) => {
        setCurrentChat((prevChat) => {
          if (!prevChat) return prevChat;
          if (prevChat.id !== currentChat.id) return prevChat;
          const updatedMessages = prevChat.messages.map((msg) => {
            if (msg.id === aiMessagePlaceholder.id) {
              return { ...msg, content: msg.content + joined };
            }
            return msg;
          });
          return { ...prevChat, messages: updatedMessages };
        });
      },
    });
    streamBuffersRef.current.set(currentChat.id, regenBuffer);

    try {
      // Call the streaming function with the original user message
      const regenCatalogModel = resolveCatalogModel(selectedModel, availableModels, selectProvider);
      if (regenCatalogModel.replaced) {
        setSelectedModel(regenCatalogModel.name);
        if (regenCatalogModel.provider) setSelectedProivder(regenCatalogModel.provider);
      }
      const trace = traceTarget(currentChat.id, aiMessagePlaceholder.id, controller.signal, traceSession)
      throwIfRegenerationCancelled();
      chatRequests.current.add(controller)
      await apiClient.generateAIStream(
        {
          provider: regenCatalogModel.provider,
          model: regenCatalogModel.name,
          reasoningEffort: selectedEffort,
          ...composerGenerateFlags(user?.id),
          prompt: originalUserMessage.content,
          ...mentionPayloadForGenerate(originalUserMessage.content),
          chatId: currentChat.id,
          files: (() => {
            const attached = collectMessageFileIds(originalUserMessage.files);
            if (attached.length > 0) return attached;
            return collectRecentDocumentContextIds(messagesBeforeRegeneration);
          })(),
          streamId: streamId,
          regenerate: true,
          regenerationAttempt: nextRegenerationAttempt,
        },
        (chunk) => {
          // Keep the background-streams partialContent truthful so the
          // sidebar spinner / "chats en progreso" pill reflect reality.
          bg.appendChunk(currentChat.id, chunk, { controller });
          // Check if we should stop processing chunks
          if (controller.signal.aborted || pendingStopsRef.current.has(currentChat.id)) {
            return;
          }
          regenBuffer.append(chunk);
        },
        async () => {
          // onClose: Stop loading only if not manually stopped
          if (streamBuffersRef.current.get(currentChat.id) !== regenBuffer) return
          regenBuffer.flush();
          regenBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          // Mark the background stream as done so the sidebar spinner
          // clears (GC'd ~12s later in background-streams-context).
          bg.complete(currentChat.id, controller);
          if (!controller.signal.aborted && !pendingStopsRef.current.has(currentChat.id)) {
            devLog('Regeneration completed successfully');
            markChatIdle(currentChat.id, streamId, controller);

            syncCompletedTurn(currentChat.id, controller)
          }
        },
        (error: any) => {
          // onError: Handle error only if not manually stopped
          if (streamBuffersRef.current.get(currentChat.id) !== regenBuffer) return
          regenBuffer.flush();
          regenBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          markChatIdle(currentChat.id, streamId, controller)
          // Mirror the failure into BackgroundStreams so the sidebar
          // pill leaves the "streaming" state instead of spinning forever.
          if (isRegenerationCancelled()) {
            bg.cancel(currentChat.id, controller);
          } else {
            bg.fail(currentChat.id, error?.message || 'stream failed', controller);
          }
          if (!controller.signal.aborted && !pendingStopsRef.current.has(currentChat.id)) {
            console.error("Streaming failed during regeneration:", error);

            // Only the user's own plan quota / credits opens the upgrade prompt.
            const errorMessage = error?.message || '';
            const errorData = error?.errorData;

            if (isPlanQuotaFailure(error)) {

              devLog('Plan quota error detected during regeneration');
              triggerUpgradeModal(errorMessage, errorData);

              const quotaMessage = planQuotaMessage(errorData);
              setCurrentChat((prevChat) => {
                if (!prevChat) return prevChat;
                const errorMessages = prevChat.messages.map((msg) => {
                  if (msg.id === aiMessagePlaceholder.id) {
                    return {
                      ...finalizeAssistantPlaceholder(msg, { error: quotaMessage }),
                      content: msg.content?.trim() ? msg.content : quotaMessage,
                    };
                  }
                  return msg;
                });
                return { ...prevChat, messages: errorMessages };
              });
            } else {
              const failureText = chatErrorText(error, 'No se pudo regenerar la respuesta.');
              setCurrentChat((prevChat) => {
                if (!prevChat) return prevChat;
                const errorMessages = prevChat.messages.map((msg) => {
                  if (msg.id === aiMessagePlaceholder.id) {
                    return finalizeAssistantPlaceholder(msg, { error: failureText, turnReview: reviewForFailure(describeGenerateFailure(error).kind, error) });
                  }
                  return msg;
                });
                return { ...prevChat, messages: errorMessages };
              });
            }

          }
        },
        controller.signal, // Pass the abort signal
        {
          ...createReasoningHandlers(trace),
          ...createActivityHandlers(trace),
          ...createAgentTraceHandlers({
            onNavigate: emitComputerNavigate, onMemoryChange: refreshOwnMemory,
            ...trace,
          }),
          onTurnStopped: () => markStreamStopped(currentChat.id, aiMessagePlaceholder.id, regenBuffer),
          onReplace: (replacement) => replaceStreamContent(
            currentChat.id, aiMessagePlaceholder.id, controller, regenBuffer, replacement,
          ),
        }
      );

    } catch (error) {
      const cancelled = isRegenerationCancelled() || (error as any)?.name === 'AbortError';
      if (!cancelled) console.error("Regeneration failed:", error);
      // Defensive: if generateAIStream throws before onError fires, the
      // buffer would otherwise stay alive and flush into a stale tree.
      if (streamControllersRef.current.get(currentChat.id)?.controller === controller) {
        streamBuffersRef.current.get(currentChat.id)?.dispose()
        streamBuffersRef.current.delete(currentChat.id)
      }
      // Ensure the background stream leaves the "streaming" state even
      // when the failure bypasses the onError callback.
      if (cancelled) {
        bg.cancel(currentChat.id, controller);
      } else {
        bg.fail(currentChat.id, (error as any)?.message || 'stream failed', controller);
      }
      markChatIdle(currentChat.id, streamId, controller);
    }
  };

  // Stable identities via a latest-ref. Previously these two were plain
  // closures recreated every render, which forced the `currentChatValue`
  // useMemo to recompute on every render → a render storm during streaming
  // that crashed the chat page ("Algo salió mal"). The ref keeps the impl
  // fresh while the exported callbacks stay referentially stable.
  const regenerateMessageRef = useRef(regenerateMessageImpl)
  regenerateMessageRef.current = regenerateMessageImpl
  const regenerateMessage = useCallback((messageId?: string) => regenerateMessageRef.current(messageId), [])
  const regenerateLastMessage = useCallback(() => regenerateMessageRef.current(), [])

  const editAndRegenerate = useCallback(async (messageId: string, newContent: string, files?: any[]) => {
    // Per-chat guard (NOT the global isLoading aggregate): editing in an idle
    // chat must work even while another chat streams in the background.
    if (!currentChat || streamControllersRef.current.has(currentChat.id)) return;
    if (!isActiveCatalogSelection(selectedModel, availableModels)) {
      toast.error('No hay modelos activos. Activa uno desde Administración e inténtalo de nuevo.');
      return;
    }

    const messageIndex = currentChat.messages.findIndex(m => m.id === messageId);
    if (messageIndex === -1) return;

    const originalMessage = currentChat.messages[messageIndex];
    // Document revisions belong to a new versioned turn. Never delete the
    // old reply or rewrite the prompt before a verified edit is accepted.
    if (originalMessage.role !== 'USER' || isQuoteTurn(originalMessage) || documentRevision(originalMessage, newContent)) return;
    const messagesUpToEdit = currentChat.messages.slice(0, messageIndex);
    const updatedFiles = files ?? originalMessage.files;

    // The edited turn keeps its key but not its old prompt: its draft (and
    // those of the turns after it, deleted by the edit) must never replay.
    clearTurnsForMessages(
      currentChat.id,
      currentChat.messages.slice(messageIndex),
      user?.id ? String(user.id) : undefined,
    );

    const updatedUserMessage = {
      ...originalMessage,
      content: newContent,
      files: updatedFiles,
    };

    const aiMessagePlaceholder: Message = {
      id: `ai-regen-${safeUUID()}`,
      chatId: currentChat.id,
      role: 'ASSISTANT',
      content: "",
      timestamp: new Date().toISOString(),
    };

    // Update UI state in one go to prevent race conditions
    setCurrentChat(prev => prev?.id === currentChat.id ? { ...prev, messages: [...messagesUpToEdit, updatedUserMessage, aiMessagePlaceholder] } : prev);
    const streamId = safeUUID();

    // Create new AbortController for edit and regeneration
    const controller = new AbortController();
    const traceSession = authSessionSignal()

    // Register this chat as actively streaming so the UI lights up the
    // thinking placeholder (animated SVG) and the stop-chat button —
    // same path the normal send flow uses via markChatStreaming.
    markChatStreaming(currentChat.id, streamId, controller);
    bg.register(currentChat.id, currentChat.title || 'Chat', controller);
    const isEditRegenerationCancelled = () => (
      controller.signal.aborted || pendingStopsRef.current.has(currentChat.id)
    );
    const throwIfEditRegenerationCancelled = () => {
      if (!isEditRegenerationCancelled()) return;
      const cancelled = new Error('Request aborted');
      cancelled.name = 'AbortError';
      throw cancelled;
    };

    try {
      // Update the message in the backend. This should also handle deleting subsequent messages.
      await awaitCancellableChatStep({
        signal: controller.signal,
        isPendingStop: () => pendingStopsRef.current.has(currentChat.id),
        run: () => apiClient.editUserMessage(
          messageId,
          { content: newContent },
          { signal: controller.signal },
        ),
      });

      const parsedFiles = parseMessageFiles(updatedUserMessage.files);

      // Per-frame buffer (edit-and-regenerate path) — per-chat.
      throwIfEditRegenerationCancelled();
      streamBuffersRef.current.get(currentChat.id)?.dispose();
      const editBuffer = createStreamBuffer({
        onFlush: (joined) => {
          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            if (prevChat.id !== currentChat.id) return prevChat;
            const updatedMessages = prevChat.messages.map((msg) => {
              if (msg.id === aiMessagePlaceholder.id) {
                return { ...msg, content: msg.content + joined };
              }
              return msg;
            });
            return { ...prevChat, messages: updatedMessages };
          });
        },
      });
      streamBuffersRef.current.set(currentChat.id, editBuffer);

      // Now, generate the new response
      const editCatalogModel = resolveCatalogModel(selectedModel, availableModels, selectProvider);
      if (editCatalogModel.replaced) {
        setSelectedModel(editCatalogModel.name);
        if (editCatalogModel.provider) setSelectedProivder(editCatalogModel.provider);
      }
      const trace = traceTarget(currentChat.id, aiMessagePlaceholder.id, controller.signal, traceSession)
      throwIfEditRegenerationCancelled();
      chatRequests.current.add(controller)
      await apiClient.generateAIStream(
        {
          provider: editCatalogModel.provider,
          model: editCatalogModel.name,
          reasoningEffort: selectedEffort,
          ...composerGenerateFlags(user?.id),
          prompt: newContent,
          ...mentionPayloadForGenerate(newContent),
          chatId: currentChat.id,
          files: (() => {
            const attached = collectMessageFileIds(parsedFiles);
            if (attached.length > 0) return attached;
            return collectRecentDocumentContextIds(messagesUpToEdit);
          })(),
          streamId: streamId,
          regenerate: true,
        },
        (chunk) => {
          // Keep the background-streams partialContent truthful so the
          // sidebar spinner / "chats en progreso" pill reflect reality.
          bg.appendChunk(currentChat.id, chunk, { controller });
          // Check if we should stop processing chunks
          if (controller.signal.aborted || pendingStopsRef.current.has(currentChat.id)) {
            return;
          }
          editBuffer.append(chunk);
        },
        async () => {
          // Only complete if not manually stopped
          if (streamBuffersRef.current.get(currentChat.id) !== editBuffer) return
          editBuffer.flush();
          editBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          // Mark the background stream as done so the sidebar spinner
          // clears (GC'd ~12s later in background-streams-context).
          bg.complete(currentChat.id, controller);
          if (!controller.signal.aborted && !pendingStopsRef.current.has(currentChat.id)) {
            markChatIdle(currentChat.id, streamId, controller);

            syncCompletedTurn(currentChat.id, controller)
          }
        },
        (error: any) => {
          // Only handle error if not manually stopped
          if (streamBuffersRef.current.get(currentChat.id) !== editBuffer) return
          editBuffer.flush();
          editBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          markChatIdle(currentChat.id, streamId, controller)
          // Mirror the failure into BackgroundStreams so the sidebar
          // pill leaves the "streaming" state instead of spinning forever.
          if (isEditRegenerationCancelled()) {
            bg.cancel(currentChat.id, controller);
          } else {
            bg.fail(currentChat.id, error?.message || 'stream failed', controller);
          }
          if (!controller.signal.aborted && !pendingStopsRef.current.has(currentChat.id)) {
            console.error("Streaming failed during regeneration:", error);

            // Only the user's own plan quota / credits opens the upgrade prompt.
            const errorMessage = error?.message || '';
            const errorData = error?.errorData;

            if (isPlanQuotaFailure(error)) {

              devLog('Plan quota error detected during edit and regeneration');
              triggerUpgradeModal(errorMessage, errorData);

              const quotaMessage = planQuotaMessage(errorData);
              setCurrentChat((prevChat) => {
                if (!prevChat) return prevChat;
                const errorMessages = prevChat.messages.map((msg) => {
                  if (msg.id === aiMessagePlaceholder.id) {
                    return {
                      ...finalizeAssistantPlaceholder(msg, { error: quotaMessage }),
                      content: quotaMessage,
                    };
                  }
                  return msg;
                });
                return { ...prevChat, messages: errorMessages };
              });
            } else {
              const failureText = chatErrorText(error, 'No se pudo regenerar la respuesta.');
              setCurrentChat((prevChat) => {
                if (!prevChat) return prevChat;
                const errorMessages = prevChat.messages.map((msg) => {
                  if (msg.id === aiMessagePlaceholder.id) {
                    return finalizeAssistantPlaceholder(msg, { error: failureText, turnReview: reviewForFailure(describeGenerateFailure(error).kind, error) });
                  }
                  return msg;
                });
                return { ...prevChat, messages: errorMessages };
              });
            }

            markChatIdle(currentChat.id, streamId, controller);
          }
        },
        controller.signal, // Pass the abort signal
        {
          ...createReasoningHandlers(trace),
          ...createActivityHandlers(trace),
          ...createAgentTraceHandlers({
            onNavigate: emitComputerNavigate, onMemoryChange: refreshOwnMemory,
            ...trace,
          }),
          onTurnStopped: () => markStreamStopped(currentChat.id, aiMessagePlaceholder.id, editBuffer),
          onReplace: (replacement) => replaceStreamContent(
            currentChat.id, aiMessagePlaceholder.id, controller, editBuffer, replacement,
          ),
        }
      );
    } catch (error) {
      const cancelled = isEditRegenerationCancelled() || (error as any)?.name === 'AbortError';
      if (!cancelled) console.error("Failed to edit and regenerate:", error);
      if (streamControllersRef.current.get(currentChat.id)?.controller === controller) {
        streamBuffersRef.current.get(currentChat.id)?.dispose()
        streamBuffersRef.current.delete(currentChat.id)
      }
      // Ensure the background stream leaves the "streaming" state even
      // when the failure bypasses the onError callback.
      if (cancelled) {
        bg.cancel(currentChat.id, controller);
      } else {
        bg.fail(currentChat.id, (error as any)?.message || 'stream failed', controller);
      }
      markChatIdle(currentChat.id, streamId, controller);
      if (!cancelled) {
        // Revert UI state only for a real failure. Stop already rendered a
        // terminal marker and must not be overwritten by this late catch.
        setCurrentChat(prev => prev?.id === currentChat.id ? { ...prev, messages: currentChat.messages } : prev);
        toast.error("No se pudo regenerar la respuesta.");
      }
    }
    // Turn callbacks use refs for cancellation and controller ownership.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChat, user, isLoading, selectProvider, selectedModel, availableModels, selectChat, setCurrentChat, markChatStreaming, markChatIdle, markStreamStopped, replaceStreamContent, syncCompletedTurn, traceTarget]);

  const pollVideoStatus = useCallback((
    operationId: string,
    messageId: string,
    chatId?: string,
    options?: {
      signal?: AbortSignal
      onSettled?: (status: VideoGenerationTerminalStatus, payload?: any) => void
    }
  ) => {
    devLog('🔄 Starting polling for:', operationId);

    const targetChatId = chatId || currentChat?.id;
    const startedAt = Date.now();
    const pollTimeoutMs = 8 * 60 * 1000;
    let consecutivePollErrors = 0;
    let settled = false;
    let pollController: SerializedPreviewPollController | null = null;
    let onAbort = () => {};

    const updateVideoMessageStatus = (status: 'failed' | 'cancelled', payload: any = {}) => {
      setCurrentChat(prev => {
        if (!prev || (targetChatId && prev.id !== targetChatId)) return prev;
        let changed = false;
        const messages = prev.messages.map((message: any) => {
          let parsedFiles: any[] | null = null;
          try {
            parsedFiles = typeof message.files === 'string' ? JSON.parse(message.files) : message.files;
          } catch {
            parsedFiles = null;
          }
          if (!Array.isArray(parsedFiles)) return message;
          const hasOperation = parsedFiles.some((file: any) => file?.type === 'video' && file?.operationId === operationId);
          if (message.id !== messageId && !hasOperation) return message;

          changed = true;
          const nextFiles = parsedFiles.map((file: any) => {
            if (file?.type !== 'video' || file?.operationId !== operationId) return file;
            return {
              ...file,
              status,
              error: payload?.error || payload?.message || file.error,
              errorDetails: payload?.errorDetails || payload?.details || file.errorDetails,
              cancelledAt: status === 'cancelled' ? new Date().toISOString() : file.cancelledAt,
              failedAt: status === 'failed' ? new Date().toISOString() : file.failedAt,
            };
          });

          return {
            ...message,
            content: status === 'cancelled'
              ? 'Generación de video detenida por el usuario.'
              : 'No se pudo crear el video.',
            files: typeof message.files === 'string' ? JSON.stringify(nextFiles) : nextFiles,
          };
        });
        return changed ? { ...prev, messages } : prev;
      });
    };

    const settle = (status: VideoGenerationTerminalStatus, payload?: any) => {
      if (settled) return;
      settled = true;
      pollController?.stop();
      pollingRegistry.clear(operationId);
      options?.signal?.removeEventListener('abort', onAbort);
      setMediaLoading(false);
      options?.onSettled?.(status, payload);
    };

    onAbort = () => {
      updateVideoMessageStatus('cancelled', { error: 'Generación de video detenida por el usuario.' });
      settle('cancelled');
    };

    if (options?.signal?.aborted) {
      onAbort();
      return;
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    pollController = startSerializedPreviewPoll<any, ReturnType<typeof setTimeout>>({
      read: async () => {
        if (options?.signal?.aborted) {
          const aborted = new Error('Request aborted');
          aborted.name = 'AbortError';
          throw aborted;
        }
        if (Date.now() - startedAt > pollTimeoutMs) {
          return { __pollTimeout: true };
        }
        return apiClient.getVideoStatus(operationId);
      },
      intervalMs: 5000,
      isCurrent: () => providerMountedRef.current && !settled && !options?.signal?.aborted,
      onValue: async (statusResponse) => {
        if (statusResponse?.__pollTimeout) {
          const timeoutPayload = {
            error: 'El video tardó demasiado en responder. Intenta de nuevo o cambia de modelo.',
          };
          updateVideoMessageStatus('failed', timeoutPayload);
          void apiClient.cancelVideoGeneration(operationId).catch(() => null);
          settle('timeout', timeoutPayload);
          return false;
        }

        devLog('📊 Video status response:', statusResponse);
        consecutivePollErrors = 0;

        const status = String(statusResponse.status || '').toLowerCase();
        if (status === 'completed' || status === 'failed' || status === 'cancelled') {
          devLog(' Video processing finished:', status);
          if (targetChatId) {
            devLog('🔄 Refreshing chat to show final video state');
            await selectChat(targetChatId);
          }
          if (settled || options?.signal?.aborted) return false;
          if (status === 'failed' || status === 'cancelled') {
            updateVideoMessageStatus(status, statusResponse);
          }
          settle(status as VideoGenerationTerminalStatus, statusResponse);
          return false;
        }

        devLog(' Video still processing:', status);
        return true;
      },
      onError: (error: any) => {
        if (options?.signal?.aborted || error?.name === 'AbortError') {
          onAbort();
          return false;
        }

        consecutivePollErrors += 1;
        console.error(' Error polling video status:', error);
        if (consecutivePollErrors < 3) return true;

        const failurePayload = {
          error: error?.message || 'No se pudo consultar el estado del video.',
        };
        updateVideoMessageStatus('failed', failurePayload);
        settle('error', failurePayload);
        return false;
      },
      schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        pollingRegistry.register(operationId, timer);
        return timer;
      },
      clear: (timer) => clearTimeout(timer),
    });
    if (settled) pollController.stop();
  }, [currentChat?.id, pollingRegistry, selectChat, setCurrentChat]);

  const addVideoMessage = useCallback(async (prompt: string, fileIds?: string[], chat?: any, options?: VideoGenerationOptions) => {
    const activeChat = chat || currentChat; // Use provided chat or fallback to currentChat
    if (!activeChat || !user) return;
    const aspectRatio = options?.aspectRatio || '16:9';
    const duration = options?.duration || 8;
    const resolution = options?.resolution || '720p';
    const audio = options?.audio ?? true;
    const videoCatalog = resolveCatalogModel(options?.model || selectedModel, availableModels, selectProvider);
    const model = videoCatalog.name;

    setMediaLoading(true);
    try {
      const baseUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
      const backendBaseUrl = baseUrl.replace('/api', '');
      const imageUrls = await resolveVideoReferenceUrls({
        fileIds,
        sourceImageUrls: options?.sourceImageUrls,
        sourceImageFiles: options?.sourceImageFiles,
        uploadedFiles,
        backendBaseUrl,
        getFile: (id) => apiClient.getFile(id),
      });

      const imageUrl = imageUrls[0] || null;

      // REMOVE THIS BLOCK - Backend handles user message creation
      // await apiClient.addMessage(activeChat.id, {
      //   role: 'USER',
      //   content: prompt,
      //   files: fileIds
      // });

      devLog('🎬 Calling generateVideo with:', {
        prompt,
        aspect_ratio: aspectRatio,
        duration,
        resolution,
        audio,
        chatId: activeChat.id,
        files: fileIds,
        image_url: imageUrl,
        image_urls: imageUrls
      });

      // 2) Kick off video generation with files and image URL
      const targetDuration = options?.targetDuration && options.targetDuration > duration
        ? Math.min(300, Math.round(options.targetDuration))
        : undefined
      const videoResponse = await apiClient.generateVideo({
        prompt,
        aspect_ratio: aspectRatio,
        duration,
        ...(targetDuration ? { target_duration: targetDuration } : {}),
        resolution,
        audio,
        chatId: activeChat.id,
        files: fileIds,
        ...(imageUrl && { image_url: imageUrl }),
        ...(imageUrls.length > 0 && { image_urls: imageUrls }),
        model
      }, { signal: options?.signal });

      devLog(' Video generation response:', videoResponse);

      //  Refresh chat to get the updated messages from backend
      await selectChat(activeChat.id);

      const findAssistantByOperation = (chat: any, opId: string) => {
        if (!chat?.messages) return null;
        for (const m of chat.messages) {
          if (m.role !== 'ASSISTANT' || !m.files) continue;
          try {
            const files = typeof m.files === 'string' ? JSON.parse(m.files) : m.files;
            if (Array.isArray(files) && files.some((f: any) => f?.type === 'video' && f?.operationId === opId)) {
              return m;
            }
          } catch {
            // ignore bad JSON
          }
        }
        return null;
      };

      //  Get the updated chat after refresh
      const freshChat = await apiClient.getChat(activeChat.id);
      let targetMessage = findAssistantByOperation(freshChat.chat, videoResponse.operationId);

      if (!targetMessage) {
        console.warn('Could not find assistant message for operation:', videoResponse.operationId);
        // Use operationId as fallback
        targetMessage = { id: videoResponse.operationId };
      }

      const messageId = targetMessage?.id || videoResponse.operationId;
      devLog('🎯 Starting polling for operation:', videoResponse.operationId, 'message:', messageId);
      options?.onOperationStarted?.(videoResponse.operationId);
      pollVideoStatus(videoResponse.operationId, messageId, activeChat.id, {
        signal: options?.signal,
        onSettled: options?.onGenerationSettled,
      });

    } catch (error) {
      console.error("❌ Failed to generate video:", error);
      throw error;
    } finally {
      setMediaLoading(false);
      setUploadedFiles([]); // Clear uploaded files after processing
    }
    // Auth transport intentionally omitted — apiClient reads the latest
    // bearer state or browser cookie at call time, so transport changes do
    // not need to recreate this callback.
  }, [currentChat, user, selectedModel, availableModels, selectProvider, uploadedFiles, selectChat, pollVideoStatus]);

  const addThesisMessage = useCallback(async (topics: string[], chat?: any) => {
    const activeChat = chat || currentChat;
    if (!activeChat || !user || !isAuthenticated) return;

    setMediaLoading(true);
    try {
      // Create user message first
      await apiClient.addMessage(activeChat.id, {
        role: 'USER',
        content: topics.join(', ')
      });

      // Start thesis generation
      const response = await apiClient.generateThesis({
        topics: topics,
        chatId: activeChat.id
      });

      // Create assistant message with thesis data
      const assistantMessage = await apiClient.addMessage(activeChat.id, {
        role: 'ASSISTANT',
        content: '🔍 **Initializing Thesis Generation**\n\nPreparing to research and analyze your topics...\n\n*Starting academic source search*',
        metadata: JSON.stringify({
          thesisData: {
            sessionId: response.sessionId,
            status: 'initializing',
            progress: 5,
            message: 'Starting thesis generation...',
            topics: topics
          }
        })
      });

      // Refresh chat to get the updated messages
      await selectChat(activeChat.id);

      // Start polling for thesis status - pass chatId to ensure correct chat is updated
      pollThesisStatus(response.sessionId, assistantMessage.message.id, activeChat.id);

      toast.success('Thesis generation started!');
    } catch (error: any) {
      console.error("Failed to start thesis generation:", error);
      toast.error(error.message || 'Failed to start thesis generation');
      throw error;
    } finally {
      setMediaLoading(false);
    }
    // pollThesisStatus is defined just below — adding it here would
    // be a use-before-define. We use the latest closure (recreated
    // each render is fine for a long-running stream-start handler).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChat, user, isAuthenticated, selectChat]);

  const pollThesisStatus = useCallback((sessionId: string, messageId: string, chatId: string) => {
    let settled = false;
    let pollController: SerializedPreviewPollController | null = null;
    pollController = startSerializedPreviewPoll<any, ReturnType<typeof setTimeout>>({
      read: () => apiClient.getThesisStatus(sessionId),
      intervalMs: 2000,
      isCurrent: () => providerMountedRef.current && !settled,
      onValue: (statusResponse) => {

        // Update message in the specific chat (works for both new and existing chats)
        setChats(prevChats => {
          return prevChats.filter(chat => chat && chat.id).map(chat => {
            if (chat.id === chatId) {
              const updatedMessages = chat.messages.map(msg => {
                if (msg.id === messageId) {
                let progressContent = '';
                
                // Generate detailed progress content based on status and message
                if (statusResponse.status === 'searching') {
                  progressContent = `🔍 **Searching Academic Sources**\n\n`;
                  
                  // Show cumulative search progress based on screenshots
                  const searchSteps = [
                    'Google Scholar', 'ResearchGate', 'PubMed', 'ArXiv', 'IEEE Xplore', 'Wikipedia', 'Google Search'
                  ];
                  
                  const completedSources = statusResponse.screenshots?.map((s: any) => s.source) || [];
                  
                  searchSteps.forEach(step => {
                    if (completedSources.includes(step)) {
                      progressContent += `✅ ${step} - Completed\n`;
                    } else if (statusResponse.currentSource === step) {
                      progressContent += `🔍 ${step} - Searching...\n`;
                    } else {
                      progressContent += `⏳ ${step} - Pending\n`;
                    }
                  });
                  
                  progressContent += `\n*Progress: ${statusResponse.progress || 30}%*`;
                } else if (statusResponse.status === 'generating') {
                  progressContent = `📝 **Generating Thesis Document**\n\n`;
                  progressContent += `Analyzing collected sources and writing comprehensive thesis...\n`;
                  progressContent += `Creating structured academic document with citations.\n\n`;
                  progressContent += `*Progress: ${statusResponse.progress || 70}%*`;
                } else if (statusResponse.status === 'completed') {
                  progressContent = `✅ **Thesis Generation Completed!**\n\n`;
                  progressContent += `Your comprehensive academic thesis is ready.\n`;
                  if (statusResponse.documentFilename) {
                    progressContent += `**Document:** ${statusResponse.documentFilename}\n`;
                  }
                  if (statusResponse.sourcesCount) {
                    progressContent += `**Sources:** ${statusResponse.sourcesCount} academic references\n`;
                  }
                  progressContent += `\nClick Preview to view or Download to save the document.`;
                } else if (statusResponse.status === 'error') {
                  progressContent = `❌ **Thesis Generation Error**\n\n${statusResponse.error || 'An unexpected error occurred.'}`;
                } else {
                  progressContent = `⏳ **Processing...**\n\n${statusResponse.message || 'Working on your thesis generation...'}`;
                }

                  return {
                    ...msg,
                    content: progressContent,
                    thesisData: {
                      sessionId,
                      status: statusResponse.status,
                      progress: statusResponse.progress || 0,
                      message: statusResponse.message,
                      topics: statusResponse.topics || [],
                      sourcesCount: statusResponse.sourcesCount,
                      documentPath: statusResponse.documentPath,
                      documentFilename: statusResponse.documentFilename,
                      error: statusResponse.error,
                      currentSource: statusResponse.currentSource,
                      currentUrl: statusResponse.currentUrl,
                      currentScreenshot: statusResponse.currentScreenshot,
                      screenshots: statusResponse.screenshots || []
                    }
                  };
                }
                return msg;
              });
              return { ...chat, messages: updatedMessages };
            }
            return chat;
          });
        });

        // Also update currentChat if it matches the chatId (for immediate UI update)
        setCurrentChat(prevChat => {
          if (!prevChat || prevChat.id !== chatId) return prevChat;
          
          // Use the same update logic to keep them in sync
          const updatedMessages = prevChat.messages.map(msg => {
            if (msg.id === messageId) {
              let progressContent = '';
              
              if (statusResponse.status === 'searching') {
                progressContent = `🔍 **Searching Academic Sources**\n\n`;
                const searchSteps = [
                  'Google Scholar', 'ResearchGate', 'PubMed', 'ArXiv', 'IEEE Xplore', 'Wikipedia', 'Google Search'
                ];
                const completedSources = statusResponse.screenshots?.map((s: any) => s.source) || [];
                searchSteps.forEach(step => {
                  if (completedSources.includes(step)) {
                    progressContent += `✅ ${step} - Completed\n`;
                  } else if (statusResponse.currentSource === step) {
                    progressContent += `🔍 ${step} - Searching...\n`;
                  } else {
                    progressContent += `⏳ ${step} - Pending\n`;
                  }
                });
                progressContent += `\n*Progress: ${statusResponse.progress || 30}%*`;
              } else if (statusResponse.status === 'generating') {
                progressContent = `📝 **Generating Thesis Document**\n\n`;
                progressContent += `Analyzing collected sources and writing comprehensive thesis...\n`;
                progressContent += `Creating structured academic document with citations.\n\n`;
                progressContent += `*Progress: ${statusResponse.progress || 70}%*`;
              } else if (statusResponse.status === 'completed') {
                progressContent = `✅ **Thesis Generation Completed!**\n\n`;
                progressContent += `Your comprehensive academic thesis is ready.\n`;
                if (statusResponse.documentFilename) {
                  progressContent += `**Document:** ${statusResponse.documentFilename}\n`;
                }
                if (statusResponse.sourcesCount) {
                  progressContent += `**Sources:** ${statusResponse.sourcesCount} academic references\n`;
                }
                progressContent += `\nClick Preview to view or Download to save the document.`;
              } else if (statusResponse.status === 'error') {
                progressContent = `❌ **Thesis Generation Error**\n\n${statusResponse.error || 'An unexpected error occurred.'}`;
              } else {
                progressContent = `⏳ **Processing...**\n\n${statusResponse.message || 'Working on your thesis generation...'}`;
              }

              return {
                ...msg,
                content: progressContent,
                thesisData: {
                  sessionId,
                  status: statusResponse.status,
                  progress: statusResponse.progress || 0,
                  message: statusResponse.message,
                  topics: statusResponse.topics || [],
                  sourcesCount: statusResponse.sourcesCount,
                  documentPath: statusResponse.documentPath,
                  documentFilename: statusResponse.documentFilename,
                  error: statusResponse.error,
                  currentSource: statusResponse.currentSource,
                  currentUrl: statusResponse.currentUrl,
                  currentScreenshot: statusResponse.currentScreenshot,
                  screenshots: statusResponse.screenshots || []
                }
              };
            }
            return msg;
          });
          return { ...prevChat, messages: updatedMessages };
        });

        // Stop polling when completed or error
        if (statusResponse.status === 'completed' || statusResponse.status === 'error') {
          settled = true;
          pollController?.stop();
          pollingRegistry.clear(sessionId);
          return false;
        }
        return true;
      },
      onError: (error) => {
        console.error('Error polling thesis status:', error);
        return true;
      },
      schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        pollingRegistry.register(sessionId, timer);
        return timer;
      },
      clear: (timer) => clearTimeout(timer),
    });
  }, [pollingRegistry, setCurrentChat]);

  const updateMessageInChat = useCallback((messageId: string, newContent: string) => {
    setCurrentChat(prevChat => {
      if (!prevChat) return prevChat

      const updatedMessages = prevChat.messages.map(msg => {
        if (msg.id === messageId) {
          return { ...msg, content: newContent }
        }
        return msg
      })

      return {
        ...prevChat,
        messages: updatedMessages
      }
    })
  }, [setCurrentChat])

  // ────────────────────────────────────────────────────────────────
  // Context split (task #57). The provider still owns all state in a
  // single place, but exposes it through four separate React contexts
  // so each consumer only re-renders when *its* slice changes:
  //
  //   ChatListContext       lista de chats + selección       (sidebar)
  //   CurrentChatContext    chat actual + historial          (lista de mensajes)
  //   StreamingContext      isStreaming/isLoading/addMessage (composer)
  //   ModelsFilesContext    modelos + archivos adjuntos      (badge / composer)
  //
  // Sub-values are memoized on their real inputs. While Sira responde,
  // sólo `currentChat` cambia por frame; los demás value objects
  // conservan identidad y la sidebar / catálogo no se re-renderizan.
  //
  // `useChat()` se mantiene como hook de compatibilidad — compone los
  // cuatro contextos en un único objeto. Los consumidores legacy
  // siguen funcionando sin cambios, pero pierden el beneficio del
  // split hasta migrarse a los hooks específicos.
  // ────────────────────────────────────────────────────────────────

  const currentChatId = currentChat?.id ?? null
  const currentChatTitle = currentChat?.title ?? null

  // Identity-stable wrappers for the action callbacks exposed on
  // ChatListContext. Several of the originals (`createNewChat`,
  // `deleteChat`) depend on `currentChat` or `addMessage`, which means
  // their identity changes on every token flush during a stream. If we
  // included those raw references in `chatListValue`, the memo would
  // be invalidated every frame and the sidebar would re-render. The
  // wrappers below are created once and forward to the latest
  // implementation via refs — so the sidebar sees a frozen value
  // object while a stream is in progress. (Task #57.)
  const createNewChatRef = useRef(createNewChat)
  const selectChatRef = useRef(selectChat)
  const deleteChatRef = useRef(deleteChat)
  const renameChatRef = useRef(renameChat)
  const loadMoreChatsRef = useRef(loadMoreChats)
  const resetChatsRef = useRef(resetChats)
  useEffect(() => { createNewChatRef.current = createNewChat }, [createNewChat])
  useEffect(() => { selectChatRef.current = selectChat }, [selectChat])
  useEffect(() => { deleteChatRef.current = deleteChat }, [deleteChat])
  useEffect(() => { renameChatRef.current = renameChat }, [renameChat])
  useEffect(() => { loadMoreChatsRef.current = loadMoreChats }, [loadMoreChats])
  useEffect(() => { resetChatsRef.current = resetChats }, [resetChats])
  const stableCreateNewChat = useCallback(((...args: Parameters<typeof createNewChat>) =>
    createNewChatRef.current(...args)) as typeof createNewChat, [])
  const stableSelectChat = useCallback((chatId: string, onReady?: ChatVisitReady) => selectChatRef.current(chatId, onReady), [])
  const stableDeleteChat = useCallback((chatId: string) => deleteChatRef.current(chatId), [])
  const stableRenameChat = useCallback((chatId: string, title: string) => renameChatRef.current(chatId, title), [])
  const stableLoadMoreChats = useCallback(() => loadMoreChatsRef.current(), [])
  const stableResetChats = useCallback(() => resetChatsRef.current(), [])

  // Do not expose a previous account's list for the render before the
  // identity effect clears it, even to consumers outside the sidebar.
  const showList = Boolean(isAuthenticated && user?.id && String(user.id) === listedOwner)
  const chatListValue = useMemo<ChatListContextType>(() => ({
    chats: showList ? chats : [],
    pagination: showList ? pagination : null,
    hasMoreChats: showList && hasMoreChats,
    isLoadingMore,
    isLoadingChats: isLoadingChatList,
    retryChatList: showList && failedListSession && !failedListSession.aborted ? retryChatList : undefined,
    currentChatId,
    currentChatTitle,
    setCurrentChat,
    selectChat: stableSelectChat,
    deleteChat: stableDeleteChat,
    renameChat: stableRenameChat,
    createNewChat: stableCreateNewChat,
    loadMoreChats: stableLoadMoreChats,
    resetChats: stableResetChats,
    getCurrentChatSnapshot,
  }), [
    showList, chats, pagination, hasMoreChats, isLoadingMore, isLoadingChatList, failedListSession, retryChatList,
    currentChatId, currentChatTitle,
    setCurrentChat, stableSelectChat, stableDeleteChat, stableRenameChat, stableCreateNewChat,
    stableLoadMoreChats, stableResetChats, getCurrentChatSnapshot,
  ])

  const currentChatValue = useMemo<CurrentChatContextType>(() => ({
    currentChat,
    setCurrentChat,
    updateMessageInChat,
    regenerateMessage,
    regenerateLastMessage,
    editAndRegenerate,
    clearCurrentChat,
    addVideoMessage,
    addThesisMessage,
    pollVideoStatus,
    chatType,
    setChatType,
  }), [
    currentChat,
    setCurrentChat, updateMessageInChat, regenerateMessage, regenerateLastMessage,
    editAndRegenerate, clearCurrentChat, addVideoMessage, addThesisMessage,
    pollVideoStatus, chatType, setChatType,
  ])

  const streamingValue = useMemo<StreamingContextType>(() => ({
    isStreaming,
    activeStreamingChatIds,
    pendingStop,
    isLoading,
    stopStreaming,
    addMessage,
  }), [isStreaming, activeStreamingChatIds, pendingStop, isLoading, stopStreaming, addMessage])

  const modelsFilesValue = useMemo<ModelsFilesContextType>(() => ({
    selectedModel,
    setSelectedModel,
    selectedEffort,
    setSelectedEffort,
    selectProvider,
    setSelectedProivder,
    availableModels,
    refreshModels,
    uploadedFiles,
    setUploadedFiles,
    getUploadSignal: uploadNavigation.signal,
  }), [
    selectedModel, setSelectedModel, selectedEffort, setSelectedEffort, selectProvider, setSelectedProivder,
    availableModels, refreshModels, uploadedFiles, setUploadedFiles, uploadNavigation,
  ])

  return (
    <ChatListContext.Provider value={chatListValue}>
      <ModelsFilesContext.Provider value={modelsFilesValue}>
        <StreamingContext.Provider value={streamingValue}>
          <CurrentChatContext.Provider value={currentChatValue}>
            {children}
          </CurrentChatContext.Provider>
        </StreamingContext.Provider>
      </ModelsFilesContext.Provider>
    </ChatListContext.Provider>
  )
}

// ────────────────────────────────────────────────────────────────────
// Split contexts (task #57)
// ────────────────────────────────────────────────────────────────────

interface ChatListContextType {
  chats: Chat[]
  pagination: PaginationInfo | null
  hasMoreChats: boolean
  isLoadingMore: boolean
  isLoadingChats: boolean
  retryChatList?: () => void
  /** Only the id/title summary of the active chat — full object lives
   *  in CurrentChatContext so token streams don't re-render the sidebar. */
  currentChatId: string | null
  currentChatTitle: string | null
  setCurrentChat: React.Dispatch<React.SetStateAction<Chat | null>>
  selectChat: (chatId: string, onReady?: ChatVisitReady) => void
  deleteChat: (chatId: string) => Promise<boolean> | boolean
  renameChat: (chatId: string, title: string) => Promise<boolean>
  createNewChat: ChatContextType["createNewChat"]
  loadMoreChats: () => Promise<ChatPageResult>
  resetChats: () => void
  /** Read the current chat without subscribing — useful for rare
   *  click handlers (e.g. exporting) that need messages on demand. */
  getCurrentChatSnapshot: () => Chat | null
}

interface CurrentChatContextType {
  currentChat: Chat | null
  setCurrentChat: React.Dispatch<React.SetStateAction<Chat | null>>
  updateMessageInChat: (messageId: string, newContent: string) => void
  regenerateMessage: (messageId?: string) => void
  regenerateLastMessage: () => void
  editAndRegenerate: (messageId: string, newContent: string, files?: any[]) => void
  clearCurrentChat: () => void
  addVideoMessage: (prompt: string, fileIds?: string[], chat?: any, options?: VideoGenerationOptions) => Promise<void>
  addThesisMessage: (topics: string[]) => Promise<void>
  pollVideoStatus: (operationId: string, messageId: string) => void
  chatType: ChatContextType["chatType"]
  setChatType: ChatContextType["setChatType"]
}

interface StreamingContextType {
  isStreaming: boolean
  activeStreamingChatIds: string[]
  pendingStop: boolean
  isLoading: boolean
  stopStreaming: () => void
  addMessage: ChatContextType["addMessage"]
}

interface ModelsFilesContextType {
  selectedModel: string
  setSelectedModel: (model: string) => void
  selectedEffort: string
  setSelectedEffort: (effort: string) => void
  selectProvider: string
  setSelectedProivder: (model: string) => void
  availableModels: any[]
  refreshModels: () => void | Promise<void>
  uploadedFiles: any[]
  setUploadedFiles: React.Dispatch<React.SetStateAction<any[]>>
  getUploadSignal?: UploadSignal
}

const ChatListContext = createContext<ChatListContextType | undefined>(undefined)
const CurrentChatContext = createContext<CurrentChatContextType | undefined>(undefined)
const StreamingContext = createContext<StreamingContextType | undefined>(undefined)
const ModelsFilesContext = createContext<ModelsFilesContextType | undefined>(undefined)

export function useChatList(): ChatListContextType {
  const ctx = useContext(ChatListContext)
  if (!ctx) throw new Error("useChatList must be used within a ChatProvider")
  return ctx
}

export function useCurrentChat(): CurrentChatContextType {
  const ctx = useContext(CurrentChatContext)
  if (!ctx) throw new Error("useCurrentChat must be used within a ChatProvider")
  return ctx
}

export function useStreamingState(): StreamingContextType {
  const ctx = useContext(StreamingContext)
  if (!ctx) throw new Error("useStreamingState must be used within a ChatProvider")
  return ctx
}

export function useModelsAndFiles(): ModelsFilesContextType {
  const ctx = useContext(ModelsFilesContext)
  if (!ctx) throw new Error("useModelsAndFiles must be used within a ChatProvider")
  return ctx
}

/**
 * Legacy composite hook. Internally subscribes to the four split
 * contexts and returns them as the original flat shape so existing
 * consumers keep working unchanged. Components that only need a
 * subset should migrate to the specific hooks above for the
 * re-render savings (sidebar, message list, composer, model badge).
 */
export function useChat(): ChatContextType {
  const list = useChatList()
  const current = useCurrentChat()
  const streaming = useStreamingState()
  const mf = useModelsAndFiles()
  // Reconstruct the historical `currentChat` field from the dedicated
  // context (NOT the id-only summary in `list`) so consumers see the
  // full Chat object with messages, exactly as before.
  return useMemo<ChatContextType>(() => ({
    chats: list.chats,
    currentChat: current.currentChat,
    setCurrentChat: current.setCurrentChat,
    createNewChat: list.createNewChat,
    selectChat: list.selectChat,
    addMessage: streaming.addMessage,
    addVideoMessage: current.addVideoMessage,
    addThesisMessage: current.addThesisMessage,
    clearCurrentChat: current.clearCurrentChat,
    deleteChat: list.deleteChat,
    renameChat: list.renameChat,
    selectedModel: mf.selectedModel,
    setSelectedModel: mf.setSelectedModel,
    selectedEffort: mf.selectedEffort,
    setSelectedEffort: mf.setSelectedEffort,
    selectProvider: mf.selectProvider,
    setSelectedProivder: mf.setSelectedProivder,
    isLoading: streaming.isLoading,
    availableModels: mf.availableModels,
    refreshModels: mf.refreshModels,
    chatType: current.chatType,
    setChatType: current.setChatType,
    uploadedFiles: mf.uploadedFiles,
    setUploadedFiles: mf.setUploadedFiles,
    getUploadSignal: mf.getUploadSignal,
    regenerateLastMessage: current.regenerateLastMessage,
    regenerateMessage: current.regenerateMessage,
    editAndRegenerate: current.editAndRegenerate,
    updateMessageInChat: current.updateMessageInChat,
    pollVideoStatus: current.pollVideoStatus,
    isStreaming: streaming.isStreaming,
    activeStreamingChatIds: streaming.activeStreamingChatIds,
    pendingStop: streaming.pendingStop,
    stopStreaming: streaming.stopStreaming,
    pagination: list.pagination,
    isLoadingMore: list.isLoadingMore,
    hasMoreChats: list.hasMoreChats,
    loadMoreChats: list.loadMoreChats,
    resetChats: list.resetChats,
  }), [list, current, streaming, mf])
}
