import { findPendingTurnMatch, TERMINAL_DRAFT_TTL_MS, type PendingAIRequestEnvelope, type PendingMessage } from "../pending-messages"

// Only a live context-load error can be repeated in place. Do not trust
// message text, server metadata or a localStorage flag as proof of the
// original request. Keep its private settings outside serializable messages.
export type ContextRetry = { readonly key: string }
type Attempt = {
  owner: string
  chatId: string
  streamId: string
  revision: string
  fileIds: string[]
  envelope: PendingAIRequestEnvelope
}
const attempts = new WeakMap<ContextRetry, Attempt>()

export function contextRetry(key: string, attempt: Attempt): ContextRetry {
  const ticket = { key }
  attempts.set(ticket, structuredClone(attempt))
  return ticket
}

type Row = { role?: string; content?: string; metadata?: unknown; error?: unknown; contextRetry?: ContextRetry }

export function checkContextRetry(
  ticket: ContextRetry, draft: PendingMessage | undefined,
  current: { owner: string; chatId: string; messages: Row[]; revision: string },
) {
  const attempt = attempts.get(ticket)
  if (!attempt || !draft || !draft.requestEnvelope || !current.owner || !ticket.key ||
      draft.retryPolicy !== "manual" || draft.terminalKind !== "context" ||
      attempt.owner !== current.owner || draft.ownerId !== current.owner ||
      attempt.chatId !== current.chatId || draft.chatId !== current.chatId ||
      attempt.revision !== current.revision || draft.streamId !== attempt.streamId ||
      draft.idempotencyKey !== ticket.key || draft.requestEnvelope.regenerate ||
      JSON.stringify(draft.fileIds ?? []) !== JSON.stringify(attempt.fileIds) ||
      JSON.stringify(draft.requestEnvelope) !== JSON.stringify(attempt.envelope)) return null

  const elapsed = Date.now() - Date.parse(draft.createdAt)
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > TERMINAL_DRAFT_TTL_MS) return null
  const rows = current.messages
  const last = rows.at(-1)
  const match = findPendingTurnMatch(rows, draft)
  if (rows.length < 2 || !last?.error || last.contextRetry !== ticket || match.hasAssistantReply ||
      match.userIndex !== rows.length - 2 || match.assistantIndex !== rows.length - 1 ||
      rows[match.userIndex].content !== draft.content) return null
  return attempt
}
