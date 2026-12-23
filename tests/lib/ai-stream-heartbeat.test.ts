import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient as api, type PersistedTurnRead } from "@/lib/api"
import { clearAuthenticatedFetchCsrfCache, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { COMPUTER_NAVIGATE_WINDOW_EVENT } from "@/lib/computer-navigate"
import { pollPersistedAssistantTurn } from "@/lib/recover-persisted-turn"

vi.mock("@/lib/client-logs", () => ({ reportClientLog: vi.fn() }))

const input = { provider: "test", model: "fixture", prompt: "Busca mapas solares",
  chatId: "chat-1", streamId: "local-stream", idempotencyKey: "web-turn" }
const owner = "sr1.fixture." + "a".repeat(43)
const headers = {
  "Content-Type": "text/event-stream", "X-Stream-Replay": "get",
  "X-Stream-Id": owner, "X-Stream-Cursor": owner + ":0",
}
const ping = ": ping\n\n"
const frame = (position: number, data: unknown) =>
  "id: " + owner + ":" + position + "\ndata: " + JSON.stringify(data) + "\n\n"
const first = frame(1, { type: "tool_executing", seq: 1, blockIndex: 1, id: "s", name: "web_search" })
const sources = [{ url: "https://solar.example.org/", title: "Atlas" }]
const live = frame(2, { type: "web_sources", sources }) +
  frame(3, { type: "computer_navigate", chatId: input.chatId, url: sources[0].url }) +
  frame(4, { type: "text_delta", content: "Azul" }) + "data: [DONE]\n\n"
const network = vi.fn()
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

function start(queue = false) {
  const decision = Promise.withResolvers<boolean>()
  const commit = vi.fn(() => true)
  const recover = vi.fn(async (opts?: PersistedTurnRead) => {
    if (!opts?.signal) return false
    // This simulated adapter can settle even after cancellation.
    opts.defer?.(commit)
    return decision.promise
  })
  const cancelled = vi.fn()
  let writer!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(controller) { writer = controller },
    cancel() { cancelled() },
  })
  network.mockResolvedValueOnce(new Response(body, { headers }))
  const onData = vi.fn(), onClose = vi.fn(), onError = vi.fn(), onSources = vi.fn(), onAgentEvent = vi.fn()
  const dispatch = vi.spyOn(window, "dispatchEvent")
  const navigations = () => dispatch.mock.calls.filter(([event]) => event.type === COMPUTER_NAVIGATE_WINDOW_EVENT)
  const controller = new AbortController()
  const finished = api.generateAIStream(input, onData, onClose, onError, controller.signal,
    { onSources, onAgentEvent, tryRecoverPersistedTurn: recover, fromComposerQueue: queue })
  return { decision, commit, recover, cancelled, onData, onClose, onError, onSources, onAgentEvent,
    navigations, controller, finished, writer, send: (text: string) => writer.enqueue(new TextEncoder().encode(text)) }
}

function expectLive(turn: ReturnType<typeof start>) {
  expect(turn.onSources).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sources }))
  expect(turn.navigations()).toHaveLength(1)
  expect(turn.onAgentEvent).toHaveBeenCalledOnce()
  expect(turn.onData).toHaveBeenCalledExactlyOnceWith("Azul")
  expect(turn.onClose).toHaveBeenCalledOnce()
  expect(turn.onError).not.toHaveBeenCalled()
  expect(turn.commit).not.toHaveBeenCalled()
}

describe("chat SSE heartbeats and live search events", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal("fetch", network.mockReset())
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

  it("delivers an already buffered search and navigation without any history check", async () => {
    const turn = start()
    turn.send(first + ping + live)
    await tick()
    expect(turn.recover).not.toHaveBeenCalled()
    expectLive(turn)
    await turn.finished
    expect(network).toHaveBeenCalledOnce()
  })

  it.each([false, true])("never holds the next live bytes for a slow verifier, queued %s", async queued => {
    const turn = start(queued)
    turn.send(first + ping)
    await tick()
    for (let i = 0; i < 3; i++) { turn.send(ping); await tick(5_000) }
    expect(turn.recover).toHaveBeenCalledOnce()
    const probe = turn.recover.mock.calls[0][0]!
    expect(probe.attempts).toBe(1)
    expect(probe.signal?.aborted).toBe(false)
    turn.send(live.slice(0, 15))
    await tick()
    expect(probe.signal?.aborted).toBe(true)
    turn.send(live.slice(15))
    await tick()
    expectLive(turn)
    turn.decision.resolve(true)
    await tick()
    await turn.finished
    expectLive(turn)
    expect(network).toHaveBeenCalledOnce()
  })

  it("uses a single real history GET per separated silent ping instead of polling a long chat in bursts", async () => {
    const turn = start()
    const messages = Array.from({ length: 300 }, (_, i) => ({ id: "m" + i, chatId: input.chatId,
      content: "Dato ficticio", role: i % 2 ? "ASSISTANT" : "USER" }))
    network.mockImplementation(async () => Response.json({ chat: { id: input.chatId, messages } }))
    turn.recover.mockImplementation(async opts => Boolean(await pollPersistedAssistantTurn({
      chatId: input.chatId, pending: { idempotencyKey: input.idempotencyKey }, delayMs: 0,
      attempts: opts?.attempts ?? 4,
      getChat: id => api.getChat(id, { signal: opts?.signal, cache: "no-store", readOnly: true }),
    })))
    turn.send(first)
    for (let i = 0; i < 5; i++) { turn.send(ping); await tick(5_000) }
    turn.send(live)
    await tick()
    await turn.finished
    expectLive(turn)
    expect(network).toHaveBeenCalledTimes(6)
    for (const [url, init] of network.mock.calls.slice(1)) {
      expect(url).toMatch(/\/chats\/chat-1$/)
      expect(init.method ?? "GET").toBe("GET")
      expect(init.cache).toBe("no-store")
      expect(init.body).toBeUndefined()
    }
  })

  it("accepts a confirmed silent turn without waiting for DONE, even for an older callback", async () => {
    const turn = start()
    turn.recover.mockResolvedValueOnce(true)
    turn.send(ping)
    await tick()
    await turn.finished
    expect(turn.cancelled).toHaveBeenCalledOnce()
    expect(turn.onClose).toHaveBeenCalledOnce()
    expect(turn.onData).not.toHaveBeenCalled()
    expect(turn.onError).not.toHaveBeenCalled()
    expect(network).toHaveBeenCalledOnce()
  })

  it.each([true, false])("asks for confirmation before committing history, still valid %s", async valid => {
    const turn = start()
    turn.commit.mockReturnValue(valid)
    turn.send(first + ping)
    await tick()
    turn.decision.resolve(true)
    await tick()
    expect(turn.commit).toHaveBeenCalledOnce()
    if (!valid) {
      expect(turn.onClose).not.toHaveBeenCalled()
      expect(turn.cancelled).not.toHaveBeenCalled()
      turn.send(live)
      await tick()
      expect(turn.onData).toHaveBeenCalledExactlyOnceWith("Azul")
    } else {
      expect(turn.onData).not.toHaveBeenCalled()
      expect(turn.cancelled).toHaveBeenCalledOnce()
    }
    await turn.finished
    expect(turn.onClose).toHaveBeenCalledOnce()
    expect(turn.onError).not.toHaveBeenCalled()
    expect(network).toHaveBeenCalledOnce()
  })

  it.each(["stop", "account", "error"] as const)("discards a late receipt after %s", async reason => {
    const turn = start()
    turn.send(first + ping)
    await tick()
    const probe = turn.recover.mock.calls[0][0]!
    if (reason === "stop") turn.controller.abort()
    else if (reason === "account") invalidateAuthSession()
    else turn.send(frame(2, { type: "error", error: "invalid", retryable: false }))
    await tick()
    expect(probe.signal?.aborted).toBe(true)
    turn.decision.resolve(true)
    await tick()
    await turn.finished
    expect(turn.commit).not.toHaveBeenCalled()
    expect(turn.onError).toHaveBeenCalledOnce()
    expect(turn.onClose).not.toHaveBeenCalled()
    expect(turn.onData).not.toHaveBeenCalled()
    expect(network).toHaveBeenCalledOnce()
  })

  it("resumes exclusively from the last confirmed tool frame after an interrupted check", async () => {
    const turn = start()
    network.mockResolvedValueOnce(new Response(first + live, { headers }))
    turn.send(first + ping)
    await tick()
    const probe = turn.recover.mock.calls[0][0]!
    turn.writer.error(new TypeError("network lost"))
    await vi.runAllTimersAsync()
    expect(probe.signal?.aborted).toBe(true)
    turn.decision.resolve(true)
    await tick()
    await turn.finished
    expectLive(turn)
    expect(network).toHaveBeenCalledTimes(2)
    const [url, init] = network.mock.calls[1]
    expect(url).toMatch(/\/ai\/generate\/replay\?chatId=chat-1$/)
    expect(init.method).toBe("GET")
    expect(init.body).toBeUndefined()
    expect(new Headers(init.headers).get("Last-Event-ID")).toBe(owner + ":1")
  })
})
