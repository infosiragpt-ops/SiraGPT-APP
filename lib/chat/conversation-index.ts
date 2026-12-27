/** One question of the conversation, as the index at the edge names it. */
export type ConversationPrompt = { id: string; text: string }

/** A short conversation needs no index. */
export const INDEX_MINIMUM = 3

/** The person's own messages, in order, on one line each. */
export function conversationPrompts(rows: readonly { id?: string; role?: string; content?: unknown }[]): ConversationPrompt[] {
  const prompts: ConversationPrompt[] = []
  for (const row of rows) {
    if (row?.role !== "USER" || !row.id || typeof row.content !== "string") continue
    const text = row.content.slice(0, 400).replace(/\s+/g, " ").trim().slice(0, 140)
    if (text) prompts.push({ id: row.id, text })
  }
  return prompts
}

export function samePrompts(a: readonly ConversationPrompt[], b: readonly ConversationPrompt[]) {
  return a === b || (a.length === b.length && a.every((prompt, at) => prompt.id === b[at].id && prompt.text === b[at].text))
}

/**
 * How far down the screen a question counts as being read: near the middle,
 * and all the way down at the end, where the last ones cannot rise any more.
 */
export function readingLine(height: number, remaining: number) {
  const near = 1 - Math.min(1, Math.max(0, remaining) / (height * 0.5 || 1))
  return height * (0.4 + 0.6 * near)
}

/** The question being read: the last one that starts above `line`. Rows come in reading order. */
export function promptInView(rows: readonly { id: string; top: number }[], line: number): string | null {
  let current: string | null = null
  for (const row of rows) {
    if (row.top > line) break
    current = row.id
  }
  return current ?? rows[0]?.id ?? null
}
