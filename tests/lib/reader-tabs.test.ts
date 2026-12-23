import { expect, it } from "vitest"
import {
  activateTab, appendTab, comparisonHistory, MAX_READER_TABS, newReaderSession, openArticles, removeTab, stillOpen, updateTab,
  type ReaderSession, type ReaderUpdate,
} from "@/lib/chat/reader-tabs"

const url = "https://example.org/mapa"
const read = { type: "open", request: { kind: "page", value: url } } as const
function success(revision: number, readAt: number, text: string, resolved = url): Extract<ReaderUpdate, { type: "received" }> {
  return { type: "received", revision, readAt,
    response: { kind: "page", url: resolved, title: "Mapa", domain: "example.org", text, truncated: false } }
}
const active = (session: ReaderSession) => session.tabs.find(tab => tab.id === session.active)!

it("reserves a bounded, independent history per tab without reusing closed identities", () => {
  const initial = newReaderSession()
  let state = initial
  for (let i = 0; i < MAX_READER_TABS + 2; i++) state = appendTab(state)
  expect(appendTab(state)).toBe(state)
  expect(state.tabs).toHaveLength(MAX_READER_TABS)
  const last = active(state).id
  const closed = removeTab(state, last)
  expect(closed.active).toBe(last - 1)
  state = appendTab(closed)
  expect(active(state).id).toBe(last + 1)
  expect(updateTab(state, last, read)).toBe(state)
  expect(activateTab(state, last)).toBe(state)
  expect(removeTab(state, last)).toBe(state)
  expect(removeTab(initial, 1)).toBe(initial)
  expect(initial).toEqual(newReaderSession())
})

it("ignores both late success and late failure after replacement, stop or close", () => {
  let state = updateTab(newReaderSession(), 1, read)
  const failure = { type: "failed", revision: 1, key: "timeout" } as const
  for (const branch of [updateTab(state, 1, read), updateTab(state, 1, {type:"stop"}), removeTab(appendTab(state), 1)]) {
    expect(updateTab(branch, 1, success(1, 1, "late"))).toBe(branch)
    expect(updateTab(branch, 1, failure)).toBe(branch)
  }
  state = updateTab(state, 1, success(1, 1, "complete"))
  expect(updateTab(state, 1, failure)).toBe(state)
  expect(updateTab(state, 1, success(1, 2, "duplicate"))).toBe(state)
})

it("does not focus a background result or erase an address edited during a fetch", () => {
  let state = updateTab(newReaderSession(), 1, read)
  state = updateTab(state, 1, { type: "input", address: "Nuevo borrador" })
  state = appendTab(state)
  state = updateTab(state, 2, { type: "edit", draft: { site: "www.example.org", freshness: "week" } })
  state = updateTab(state, 2, { type: "invalidSite" })
  const second = active(state)
  state = updateTab(state, 1, success(1, 50, "background"))
  expect(active(state)).toBe(second)
  state = activateTab(state, 1)
  expect(active(state).address).toEqual("Nuevo borrador")
  expect(active(state).history.entries[0].data).toMatchObject({ text: "background" })
  expect(active(state).siteError).toBe(false)
  expect(active(activateTab(state, 2))).toMatchObject({ siteError: true, draft: { freshness: "week", site: "www.example.org" } })
})

it("keeps the latest filter edits on Stop but Escape restores the committed address and scope", () => {
  const page = updateTab(updateTab(newReaderSession(), 1, read), 1, success(1, 5, "Atlas"))
  const request = { kind: "search", value: "mapas", site: "example.org", freshness: "day" } as const
  const draft = { site: "otro.example.org", freshness: "month" } as const
  let state = updateTab(page, 1, { type: "open", request })
  state = updateTab(state, 1, { type: "input", address: "otra consulta" })
  state = updateTab(state, 1, { type: "edit", draft })
  const stopped = updateTab(state, 1, { type: "stop" })
  expect(active(stopped)).toMatchObject({ address: "otra consulta", draft, pending: null })
  expect(updateTab(stopped, 1, { type: "failed", revision: 2, key: "timeout" })).toBe(stopped)
  const escaped = updateTab(state, 1, { type: "stop", discardDraft: true })
  expect(active(escaped)).toMatchObject({ address: url, draft: null, pending: null })
  expect(active(escaped).history).toBe(active(page).history)
})

it("compares across open tabs by access time, independently of tab order", () => {
  let state = appendTab(newReaderSession())
  for (const id of [2, 1]) {
    state = updateTab(state, id, read)
    state = updateTab(state, id, success(1, 60 - id, "v" + id))
  }
  expect(comparisonHistory(state).entries.map(entry => entry.readAt)).toEqual([58, 59])
  expect(comparisonHistory(removeTab(state, 1)).entries.map(entry => entry.readAt)).toEqual([58])
  expect(active(state).history.index).toBe(0)
  expect(active(state).history.entries).toHaveLength(1)
})

it("reopening history while pending cancels just that navigation and preserves the original scope", () => {
  const request = { kind: "search", value: "mapa", site: "example.org", freshness: "week" } as const
  const result = { kind: "search", query: request.value, results: [] } as const
  let state = updateTab(newReaderSession(), 1, { type: "open", request })
  state = updateTab(state, 1, { type: "received", revision: 1, readAt: 2, response: { ...result, results: [] } })
  expect(active(state).error?.retry).toEqual(request)
  state = updateTab(state, 1, { type: "open", request })
  state = updateTab(state, 1, { type: "received", revision: 2, readAt: 3,
    response: { ...result, results: [], site: request.site, freshness: request.freshness } })
  expect(active(state).history.entries[0].request).toEqual(request)
  state = updateTab(state, 1, read)
  state = updateTab(state, 1, { type: "visit", index: 0 })
  expect(updateTab(state, 1, success(3, 50, "late"))).toBe(state)
  expect(active(state).pending).toBeNull()
  expect(active(state).address).toEqual(request.value)
})

it("limits local search to current settled articles and rejects stale ordinals even on the same URL", () => {
  let state = updateTab(updateTab(newReaderSession(), 1, read), 1, success(1, 1, "Primera"))
  const [article] = openArticles(state)
  expect(stillOpen(state, article)).toBe(true)
  const second = appendTab(state)
  expect(openArticles(second)).toEqual([article])
  expect(openArticles(removeTab(second, article.id))).toEqual([])
  state = updateTab(state, 1, read)
  expect(openArticles(state)).toEqual([])
  const failed = updateTab(state, 1, { type: "failed", revision: 2, key: "failure" })
  expect(stillOpen(failed, article)).toBe(false)
  state = updateTab(state, 1, success(2, 2, "Segunda"))
  expect(stillOpen(state, article)).toBe(false)
  const next = { kind: "page", value: "https://example.org/b" } as const
  state = updateTab(state, 1, { type: "open", request: next })
  state = updateTab(state, 1, success(3, 3, "Tercera", next.value))
  state = updateTab(state, 1, { type: "input", address: "mi borrador" })
  expect(openArticles(state).map(item => item.data.text)).toEqual(["Tercera"])
  expect(openArticles(updateTab(state, 1, { type: "visit", index: 0 })).map(item => item.data.text)).toEqual(["Segunda"])
})

it("retains a redirect origin only on an explicit refresh of the same destination", () => {
  const final = "https://archive.example.org/data?year=2024"
  const other = "https://archive.example.org/data?year=2025"
  const loaded = updateTab(updateTab(newReaderSession(), 1, read), 1, success(1, 1, "First", final))
  const refresh = (nextUrl: string, explicit: boolean) => {
    const pending = updateTab(loaded, 1, { type: "open", request: { kind: "page", value: final } })
    const reply = success(2, 2, "Latest", nextUrl)
    return active(updateTab(pending, 1, { ...reply, refresh: explicit })).history.entries
  }
  const same = refresh(final, true)
  expect(same).toHaveLength(1)
  expect(same[0]).toMatchObject({ redirectedFrom: url, request: { value: final }, data: { text: "Latest" } })
  const direct = refresh(final, false)
  expect(direct).toHaveLength(2)
  expect(direct[0].redirectedFrom).toBe(url)
  expect(direct[1].redirectedFrom).toBeUndefined()
  const second = refresh(other, true)
  expect(second).toHaveLength(2)
  expect(second[1]).toMatchObject({ redirectedFrom: final, request: { value: other }, data: { text: "Latest" } })
})
