/** A quote stays a read-only turn after a reload or a lost reply. The
 * marker describes how to render it, never grants access to a project. */
export function quoteSource(value: { metadata?: unknown } | null | undefined) {
  let meta = value?.metadata
  if (typeof meta === "string") {
    try { meta = JSON.parse(meta) } catch { return null }
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || !("source" in meta)) return null
  return meta.source === "coding.quote" || meta.source === "reader.quotes" ? meta.source : null
}

export function isQuoteTurn(value: { metadata?: unknown } | null | undefined): boolean {
  return quoteSource(value) !== null
}

// quoteQuestion chooses a fence longer than any backtick sequence in the
// excerpt or its path. Work backwards so paragraphs in the question survive.
// Unknown shapes must stay visible in full, as inert text.
export function splitQuoteMessage(content: string) {
  const fence = content.slice(content.lastIndexOf("\n") + 1)
  if (!/^`{3,}$/.test(fence)) return null
  const codeAt = content.lastIndexOf("\n\n" + fence + "\n")
  if (codeAt < 0) return null
  const sourceAt = content.lastIndexOf("\n\n", codeAt - 1)
  if (sourceAt < 0) return null
  const instructionAt = content.lastIndexOf("\n\n", sourceAt - 1)
  const source = content.slice(sourceAt + 2, codeAt)
  const begin = source.indexOf(fence + " ")
  if (instructionAt <= 0 || begin < 1 || !source.endsWith(" " + fence)) return null
  const location = source.slice(begin + fence.length + 1, -(fence.length + 1))
  const text = content.slice(codeAt + fence.length + 3, -(fence.length + 1))
  if (!text || !/^.+:\d+(?:–\d+)?$/.test(location) || (location + "\n" + text).includes(fence)) return null
  return {
    question: content.slice(0, instructionAt),
    instruction: content.slice(instructionAt + 2, sourceAt),
    origin: source.slice(0, begin).trim(), location, text,
  }
}
