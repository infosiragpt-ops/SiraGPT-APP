import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient as api } from "@/lib/api"
import { clearAuthenticatedFetchCsrfCache } from "@/lib/authenticated-fetch"

vi.mock("@/lib/client-logs", () => ({ reportClientLog: vi.fn() }))

const input = { provider: "test", model: "fixture", prompt: "Busca mapas solares",
  chatId: "chat-1", streamId: "local-stream", idempotencyKey: "web-turn" }
const owner = "sr1.fixture." + "a".repeat(43)
const key = "siragpt:lastEventId:" + input.chatId
const headers = {
  "Content-Type": "text/event-stream", "X-Stream-Replay": "get",
  "X-Stream-Id": owner, "X-Stream-Cursor": owner + ":0",
}
const frame = (position: number, data: unknown) =>
  "id: " + owner + ":" + position + "\ndata: " + (typeof data === "string" ? data : JSON.stringify(data)) + "\n\n"
const text = (position: number) => frame(position, { type: "text_delta", content: "x" })
const network = vi.fn()
const storage = new Map<string, string>()
const setItem = vi.fn((k: string, value: string) => { storage.set(k, value) })

beforeEach(() => {
  vi.useFakeTimers()
  storage.clear()
  vi.stubGlobal("fetch", network.mockReset())
  vi.stubGlobal("sessionStorage", { setItem: setItem.mockReset(), getItem: (k: string) => storage.get(k) ?? null })
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  api.setToken("isolated-test-session")
  clearAuthenticatedFetchCsrfCache()
})
afterEach(() => {
  api.setToken(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("persists the cursor before each delivery and resumes an inclusive replay without per-token writes", async () => {
  const first = frame(1, { type: "tool_executing", seq: 1, blockIndex: 1, id: "s", name: "web_search" })
  const long = Array.from({ length: 1999 }, (_, i) => text(i + 2)).join("")
  network.mockResolvedValueOnce(new Response(first + long, { headers }))
    .mockResolvedValueOnce(new Response(text(2000) + text(2001) + frame(2002, "[DONE]"), { headers }))
  const seen: Array<[number, string | undefined]> = []
  let result = ""
  const closed = vi.fn(), failed = vi.fn()
  const finished = api.generateAIStream(input, chunk => {
    result += chunk
    seen.push([result.length, storage.get(key)])
  }, closed, failed, undefined, {
    onAgentEvent: () => seen.push([0, storage.get(key)]),
  })
  await vi.runAllTimersAsync()
  await finished
  expect(failed).not.toHaveBeenCalled()
  expect(closed).toHaveBeenCalledOnce()
  expect(result).toBe("x".repeat(2000))
  expect(seen[0]).toEqual([0, owner + ":1"])
  for (const [length, cursor] of seen) {
    expect(cursor).toBe(owner + ":" + (length === 2000 ? 2002 : length + 1))
  }
  expect(network).toHaveBeenCalledTimes(2)
  const [url, init] = network.mock.calls[1]
  expect(url).toMatch(/\/ai\/generate\/replay\?chatId=chat-1$/)
  expect(init.method).toBe("GET")
  expect(init.body).toBeUndefined()
  expect(new Headers(init.headers).get("Last-Event-ID")).toBe(owner + ":2000")
  expect(storage.get(key)).toBe(owner + ":2002")
  expect(setItem.mock.calls.filter(([k]) => k === key).length).toBeLessThan(100)
})

it("has persisted even an unpainted tail at pagehide and on an immediate source action", async () => {
  let writer!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller } })
  network.mockResolvedValueOnce(new Response(stream, { headers }))
  const controller = new AbortController()
  const send = (s: string) => writer.enqueue(new TextEncoder().encode(s))
  const onData = vi.fn(), onClose = vi.fn()
  const observed: Array<string | undefined> = []
  const finished = api.generateAIStream(input, onData, onClose, vi.fn(), controller.signal, {
    onSources: () => {
      observed.push(storage.get(key))
      controller.abort()
    },
  })
  const source = frame(3, { type: "web_sources", sources: [{ title: "Atlas", url: "https://solar.example.org/" }] })
  send(text(1) + text(2) + source.slice(0, -3))
  await vi.advanceTimersByTimeAsync(0)
  expect(onData).not.toHaveBeenCalled()
  expect(storage.get(key)).toBe(owner + ":2")
  document.dispatchEvent(new Event("visibilitychange"))
  window.dispatchEvent(new Event("pagehide"))
  expect(storage.get(key)).toBe(owner + ":2")
  send(source.slice(-3) + text(4))
  await vi.advanceTimersByTimeAsync(0)
  await finished
  expect(observed).toEqual([owner + ":3"])
  expect(network).toHaveBeenCalledOnce()
  expect(storage.get(key)).toBe(owner + ":3")
  expect(onData).not.toHaveBeenCalled()
})

it("persists before an invalid owner, without writing its position or reading it on another send", async () => {
  const other = "sr1.fixture." + "b".repeat(43)
  const mismatch = text(3).replace(owner, other)
  network.mockResolvedValueOnce(new Response(text(1) + text(2) + mismatch, { headers }))
    .mockResolvedValueOnce(new Response(text(1) + frame(2, "[DONE]"), { headers }))
  const failed = vi.fn()
  await api.generateAIStream(input, vi.fn(), vi.fn(), failed)
  expect(failed).toHaveBeenCalledOnce()
  expect(storage.get(key)).toBe(owner + ":2")
  const out = vi.fn()
  await api.generateAIStream({ ...input, idempotencyKey: "another-turn", streamId: "next" }, out, vi.fn(), vi.fn())
  expect(out).toHaveBeenCalledExactlyOnceWith("x")
  expect(network).toHaveBeenCalledTimes(2)
  expect(network.mock.calls[1][1].method).toBe("POST")
  expect(new Headers(network.mock.calls[1][1].headers).has("Last-Event-ID")).toBe(false)
})

it("resumes from the in-memory cursor even when the browser refuses storage", async () => {
  setItem.mockImplementation(() => { throw new Error("Storage unavailable") })
  network.mockResolvedValueOnce(new Response(text(1) + text(2), { headers }))
    .mockResolvedValueOnce(new Response(text(2) + text(3) + frame(4, "[DONE]"), { headers }))
  const out = vi.fn(), failed = vi.fn()
  const finished = api.generateAIStream(input, out, vi.fn(), failed)
  await vi.runAllTimersAsync()
  await finished
  expect(failed).not.toHaveBeenCalled()
  expect(out.mock.calls.map(([s]) => s).join("")).toBe("xxx")
  expect(network).toHaveBeenCalledTimes(2)
  expect(network.mock.calls[1][1].method).toBe("GET")
  expect(new Headers(network.mock.calls[1][1].headers).get("Last-Event-ID")).toBe(owner + ":2")
})
