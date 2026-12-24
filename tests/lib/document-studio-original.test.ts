import { describe, expect, it, vi } from "vitest"
import { convertAttachment, legacyTarget, originalFile, originalSource } from "@/lib/documents/original"
import { MAX_SOURCE_BYTES, mime } from "@/lib/documents/model"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"

const selected = { name: "Resumen de junio.docx", reference: "artifact:abcd9876543210" }
const bytes = new Uint8Array([80, 75, 3, 4, 100, 240, 34, 2])
const original = () => new Response(bytes, { headers: { "Content-Length": String(bytes.length) } })
const read = (file: File) => new Promise<Uint8Array>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
  reader.onerror = () => reject(reader.error)
  reader.readAsArrayBuffer(file)
})

describe("open the selected source, never preview markup or the most recent attachment", () => {
  it("uses explicit upload or version identity, prefers a version and rejects malformed references", () => {
    const source = { name: selected.name, fileId: "u-3", artifactId: "ABCD9876543210", sourceFileId: "other",
      url: "https://outside.invalid/preview", downloadUrl: "/api/agent/artifact/bbbbbb" }
    expect(originalSource(source)).toEqual(selected)
    expect(originalSource({ name: "foto.pdf", fileId: "u-4" })).toEqual({ name: "foto.pdf", reference: "u-4" })
    expect(originalSource({ name: "tabla.XLSX", id: "u-5" })?.reference).toBe("u-5")
    const noId = { name: selected.name, url: source.downloadUrl, sourceFileId: "other" }
    for (const item of [noId, { ...source, artifactId: "../abc123" }, { ...source, artifactId: "  " },
      { ...source, status: "failed" }, { ...source, ready: false }, { ...source, status: "uploading" },
      { ...noId, id: "temp-u3" }, { ...noId, id: "A/../B" }, { ...noId, id: "q?owner=other" },
      { ...source, name: "informe.xlsm" }, { ...source, name: "x.pdf\u202exls" }, { ...source, name: "x.py/ok.docx" }]) {
      expect(originalSource(item)).toBeUndefined()
    }
  })

  it("issues one authenticated, uncached GET for each explicit source and keeps the bytes intact", async () => {
    const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => original())
    const { signal } = new AbortController()
    const file = await originalFile(selected, signal, request)
    expect(file.name).toBe(selected.name)
    expect(await read(file)).toEqual(bytes)
    await originalFile({ ...selected, reference: "id-5" }, signal, request)
    expect(request.mock.calls.map(([url]) => new URL(String(url), "http://localhost").pathname)).toEqual([
      "/api/agent/artifact/abcd9876543210", "/api/files/id-5/original",
    ])
    for (const [, init] of request.mock.calls) expect(init).toMatchObject({
      method: "GET", cache: "no-store", credentials: "include", redirect: "error", signal,
    })
    await expect(originalFile({ ...selected, reference: "../uploads" }, signal, request)).rejects.toThrow("unsupported")
    expect(request).toHaveBeenCalledTimes(2)
  })

  it("refuses transfers with no source, stale authentication, a partial body or a different origin", async () => {
    const redirect = original()
    Object.defineProperty(redirect, "redirected", { value: true })
    for (const response of [redirect, new Response("", { status: 403 }), new Response(bytes, { status: 206 }),
      new Response(bytes, { headers: { "Content-Range": "bytes 0-7/50" } }),
      new Response("<h1>Login</h1>", { headers: { "content-type": "text/html" } }),
      new Response(""), new Response(bytes, { headers: { "content-length": String(bytes.length + 1) } }),
      new Response(null, { status: 404 })]) {
      await expect(originalFile(selected, new AbortController().signal, async () => response)).rejects.toThrow("sourceUnavailable")
    }
    await expect(originalFile(selected, new AbortController().signal, async () => {
      invalidateAuthSession()
      return original()
    })).rejects.toThrow("sourceUnavailable")
  })

  it("applies the byte cap also to compressed or unbounded streams and cancels the source", async () => {
    const { signal } = new AbortController()
    for (const res of [new Response(null, { status: 413 }),
      new Response(bytes, { headers: { "content-length": String(MAX_SOURCE_BYTES + 1) } })]) {
      await expect(originalFile(selected, signal, async () => res)).rejects.toThrow("limit")
    }
    const cancel = vi.fn()
    const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(MAX_SOURCE_BYTES + 1)) }, cancel })
    const oversized = new Response(stream, { headers: { "Content-Encoding": "gzip", "Content-Length": "127" } })
    await expect(originalFile(selected, signal, async () => oversized)).rejects.toThrow("limit")
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it.each([
    [409, "DOCUMENT_VERSION_INVALID", "versionInvalid"],
    [409, "DOCUMENT_VERSION_UNAVAILABLE", "versionUnavailable"],
    [413, "ARTIFACT_SIZE_LIMIT", "artifactLimit"],
    [409, undefined, "sourceUnavailable"],
    [413, undefined, "limit"],
  ] as const)("handles a selected version refusal (%i %s), never reading its parent", async (status, code, expected) => {
    const read = vi.fn(async (_url: RequestInfo | URL) => Response.json({ code, error: "internal detail" }, { status }))
    await expect(originalFile(selected, new AbortController().signal, read)).rejects.toMatchObject({ code: expected })
    expect(read).toHaveBeenCalledOnce()
    expect(String(read.mock.calls[0][0])).toMatch(/\/api\/agent\/artifact\/abcd9876543210$/)
  })

  it("immediately interrupts a stalled read and never starts a cancelled request", async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }))
    const request = vi.fn(async () => response)
    const pending = originalFile(selected, controller.signal, request)
    await vi.waitFor(() => expect(response.body?.locked).toBe(true))
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
    expect(cancel).toHaveBeenCalledTimes(1)
    await expect(originalFile(selected, controller.signal, request)).rejects.toMatchObject({ name: "AbortError" })
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe("confirmed conversion of a persisted binary upload", () => {
  it.each(["doc", "xls", "ppt"])("keeps %s out of both original downloads and remote artifact conversions", async ext => {
    const name = "Registro.final." + ext.toUpperCase()
    const source = { name, reference: "id-d" }
    expect(originalSource({ name, fileId: "id-d" })).toEqual(source)
    expect(originalSource({ name, fileId: "id-d", artifactId: "abcdef123456" })).toBeUndefined()
    expect(legacyTarget(name)).toEqual({ ext, name: "Registro.final." + ext + "x", format: ext + "x" })
    const request = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(bytes, { headers: { "Content-Type": mime(ext + "x") } }))
    const { signal } = new AbortController()
    await expect(originalFile(source, signal, request)).rejects.toThrow("unsupported")
    await expect(convertAttachment(selected, signal, request)).rejects.toThrow("unsupported")
    await expect(convertAttachment({ name, reference: selected.reference }, signal, request)).rejects.toThrow("unsupported")
    expect(request).not.toHaveBeenCalled()
    const file = await convertAttachment(source, signal, request)
    expect(file.name).toBe("Registro.final." + ext + "x")
    expect(await read(file)).toEqual(bytes)
    expect(request).toHaveBeenCalledTimes(1)
    const [url, init] = request.mock.calls[0]
    expect(new URL(String(url), "http://localhost").pathname).toBe("/api/files/id-d/editable-copy")
    expect(init).toMatchObject({ headers: { "x-sira-office-copy": ext }, method: "POST",
      cache: "no-store", redirect: "error", signal, credentials: "include" })
    expect(init?.body).toBeUndefined()
  })

  it.each([[413, "limit"], [409, "sourceUnavailable"], [415, "conversionInvalid"], [422, "conversionInvalid"],
    [429, "conversionBusy"], [503, "conversionUnavailable"], [504, "conversionUnavailable"], [200, "conversionInvalid"]
  ] as const)("does not retry or expose the provider body on status %s or a different content type", async (status, code) => {
    const request = vi.fn(async () => new Response("sensitive fixture", { status }))
    await expect(convertAttachment({ name: "junio.ppt", reference: "k-2" },
      new AbortController().signal, request)).rejects.toThrow(code)
    expect(request).toHaveBeenCalledTimes(1)
  })
})
