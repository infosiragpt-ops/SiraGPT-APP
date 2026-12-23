import { checkText, requireValue } from "../documents/model"
import {
  parseReaderAddress, browserSourceAddress, READER_FRESHNESS, readerSite, validateSearchResults,
  type ReaderEntry, type ReaderRequest, type SourceLink,
} from "./browser-reader"
import {
  addQuote, quotedText, freshNotebook, PASSAGE_LIMIT, QUOTE_LIMIT, SUMMARY_LIMIT, TOPIC_LIMIT,
  type Notebook, type Reading,
} from "./reader-notebook"
import { READER_SELECTION_MAX } from "./reader-sources"
import { MAX_READER_TABS, type ReaderSession } from "./reader-tabs"

const MAX_BYTES = 1_500_000
export const COPY_LIFETIME = 7 * 24 * 60 * 60 * 1000

export type ReaderCopy = {
  savedAt: number
  active: number
  tabs: { entry: ReaderEntry; scroll: number }[]
  selected: SourceLink[]
  book: Notebook
}

function text(value: string, limit: number) {
  requireValue(typeof value === "string")
  checkText(value, limit)
  requireValue(!/[\u202a-\u202e\u2066-\u2069]/.test(value))
  return value
}

function address(value: string) {
  requireValue(value && browserSourceAddress(value) === value)
  return value
}

function source(item: SourceLink) {
  const url = address(item.url)
  const domain = new URL(url).hostname.replace(/^www\./, "")
  return { url, domain, title: text(item.title, 240) || domain }
}

function timestamp(value: number | undefined, latest: number): number {
  requireValue(typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= latest)
  return value
}

function restoreRequest(data: ReaderRequest) {
  const request = parseReaderAddress(data.value)
  requireValue(request && request.kind === data.kind && request.value === data.value)
  if (data.kind === "search" && request.kind === "search") {
    if (data.site !== undefined) {
      requireValue(typeof data.site === "string" && readerSite(data.site) === data.site)
      request.site = data.site
    }
    if (data.freshness !== undefined) {
      requireValue(READER_FRESHNESS.includes(data.freshness))
      request.freshness = data.freshness
    }
  }
  return request
}

function restoreEntry(entry: ReaderEntry, savedAt: number): ReaderEntry {
  const request = restoreRequest(entry.request)
  const readAt = timestamp(entry.readAt, savedAt)
  const page = entry.data
  if (request.kind === "search") {
    const data = validateSearchResults(request, page)
    requireValue(data && page.kind === "search" && page.results.length === data.results.length)
    for (const row of data.results) address(row.url)
    return { request, readAt, savedAt, data }
  }
  requireValue(page.kind === "page" && page.url === request.value && typeof page.truncated === "boolean")
  const data = { ...source(page), kind: page.kind, text: text(page.text, 36_000), truncated: page.truncated }
  return { request, readAt, savedAt, data }
}

function restoreReading(item: Reading, savedAt: number): Reading {
  const requested = address(item.requested)
  const readAt = timestamp(item.readAt, savedAt)
  requireValue(typeof item.partial === "boolean")
  requireValue(Array.isArray(item.passages) && item.passages.length && item.passages.length <= 600)
  let end = 0
  const passages = item.passages.map((row, index) => {
    const start = row.start
    const value = text(row.text, PASSAGE_LIMIT)
    requireValue(row.index === index && Number.isSafeInteger(start) && start >= end && value.trim())
    end = start + value.length
    requireValue(end <= 36_000)
    return Object.freeze({ index, start, text: value })
  })
  return Object.freeze({ ...source(item), requested, readAt, partial: item.partial, passages: Object.freeze(passages) })
}

function wire(copy: ReaderCopy) {
  const { savedAt, active, selected, tabs, book } = copy
  return {
    version: 1, savedAt, active, selected, readings: book.readings, topic: book.topic, summary: book.summary,
    // Reference only the links already selected and disclosed at save.
    // 1..N is the selected origin, 0 an undisclosed redirect. Missing on
    // direct requests and legacy copies. Never serialize the origin here.
    tabs: tabs.map(({ entry, scroll }) => {
      const { redirectedFrom, unlinkedRedirect, ...visible } = entry
      const sourceNumber = redirectedFrom ? selected.findIndex(item => item.url === redirectedFrom) + 1
        : unlinkedRedirect ? 0 : undefined
      return { entry: visible, scroll, sourceNumber }
    }),
    // Refer to each capture once. Exact source identity and offsets matter,
    // especially with repeated quotations or redirects to the same page.
    quotes: book.quotes.map(quote => {
      const { reading, index, from, to, note } = quote
      return { requested: reading.requested, index, from, to, note,
        excerpt: quotedText(quote), offset: reading.passages[index].start + from }
    }),
  }
}

function normalize(value: ReturnType<typeof wire>, now: number): ReaderCopy {
  requireValue(value.version === 1)
  const savedAt = timestamp(value.savedAt, now)
  requireValue(now - savedAt < COPY_LIFETIME)
  requireValue(Array.isArray(value.tabs) && value.tabs.length <= MAX_READER_TABS)
  const active = value.active
  requireValue(Number.isInteger(active) && active >= 0 && active < Math.max(1, value.tabs.length))
  requireValue(Array.isArray(value.selected) && value.selected.length <= READER_SELECTION_MAX)
  const selected = value.selected.map(source)
  const tabs = value.tabs.map(({ entry, scroll, sourceNumber }) => {
    requireValue(Number.isSafeInteger(scroll) && scroll >= 0 && scroll <= 10_000_000)
    const restored = restoreEntry(entry, savedAt)
    if (sourceNumber !== undefined) {
      requireValue(restored.request.kind === "page" && Number.isSafeInteger(sourceNumber) &&
        sourceNumber >= 0 && sourceNumber <= selected.length)
      if (sourceNumber === 0) restored.unlinkedRedirect = true
      else {
        const origin = selected[sourceNumber - 1].url
        requireValue(origin !== restored.request.value)
        restored.redirectedFrom = origin
      }
    }
    return { entry: restored, scroll }
  })
  requireValue(tabs.length || selected.length)
  const links = new Set(selected.map(item => item.url))
  requireValue(links.size === selected.length)
  requireValue(Array.isArray(value.readings) && value.readings.length <= selected.length)
  const readings = value.readings.map(item => {
    const reading = restoreReading(item, savedAt)
    requireValue(links.delete(reading.requested))
    return reading
  })
  let book: Notebook = {
    ...freshNotebook(), readings, topic: text(value.topic, TOPIC_LIMIT), summary: text(value.summary, SUMMARY_LIMIT),
  }
  requireValue(Array.isArray(value.quotes) && value.quotes.length <= QUOTE_LIMIT)
  for (const row of value.quotes) {
    const reading = readings.find(item => item.requested === row.requested)
    requireValue(reading)
    const quote = { reading, index: row.index, from: row.from, to: row.to, note: row.note }
    requireValue(quotedText(quote) === row.excerpt && reading.passages[row.index].start + row.from === row.offset)
    book = addQuote(book, quote)
  }
  requireValue(book.quotes.length === value.quotes.length)
  return { savedAt, active, selected, tabs, book }
}

function checkSize(data: string) {
  requireValue(typeof data === "string" && data.length <= MAX_BYTES && new TextEncoder().encode(data).length <= MAX_BYTES)
}

export function decodeReaderCopy(data: string, now = Date.now()) {
  checkSize(data)
  return normalize(JSON.parse(data), now)
}

// Persist only the last successful, visible result in each tab. No draft
// addresses, request errors, authentication state or earlier history.
export function encodeReaderCopy(session: ReaderSession, selected: readonly SourceLink[], book: Notebook,
  scroll: WeakMap<ReaderEntry, number>, savedAt = Date.now()) {
  const tabs: ReaderCopy["tabs"] = []
  let active = 0
  for (const tab of session.tabs) {
    const entry = tab.history.entries[tab.history.index]
    if (!entry) continue
    if (tab.id === session.active) active = tabs.length
    tabs.push({ entry, scroll: Math.max(0, Math.round(scroll.get(entry) || 0)) })
  }
  const copy = normalize(wire({ tabs, selected: [...selected], book, savedAt, active }), savedAt)
  const data = JSON.stringify(wire(copy))
  checkSize(data)
  return { data, copy }
}
