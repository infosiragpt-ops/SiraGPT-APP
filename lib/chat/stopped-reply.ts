/** Only an explicit assistant status marks a partial reply. Text such as
 * "Generación detenida" in a user prompt, quote or answer is not a signal. */
export function stoppedReply(message: { role?: string; metadata?: unknown }): null | "empty" | "partial" | "legacy" {
  if (message.role !== "ASSISTANT" || !message.metadata) return null
  try {
    const value = typeof message.metadata === "string" ? JSON.parse(message.metadata) : message.metadata
    if (value?.stoppedByUser !== true) return null
    if (value.stoppedEmpty === false) return "partial"
    return value.stoppedEmpty === true ? "empty" : "legacy"
  } catch {
    return null
  }
}

// A non-empty sentinel is still needed for old history clients and optimistic
// placeholders. Keep it out of the Markdown view when the status is shown.
export const stoppedEmpty = "Generación detenida."
export function isStopPlaceholder(text: unknown) {
  return text === stoppedEmpty || text === "(Generation stopped by user)"
}
