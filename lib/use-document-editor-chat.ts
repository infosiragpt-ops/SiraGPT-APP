"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { apiClient, type DocumentEditStreamEvent } from "./api"
import type { Message, useChat } from "./chat-context-integrated"
import { snapshotComposerFilesForMessage } from "./chat/composer-files"
import { collectDocumentEditReferences } from "./document-sandbox-client"
import { composerBlocksTools, composerRevision, readComposerPermission, sameComposerRevision } from "./chat/composer-session"
import { pendingDocumentEdit, type PendingDocumentEdit } from "./document-edit-stream"
import { authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "./authenticated-fetch"
import type { SaveQueuedLaunch } from "./chat/queued-launch"
import { editProgress, patchEditMessages, type EditMessages } from "./document-edit-messages"
import { safeUUID } from "./safe-uuid"
import { DOCUMENT_CREATION_STOPPED, DOCUMENT_EDIT_STOPPED } from "./document-editor-progress"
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
  /** A new document followed after a reload, not an edit. */
  creates?: boolean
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
  /** The surrounding agent panel already discovers this chat’s pending work. */
  externalRecovery?: boolean
}

interface Run {
  chatId: string
  streamId: string
  controller: AbortController
  owner: string | null
  started: boolean
  stopping: boolean
  showStop: () => void
  showRunning: () => void
}

type Consume = (onEvent: (event: DocumentEditStreamEvent) => void, signal: AbortSignal) => Promise<void>

const DEFAULT_RECOVERY_POLL_MS = 2000
const MAX_RECOVERY_FAILURES = 8
const MODEL_TOOLS = new Set(["request_edit", "doc_outline", "doc_read", "doc_find", "web_search", "web_fetch"])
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

function classifyOperationClass(steps: readonly ActivityStep[]): DocumentEditOperationClass {
  return steps.some((step) => step.tool && MODEL_TOOLS.has(step.tool)) ? "model_word" : "local_word"
}

// Older pending-stream responses were scoped by the authenticated chat URL.
// Never downgrade a rejected modern pointer or send a legacy ID to the receipt endpoint.
function legacyEdit(value: unknown, chatId: string): PendingDocumentEdit | null {
  if (!value || typeof value !== "object" || "type" in value || "chatId" in value) return null
  const row = value as Record<string, unknown>
  const { userMessageId, assistantMessageId, idempotencyKey, streamId, stopping, startedAt, budgetMs, elapsedMs } = row
  if (typeof userMessageId !== "string" || !/^deu[\w-]{1,128}$/.test(userMessageId)
    || assistantMessageId !== "dea" + userMessageId.slice(3)
    || typeof streamId !== "string" || !streamId.trim() || streamId.length > 200
    || typeof idempotencyKey !== "string" || !idempotencyKey.trim() || idempotencyKey.length > 200
    || typeof stopping !== "boolean" || typeof startedAt !== "number" || !Number.isFinite(startedAt)
    || typeof budgetMs !== "number" || !Number.isFinite(budgetMs) || budgetMs <= 0
    || typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) return null
  const trace = row.trace && typeof row.trace === "object" && "activityTrace" in row.trace &&
    Array.isArray(row.trace.activityTrace) ? { ...row.trace, activityTrace: row.trace.activityTrace } : undefined
  return { type: "active", chatId, userMessageId, assistantMessageId, idempotencyKey, streamId, stopping,
    startedAt, budgetMs, elapsedMs, trace }
}

async function pollLegacyEdit(edit: PendingDocumentEdit, emit: (event: DocumentEditStreamEvent) => void,
  signal: AbortSignal, pollMs: number) {
  const deadline = Date.now() + Math.min(30 * 60_000, edit.budgetMs - edit.elapsedMs + 35_000)
  let failures = 0
  while (Date.now() < deadline) {
    await waitWithAbort(Math.min(5000, pollMs * Math.max(1, failures)), signal)
    let reply
    try {
      reply = await apiClient.getChatPendingStream(edit.chatId, signal)
      if (!reply?.ok) throw new Error("DOCUMENT_STATUS_UNAVAILABLE")
      failures = 0
    } catch {
      if (++failures >= MAX_RECOVERY_FAILURES) break
      continue
    }
    signal.throwIfAborted()
    if (!reply.documentEdit) return
    const active = legacyEdit(reply.documentEdit, edit.chatId)
    if (!active || active.streamId !== edit.streamId || active.idempotencyKey !== edit.idempotencyKey ||
        active.userMessageId !== edit.userMessageId || active.assistantMessageId !== edit.assistantMessageId) break
    emit(active)
  }
  throw new Error("No se pudo comprobar el estado de la edición. Recarga para consultar el resultado.")
}

/** One client reader per chat. A navigation detaches the view, only explicit Stop asks the server to cancel. */
export function useDocumentEditorChat(options: Options) {
  const { userId } = options
  const latest = useRef(options)
  latest.current = options
  const runs = useRef(new Map<string, Run>())

  const recoveryControllers = useRef(new Map<string, AbortController>())
  const [settledRecoveryChatKey, setSettledRecoveryChatKey] = useState<string>("")
  const markRecoveryChecked = useCallback((uid: string | null | undefined, cid: string | null | undefined) => {
    if (!uid || !cid || cid.startsWith("temp-chat-")) return
    const key = `${uid}:${cid}`
    setSettledRecoveryChatKey((prev) => (prev === key ? prev : key))
  }, [])

  const read = useCallback(async (messages: EditMessages, streamId: string, activity: ActivityStep[], consume: Consume,
    recovering?: PendingDocumentEdit, queued = false, legacy = false) => {
    const { chatId } = messages
    const creates = recovering?.creates === true
    if (runs.current.has(chatId)) throw new Error("Ya hay una edición de documento en curso en esta conversación.")
    const controller = new AbortController()
    const session = authSessionSignal()
    const run: Run = { chatId, streamId, owner: latest.current.userId, controller, started: !!recovering,
      stopping: !!recovering?.stopping, showStop: () => {
        activity = appendActivity(activity, { label: creates ? "Deteniendo la creación" : "Deteniendo la edición", tool: "document_edit" })
        render()
      }, showRunning: () => {
        activity = appendActivity(activity, { label: "Comprobando el resultado", tool: "document_edit" })
        render()
      } }
    runs.current.set(chatId, run)
    latest.current.markBusy(chatId, controller)
    const owns = () => runs.current.get(chatId) === run && latest.current.userId === run.owner && !session.aborted
    const visible = () => owns() && latest.current.currentChat?.id === chatId
    let finished = false
    let persisted = false
    let delivered = false
    let recovered = !!recovering
    let startedAt = recovering?.startedAt ?? Date.now()
    let budgetMs: number | null = recovering?.budgetMs ?? null
    let operationClass: DocumentEditOperationClass = "model_word"
    let samplesMs = creates ? [] : readDocumentEditDurations(run.owner, operationClass)
    let omitted = 0

    function render(patch: Partial<Message> = {}, terminal?: Pick<DocumentEditUiMeta, "code" | "preservedOriginal">) {
      if (!owns()) return
      const turn = messages
      const meta: DocumentEditUiMeta = { startedAt, budgetMs, operationClass, samplesMs,
        stopping: !finished && run.stopping, recovered, omitted, ...(creates ? { creates } : {}), ...terminal }
      const update = { activityLog: activity, documentEditStreamId: streamId, documentEditMeta: meta, ...patch }
      latest.current.setCurrentChat(current => {
        if (!current || current.id !== chatId || latest.current.userId !== run.owner || session.aborted) return current
        const rows = current.messages || []
        // An older server could expose the running assistant before its USER row.
        if (legacy && !rows.some(row => row.id === turn.userId && row.role === "USER")) {
          const prior = rows.find(row => row.id === turn.replyId)
          if (prior && (prior.role !== "ASSISTANT" || prior.content)) return current
          const next = prior ? rows.map(row => row === prior ? { ...row, ...update } : row)
            : [...rows, { id: turn.replyId, chatId, timestamp: turn.timestamp, role: "ASSISTANT" as const,
              content: "", activityRail: true, ...update }]
          return { ...current, messages: next }
        }
        const next = patchEditMessages(rows, turn, update)
        return next === current.messages ? current : { ...current, messages: next }
      })
    }
    function settle(content: string, files?: unknown[], failed = false, code?: string) {
      finished = true
      const cancelled = code === "CANCELLED"
      activity = failed || cancelled
        ? activity.map(step => step.status !== "active" ? step : { ...step, status: cancelled ? "cancelled" as const : "error" as const })
        : finalizeActivity(activity)
      render({ content, ...(files?.length ? { files } : {}), thinkingEndedAt: Date.now() },
        { code: code ?? null, preservedOriginal: !delivered })
    }
    function classify() {
      const kind = classifyOperationClass(activity)
      if (creates || kind === operationClass) return
      operationClass = kind
      samplesMs = readDocumentEditDurations(run.owner, kind)
    }
    const onEvent = (event: DocumentEditStreamEvent) => {
      if (!owns() || controller.signal.aborted || finished) return
      if (event.type === "stage") {
        if (!run.stopping) activity = appendActivity(activity, event)
        classify()
        render()
        return
      }
      if (event.type !== "start" && event.chatId !== chatId) return
      if (event.userMessageId) {
        const userId = event.userMessageId
        const replyId = event.type !== "start" && event.assistantMessageId || "dea" + userId.slice(3)
        messages = { ...messages, userId, replyId }
      }
      if (event.type === "done") {
        persisted = !!event.assistantMessageId
        delivered = event.ok && persisted && event.files?.length > 0
        recovered ||= !!event.replayed
        const failed = !event.ok && !["CANCELLED", "NO_CHANGES_NEEDED"].includes(event.code || "")
        if (event.trace) {
          activity = editProgress(event, activity)
          classify()
        }
        // Only live, completed edits supply samples. Replaying one must not
        // count it twice or turn the time spent reconnecting into an estimate.
        if (delivered && !recovered) {
          const elapsed = elapsedDocumentEditMs(startedAt)
          if (elapsed !== null) recordDocumentEditDuration(run.owner, operationClass, elapsed)
        }
        settle(event.content, event.files, failed, event.code)
        // A new document has no earlier version open beside the chat, and its reply already says why it failed.
        if (creates) return
        if (delivered && visible()) latest.current.onDocumentDelivered?.(chatId, event.files)
        if (failed && visible()) latest.current.notify(event.content)
        return
      }
      run.started = true
      if (typeof event.startedAt === "number" && Number.isFinite(event.startedAt)) startedAt = event.startedAt
      if (typeof event.budgetMs === "number" && Number.isFinite(event.budgetMs)) budgetMs = event.budgetMs
      if (event.type === "active") {
        recovered = true
        run.stopping ||= event.stopping
        const trace = hydrateLiveActivityTrace(event.trace)
        omitted = trace.omitted
        activity = legacy && trace.steps.length && !run.stopping
          ? trace.steps : editProgress({ ...event, stopping: run.stopping }, activity)
        classify()
      }
      render()
    }
    try {
      if (recovering) onEvent(recovering)
      await consume(onEvent, controller.signal)
      if (!owns()) return false
      if (!finished && !legacy) throw new Error("Se perdió la conexión con la edición. Abre de nuevo la conversación para ver el resultado.")
      if ((persisted || legacy) && visible()) {
        if (recovered) {
          await latest.current.selectChat(chatId)
          if (!creates && visible()) latest.current.onRecoveryCompleted?.(chatId)
        } else {
          void latest.current.selectChat(chatId)
        }
      }
    } catch (error) {
      if (!owns()) return false
      if (controller.signal.aborted) {
        if (!finished && run.stopping) settle(creates ? DOCUMENT_CREATION_STOPPED : DOCUMENT_EDIT_STOPPED, undefined, false, "CANCELLED")
      } else if (!finished) {
        const code = errorCodeOf(error)
        if (code === "DOCUMENT_EDIT_BUSY" && queued && !run.started) {
          const { originalUserId, originalReplyId } = messages
          latest.current.setCurrentChat(current => current?.id === chatId && latest.current.userId === run.owner && !session.aborted
            ? { ...current, messages: current.messages.filter(row => row.id !== originalUserId && row.id !== originalReplyId) }
            : current)
          throw error
        }
        const message = error instanceof Error && error.message ? error.message : "No se pudo completar la edición del documento."
        settle(message, undefined, true, code)
        // Only a confirmed refusal can safely restore a draft for the sender.
        if (!run.started && code !== "DOCUMENT_EDIT_UNCONFIRMED") throw error
        if (visible()) latest.current.notify(message)
      }
    } finally {
      if (runs.current.get(chatId) === run) {
        runs.current.delete(chatId)
        latest.current.markIdle(chatId, controller)
      }
    }
    return !queued || (delivered && latest.current.userId === run.owner && !session.aborted && !controller.signal.aborted)
  }, [])

  const follow = useCallback(async (chatId: string, value: unknown) => {
    const { currentChat: visible, userId: owner } = latest.current
    if (!owner || visible?.id !== chatId || visible.userId !== owner) return false
    markRecoveryChecked(owner, chatId)
    if (runs.current.has(chatId)) return false
    const active = pendingDocumentEdit(value, chatId)
    const edit = active ?? legacyEdit(value, chatId)
    if (!edit || visible.messages?.some(row =>
      row.role === "ASSISTANT" && row.id === edit.assistantMessageId && row.content)) return false
    const pollMs = Math.max(50, latest.current.recoveryPollMs ?? DEFAULT_RECOVERY_POLL_MS)
    return read({
      chatId, userId: edit.userMessageId, originalUserId: edit.userMessageId, replyId: edit.assistantMessageId,
      originalReplyId: edit.assistantMessageId, timestamp: new Date().toISOString(),
    }, edit.streamId, [], (onEvent, signal) => active
      ? apiClient.followDocumentEdit(active, onEvent, signal)
      : pollLegacyEdit(edit, onEvent, signal, pollMs), edit, false, !active)
  }, [markRecoveryChecked, read])

  // The chat panel can supply the same discovery response it already obtained
  // for agent recovery. Standalone callers and explicit 409s discover here.
  const recover = useCallback((chatId: string, force = false) => {
    const { userId: owner, currentChat } = latest.current
    if (!owner || currentChat?.id !== chatId || currentChat.userId !== owner || chatId.startsWith("temp-chat-") ||
        runs.current.has(chatId) || typeof apiClient.getChatPendingStream !== "function") return false
    const prior = recoveryControllers.current.get(chatId)
    if (prior && !force) return false
    prior?.abort()
    const controller = new AbortController()
    const session = authSessionSignal()
    recoveryControllers.current.set(chatId, controller)
    const current = () => !controller.signal.aborted && !session.aborted && latest.current.userId === owner &&
      latest.current.currentChat?.id === chatId && recoveryControllers.current.get(chatId) === controller
    void (async () => {
      try {
        const reply = await apiClient.getChatPendingStream(chatId, controller.signal)
        if (current() && reply?.ok) await follow(chatId, reply.documentEdit)
      } catch {
        // No write or Stop on a failed discovery.
      } finally {
        if (current()) markRecoveryChecked(owner, chatId)
        if (recoveryControllers.current.get(chatId) === controller) recoveryControllers.current.delete(chatId)
      }
    })()
    return true
  }, [follow, markRecoveryChecked])

  const start = useCallback(async (prompt: string, attachments: readonly unknown[], idempotencyKey: string, signal?: AbortSignal,
    onChatReady?: (chatId: string) => void, versionOrOptions?: "attached" | DocumentEditStartOptions, onLaunchReceipt?: SaveQueuedLaunch): Promise<boolean> => {
    const sourceVersion = versionOrOptions === "attached" ? versionOrOptions : undefined
    const editOptions = typeof versionOrOptions === "object" ? versionOrOptions : undefined
    const queued = !!onLaunchReceipt || !!editOptions?.fromQueue
    const context = latest.current
    const revision = composerRevision(context.userId)
    const permission = readComposerPermission(context.userId)
    const guard = () => {
      signal?.throwIfAborted()
      if (!context.userId || context.userId !== latest.current.userId) throw new Error("Cambió la cuenta. Revisa la conversación.")
      if (composerBlocksTools(permission) || !sameComposerRevision(context.userId, revision)) {
        throw new Error("Revisa los permisos del chat antes de iniciar la edición directa. El archivo original sigue intacto.")
      }
    }
    guard()
    const fileIds = collectDocumentEditReferences(attachments)
    if (sourceVersion && !fileIds.length) throw new Error("Vuelve a seleccionar el archivo original.")
    let chat: Chat | null = context.currentChat
    if (chat && runs.current.has(chat.id)) throw new Error("Ya hay una edición de documento en curso en esta conversación.")
    if (!chat || chat.id.startsWith("temp-chat-")) {
      if (onLaunchReceipt) return false
      const response = await apiClient.createChat({ title: prompt.slice(0, 30), model: context.selectedModel })
      chat = response.chat as Chat
      if (!chat?.id) throw new Error("No se pudo crear la conversación para editar el documento.")
      guard()
      if (context.currentChat?.id !== latest.current.currentChat?.id) throw new Error("Cambió la conversación. Revisa el documento.")
      onChatReady?.(chat.id)
      await context.selectChat(chat.id)
    }
    guard()
    const chatId = chat.id
    if (runs.current.has(chatId)) throw new Error("Ya hay una edición de documento en curso en esta conversación.")
    const streamId = safeUUID()
    if (onLaunchReceipt) {
      const session = captureAuthSession()
      const active = authSessionSignal()
      if (chat.userId !== context.userId ||
          await onLaunchReceipt({ kind: "document-edit", chatId, streamId }).catch(() => false) !== true) return false
      guard()
      const target = latest.current.currentChat
      if (active.aborted || !isAuthSessionCurrent(session) || target?.id !== chatId || target.userId !== context.userId ||
          runs.current.has(chatId)) return false
    }
    recoveryControllers.current.get(chatId)?.abort()
    recoveryControllers.current.delete(chatId)
    markRecoveryChecked(context.userId, chatId)
    const turnId = safeUUID()
    const metadata = { source: "document-editor", idempotencyKey, streamId }
    const startedAt = Date.now()
    const timestamp = new Date(startedAt).toISOString()
    const userMessage = { id: `msg-user-doc-${turnId}`, chatId, role: "USER" as const, content: prompt,
      metadata: JSON.stringify({ idempotencyKey }), timestamp,
      files: snapshotComposerFilesForMessage([...(editOptions?.userFiles ?? attachments)]) }
    const activity = appendActivity([], { label: "Preparando la edición", tool: "document_edit" }, startedAt)
    const assistantMessage = { id: `msg-ai-doc-${turnId}`, chatId, role: "ASSISTANT" as const, content: "",
      metadata, activityLog: activity, activityRail: true, timestamp, documentEditStreamId: streamId,
      documentEditMeta: { startedAt, budgetMs: null, stopping: false, recovered: false, operationClass: "model_word",
        samplesMs: readDocumentEditDurations(context.userId, "model_word") } satisfies DocumentEditUiMeta }
    latest.current.setCurrentChat(current => current?.id === chatId && latest.current.userId === context.userId
      ? { ...current, messages: [...(current.messages || []), userMessage, assistantMessage] }
      : current)

    const payload = {
      prompt, chatId, fileIds, model: context.selectedModel, provider: context.selectProvider, streamId, idempotencyKey,
      permission, ...(sourceVersion ? { sourceVersion } : {}),
      ...(editOptions?.followLatest !== undefined ? { followLatest: editOptions.followLatest } : {}),
      ...(editOptions?.attachmentIds !== undefined ? { attachmentIds: editOptions.attachmentIds } : {}),
    }
    try {
      return await read({
        chatId, timestamp, userId: userMessage.id, replyId: assistantMessage.id,
        originalUserId: userMessage.id, originalReplyId: assistantMessage.id,
      }, streamId, activity, (emit, signal) => queued
        ? apiClient.editDocumentStream(payload, emit, signal, { fromComposerQueue: true })
        : apiClient.editDocumentStream(payload, emit, signal), undefined, queued)
    } catch (error) {
      if (errorCodeOf(error) === "DOCUMENT_EDIT_BUSY" && context.userId === latest.current.userId) {
        if (recover(chatId, true)) setSettledRecoveryChatKey("")
      }
      throw error
    }
  }, [markRecoveryChecked, read, recover])

  const stop = useCallback((chatId: string | null): boolean => {
    const run = chatId ? runs.current.get(chatId) : null
    if (!run || run.owner !== latest.current.userId) return false
    if (run.stopping) return true
    run.stopping = true
    run.showStop()
    const failed = () => {
      if (runs.current.get(run.chatId) !== run || latest.current.userId !== run.owner) return
      run.stopping = false
      run.showRunning()
      if (latest.current.currentChat?.id === run.chatId) latest.current.notify("No pude confirmar la parada. Estoy comprobando el resultado.")
    }
    void apiClient.stopAIStream(run.streamId, run.chatId, 'document').then(result => {
      if (!(result as { stopped?: boolean })?.stopped) return failed()
      // For an admitted edit the server will send its authoritative outcome.
      if (!run.started) run.controller.abort()
    }, failed)
    return true
  }, [])

  const activeChatId = options.currentChat?.id
  const externalRecovery = options.externalRecovery
  useEffect(() => {
    if (!activeChatId || !userId || activeChatId.startsWith("temp-chat-")) return
    if (!externalRecovery) recover(activeChatId)
    const pending = recoveryControllers.current
    return () => {
      pending.get(activeChatId)?.abort()
      pending.delete(activeChatId)
    }
  }, [activeChatId, userId, recover, externalRecovery])

  useEffect(() => {
    const active = runs.current
    const checking = recoveryControllers.current
    return () => {
      checking.forEach(controller => controller.abort())
      checking.clear()
      for (const run of active.values()) {
        if (run.owner !== userId) continue
        active.delete(run.chatId)
        run.controller.abort()
        latest.current.markIdle(run.chatId, run.controller)
      }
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

  return { start, stop, follow, recover, isRecoveryChecking }
}
