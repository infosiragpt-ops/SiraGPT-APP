"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { apiClient, type DocumentEditStreamEvent, type PendingDocumentEditSnapshot } from "./api"
import type { useChat } from "./chat-context-integrated"
import { snapshotComposerFilesForMessage } from "./chat/composer-files"
import { collectDocumentEditReferences } from "./document-sandbox-client"
import { readComposerPermission } from "./chat/composer-session"
import { safeUUID } from "./safe-uuid"
import { DOCUMENT_EDIT_STOPPED } from "./document-editor-progress"
import {
  appendActivity,
  finalizeActivity,
  hydrateLiveActivityTrace,
  type ActivityStep,
} from "./chat/activity-log"
import {
  elapsedDocumentEditMs,
  readDocumentEditDurations,
  recordDocumentEditDuration,
  type DocumentEditOperationClass,
} from "./document-editor-timing"

type Context = ReturnType<typeof useChat>
type Chat = NonNullable<Context["currentChat"]>

export interface DocumentEditUiMeta {
  startedAt: number | null
  budgetMs?: number | null
  stopping?: boolean
  recovered?: boolean
  omitted?: number
  operationClass?: DocumentEditOperationClass
  samplesMs?: number[]
  code?: string | null
  preservedOriginal?: boolean
}

export interface DocumentEditStartOptions {
  followLatest?: boolean
  attachmentIds?: string[]
  userFiles?: readonly unknown[]
  fromQueue?: boolean
}

interface Options {
  currentChat: Context["currentChat"]
  userId: string | null
  selectedModel: string
  selectProvider: string
  setCurrentChat: Context["setCurrentChat"]
  selectChat: Context["selectChat"]
  markBusy: (chatId: string, controller?: AbortController) => void
  markIdle: (chatId: string, controller?: AbortController) => void
  notify: (message: string) => void
  onDocumentDelivered?: (chatId: string, files: unknown[]) => void
  onRecoveryCompleted?: (chatId: string) => void
  recoveryPollMs?: number
}

interface Run {
  chatId: string
  streamId: string
  controller: AbortController
  assistantMessageId: string
  recovered?: boolean
}

interface RecoveryOptions {
  forceRestart?: boolean
  afterDisconnect?: boolean
  serverConfirmedStarted?: boolean
  streamId?: string
  assistantMessageId?: string
  idempotencyKey?: string
  disconnectMessage?: string
}

const DEFAULT_RECOVERY_POLL_MS = 2000
const MAX_RECOVERY_FAILURES = 8
const MODEL_TOOLS = new Set(["request_edit", "doc_outline", "doc_read", "doc_find", "web_search", "web_fetch"])
const TRANSPORT_ERROR_CODES = new Set(["NETWORK_ERROR", "ECONNRESET", "ECONNABORTED", "UND_ERR_SOCKET", "ETIMEDOUT"])

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason || new DOMException("Aborted", "AbortError"))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException("Aborted", "AbortError"))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

function errorCodeOf(error: unknown): string {
  if (!error || typeof error !== "object") return ""
  const rec = error as Record<string, unknown>
  const nested = rec.errorData && typeof rec.errorData === "object" ? (rec.errorData as Record<string, unknown>) : null
  const raw = rec.code || nested?.code || nested?.error || ""
  return typeof raw === "string" ? raw.trim() : ""
}

function errorStatusOf(error: unknown): number | null {
  if (!error || typeof error !== "object") return null
  const rec = error as Record<string, unknown>
  const raw = Number(rec.status ?? rec.statusCode)
  return Number.isFinite(raw) && raw > 0 ? raw : null
}

function isTransportDisconnectError(error: unknown): boolean {
  const status = errorStatusOf(error)
  const code = errorCodeOf(error)
  if (status !== null && status >= 400 && status < 500) return false
  if (status !== null && status >= 500 && code) return false
  if (error instanceof TypeError && status === null) return true
  if (code && TRANSPORT_ERROR_CODES.has(code.toUpperCase())) return true
  if ((status === 502 || status === 504) && !code) return true
  return false
}

function parseJsonMeta(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null
  if (typeof raw === "object") return raw as Record<string, unknown>
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  return null
}

function chatMessagesContainTurn(
  messages: unknown,
  idempotencyKey?: string,
  streamId?: string | null,
): boolean {
  if (!Array.isArray(messages) || (!idempotencyKey && !streamId)) return false
  for (const item of messages) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const meta = parseJsonMeta(rec.metadata)
    const agentMeta = parseJsonMeta(rec.agentMetadata)
    if (idempotencyKey && meta?.idempotencyKey === idempotencyKey) return true
    if (streamId && (meta?.streamId === streamId || agentMeta?.streamId === streamId)) return true
  }
  return false
}

function classifyOperationClass(steps: readonly ActivityStep[]): DocumentEditOperationClass {
  return steps.some((step) => step.tool && MODEL_TOOLS.has(step.tool)) ? "model_word" : "local_word"
}

function buildRecoveredActivity(snapshot: PendingDocumentEditSnapshot): {
  steps: ActivityStep[]
  omitted: number
} {
  const hydrated = hydrateLiveActivityTrace(snapshot.trace)
  if (hydrated.steps.length > 0) {
    return { steps: hydrated.steps, omitted: hydrated.omitted }
  }
  const label = snapshot.stopping ? "Deteniendo edición del documento" : "Recuperando edición en curso"
  return {
    steps: appendActivity([], { label, tool: "document_edit" }, snapshot.startedAt || Date.now()),
    omitted: hydrated.omitted,
  }
}

/**
 * /agentes document editor: the picked model (or deterministic Word engine)
 * edits the attached / open / latest document on the server; this hook connects
 * real SSE `stage` frames, durable `/pending-stream` recovery (`documentEdit`),
 * per-chat busy ownership, Stop cancellation with `scope: 'document'`, and
 * grounded timing without inventing progress.
 */
export function useDocumentEditorChat(options: Options) {
  const { userId } = options
  const latest = useRef(options)
  latest.current = options
  const runs = useRef(new Map<string, Run>())
  const recoveryControllers = useRef(new Map<string, AbortController>())
  const recoveryWakeNonce = useRef(0)
  const [settledRecoveryChatKey, setSettledRecoveryChatKey] = useState<string>("")
  const markRecoveryChecked = useCallback((uid: string | null | undefined, cid: string | null | undefined) => {
    if (!uid || !cid || cid.startsWith("temp-chat-")) return
    const key = `${uid}:${cid}`
    setSettledRecoveryChatKey((prev) => (prev === key ? prev : key))
  }, [])

  const updateMessage = useCallback((chatId: string, messageId: string, patch: Record<string, unknown>) => {
    latest.current.setCurrentChat((chat) => (
      chat?.id === chatId
        ? { ...chat, messages: chat.messages.map((message) => (message.id === messageId ? { ...message, ...patch } : message)) }
        : chat
    ))
  }, [])

  const upsertRecoveredMessage = useCallback((
    chatId: string,
    snapshot: PendingDocumentEditSnapshot,
    extraMeta: Partial<DocumentEditUiMeta> = {},
    fallbackAssistantId?: string | null,
  ) => {
    const { steps, omitted } = buildRecoveredActivity(snapshot)
    const opClass = classifyOperationClass(steps)
    const samplesMs = readDocumentEditDurations(latest.current.userId, opClass)
    const meta: DocumentEditUiMeta = {
      startedAt: Number.isFinite(snapshot.startedAt) ? snapshot.startedAt : Date.now() - Math.max(0, snapshot.elapsedMs || 0),
      budgetMs: snapshot.budgetMs,
      stopping: snapshot.stopping,
      recovered: true,
      omitted,
      operationClass: opClass,
      samplesMs,
      ...extraMeta,
    }
    latest.current.setCurrentChat((chat) => {
      if (!chat || chat.id !== chatId) return chat
      const messages = [...(chat.messages || [])]
      const targetId = snapshot.assistantMessageId || fallbackAssistantId || `msg-ai-doc-rec-${snapshot.streamId}`
      const existingIdx = messages.findIndex((m) => (
        m.id === targetId
        || (fallbackAssistantId && m.id === fallbackAssistantId)
        || (m.role === "ASSISTANT" && (m as any).documentEditStreamId === snapshot.streamId)
      ))
      if (existingIdx >= 0) {
        const prev = messages[existingIdx]
        messages[existingIdx] = {
          ...prev,
          content: "",
          activityLog: steps,
          activityRail: true,
          documentEditStreamId: snapshot.streamId,
          documentEditMeta: meta,
        } as any
      } else {
        messages.push({
          id: targetId,
          chatId,
          role: "ASSISTANT" as const,
          content: "",
          activityLog: steps,
          activityRail: true,
          documentEditStreamId: snapshot.streamId,
          documentEditMeta: meta,
          timestamp: new Date(meta.startedAt || Date.now()).toISOString(),
        } as any)
      }
      return { ...chat, messages }
    })
  }, [])

  const runRecoveryForChat = useCallback((chatId: string, forceOrOptions: boolean | RecoveryOptions = false): boolean => {
    const opts: RecoveryOptions = typeof forceOrOptions === "boolean"
      ? { forceRestart: forceOrOptions }
      : forceOrOptions
    const forceRestart = Boolean(opts.forceRestart)
    const afterDisconnect = Boolean(opts.afterDisconnect)
    const serverConfirmedStarted = Boolean(opts.serverConfirmedStarted)

    if (!chatId || chatId.startsWith("temp-chat-")) return false
    if (typeof apiClient.getChatPendingStream !== "function") {
      markRecoveryChecked(latest.current.userId, chatId)
      return false
    }
    if (!afterDisconnect && runs.current.has(chatId) && !runs.current.get(chatId)?.recovered) {
      markRecoveryChecked(latest.current.userId, chatId)
      return false
    }
    if (recoveryControllers.current.has(chatId)) {
      if (!forceRestart) return false
      recoveryControllers.current.get(chatId)?.abort()
      recoveryControllers.current.delete(chatId)
    }

    const controller = new AbortController()
    const { signal } = controller
    recoveryControllers.current.set(chatId, controller)
    const ownerAtStart = latest.current.userId
    const pollMs = Math.max(50, latest.current.recoveryPollMs ?? DEFAULT_RECOVERY_POLL_MS)

    // After a client transport disconnect, transfer busy ownership atomically
    // before the caller's `finally` runs so there is zero idle window where
    // queued sends or double-launches could race against the server edit.
    let busyClaimed = false
    if (afterDisconnect) {
      const recoveredRun: Run = {
        chatId,
        streamId: opts.streamId || "",
        controller,
        assistantMessageId: opts.assistantMessageId || "",
        recovered: true,
      }
      runs.current.set(chatId, recoveredRun)
      latest.current.markBusy(chatId, controller)
      busyClaimed = true
      if (opts.assistantMessageId) {
        latest.current.setCurrentChat((chat) => {
          if (!chat || chat.id !== chatId) return chat
          return {
            ...chat,
            messages: (chat.messages || []).map((message) => {
              if (message.id !== opts.assistantMessageId) return message
              const prevMeta = ((message as any).documentEditMeta || {}) as Partial<DocumentEditUiMeta>
              return {
                ...message,
                content: "",
                documentEditStreamId: opts.streamId || (message as any).documentEditStreamId,
                documentEditMeta: {
                  ...prevMeta,
                  startedAt: prevMeta.startedAt ?? Date.now(),
                  stopping: false,
                  recovered: true,
                } satisfies DocumentEditUiMeta,
              }
            }),
          }
        })
      }
    }

    const releaseRecoveredOwnership = () => {
      const currentRun = runs.current.get(chatId)
      if (currentRun?.recovered && currentRun.controller === controller) {
        runs.current.delete(chatId)
        latest.current.markIdle(chatId, controller)
      }
    }

    void (async () => {
      let sawActive = false
      let failedPolls = 0
      let trackedStreamId: string | null = opts.streamId || null
      let lastAssistantId: string | null = opts.assistantMessageId || null

      try {
        while (!signal.aborted) {
          if (latest.current.userId !== ownerAtStart) return
          const activeRun = runs.current.get(chatId)
          if (activeRun && !activeRun.recovered) return

          let envelope: Awaited<ReturnType<typeof apiClient.getChatPendingStream>> | null = null
          try {
            envelope = await apiClient.getChatPendingStream(chatId)
            failedPolls = 0
          } catch (error: any) {
            if (signal.aborted || error?.name === "AbortError") return
            failedPolls += 1
            if (!sawActive && !afterDisconnect) return
            if (failedPolls >= MAX_RECOVERY_FAILURES) {
              const recoveryMsg = "No se pudo comprobar el estado de la edición. El servidor no la canceló; recarga para consultar el resultado."
              if (lastAssistantId) {
                updateMessage(chatId, lastAssistantId, {
                  content: recoveryMsg,
                  documentEditMeta: { startedAt: null, recovered: true, stopping: false, preservedOriginal: true },
                })
              }
              latest.current.notify(recoveryMsg)
              return
            }
            await waitWithAbort(Math.min(5000, pollMs * failedPolls), signal)
            continue
          }

          if (signal.aborted || latest.current.userId !== ownerAtStart) return
          const active = envelope?.ok ? envelope.documentEdit ?? null : null

          if (active && active.streamId) {
            sawActive = true
            trackedStreamId = active.streamId
            lastAssistantId = active.assistantMessageId || opts.assistantMessageId || `msg-ai-doc-rec-${active.streamId}`
            const existingRun = runs.current.get(chatId)
            if (!existingRun || existingRun.recovered) {
              const recoveredRun: Run = {
                chatId,
                streamId: active.streamId,
                controller,
                assistantMessageId: lastAssistantId,
                recovered: true,
              }
              runs.current.set(chatId, recoveredRun)
              if (!busyClaimed) {
                latest.current.markBusy(chatId, controller)
                busyClaimed = true
              }
            }
            upsertRecoveredMessage(chatId, active, {}, opts.assistantMessageId || null)
            markRecoveryChecked(ownerAtStart, chatId)
            await waitWithAbort(pollMs, signal)
            continue
          }

          markRecoveryChecked(ownerAtStart, chatId)
          if (sawActive || (afterDisconnect && serverConfirmedStarted)) {
            // The server finished and persisted the definitive turn (including
            // the race where it finished right before our first recovery poll).
            if (latest.current.currentChat?.id === chatId) {
              await latest.current.selectChat(chatId)
            }
            releaseRecoveredOwnership()
            if (latest.current.currentChat?.id === chatId) {
              latest.current.onRecoveryCompleted?.(chatId)
            }
            return
          }

          if (afterDisconnect && !serverConfirmedStarted) {
            // Pre-`start` transport drop: check read-only whether the server
            // already admitted & persisted this turn before our first poll.
            let persistedOnServer = false
            if (typeof apiClient.getChat === "function") {
              try {
                const snap = await apiClient.getChat(chatId)
                persistedOnServer = chatMessagesContainTurn(snap?.chat?.messages, opts.idempotencyKey, trackedStreamId)
              } catch {
                persistedOnServer = false
              }
            }
            if (signal.aborted || latest.current.userId !== ownerAtStart) return
            if (persistedOnServer) {
              if (latest.current.currentChat?.id === chatId) {
                await latest.current.selectChat(chatId)
              }
              releaseRecoveredOwnership()
              if (latest.current.currentChat?.id === chatId) {
                latest.current.onRecoveryCompleted?.(chatId)
              }
            } else {
              releaseRecoveredOwnership()
              const fallbackMsg = opts.disconnectMessage || "Se perdió la conexión antes de iniciar la edición del documento."
              if (lastAssistantId) {
                updateMessage(chatId, lastAssistantId, {
                  content: fallbackMsg,
                  documentEditMeta: { startedAt: null, recovered: false, stopping: false, preservedOriginal: true },
                })
              }
              latest.current.notify(fallbackMsg)
            }
            return
          }

          return
        }
      } catch (error: any) {
        if (error?.name !== "AbortError") {
          // Recovery never throws unhandled rejections into React.
        }
      } finally {
        if (!signal.aborted && latest.current.userId === ownerAtStart) {
          markRecoveryChecked(ownerAtStart, chatId)
        }
        if (recoveryControllers.current.get(chatId) === controller) {
          recoveryControllers.current.delete(chatId)
        }
        releaseRecoveredOwnership()
      }
    })()

    return true
  }, [markRecoveryChecked, updateMessage, upsertRecoveredMessage])

  const start = useCallback(async (
    prompt: string,
    attachments: readonly unknown[],
    idempotencyKey: string,
    signal?: AbortSignal,
    onChatReady?: (chatId: string) => void,
    editOptions?: DocumentEditStartOptions,
  ): Promise<boolean> => {
    const context = latest.current
    const fileIds = collectDocumentEditReferences(attachments)
    let chat: Chat | null = context.currentChat
    if (chat && runs.current.has(chat.id)) {
      throw new Error("Ya hay una edición de documento en curso en esta conversación.")
    }
    if (!chat || chat.id.startsWith("temp-chat-")) {
      const response = await apiClient.createChat({ title: prompt.slice(0, 30), model: context.selectedModel })
      chat = response.chat as Chat
      if (!chat?.id) throw new Error("No se pudo crear la conversación para editar el documento.")
      signal?.throwIfAborted()
      onChatReady?.(chat.id)
      await context.selectChat(chat.id)
    }
    signal?.throwIfAborted()
    const chatId = chat.id
    // Cancel any passive recovery poll before claiming local stream ownership.
    if (recoveryControllers.current.has(chatId)) {
      recoveryControllers.current.get(chatId)?.abort()
      recoveryControllers.current.delete(chatId)
    }
    markRecoveryChecked(latest.current.userId, chatId)

    const turnId = safeUUID()
    const visibleUserFiles = editOptions?.userFiles !== undefined
      ? snapshotComposerFilesForMessage([...editOptions.userFiles])
      : snapshotComposerFilesForMessage([...attachments])
    const localStartedAt = Date.now()
    let startedAt = localStartedAt
    let budgetMs: number | null = null
    let operationClass: DocumentEditOperationClass = "model_word"
    let currentUserMessageId = `msg-user-doc-${turnId}`
    const assistantMessageId = `msg-ai-doc-${turnId}`
    const run: Run = { chatId, streamId: safeUUID(), controller: new AbortController(), assistantMessageId }
    const userMessage = {
      id: currentUserMessageId,
      chatId,
      role: "USER" as const,
      content: prompt,
      timestamp: new Date(localStartedAt).toISOString(),
      files: visibleUserFiles,
      metadata: JSON.stringify({ idempotencyKey }),
    }
    // One timeline for the whole turn: real server stage frames (stage v2 —
    // one row per tool call, measured duration, thumbnails) replace the initial
    // connection row; we never invent steps or synthetic percentages.
    let activity: ActivityStep[] = appendActivity([], { label: "Preparando la edición", tool: "document_edit" }, localStartedAt)
    const initialSamples = readDocumentEditDurations(latest.current.userId, operationClass)
    const assistantMessage = {
      id: assistantMessageId,
      chatId,
      role: "ASSISTANT" as const,
      content: "",
      activityLog: activity,
      activityRail: true,
      documentEditStreamId: run.streamId,
      documentEditMeta: {
        startedAt,
        budgetMs,
        stopping: false,
        recovered: false,
        operationClass,
        samplesMs: initialSamples,
      } satisfies DocumentEditUiMeta,
      timestamp: new Date(localStartedAt).toISOString(),
    }
    latest.current.setCurrentChat((current) => (
      current?.id === chatId
        ? { ...current, messages: [...(current.messages || []), userMessage, assistantMessage] }
        : current
    ))

    runs.current.set(chatId, run)
    latest.current.markBusy(chatId, run.controller)
    let started = false
    let finished = false
    let persisted = false
    let handedOffToRecovery = false

    const settle = (
      content: string,
      files?: unknown[],
      options: { failed?: boolean; cancelled?: boolean; code?: string | null; preservedOriginal?: boolean } = {},
    ) => {
      finished = true
      const failed = Boolean(options.failed)
      const cancelled = Boolean(options.cancelled)
      activity = failed
        ? activity.map((step) => (step.status === "active" ? { ...step, status: "error" as const } : step))
        : cancelled
          ? activity.map((step) => (step.status === "active" ? { ...step, status: "cancelled" as const } : step))
          : finalizeActivity(activity)
      updateMessage(chatId, assistantMessageId, {
        content,
        activityLog: activity,
        documentEditMeta: {
          startedAt,
          budgetMs,
          stopping: false,
          recovered: false,
          operationClass,
          code: options.code ?? null,
          preservedOriginal: options.preservedOriginal ?? !files?.length,
        } satisfies DocumentEditUiMeta,
        ...(files && files.length ? { files } : {}),
      })
    }

    try {
      const requestPayload = {
        prompt,
        chatId,
        fileIds,
        model: context.selectedModel,
        provider: context.selectProvider,
        streamId: run.streamId,
        idempotencyKey,
        permission: readComposerPermission(),
        ...(editOptions?.followLatest !== undefined ? { followLatest: editOptions.followLatest } : {}),
        ...(editOptions?.attachmentIds !== undefined ? { attachmentIds: editOptions.attachmentIds } : {}),
      }
      await apiClient.editDocumentStream(requestPayload, (event: DocumentEditStreamEvent) => {
        if (event.type === "start") {
          started = true
          if (typeof event.startedAt === "number" && Number.isFinite(event.startedAt)) startedAt = event.startedAt
          if (typeof event.budgetMs === "number" && Number.isFinite(event.budgetMs)) budgetMs = event.budgetMs
          if (typeof event.userMessageId === "string" && event.userMessageId.trim()) {
            const nextUserId = event.userMessageId.trim()
            if (nextUserId !== currentUserMessageId) {
              const previousId = currentUserMessageId
              currentUserMessageId = nextUserId
              latest.current.setCurrentChat((current) => (
                current?.id === chatId
                  ? {
                      ...current,
                      messages: current.messages.map((m) => (m.id === previousId ? { ...m, id: nextUserId } : m)),
                    }
                  : current
              ))
            }
          }
          updateMessage(chatId, assistantMessageId, {
            documentEditStreamId: event.streamId || run.streamId,
            documentEditMeta: {
              startedAt,
              budgetMs,
              stopping: false,
              recovered: false,
              operationClass,
              samplesMs: readDocumentEditDurations(latest.current.userId, operationClass),
            } satisfies DocumentEditUiMeta,
          })
          return
        }
        if (event.type === "stage") {
          activity = appendActivity(activity, event)
          operationClass = classifyOperationClass(activity)
          updateMessage(chatId, assistantMessageId, {
            activityLog: activity,
            documentEditMeta: {
              startedAt,
              budgetMs,
              stopping: run.controller.signal.aborted,
              recovered: false,
              operationClass,
              samplesMs: readDocumentEditDurations(latest.current.userId, operationClass),
            } satisfies DocumentEditUiMeta,
          })
          return
        }
        if (event.type === "done") {
          persisted = Boolean(event.assistantMessageId)
          const cancelled = event.code === "CANCELLED"
          // «Ya estaba así» (NO_CHANGES_NEEDED) is an answer, not a failure.
          const failed = !event.ok && !cancelled && event.code !== "NO_CHANGES_NEEDED"
          if (event.ok) {
            const elapsed = elapsedDocumentEditMs(startedAt, Date.now())
            if (elapsed !== null) {
              recordDocumentEditDuration(latest.current.userId, operationClass, elapsed)
            }
          }
          settle(event.content, event.files, {
            failed,
            cancelled,
            code: event.code ?? null,
            preservedOriginal: !event.ok || !(event.files && event.files.length),
          })
          if (event.ok && Array.isArray(event.files) && event.files.length > 0) {
            latest.current.onDocumentDelivered?.(chatId, event.files)
          }
          if (failed) latest.current.notify(event.content)
        }
      }, run.controller.signal)
      if (!finished) throw new Error("Se perdió la conexión con la edición. Abre de nuevo la conversación para ver el resultado.")
    } catch (error) {
      const code = errorCodeOf(error)
      if (run.controller.signal.aborted) {
        if (!finished) settle(DOCUMENT_EDIT_STOPPED, undefined, { cancelled: true, code: "CANCELLED", preservedOriginal: true })
      } else if (!started) {
        const message = error instanceof Error && error.message ? error.message : "No se pudo iniciar la edición del documento."
        if (isTransportDisconnectError(error) && typeof apiClient.getChatPendingStream === "function") {
          // Pre-`start` network drop: the server may already have admitted the
          // POST. Switch straight to read-only recovery without a 2nd POST.
          handedOffToRecovery = runRecoveryForChat(chatId, {
            forceRestart: true,
            afterDisconnect: true,
            serverConfirmedStarted: false,
            streamId: run.streamId,
            assistantMessageId,
            idempotencyKey,
            disconnectMessage: message,
          })
          if (!handedOffToRecovery) {
            settle(message, undefined, { failed: true, code: code || null, preservedOriginal: true })
            throw error
          }
        } else if (code === "DOCUMENT_EDIT_BUSY" && editOptions?.fromQueue) {
          // A queued send collided with an already-running server edit (e.g.
          // across tabs). Drop the premature optimistic bubbles, attach to the
          // live server trace, and let the caller keep the queued turn deferred
          // (unpaused) until the active edit finishes.
          latest.current.setCurrentChat((current) => (
            current?.id === chatId
              ? {
                  ...current,
                  messages: current.messages.filter(
                    (m) => m.id !== currentUserMessageId && m.id !== assistantMessageId,
                  ),
                }
              : current
          ))
          setSettledRecoveryChatKey("")
          recoveryWakeNonce.current += 1
          queueMicrotask(() => runRecoveryForChat(chatId, true))
          throw error
        } else {
          // Keep the request and its files visible even when preflight rejects it.
          // The caller restores the draft and shows one notification; it must not
          // retry the edit automatically or replace this turn with server history.
          settle(message, undefined, { failed: true, code: code || null, preservedOriginal: true })
          if (code === "DOCUMENT_EDIT_BUSY") {
            // Another tab or worker owns the active edit for this chat: attach to its real trace.
            recoveryWakeNonce.current += 1
            queueMicrotask(() => runRecoveryForChat(chatId, true))
          }
          throw error
        }
      } else if (!finished) {
        const message = error instanceof Error && error.message ? error.message : "No se pudo completar la edición del documento."
        // The server is still running (or just finished) after a socket drop:
        // hand off synchronously to read-only recovery with zero idle gap and no 2nd POST.
        handedOffToRecovery = runRecoveryForChat(chatId, {
          forceRestart: true,
          afterDisconnect: true,
          serverConfirmedStarted: true,
          streamId: run.streamId,
          assistantMessageId,
          idempotencyKey,
          disconnectMessage: message,
        })
        if (!handedOffToRecovery) {
          settle(message, undefined, { failed: true, code: code || null, preservedOriginal: true })
          latest.current.notify(message)
        }
      }
    } finally {
      if (!handedOffToRecovery) {
        if (runs.current.get(chatId) === run) runs.current.delete(chatId)
        latest.current.markIdle(chatId, run.controller)
      }
    }
    // Replace optimistic ids with the persisted turn when it is still on screen.
    if (persisted && latest.current.currentChat?.id === chatId) void latest.current.selectChat(chatId)
    return true
  }, [markRecoveryChecked, runRecoveryForChat, updateMessage])

  const stop = useCallback((chatId: string | null): boolean => {
    const run = chatId ? runs.current.get(chatId) : null
    if (!run) return false
    latest.current.setCurrentChat((chat) => (
      chat?.id === run.chatId
        ? {
            ...chat,
            messages: chat.messages.map((message) => {
              if (message.id !== run.assistantMessageId) return message
              const prevMeta = ((message as any).documentEditMeta || {}) as Partial<DocumentEditUiMeta>
              return {
                ...message,
                documentEditMeta: {
                  ...prevMeta,
                  startedAt: prevMeta.startedAt ?? null,
                  stopping: true,
                  recovered: Boolean(run.recovered),
                } satisfies DocumentEditUiMeta,
              }
            }),
          }
        : chat
    ))
    if (!run.recovered) {
      run.controller.abort()
    }
    void apiClient.stopAIStream(run.streamId, run.chatId, "document").catch(() => {})
    return true
  }, [])

  // Durable recovery when opening or reloading a chat that has an active server document edit.
  const activeChatId = options.currentChat?.id || null
  useEffect(() => {
    if (!activeChatId || activeChatId.startsWith("temp-chat-")) return
    const recoveries = recoveryControllers.current
    runRecoveryForChat(activeChatId)
    return () => {
      // Navigating away detaches only the browser poll — never cancels the server edit.
      const ctrl = recoveries.get(activeChatId)
      if (ctrl) {
        ctrl.abort()
        recoveries.delete(activeChatId)
      }
    }
  }, [activeChatId, userId, runRecoveryForChat])

  useEffect(() => {
    const active = runs.current
    const recoveries = recoveryControllers.current
    return () => {
      // Unmount or account switch detaches local readers only; server work persists.
      active.forEach((run) => latest.current.markIdle(run.chatId, run.controller))
      active.clear()
      recoveries.forEach((ctrl) => ctrl.abort())
      recoveries.clear()
    }
  }, [userId])

  const activeRecoveryKey = activeChatId && !activeChatId.startsWith("temp-chat-") && userId
    ? `${userId}:${activeChatId}`
    : ""
  const isRecoveryChecking = Boolean(
    activeRecoveryKey
    && settledRecoveryChatKey !== activeRecoveryKey
    && !runs.current.has(activeChatId!)
    && typeof apiClient.getChatPendingStream === "function",
  )

  return { start, stop, recover: runRecoveryForChat, isRecoveryChecking }
}
