import { checkText, requireValue } from "../documents/model"
import { publicLink, type ReaderResponse, type SourceLink } from "./browser-reader"
import { folded } from "./find-in-page"
import { READER_SELECTION_MAX } from "./reader-sources"

export const QUOTE_LIMIT = 12
export const NOTE_LIMIT = 1000
export const SUMMARY_LIMIT = 3000
export const TOPIC_LIMIT = 120
export const PASSAGE_LIMIT = 700
export const MAX_PASSAGES = 600

export type Passage = Readonly<{ index: number; start: number; text: string }>
export type Reading = Readonly<SourceLink & {
  requested: string; readAt: number; partial: boolean; passages: readonly Passage[]
}>
export type Quotation = Readonly<{
  reading: Reading; index: number; from: number; to: number; note: string
}>
export type Notebook = Readonly<{
  readings: readonly Reading[]; quotes: readonly Quotation[]; topic: string; summary: string
}>

export function freshNotebook(): Notebook {
  return { readings: [], quotes: [], topic: "", summary: "" }
}

function verifyText(value: string, limit: number) {
  requireValue(typeof value === "string")
  checkText(value, limit)
  requireValue(!/[\u202a-\u202e\u2066-\u2069]/.test(value), "unsafe")
}

function exactUrl(url: string) {
  requireValue(publicLink(url) === url && !!url, "unsafe")
  return url
}

// Segments are direct slices of the reader response. Bound a pathological
// single line and keep a locator for repeated passages, including after
// filtering. No Markdown evaluation, substring searches or guessed citations.
export function captureReading(requested: string, page: ReaderResponse, readAt: number): Reading {
  exactUrl(requested)
  requireValue(page?.kind === "page" && typeof page.truncated === "boolean")
  requireValue(Number.isSafeInteger(readAt) && readAt > 0 && Number.isFinite(new Date(readAt).getTime()))
  const url = exactUrl(page.url)
  const domain = new URL(url).hostname.replace(/^www\./, "")
  verifyText(page.title, 240)
  verifyText(page.text, 36000)
  const title = page.title.replace(/\s+/g, " ").trim() || domain
  const passages: Passage[] = []
  let partial = page.truncated
  outer: for (const match of page.text.matchAll(/[^\r\n]+/g)) {
    const raw = match[0]
    const line = raw.trimEnd()
    let offset = 0
    while (offset < line.length) {
      if (passages.length >= MAX_PASSAGES) { partial = true; break outer }
      const rest = line.slice(offset)
      offset += rest.length - rest.trimStart().length
      const start = match.index! + offset
      let end = Math.min(line.length, offset + PASSAGE_LIMIT)
      if (end < line.length) {
        const at = line.lastIndexOf(" ", end)
        if (at >= offset + PASSAGE_LIMIT / 2) end = at
        if (/[\ud800-\udbff]/.test(line[end - 1])) end--
      }
      const text = line.slice(offset, end)
      passages.push(Object.freeze({ index: passages.length, start, text }))
      offset = end
    }
  }
  requireValue(passages.length, "noContent")
  return Object.freeze({ requested, url, title, domain, partial, readAt, passages: Object.freeze(passages) })
}

export function readingFor(book: Notebook, source: SourceLink) {
  return book.readings.find(page => page.requested === source.url)
}

export function storeReading(book: Notebook, reading: Reading): Notebook {
  // A retry of an unavailable page must not move existing quotation anchors.
  if (book.readings.some(page => page.requested === reading.requested) || book.readings.length >= READER_SELECTION_MAX) return book
  return { ...book, readings: [...book.readings, reading] }
}

export function forgetReading(book: Notebook, url: string): Notebook {
  return {
    ...book, readings: book.readings.filter(page => page.requested !== url),
    quotes: book.quotes.filter(quote => quote.reading.requested !== url),
  }
}

export function passageKey(quote: Quotation) {
  return JSON.stringify([quote.reading.requested, quote.index, quote.from, quote.to])
}

export function quotedText(quote: Quotation) {
  const { reading, index, from, to } = quote
  const passage = reading.passages[index]
  requireValue(Number.isInteger(index) && passage?.index === index)
  requireValue(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < to && to <= passage.text.length)
  const text = passage.text.slice(from, to)
  verifyText(text, PASSAGE_LIMIT)
  requireValue(text.trim(), "noContent")
  return text
}

export function addQuote(book: Notebook, quote: Quotation): Notebook {
  requireValue(book.readings.includes(quote.reading))
  quotedText(quote)
  verifyText(quote.note, NOTE_LIMIT)
  const key = passageKey(quote)
  if (book.quotes.some(item => passageKey(item) === key)) return book
  requireValue(book.quotes.length < QUOTE_LIMIT, "limit")
  return { ...book, quotes: [...book.quotes, quote] }
}

export function filterPassages(reading: Reading, query: string) {
  const key = folded(query).trim()
  return key ? reading.passages.filter(row => folded(row.text).includes(key)) : reading.passages
}

export function citationTable(book: Notebook, selected: readonly SourceLink[]) {
  verifyText(book.topic, TOPIC_LIMIT)
  verifyText(book.summary, SUMMARY_LIMIT)
  requireValue(selected.length && selected.length <= READER_SELECTION_MAX)
  requireValue(new Set(selected.map(item => exactUrl(item.url))).size === selected.length)
  requireValue(book.quotes.length && book.quotes.length <= QUOTE_LIMIT)
  requireValue(new Set(book.quotes.map(passageKey)).size === book.quotes.length)
  const endpoints = new Map<string, number>()
  const sources = selected.map((source, i) => {
    const reading = readingFor(book, source)
    const number = i + 1
    const url = reading ? exactUrl(reading.url) : source.url
    const sameAs = reading && endpoints.get(url)
    if (reading && !sameAs) endpoints.set(url, number)
    return {
      number, requested: source.url, url, sameAs,
      title: reading?.title ?? new URL(source.url).hostname,
      state: !reading ? "missing" : reading.partial ? "partial" : "read",
      time: reading ? new Date(reading.readAt).toISOString() : "",
    } as const
  })
  const entries = book.quotes.map((quote, i) => {
    const source = selected.findIndex(item => item.url === quote.reading.requested)
    requireValue(source >= 0 && readingFor(book, selected[source]) === quote.reading)
    verifyText(quote.note, NOTE_LIMIT)
    const text = quotedText(quote)
    const offset = quote.reading.passages[quote.index].start + quote.from
    return {
      number: i + 1, source: sources[source], passage: quote.index + 1,
      offset, end: offset + text.length, text, note: quote.note,
    }
  })
  return { topic: book.topic.trim(), summary: book.summary.trim(), sources, entries, unique: endpoints.size }
}

export type CitationTable = ReturnType<typeof citationTable>
