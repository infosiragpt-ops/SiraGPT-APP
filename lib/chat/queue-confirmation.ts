import { apiClient } from "../api"
import { captureAuthSession, isAuthSessionCurrent } from "../authenticated-fetch"
import type { Chat, Message } from "../chat-context-integrated"
import type { PersistedComposerQueueItem as Item } from "./composer-queue"
import { isUnboundComposerQueueChatId } from "./composer-queue"
import { confirmedTurnPair } from "./turn-review"

export type Delivery = { history: Chat; q: number; a: number }

// Only one receipt scheme may apply. A missing or invalid launch reference
// is never a reason to interpret a task or document as a plain chat turn.
export async function checkQueueDelivery(item: Item, signal: AbortSignal): Promise<Delivery | undefined> {
  const { ownerId: owner, chatId, idempotencyKey: key, msg: prompt, launch } = item
  if (!owner || !chatId || !key || !prompt.trim() || isUnboundComposerQueueChatId(chatId) ||
      !item.dispatching || !item.paused || launch === null || signal.aborted) return
  const session = captureAuthSession()
  const current = () => !signal.aborted && isAuthSessionCurrent(session)
  if (launch) {
    const { checkQueuedLaunch } = await import("./check-queued-launch")
    if (!current()) return
    const pair = await checkQueuedLaunch({ owner, chatId, key, prompt, launch, signal })
    if (current()) return pair
    return
  }
  const response = await apiClient.getChat(chatId, { signal, cache: "no-store", readOnly: true })
  if (!current()) return
  const history = response?.chat ?? response
  const pair = confirmedTurnPair(history, { owner, chatId, key, prompt })
  if (pair) return { history, q: pair.q, a: pair.a }
}

function identity(message: Message) {
  try {
    const raw = message.metadata
    const meta = typeof raw === "string" ? JSON.parse(raw) : raw
    if (meta && typeof meta === "object") return meta as Record<string, unknown>
  } catch { /* no local identity */ }
}

// Merge only the verified two messages. Never replace unrelated newer
// messages, a local draft, another user's history, or a different chat.
// A local message id can match, but text or list position alone cannot.
export function installQueueDelivery(chat: Chat | null, item: Item, delivery: Delivery): Chat | undefined {
  const { history, q, a } = delivery
  if (!chat || chat.id !== item.chatId || history.id !== chat.id || history.userId !== item.ownerId ||
      (chat.userId != null && chat.userId !== item.ownerId) || !Array.isArray(chat.messages) ||
      !Array.isArray(history.messages) || q < 0 || a !== q + 1) return
  const question = history.messages[q], answer = history.messages[a]
  if (!question?.id || !answer?.id || answer.id === question.id || question.role !== "USER" ||
      answer.role !== "ASSISTANT" || answer.chatId !== chat.id || question.chatId !== chat.id) return

  const key = item.idempotencyKey
  const task = identity(question)?.taskId
  const ids = new Set([question.id, answer.id])
  if (history.messages.some((row, index) => index !== q && index !== a && ids.has(row?.id))) return
  const local: number[] = []
  for (const [index, row] of chat.messages.entries()) {
    const meta = identity(row)
    if (!ids.has(row.id) && meta?.idempotencyKey !== key && !(task && meta?.taskId === task)) continue
    if (row.chatId !== chat.id || (meta?.idempotencyKey != null && meta.idempotencyKey !== key) ||
        (meta?.taskId != null && meta.taskId !== task)) return
    local.push(index)
  }
  const messages = chat.messages.slice()
  if (local.length === 2) {
    const [i, j] = local
    if (j !== i + 1 || messages[i].role !== "USER" || messages[j].role !== "ASSISTANT" ||
        messages[i].id === answer.id || messages[j].id === question.id ||
        ![question.content, item.msg].includes(messages[i].content)) return
    messages[i] = { ...messages[i], ...question }
    messages[j] = answer
  } else if (local.length === 0) {
    const before = history.messages[q - 1]
    const after = history.messages[a + 1]
    const left = before ? messages.findIndex(row => row.id === before.id) : -1
    const right = after ? messages.findIndex(row => row.id === after.id) : -1
    // Without a shared boundary, wait for a full history refresh instead
    // of guessing where a recovered answer belongs.
    if (messages.length && left < 0 && right < 0) return
    if (left >= 0 && right >= 0 && left >= right) return
    messages.splice(left >= 0 ? left + 1 : Math.max(0, right), 0, question, answer)
  } else return
  return { ...chat, messages }
}
