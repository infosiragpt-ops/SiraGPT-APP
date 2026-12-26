/**
 * A picture, a voice, a song or a web page is made by the server as a task of its chat.
 * The request is answered at once with this receipt; closing the page, opening
 * another chat or reloading does not stop the work.
 */
export type CloudTaskReceipt = {
  taskId: string
  chatId: string
  userMessageId: string
  assistantMessageId: string
  /** The card of the task, as it was saved in the chat. */
  content: string
  metadata?: Record<string, unknown>
}

/** The card shown from Send until the server's arrives, or when the work could not start. */
export function localTaskCard(label: string, error?: string): string {
  const step = { id: "direct", label, icon: "thought", status: error ? "error" : "running", toolCalls: [] }
  return "```agent-task-state\n" + JSON.stringify({
    steps: [step], artifacts: [], approvals: [], checkpoints: [], qualityGates: [], repairs: [],
    finalText: "", done: Boolean(error), error,
  }) + "\n```"
}

/** What the task of a message has done so far: null once its result arrived, or it failed or was stopped. */
export function stateInProgress(content = ""): Record<string, unknown> | null {
  const card = /^```agent-task-state\n([\s\S]*?)\n```/.exec(content)
  try {
    const state = card && JSON.parse(card[1])
    return state && !state.error ? state : null
  } catch { return null }
}

type Row = { id: string; role: string; content: string; metadata?: unknown }

/** Null when the answer came in the request itself. */
export function cloudTaskReceipt(response: unknown): CloudTaskReceipt | null {
  const receipt = response as CloudTaskReceipt | null
  return receipt?.taskId && receipt.chatId && receipt.assistantMessageId ? receipt : null
}

/**
 * The question and the card painted at Send become the messages the server
 * has just saved. With its ids, what is read later from the server replaces
 * them instead of appearing next to them.
 */
export function adoptCloudTask<T extends Row>(messages: T[], receipt: CloudTaskReceipt, cardId: string): T[] {
  const card = messages.findIndex((message) => message.id === cardId)
  if (card < 0) return messages
  let question = card - 1
  while (question >= 0 && messages[question].role !== "USER") question -= 1
  const saved = [receipt.userMessageId, receipt.assistantMessageId]
  return messages.flatMap((message, index) => {
    if (index === question) return [{ ...message, id: receipt.userMessageId || message.id }]
    if (index === card) {
      const metadata = JSON.stringify({ ...receipt.metadata, source: "agent-task", taskId: receipt.taskId, status: "running" })
      return [{ ...message, id: receipt.assistantMessageId, content: receipt.content, metadata }]
    }
    return saved.includes(message.id) ? [] : [message]
  })
}
