import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import * as clientLogs from "@/lib/client-logs"

const http = vi.fn<typeof fetch>()
let caller: AbortController

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("fetch", http.mockReset())
  caller = new AbortController()
})
afterEach(() => {
  caller.abort()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// Return headers and part of a JSON value. Only the transport's signal
// can interrupt the unfinished body, just as in an interrupted history GET.
function stall(status: number) {
  http.mockImplementationOnce(async (_, init) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('{"partial":'))
      init?.signal?.addEventListener("abort", () => {
        stream.error(new DOMException("Interrupted", "AbortError"))
      }, { once: true })
    },
  }), { status, headers: { "Content-Type": "application/json" } }))
}

describe("paginated chat history", () => {
  function expectReads(page: number, count: number) {
    expect(http).toHaveBeenCalledTimes(count)
    for (const [address, init] of http.mock.calls) {
      expect(String(address).endsWith(`/chats?page=${page}&limit=20`)).toBe(true)
      expect(init?.method ?? "GET").toBe("GET")
      expect(init?.body).toBeUndefined()
    }
  }

  it("interrupts a stalled first-page JSON body and recovers on the next GET", async () => {
    stall(200)
    const result = { chats: [{ id: "chat-a", userId: "owner" }], pagination: { page: 1, limit: 20, total: 1, pages: 1 } }
    http.mockResolvedValueOnce(Response.json(result))
    const pending = apiClient.getChats({ page: 1, limit: 20 })
    await vi.advanceTimersByTimeAsync(29_999)
    expectReads(1, 1)
    expect(http.mock.calls[0][1]?.signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expectReads(1, 2)
    await expect(pending).resolves.toEqual(result)
    await vi.advanceTimersByTimeAsync(30_000)
    expectReads(1, 2)
    expect(http.mock.calls[1][1]?.signal?.aborted).toBe(false)
  })

  it("exhausts the existing GET budget if every continuation stops after headers", async () => {
    // Keep the ordinary exhaustion log out of the HTTP fixture.
    const report = vi.spyOn(clientLogs, "reportClientLog").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
    for (let i = 0; i < 3; i++) stall(200)
    const pending = apiClient.getChats({ page: 2, limit: 20 }).catch(error => error)
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(30_000)
      expect(http.mock.calls[i][1]?.signal?.aborted).toBe(true)
    }
    await expect(pending).resolves.toMatchObject({ status: 408 })
    await vi.advanceTimersByTimeAsync(30_000)
    expectReads(2, 3)
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ method: "GET", status: 408 }))
  })
})

const reads = [
  {
    name: "pending work discovery",
    path: "/chats/chat-a/pending-stream",
    deadline: 12_000,
    read: (signal: AbortSignal) => apiClient.getChatPendingStream("chat-a", signal),
  },
  {
    name: "read-only history",
    path: "/chats/chat-a",
    deadline: 30_000,
    read: (signal: AbortSignal) => apiClient.getChat("chat-a", { readOnly: true, signal }),
  },
  {
    name: "chat work summary",
    path: "/chats/work/summary?ids=chat-a%2Cchat-b",
    deadline: 12_000,
    read: (signal: AbortSignal) => apiClient.getChatWorkSummary(["chat-a", "chat-b"], signal),
  },
]

describe.each(reads)("$name", ({ read, path, deadline }) => {
  function singleRead() {
    expect(http).toHaveBeenCalledOnce()
    const [address, init] = http.mock.calls[0]
    expect(String(address).endsWith(path)).toBe(true)
    expect(init?.method ?? "GET").toBe("GET")
    expect(init?.body).toBeUndefined()
    expect(init).toMatchObject({ cache: "no-store", redirect: "error" })
    return init?.signal
  }

  it.each([200, 503])("bounds a stalled HTTP %s body without dispatching again", async status => {
    stall(status)
    const pending = read(caller.signal).catch(error => error)
    await vi.advanceTimersByTimeAsync(deadline - 1)
    expect(singleRead()?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    expect(singleRead()?.aborted).toBe(true)
    expect(caller.signal.aborted).toBe(false)
    await expect(pending).resolves.toMatchObject({ status: status === 200 ? 408 : status })
    await vi.advanceTimersByTimeAsync(deadline)
    singleRead()
  })

  it("distinguishes a caller cancellation after headers from a timeout", async () => {
    stall(200)
    const pending = read(caller.signal).catch(error => error)
    await vi.advanceTimersByTimeAsync(1)
    expect(singleRead()?.aborted).toBe(false)
    caller.abort()
    await expect(pending).resolves.toMatchObject({ name: "AbortError" })
    await vi.advanceTimersByTimeAsync(deadline)
    expect(singleRead()?.aborted).toBe(true)
  })

  it("releases the deadline and the caller listener after a complete response", async () => {
    const result = { ok: true }
    http.mockResolvedValueOnce(Response.json(result))
    await expect(read(caller.signal)).resolves.toEqual(result)
    caller.abort()
    await vi.advanceTimersByTimeAsync(deadline)
    expect(singleRead()?.aborted).toBe(false)
  })
})
