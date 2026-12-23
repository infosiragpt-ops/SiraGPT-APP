import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useReaderTabs } from "@/components/chat/use-reader-tabs"
import api from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"
import { useSavedLinks } from "@/lib/chat/use-saved-links"
import { refreshMemoryStatus, setMemoryStatusCount } from "@/lib/chat/use-memory-status"

const http = vi.fn<typeof fetch>()
const query = { kind: "search", value: "energía solar", site: "example.org", freshness: "day" } as const
const url = "https://example.org/synthetic"
const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

// Deliver the response headers immediately, then wait for the transport to abort an
// incomplete JSON body. No network, accounts or providers are involved.
function stall(status = 200) {
  http.mockImplementationOnce(async (_, init) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode("{"))
      init?.signal?.addEventListener("abort", () => {
        stream.error(new DOMException("Request aborted", "AbortError"))
      }, { once: true })
    },
  }), { status, headers: { "Content-Type": "application/json" } }))
}

function checkRead(index: number, owner: string) {
  const [, init] = http.mock.calls[index]
  expect(init?.method ?? "GET").toBe("GET")
  expect(new Headers(init?.headers).get("X-Memory-Account")).toBe(owner)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  vi.stubGlobal("fetch", http.mockReset())
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("ends a stalled reader query and keeps the exact filters for an explicit retry", async () => {
  stall()
  const { result } = renderHook(() => useReaderTabs())
  act(() => { void result.current.open(query) })
  await tick(17_999)
  expect(result.current.tab.pending).toEqual(query)
  await tick(2)
  expect(result.current.tab.pending).toBeNull()
  expect(result.current.tab.error).toEqual({ key: "timeout", retry: query })
  expect(http).toHaveBeenCalledOnce()
  http.mockResolvedValueOnce(Response.json({ ...query, query: query.value, results: [] }))
  await act(async () => { await result.current.open(result.current.tab.error!.retry!, undefined, "retry") })
  expect(result.current.tab.error).toBeNull()
  expect(result.current.tab.history.entries[0].request).toEqual(query)
  expect(http.mock.calls.map(([, init]) => [init?.method, JSON.parse(String(init?.body))])).toEqual([
    ["POST", query], ["POST", query],
  ])
})

it("stops the last reader immediately without a timeout warning or another request", async () => {
  stall()
  const { result } = renderHook(() => useReaderTabs())
  act(() => { void result.current.open(query) })
  await tick(1)
  act(() => { result.current.stop() })
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await tick(18_001)
  expect(result.current.tab).toMatchObject({ pending: null, error: null, address: "" })
  expect(http).toHaveBeenCalledOnce()
})

it("stops a stalled reader preparation and expires a fresh one before dispatching any search", async () => {
  // Exercise the real preparation path against a synthetic, incomplete GET.
  // No token, session, or server is required.
  vi.mocked(authenticatedFetch.csrfManager.getToken).mockRestore()
  const { result } = renderHook(() => useReaderTabs())
  stall()
  act(() => { void result.current.open(query) })
  await tick(1)
  expect(http).toHaveBeenCalledOnce()
  act(() => { result.current.stop() })
  await tick(1)
  expect(result.current.tab).toMatchObject({ pending: null, error: null })

  stall()
  act(() => { void result.current.open(query) })
  await tick(17_999)
  expect(result.current.tab.pending).toEqual(query)
  await tick(2)
  expect(result.current.tab.error).toEqual({ key: "timeout", retry: query })
  expect(http.mock.calls.map(([address, init]) => [init?.method, String(address)])).toEqual([
    ["GET", expect.stringMatching(/\/auth\/csrf-token$/)],
    ["GET", expect.stringMatching(/\/auth\/csrf-token$/)],
  ])
  expect(http.mock.calls.map(([, init]) => init?.signal?.aborted)).toEqual([true, true])
})

it("stopping a tab does not cancel a shared page read, which still has its own deadline", async () => {
  stall()
  const { result } = renderHook(() => useReaderTabs())
  act(() => { void result.current.open({ kind: "page", value: url }) })
  const other = result.current.readPage(url, new AbortController().signal).catch(error => error)
  await tick(1)
  act(() => { result.current.stop() })
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(false)
  await tick(18_000)
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await expect(other).resolves.toMatchObject({ status: 408 })
  expect(result.current.tab.error).toBeNull()
  expect(http).toHaveBeenCalledOnce()
})

it("returns a saved-link error at ten seconds and only accepts the new owner's list", async () => {
  stall()
  const { result, rerender } = renderHook(owner => useSavedLinks(owner), { initialProps: "owner" })
  await tick(9_999)
  expect(result.current).toBeNull()
  await tick(2)
  expect(result.current).toBe("error")
  expect(http).toHaveBeenCalledOnce()
  http.mockResolvedValueOnce(Response.json({ account: "peer", truncated: false, links: [url] }))
  rerender("peer")
  await tick(0)
  expect(result.current).toMatchObject({ links: [{ url }], truncated: false })
  checkRead(0, "owner")
  checkRead(1, "peer")
})

it("releases the shared memory status flight and preserves the previous confirmed count", async () => {
  stall()
  setMemoryStatusCount(4, "owner")
  const pending = refreshMemoryStatus("owner")
  expect(refreshMemoryStatus("owner")).toBe(pending)
  await tick(30_001)
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await expect(pending).resolves.toMatchObject({ count: 4, active: false, unavailable: true })
  expect(http).toHaveBeenCalledOnce()
  http.mockResolvedValueOnce(Response.json({ stats: { total: 7 } }))
  await expect(refreshMemoryStatus("owner")).resolves.toEqual({ count: 7, active: true, loaded: true })
  checkRead(0, "owner")
  checkRead(1, "owner")
})

it.each(["getMemory", "getMemoryConsolidation"] as const)("bounds the body of %s without additional requests", async method => {
  stall()
  const pending = api[method]("owner").catch(error => error)
  await tick(30_001)
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await expect(pending).resolves.toMatchObject({ status: 408 })
  expect(http).toHaveBeenCalledOnce()
  checkRead(0, "owner")
})

const owner = "dueño-sintético"
const revision = "a".repeat(32)
const entry = { id: "item", text: "Nota de prueba", category: "work" }
const writes = [
  { name: "add", method: "POST", status: 201, path: "/memory", receipt: { entry, created: true },
    send: () => api.addMemoryEntry(entry.text, entry.category, owner) },
  { name: "edit", method: "PATCH", status: 200, path: "/memory/item", receipt: { entry },
    send: () => api.updateMemoryEntry(entry.id, { text: entry.text }, revision, owner) },
  { name: "remove", method: "DELETE", status: 200, path: "/memory/item", receipt: { ok: true },
    send: () => api.deleteMemoryEntry(entry.id, revision, owner) },
  { name: "clear", method: "DELETE", status: 200, path: "/memory",
    receipt: { ok: true, documentCleared: true, contextCleared: true, vectorCleared: true },
    send: () => api.clearMemory(owner) },
  { name: "consolidate", method: "POST", status: 200, path: "/memory/consolidation/run", timeout: 180_000,
    receipt: { ok: true, skipped: "too_few_entries", report: null }, send: () => api.runMemoryConsolidation(owner) },
  { name: "revert", method: "POST", status: 200, path: "/memory/consolidation/a%2Fb/revert",
    receipt: { ok: true, restored: 3, report: { id: "a/b" } }, send: () => api.revertMemoryConsolidation("a/b", owner) },
]

it.each(writes)("releases an unconfirmed $name at its deadline without replaying it", async write => {
  stall(write.status)
  const pending = write.send().catch(error => error)
  await tick((write.timeout ?? 30_000) - 1)
  expect(http).toHaveBeenCalledOnce()
  const [url, init] = http.mock.calls[0]
  expect(String(url).endsWith(write.path)).toBe(true)
  expect(init?.method).toBe(write.method)
  expect(init?.redirect).toBe("error")
  const headers = new Headers(init?.headers)
  expect(headers.get("X-Memory-Account")).toBe(encodeURIComponent(owner))
  expect(headers.get("If-Match")).toBe(write.path.endsWith("/item") ? `"memory-${revision}"` : null)
  expect(init?.signal?.aborted).toBe(false)
  await tick(2)
  expect(init?.signal?.aborted).toBe(true)
  await expect(pending).resolves.toMatchObject({
    status: 408, statusCode: 408, code: "memory_write_unconfirmed",
    errorData: { error: "memory_write_unconfirmed" },
  })
  await tick(60_000)
  expect(http).toHaveBeenCalledOnce()
})

it.each(writes)("keeps the complete $name receipt and clears its deadline", async write => {
  http.mockResolvedValueOnce(Response.json(write.receipt, { status: write.status }))
  await expect(write.send()).resolves.toEqual(write.receipt)
  await tick((write.timeout ?? 30_000) + 1)
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(false)
  expect(http).toHaveBeenCalledOnce()
})

it("expires stalled preparation without sending a clear request", async () => {
  vi.mocked(authenticatedFetch.csrfManager.getToken).mockRestore()
  stall()
  const pending = api.clearMemory(owner).catch(error => error)
  await tick(30_001)
  expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await expect(pending).resolves.toMatchObject({ status: 408 })
  expect(http).toHaveBeenCalledOnce()
  expect(http.mock.calls[0][1]?.method).toBe("GET")
  expect(String(http.mock.calls[0][0])).toMatch(/\/auth\/csrf-token$/)
})

it.each([
  { status: 0, fail: () => Promise.reject(new TypeError("Failed to fetch")) },
  { status: 502, fail: () => Promise.resolve(new Response("{", { status: 201 })) },
])("does not replay an interrupted or malformed receipt ($status)", async ({ status, fail }) => {
  http.mockImplementationOnce(fail)
  await expect(api.addMemoryEntry(entry.text, entry.category, owner)).rejects.toMatchObject({
    status, statusCode: status, code: "memory_write_unconfirmed",
  })
  expect(http).toHaveBeenCalledOnce()
})

it.each([
  { status: 401, data: { error: "unauthorized" }, send: writes[3].send },
  { status: 403, data: { error: "csrf_invalid" }, send: writes[0].send },
  { status: 409, data: { error: "memory_account_changed" }, send: writes[0].send },
  { status: 412, data: { error: "memory_changed" }, send: writes[1].send },
  { status: 429, data: { error: "memory_write_rate_limited" }, send: writes[0].send },
  { status: 500, data: { error: "memory_vector_clear_failed", partial: true, documentCleared: true, vectorCleared: false }, send: writes[3].send },
  { status: 503, data: { error: "memory_clear_unavailable", partial: true }, send: writes[3].send },
  { status: 409, data: { error: "already_reverted" }, send: writes[5].send },
])("preserves the server's memory rejection and partial results ($status)", async ({ status, data, send }) => {
  http.mockResolvedValueOnce(Response.json(data, { status }))
  await expect(send()).rejects.toMatchObject({ status, statusCode: status, code: data.error, errorData: data })
  expect(http).toHaveBeenCalledOnce()
})
