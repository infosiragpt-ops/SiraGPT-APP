import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearAuthenticatedFetchCsrfCache, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { projectsService } from "@/lib/projects-service"

afterEach(() => { vi.unstubAllGlobals(); clearAuthenticatedFetchCsrfCache() })

type UploadCapableProjectsService = typeof projectsService & {
  uploadFiles(files: File[]): Promise<Array<{ id: string }>>
}

describe("project upload cookie session transport", () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    localStorage.clear()
    clearAuthenticatedFetchCsrfCache()
    vi.clearAllMocks()
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ csrfToken: "csrf-upload" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        files: [{ id: "file-1" }],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }))
    vi.stubGlobal("fetch", fetchMock)
  })

  it("uses cookie credentials and CSRF while preserving the FormData boundary", async () => {
    const upload = (projectsService as UploadCapableProjectsService).uploadFiles
    expect(upload).toBeTypeOf("function")

    const files = [new File(["project context"], "context.txt", { type: "text/plain" })]
    const result = await upload(files)

    expect(result).toEqual([{ id: "file-1" }])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1]
    expect(String(uploadUrl)).toMatch(/\/files\/upload$/)
    expect(uploadInit?.credentials).toBe("include")
    expect(uploadInit?.body).toBeInstanceOf(FormData)

    const headers = new Headers(uploadInit?.headers)
    expect(headers.get("X-CSRF-Token")).toBe("csrf-upload")
    expect(headers.has("Authorization")).toBe(false)
    expect(headers.has("Content-Type")).toBe(false)
  })
})

const chunked = vi.hoisted(() => ({ load: vi.fn(), send: vi.fn() }))
vi.mock("@/lib/api", () => {
  chunked.load()
  return { apiClient: { uploadFileChunked: chunked.send } }
})

const KiB = 1024
const documentFile = (name: string, size = 1) => new File([new Uint8Array(size)], name, { type: "text/plain" })
const target = () => ({ owner: "person", attachTo: "book", signal: new AbortController().signal })
const csrf = () => Response.json({ csrfToken: "csrf-test" })

describe("project uploads by selection", () => {
  const fetchMock = vi.fn<typeof fetch>()
  const normal = (init?: RequestInit) => (init?.body as FormData).getAll("files").map(file => (file as File).name)
  beforeEach(() => {
    localStorage.clear()
    invalidateAuthSession()
    clearAuthenticatedFetchCsrfCache()
    fetchMock.mockReset().mockResolvedValueOnce(csrf())
    chunked.send.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  it("gives each deliberate project creation its own request key without changing the input", async () => {
    const data = { name: "Vientos", organizationId: "org" }
    fetchMock.mockImplementation(async () => Response.json({ project: { id: "project", ...data } }))
    await projectsService.create(data)
    await projectsService.create(data, new AbortController().signal)
    const posts = fetchMock.mock.calls.filter(([, request]) => request?.method === "POST")
    expect(posts).toHaveLength(2)
    const keys = posts.map(([, request]) => {
      const headers = new Headers(request?.headers)
      expect(headers.get("X-CSRF-Token")).toBe("csrf-test")
      expect(JSON.parse(String(request?.body))).toEqual(data)
      return headers.get("Idempotency-Key")
    })
    for (const key of keys) expect(key).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    expect(new Set(keys).size).toBe(2)
  })

  it.each(["prepare", "response"])("does not finish a project creation across a session switch during %s", async stage => {
    if (stage === "prepare") fetchMock.mockReset().mockImplementationOnce(async () => { invalidateAuthSession(); return csrf() })
    fetchMock.mockImplementationOnce(async () => {
      invalidateAuthSession()
      return Response.json({ project: { id: "previous", name: "Anterior" } })
    })
    await expect(projectsService.create({ name: "Anterior" })).rejects.toMatchObject({ name: "AbortError" })
    expect(fetchMock.mock.calls.filter(([, request]) => request?.method === "POST")).toHaveLength(stage === "prepare" ? 0 : 1)
  })

  it("checks total and family caps before splitting, without truncating the selection", async () => {
    for (const files of [Array(251).fill(documentFile("file.pdf")), Array(1001).fill(documentFile("file.md"))]) {
      await expect(projectsService.uploadFiles(files)).rejects.toMatchObject({ key: "uploadLimit" })
    }
    expect(fetchMock).not.toHaveBeenCalled()
    expect(chunked.send).not.toHaveBeenCalled()
    expect(await projectsService.uploadFiles([])).toEqual([])
  })

  const ready = (id: string, fields = {}) => ({
    receiptStatus: "ready", files: [{ index: 0, success: true, id, size: 1, ...fields }],
  })

  it("sends one receipt-bound form per project sub-batch without a chat id, even when names repeat", async () => {
    const files = Array.from({ length: 51 }, () => documentFile("same.txt"))
    let batch = 0
    fetchMock.mockImplementation(async (url, init) => {
      if (!String(url).endsWith("/upload")) return Response.json({ attached: true })
      const number = batch++
      return Response.json({
        receiptStatus: "ready",
        files: normal(init).map((name, index) => ({ id: number + "-" + index, success: true, index, name, size: 1 })),
      })
    })
    expect(await projectsService.uploadFiles(files, target())).toHaveLength(51)
    const posts = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/upload"))
    expect(posts).toHaveLength(2)
    const keys = posts.map(([, init]) => {
      const headers = new Headers(init?.headers)
      const body = init?.body as FormData
      expect(headers.has("Content-Type")).toBe(false)
      expect(headers.get("X-CSRF-Token")).toBe("csrf-test")
      expect(body.get("asyncProcessing")).toBe("1")
      expect(body.get("uploadReceipt")).toBe("1")
      expect(body.has("chatId")).toBe(false)
      return headers.get("Idempotency-Key")
    })
    expect(keys.every(Boolean)).toBe(true)
    expect(new Set(keys).size).toBe(2)
    expect(chunked.load).not.toHaveBeenCalled()
  })

  it.each(["lost", "truncated", "pending", "gateway"])("reads the exact project receipt after %s without resubmitting bytes", async mode => {
    fetchMock.mockImplementationOnce(async () => {
      if (mode === "lost") throw Error("lost")
      if (mode === "truncated") return new Response('{"receiptStatus":')
      return mode === "pending" ? Response.json({ receiptStatus: "pending" }, { status: 202 }) : new Response(null, { status: 503 })
    }).mockResolvedValueOnce(Response.json(ready("saved"))).mockResolvedValueOnce(Response.json({ attached: true }))
    expect(await projectsService.uploadFiles([documentFile("only.txt")], target())).toEqual([{ id: "saved" }])
    const [, [send, post], [lookup, read], [attach]] = fetchMock.mock.calls
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(String(send)).toMatch(/\/files\/upload$/)
    expect(String(lookup)).toMatch(/\/files\/upload\/receipt$/)
    expect(String(attach)).toMatch(/\/projects\/book\/files\/saved$/)
    expect(read).toMatchObject({ method: "GET", cache: "no-store", redirect: "error" })
    const key = new Headers(post?.headers).get("Idempotency-Key")
    expect(key).toBeTruthy()
    expect(new Headers(read?.headers).get("Idempotency-Key")).toBe(key)
    expect(read?.body).toBeUndefined()
  })

  it.each(["foreign", "chat", "position", "size", "missing", "pending", "legacy", "denied", "failed", "switched"])(
    "rejects %s on receipt lookup and never launches a second upload",
    async mode => {
      fetchMock.mockRejectedValueOnce(Error("reset")).mockImplementationOnce(async () => {
        if (mode === "switched") invalidateAuthSession()
        if (mode === "legacy") return Response.json({ files: [{ id: "older" }] })
        if (mode === "denied") return new Response(null, { status: 401 })
        if (mode === "pending" || mode === "missing") return Response.json({ receiptStatus: mode })
        const fields = {
          foreign: { userId: "other" }, chat: { chatId: "another" }, position: { index: 1 },
          size: { size: 99 }, failed: { success: false }, switched: {},
        }
        return Response.json(ready("untrusted", fields[mode as keyof typeof fields]))
      })
      const result = projectsService.uploadFiles([documentFile("only.txt")], target())
      await expect(result).rejects.toMatchObject(mode === "switched" ? { name: "AbortError" } : { key: "partialUpload" })
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(fetchMock.mock.calls.map(([, request]) => request?.method)).toEqual(["GET", "POST", "GET"])
    },
  )

  it("keeps cookie and CSRF on every normal batch and does not eagerly load the upload client", async () => {
    const files = Array.from({ length: 51 }, (_, i) => documentFile(i + ".txt"))
    fetchMock.mockImplementation(async (_url, init) => Response.json({ files: normal(init).map(id => ({ id })) }))
    const response = await projectsService.uploadFiles(files.values())
    expect(response.map(file => file.id)).toEqual(files.map(file => file.name))
    expect(fetchMock.mock.calls.slice(1).map(([, init]) => normal(init).length)).toEqual([50, 1])
    for (const [url, init] of fetchMock.mock.calls.slice(1)) {
      expect(String(url)).toMatch(/\/files\/upload$/)
      expect(init?.credentials).toBe("include")
      const headers = new Headers(init?.headers)
      expect(headers.get("X-CSRF-Token")).toBe("csrf-test")
      expect(headers.has("Content-Type")).toBe(false)
      expect(headers.has("Authorization")).toBe(false)
    }
    expect(chunked.load).not.toHaveBeenCalled()
  })

  it("splits 6+6 MiB, packs exactly 8 MiB and isolates one large file without reordering the folder", async () => {
    const MiB = 1024 * KiB
    const files = [6, 6, 2, 9, 1].map((size, index) => documentFile(index + ".txt", size * MiB))
    const events: string[] = []
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/upload")) {
        const ids = normal(init)
        events.push("form-" + ids.join("+"))
        return Response.json({ files: ids.map(id => ({ id, success: true, userId: "person" })) })
      }
      events.push("attach-" + String(url).split("/projects/book/files/").at(-1))
      return Response.json({ attached: true })
    })
    chunked.send.mockImplementationOnce(async (file, options) => {
      expect(options).toMatchObject({ resume: false, signal: { aborted: false } })
      events.push("isolated-" + file.name)
      return { files: [{ id: file.name, processingStage: "uploaded" }] }
    })
    const uploaded = await projectsService.uploadFiles(files, target())
    expect(uploaded.map(file => file.id)).toEqual(files.map(file => file.name))
    expect(events).toEqual(["form-0.txt", "attach-0.txt", "form-1.txt+2.txt", "attach-1.txt", "attach-2.txt",
      "isolated-3.txt", "attach-3.txt", "form-4.txt", "attach-4.txt"])
    expect(chunked.send).toHaveBeenCalledOnce()
  })

  it("attaches only confirmed files in a mixed 200 response and stops before sending another batch", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ files: [
      { id: "a", success: true }, { id: "failed", success: false, error: "empty" }, { id: "c" },
    ] })).mockImplementation(async () => Response.json({ attached: true }))
    await expect(projectsService.uploadFiles([
      documentFile("a.txt"), documentFile("b.txt"), documentFile("c.txt"), documentFile("large.txt", 8 * 1024 * KiB),
    ], target())).rejects.toMatchObject({ key: "partialUpload", values: { count: 2, total: 4 } })
    expect(fetchMock.mock.calls.slice(2).map(([url]) => String(url).split("/projects/book/files/").at(-1))).toEqual(["a", "c"])
    expect(chunked.send).not.toHaveBeenCalled()
  })

  it.each(["unknown", "wrong owner", "duplicate", "unacknowledged", "lost"])("stops at an invalid receipt (%s)", async reason => {
    const second = reason === "duplicate" ? { id: "a" } : { id: "b", userId: reason === "wrong owner" ? "other" : "person" }
    fetchMock.mockResolvedValueOnce(Response.json({ files: reason === "unknown" ? [] : [{ id: "a" }, second] }))
    if (reason === "lost") fetchMock.mockRejectedValueOnce(new Error("interrupted"))
    else fetchMock.mockResolvedValueOnce(Response.json({ attached: reason !== "unacknowledged" }))
    await expect(projectsService.uploadFiles([documentFile("x"), documentFile("y")], target()))
      .rejects.toMatchObject({ key: "partialUpload", values: { count: 0, total: 2 } })
    expect(fetchMock).toHaveBeenCalledTimes(["lost", "unacknowledged"].includes(reason) ? 3 : 2)
  })

  it.each(["401", "missing receipt", "interrupted chunk"])("reports earlier attachments and never replays them after %s", async stage => {
    const files = [documentFile("a", 5 * 1024 * KiB), documentFile("b", 5 * 1024 * KiB), documentFile("c", 5 * 1024 * KiB)]
    fetchMock.mockResolvedValueOnce(Response.json({ files: [{ id: "a" }] }))
      .mockResolvedValueOnce(Response.json({ attached: true }))
    if (stage === "401") fetchMock.mockResolvedValueOnce(Response.json({ error: "expired" }, { status: 401 }))
    if (stage === "missing receipt") fetchMock.mockResolvedValueOnce(Response.json({ files: [] }))
    if (stage === "interrupted chunk") {
      files[1] = documentFile("large", 8 * 1024 * KiB)
      chunked.send.mockRejectedValueOnce(new Error("interrupted"))
    }
    await expect(projectsService.uploadFiles(files, target())).rejects.toMatchObject({
      key: "partialUpload", values: { count: 1, total: 3 },
    })
    expect(fetchMock).toHaveBeenCalledTimes(stage === "interrupted chunk" ? 3 : 4)
    expect(chunked.send).toHaveBeenCalledTimes(stage === "interrupted chunk" ? 1 : 0)
  })

  it.each(["csrf", "multipart", "isolated", "attach", "unmount"])("stops the selection if its session ends during %s", async stage => {
    const controller = new AbortController()
    const cancel = () => stage === "unmount" ? controller.abort() : invalidateAuthSession()
    if (stage === "csrf") fetchMock.mockReset().mockImplementationOnce(async () => { cancel(); return csrf() })
    fetchMock.mockImplementationOnce(async () => {
      if (stage === "multipart" || stage === "unmount") cancel()
      return Response.json({ files: [{ id: "x" }, { id: "y" }] })
    }).mockImplementationOnce(async () => { cancel(); return Response.json({ attached: true }) })
    chunked.send.mockImplementationOnce(async (_file, options) => {
      cancel()
      expect(options.signal.aborted).toBe(true)
      return { files: [{ id: "isolated" }] }
    })
    const files = [documentFile("x"), documentFile("y"), documentFile("large", 8 * 1024 * KiB)]
    if (stage === "isolated") files.reverse()
    await expect(projectsService.uploadFiles(files, { ...target(), signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" })
    expect(fetchMock).toHaveBeenCalledTimes(stage === "isolated" ? 0 : stage === "csrf" ? 1 : stage === "attach" ? 3 : 2)
    expect(chunked.send).toHaveBeenCalledTimes(stage === "isolated" ? 1 : 0)
  })
})
