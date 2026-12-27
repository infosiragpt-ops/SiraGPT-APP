/**
 * A message that got no answer stays in its chat with the reason
 * (backend/src/services/unanswered-message.js). Opened again, here or on another
 * device, it is shown like the failure that was on screen: why, and «Reintentar».
 */

type Row = { id?: string; chatId?: string; role?: string; timestamp?: unknown; metadata?: unknown }
type Failure = { code?: string | null; message: string; acted?: boolean }

/** How the ids of these bubbles begin: they are not messages of the server. */
export const UNANSWERED_ID = "temp-unanswered-"

const isUser = (row?: Row) => String(row?.role || "").toUpperCase() === "USER"

function metadataOf(row?: Row): Record<string, unknown> {
  try {
    const value = typeof row?.metadata === "string" ? JSON.parse(row.metadata) : row?.metadata
    return value && typeof value === "object" ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** Why nothing answered this message, when its server knows it for sure. */
export function turnFailureOf(row?: Row): Failure | null {
  const failure = isUser(row) ? metadataOf(row).turnFailure as Failure | undefined : undefined
  return failure && typeof failure.message === "string" && failure.message ? failure : null
}

const isBubble = (row?: Row) => String(row?.id || "").startsWith(UNANSWERED_ID)

/** Whether the page is already writing, or has, an answer to this message. */
function answeredOnScreen(question: Row, screen?: Row[]): boolean {
  if (!screen) return false
  const { idempotencyKey } = metadataOf(question)
  const at = screen.findIndex((row) => row?.id === question.id
    || (idempotencyKey && isUser(row) && metadataOf(row).idempotencyKey === idempotencyKey))
  const next = at < 0 ? undefined : screen[at + 1]
  return Boolean(next) && !isUser(next) && !isBubble(next) && !(next as { error?: unknown }).error
}

/**
 * The chat with the failure of each unanswered message under it.
 * `onScreen`: the same chat as the page has it; what it is answering is not told as failed.
 */
export function showUnanswered<TChat extends { messages?: unknown[] }>(chat: TChat, onScreen?: { messages?: unknown[] } | null): TChat {
  const rows = chat?.messages as Row[] | undefined
  if (!Array.isArray(rows)) return chat
  const told = new Map(rows.filter(isBubble).map((row) => [row.id, row]))
  const real = told.size ? rows.filter((row) => !isBubble(row)) : rows
  const shown = real.flatMap((row, index) => {
    const next = real[index + 1]
    const failure = !next || isUser(next) ? turnFailureOf(row) : null
    if (!failure || answeredOnScreen(row, onScreen?.messages as Row[] | undefined)) return [row]
    const id = `${UNANSWERED_ID}${row.id}`
    const { idempotencyKey, streamId } = metadataOf(row)
    return [row, told.get(id) ?? {
      id, chatId: row.chatId, role: "ASSISTANT", content: "", tokens: 0, timestamp: row.timestamp,
      metadata: { idempotencyKey, streamId }, error: failure.message,
      // It had done something, or the chat went on: from here it would repeat or erase it.
      ...(failure.acted || next ? { turnReview: { mode: "blocked" } } : {}),
    }]
  })
  return shown.length === rows.length && shown.every((row, index) => row === rows[index]) ? chat : { ...chat, messages: shown }
}
