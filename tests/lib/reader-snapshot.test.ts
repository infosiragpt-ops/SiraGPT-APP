import { expect, it } from "vitest"
import { captureReading, citationTable, freshNotebook, addQuote, storeReading } from "@/lib/chat/reader-notebook"
import { COPY_LIFETIME, decodeReaderCopy, encodeReaderCopy } from "@/lib/chat/reader-snapshot"
import { appendTab, comparisonHistory, newReaderSession, resumeReading, updateTab } from "@/lib/chat/reader-tabs"
import type { ReaderEntry } from "@/lib/chat/browser-reader"

const now = 1_800_000_000_000
const source = { url: "https://example.org/estudio", domain: "example.org", title: "Estudio" }
const page = { ...source, kind: "page" as const, truncated: true, text: "Dato repetido\nDato repetido\nAnexo" }
const search = { kind: "search" as const, value: "medición ejemplo", site: "example.org", freshness: "month" as const }
const visit = { kind: "page" as const, value: source.url }

it("leaves edits retained after recovery out of a saved reader copy", () => {
  let state = updateTab(newReaderSession(), 1, { type: "open", request: search })
  state = updateTab(state, 1, { type: "failed", revision: 1, key: "timeout" })
  state = updateTab(state, 1, { type: "input", address: "unsent draft" })
  state = updateTab(state, 1, { type: "edit", draft: { site: "unsent.example.org" } })
  state = updateTab(state, 1, { type: "open", request: search, recover: true })
  state = updateTab(state, 1, { type: "received", revision: 2, readAt: now - 1,
    response: { kind: "search", query: search.value, site: search.site, freshness: search.freshness, results: [] } })
  expect(state.tabs[0]).toMatchObject({ editsKept: true, address: "unsent draft", draft: { site: "unsent.example.org" } })
  const { data, copy } = encodeReaderCopy(state, [], freshNotebook(), new WeakMap(), now)
  expect(copy.tabs[0].entry.request).toEqual(search)
  expect(data).not.toMatch(/unsent|editsKept/)
})

function saved() {
  let state = newReaderSession()
  state = updateTab(state, 1, { type: "open", request: visit })
  state = updateTab(state, 1, { type: "received", revision: 1, response: { ...page, text: "old history" }, readAt: now - 3 })
  state = updateTab(state, 1, { type: "open", request: search })
  state = updateTab(state, 1, { type: "received", revision: 2, readAt: now - 2,
    response: { kind: "search", site: search.site, freshness: search.freshness, query: search.value,
      results: [{ ...source, snippet: "Resumen" }] } })
  state = updateTab(state, 1, { type: "input", address: "private unsent address" })
  state = appendTab(state)
  state = updateTab(state, 2, { type: "input", address: "empty tab draft" })
  state = appendTab(state)
  state = updateTab(state, 3, { type: "open", request: visit })
  state = updateTab(state, 3, { type: "received", revision: 1, readAt: now - 1, response: page })
  const reading = captureReading(source.url, page, now - 1)
  const book = addQuote(storeReading({ ...freshNotebook(), topic: "Datos", summary: "Mi síntesis" }, reading),
    { reading, from: 5, to: 13, index: 1, note: "Mi nota" })
  const scroll = new WeakMap<ReaderEntry, number>()
  scroll.set(state.tabs[2].history.entries[0], 432.2)
  return { ...encodeReaderCopy(state, [source], book, scroll, now), state, book }
}

it("copies visible results, active tab, filters, notes and exact quotation identity, never unsent input", () => {
  const { data, state, book } = saved()
  expect(data).not.toMatch(/old history|private unsent address|empty tab draft|retry|pending/)
  const copy = decodeReaderCopy(data, now + COPY_LIFETIME - 1)
  expect(copy.active).toBe(1)
  expect(copy.tabs).toHaveLength(2)
  expect(copy.tabs[0].entry.request).toEqual(search)
  expect(copy.tabs[1]).toMatchObject({ scroll: 432, entry: { readAt: now - 1, savedAt: now } })
  expect(copy.book.quotes[0].reading).toBe(copy.book.readings[0])
  expect(citationTable(copy.book, copy.selected)).toEqual(citationTable(book, [source]))
  const restored = resumeReading(state, copy.tabs.map(tab => tab.entry), copy.active)
  expect(restored.tabs.map(tab => tab.id)).toEqual([4, 5])
  expect(restored.active).toBe(5)
  expect(restored.tabs.every(tab => !tab.pending && tab.history.entries.length === 1)).toBe(true)
  expect(updateTab(restored, 3, { type: "failed", revision: 1, key: "timeout" })).toBe(restored)
  expect(resumeReading(restored, [copy.tabs[0].entry], 3)).toBe(restored)
})

it("rejects stale, private, damaged or cross-source data before rendering a stored result", () => {
  const { data } = saved()
  expect(() => decodeReaderCopy(data, now + COPY_LIFETIME)).toThrow()
  expect(() => decodeReaderCopy(data, now - 1)).toThrow()
  const raw = JSON.parse(data)
  for (const mutate of [
    () => { raw.active = 9 },
    () => { raw.tabs[0].sourceNumber = 1 }, // search, not a page
    () => { raw.tabs[1].sourceNumber = 1 }, // self-redirect
    () => { raw.tabs[1].sourceNumber = 2 },
    () => { raw.tabs[1].sourceNumber = -1 },
    () => { raw.tabs[1].sourceNumber = 0.5 },
    () => { raw.tabs[1].sourceNumber = "0" },
    () => { raw.tabs[1].entry.data.url = "https://example.org/other" },
    () => { raw.selected[0].url = "http://localhost/hidden" },
    () => { raw.tabs[0].entry.data.results[0].url = "https://example.org/path?token=fictitious" },
    () => { raw.tabs[0].entry.request.site = "another.org" },
    () => { raw.tabs[0].entry.request.freshness = "forever" },
    () => { raw.tabs[0].entry.request.value = "fake@example.org" },
    () => { raw.quotes[0].requested = "https://another.org/" },
    () => { raw.quotes[0].to = 900 },
    () => { raw.tabs[0].entry.data.results[0].url = "https://example.org/magic-link/123" },
    () => { raw.selected[0].url = "https://example.org/path?session=fictitious" },
    () => { raw.quotes[0].index = 0 }, // identical excerpt, different location
    () => { raw.quotes[0].from = 6 },
    () => { raw.readings[0].passages[1].text = "Dato diferente" },
    () => { raw.tabs[1].scroll = -1 },
    () => { raw.quotes.push({ ...raw.quotes[0] }) },
    () => { raw.quotes[0].note = "\u0000" },
    () => { raw.readings[0].passages[1].start = 0 },
    () => { raw.readings[0].readAt = now + 1 },
    () => { raw.summary = "n".repeat(3001) },
    () => { raw.selected.push({ ...source }) },
  ]) {
    mutate()
    expect(() => decodeReaderCopy(JSON.stringify(raw), now)).toThrow()
    Object.assign(raw, JSON.parse(data))
  }
})


it("keeps a source list even with all tabs closed and refuses an empty copy", () => {
  const state = newReaderSession()
  const book = freshNotebook()
  expect(() => encodeReaderCopy(state, [], book, new WeakMap(), now)).toThrow()
  const { data } = encodeReaderCopy(state, [source], book, new WeakMap(), now)
  const copy = decodeReaderCopy(data, now)
  expect(copy).toEqual({ savedAt: now, active: 0, tabs: [], selected: [source], book })
  const restored = resumeReading(state, [], 0)
  expect(restored.active).not.toBe(state.active)
  expect(restored.tabs[0].history.entries).toHaveLength(0)
})

it("keeps a redirect origin in this visit only and reloads the visible destination from a saved tab", () => {
  const original = "https://indice.example.org/informe?mes=6"
  const pending = updateTab(newReaderSession(), 1, { type: "open", request: { kind: "page", value: original } })
  const state = updateTab(pending, 1, { type: "received", revision: 1, readAt: now - 1, response: page })
  expect(state.tabs[0].history.entries[0]).toMatchObject({ redirectedFrom: original, request: visit })
  const { data } = encodeReaderCopy(state, [], freshNotebook(), new WeakMap(), now)
  expect(data).not.toContain(original)
  expect(data).not.toContain("redirectedFrom")
  const [tab] = decodeReaderCopy(data, now).tabs
  expect(tab.entry.request).toEqual(visit)
  expect(tab.entry.data).toEqual(page)
  expect(tab.entry.redirectedFrom).toBeUndefined()
})

it("only links a copied tab to an already selected origin and never infers one from the final URL", () => {
  const origin = { ...source, url: "https://indice.example.org/informe?mes=6" }
  const pending = updateTab(newReaderSession(), 1, { type: "open", request: { kind: "page", value: origin.url } })
  const state = updateTab(pending, 1, { type: "received", revision: 1, readAt: now - 1, response: page })
  const encode = (session: typeof state, selected: typeof source[]) =>
    encodeReaderCopy(session, selected, freshNotebook(), new WeakMap(), now).data
  const chosen = encode(state, [source, origin])
  expect(chosen.split(origin.url)).toHaveLength(2)
  expect(chosen).not.toContain("redirectedFrom")
  const row = decodeReaderCopy(chosen, now).tabs[0].entry
  expect(row).toMatchObject({ redirectedFrom: origin.url, request: visit, data: page })
  const restored = resumeReading(state, [row], 0)
  const without = encode(restored, [source])
  expect(without).not.toContain(origin.url)
  const unlinked = decodeReaderCopy(without, now).tabs[0].entry
  expect(unlinked.redirectedFrom).toBeUndefined()
  expect(unlinked.data).toEqual(page)
  const again = resumeReading(restored, [unlinked], 0)
  expect(comparisonHistory(again).entries).toEqual([])
  expect(encode(again, [source])).toBe(without)
  const legacy = JSON.parse(chosen)
  delete legacy.tabs[0].sourceNumber
  expect(decodeReaderCopy(JSON.stringify(legacy), now).tabs[0].entry.redirectedFrom).toBeUndefined()
})
