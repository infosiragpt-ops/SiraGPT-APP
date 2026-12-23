import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fetchWithPresignRetry, refreshPresignedUrl } from "@/lib/attachment-url"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { downloadUrlAsFile } from "@/lib/utils"
import { checkedVersionResponse } from "@/lib/documents/version-error"

const signed = "https://objects.example.test/private/report.docx?X-Amz-Date=20200101T000000Z&X-Amz-Expires=60&X-Amz-Signature=fixture"
const second = signed.replace("=fixture", "=replacement")
type Transport = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
const http = vi.fn<Transport>()
const headers = (call: number) => new Headers(http.mock.calls[call][1]?.headers)

beforeEach(() => {
  invalidateAuthSession()
  localStorage.setItem("auth-token", "session-for-test")
  http.mockReset()
  vi.stubGlobal("fetch", http)
})
afterEach(() => {
  invalidateAuthSession()
  localStorage.removeItem("auth-token")
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("private and external document downloads", () => {
  it.each(["/api/agent/artifact/a1234567", "/api/files/demo/original", "/uploads/owner/document.docx"])(
    "authenticates one private GET for %s", async path => {
      http.mockResolvedValue(new Response("document"))
      expect(await (await fetchWithPresignRetry(path)).text()).toBe("document")
      expect(http).toHaveBeenCalledOnce()
      expect(String(http.mock.calls[0][0])).toBe(window.location.origin + path)
      expect(http.mock.calls[0][1]).toMatchObject({ credentials: "include", cache: "no-store", redirect: "error" })
      expect(headers(0).get("Authorization")).toBe("Bearer session-for-test")
    },
  )
  it.each([signed, "//storage.example.test/file", "https://docs.example.test/api/files/doc", "/apix/document", "/uploads-other/file",
    "blob:https://app.example.test/test", "data:text/plain;utf-8,Informe"])("withholds all credentials for %s", async path => {
    http.mockResolvedValue(new Response("document"))
    expect(await (await fetchWithPresignRetry(path)).text()).toBe("document")
    expect(http).toHaveBeenCalledOnce()
    expect(http.mock.calls[0][1]).toMatchObject({ credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" })
    expect(Array.from(headers(0))).toHaveLength(0)
  })

  it("renews a rejected signed object once, authenticating only the application request", async () => {
    http.mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockResolvedValueOnce(Response.json({ url: second }))
      .mockResolvedValueOnce(new Response("copy"))
    expect(await (await fetchWithPresignRetry(signed)).text()).toBe("copy")
    expect(http).toHaveBeenCalledTimes(3)
    expect(http.mock.calls.map(([input]) => String(input))).toEqual([signed, expect.stringMatching(/\/artifacts\/re-presign$/), second])
    expect(http.mock.calls[1][1]).toMatchObject({ method: "POST", body: JSON.stringify({ url: signed.split("?")[0] }) })
    expect(http.mock.calls[1][1]?.body).not.toContain("X-Amz-")
    expect(headers(1).get("Authorization")).toBe("Bearer session-for-test")
    for (const position of [0, 2]) {
      expect(headers(position).has("Authorization")).toBe(false)
      expect(http.mock.calls[position][1]).toMatchObject({ credentials: "omit", redirect: "error" })
    }
  })
  it("discards the renewed link if the session changes while decoding the response", async () => {
    const response = Response.json({ url: second })
    vi.spyOn(response, "json").mockImplementation(async () => {
      invalidateAuthSession()
      return { url: second }
    })
    http.mockResolvedValueOnce(response)
    expect(await refreshPresignedUrl(signed + "#private")).toBeNull()
    expect(http.mock.calls[0][1]?.body).toBe(JSON.stringify({ url: signed.split("?")[0] }))
  })

  it.each([second + "#again", second.replace("report.docx", "other.docx"), second.replace("objects.", "unrelated."), "/api/files/private/original",
    "data:text/plain,unexpected", second.replace("https:", "http:")])("refuses an unrelated replacement %s", async url => {
    http.mockResolvedValueOnce(new Response("", { status: 403 })).mockResolvedValueOnce(Response.json({ url }))
    expect((await fetchWithPresignRetry(signed)).status).toBe(403)
    expect(http).toHaveBeenCalledTimes(2)
  })
  it.each(["https://objects.example.test/plain", "/api/files/other/original"])("does not request renewed access after a normal refusal %s", async url => {
    http.mockResolvedValue(new Response("", { status: 403 }))
    expect((await fetchWithPresignRetry(url)).status).toBe(403)
    expect(http).toHaveBeenCalledOnce()
  })
  it.each(["", "file:///informe", "javascript:void(0)", "https://x:y@docs.example.test/item"])("rejects an invalid destination %s", async url => {
    await expect(fetchWithPresignRetry(url)).rejects.toThrow("invalid_download")
    expect(http).not.toHaveBeenCalled()
  })

  it("does not resume across sessions, even for an in-flight response that ignores cancellation", async () => {
    http.mockImplementation(async () => {
      invalidateAuthSession()
      return new Response("", { status: 403 })
    })
    await expect(fetchWithPresignRetry(signed)).rejects.toMatchObject({ name: "AbortError" })
    expect(http).toHaveBeenCalledOnce()
    expect(http.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })

  it.each([206, 403, 404])("does not initiate a save for incomplete or unavailable input (%s)", async status => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    http.mockResolvedValue(new Response("not a file", { status }))
    await expect(downloadUrlAsFile("/api/files/demo/original", "report.docx")).rejects.toThrow("download_failed_" + status)
    expect(click).not.toHaveBeenCalled()
    expect(http).toHaveBeenCalledOnce()
  })

  it.each([
    [409, "DOCUMENT_VERSION_INVALID", "versionInvalid"],
    [404, "DOCUMENT_VERSION_UNAVAILABLE", "versionUnavailable"],
    [409, "DOCUMENT_VERSION_UNAVAILABLE", "versionUnavailable"],
    [502, "DOCUMENT_VERSION_UNAVAILABLE", "versionUnavailable"],
    [503, "DOCUMENT_VERSION_UNAVAILABLE", "versionUnavailable"],
    [413, "ARTIFACT_SIZE_LIMIT", "artifactLimit"],
    [409, "PREVIEW_CONVERSION", "download_failed_409"],
    [403, "DOCUMENT_VERSION_INVALID", "download_failed_403"],
    [409, "ARTIFACT_SIZE_LIMIT", "download_failed_409"],
  ] as const)("classifies %i %s without saving or exposing a private response", async (status, code, expected) => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    http.mockImplementation(async () => Response.json({ code, error: "private storage detail" }, { status }))
    await expect(downloadUrlAsFile("/api/agent/artifact/abcde123456789fd?name=test.docx", "test.docx"))
      .rejects.toMatchObject({ message: expected })
    expect(click).not.toHaveBeenCalled()
    // The authenticated GET transport already retries a 502/503 once.
    expect(http).toHaveBeenCalledTimes(status === 502 || status === 503 ? 2 : 1)
    for (const [path, options] of http.mock.calls) {
      expect(String(path)).toContain("/api/agent/artifact/abcde123456789fd?name=test.docx")
      expect(options?.method || "GET").toBe("GET")
    }
  })

  it.each(["/api/files/id/original", "https://other.example.test/api/agent/artifact/abcde123456789fd"])(
    "keeps other sources on their existing error path (%s)", async source => {
      http.mockResolvedValue(Response.json({ code: "DOCUMENT_VERSION_INVALID" }, { status: 409 }))
      await expect(downloadUrlAsFile(source, "data.docx")).rejects.toThrow("download_failed_409")
    },
  )

  it("preserves the statistical reader body unless the version itself failed", async () => {
    const path = "/api/agent/artifact/abcde123456789fd/preview.data?limit=100"
    const signal = new AbortController().signal
    const other = Response.json({ code: "PREVIEW_INVALID", error: "No data" }, { status: 409 })
    expect(await (await checkedVersionResponse(other, path, signal)).json()).toEqual({ code: "PREVIEW_INVALID", error: "No data" })
    await expect(checkedVersionResponse(Response.json({ code: "DOCUMENT_VERSION_INVALID" }, { status: 409 }), path, signal))
      .rejects.toMatchObject({ code: "versionInvalid" })
  })

  it("can leave a stalled error response on session change without showing a stale refusal", async () => {
    const cancel = vi.fn()
    const pending = new Response(new ReadableStream({ cancel }), {
      status: 409, headers: { "content-type": "application/json" },
    })
    const controller = new AbortController()
    const result = checkedVersionResponse(pending, "/api/agent/artifact/abcde123456789fd", controller.signal)
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
  })

  const artifact = "/api/agent/artifact/abcdef1234567890?name=copy.docx"
  function observeDownload() {
    const create = vi.fn((_blob: Blob) => "blob:fixture")
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: vi.fn() }))
    return { create, click: vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {}) }
  }

  it.each([
    ["Copy.DOCX", 0, "0", ""],
    ["Copy.xlsx", 2, "4", "identity"],
    ["Copy.pptx", 6, "4", ""],
    ["Copy.pdf", 0, "5", "gzip"],
    ["Copy.sav", 0, null, ""],
  ] as const)("does not offer partial binary bytes as a successful %s download", async (name, bytes, length, encoding) => {
    const { create, click } = observeDownload()
    const headers = new Headers()
    if (length !== null) headers.set("Content-Length", length)
    if (encoding) headers.set("Content-Encoding", encoding)
    http.mockResolvedValue(new Response(new Uint8Array(bytes), { headers }))
    vi.useFakeTimers()
    try {
      await expect(downloadUrlAsFile(artifact, name)).rejects.toMatchObject({ code: "versionInvalid" })
      expect(http).toHaveBeenCalledOnce()
      expect(create).not.toHaveBeenCalled()
      expect(click).not.toHaveBeenCalled()
    } finally {
      vi.runOnlyPendingTimers()
      vi.useRealTimers()
    }
  })

  it.each([
    [artifact, "Copy.docx", 4, "4", ""],
    [artifact, "Copy.docx", 4, "2", "gzip"],
    [artifact, "Copy.xlsx", 4, null, ""],
    [artifact, "Empty.txt", 0, "0", ""],
    [artifact, "Empty.csv", 0, "0", ""],
    ["/api/files/demo/original", "Copy.docx", 0, "0", ""],
  ] as const)("preserves %s %s (%i bytes, length %s, encoding %s)", async (path, name, bytes, length, encoding) => {
    const { create, click } = observeDownload()
    const headers = new Headers()
    if (length !== null) headers.set("Content-Length", length)
    if (encoding) headers.set("Content-Encoding", encoding)
    http.mockResolvedValue(new Response(new Uint8Array(bytes), { headers }))
    vi.useFakeTimers()
    try {
      await downloadUrlAsFile(path, name)
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ size: bytes }))
      expect(click).toHaveBeenCalledOnce()
    } finally {
      vi.runOnlyPendingTimers()
      vi.useRealTimers()
    }
  })
})
