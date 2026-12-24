import { MAX_CHAT_INPUT_CHARS } from "@/lib/chat-input-normalize"
import { publicLink, type SourceLink } from "./browser-reader"

// The gateway's default direct-page budget. A lower deployment limit is
// reported with the answer. Multiple links never imply multiple user turns.
export const READER_SELECTION_MAX = 3

export type ReaderCoverage = {
  requested: number
  fetched: number
  partial: number
  skipped: number
}

// Earlier gateways removed queries but left the rest of the address as
// a link. Two different reader numbers for that address are ambiguous.
// Keep them as individual citations, including across missing readings.
export function withheldSourceLinks(sources: readonly unknown[]): Set<number> {
  const withheld = new Set<number>()
  const grouped = new Map<string, { first: number; rows: number[]; ambiguous: boolean }>()
  for (const [index, source] of sources.entries()) {
    if (!source || typeof source !== "object") continue
    if ("urlWithheld" in source && source.urlWithheld === true) {
      withheld.add(index)
      continue
    }
    const n = "readerIndex" in source ? source.readerIndex : null
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > 100) continue
    const url = "url" in source && typeof source.url === "string" && publicLink(source.url)
    if (!url) continue
    const group = grouped.get(url) ?? { first: n, rows: [], ambiguous: false }
    group.rows.push(index)
    if (group.first !== n) group.ambiguous = true
    grouped.set(url, group)
  }
  for (const group of grouped.values()) if (group.ambiguous) for (const row of group.rows) withheld.add(row)
  return withheld
}

// Accept both current SSE frames and older, untyped message metadata.
export function readerCoverage(raw: unknown, sourceCount: number): ReaderCoverage | null {
  if (!raw || typeof raw !== "object") return null
  const { requested, fetched, partial, skipped } = raw as ReaderCoverage
  if (![requested, fetched, partial, skipped].every(n => Number.isSafeInteger(n) && n >= 0)
    || !requested || fetched !== sourceCount || fetched + skipped > requested || partial > fetched) return null
  return { requested, fetched, partial, skipped }
}

export function toggleSource(list: readonly SourceLink[], source: SourceLink): readonly SourceLink[] {
  const url = publicLink(source.url)
  if (!url) return list
  if (list.some(item => item.url === url)) return list.filter(item => item.url !== url)
  if (list.length >= READER_SELECTION_MAX) return list
  const domain = new URL(url).hostname.replace(/^www\./, "")
  return [...list, { url, domain, title: source.title?.trim().slice(0, 240) || domain }]
}

// Match only whole lines written by the reader. Page titles, snippets and
// Markdown from the result stay local and can never become instructions.
export function readSourceLines(input: string): string[] {
  const sources = new Set<string>()
  for (const line of input.split(/\r?\n/)) {
    const value = /^(?:Fuente|Source)[ \t]+(https?:\/\/\S+)[ \t]*$/i.exec(line)?.[1]
    if (value) sources.add(publicLink(value) ?? value)
  }
  return [...sources]
}

export function buildReaderDraft(input: string, links: readonly string[], copy: { one: string; many: string; label: string }):
  { text: string } | { error: "limit" | "invalid" | "length" } {
  const existing = new Set(readSourceLines(input))
  if (!links.length || [...existing].some(url => !publicLink(url))) return { error: "invalid" }
  const added: string[] = []
  for (const link of links) {
    const url = publicLink(link)
    if (!url) return { error: "invalid" }
    if (existing.has(url)) continue
    existing.add(url)
    added.push(copy.label + " " + url)
  }
  if (existing.size > READER_SELECTION_MAX) return { error: "limit" }
  const draft = input.trim() ? input : existing.size > 1 ? copy.many : copy.one
  const text = [draft, ...added].join("\n")
  return text.length <= MAX_CHAT_INPUT_CHARS ? { text } : { error: "length" }
}
