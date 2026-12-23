import { nextFenceMarker } from "./markdown/repair-streaming-tail"

// Only freeze prefixes that cannot share Markdown context with later text.
// Keep lists (including loose items), headings and their slug registry,
// containers, raw HTML, math and link/footnote definitions in one parse.
// Recompute from the current snapshot, never reuse text from another turn.
export type MarkdownSplit = { head: string; tail: string }

const GROUP_SIZE = 512
const CONTEXTUAL = /^(?:#{1,6}(?:\s|$)|(?:[-+*]|\d{1,9}[.)])(?:\s|$)|[-=]+[ \t]*$)/
const CONTAINER = /^(?:\s|>|:{3,}|\${2,})/

function boundaries(content: string): number[] {
  const ends: number[] = []
  if (content.length < 64 || content.includes("\r")) return ends
  const definitions = content.includes("]:") || content.includes("[^")
  let contextualStart: number | null = null
  let blank = false
  let started = false
  let offset = 0
  let fence = ""
  for (const line of content.split("\n")) {
    const start = offset
    offset += line.length + 1

    if (fence) {
      fence = nextFenceMarker(fence, line)
      continue
    }
    if (!line.trim()) {
      blank = started
      continue
    }
    if (blank && /^\S/.test(line)) ends.push(start)
    blank = false
    started = true
    fence = nextFenceMarker("", line)
    if (fence) continue
    // A future definition can resolve an earlier reference. In that case
    // the whole dependent suffix must be parsed together, including links
    // first seen before the definition was streamed.
    const dependent = CONTAINER.test(line) || line.includes("<") || (definitions && line.includes("["))
    if (dependent || CONTEXTUAL.test(line)) {
      // Two headings can require distinct slugs, and two list items can
      // still belong to one loose list. Keep the interval between them
      // together. Ordinary text after a heading can still be frozen.
      contextualStart ??= ends.length
      ends.length = contextualStart
      if (dependent) break
    }
  }
  return ends
}

export function splitStableHead(content: string): MarkdownSplit {
  const end = boundaries(content).at(-1)
  return end ? { head: content.slice(0, end - 1), tail: content.slice(end) } : { head: "", tail: content }
}

// Fixed offsets keep the currently growing block mounted when it becomes
// immutable. Bound the number of React elements for many tiny paragraphs.
export function streamingMarkdownBlocks(content: string): string[] {
  const blocks: string[] = []
  let start = 0
  for (const end of boundaries(content)) {
    if (end - start < GROUP_SIZE) continue
    blocks.push(content.slice(start, end))
    start = end
  }
  blocks.push(content.slice(start))
  return blocks
}
