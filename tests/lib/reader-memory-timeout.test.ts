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

// Resolve HTTP 200 immediately, then wait for the transport to abort an
// incomplete JSON body. No network, accounts or providers are involved.
function stall() {
  http.mockImplementationOnce(async (_, init) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode("{"))
      init?.signal?.addEventListener("abort", () => {
        stream.error(new DOMException("Request aborted", "AbortError"))
      }, { once: true })
    },
  }), { status: 200, headers: { "Content-Type": "application/json" } }))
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
