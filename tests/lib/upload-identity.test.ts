import { createHash, webcrypto } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkUploadProof, identifyUpload } from "@/lib/composer/upload-identity"
import {
  ChunkedUploadHttpError, ChunkedUploadPausedError, createHttpChunkTransport, fingerprintFile, runResumableUpload,
  type ChunkedUploadStatus, type ResumeRecord, type ResumableUploadTransport,
} from "@/lib/composer/resumable-upload"

const sha256 = (source: string) => createHash("sha256").update(source).digest("hex")
const stamp = 1700000000000
const original = "original"
const selected = "editado!"
const scope = JSON.stringify(["alice", "work", "project", "chat"])
const makeFile = (value = selected, dir = "Uno") => Object.assign(
  new File([value], "ejemplo.txt", { lastModified: stamp, type: "text/plain" }),
  { relativePath: dir + "/ejemplo.txt" },
)
const range = (offset: number, text: string) => ({ offset, length: text.length, sha256: sha256(text) })
const record: ResumeRecord = { uploadId: "b".repeat(32), size: 8, chunkSize: 4, totalChunks: 2, savedAt: stamp }
const status = (value: string, completed = false): ChunkedUploadStatus => ({
  ...record, completed, received: completed ? [0, 1] : [1],
  contentProof: { version: 1, ranges: [
    ...(completed ? [range(0, value.slice(0, 4))] : []), range(4, value.slice(4)),
  ] },
})

beforeEach(() => { vi.stubGlobal("crypto", webcrypto) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe("resumable upload identity", () => {
  it("binds every byte, selection path, owner, workspace, project and chat to an opaque key", async () => {
    const file = makeFile()
    const content = await identifyUpload(file, scope)
    expect(content).toEqual({ key: expect.stringMatching(/^v2:[0-9a-f]{64}$/), blocks: [sha256(selected)] })
    expect(fingerprintFile(file)).toBe(fingerprintFile(makeFile(original)))
    expect(await identifyUpload(makeFile(), scope)).toEqual(content)
    const variants: Array<[File, string]> = [
      [makeFile(original), scope], [makeFile(selected, "Dos"), scope],
      ...["alice", "work", "project", "chat"].map(part => [file, scope.replace(part, "otro")] as [File, string]),
    ]
    const keys = await Promise.all(variants.map(async ([value, id]) => (await identifyUpload(value, id))?.key))
    expect(new Set([content?.key, ...keys])).toHaveLength(7)
    expect(keys.every(key => key && /^v2:[0-9a-f]{64}$/.test(key))).toBe(true)
  })

  it("detects a change in the middle block even when the first and final blocks match", async () => {
    const block = "a".repeat(8 * 1024 * 1024)
    const before = await identifyUpload(makeFile(block + block + "fin"), scope)
    const after = await identifyUpload(makeFile(block + block.slice(1) + "!" + "fin"), scope)
    expect(before?.blocks).toEqual([sha256(block), sha256(block), sha256("fin")])
    expect(after?.blocks).toEqual([sha256(block), sha256(block.slice(1) + "!"), sha256("fin")])
    expect(after?.key).not.toBe(before?.key)
  }, 20_000)

  it("keeps verification enabled when a progress observer fails and permits cancellation during reads", async () => {
    const file = makeFile()
    expect(await identifyUpload(file, scope, undefined, () => { throw new Error("observer failed") }))
      .toEqual(await identifyUpload(file, scope))
    const controller = new AbortController()
    const h = scenario(status(selected))
    await expect(runResumableUpload({
      transport: h.transport, file, chunkBytes: 4, signal: controller.signal, resumeStore: h.store,
      onProgress: (_pct, _loaded, _total, stats) => { if (stats.phase === "preparing") controller.abort() },
    })).rejects.toMatchObject({ name: "AbortError" })
    for (const op of ["status", "init", "abort", "putChunk", "complete"] as const) expect(h.transport[op]).not.toHaveBeenCalled()
    expect(h.records.get(h.key)).toEqual(record)
  })

  it("does not confuse a cancelled or unreadable selection with a content match", async () => {
    const file = makeFile()
    const abort = new AbortController()
    vi.spyOn(file, "slice").mockImplementationOnce(() => { throw new Error("source gone") })
    expect(await identifyUpload(file, scope)).toBeNull()
    vi.spyOn(file, "slice").mockImplementationOnce(() => {
      abort.abort()
      return new Blob([selected])
    })
    await expect(identifyUpload(file, scope, abort.signal)).rejects.toMatchObject({ name: "AbortError" })
  })

  it.each([
    ["gap", { contentProof: { version: 1, ranges: [] } }],
    ["duplicate", { received: [1, 1] }],
    ["empty part", { receivedParts: { 0: [] }, partSize: 8 * 1024 ** 2 }],
    ["overlap", { receivedParts: { 1: [0] }, partSize: 8 * 1024 ** 2 }],
    ["offset", { contentProof: { version: 1, ranges: [range(3, "ado!")] } }],
    ["length", { contentProof: { version: 1, ranges: [range(4, "ado")] } }],
    ["bad digest", { contentProof: { version: 1, ranges: [{ ...range(4, "ado!"), sha256: "x" }] } }],
    ["future format", { contentProof: { version: 2, ranges: [range(4, "ado!")] } }],
    ["extra", { contentProof: { version: 1, ranges: [range(4, "ado!"), range(0, "edit")] } }],
    ["incomplete", { completed: true }],
    ["invalid layout", { totalChunks: 2 ** 32 }],
  ] as const)("rejects incomplete proof · %s", async (_label, patch) => {
    const file = makeFile()
    const content = (await identifyUpload(file, scope))!
    const saved = Object.assign(status(selected), patch)
    expect(await checkUploadProof(file, content, saved)).toBe("unknown")
  })
})

function scenario(state: ChunkedUploadStatus, key = fingerprintFile(makeFile())!) {
  const file = makeFile()
  const records = new Map([[key, record]])
  const store = {
    get: (k: string) => records.get(k) ?? null,
    set: vi.fn((k: string, r: ResumeRecord) => { records.set(k, r) }),
    remove: vi.fn((k: string) => { records.delete(k) }),
  }
  const transport: ResumableUploadTransport<string> = {
    init: vi.fn(async () => ({ ...record, uploadId: "c".repeat(32) })),
    status: vi.fn(async () => state),
    putChunk: vi.fn(async () => undefined),
    complete: vi.fn(async id => id),
    abort: vi.fn(async () => undefined),
  }
  const run = () => runResumableUpload({ transport, file, chunkBytes: 4, resumeScope: scope, resumeStore: store, parallel: 1 })
  return { records, store, transport, run, key }
}

describe("exclusive ownership of a resumed upload", () => {
  it("uses the opaque destination key and also protects shared legacy receipts", async () => {
    const h = scenario(status(selected))
    const names: string[] = []
    const request = vi.fn((name: string, opts: LockOptions, run: (value: unknown) => Promise<string>) => {
      expect(opts).toEqual({ ifAvailable: true, mode: "exclusive" })
      names.push(name)
      return run(names.length === 2 ? null : { name })
    })
    vi.stubGlobal("navigator", { locks: { request } })
    await expect(h.run()).rejects.toBeInstanceOf(ChunkedUploadPausedError)
    expect(names).toEqual([expect.stringMatching(/^sira:upload:v2:[a-f0-9]{64}$/), "sira:upload:receipt:" + record.uploadId])
    expect(h.transport.status).not.toHaveBeenCalled()
    expect(h.transport.abort).not.toHaveBeenCalled()
    expect(h.transport.init).not.toHaveBeenCalled()
    expect(h.records.get(h.key)).toEqual(record)
    expect(await h.run()).toBe(record.uploadId)
  })

  it("without Web Locks, a competing in-tab attempt cannot cancel the first or issue a second request", async () => {
    vi.stubGlobal("navigator", {})
    const h = scenario(status(selected))
    let resume!: () => void
    let entered!: () => void
    const held = new Promise<void>(resolve => { resume = resolve })
    const ready = new Promise<void>(resolve => { entered = resolve })
    vi.mocked(h.transport.status).mockImplementationOnce(async () => {
      entered()
      await held
      return status(selected)
    })
    const first = h.run()
    await ready
    try { await expect(h.run()).rejects.toBeInstanceOf(ChunkedUploadPausedError) }
    finally { resume() }
    expect(await first).toBe(record.uploadId)
    expect(h.transport.status).toHaveBeenCalledOnce()
    expect(h.transport.putChunk).toHaveBeenCalledOnce()
    expect(h.transport.complete).toHaveBeenCalledOnce()
    expect(h.transport.abort).not.toHaveBeenCalled()
  })

  it("does not fall back to another dispatch if the lock API rejects", async () => {
    const h = scenario(status(selected))
    vi.stubGlobal("navigator", { locks: { request: vi.fn().mockRejectedValue(new Error("unavailable")) } })
    await expect(h.run()).rejects.toBeInstanceOf(ChunkedUploadPausedError)
    expect(h.transport.status).not.toHaveBeenCalled()
    expect(h.transport.init).not.toHaveBeenCalled()
    expect(h.transport.abort).not.toHaveBeenCalled()
  })
})

describe("ambiguous close", () => {
  it.each(["unconfirmed", "unfinished"] as const)("restarts a missing v2 session only before close · %s", async phase => {
    const key = (await identifyUpload(makeFile(), scope))!.key
    const h = scenario(status(selected), key)
    if (phase === "unconfirmed") h.records.set(key, { ...record, closePending: true })
    vi.mocked(h.transport.status).mockRejectedValueOnce(new ChunkedUploadHttpError(404, "Expired", { code: "upload_not_found" }))
    if (phase === "unconfirmed") {
      await expect(h.run()).rejects.toMatchObject({ needsCopyConfirmation: true })
      expect(h.records.get(key)?.closePending).toBe(true)
      expect(h.transport.init).not.toHaveBeenCalled()
      expect(h.transport.complete).not.toHaveBeenCalled()
    } else {
      expect(await h.run()).toBe("c".repeat(32))
      expect(h.transport.init).toHaveBeenCalledOnce()
      expect(h.records.size).toBe(0)
    }
    expect(h.transport.abort).not.toHaveBeenCalled()
  })

  it.each(["durable", "cancel-in-wait", "gone"] as const)("keeps intent after ambiguous completion · %s", async mode => {
    const file = makeFile()
    const key = (await identifyUpload(file, scope))!.key
    const h = scenario(status(selected), key)
    h.records.clear()
    const controller = new AbortController()
    const abort = () => {
      controller.abort()
      throw new DOMException("Cancelled", "AbortError")
    }
    let persisted
    vi.mocked(h.transport.complete).mockImplementationOnce(async () => {
      persisted = h.records.get(key)?.closePending
      if (mode === "durable") return abort()
      throw new ChunkedUploadHttpError(mode === "gone" ? 404 : 0, "No receipt")
    })
    const action = runResumableUpload({
      transport: h.transport, file, chunkBytes: 4, resumeScope: scope, resumeStore: h.store,
      signal: controller.signal, wait: async () => abort(),
    })
    if (mode === "gone") await expect(action).rejects.toMatchObject({ needsCopyConfirmation: true })
    else await expect(action).rejects.toMatchObject({ name: "AbortError" })
    expect(persisted).toBe(true)
    expect(h.transport.abort).not.toHaveBeenCalled()
    expect(h.records.get(key)).toMatchObject({ closePending: true, uploadId: "c".repeat(32) })
    expect(h.transport.init).toHaveBeenCalledOnce()
    expect(h.transport.complete).toHaveBeenCalledOnce()
  })
})

describe("legacy receipt recovery", () => {
  it.each([false, true])("uses a fresh session without touching a name collision · completed %s", async completed => {
    const h = scenario(status(original, completed))
    const id = await h.run()
    expect(id).toBe("c".repeat(32))
    expect(h.transport.status).toHaveBeenCalledWith(record.uploadId, undefined, true)
    expect(h.transport.init).toHaveBeenCalledOnce()
    expect(h.transport.putChunk).toHaveBeenCalledTimes(2)
    expect(h.transport.putChunk).toHaveBeenNthCalledWith(1, expect.objectContaining({ uploadId: id, index: 0 }))
    expect(h.transport.putChunk).toHaveBeenNthCalledWith(2, expect.objectContaining({ uploadId: id, index: 1 }))
    expect(h.transport.complete).toHaveBeenCalledExactlyOnceWith(id, undefined, undefined)
    expect(h.transport.abort).not.toHaveBeenCalled()
    expect([...h.records]).toEqual([[h.key, record]])
  })

  it.each([false, true])("uses matching old bytes only with a verified close · completed %s", async completed => {
    const h = scenario(status(selected, completed))
    expect(await h.run()).toBe(record.uploadId)
    expect(h.transport.init).not.toHaveBeenCalled()
    expect(h.transport.putChunk).toHaveBeenCalledTimes(completed ? 0 : 1)
    expect(h.transport.complete).toHaveBeenCalledExactlyOnceWith(record.uploadId, undefined, [sha256(selected)])
    expect(h.records.size).toBe(0)
  })

  it.each(["missing", "invalid", "wrong-id", "changed"] as const)("pauses a v2 restore before writing · %s", async mode => {
    const content = (await identifyUpload(makeFile(), scope))!
    const state = status(mode === "changed" ? original : selected)
    if (mode === "missing") delete state.contentProof
    if (mode === "invalid") state.contentProof!.ranges.length = 0
    if (mode === "wrong-id") state.uploadId = "d".repeat(32)
    const h = scenario(state, content.key)
    await expect(h.run()).rejects.toBeInstanceOf(ChunkedUploadPausedError)
    expect(h.records.get(content.key)).toEqual(record)
    for (const op of ["init", "abort", "putChunk", "complete"] as const) expect(h.transport[op]).not.toHaveBeenCalled()
  })

  it("does not erase a replacement receipt after a delayed successful close", async () => {
    const h = scenario(status(selected, true))
    const replacement = { ...record, uploadId: "e".repeat(32) }
    vi.mocked(h.transport.complete).mockImplementationOnce(async id => {
      h.records.set(h.key, replacement)
      return id
    })
    expect(await h.run()).toBe(record.uploadId)
    expect(h.records.get(h.key)).toEqual(replacement)
  })

  it("disables persistence without Web Crypto and never trusts a legacy receipt by metadata", async () => {
    vi.stubGlobal("crypto", {})
    const h = scenario(status(selected))
    await expect(h.run()).rejects.toBeInstanceOf(ChunkedUploadPausedError)
    expect(h.transport.putChunk).not.toHaveBeenCalled()
    expect(h.transport.abort).not.toHaveBeenCalled()
    h.records.clear()
    await h.run()
    expect(h.store.set).not.toHaveBeenCalled()
    expect(h.transport.init).toHaveBeenCalledOnce()
  })

  it.each([200, 404, 409, 503])("preserves the receipt on a missing or conflicting close proof · %s", async code => {
    const h = scenario(status(selected, true))
    const calls: string[] = []
    const transport = createHttpChunkTransport({
      baseURL: "http://127.0.0.1",
      prepare: async (_url, init) => init,
      fetch: async (path, init) => {
        calls.push(init.method + " " + path)
        if (init.method === "GET") return Response.json(status(selected, true))
        const failure = code === 404 ? "upload_not_found" : code === 409 ? "upload_content_conflict" : "upload_content_unavailable"
        return Response.json(code === 200 ? { files: [{ id: "unconfirmed" }] } : { code: failure }, { status: code })
      },
    })
    await expect(runResumableUpload({ transport, file: makeFile(), chunkBytes: 4, resumeStore: h.store }))
      .rejects.toBeInstanceOf(ChunkedUploadPausedError)
    const prefix = "/files/upload/chunked/" + record.uploadId
    expect(calls).toEqual(["GET " + prefix + "?verifyContent=1", "POST " + prefix + "/complete-verified"])
    expect(h.records.get(h.key)).toEqual(record)
  })
})
