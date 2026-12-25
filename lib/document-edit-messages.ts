import type { Message } from "./chat-context-integrated"
import type { DocumentEditStreamEvent } from "./document-edit-stream"
import { appendActivity, finalizeActivity, type ActivityStep } from "./chat/activity-log"

type Progress = Extract<DocumentEditStreamEvent, { type: "active" | "done" }>
type Live = Pick<Extract<Progress, { type: "active" }>, "type" | "elapsedMs" | "stopping" | "trace" | "creates">

/** Persisted offsets are relative to this turn. Don't finalize a live call while reconnecting. */
export function editProgress(frame: Live | Extract<Progress, { type: "done" }>, previous: ActivityStep[], now = Date.now()): ActivityStep[] {
  const events = frame.trace?.activityTrace
  let steps = previous
  if (Array.isArray(events) && events.length) {
    const start = frame.type === "active" ? now - frame.elapsedMs : 0
    const active: ActivityStep[] = []
    steps = events.slice(-80).reduce<ActivityStep[]>((log, row) => {
      if (row == null || typeof row !== "object") return log
      const ms = Number((row as { at?: number }).at)
      return appendActivity(log, row, start + (Number.isFinite(ms) && ms >= 0 ? ms : 0))
    }, active)
    if (!steps.length) steps = previous
  }
  if (frame.type === "done") return finalizeActivity(steps, events?.length ? null : now)
  // A dropped initial stream can leave just its optimistic «Preparando»
  // label. The receipt confirms admission even before the first stage.
  if (frame.stopping || !steps.some(s => s.status === "active" && s.tool !== "document_edit")) {
    const label = frame.creates ? frame.stopping ? "Deteniendo la creación" : "Preparando el documento"
      : frame.stopping ? "Deteniendo la edición" : "Esperando la confirmación de la edición"
    steps = appendActivity(steps, { label, tool: "document_edit" }, now)
  }
  return steps
}

export type EditMessages = {
  originalUserId: string
  originalReplyId: string
  userId: string
  replyId: string
  chatId: string
  timestamp: string
}

/** Match by both durable IDs, never by the prompt or the last assistant in a conversation. */
export function patchEditMessages(messages: Message[], turn: EditMessages, patch: Partial<Message>): Message[] {
  const { userId, replyId, originalUserId, originalReplyId, chatId, timestamp } = turn
  const find = (id: string, role: Message["role"]) => messages.find(row =>
    row.id === id && row.role === role && row.chatId === chatId)
  const user = find(userId, "USER") || find(originalUserId, "USER")
  if (!user) return messages
  const settled = find(replyId, "ASSISTANT")
  const current = settled || find(originalReplyId, "ASSISTANT")
  // If server history already won a race with our last status read, preserve the result.
  if (settled?.content && !patch.content) return messages
  const updated = { content: "", ...current, ...patch, id: replyId, role: "ASSISTANT" as const,
    chatId, timestamp: current?.timestamp || timestamp, activityRail: true }
  const next: Message[] = []
  for (const row of messages) {
    if (row === user) {
      next.push(row.id === userId ? row : { ...row, id: userId })
      if (!current) next.push(updated)
    } else if (row === current) next.push(updated)
    else if (row.id !== originalUserId && row.id !== originalReplyId) next.push(row)
  }
  return next
}
