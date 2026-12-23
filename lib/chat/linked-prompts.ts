export function turnMetadata(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try { value = JSON.parse(value) } catch { return {} }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export type TurnRow = {
  id: string
  chatId?: string
  role?: string
  metadata?: unknown
  content?: string
  queued?: boolean
}

/** A review action may focus a linked prompt. Never pair by text or array position. */
export function linkedPrompts(
  rows: readonly TurnRow[], chatId: string | null, include: (source: unknown) => boolean, allowQuestionId = false,
): Map<string, TurnRow> {
  const links = new Map<string, TurnRow>()
  if (!chatId) return links
  type Item = { row: TurnRow; meta: Record<string, unknown> }
  const questions = new Map<string, Item | null>()
  const answers = new Map<string, Item | null>()
  const ids = new Set<string>()
  const repeated = new Set<string>()
  for (const row of rows) {
    if (!row.id || row.chatId !== chatId || row.queued || (row.role !== "USER" && row.role !== "ASSISTANT")) continue
    if (ids.has(row.id)) repeated.add(row.id)
    ids.add(row.id)
    const meta = turnMetadata(row.metadata)
    if (!include(meta.source)) continue
    const key = meta.idempotencyKey
    const question = row.role === "USER" ? row.id : meta.questionId
    const link = typeof key === "string" && key.trim() ? "key:" + key
      : allowQuestionId && key == null && typeof question === "string" && question.trim() ? "id:" + question : ""
    if (!link) continue
    const index = row.role === "USER" ? questions : answers
    index.set(link, index.has(link) ? null : { row, meta })
  }
  for (const [key, answer] of answers) {
    const prompt = questions.get(key)
    if (!prompt || !answer || !prompt.row.content?.trim() || repeated.has(prompt.row.id) || repeated.has(answer.row.id)) continue
    if (prompt.meta.source !== answer.meta.source || prompt.meta.streamId !== answer.meta.streamId) continue
    if (answer.meta.questionId != null && answer.meta.questionId !== prompt.row.id) continue
    links.set(answer.row.id, prompt.row)
  }
  return links
}
