import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import api from "@/lib/api"
import { authenticatedFetch, invalidateAuthSession } from "@/lib/authenticated-fetch"

const intent = { expectedVersion: 2, requestId: "8f2f5af7-cc6e-4702-9f91-92a815639974" }
const transport = vi.fn<typeof fetch>()
const query = "/files/notes/versions?restoreRequestId=" + intent.requestId
const stalled: { signal: AbortSignal; release: () => void }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  vi.stubGlobal("fetch", transport.mockReset())
})
afterEach(() => {
  for (const call of stalled.splice(0)) call.release()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// The browser resolves fetch() on headers. It can then wait indefinitely
// for more bytes of the same response, until the request signal is aborted.
function partial(status: number, init?: RequestInit) {
  const signal = init?.signal
  if (!signal) throw Error("Expected a cancellable request")
  return new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('{"version":'))
      const abort = () => stream.error(new DOMException("timeout", "AbortError"))
      signal.addEventListener("abort", abort, { once: true })
      stalled.push({ signal, release: () => stream.error(new Error("fixture closed")) })
    },
  }), { status, headers: { "Content-Type": "application/json" } })
}

describe("Version restore transport", () => {
  it.each([401, 409, 500, 503])("preserves a definite HTTP %s and sends the expected revision once", async status => {
    transport.mockResolvedValueOnce(Response.json({ code: "fixture" }, { status }))
    await expect(api.restoreFileVersion("notes", "v1", intent)).rejects.toMatchObject({ status })
    expect(transport).toHaveBeenCalledOnce()
    const [url, init] = transport.mock.calls[0]
    expect(String(url)).toMatch(/\/files\/notes\/versions\/v1\/restore$/)
    expect(init?.method).toEqual("POST")
    expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(intent.requestId)
    expect(JSON.parse(String(init?.body))).toEqual(intent)
  })

  it.each([201, 409, 500, 503])("ends an incomplete HTTP %s body without dispatching a second restore", async status => {
    transport.mockImplementationOnce(async (_, init) => partial(status, init))
    let outcome: number | string = "pending"
    const pending = api.restoreFileVersion("notes", "v1", intent).then(
      () => { outcome = "success" }, e => { outcome = e.status ?? "error" },
    )
    await vi.advanceTimersByTimeAsync(29_999)
    expect(transport).toHaveBeenCalledOnce()
    expect(outcome).toBe("pending")
    await vi.advanceTimersByTimeAsync(2)
    expect(stalled[0].signal.aborted).toBe(true)
    expect(outcome).toBe(status === 201 ? 408 : status)
    await pending
    expect(transport).toHaveBeenCalledOnce()
  })

  it("repeats only the exact receipt GET after a truncated response", async () => {
    const list = { fileId: "notes", latestVersion: 2, versions: [], restoreReceipt: null }
    transport.mockImplementationOnce(async (_, init) => partial(200, init))
      .mockResolvedValueOnce(Response.json(list))
    const pending = api.getFileVersions("notes", intent.requestId).catch(error => error)
    await vi.advanceTimersByTimeAsync(30_001)
    expect(stalled[0].signal.aborted).toBe(true)
    await expect(pending).resolves.toEqual(list)
    expect(transport.mock.calls.map(([url, init]) => [init?.method || "GET", String(url).endsWith(query)]))
      .toEqual([["GET", true], ["GET", true]])
  })

  it("releases all stalled history reads after the existing bounded retries", async () => {
    transport.mockImplementation(async (_, init) => partial(200, init))
    let outcome: number | string = "pending"
    const pending = api.getFileVersions("notes").then(() => { outcome = "success" }, e => { outcome = e.status })
    await vi.advanceTimersByTimeAsync(90_001)
    expect(outcome).toBe(408)
    await pending
    expect(stalled.map(({ signal }) => signal.aborted)).toEqual([true, true, true])
    expect(transport).toHaveBeenCalledTimes(3)
  })

  it("does not retry the receipt for a new session", async () => {
    transport.mockImplementationOnce(async (_, init) => partial(200, init))
    const pending = api.getFileVersions("notes", intent.requestId).catch(error => error)
    await vi.advanceTimersByTimeAsync(1)
    invalidateAuthSession()
    await vi.advanceTimersByTimeAsync(30_001)
    expect(stalled[0].signal.aborted).toBe(true)
    await expect(pending).resolves.toMatchObject({ status: 401 })
    expect(transport).toHaveBeenCalledOnce()
  })

  it("continues to respect Retry-After for history reads", async () => {
    const list = { fileId: "notes", latestVersion: 0, versions: [] }
    transport.mockResolvedValueOnce(new Response("", { status: 503, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(Response.json(list))
    const pending = api.getFileVersions("notes")
    await vi.advanceTimersByTimeAsync(1_999)
    expect(transport).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2)
    await expect(pending).resolves.toEqual(list)
    expect(transport).toHaveBeenCalledTimes(2)
  })
})
