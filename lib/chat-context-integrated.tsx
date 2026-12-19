"use client"

// KaTeX styles for rendered LaTeX inside markdown chat messages. Imported
// here (where katex is actually used) instead of in app/layout.tsx so the
// stylesheet doesn't bloat the global layout chunk past the Replit dev
// proxy's response size cap.
import "katex/dist/katex.min.css"
import React from "react"
import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from "react"
import { useAuth } from "./auth-context-integrated"
import { apiClient, type AIUsagePayload, type ClarifyOptionsPayload, type RequestBriefPayload } from "./api"
import { resolveVideoReferenceUrls } from "./chat/video-references"
import { shouldRecoverImageGenerationViaPolling } from "./image-generation-recovery"
import { pollPersistedAssistantTurn, shouldRecoverPersistedGenerate } from "./recover-persisted-turn"
import { appendActivity, finalizeActivity, type ActivityEvent, type ActivityStep } from "./chat/activity-log"
import { shouldPollPersistedTurnOnStreamClose } from "./generate-stream-complete"
import { resolvePickerBadgeSource } from "./chat/reply-badge-model"
import { aiService, buildProfessionalCapabilityPrompt, isLightweightConversationalPrompt, shouldUseExistingDocumentFileContext, type ChatIntent } from "./ai-service"
import { buildDocumentChatRequest } from "./document-chat-request"
import { looksLikeExplicitDocumentEdit } from "./document-sandbox-client"
import { buildAgentFileMetadata, collectMessageFileIds, snapshotComposerFilesForMessage } from "./chat/composer-files"
import { deriveSmartChatTitle } from "./chat/smart-chat-title"
import { filterTextCatalogModels, isActiveCatalogSelection, pickPreferredCatalogModel, resolveCatalogModel } from "./chat/catalog-model"
import { composerGenerateFlags } from "./chat/composer-session"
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
import { hasCompletedAgentTaskAssistantContent, mergeChatPreservingUserMessages, parseAgentTaskContent } from "./message-preservation"
import { toast } from "sonner"
import { useBackgroundStreams } from "./background-streams-context"
import {
  save as savePending,
  buildPendingGeneratePayload,
  clear as clearPending,
  clearTurn as clearPendingTurn,
  clearTurnsForMessages,
  enableAutomaticRetry,
  findPendingTurnMatch,
  getTurn as getPendingTurn,
  isTurnLeasedByAnotherTab,
  markTurnInFlight,
  markTurnTerminal,
  pendingTurnReplayState,
  refreshTurnLease,
  releaseTurnLease,
  retryAll,
  scheduleTurnRetry,
  subscribeOnlineRetry,
  supersedeOtherTurns,
  type PendingAIRequestEnvelope,
  type PendingMessage,
  type PendingRetryResult,
} from "./pending-messages"
import { GENERATE_ERROR_COPY, describeGenerateFailure } from "./generate-retry-policy"
import { devLog } from "./dev-log"
import {
  emitComputerNavigate,
  isComputerNavigateTool,
  parseNavigateUrlFromToolArgs,
} from "./computer-navigate"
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

interface Message {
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
  metadata?: string | Record<string, unknown>
  sources?: Array<{
    title: string
    url: string
    snippet?: string
    domain?: string
    confidence?: string
  }>
  searchActivity?: {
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
  // extractAgentTrace in message-component).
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
  id: string
  name: string
  humanDescription?: string
  args?: string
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
  conversationId?: string | null
}) {
  const { setChat, messageId, isCancelled, conversationId } = opts
  let reasoningAcc = ''
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  const toolCalls = new Map<number, { index: number; name?: string; args: string }>()

  const patchMessage = (patch: Record<string, any>) => {
    setChat((prevChat: any) => {
      if (!prevChat) return prevChat
      const newMessages = prevChat.messages.map((msg: any) =>
        msg.id === messageId ? { ...msg, ...patch } : msg
      )
      return { ...prevChat, messages: newMessages }
    })
  }

  const flush = (streaming: boolean, durationMs?: number) => {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
    patchMessage({
      reasoning: reasoningAcc,
      reasoningStreaming: streaming,
      ...(durationMs !== undefined ? { reasoningDurationMs: durationMs } : {}),
    })
  }
  let finished = false

  return {
    onReasoning: (delta: string) => {
      if (isCancelled() || finished) return
      reasoningAcc += delta
      if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(true) }, 80)
    },
    onReasoningDone: (durationMs: number) => {
      if (isCancelled() || finished) return
      flush(false, durationMs)
    },
    /**
     * The stream is over (close or error): cancel the pending 80 ms flush and
     * settle the trace, so a late timer can never flip it back to streaming.
     */
    finish: () => {
      if (finished) return
      finished = true
      const pending = flushTimer !== null
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
      if (pending || reasoningAcc) flush(false)
    },
    onToolCall: (payload: { index: number; name?: string; argsDelta?: string }) => {
      if (isCancelled()) return
      const existing = toolCalls.get(payload.index) || { index: payload.index, args: '' }
      if (payload.name) existing.name = payload.name
      if (payload.argsDelta) existing.args += payload.argsDelta
      toolCalls.set(payload.index, existing)
      patchMessage({ reasoningToolCalls: Array.from(toolCalls.values()) })
      if (isComputerNavigateTool(existing.name)) {
        const url = parseNavigateUrlFromToolArgs(existing.args)
        if (url) emitComputerNavigate({ url, conversationId, tool: existing.name })
      }
    },
    onUsage: (payload: AIUsagePayload) => {
      if (isCancelled()) return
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
function finalizeAssistantPlaceholder(msg: any, opts: { error?: string | null; markEmpty?: boolean } = {}) {
  const settled = settleActivity(msg)
  const next = { ...settled, reasoningStreaming: false, progressStage: undefined }
  if (opts.error) return { ...next, error: opts.error }
  if (opts.markEmpty && !next.error && !hasVisibleAssistantOutput(next)) {
    return { ...next, error: GENERATE_ERROR_COPY.empty }
  }
  return next
}

/**
 * Per-stream handlers for the agent-harness typed SSE frames
 * (tool_call_start / tool_executing / tool_result / permission_request /
 * permission_resolved / agent_done). Steps are keyed by call id and ordered
 * by (blockIndex, seq); a stale frame (seq ≤ the one already applied to that
 * step) is dropped, which makes the reducer safe under reconnects and
 * out-of-order delivery. Same functional-setChat discipline as
 * createReasoningHandlers so agent frames never clobber text/reasoning state.
 */
function createAgentTraceHandlers(opts: {
  setChat: (updater: (prev: any) => any) => void
  messageId: string
  isCancelled: () => boolean
  conversationId?: string | null
}) {
  const { setChat, messageId, isCancelled, conversationId } = opts
  const steps = new Map<string, AgentStepClient>()
  let lastSeqByStep = new Map<string, number>()
  let coworkChecklist: AgentRunClient['checklist'] = []
  let coworkRun: Partial<AgentRunClient> = {}

  const patchMessage = (patch: Record<string, any>) => {
    setChat((prevChat: any) => {
      if (!prevChat) return prevChat
      const newMessages = prevChat.messages.map((msg: any) =>
        msg.id === messageId ? { ...msg, ...patch } : msg
      )
      return { ...prevChat, messages: newMessages }
    })
  }

  const orderedSteps = () =>
    Array.from(steps.values()).sort((a, b) => (a.blockIndex - b.blockIndex) || (a.seq - b.seq))

  return {
    onAgentEvent: (event: import('./api').AgentStreamEvent) => {
      if (isCancelled() && event.type !== 'agent_done') return
      switch (event.type) {
        case 'tool_call_start': {
          const prevSeq = lastSeqByStep.get(event.id) || 0
          if (event.seq <= prevSeq) return
          lastSeqByStep.set(event.id, event.seq)
          steps.set(event.id, {
            id: event.id,
            blockIndex: event.blockIndex,
            seq: event.seq,
            type: 'tool_call',
            name: event.name,
            humanDescription: event.humanDescription,
            args: event.args,
            status: 'planned',
          })
          patchMessage({ agentSteps: orderedSteps(), agentRun: { status: 'running', ...coworkRun, checklist: coworkChecklist } })
          if (isComputerNavigateTool(event.name)) {
            const url = parseNavigateUrlFromToolArgs(event.args)
            if (url) emitComputerNavigate({ url, conversationId, tool: event.name })
          }
          break
        }
        case 'tool_executing': {
          const step = steps.get(event.id)
          if (!step || event.seq <= (lastSeqByStep.get(event.id) || 0)) return
          lastSeqByStep.set(event.id, event.seq)
          steps.set(event.id, { ...step, status: 'executing' })
          patchMessage({ agentSteps: orderedSteps() })
          break
        }
        case 'tool_result': {
          const step = steps.get(event.id)
          if (!step || event.seq <= (lastSeqByStep.get(event.id) || 0)) return
          lastSeqByStep.set(event.id, event.seq)
          steps.set(event.id, {
            ...step,
            status: event.status === 'denied' ? 'denied'
              : event.status === 'interrupted' ? 'interrupted'
                : event.isError ? 'error' : 'completed',
            isError: Boolean(event.isError),
            preview: event.preview,
            durationMs: event.durationMs,
            ...(event.search ? { search: event.search } : {}),
          })
          patchMessage({ agentSteps: orderedSteps() })
          break
        }
        case 'permission_request': {
          patchMessage({
            agentPermission: {
              permissionId: event.permissionId,
              id: event.id,
              name: event.name,
              humanDescription: event.humanDescription,
              args: event.args,
            },
          })
          break
        }
        case 'permission_resolved': {
          patchMessage({ agentPermission: null })
          break
        }
        case 'agent_done': {
          patchMessage({
            agentPermission: null,
            agentSteps: orderedSteps(),
            agentRun: {
              ...coworkRun,
              status: event.interrupted ? 'interrupted' : 'completed',
              checklist: coworkChecklist,
              toolCalls: event.toolCalls,
              errors: event.errors,
              durationMs: event.durationMs,
              tokensEstimate: event.tokensEstimate,
              costUsdEstimate: event.costUsdEstimate ?? null,
              stoppedReason: event.stoppedReason ?? null,
            },
          })
          break
        }
        case 'cowork_run_started': {
          coworkChecklist = event.run.checklist || []
          coworkRun = {
            id: event.run.id,
            workspaceId: event.run.workspaceId,
            status: 'running',
            maxSteps: event.run.maxSteps,
            maxCostUsd: event.run.maxCostUsd,
          }
          patchMessage({
            agentRun: {
              ...coworkRun,
              status: 'running',
              checklist: coworkChecklist,
            },
          })
          break
        }
        case 'cowork_checklist': {
          coworkChecklist = event.checklist || []
          patchMessage({
            agentRun: {
              ...coworkRun,
              status: 'running',
              checklist: coworkChecklist,
            },
          })
          break
        }
        case 'cowork_model_fallback': {
          coworkRun = {
            ...coworkRun,
            id: event.runId,
            status: 'running',
            fallbackModel: event.model,
          }
          patchMessage({ agentRun: { ...coworkRun, checklist: coworkChecklist } })
          break
        }
        case 'cowork_run_finished': {
          coworkRun = {
            ...coworkRun,
            id: event.run.id,
            workspaceId: event.run.workspaceId,
            status: event.run.status as AgentRunClient['status'],
            currentStep: event.run.currentStep,
            maxSteps: event.run.maxSteps,
            tokensEstimate: event.run.tokensEstimate ?? undefined,
            costUsdEstimate: event.run.costUsd == null ? null : Number(event.run.costUsd),
            stoppedReason: event.run.lastEvent,
          }
          patchMessage({
            agentRun: {
              ...coworkRun,
              checklist: coworkChecklist,
            },
          })
          break
        }
      }
    },
  }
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

interface Chat {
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
interface PaginationInfo {
  page: number
  limit: number
  total: number
  pages: number
}
interface AddMessageOptions {
  /** Automatic account handoffs must not consume files from a new unsent draft. */
  preserveComposerAttachments?: boolean
  codingWorkspace?: boolean
  imageModel?: string
  imageProvider?: string
  imageQuality?: string
  idempotencyKey?: string
  streamId?: string
  reusePending?: boolean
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
interface ChatContextType {
  chats: Chat[]
  currentChat: Chat | null
  setCurrentChat: React.Dispatch<React.SetStateAction<Chat | null>>
  createNewChat: (
    type?: 'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis',
    content?: string,
    files?: any[],
    options?: { codingWorkspace?: boolean; skipInitialProcessing?: boolean; isWordConnectorChat?: boolean; isExcelConnectorChat?: boolean; projectId?: string; initialIntent?: ChatIntent; model?: string; idempotencyKey?: string; pinnedAppIds?: string[]; imageModel?: string; imageProvider?: string; imageQuality?: string; webSearchMode?: 'dedicated'; skills?: string[]; onChatCreated?: (chatId: string) => void }
  ) => Promise<any>
  selectChat: (chatId: string) => void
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
  loadMoreChats: () => Promise<void>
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
  const latestSelectedChatIdRef = useRef<string | null>(null)
  const [currentChat, setCurrentChatState] = useState<Chat | null>(null)
  // Keep latestSelectedChatIdRef aligned whenever callers explicitly clear
  // currentChat (e.g. "Nuevo agente" or Back/Forward to /agentes) or switch to
  // a newly created chat so an in-flight selectChat response never overwrites it.
  const setCurrentChat: React.Dispatch<React.SetStateAction<Chat | null>> = useCallback((action) => {
    if (action === null) {
      latestSelectedChatIdRef.current = null
    } else if (typeof action !== "function" && action?.id) {
      latestSelectedChatIdRef.current = action.id
    }
    setCurrentChatState((prev) => {
      const next = typeof action === "function" ? action(prev) : action
      if (next === null && prev !== null) {
        latestSelectedChatIdRef.current = null
      } else if (next?.id && next.id !== prev?.id) {
        latestSelectedChatIdRef.current = next.id
      }
      return next
    })
  }, [])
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
  const [isLoading, setIsLoading] = useState(false)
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
  const chatListLoadsRef = useRef(0)
  const [hasMoreChats, setHasMoreChats] = useState(true)
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeStreamingChatIds, setActiveStreamingChatIds] = useState<string[]>([]);
  const [currentStreamId, setCurrentStreamId] = useState<string | null>(null);
  const [pendingStop, setPendingStop] = useState(false);
  // ── Per-chat pending-stop tracking ──────────────────────────────
  // Replaces the old global pendingStopRef singleton. With parallel
  // conversations, a single boolean was shared across ALL streams:
  // stopping chat B set pendingStopRef=true, which silently dropped
  // every chunk of chat A (still streaming). Now each chat has its own
  // entry in the Set; `pendingStop` state still mirrors the CURRENT
  // chat's flag for the composer UI.
  const pendingStopsRef = useRef<Set<string>>(new Set());
  const setPendingStopSynced = useCallback((value: boolean, chatId?: string) => {
    const id = chatId || currentChatRef.current?.id;
    if (value && id) {
      pendingStopsRef.current.add(id);
    } else if (!value && id) {
      pendingStopsRef.current.delete(id);
    } else if (!value) {
      pendingStopsRef.current.clear();
    }
    const currentId = currentChatRef.current?.id;
    setPendingStop(currentId ? pendingStopsRef.current.has(currentId) : false);
  }, []);

  const abortControllerRef = useRef<AbortController | null>(null);
  const streamControllersRef = useRef<Map<string, { streamId: string; controller: AbortController }>>(new Map());
  const activeStreamingChatIdsRef = useRef<Set<string>>(new Set());
  // Per-chat stream buffers — replaces the old global streamBufferRef
  // singleton. Previously, starting a new stream in chat B disposed
  // chat A's buffer via `streamBufferRef.current?.dispose()`, losing
  // any queued tokens that hadn't flushed yet. Now each chat has its
  // own buffer entry; only the SAME chat's old buffer is disposed.
  const streamBuffersRef = useRef<Map<string, StreamBuffer>>(new Map());
  const currentStreamIdRef = useRef<string | null>(null)
  const chatsRef = useRef<Chat[]>([])
  const isStreamingRef = useRef(false)
  const currentChatRef = useRef<Chat | null>(null)
  const currentUserIdRef = useRef<string | null>(user?.id ? String(user.id) : null)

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
  useEffect(() => { isStreamingRef.current = isStreaming }, [isStreaming])
  useEffect(() => { currentStreamIdRef.current = currentStreamId }, [currentStreamId])
  useEffect(() => { currentChatRef.current = currentChat }, [currentChat])
  useEffect(() => {
    currentUserIdRef.current = user?.id ? String(user.id) : null
  }, [user?.id])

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
      && !activeStreamingChatIdsRef.current.has(chatId) && document.visibilityState !== 'hidden'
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
  }, [currentChat?.id, user?.id, isAuthenticated, pendingMediaDeliveryKey, currentChatIsStreaming])

  const syncActiveStreamingState = useCallback(() => {
    const ids = Array.from(activeStreamingChatIdsRef.current)
    setActiveStreamingChatIds(ids)
    setIsStreaming(ids.length > 0)
    setIsLoading(ids.length > 0)
  }, [])

  const markChatStreaming = useCallback((chatId: string, streamId?: string, controller?: AbortController) => {
    if (!chatId) return
    activeStreamingChatIdsRef.current.add(chatId)
    if (streamId && controller) {
      streamControllersRef.current.set(chatId, { streamId, controller })
    }
    if (currentChatRef.current?.id === chatId && streamId) {
      currentStreamIdRef.current = streamId
      setCurrentStreamId(streamId)
    }
    syncActiveStreamingState()
  }, [syncActiveStreamingState])

  const markChatIdle = useCallback((chatId: string, streamId?: string) => {
    if (!chatId) return
    const tracked = streamControllersRef.current.get(chatId)
    if (!streamId || !tracked || tracked.streamId === streamId) {
      streamControllersRef.current.delete(chatId)
      activeStreamingChatIdsRef.current.delete(chatId)
    }
    if (currentChatRef.current?.id === chatId) {
      currentStreamIdRef.current = null
      setCurrentStreamId(null)
    }
    syncActiveStreamingState()
  }, [syncActiveStreamingState])

  const discardActiveStreamForChat = useCallback(
    (chatId: string, options: { notifyBackend?: boolean } = {}) => {
      if (!chatId) return

      const tracked = streamControllersRef.current.get(chatId)
      const isCurrentChat = currentChatRef.current?.id === chatId
      const streamIdToStop = tracked?.streamId || (isCurrentChat ? currentStreamIdRef.current : null)

      // Abort the browser-side request immediately. Default text streams
      // are stored per chat in streamControllersRef; non-default streams
      // (doc/math/viz/plan/artifact) still use the legacy current-chat
      // abortControllerRef, so cover both paths.
      try { tracked?.controller.abort() } catch { /* already aborted */ }
      if (isCurrentChat && abortControllerRef.current) {
        try { abortControllerRef.current?.abort() } catch { /* already aborted */ }
        abortControllerRef.current = null
      }

      streamControllersRef.current.delete(chatId)
      activeStreamingChatIdsRef.current.delete(chatId)
      clearPending(chatId)
      bg.cancel(chatId)

      if (isCurrentChat) {
        currentStreamIdRef.current = null
        setCurrentStreamId(null)
        setPendingStopSynced(false, chatId)
      }
      // Dispose this chat's buffer (per-chat, won't touch other chats')
      const buf = streamBuffersRef.current.get(chatId)
      if (buf) { buf.dispose(); streamBuffersRef.current.delete(chatId) }

      syncActiveStreamingState()

      if (options.notifyBackend && streamIdToStop) {
        apiClient.stopAIStream(streamIdToStop, chatId)
          .catch((error) => {
            console.error("Failed to stop deleted chat stream:", error)
          })
      }
    },
    [bg, setPendingStopSynced, syncActiveStreamingState],
  )

  // Stable, identity-preserving snapshot getter for consumers that
  // need the full current chat occasionally (e.g. exporting from the
  // sidebar) without subscribing to its updates. Used by ChatList
  // consumers so the sidebar stays inert during token streams.
  const getCurrentChatSnapshot = useCallback(() => currentChatRef.current, [])

  // Dispose the per-frame stream buffer when the provider unmounts so a
  // late rAF callback can't fire setState on a torn-down tree.
  useEffect(() => {
    const buffers = streamBuffersRef.current;
    return () => {
      for (const buffer of buffers.values()) {
        buffer.dispose();
      }
      buffers.clear();
    };
  }, []);

  // Load user's chats
  useEffect(() => {
    if (user && isAuthenticated) {
      initializeChat()
    }
    // initializeChat has its own hasInitialized guard so it runs once
    // per session; listing it would lint-loop.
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

  // const loadUserChats = async () => {
  //   try {
  //     const response = await apiClient.getChats()
  //     setChats(response.chats)
  //   } catch (error) {
  //     console.error("Failed to load chats:", error)
  //   }
  // }
  const loadUserChats = async (page: number = 1, limit: number = 20) => {
    const isFirstPage = page === 1
    if (isFirstPage) {
      chatListLoadsRef.current += 1
      setIsLoadingChatList(true)
    }
    try {
      const response = await apiClient.getChats({ page, limit })

      if (isFirstPage) {
        // First page - replace all chats
        setChats(response.chats)
      } else {
        // Subsequent pages - append, skipping chats already listed: pagination
        // is offset-based, so a chat created meanwhile shifts the server order
        // and the next page repeats rows (duplicate sidebar keys).
        setChats(prev => {
          const seen = new Set(prev.map((c: any) => c?.id))
          return [...prev, ...(response.chats || []).filter((c: any) => c?.id && !seen.has(c.id))]
        })
      }

      setPagination(response.pagination)
      setHasMoreChats(response.pagination.page < response.pagination.pages)
    } catch (error) {
      console.error("Failed to load chats:", error)
    } finally {
      if (isFirstPage) {
        chatListLoadsRef.current = Math.max(0, chatListLoadsRef.current - 1)
        if (chatListLoadsRef.current === 0) setIsLoadingChatList(false)
      }
    }
  }

  // Load more chats for infinite scroll
  const loadMoreChats = useCallback(async () => {
    if (!hasMoreChats || isLoadingMore || !pagination) return

    setIsLoadingMore(true)
    try {
      await loadUserChats(pagination.page + 1, pagination.limit)
    } catch (error) {
      console.error("Failed to load more chats:", error)
    } finally {
      setIsLoadingMore(false)
    }
  }, [hasMoreChats, isLoadingMore, pagination])

  const resetChats = useCallback(() => {
    setChats([])
    setPagination(null)
    setHasMoreChats(true)
    loadUserChats()
  }, [])
  // ✅ Naya function: Streaming ko rokne ke liye
  // const stopStreaming = useCallback(() => {
  //   if (abortControllerRef.current) {
  //     abortControllerRef.current.abort(); // Fetch request ko abort karein
  //     devLog("Client-side stream abortion requested.");

  //     // UI state ko immediately update karein
  //     setIsLoading(false);
  //     setIsStreaming(false);
  //     abortControllerRef.current = null;

  //     // Last AI message ko update karein taaki user ko pata chale ki generation ruk gayi hai
  //     setCurrentChat(prevChat => {
  //       if (!prevChat) return prevChat;
  //       const lastMessageIndex = prevChat.messages.length - 1;
  //       if (lastMessageIndex >= 0 && prevChat.messages[lastMessageIndex].role === 'ASSISTANT') {
  //         const lastMessage = prevChat.messages[lastMessageIndex];
  //         // Agar message khaali ya incomplete hai, toh usko "Stopped" mark karein
  //         if (lastMessage.content === '' || (lastMessage.content.trim().length > 0 && !lastMessage.content.endsWith('.'))) {
  //           const updatedMessages = [...prevChat.messages];
  //           updatedMessages[lastMessageIndex] = {
  //             ...lastMessage,
  //             content: lastMessage.content + " (Generation stopped by user)."
  //           };
  //           return { ...prevChat, messages: updatedMessages };
  //         }
  //       }
  //       return prevChat;
  //     });
  //   }
  // }, [setCurrentChat]);

  const stopStreaming = useCallback(() => {
    const targetChatId = currentChatRef.current?.id || null;
    const targetStream = targetChatId ? streamControllersRef.current.get(targetChatId) : null;
    const streamIdToStop = targetStream?.streamId || currentStreamId;
    devLog("Stop Streaming triggered", { currentStreamId: streamIdToStop, targetChatId, isStreaming, isLoading });

    // IMMEDIATE UI State Reset - no waiting for API
    setPendingStopSynced(true, targetChatId || undefined);
    if (targetChatId) {
      markChatIdle(targetChatId, streamIdToStop || undefined);
    } else {
      setIsStreaming(false);
      setIsLoading(false);
    }

    // Abort local fetch request immediately.
    if (targetStream?.controller) {
      devLog("Aborting chat-scoped fetch request");
      targetStream.controller.abort();
    } else if (
      abortControllerRef.current &&
      // The shared abortControllerRef is a process-global slot that non-default
      // intents (doc/viz/math/plan) still write to. Only fall back to it when
      // NO OTHER chat is streaming — otherwise Stop on chat A could abort a
      // background chat B whose controller happens to sit in the shared slot.
      activeStreamingChatIdsRef.current.size <= 1
    ) {
      devLog("Aborting local fetch request (shared slot, single active stream)");
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    // Flush any tokens still in the per-frame buffer so the user sees
    // the full last batch before the Spanish "Generación detenida" marker
    // is appended below, then dispose the buffer so no later flush leaks.
    if (targetChatId) {
      const buf = streamBuffersRef.current.get(targetChatId);
      if (buf) {
        buf.flush();
        buf.dispose();
        streamBuffersRef.current.delete(targetChatId);
      }
    }

    // Update the last AI message to show it was stopped, and settle the
    // placeholder (activity steps, reasoning, progress stage) so nothing
    // keeps shimmering "live" after Stop.
    setCurrentChat(prevChat => {
      if (!prevChat) return prevChat;
      if (targetChatId && prevChat.id !== targetChatId) return prevChat;
      const lastMessageIndex = prevChat.messages.length - 1;
      if (lastMessageIndex >= 0 && prevChat.messages[lastMessageIndex].role === 'ASSISTANT') {
        const lastMessage = prevChat.messages[lastMessageIndex];
        const current = typeof lastMessage.content === 'string' ? lastMessage.content : '';
        // Accept the legacy English marker the backend still persists.
        const alreadyMarked = current.includes('(Generation stopped') || current.includes('Generación detenida');
        const stoppedContent = alreadyMarked
          ? current
          : current.trim() === ''
            ? 'Generación detenida.'
            : current + '\n\n_Generación detenida._';
        const updatedMessages = [...prevChat.messages];
        updatedMessages[lastMessageIndex] = {
          ...finalizeAssistantPlaceholder(lastMessage),
          content: stoppedContent,
        };
        return { ...prevChat, messages: updatedMessages };
      }
      return prevChat;
    });

    // Send stop signal to backend (non-blocking)
    if (streamIdToStop) {
      devLog(`Sending stop signal to backend: ${streamIdToStop}`);
      apiClient.stopAIStream(streamIdToStop, targetChatId)
        .then(() => {
          devLog("Backend stop signal sent successfully");
        })
        .catch((error) => {
          console.error("Failed to send stop signal to backend:", error);
        })
        .finally(() => {
          setCurrentStreamId(null);
          setPendingStopSynced(false, targetChatId || undefined);
        });
    } else {
      setCurrentStreamId(null);
      setPendingStopSynced(false, targetChatId || undefined);
    }
  }, [currentStreamId, isStreaming, isLoading, markChatIdle, setPendingStopSynced]);
  const addMessage = useCallback(
    async (content: string, fileIds?: any[], chat?: any, skipUserMessage?: boolean, intentOverride?: ChatIntent, options?: AddMessageOptions) => { // Added skipUserMessage and forceFlowChartDiagram parameters
      const activeChat = chat || currentChat; // Use provided chat or fallback to currentChat
      if (!activeChat || !user || !isAuthenticated) return false;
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
      const conversationForRouting = chat ? (chat.messages || []) : (currentChat?.messages || []);
      const historicalDocumentFileIds = !options?.codingWorkspace && normalizedFileIds.length === 0 && shouldUseExistingDocumentFileContext(content, conversationForRouting)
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
            ...composerGenerateFlags(),
            ...(options?.codingWorkspace ? { codingWorkspace: true } : {}),
            ...(((lightweightTurn && !options?.codingWorkspace) || composerGenerateFlags().disableAgentic) ? { disableAgentic: true } : {}),
            ...mentionPayloadForGenerate(content, options?.mentionedApps || []),
            ...(Array.isArray(options?.pinnedAppIds) && options.pinnedAppIds.length
              ? { pinnedAppIds: options.pinnedAppIds.slice(0, 4) }
              : {}),
            ...(options?.webSearchMode === 'dedicated' ? { webSearchMode: 'dedicated' } : {}),
            ...(Array.isArray(options?.skills) && options.skills.length
              ? { skills: options.skills.slice(0, 3) }
              : {}),
          };
      const pendingMessage = options?.reusePending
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
      const clearThisPendingTurn = () => clearPendingTurn(
        activeChat.id,
        turnIdempotencyKey,
        pendingOwnerId,
      );
      const turnMetadata = JSON.stringify({ idempotencyKey: turnIdempotencyKey });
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

      // Add AI placeholder to chat
      setCurrentChat(prevChat => {
        if (!prevChat) return prevChat;
        if (prevChat.id !== activeChat.id) return prevChat;
        return {
          ...prevChat,
          messages: reuseAssistantPlaceholder
            ? prevChat.messages.map((message) => (
                message.id === aiMessagePlaceholder.id ? aiMessagePlaceholder : message
              ))
            : [...prevChat.messages, aiMessagePlaceholder]
        };
      });
      // Mirror the assistant placeholder into the `chats` cache too. When the
      // user switches away and back mid-stream, selectChat restores the chat
      // from this cache; without the placeholder present there was no target
      // for the mid-stream token flush to hydrate (fix for lost in-progress
      // answers). Separate from the user-message setChats above because this
      // block also runs when skipUserMessage=true.
      setChats(prev => prev.filter(c => c && c.id).map(c =>
        c.id === activeChat.id
          ? {
              ...c,
              messages: reuseAssistantPlaceholder
                ? (c.messages || []).map((message) => (
                    message.id === aiMessagePlaceholder.id ? aiMessagePlaceholder : message
                  ))
                : [...(c.messages || []), aiMessagePlaceholder],
            }
          : c
      ));

      if (!options?.preserveComposerAttachments) setUploadedFiles([]);
      const controller = new AbortController();
      abortControllerRef.current = controller;
      markChatStreaming(activeChat.id, streamId, controller);
      // Reset pending stop state for THIS chat only (per-chat tracking)
      setPendingStopSynced(false, activeChat.id);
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

          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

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

          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else if (intent === 'artifact') {
          // Interactive React artefact — calculators, simulators,
          // quizzes, dashboards with inputs. Server emits JSX; front
          // mounts it in a sandboxed iframe with React + Babel +
          // curated CDN libs.
          abortControllerRef.current = controller;
          markChatStreaming(activeChat.id, streamId, controller);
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
          abortControllerRef.current = null;
          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else if ((intent === 'doc' || intent === 'ppt') && looksLikeExplicitDocumentEdit(content)) {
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
          abortControllerRef.current = null;
          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else if (intent === 'doc' || intent === 'ppt') {
          // Document generation — Word / Excel / PowerPoint / PDF / SVG.
          // Same SSE + progressStage contract as viz/math/plan; the
          // assistant message carries a `doc`-typed file with a base64
          // data URL that <DocArtifactDisplay/> turns into a download
          // card (and inline preview for PDF/SVG).
          abortControllerRef.current = controller;
          markChatStreaming(activeChat.id, streamId, controller);
          bg.register(activeChat.id, activeChat.title || 'Nuevo chat', controller);
          let finalMsg: any = null;
          let lastStage = 'Generando documento';
          let lastPct = 0;
          // The AgentRunner's step rows (stage v2) → the same timeline as chat turns.
          let docActivity: ActivityStep[] = [];
          const renderProgress = () => {
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id
                  ? { ...m, content: '', progressStage: lastStage, progressPct: lastPct, activityLog: docActivity }
                  : m
              );
              return { ...prev, messages: msgs };
            });
          };
          try {
            const docRequest = buildDocumentChatRequest({
              prompt: content,
              chatId: activeChat.id,
              model: catalogModel.name,
              fileIds: requestFileIds,
            });
            throwIfTurnCancelled();
            await apiClient.generateDocStream(
              Array.isArray(options?.skills) && options.skills.length
                ? { ...docRequest, skills: options.skills.slice(0, 3) }
                : docRequest,
              (ev: any) => {
                if (controller.signal.aborted) return;
                if (ev.type === 'stage') {
                  lastStage = ev.label || lastStage;
                  lastPct = typeof ev.pct === 'number' ? ev.pct : lastPct;
                  if (ev.tool || ev.callId) docActivity = appendActivity(docActivity, ev);
                  renderProgress();
                } else if (ev.type === 'final') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: ev.content || 'Listo.',
                    files: ev.file ? [ev.file] : [],
                  };
                  // The persisted assistantMessage strips the
                  // dataUrl to keep rows small; the SSE `file`
                  // payload still has it. Patch the assistant
                  // message's first file with the real dataUrl so
                  // the in-session download button works.
                  if (finalMsg?.files?.[0] && ev.file?.dataUrl) {
                    finalMsg.files[0] = { ...finalMsg.files[0], dataUrl: ev.file.dataUrl };
                  }
                } else if (ev.type === 'error') {
                  finalMsg = ev.assistantMessage || {
                    id: aiMessagePlaceholder.id,
                    role: 'ASSISTANT',
                    content: `No pude generar el documento: ${ev.error || 'error desconocido'}.`,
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
                content: `No pude generar el documento: ${err?.message || 'error de red'}.`,
                files: [],
              };
            }
          }
          throwIfTurnCancelled();
          if (finalMsg) {
            const delivered = docActivity.length
              ? { ...finalMsg, activityLog: finalizeActivity(docActivity), thinkingStartedAt: aiMessagePlaceholder.thinkingStartedAt, thinkingEndedAt: Date.now() }
              : finalMsg;
            setCurrentChat((prev) => {
              if (!prev) return prev;
              const msgs = prev.messages.map((m: any) =>
                m.id === aiMessagePlaceholder.id ? delivered : m
              );
              return { ...prev, messages: msgs };
            });
          }
          abortControllerRef.current = null;
          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else if (intent === 'viz') {
          // Data-visualisation dispatch. The server picks the best
          // renderer (matplotlib PNG for static reports, Plotly for
          // interactive, Chart.js / Recharts for dashboards, D3 for
          // custom visuals, Mermaid for diagrams) and emits an
          // assistant message with a single `viz`-typed file. Inline
          // rendering is handled by <VizArtifactDisplay/>.
          abortControllerRef.current = controller;
          markChatStreaming(activeChat.id, streamId, controller);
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
          abortControllerRef.current = null;
          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else if (intent === 'math') {
          // Math / science solver via SSE. The backend streams staging
          // events ("Analizando el problema → Consultando modelo →
          // Ejecutado Python en 340 ms → Formateando respuesta con
          // LaTeX") then emits the final markdown string, which the
          // existing ReactMarkdown + remark-math + rehype-katex
          // pipeline renders with KaTeX automatically.
          abortControllerRef.current = controller;
          markChatStreaming(activeChat.id, streamId, controller);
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

          abortControllerRef.current = null;
          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else if (intent === 'plan') {
          // Architectural floor-plan DXF generation via SSE. The server
          // emits progress events (stage / tokens) so the user sees
          // "Consultando modelo · 2.3k tokens · 45%" instead of a silent
          // spinner for 30-60s. On `final`/`error` we swap the
          // placeholder for the assistant message returned by the
          // backend (which is already persisted in the DB).
          abortControllerRef.current = controller;
          markChatStreaming(activeChat.id, streamId, controller);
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

          abortControllerRef.current = null;
          setIsLoading(false);
          setIsStreaming(false);
          setCurrentStreamId(null);

        } else {
          waitsForDefaultStreamTerminal = true;
          // This branch is protected by the backend's turn-idempotency
          // contract. Persist both the resolved intent and the exact original
          // model/provider envelope before opening the socket so a reload
          // cannot retry the same key using the user's newer model selection.
          const retryablePending = enableAutomaticRetry(
            activeChat.id,
            turnIdempotencyKey,
            intent,
            requestEnvelope,
            String(user.id),
          );
          // This tab now streams the turn: other tabs (and this tab's own
          // online/heartbeat replays) must not re-send it meanwhile. The
          // lease is refreshed while streaming and released in `finally`.
          markTurnInFlight(activeChat.id, turnIdempotencyKey, pendingOwnerId);
          turnLeaseTimer = setInterval(() => {
            refreshTurnLease(activeChat.id, turnIdempotencyKey, pendingOwnerId);
          }, TURN_LEASE_REFRESH_MS);
          let turnLeaseTouchedAt = Date.now();
          const touchTurnLease = () => {
            const now = Date.now();
            if (now - turnLeaseTouchedAt < TURN_LEASE_TOUCH_MS) return;
            turnLeaseTouchedAt = now;
            refreshTurnLease(activeChat.id, turnIdempotencyKey, pendingOwnerId);
          };
          const activeRequestEnvelope = retryablePending?.requestEnvelope || requestEnvelope;
          // Create new AbortController for this request
          abortControllerRef.current = controller;
          markChatStreaming(activeChat.id, streamId, controller);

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

          const recoverPersistedTurnNow = async (recoverOptions?: { attempts?: number }) => {
            const recovered = await pollPersistedAssistantTurn({
              getChat: (id) => apiClient.getChat(id),
              chatId: activeChat.id,
              pending: {
                idempotencyKey: turnIdempotencyKey,
                turnKey: turnIdempotencyKey,
                streamId,
              },
              attempts: recoverOptions?.attempts ?? 4,
              delayMs: 0,
              isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id),
            });
            if (!recovered?.chat) return false;
            setCurrentChat((prev) => {
              if (!prev || prev.id !== activeChat.id) return prev;
              return mergeChatPreservingUserMessages(recovered.chat, prev);
            });
            setChats((prev) => prev.filter((c) => c && c.id).map((c) => (
              c.id === activeChat.id ? mergeChatPreservingUserMessages(recovered.chat, c) : c
            )));
            return true;
          };

          const { finish: finishReasoning, ...reasoningStreamHandlers } = createReasoningHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id),
            conversationId: activeChat.id,
          });
          const isUserStopped = () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id);
          const finalizePlaceholder = (opts: { error?: string | null; markEmpty?: boolean }) => {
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
              // Always accumulate in the background-streams store so
              // the user sees progress even if they navigated away.
              bg.appendChunk(activeChat.id, chunk);

              // User Stop still drops foreground tokens. Safari abort after a
              // completed Mini turn must still paint replayed content.
              if (pendingStopsRef.current.has(activeChat.id)) {
                return;
              }

              // Queue the chunk; the buffer flushes once per frame.
              fgBuffer.append(chunk);
            },
            async () => {
              // onClose: Jab stream khatam ho jaye
              terminalSucceeded = true;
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
              clearThisPendingTurn();
              bg.complete(activeChat.id);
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
              let recoveredOnClose = false;
              if (shouldPollPersistedTurnOnStreamClose({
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
                // Do NOT force setIsStreaming(false) — sibling chats may still
                // stream. markChatIdle in `finally` re-syncs aggregates.
                if (currentChatRef.current?.id === activeChat.id) {
                  setCurrentStreamId(null);
                }
                if (abortControllerRef.current === controller) {
                  abortControllerRef.current = null;
                }
                // Persist ID sync + cache update even for background chats.
                const syncIds = async (attempt = 1) => {
                  try {
                    const resp = await apiClient.getChat(activeChat.id);
                    const serverChat = resp.chat;
                    setCurrentChat(prev => {
                      if (!prev || prev.id !== activeChat.id) return prev;
                      return mergeChatPreservingUserMessages(serverChat, prev);
                    });
                    setChats((prev) =>
                      prev.filter((c) => c && c.id).map((c) =>
                        c.id === activeChat.id
                          ? mergeChatPreservingUserMessages(serverChat, c)
                          : c,
                      ),
                    );
                  } catch {
                    if (attempt < 3) {
                      setTimeout(() => syncIds(attempt + 1), 2000 * attempt);
                    }
                  }
                };
                setTimeout(() => syncIds(), 2000);
              }
            },
            (error) => {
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
                bg.cancel(activeChat.id);
              } else {
                bg.fail(activeChat.id, error?.message || 'stream failed');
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
              if (!userStopped) {
                if (failure.retryable && !(error as any)?.contentDelivered) {
                  scheduleTurnRetry(activeChat.id, turnIdempotencyKey, pendingOwnerId, {
                    retryAfterMs: failure.retryAfterMs,
                    minDelayMs: PENDING_REPLAY_MIN_DELAY_MS,
                    lastError: failure.kind,
                  });
                } else {
                  markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingOwnerId, failure.kind);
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
                          ...finalizeAssistantPlaceholder(msg, { error: quotaMessage }),
                          content: msg.content?.trim() ? msg.content : quotaMessage,
                        };
                      }
                      return msg;
                    });
                    return { ...prevChat, messages: newMessages };
                  });
                }

                setIsLoading(false);
                setIsStreaming(false);
                setCurrentStreamId(null);
                abortControllerRef.current = null;
                return;
              }

              // Only update UI if not manually stopped
              if (!controller.signal.aborted && !pendingStopsRef.current.has(activeChat.id)) {
                setIsLoading(false);
                setIsStreaming(false);
                setCurrentStreamId(null);
                abortControllerRef.current = null;

                if (error.name !== 'AbortError') {
                  finalizePlaceholder({ error: chatErrorText(error, 'Ocurrió un error al generar la respuesta.') });
                }
              }
            },
            controller.signal, // Pass the abort signal
            {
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
                const activityHandlers = createActivityHandlers({
                  setChat: setCurrentChat,
                  messageId: aiMessagePlaceholder.id,
                  isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id),
                });
                return {
                  ...activityHandlers,
                  onActivity: (text: string, event?: ActivityEvent) => {
                    touchTurnLease();
                    activityHandlers.onActivity(text, event);
                  },
                };
              })(),
              ...createAgentTraceHandlers({
                setChat: setCurrentChat,
                messageId: aiMessagePlaceholder.id,
                isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(activeChat.id),
                conversationId: activeChat.id,
              }),
              onReplace: (replacement) => {
                if (pendingStopsRef.current.has(activeChat.id)) {
                  return;
                }
                // Drop any queued tokens — the replacement is authoritative.
                fgBuffer.dispose();
                streamBuffersRef.current.delete(activeChat.id);
                setCurrentChat((prevChat) => {
                  if (!prevChat) return prevChat;
                  const newMessages = prevChat.messages.map((msg) => {
                    if (msg.id === aiMessagePlaceholder.id) {
                      return { ...msg, content: replacement };
                    }
                    return msg;
                  });
                  return { ...prevChat, messages: newMessages };
                });
                // The corrective replacement is the final answer — release the
                // composer immediately instead of waiting for [DONE]. Some
                // backends pause briefly between the replace frame and the
                // terminator (e.g. while persisting), and that gap was leaving
                // the stop button visible after the visible reply was rendered.
                setIsLoading(false);
                setIsStreaming(false);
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
            getChat: (id) => apiClient.getChat(id),
            chatId: activeChat.id,
            pending: {
              idempotencyKey: turnIdempotencyKey,
              turnKey: turnIdempotencyKey,
              streamId,
            },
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
            bg.complete(activeChat.id);
            if (currentChatRef.current?.id === activeChat.id) {
              setCurrentStreamId(null);
            }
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
        if (controller.signal.aborted || pendingStopsRef.current.has(activeChat.id)) {
          // Explicit Stop is terminal user intent, not a transport failure.
          // Remove the durable draft so online recovery cannot resurrect a
          // billable operation the user already cancelled.
          clearThisPendingTurn();
          terminalSucceeded = true;
          if (currentChatRef.current?.id === activeChat.id) {
            setCurrentStreamId(null);
          }
          return true;
        }
        if (shouldRecoverPersistedGenerate(error, { signal: controller.signal })) {
          const recovered = await pollPersistedAssistantTurn({
            getChat: (id) => apiClient.getChat(id),
            chatId: activeChat.id,
            pending: {
              idempotencyKey: turnIdempotencyKey,
              turnKey: turnIdempotencyKey,
              streamId,
            },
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
            bg.complete(activeChat.id);
            if (currentChatRef.current?.id === activeChat.id) {
              setCurrentStreamId(null);
            }
            return true;
          }
        }
        console.error("Failed to start AI stream:", error);

        // If the stream already completed successfully (onClose was called),
        // don't wipe the content the user can already see.
        if (!isStreamingRef.current && aiMessagePlaceholder) {
          const alreadyHasContent = (() => {
            let hasContent = false;
            setCurrentChat(prev => {
              if (!prev) return prev;
              const msg = prev.messages?.find((m: any) => m.id === aiMessagePlaceholder.id);
              hasContent = !!(msg?.content && typeof msg.content === 'string' && msg.content.trim().length > 10);
              return prev;
            });
            return hasContent;
          })();
          if (alreadyHasContent) {
            // Stream completed, this is a post-DONE socket error. Leave the content alone.
            setIsLoading(false);
            setIsStreaming(false);
            setCurrentStreamId(null);
            clearThisPendingTurn();
            terminalSucceeded = true;
            return true;
          }
        }

        // Only the user's own plan quota / credits opens the upgrade prompt.
        const errorMessage = error?.message || '';
        const errorData = (error as any)?.errorData;
        const failure = describeGenerateFailure(error);
        // A failure a replay cannot fix is never auto-replayed.
        if (!failure.retryable) {
          markTurnTerminal(activeChat.id, turnIdempotencyKey, pendingOwnerId, failure.kind);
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
                  ...finalizeAssistantPlaceholder(msg, { error: quotaMessage }),
                  content: msg.content?.trim() ? msg.content : quotaMessage,
                };
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          });
        } else {
          // Handle other errors normally — only if placeholder doesn't already have real content
          const failureText = chatErrorText(error, 'Ocurrió un error al generar la respuesta.');
          setCurrentChat((prevChat) => {
            if (!prevChat) return prevChat;
            const newMessages = prevChat.messages.map((msg) => {
              if (msg.id === aiMessagePlaceholder.id) {
                return finalizeAssistantPlaceholder(msg, { error: failureText });
              }
              return msg;
            });
            return { ...prevChat, messages: newMessages };
          });
        }

        // Aggregate streaming flags re-synced by markChatIdle — never force
        // global flags off while sibling chats may still run.
        if (currentChatRef.current?.id === activeChat.id) {
          setCurrentStreamId(null);
        }
      } finally {
        if (turnLeaseTimer) clearInterval(turnLeaseTimer);
        window.dispatchEvent(new CustomEvent(GITHUB_CONNECTION_TURN_SETTLED_EVENT, { detail: { userId: pendingOwnerId, chatId: activeChat.id } }));
        if (waitsForDefaultStreamTerminal) {
          releaseTurnLease(activeChat.id, turnIdempotencyKey, pendingOwnerId);
        }
        markChatIdle(activeChat.id, streamId);
        pendingStopsRef.current.delete(activeChat.id);
        // Mark the background stream as done for non-default intents
        // (the default branch already calls bg.complete in onClose).
        if (!streamFailed && terminalSucceeded) {
          bg.complete(activeChat.id);
        }
      }
      return terminalSucceeded;
    },
    // bg / pendingStop / selectChat / selectProvider are intentionally
    // omitted — they're either refs, secondary helpers, or recreated
    // per render. The hook is scoped to the user-facing inputs
    // (chat, auth, model, files) that matter for the send action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentChat, user, isAuthenticated, selectedModel, selectedEffort, selectProvider, availableModels, uploadedFiles, chatType, markChatStreaming, markChatIdle]
  );

  const retryPendingMessage = useCallback(async (msg: PendingMessage): Promise<PendingRetryResult> => {
    try {
      // Legacy drafts and non-default deliverables are intentionally manual:
      // their paid provider operations do not participate in /ai/generate's
      // idempotency contract, so an automatic replay could double-bill.
      if (msg.retryPolicy !== 'automatic' || !msg.requestEnvelope) return 'defer'
      if (!msg.ownerId || msg.ownerId !== currentUserIdRef.current) return 'defer'

      // If the original send is still streaming, the pending draft is not
      // actually stale yet. Retrying now would call addMessage() again,
      // creating a second ASSISTANT placeholder/stream for the same USER turn.
      if (activeStreamingChatIdsRef.current.has(msg.chatId)) return 'defer'

      // Another tab is streaming this turn (live lease), or this tab's
      // generate client already runs this key: never a second POST.
      const pendingTurnKey = msg.idempotencyKey || msg.turnKey || msg.id
      if (isTurnLeasedByAnotherTab(msg.chatId, pendingTurnKey, msg.ownerId)) return 'defer'
      if (apiClient.isGenerateTurnInFlight(pendingTurnKey)) return 'defer'

      let targetChat =
        currentChatRef.current?.id === msg.chatId
          ? currentChatRef.current
          : chatsRef.current.find((chat) => chat?.id === msg.chatId)

      if (!targetChat) {
        const response = await apiClient.getChat(msg.chatId)
        targetChat = response.chat
      }

      if (msg.ownerId !== currentUserIdRef.current) return 'defer'
      if (!targetChat) return 'failure'

      const messages: any[] = targetChat.messages || []
      const pendingTurn = findPendingTurnMatch(messages, msg)
      const alreadyEchoed = pendingTurn.userIndex !== -1

      // A completed retry is recognized by the persisted turn identity on
      // both USER and ASSISTANT rows (equal prompt text is irrelevant). Any
      // other ASSISTANT row after its USER row (a «Reintentar» regeneration)
      // also answered it; a later USER turn means the conversation moved on
      // and a replay would answer out of order. Never a second answer.
      const replayState = pendingTurnReplayState(messages, msg)
      if (replayState === 'answered') return 'success'
      if (replayState === 'superseded') {
        markTurnTerminal(msg.chatId, pendingTurnKey, msg.ownerId, 'superseded')
        return 'defer'
      }

      // The await above may have raced a «Reintentar», an edit or a newer
      // send: re-check that this turn is still ours to replay.
      if (activeStreamingChatIdsRef.current.has(msg.chatId)) return 'defer'
      const storedTurn = getPendingTurn(msg.chatId, pendingTurnKey, msg.ownerId)
      if (!storedTurn || storedTurn.terminalKind || storedTurn.retryPolicy !== 'automatic') return 'defer'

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
      return terminal === true ? 'success' : 'failure'
    } catch (error) {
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
    const retryWithLatestContext = (message: PendingMessage) => retryPendingMessageRef.current(message)
    const retryOptions = { ownerId: retryOwnerId }
    void retryAll(retryWithLatestContext, retryOptions)
    return subscribeOnlineRetry(retryWithLatestContext, retryOptions)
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
  }, []);

  const createNewChat = useCallback(async (
    type: 'text' | 'image' | 'video' | 'webdev' | 'gmail' | 'google_services' | 'spotify' | 'computer-use' | 'thesis' = 'text',
    initialContent?: string,
    initialFiles?: any[],
    options?: { codingWorkspace?: boolean; skipInitialProcessing?: boolean; isWordConnectorChat?: boolean; isExcelConnectorChat?: boolean; projectId?: string; initialIntent?: ChatIntent; model?: string; idempotencyKey?: string; pinnedAppIds?: string[]; imageModel?: string; imageProvider?: string; imageQuality?: string; webSearchMode?: 'dedicated'; skills?: string[]; onChatCreated?: (chatId: string) => void }
  ) => {
    const chatModel = options?.model || selectedModel;
    if (!user || !isAuthenticated || !chatModel) return;
    setChatType(type);
    try {
      const response = await apiClient.createChat({
        title: deriveSmartChatTitle(initialContent, initialFiles, "Nuevo chat"),
        model: chatModel,
        isWordConnectorChat: options?.isWordConnectorChat || false,
        isExcelConnectorChat: options?.isExcelConnectorChat || false,
        projectId: options?.projectId,
        idempotencyKey: options?.idempotencyKey,
      });
      const newChat = response.chat;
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
      newChat.messages = [];

      setChats((prev) => [newChat, ...prev]);
      try { localStorage.setItem('currentChatId', newChat.id) } catch { /* storage blocked/full */ }
      setCurrentChat(newChat);
      setUploadedFiles([]);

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
            default:
              await addMessage(initialContent, initialFiles, newChat, false, options?.initialIntent, { codingWorkspace: options?.codingWorkspace, idempotencyKey: options?.idempotencyKey, imageModel: options?.imageModel, imageProvider: options?.imageProvider, imageQuality: options?.imageQuality, webSearchMode: options?.webSearchMode, skills: options?.skills });
              break;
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
    async (chatId: string) => {
      const isChangingChat = currentChatRef.current?.id !== chatId;
      // Clear once at navigation start, never when an async refresh completes:
      // new attachments may already belong to the visible conversation's draft.
      if (isChangingChat) setUploadedFiles([]);
      latestSelectedChatIdRef.current = chatId
      const targetIsStreaming = activeStreamingChatIdsRef.current.has(chatId)
        || bg.get(chatId)?.status === "streaming"
      const cachedChat = chatsRef.current.find(chat => chat?.id === chatId)
      // Startup restore of the saved id (not a click): a dead id is cleared
      // silently instead of greeting the user with an error toast.
      let restoredFromStorage = false
      try { restoredFromStorage = !cachedChat && localStorage.getItem('currentChatId') === chatId } catch { /* private mode */ }
      if (cachedChat) {
        setCurrentChat(prev => {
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

      try {
        const response = await apiClient.getChat(chatId)
        const chat = response.chat
        setCurrentChat(prev => {
          if (latestSelectedChatIdRef.current !== chatId) return prev
          if (!prev || prev.id !== chatId) return mergeChatPreservingUserMessages(chat, prev)

          // Re-check this chat in case it started streaming while the
          // API call was in flight.
          if (activeStreamingChatIdsRef.current.has(chatId)) return prev;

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
        if (lastIsLonelyUser) {
          const pollBg = async (attempt = 1) => {
            if (currentChatRef.current?.id !== chatId) return
            if (activeStreamingChatIdsRef.current.has(chatId)) return
            try {
              const again = await apiClient.getChat(chatId)
              const server = again.chat
              const sMsgs = server?.messages || []
              const hasAssistantTail = sMsgs.some(
                (m: any, i: number) =>
                  i >= msgs.length - 1 &&
                  String(m?.role || "").toUpperCase() === "ASSISTANT" &&
                  typeof m?.content === "string" &&
                  m.content.trim().length > 0,
              )
              if (hasAssistantTail) {
                setCurrentChat((prev) => {
                  if (!prev || prev.id !== chatId) return prev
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
            if (attempt < 4) {
              setTimeout(() => { void pollBg(attempt + 1) }, 1500 * attempt)
            }
          }
          setTimeout(() => { void pollBg() }, 1200)
        }
      } catch (error) {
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
            action: { label: "Reintentar", onClick: () => { void selectChatRef.current(chatId) } },
          })
        }
      }
    },
    // bg is read to hydrate a mid-stream chat's partial answer on switch-back.
    // Safe to include: exported consumers call through selectChatRef, so the
    // callback identity churn does not cause extra renders.
    [applyChatModelSelection, bg],
  )

  const clearCurrentChat = useCallback(async () => {
    if (!currentChat || !isAuthenticated) return

    try {
      await apiClient.clearChat(currentChat.id)

      // Empty messages array — the chat surface re-renders the
      // empty-state hero (greeting + example prompt chips) instead of
      // a pre-seeded assistant turn the user never asked for. Matches
      // Claude.ai's "clear chat" UX where the canvas resets fully.
      const clearedChat = {
        ...currentChat,
        title: "Nuevo chat",
        messages: [],
        updatedAt: new Date().toISOString(),
      }

      setCurrentChat(clearedChat)
      setChats((prev) => prev.filter(chat => chat && chat.id).map((chat) =>
        chat.id === currentChat.id ? clearedChat : chat
      ))
      setUploadedFiles([]) // Clear uploaded files
    } catch (error) {
      console.error("Failed to clear chat:", error)
    }
  }, [currentChat, isAuthenticated])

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
  }, [isAuthenticated])

  const deleteChat = useCallback(
    async (chatId: string): Promise<boolean> => {
      if (!isAuthenticated) return false

      const wasCurrentChat = currentChatRef.current?.id === chatId
      discardActiveStreamForChat(chatId, { notifyBackend: true })

      try {
        await apiClient.deleteChat(chatId)
        setChats((prev) => prev.filter((chat) => chat.id !== chatId))
        setCurrentChat(prev => (prev?.id === chatId ? null : prev))
        if (wasCurrentChat) {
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
      }
    },
    [discardActiveStreamForChat, isAuthenticated],
  )


  const mediaDeliveryRefreshesRef = useRef(new Set<string>());

  const regenerateMessageImpl = async (messageId?: string) => {
    // Per-chat guard (NOT the global isLoading aggregate): regenerating in an
    // idle chat must work even while another chat streams in the background.
    if (!currentChat || activeStreamingChatIdsRef.current.has(currentChat.id)) return;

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

    setIsLoading(true);
    const streamId = safeUUID();
    const controller = new AbortController();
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
    setCurrentStreamId(streamId);
    setIsStreaming(true);
    setPendingStopSynced(false, currentChat.id);
    abortControllerRef.current = controller;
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
        bg.fail(currentChat.id, (error as any)?.message || 'delete failed');
      } else {
        bg.cancel(currentChat.id);
      }
      markChatIdle(currentChat.id, streamId);
      setIsLoading(false);
      setIsStreaming(false);
      setCurrentStreamId(null);
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
      return;
    }

    // STEP 2: Update UI state and start regeneration
    if (isRegenerationCancelled()) {
      bg.cancel(currentChat.id);
      markChatIdle(currentChat.id, streamId);
      setIsLoading(false);
      setIsStreaming(false);
      setCurrentStreamId(null);
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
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
      if (!prev) return null;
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
      throwIfRegenerationCancelled();
      await apiClient.generateAIStream(
        {
          provider: regenCatalogModel.provider,
          model: regenCatalogModel.name,
          reasoningEffort: selectedEffort,
          ...composerGenerateFlags(),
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
          bg.appendChunk(currentChat.id, chunk);
          // Check if we should stop processing chunks
          if (controller.signal.aborted || pendingStopsRef.current.has(currentChat.id)) {
            return;
          }
          regenBuffer.append(chunk);
        },
        async () => {
          // onClose: Stop loading only if not manually stopped
          regenBuffer.flush();
          regenBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          // Mark the background stream as done so the sidebar spinner
          // clears (GC'd ~12s later in background-streams-context).
          bg.complete(currentChat.id);
          if (!controller.signal.aborted && !pendingStopsRef.current.has(currentChat.id)) {
            devLog('Regeneration completed successfully');
            markChatIdle(currentChat.id, streamId);
            pendingStopsRef.current.delete(currentChat.id);
            setIsLoading(false);
            setIsStreaming(false);
            setCurrentStreamId(null);
            abortControllerRef.current = null;

            // Delayed ID sync — same pattern as addMessage onClose.
            // The backend may still be persisting the regenerated turn.
            const regenChatId = currentChat?.id;
            if (regenChatId) {
              const syncIds = async (attempt = 1) => {
                if (isStreamingRef.current) return;
                try {
                  const freshChat = await apiClient.getChat(regenChatId);
                  setCurrentChat(prev => {
                    if (!prev || prev.id !== regenChatId || isStreamingRef.current) return prev;
                    return mergeChatPreservingUserMessages(freshChat.chat, prev);
                  });
                  setChats(prevChats =>
                    prevChats.filter(chat => chat && chat.id).map(chat =>
                      chat.id === regenChatId ? mergeChatPreservingUserMessages(freshChat.chat, chat) : chat
                    )
                  );
                } catch {
                  if (attempt < 3) {
                    setTimeout(() => syncIds(attempt + 1), 2000 * attempt);
                  }
                }
              };
              setTimeout(() => syncIds(), 2000);
            }
          }
        },
        (error: any) => {
          // onError: Handle error only if not manually stopped
          regenBuffer.flush();
          regenBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          // Mirror the failure into BackgroundStreams so the sidebar
          // pill leaves the "streaming" state instead of spinning forever.
          if (isRegenerationCancelled()) {
            bg.cancel(currentChat.id);
          } else {
            bg.fail(currentChat.id, error?.message || 'stream failed');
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
                    return finalizeAssistantPlaceholder(msg, { error: failureText });
                  }
                  return msg;
                });
                return { ...prevChat, messages: errorMessages };
              });
            }

            setIsLoading(false);
            setIsStreaming(false);
            setCurrentStreamId(null);
            abortControllerRef.current = null;
          }
        },
        controller.signal, // Pass the abort signal
        {
          ...createReasoningHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(currentChat.id),
            conversationId: currentChat.id,
          }),
          ...createActivityHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(currentChat.id),
          }),
          ...createAgentTraceHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(currentChat.id),
            conversationId: currentChat.id,
          }),
          onReplace: (replacement) => {
            if (pendingStopsRef.current.has(currentChat.id)) {
              return;
            }
            regenBuffer.dispose();
            streamBuffersRef.current.delete(currentChat.id);
            setCurrentChat((prevChat) => {
              if (!prevChat) return prevChat;
              const updatedMessages = prevChat.messages.map((msg) => {
                if (msg.id === aiMessagePlaceholder.id) {
                  return { ...msg, content: replacement };
                }
                return msg;
              });
              return { ...prevChat, messages: updatedMessages };
            });
          },
        }
      );

    } catch (error) {
      const cancelled = isRegenerationCancelled() || (error as any)?.name === 'AbortError';
      if (!cancelled) console.error("Regeneration failed:", error);
      // Defensive: if generateAIStream throws before onError fires, the
      // buffer would otherwise stay alive and flush into a stale tree.
      streamBuffersRef.current.get(currentChat.id)?.dispose();
      streamBuffersRef.current.delete(currentChat.id);
      // Ensure the background stream leaves the "streaming" state even
      // when the failure bypasses the onError callback.
      if (cancelled) {
        bg.cancel(currentChat.id);
      } else {
        bg.fail(currentChat.id, (error as any)?.message || 'stream failed');
      }
      markChatIdle(currentChat.id, streamId);
      if (!cancelled) pendingStopsRef.current.delete(currentChat.id);
      setIsLoading(false);
      setIsStreaming(false);
      setCurrentStreamId(null);
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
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
    if (!currentChat || activeStreamingChatIdsRef.current.has(currentChat.id)) return;
    if (!isActiveCatalogSelection(selectedModel, availableModels)) {
      toast.error('No hay modelos activos. Activa uno desde Administración e inténtalo de nuevo.');
      return;
    }

    const messageIndex = currentChat.messages.findIndex(m => m.id === messageId);
    if (messageIndex === -1) return;

    const originalMessage = currentChat.messages[messageIndex];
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
    setCurrentChat(prev => prev ? { ...prev, messages: [...messagesUpToEdit, updatedUserMessage, aiMessagePlaceholder] } : null);
    setIsLoading(true);
    setIsStreaming(true);
    setPendingStopSynced(false, currentChat.id);
    const streamId = safeUUID();
    setCurrentStreamId(streamId);

    // Create new AbortController for edit and regeneration
    const controller = new AbortController();
    abortControllerRef.current = controller;

    // Register this chat as actively streaming so the UI lights up the
    // thinking placeholder (animated SVG) and the stop-chat button —
    // same path the normal send flow uses via markChatStreaming.
    markChatStreaming(currentChat.id, streamId, controller);
    bg.register(currentChat.id, currentChat.title || 'Chat', controller);
    setPendingStopSynced(false, currentChat.id);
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

      const parsedFiles = typeof updatedUserMessage.files === 'string'
        ? JSON.parse(updatedUserMessage.files)
        : updatedUserMessage.files;

      // Documento adjunto + verbo de edición → mismo camino del editor de
      // documentos que el envío normal. El stream genérico respondería con
      // el gate de aclaración ("¿qué formato quieres?") y la instrucción de
      // edición se perdería — exactamente el bug de "reenviar" reportado.
      const editFilesArr: any[] = Array.isArray(parsedFiles) ? parsedFiles : [];
      const editFileIds = collectMessageFileIds(parsedFiles);
      const editHasDocAttachment = editFilesArr.some((f: any) => {
        const name = String(f?.name || f?.originalName || f?.filename || '');
        const mime = String(f?.mimeType || f?.type || '');
        return /\.(docx?|xlsx?|pptx?|pdf|txt|md|csv)$/i.test(name)
          || /(wordprocessingml|spreadsheetml|presentationml|msword|ms-excel|ms-powerpoint|pdf|text\/)/i.test(mime);
      });
      const editVerbHay = `${newContent} ${newContent.replace(/([a-zA-Z])\1+/g, '$1')}`;
      const editLooksLikeDocEdit = /\b(agrega\w*|a[ñn]ad\w*|borr\w*|elimin\w*|quit\w*|reemplaz\w*|complet\w*|rellen\w*|llen\w*|edit\w*|modific\w*|corrig\w*|insert\w*|cambi\w*|actualiz\w*)\b/i.test(editVerbHay);
      if (editHasDocAttachment && editLooksLikeDocEdit && editFileIds.length) {
        let docFinalMsg: any = null;
        let docStage = 'Editando documento';
        let docPct = 0;
        let docActivity: ActivityStep[] = [];
        const renderDocProgress = () => {
          setCurrentChat((prev) => {
            if (isEditRegenerationCancelled()) return prev;
            if (!prev) return prev;
            const msgs = prev.messages.map((m: any) =>
              m.id === aiMessagePlaceholder.id
                ? { ...m, content: '', progressStage: docStage, progressPct: docPct, activityLog: docActivity }
                : m
            );
            return { ...prev, messages: msgs };
          });
        };
        throwIfEditRegenerationCancelled();
        renderDocProgress();
        try {
          await apiClient.generateDocStream(
            { prompt: newContent, chatId: currentChat.id, files: editFileIds },
            (ev: any) => {
              if (controller.signal.aborted) return;
              if (ev.type === 'stage') {
                docStage = ev.label || docStage;
                docPct = typeof ev.pct === 'number' ? ev.pct : docPct;
                if (ev.tool || ev.callId) docActivity = appendActivity(docActivity, ev);
                renderDocProgress();
              } else if (ev.type === 'final') {
                docFinalMsg = ev.assistantMessage || {
                  id: aiMessagePlaceholder.id,
                  role: 'ASSISTANT',
                  content: ev.content || 'Listo.',
                  files: ev.file ? [ev.file] : [],
                };
                if (docFinalMsg?.files?.[0] && ev.file?.dataUrl) {
                  docFinalMsg.files[0] = { ...docFinalMsg.files[0], dataUrl: ev.file.dataUrl };
                }
              } else if (ev.type === 'error') {
                docFinalMsg = ev.assistantMessage || {
                  id: aiMessagePlaceholder.id,
                  role: 'ASSISTANT',
                  content: `No pude editar el documento: ${ev.error || 'error desconocido'}.`,
                  files: [],
                };
              }
            },
            { signal: controller.signal },
          );
        } catch (err: any) {
          if (err?.name === 'AbortError' || isEditRegenerationCancelled()) throw err;
          docFinalMsg = docFinalMsg || {
            id: aiMessagePlaceholder.id,
            role: 'ASSISTANT',
            content: `No pude editar el documento: ${err?.message || 'error de red'}.`,
            files: [],
          };
        }
        throwIfEditRegenerationCancelled();
        if (docFinalMsg) {
          const deliveredDoc = docActivity.length
            ? { ...docFinalMsg, activityLog: finalizeActivity(docActivity), thinkingEndedAt: Date.now() }
            : docFinalMsg;
          setCurrentChat((prev) => {
            if (isEditRegenerationCancelled()) return prev;
            if (!prev) return prev;
            const msgs = prev.messages.map((m: any) =>
              m.id === aiMessagePlaceholder.id ? { ...deliveredDoc, id: deliveredDoc.id || aiMessagePlaceholder.id } : m
            );
            return { ...prev, messages: msgs };
          });
        }
        markChatIdle(currentChat.id, streamId);
        // Release the background-streams entry — the doc-edit branch is a
        // terminal exit that also registered a streaming entry at line ~2633.
        bg.complete(currentChat.id);
        setIsLoading(false);
        setIsStreaming(false);
        setCurrentStreamId(null);
        abortControllerRef.current = null;
        pendingStopsRef.current.delete(currentChat.id);
        return;
      }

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
      throwIfEditRegenerationCancelled();
      await apiClient.generateAIStream(
        {
          provider: editCatalogModel.provider,
          model: editCatalogModel.name,
          reasoningEffort: selectedEffort,
          ...composerGenerateFlags(),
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
          bg.appendChunk(currentChat.id, chunk);
          // Check if we should stop processing chunks
          if (controller.signal.aborted || pendingStopsRef.current.has(currentChat.id)) {
            return;
          }
          editBuffer.append(chunk);
        },
        async () => {
          // Only complete if not manually stopped
          editBuffer.flush();
          editBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          // Mark the background stream as done so the sidebar spinner
          // clears (GC'd ~12s later in background-streams-context).
          bg.complete(currentChat.id);
          if (!controller.signal.aborted && !pendingStopsRef.current.has(currentChat.id)) {
            markChatIdle(currentChat.id, streamId);
            pendingStopsRef.current.delete(currentChat.id);
            setIsLoading(false);
            setIsStreaming(false);
            setCurrentStreamId(null);
            abortControllerRef.current = null;

            // Delayed ID sync — same pattern as addMessage/regenerateMessage onClose.
            const editChatId = currentChat.id;
            const syncIds = async (attempt = 1) => {
              if (isStreamingRef.current) return;
              try {
                const freshChat = await apiClient.getChat(editChatId);
                setCurrentChat(prev => {
                  if (!prev || prev.id !== editChatId || isStreamingRef.current) return prev;
                  return mergeChatPreservingUserMessages(freshChat.chat, prev);
                });
                setChats(prevChats =>
                  prevChats.filter(chat => chat && chat.id).map(chat =>
                    chat.id === editChatId ? mergeChatPreservingUserMessages(freshChat.chat, chat) : chat
                  )
                );
              } catch {
                if (attempt < 3) {
                  setTimeout(() => syncIds(attempt + 1), 2000 * attempt);
                }
              }
            };
            setTimeout(() => syncIds(), 2000);
          }
        },
        (error: any) => {
          // Only handle error if not manually stopped
          editBuffer.flush();
          editBuffer.dispose();
          streamBuffersRef.current.delete(currentChat.id);
          // Mirror the failure into BackgroundStreams so the sidebar
          // pill leaves the "streaming" state instead of spinning forever.
          if (isEditRegenerationCancelled()) {
            bg.cancel(currentChat.id);
          } else {
            bg.fail(currentChat.id, error?.message || 'stream failed');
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
                    return finalizeAssistantPlaceholder(msg, { error: failureText });
                  }
                  return msg;
                });
                return { ...prevChat, messages: errorMessages };
              });
            }

            markChatIdle(currentChat.id, streamId);
            setIsLoading(false);
            setIsStreaming(false);
            setCurrentStreamId(null);
            abortControllerRef.current = null;
            pendingStopsRef.current.delete(currentChat.id);
          }
        },
        controller.signal, // Pass the abort signal
        {
          ...createReasoningHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(currentChat.id),
            conversationId: currentChat.id,
          }),
          ...createActivityHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(currentChat.id),
          }),
          ...createAgentTraceHandlers({
            setChat: setCurrentChat,
            messageId: aiMessagePlaceholder.id,
            isCancelled: () => controller.signal.aborted || pendingStopsRef.current.has(currentChat.id),
            conversationId: currentChat.id,
          }),
          onReplace: (replacement) => {
            if (pendingStopsRef.current.has(currentChat.id)) {
              return;
            }
            editBuffer.dispose();
            streamBuffersRef.current.delete(currentChat.id);
            setCurrentChat((prevChat) => {
              if (!prevChat) return prevChat;
              const updatedMessages = prevChat.messages.map((msg) => {
                if (msg.id === aiMessagePlaceholder.id) {
                  return { ...msg, content: replacement };
                }
                return msg;
              });
              return { ...prevChat, messages: updatedMessages };
            });
          },
        }
      );
    } catch (error) {
      const cancelled = isEditRegenerationCancelled() || (error as any)?.name === 'AbortError';
      if (!cancelled) console.error("Failed to edit and regenerate:", error);
      streamBuffersRef.current.get(currentChat.id)?.dispose();
      streamBuffersRef.current.delete(currentChat.id);
      // Ensure the background stream leaves the "streaming" state even
      // when the failure bypasses the onError callback.
      if (cancelled) {
        bg.cancel(currentChat.id);
      } else {
        bg.fail(currentChat.id, (error as any)?.message || 'stream failed');
      }
      markChatIdle(currentChat.id, streamId);
      if (!cancelled) pendingStopsRef.current.delete(currentChat.id);
      setIsLoading(false);
      setIsStreaming(false);
      setCurrentStreamId(null);
      if (abortControllerRef.current === controller) abortControllerRef.current = null;
      if (!cancelled) {
        // Revert UI state only for a real failure. Stop already rendered a
        // terminal marker and must not be overwritten by this late catch.
        setCurrentChat(prev => prev ? { ...prev, messages: currentChat.messages } : null);
        toast.error("No se pudo regenerar la respuesta.");
      }
    }
    // pendingStop is a boolean state read inside the regen loop; the
    // latest closure is captured at call time, so listing it would
    // re-create the callback on every keystroke that flips the flag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChat, user, isLoading, selectProvider, selectedModel, availableModels, selectChat, setCurrentChat, setIsLoading, setIsStreaming, setCurrentStreamId, markChatStreaming, markChatIdle]);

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
      setIsLoading(false);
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

    setIsLoading(true);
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
      setIsLoading(false);
      setUploadedFiles([]); // Clear uploaded files after processing
    }
    // Auth transport intentionally omitted — apiClient reads the latest
    // bearer state or browser cookie at call time, so transport changes do
    // not need to recreate this callback.
  }, [currentChat, user, selectedModel, availableModels, selectProvider, uploadedFiles, selectChat, pollVideoStatus]);

  const addThesisMessage = useCallback(async (topics: string[], chat?: any) => {
    const activeChat = chat || currentChat;
    if (!activeChat || !user || !isAuthenticated) return;

    setIsLoading(true);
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
      setIsLoading(false);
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
  }, [pollingRegistry]);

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
  }, [])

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
  const stableSelectChat = useCallback((chatId: string) => selectChatRef.current(chatId), [])
  const stableDeleteChat = useCallback((chatId: string) => deleteChatRef.current(chatId), [])
  const stableRenameChat = useCallback((chatId: string, title: string) => renameChatRef.current(chatId, title), [])
  const stableLoadMoreChats = useCallback(() => loadMoreChatsRef.current(), [])
  const stableResetChats = useCallback(() => resetChatsRef.current(), [])

  const chatListValue = useMemo<ChatListContextType>(() => ({
    chats,
    pagination,
    hasMoreChats,
    isLoadingMore,
    isLoadingChats: isLoadingChatList,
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
    chats, pagination, hasMoreChats, isLoadingMore, isLoadingChatList,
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
  }), [
    selectedModel, setSelectedModel, selectedEffort, setSelectedEffort, selectProvider, setSelectedProivder,
    availableModels, refreshModels, uploadedFiles, setUploadedFiles,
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
  /** Only the id/title summary of the active chat — full object lives
   *  in CurrentChatContext so token streams don't re-render the sidebar. */
  currentChatId: string | null
  currentChatTitle: string | null
  setCurrentChat: React.Dispatch<React.SetStateAction<Chat | null>>
  selectChat: (chatId: string) => void
  deleteChat: (chatId: string) => Promise<boolean> | boolean
  renameChat: (chatId: string, title: string) => Promise<boolean>
  createNewChat: ChatContextType["createNewChat"]
  loadMoreChats: () => Promise<void>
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
