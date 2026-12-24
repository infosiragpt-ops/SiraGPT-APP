import type { CitationTable } from "@/lib/chat/reader-notebook"
import type { ReadingLabels } from "./reader-report"
import { checkSpeakerText, MAX_DECK_NOTES, MAX_SPEAKER_CHARS, requireValue } from "./model"

type Source = CitationTable["sources"][number]
type Entry = CitationTable["entries"][number]
type Content = { text: string; part: number; total: number }
type ReadingPage = (
  | { kind: "title"; text: string }
  | ({ kind: "summary" } & Content)
  | ({ kind: "quote"; entry: Entry } & Content)
  | { kind: "sources"; rows: Source[] }
) & { notes: string }

// Conservative em budgets leave room for different font fallbacks on
// Windows and Linux. The split never deletes, trims or reformats a quote.
const split = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null
const clusters = (text: string) => split ? Array.from(split.segment(text), item => item.segment) : Array.from(text)
function cost(char: string) {
  if (char === "\t") return 4
  if (/^[ ilIft.,:;!|']$/.test(char)) return .36
  if (/^[a-z0-9áéíóúüñ]$/i.test(char) && char === char.toLowerCase() && char !== "m" && char !== "w") return .61
  return 1.1
}

export function measure(text: string) {
  return clusters(text).reduce((n, c) => n + cost(c), 0)
}

export function compactLabel(text: string, limit: number) {
  let room = limit
  let out = ""
  for (const cluster of clusters(text)) {
    if ((room -= cost(cluster)) < 0) return out.trimEnd() + "…"
    out += cluster
  }
  return out
}

export function readingParts(text: string, budget = 235): Content[] {
  const letters = clusters(text)
  const parts: string[] = []
  const widths = letters.map(cost)
  let remaining = widths.reduce((sum, n) => sum + n, 0)
  let start = 0
  while (start < letters.length) {
    if (remaining <= budget + 1e-8) { parts.push(letters.slice(start).join("")); break }
    const sections = Math.ceil(remaining / budget)
    const aim = remaining / sections
    // Prefer whole words close to the ideal break. Do not strand a very
    // short final fragment just because the previous slide had room.
    let used = 0, best = Infinity, end = start + 1
    for (let i = start; i < letters.length; i++) {
      used += widths[i]
      if (used > budget + 1e-8) break
      const distance = Math.abs(aim - used)
      const score = distance + (/\s/.test(letters[i]) ? 0 : budget * .085)
      if (score < best) { end = i + 1; best = score }
    }
    parts.push(letters.slice(start, end).join(""))
    for (; start < end; start++) remaining -= widths[start]
  }
  return parts.map((value, index) => ({ text: value, part: index + 1, total: parts.length }))
}

export function sourceDetails(s: Source, l: ReadingLabels) {
  return [l[s.state], ...(s.time ? [l.accessed + " " + s.time.slice(0, 16).replace("T", " ")] : []),
    ...(s.sameAs ? [l.same + " [" + s.sameAs + "]"] : [])].join("   ·   ")
}

function reference(s: Source, l: ReadingLabels) {
  return ["[" + s.number + "] " + s.title, sourceDetails(s, l), s.url,
    ...(s.url !== s.requested ? [l.requested + " · " + s.requested] : [])].join("\n")
}

export function readingPages(table: CitationTable, l: ReadingLabels) {
  const topic = table.topic || l.name
  const pages: ReadingPage[] = [{ kind: "title", text: topic.replace(/\s+/g, " "), notes: topic + "\n\n" + l.guide }]
  if (table.summary) {
    for (const part of readingParts(table.summary.replace(/\r\n?/g, "\n"))) {
      pages.push({ kind: "summary", ...part, notes: l.summary + (part.total > 1 ? " " + part.part + "/" + part.total : "") + "\n\n" + part.text })
    }
  }
  for (const entry of table.entries) {
    const citation = [l.quote + " " + entry.number + "   ·   " + l.passage + " " + entry.passage,
      l.offset + " [" + entry.offset + ", " + entry.end + ")   " + l.offsets,
      entry.text, reference(entry.source, l)].join("\n\n")
    const note = entry.note.replace(/\r\n?/g, "\n")
    const notes = note.trim() ? citation + "\n\n" + l.note + "\n" + note : citation
    for (const part of readingParts(entry.text)) pages.push({ kind: "quote", entry, ...part, notes })
  }

  // Full redirected URLs stay in the presenter notes. Even three very
  // long address pairs must not overrun the per-slide editing limit.
  let rows: Source[] = [], notes = ""
  for (const source of table.sources) {
    const block = reference(source, l)
    if (notes && notes.length + block.length + 2 > MAX_SPEAKER_CHARS) {
      pages.push({ kind: "sources", rows, notes })
      rows = []
      notes = ""
    }
    rows.push(source)
    notes += (notes ? "\n\n" : "") + block
  }
  pages.push({ kind: "sources", rows, notes })
  let total = 0
  for (const page of pages) {
    checkSpeakerText(page.notes)
    total += page.notes.length
  }
  requireValue(pages.length <= 200 && total <= MAX_DECK_NOTES, "limit")
  return pages
}
