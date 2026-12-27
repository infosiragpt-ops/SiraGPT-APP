import { agentOutcome } from "./agent-outcome"
import type { GenerateFailureKind } from "../generate-retry-policy"
import { showUnanswered, UNANSWERED_ID } from "./unanswered-turns"

export type TurnReview = { readonly mode: "history" | "blocked" }
type Receipt = { owner: string; chatId: string; key: string; prompt: string }
type Row = {
  id: string; chatId: string; role: string; content: string
  metadata?: unknown; deletedAt?: unknown; error?: unknown; turnReview?: TurnReview
  agentMetadata?: unknown; isError?: boolean; isStreaming?: boolean
}
type History = { id: string; userId?: string; deletedAt?: unknown; messages: Row[] }

// A serialized placeholder can suppress a retry, but cannot pick which
// account, conversation or prompt to recover. Never look up a different chat.
const receipts = new WeakMap<TurnReview, Receipt>()

export function reviewForFailure(kind: GenerateFailureKind, error: unknown, receipt?: Receipt): TurnReview | undefined {
  if (kind === "conflict") return { mode: "blocked" }
  if (kind !== "unconfirmed" && kind !== "turn_in_progress" &&
      !(error && typeof error === "object" && "agentActivity" in error && error.agentActivity === true)) return
  if (!receipt?.owner || !receipt.chatId || !receipt.key) return { mode: "blocked" }
  const ticket: TurnReview = { mode: "history" }
  receipts.set(ticket, { ...receipt })
  return ticket
}

function record(raw: unknown): Record<string, unknown> | undefined {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* corrupt metadata does not prove delivery */ }
}

function matches(row: Row, key: string) {
  return record(row?.metadata)?.idempotencyKey === key
}

function pair(history: History, receipt: Receipt) {
  if (history?.id !== receipt.chatId || history.deletedAt || !Array.isArray(history.messages)) return
  const indices: number[] = []
  history.messages.forEach((row, i) => { if (matches(row, receipt.key)) indices.push(i) })
  if (indices.length !== 2) return
  const [q, a] = indices
  const question = history.messages[q], answer = history.messages[a]
  if (a !== q + 1 || !question.id || !answer.id || question.id === answer.id ||
      question.chatId !== receipt.chatId || answer.chatId !== receipt.chatId ||
      question.deletedAt || answer.deletedAt || question.role !== "USER" || answer.role !== "ASSISTANT" ||
      question.content !== receipt.prompt) return
  return { q, a, question, answer }
}


// The input has already painted these two rows. The provider may see the
// pre-render cache, the live pair, or a later visit to the same conversation.
// Only replace this turn's empty placeholder. Never overwrite another reply.
export type OptimisticTurn = { userMessageId: string; assistantMessageId: string }

export function attachOptimisticReply<T extends History>(
  chat: T, receipt: Receipt, display: OptimisticTurn, question: T["messages"][number], answer: T["messages"][number],
): T {
  if (!receipt.owner || !receipt.key || !display.userMessageId || !display.assistantMessageId ||
      display.userMessageId === display.assistantMessageId || chat.id !== receipt.chatId ||
      (chat.userId !== undefined && chat.userId !== receipt.owner) || chat.deletedAt ||
      !Array.isArray(chat.messages) || question.id !== display.userMessageId || question.content !== receipt.prompt ||
      question.chatId !== receipt.chatId || answer.chatId !== receipt.chatId ||
      question.role !== "USER" || answer.role !== "ASSISTANT" || !matches(question, receipt.key) ||
      !matches(answer, receipt.key) || answer.content !== "") return chat
  const prior = pair(chat, receipt)
  if (prior) {
    if (prior.question.id !== display.userMessageId || prior.answer.id !== display.assistantMessageId ||
        prior.answer.content || prior.answer.error || prior.answer.isStreaming || prior.answer.turnReview ||
        chat.messages.some((row, i) => i !== prior.a && row.id === answer.id)) return chat
    const messages = chat.messages.slice()
    messages[prior.a] = answer
    return { ...chat, messages }
  }
  // History in the sidebar may contain only the preceding turn. Mirror
  // both new rows, but leave partial, conflicting or delivered pairs alone.
  if (chat.messages.some(row => matches(row, receipt.key) || row.id === display.userMessageId ||
      row.id === display.assistantMessageId || row.id === answer.id)) return chat
  return { ...chat, messages: [...chat.messages, question, answer] }
}

// A new document is answered when its question closes with it. A stop or a
// restart also leaves a line in the chat, but closes nothing.
function foreignDocument(meta: Record<string, unknown>) {
  if (meta.source !== "doc.generate") return Boolean(meta.documentEdit || meta.documentResult)
  return meta.documentEdit != null && record(meta.documentEdit)?.state !== "closed"
}

// Both a successful run and a failed run can end in HTTP 200, text and
// [DONE]. A terminal pair in authenticated history is the receipt. A task,
// stop marker, partial stream or mismatched envelope is not such a pair.
export function confirmedTurnPair(history: History, receipt: Receipt) {
  if (!receipt.owner || !receipt.chatId || !receipt.key || history?.userId !== receipt.owner) return
  const found = pair(history, receipt)
  if (!found || typeof found.answer.content !== "string" || !found.answer.content.trim()) return
  for (const row of [found.question, found.answer]) {
    if (row.error || row.isError || row.isStreaming || row.turnReview) return
    const meta = record(row.metadata)
    if (!meta || meta.stoppedByUser || meta.error || meta.modelError ||
        meta.source === "agent-task" || meta.source === "agent-task-user" ||
        meta.source === "document-editor" || foreignDocument(meta)) return
    if (row.agentMetadata != null) {
      const run = record(row.agentMetadata)
      if (!run || (run.status != null && run.status !== "completed") ||
          (run.stoppedReason != null && typeof run.stoppedReason !== "string") ||
          agentOutcome(run) !== "completed") return
    }
  }
  const q = record(found.question.metadata)!
  const a = record(found.answer.metadata)!
  for (const field of ["streamId", "idempotencyRequestHash", "turnFingerprint"]) {
    if (a[field] != null && q[field] != null && a[field] !== q[field]) return
  }
  return found
}

// The server knows that nothing answered this question: why, and whether it
// can be sent again.
function failedTurnPair(history: History, receipt: Receipt) {
  const found = history?.userId === receipt.owner ? pair(showUnanswered(history), receipt) : undefined
  return found?.answer.id.startsWith(UNANSWERED_ID) ? found : undefined
}

export function currentReview(ticket: TurnReview, owner: string, chat?: History | null) {
  const receipt = receipts.get(ticket)
  if (!chat || !receipt || ticket.mode !== "history" || owner !== receipt.owner ||
      (chat.userId !== undefined && chat.userId !== owner)) return
  const local = pair(chat, receipt)
  if (local?.answer.turnReview !== ticket || !local.answer.error) return
  return { receipt, local }
}

// Install precisely the server pair. A GET begun before another send must
// never replace later messages or roll back local activity and attachments.
export function recoverReviewedTurn<T extends History>(ticket: TurnReview, owner: string, chat: T, loaded: History) {
  const current = currentReview(ticket, owner, chat)
  if (!current || loaded?.userId !== owner) return
  const { receipt, local } = current
  const confirmed = confirmedTurnPair(loaded, receipt) ?? failedTurnPair(loaded, receipt)
  if (!confirmed) return
  const ids = new Set([confirmed.question.id, confirmed.answer.id])
  if (chat.messages.some((row, i) => i !== local.q && i !== local.a && ids.has(row.id))) return
  const messages = chat.messages.slice()
  messages[local.q] = { ...local.question, ...confirmed.question }
  messages[local.a] = confirmed.answer
  return { ...chat, messages } as T
}
