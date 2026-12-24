import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { authenticatedFetch, clearAuthRefreshBlock, invalidateAuthSession } from "@/lib/authenticated-fetch"

const enc = new TextEncoder()
const request = { chatId: "one", prompt: "Crea una hoja sobre el clima", idempotencyKey: "doc-test-fixture" }
const file = { type: "doc", format: "xlsx", filename: "clima.xlsx", url: "/api/agent/artifact/fake-id" }
const result = {
  type: "final", content: "Calculé la variación", file,
  assistantMessage: {
    id: "doc-a-1", role: "ASSISTANT", chatId: "one", content: "Calculé la variación", files: [file],
    metadata: { source: "doc.generate", outcome: "final", questionId: "doc-q-1", idempotencyKey: request.idempotencyKey },
  },
}
const replay = { ...result, replayed: true }
const data = (event: unknown) => "data: " + JSON.stringify(event)
const stream = (value: string) => new Response(new ReadableStream({
  start(controller) {
    for (const byte of enc.encode(value)) controller.enqueue(new Uint8Array([byte]))
    controller.close()
  },
}), { headers: { "content-type": "text/event-stream" } })
const transport = vi.fn<typeof fetch>()
const post = (value: typeof request = request, signal?: AbortSignal) => apiClient.generateDocStream(value, event => frames.push(event), { signal })
const frames: Record<string, unknown>[] = []
const verbs = () => transport.mock.calls.map(([, opts]) => opts?.method || "GET")

beforeEach(() => {
  vi.stubGlobal("fetch", transport)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  clearAuthRefreshBlock()
  transport.mockReset()
  frames.length = 0
})
afterEach(() => {
  invalidateAuthSession()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("document stream", () => {
  it("uses one opaque operation in the body and header, streams split UTF-8 and flushes a final CRLF event at EOF", async () => {
    const first = { type: "stage", label: "Cálculo ☀" }
    transport.mockResolvedValueOnce(stream(": ping\r\n\r\n" + data(first) + "\r\n\r\n" + data(result)))
    await post()
    expect(verbs()).toEqual(["POST"])
    const [, opts] = transport.mock.calls[0]
    expect(JSON.parse(String(opts?.body)).idempotencyKey).toBe(request.idempotencyKey)
    expect(new Headers(opts?.headers).get("Idempotency-Key")).toBe(request.idempotencyKey)
    expect(frames).toEqual([first, result])
  })

  it("gives two deliberate requests different keys when the caller supplied none", async () => {
    transport.mockResolvedValueOnce(stream('data: {"type":"final","content":"ok"}\n\n'))
      .mockResolvedValueOnce(stream('data: {"type":"final","content":"ok"}\n\n'))
    await apiClient.generateDocStream({ prompt: request.prompt }, vi.fn())
    await apiClient.generateDocStream({ prompt: request.prompt }, vi.fn())
    const ids = transport.mock.calls.map(([, opts]) => new Headers(opts?.headers).get("Idempotency-Key"))
    expect(ids.every(Boolean)).toBe(true)
    expect(new Set(ids).size).toBe(2)
  })

  for (const [status, code] of [
    [502, ""], [503, ""], [504, ""],
    [409, "DOCUMENT_OPERATION_IN_PROGRESS"], [409, "DOCUMENT_OPERATION_UNCONFIRMED"],
  ] as const) {
    it("recovers from " + (code || status) + " by a single owned read without another generation", async () => {
      transport.mockResolvedValueOnce(Response.json({ code }, { status }))
        .mockResolvedValueOnce(Response.json(replay))
      await post()
      expect(verbs()).toEqual(["POST", "GET"])
      const [url, opts] = transport.mock.calls[1]
      expect(String(url)).toMatch(/\/doc\/receipt\?chatId=one$/)
      expect(String(url)).not.toContain(request.idempotencyKey)
      expect(opts?.body).toBeUndefined()
      expect(opts?.cache).toBe("no-store")
      expect(new Headers(opts?.headers).get("Idempotency-Key")).toBe(request.idempotencyKey)
      expect(frames).toEqual([replay])
    })
  }

  it.each(["data: {", 'data: {"type":"stage","label":"Escribiendo"}\n\n', "data: [DONE]\n\n"])(
    "does not mistake an incomplete or malformed stream for a saved file", async value => {
      transport.mockResolvedValueOnce(stream(value))
        .mockResolvedValueOnce(Response.json({ code: "DOCUMENT_RECEIPT_UNCONFIRMED" }, { status: 202 }))
        .mockResolvedValueOnce(Response.json(replay))
      await post()
      expect(verbs()).toEqual(["POST", "GET", "GET"])
      expect(frames.at(-1)).toEqual(replay)
    },
  )
  it("refuses stale or foreign results after a lost acknowledgement", async () => {
    for (const change of [{ chatId: "other" }, { metadata: { ...replay.assistantMessage.metadata, idempotencyKey: "other" } }]) {
      transport.mockRejectedValueOnce(new TypeError("lost"))
        .mockResolvedValueOnce(Response.json({ ...replay, assistantMessage: { ...replay.assistantMessage, ...change } }))
      await expect(post()).rejects.toMatchObject({ code: "unconfirmed" })
    }
    expect(verbs()).toEqual(["POST", "GET", "POST", "GET"])
    expect(frames).toEqual([])
  })
  it("does not relaunch or claim a result after a different payload, a validation error or a quota denial", async () => {
    for (const status of [409, 422, 429]) {
      transport.mockResolvedValueOnce(Response.json({ code: "rejected", error: "private-internal" }, { status }))
      await expect(post()).rejects.not.toThrow(/private-internal/)
    }
    expect(verbs()).toEqual(["POST", "POST", "POST"])
    expect(frames).toEqual([])
  })
  it("does not lose a failure after an apparent success or report the same terminal twice", async () => {
    const error = { type: "error", message: "No se guardó", retryable: false }
    transport.mockResolvedValueOnce(stream([data(result), data(error), ""].join("\n\n")))
    await post()
    expect(frames).toEqual([error])
    expect(verbs()).toEqual(["POST"])
  })
  it("keeps the download and the failed-save status together when the server issues a warning", async () => {
    const warning = { type: "warning", code: "PERSISTENCE_FAILED", message: "No se guardó" }
    transport.mockResolvedValueOnce(stream([data(warning), data({ ...result, assistantMessage: null }), ""].join("\n\n")))
    await post()
    expect(frames.at(-1)).toMatchObject({ file, persistenceError: { code: "PERSISTENCE_FAILED" } })
    expect(verbs()).toEqual(["POST"])
  })
  it("propagates a failing UI consumer without a retry or a second terminal callback", async () => {
    transport.mockResolvedValueOnce(stream(data(result) + "\n\n"))
    const fail = vi.fn(() => { throw new Error("consumer failure") })
    await expect(apiClient.generateDocStream(request, fail)).rejects.toThrow("consumer failure")
    expect(fail).toHaveBeenCalledOnce()
    expect(verbs()).toEqual(["POST"])
  })
  it.each(["caller", "session"])("cancels a blocked read on %s change before any recovery request", async cause => {
    const controller = new AbortController()
    const cancel = vi.fn()
    const body = new ReadableStream({ start: c => c.enqueue(enc.encode('data: {"type":"stage"}\n\n')), cancel })
    transport.mockResolvedValueOnce(new Response(body))
    const pending = post(request, controller.signal)
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" })
    await vi.waitFor(() => expect(frames.length).toEqual(1))
    if (cause === "caller") controller.abort()
    else invalidateAuthSession()
    await rejected
    expect(cancel).toHaveBeenCalledOnce()
    expect(verbs()).toEqual(["POST"])
  })
})

describe("document recovery boundaries", () => {
  it("closes at the first end marker even when the proxy coalesces two responses", async () => {
    transport.mockResolvedValueOnce(new Response(data(result) + '\n\ndata: [DONE]\n\ndata: {"type":"error"}\n\n'))
    await post()
    expect(frames).toEqual([result])
    expect(verbs()).toEqual(["POST"])
  })

  it("refuses a concurrent launch from this tab but scopes the lock to a single chat", async () => {
    let resume!: () => void
    transport.mockImplementationOnce(() => new Promise(resolve => {
      resume = () => resolve(stream(data(result)))
    })).mockResolvedValueOnce(stream(data({ type: "final", file })))
    const pending = post()
    await expect(post()).rejects.toMatchObject({ status: 409 })
    await expect(post({ ...request, prompt: "different" })).rejects.toMatchObject({ status: 409 })
    await post({ ...request, chatId: "two" })
    resume()
    await pending
    expect(verbs()).toEqual(["POST", "POST"])
    expect(transport.mock.calls.map(([, opts]) => JSON.parse(String(opts?.body)).chatId)).toEqual(["one", "two"])
  })

  it("makes unconfirmed work explicit and bounds the polling window", async () => {
    vi.useFakeTimers()
    transport.mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockImplementation(() => Promise.resolve(Response.json({ code: "DOCUMENT_RECEIPT_UNCONFIRMED" }, { status: 202 })))
    const rejected = expect(post()).rejects.toMatchObject({ code: "unconfirmed" })
    await vi.advanceTimersByTimeAsync(12_000)
    await rejected
    expect(verbs()).toEqual(["POST", "GET", "GET", "GET", "GET"])
    expect(frames).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(["connection", "body"])("recovers when the %s stalls and the receipt is available", async cause => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const never = () => new Promise<Response>(() => {})
    transport.mockImplementationOnce(cause === "connection" ? never
      : async () => new Response(new ReadableStream({ cancel }))).mockResolvedValueOnce(Response.json(replay))
    const pending = post()
    await vi.advanceTimersByTimeAsync(90_001)
    await pending
    expect(verbs()).toEqual(["POST", "GET"])
    expect(frames).toEqual([replay])
    if (cause === "body") expect(cancel).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("aborts even uncooperative receipt fetches and stops after logout", async () => {
    vi.useFakeTimers()
    for (const cause of ["logout", "timeout"]) {
      transport.mockRejectedValueOnce(new Error("lost")).mockImplementationOnce(() => new Promise(() => {}))
      const fail = expect(post()).rejects.toMatchObject(cause === "logout" ? { name: "AbortError" } : { code: "unconfirmed" })
      await vi.advanceTimersByTimeAsync(10)
      if (cause === "logout") invalidateAuthSession()
      else await vi.advanceTimersByTimeAsync(8100)
      await fail
    }
    expect(verbs()).toEqual(["POST", "GET", "POST", "GET"])
    expect(frames).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("checks direct frame ownership too and treats a stored error as terminal", async () => {
    const message = "No se pudo verificar el archivo"
    const error = {
      type: "error", message, replayed: true,
      assistantMessage: { ...result.assistantMessage, files: [], content: message,
        metadata: { ...result.assistantMessage.metadata, outcome: "error" } },
    }
    transport.mockResolvedValueOnce(stream(data({ ...result, assistantMessage: { ...result.assistantMessage, chatId: "other" } })))
      .mockResolvedValueOnce(Response.json(error))
    await post()
    expect(frames).toEqual([error])
    expect(verbs()).toEqual(["POST", "GET"])
  })

  it("does not deliver anything when the saved file is absent, inconsistent or stale", async () => {
    for (const bad of [
      { file: { ...file, url: "" } }, { file: { ...file, url: "/other" } }, { replayed: false },
      { content: "different" }, { assistantMessage: { ...result.assistantMessage, role: "USER" } },
    ]) {
      transport.mockRejectedValueOnce(new TypeError("lost")).mockResolvedValueOnce(Response.json({ ...replay, ...bad }))
      await expect(post()).rejects.toMatchObject({ code: "unconfirmed" })
    }
    expect(verbs()).toEqual(Array(5).fill(["POST", "GET"]).flat())
    expect(frames).toEqual([])
  })

  describe("a document that goes on in the cloud", () => {
    const named = { ...request, streamId: "stream-1" }
    const start = { type: "start", streamId: named.streamId, userMessageId: "doc-q-1", budgetMs: 600_000 }
    const active = {
      code: "DOCUMENT_RECEIPT_UNCONFIRMED", type: "active", creates: true, chatId: "one", streamId: named.streamId,
      idempotencyKey: named.idempotencyKey, userMessageId: "doc-q-1", assistantMessageId: "doc-a-1", startedAt: 1, elapsedMs: 9000, budgetMs: 600_000,
    }
    const working = () => Promise.resolve(Response.json(active, { status: 202 }))

    it("keeps following it after a cut, long past the wait for a lost answer, and never asks for it again", async () => {
      vi.useFakeTimers()
      transport.mockResolvedValueOnce(stream(data(start) + "\n\n"))
      for (let i = 0; i < 40; i++) transport.mockImplementationOnce(working)
      transport.mockResolvedValueOnce(Response.json(replay))
      const pending = post(named)
      await vi.advanceTimersByTimeAsync(61_000)
      await pending
      expect(verbs()).toEqual(["POST", ...Array(41).fill("GET")])
      expect(frames[0]).toEqual(start)
      expect(frames.slice(1, -1)).toEqual(Array(40).fill(active))
      expect(frames.at(-1)).toEqual(replay)
      expect(vi.getTimerCount()).toBe(0)
    })

    it("waits for a server that restarts, then says where the document will appear if it never comes back", async () => {
      vi.useFakeTimers()
      const down = () => Promise.resolve(new Response(null, { status: 503 }))
      transport.mockResolvedValueOnce(stream(data(start) + "\n\n"))
      for (let i = 0; i < 12; i++) transport.mockImplementationOnce(i % 2 ? down : () => Promise.reject(new TypeError("offline")))
      transport.mockResolvedValueOnce(Response.json(replay))
      let pending = post(named)
      await vi.advanceTimersByTimeAsync(60_000)
      await pending
      expect(frames.at(-1)).toEqual(replay)

      transport.mockReset()
      transport.mockResolvedValueOnce(stream(data(start) + "\n\n")).mockImplementation(down)
      pending = post(named)
      const lost = expect(pending).rejects.toMatchObject({ code: "unconfirmed", message: expect.stringContaining("queda guardado en este chat") })
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      await lost
      expect(verbs().filter(verb => verb === "POST")).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it("attaches to the same request sent from another tab", async () => {
      vi.useFakeTimers()
      transport.mockResolvedValueOnce(Response.json({ code: "DOCUMENT_OPERATION_IN_PROGRESS" }, { status: 409 }))
        .mockImplementationOnce(working).mockResolvedValueOnce(Response.json(replay))
      const pending = post(named)
      await vi.advanceTimersByTimeAsync(2000)
      await pending
      expect(verbs()).toEqual(["POST", "GET", "GET"])
      expect(frames).toEqual([active, replay])
    })

    it("does not take the progress of another chat or of an edit for its own", async () => {
      for (const other of [{ chatId: "two" }, { creates: undefined }]) {
        vi.useFakeTimers()
        transport.mockRejectedValueOnce(new TypeError("lost"))
          .mockImplementation(() => Promise.resolve(Response.json({ ...active, ...other }, { status: 202 })))
        const lost = expect(post(named)).rejects.toMatchObject({ code: "unconfirmed" })
        await vi.advanceTimersByTimeAsync(12_000)
        await lost
        expect(frames).toEqual([])
        vi.useRealTimers()
        transport.mockReset()
      }
    })

    it("says that the chat is already making a document, without another attempt", async () => {
      const message = "Hay un documento en preparación en este chat. Espera a que termine para continuar."
      transport.mockResolvedValueOnce(Response.json({ code: "DOCUMENT_EDIT_BUSY", message }, { status: 409 }))
      await expect(post(named)).rejects.toThrow(message)
      expect(verbs()).toEqual(["POST"])
    })

    it("repeats a Stop that arrived before the request it ends", async () => {
      vi.useFakeTimers()
      const answer = (stopped: boolean) => () => Promise.resolve(Response.json({ stopped }))
      transport.mockImplementationOnce(answer(false)).mockImplementationOnce(answer(true))
      const stop = apiClient.stopDocument(named.streamId, "one")
      await vi.advanceTimersByTimeAsync(900)
      expect(await stop).toEqual({ stopped: true })
      expect(transport.mock.calls.map(([, opts]) => JSON.parse(String(opts?.body))))
        .toEqual(Array(2).fill({ scope: "document", streamId: named.streamId, chatId: "one" }))
    })
  })

  it("does not retry a related plan POST after an ambiguous gateway failure", async () => {
    transport.mockResolvedValueOnce(new Response(null, { status: 504 }))
    await expect(apiClient.generatePlanStream({ prompt: "Ordena mi lista" }, vi.fn())).rejects.toThrow(/504/)
    expect(verbs()).toEqual(["POST"])
  })
})

const set = ["docx", "xlsx"].map((format, i) => ({
  type: "doc", format, artifactId: "abcde" + i, filename: "informe." + format, url: "/api/agent/artifact/abcde" + i,
}))
const batch = {
  ...replay, file: set[0], files: set, partial: true,
  assistantMessage: { ...replay.assistantMessage, files: set, metadata: { ...replay.assistantMessage.metadata, partial: true } },
}

it("recovers an exact ordered set after the final packet was lost, including partial delivery", async () => {
  transport.mockRejectedValueOnce(new TypeError("lost")).mockResolvedValueOnce(Response.json(batch))
  await post()
  expect(verbs()).toEqual(["POST", "GET"])
  expect(frames).toEqual([batch])
})

it("rejects swapped, repeated, missing, external or inconsistent files without generating again", async () => {
  const invalid = { ...set[1], url: "https://outside.invalid/info" }
  for (const change of [
    { files: undefined }, { files: [set[1], set[0]] }, { file: set[1] }, { partial: false },
    ...[invalid, set[0], { ...set[1], artifactId: set[0].artifactId }, { ...set[1], url: "" }].map(second => {
      const files = [set[0], second]
      return { files, assistantMessage: { ...batch.assistantMessage, files } }
    }),
  ]) {
    transport.mockReset()
    transport.mockRejectedValueOnce(new TypeError("lost")).mockResolvedValueOnce(Response.json({ ...batch, ...change }))
    await expect(post()).rejects.toMatchObject({ code: "unconfirmed" })
    expect(verbs()).toEqual(["POST", "GET"])
    expect(frames).toEqual([])
  }
})
