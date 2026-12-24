import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient, type DocumentEditStreamEvent } from "@/lib/api"
import { authenticatedFetch, clearAuthRefreshBlock, invalidateAuthSession } from "@/lib/authenticated-fetch"

const input = { prompt: "Cambia solo el nombre", chatId: "a", idempotencyKey: "idempotent-one", streamId: "edit-one",
  fileIds: ["file"], model: "model", provider: "provider" }
const ids = { chatId: input.chatId, streamId: input.streamId, userMessageId: "deu" + "a".repeat(64), assistantMessageId: "dea" + "a".repeat(64) }
const active = { type: "active" as const, ...ids, budgetMs: 480000, elapsedMs: 500, startedAt: 9000, stopping: false }
const pointer = { ...active, idempotencyKey: input.idempotencyKey }
const started = { type: "start", streamId: input.streamId, userMessageId: ids.userMessageId }
const files = [{ artifactId: "aaaabbbb", name: "Revisión.docx", url: "/api/agent/artifact/aaaabbbb" }]
const saved = { ...ids, content: "Se guardó la revisión", replayed: true, files, ok: true, type: "done" }
const enc = new TextEncoder()
const data = (...frames: unknown[]) => new Response(new ReadableStream({
  start(controller) {
    for (const byte of enc.encode(frames.map(f => "data: " + JSON.stringify(f)).join("\r\n\r\n"))) controller.enqueue(new Uint8Array([byte]))
    controller.close()
  },
}), { headers: { "content-type": "text/event-stream" } })
const payload = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const transport = vi.fn<typeof fetch>()
const sink = vi.fn<(event: DocumentEditStreamEvent) => void>()
const post = (signal?: AbortSignal) => apiClient.editDocumentStream(input, sink, signal)
const reads = () => transport.mock.calls.map(([, init]) => init!.method)

beforeEach(() => {
  vi.stubGlobal("fetch", transport)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  clearAuthRefreshBlock()
  transport.mockReset()
  sink.mockReset()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe("direct edit delivery", () => {
  it.each([401, 403])("never repeats a queued edit after an authentication refusal (%s)", async status => {
    transport.mockResolvedValueOnce(payload({ error: status === 401 ? "expired" : "csrf_invalid" }, status))
      .mockResolvedValueOnce(data(started, saved))
    await expect(apiClient.editDocumentStream(input, sink, undefined, { fromComposerQueue: true })).rejects.toThrow()
    expect(reads()).toEqual(["POST"])
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).not.toHaveProperty("fromComposerQueue")
    expect(sink).not.toHaveBeenCalled()
  })

  it("only consults a receipt after losing a queued edit, even if the session expires", async () => {
    transport.mockRejectedValueOnce(new TypeError("socket lost"))
      .mockResolvedValueOnce(payload({ error: "login_required" }, 401))
      .mockResolvedValueOnce(payload(saved))
    await expect(apiClient.editDocumentStream(input, sink, undefined, { fromComposerQueue: true })).rejects.toThrow()
    expect(reads()).toEqual(["POST", "GET"])
    expect(sink).not.toHaveBeenCalled()
  })

  it("consumes split UTF-8 frames and a trailing done frame once", async () => {
    const progress = { type: "stage", label: "Leyendo 📊" }
    transport.mockResolvedValueOnce(data(started, progress, saved))
    await post()
    expect(sink.mock.calls.map(([event]) => event)).toEqual([started, progress, saved])
    expect(reads()).toEqual(["POST"])
  })

  it("recovers a dropped response with a GET that carries no document or prompt", async () => {
    transport.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(payload(saved))
    await post()
    expect(reads()).toEqual(["POST", "GET"])
    const [url, opts] = transport.mock.calls[1]
    expect(String(url)).toMatch(/\/chats\/a\/document-edit\/receipt$/)
    expect(opts?.body).toBeUndefined()
    expect(opts).toMatchObject({ redirect: "error", cache: "no-store" })
    expect(new Headers(opts?.headers).get("Idempotency-Key")).toBe(input.idempotencyKey)
    expect(sink).toHaveBeenCalledExactlyOnceWith(saved)
  })

  it("keeps polling one known running edit through lost receipts", async () => {
    vi.useFakeTimers()
    transport.mockResolvedValueOnce(data(started))
      .mockResolvedValueOnce(payload(active, 202))
      .mockResolvedValueOnce(payload({}, 503))
      .mockResolvedValueOnce(payload(saved))
    const run = post()
    await vi.advanceTimersByTimeAsync(8000)
    await run
    expect(sink.mock.calls.map(([e]) => e.type)).toEqual(["start", "active", "done"])
    expect(reads()).toEqual(["POST", "GET", "GET", "GET"])
  })

  it("ends on the first confirmed packet and closes the live reader", async () => {
    const cancel = vi.fn()
    transport.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        for (const f of [started, saved, { ...saved, content: "duplicate" }]) controller.enqueue(enc.encode("data: " + JSON.stringify(f) + "\n\n"))
      },
      cancel,
    })))
    await post()
    expect(sink.mock.calls).toEqual([[started], [saved]])
    expect(cancel).toHaveBeenCalledOnce()
    expect(reads()).toEqual(["POST"])
  })

  it("keeps the unsaved file warning and does not turn it into confirmation", async () => {
    const temporary = { ...saved, assistantMessageId: null, replayed: false, ok: false, code: "DOCUMENT_HISTORY_SAVE_FAILED" }
    transport.mockResolvedValueOnce(data(started, temporary))
    await post()
    expect(sink).toHaveBeenLastCalledWith(temporary)
    expect(reads()).toEqual(["POST"])
  })

  it.each([400, 403, 404, 409, 422, 429])("surfaces the original %j refusal without trying again", async status => {
    transport.mockResolvedValueOnce(payload({ message: "Sin permiso" }, status))
    await expect(post()).rejects.toMatchObject({ status, retryable: false })
    expect(reads()).toEqual(["POST"])
  })

  it.each([{ chatId: "b" }, { streamId: "two" }, { userMessageId: "deu" + "b".repeat(64) },
    { assistantMessageId: "dea" + "b".repeat(64) }, { assistantMessageId: null }, { files: {} }, { replayed: false },
    { ok: "true" }, { content: "" }])("rejects unbound or incomplete recovery %j", async changed => {
    transport.mockResolvedValueOnce(data(started)).mockResolvedValueOnce(payload({ ...saved, ...changed }))
    await expect(post()).rejects.toMatchObject({ code: "DOCUMENT_EDIT_UNCONFIRMED", retryable: false })
    expect(reads()).toEqual(["POST", "GET"])
    expect(sink.mock.calls).toEqual([[started]])
  })
})

describe("read-only document followers", () => {
  it("recovers from the active pointer using only the matching GET", async () => {
    transport.mockResolvedValueOnce(payload(saved))
    await apiClient.followDocumentEdit(pointer, sink)
    expect(reads()).toEqual(["GET"])
    expect(sink).toHaveBeenCalledExactlyOnceWith(saved)
  })

  it.each([true, undefined])("follows known work through a restart of the server (creates: %s)", async creates => {
    vi.useFakeTimers()
    const known = { ...pointer, ...(creates ? { creates } : {}) }
    transport.mockResolvedValueOnce(payload(active, 202))
    for (let i = 0; i < 15; i++) transport.mockImplementationOnce(() => i % 2 ? Promise.reject(new TypeError("offline")) : Promise.resolve(payload(null, 503)))
    transport.mockResolvedValueOnce(payload(saved))
    let run = apiClient.followDocumentEdit(known, sink)
    await vi.advanceTimersByTimeAsync(90_000)
    await run
    expect(sink.mock.calls.map(([event]) => event.type)).toEqual(["active", "done"])

    transport.mockReset()
    transport.mockImplementation(() => Promise.resolve(payload(null, 503)))
    run = apiClient.followDocumentEdit(known, sink)
    const lost = expect(run).rejects.toMatchObject({ code: "DOCUMENT_EDIT_UNCONFIRMED",
      message: expect.stringContaining(creates ? "No pude confirmar el documento" : "No pude confirmar la edición") })
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    await lost
    expect(vi.getTimerCount()).toBe(0)
  })

  it("reads the result once more when the device wakes up after the time limit", async () => {
    vi.useFakeTimers()
    transport.mockResolvedValueOnce(payload(active, 202)).mockResolvedValueOnce(payload(saved))
    const run = apiClient.followDocumentEdit(pointer, sink)
    await vi.advanceTimersByTimeAsync(100)
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(2000)
    await run
    expect(sink.mock.calls.map(([event]) => event.type)).toEqual(["active", "done"])
  })

  it("requires a valid pair before subscribing", async () => {
    await expect(apiClient.followDocumentEdit({ ...pointer, userMessageId: ids.assistantMessageId }, sink)).rejects.toThrow()
    expect(reads()).toEqual([])
  })

  it("rejects a stale pair even when both ids from another edit match each other", async () => {
    transport.mockResolvedValueOnce(payload({ ...saved, userMessageId: "deu" + "b".repeat(64), assistantMessageId: "dea" + "b".repeat(64) }))
    await expect(apiClient.followDocumentEdit(pointer, sink)).rejects.toMatchObject({ code: "DOCUMENT_EDIT_UNCONFIRMED" })
    expect(reads()).toEqual(["GET"])
    expect(sink).not.toHaveBeenCalled()
  })

  it.each(["logout", "stop"])("drops a late packet on %s and releases the same-turn lock", async cause => {
    const control = new AbortController()
    let finish!: (res: Response) => void
    transport.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    const run = apiClient.followDocumentEdit(pointer, sink, control.signal)
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
    await expect(post()).rejects.toMatchObject({ status: 409 })
    if (cause === "logout") invalidateAuthSession()
    else control.abort()
    await expect(run).rejects.toMatchObject({ name: "AbortError" })
    expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true)
    finish(payload(saved))
    transport.mockResolvedValueOnce(payload(saved))
    await apiClient.followDocumentEdit(pointer, sink)
    expect(sink).toHaveBeenCalledExactlyOnceWith(saved)
    expect(reads()).toEqual(["GET", "GET"])
  })

  it("does not poll indefinitely on missing admission", async () => {
    vi.useFakeTimers()
    transport.mockRejectedValueOnce(new TypeError("offline")).mockImplementation(async () => payload({}, 404))
    const run = expect(post()).rejects.toMatchObject({ code: "DOCUMENT_EDIT_UNCONFIRMED" })
    await vi.advanceTimersByTimeAsync(60000)
    await run
    expect(reads()).toEqual(["POST", "GET", "GET", "GET", "GET"])
    expect(sink).not.toHaveBeenCalled()
  })

  it("follows a stalled stream and closes its reader", async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    transport.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.enqueue(enc.encode("data: " + JSON.stringify(started) + "\n\n")) }, cancel,
    }))).mockResolvedValueOnce(payload(saved))
    const run = post()
    await vi.advanceTimersByTimeAsync(61000)
    await run
    expect(cancel).toHaveBeenCalledOnce()
    expect(reads()).toEqual(["POST", "GET"])
    expect(sink.mock.calls).toEqual([[started], [saved]])
  })

  it("does not re-emit an event if the UI threw", async () => {
    sink.mockImplementationOnce(() => { throw Error("consumer") })
    transport.mockResolvedValueOnce(data(started, saved))
    await expect(post()).rejects.toThrow("consumer")
    expect(reads()).toEqual(["POST"])
    expect(sink).toHaveBeenCalledOnce()
  })
})
