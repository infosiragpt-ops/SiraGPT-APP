// One traversal and one ordering for live ranges and local tab previews.
// The detached index holds only strings and numbers after the render unmounts.
export const MAX_MATCHES = 500
const BLOCKS = "p,li,blockquote,h1,h2,h3,h4,h5,h6,pre"
type Span = { node: Text | null; base: number; start: number; end: number }
type Segment = { text: string; source: string; offsets: Span[] }

export function folded(value: string) {
  return value.normalize("NFC").toLocaleLowerCase("es")
    .replace(/[áéíóúü]/g, ch => "aeiouu"["áéíóúü".indexOf(ch)])
    .replace(/\s+/g, " ")
}

function indexText(root: HTMLElement, live: boolean) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  const segments: Segment[] = []
  let last: Element | null = null
  let previousSpace = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).matches("br,hr")) last = null
      continue
    }
    const block = node.parentElement?.closest(BLOCKS) ?? root
    if (block !== last) {
      segments.push({ text: "", source: "", offsets: [] })
      last = block
      previousSpace = false
    }
    const segment = segments[segments.length - 1]
    const text = node as Text
    const base = segment.source.length
    if (!live) segment.source += text.data
    for (const part of text.data.matchAll(/(\s+)|[^\s][\u0300-\u036f]*/gu)) {
      const start = part.index!
      const raw = part[0]
      // Collapsing whitespace spans inline nodes. Inspecting the growing
      // string at every word can repeatedly flatten the whole paragraph.
      const space = part[1] !== undefined
      if (space && previousSpace) continue
      previousSpace = space
      const token = space ? " " : /^[\x21-\x7E]$/.test(raw) ? raw.toLowerCase() : folded(raw)
      segment.text += token
      const offset = { node: live ? text : null, base, start, end: start + raw.length }
      for (let i = 0; i < token.length; i++) segment.offsets.push(offset)
    }
  }

  return segments
}

function matcher<T>(segments: Segment[], read: (segment: Segment, first: Span, last: Span) => T) {
  return (value: string) => {
    const query = folded(value.trim())
    const matches: T[] = []
    if (!query) return { matches, more: false }
    for (const segment of segments) {
      const { text, offsets } = segment
      let at = text.indexOf(query)
      while (at >= 0) {
        if (matches.length >= MAX_MATCHES) return { matches, more: true }
        matches.push(read(segment, offsets[at], offsets[at + query.length - 1]))
        at = text.indexOf(query, at + query.length)
      }
    }
    return { matches, more: false }
  }
}

export function indexPage(root: HTMLElement) {
  return matcher(indexText(root, true), (_, first, last) => {
    const range = root.ownerDocument.createRange()
    range.setStart(first.node!, first.start)
    range.setEnd(last.node!, last.end)
    return range
  })
}

export function indexExcerpts(root: HTMLElement) {
  return matcher(indexText(root, false), ({ source }, first, last) => {
    const start = first.base + first.start
    const end = last.base + last.end
    const before = start <= 56 ? source.slice(0, start)
      : "…" + source.slice(start - 56, start).replace(/^[\uDC00-\uDFFF]/, "")
    const after = source.length - end <= 80 ? source.slice(end)
      : source.slice(end, end + 80).replace(/[\uD800-\uDBFF]$/, "") + "…"
    return { before, match: source.slice(start, end), after }
  })
}
