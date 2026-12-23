import { createHash, webcrypto } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ChunkedUploadPausedError, createHttpChunkTransport, runResumableUpload, type XhrLike,
} from "@/lib/composer/resumable-upload"

const limit = 8 * 1024 * 1024
const uploadId = "c".repeat(32)
const prefix = "/files/upload/chunked/" + uploadId
const first = new Uint8Array(limit).fill(1)
const second = new Uint8Array(limit).fill(2)
const file = new File([first, second, "fin"], "grabacion.mp3", { type: "audio/mpeg", lastModified: 23 })

const proofPath = prefix + "?verifyContent=1"
const ranges = [first, second, "fin"].map((bytes, index) => ({
  offset: index * limit, length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
}))

beforeEach(() => { vi.stubGlobal("crypto", webcrypto) })
afterEach(() => { vi.unstubAllGlobals() })

type Mode = "normal" | "lost" | "missing" | "part-conflict" | "old-server" | "malformed" | "wrong" | "invalid-list" | "ambiguous" | "complete" | "tail"

function scenario(mode: Mode, initial: number[] = []) {
  const calls: string[] = [], put: Array<{ path: string; body: Blob }> = [], progress: number[] = []
  const seen = new Set(initial)
  let reads = 0
  const resumeStore = {
    get: (key: string) => key.startsWith("v2:") ? null : ({ uploadId, size: file.size, chunkSize: 2 * limit, totalChunks: 2, savedAt: Date.now() }),
    set: vi.fn(), remove: vi.fn(),
  }
  const transport = createHttpChunkTransport({
    baseURL: "http://127.0.0.1",
    prepare: async (_url, init) => init,
    fetch: async (path, init) => {
      calls.push(init.method + " " + path)
      if (path === prefix + "/complete-verified") {
        if (JSON.stringify(ranges.map(r => r.sha256)) !== JSON.stringify(JSON.parse(String(init.body)).expectedSha256))
          return Response.json({ code: "upload_content_conflict" }, { status: 409 })
        return Response.json({ files: [{ id: "record" }], contentVerified: true })
      }
      if (path !== (reads ? prefix : proofPath) || init.method !== "GET") return new Response(null, { status: 400 })
      reads++
      return Response.json({
        ...(path === proofPath && { contentProof: {
          version: 1, ranges: ranges.filter((_, i) => mode === "complete" || (i === 2 ? mode !== "tail" : mode === "tail" || seen.has(i))),
        } }),
        uploadId, name: file.name, size: file.size, chunkSize: limit * 2, totalChunks: 2,
        received: mode === "complete" ? [0, 1] : mode === "tail" ? [0] : [1],
        completed: mode === "complete",
        ...(["missing", "complete", "tail"].includes(mode) ? {} : {
          partSize: limit, receivedParts: !seen.size && mode !== "invalid-list" ? {} :
            { "0": mode === "invalid-list" ? [0, 0, 2] : Array.from(seen) },
        }),
      })
    },
    createXhr() {
      let path = ""
      const xhr: XhrLike = {
        withCredentials: true, timeout: 0, status: 200, responseText: "",
        upload: { onprogress: null }, onload: null, onabort: null, ontimeout: null, onerror: null,
        setRequestHeader() {}, getResponseHeader: () => null,
        open(_method, url) { const target = new URL(url); path = target.pathname + target.search },
        abort() { xhr.onabort?.() },
        send(data) {
          const body = data as Blob
          put.push({ path, body })
          const piece = new URL(path, "http://127.0.0.1").searchParams.get("part")
          if (piece === null) { xhr.onload?.(); return }
          const part = Number(piece)
          seen.add(part)
          xhr.upload?.onprogress?.({ loaded: body.size } as ProgressEvent)
          if (mode === "lost" && part === 0 && reads === 1) { xhr.onerror?.(); return }
          if (mode === "part-conflict" || mode === "old-server") {
            xhr.status = mode === "part-conflict" ? 409 : 400
            xhr.responseText = JSON.stringify({ code: mode === "part-conflict" ? "chunk_part_conflict" : "bad_chunk_size" })
          } else {
            xhr.responseText = mode === "malformed" ? "{" : JSON.stringify({
              uploadId, index: 0, part: mode === "wrong" ? part + 1 : part,
              chunkComplete: mode !== "ambiguous" && seen.size === 2,
            })
          }
          xhr.onload?.()
        },
      }
      return xhr
    },
  })
  let time = 1
  const run = () => runResumableUpload({
    transport, file, chunkBytes: limit, parallel: 1, resumeStore, partSlots: null,
    now: () => time, wait: async () => { time += 125 }, timing: { maxPauseMs: 500, progressIntervalMs: 0 },
    onProgress: (_percent, loaded) => progress.push(loaded),
  })
  return { calls, put, run, resumeStore, progress }
}

describe("resuming uploads created with a larger PUT size", () => {
  it.each(["normal", "lost"] as const)("keeps the old index and subdivides only its remaining bytes · %s", async mode => {
    const h = scenario(mode)
    await expect(h.run()).resolves.toEqual({ files: [{ id: "record" }], contentVerified: true })
    expect(h.put.map(p => p.path)).toEqual([prefix + "/0?part=0", prefix + "/0?part=1"])
    expect(h.put.map(p => p.body.size)).toEqual([limit, limit])
    for (const [i, { body }] of h.put.entries()) {
      const read = new FileReader()
      const done = new Promise<number>(resolve => { read.onload = () => resolve(new Uint8Array(read.result as ArrayBuffer)[0]) })
      read.readAsArrayBuffer(body.slice(0, 1))
      expect(await done).toBe(i + 1)
    }
    expect(h.calls).toEqual(["GET " + proofPath, ...(mode === "lost" ? ["GET " + prefix] : []), "POST " + prefix + "/complete-verified"])
    expect(h.progress.at(-1)).toBe(file.size)
    expect(h.progress.every(n => n <= file.size)).toBe(true)
    expect(h.resumeStore.remove).toHaveBeenCalledOnce()
  })

  it("honors an out-of-order piece already on disk", async () => {
    const h = scenario("normal", [1])
    await h.run()
    expect(h.put.map(p => p.path)).toEqual([prefix + "/0?part=0"])
  })

  it.each(["complete", "tail"] as const)("does not need sub-parts for a saved %s", async mode => {
    const h = scenario(mode)
    await h.run()
    expect(h.put.map(p => [p.path, p.body.size])).toEqual(mode === "tail" ? [[prefix + "/1", 3]] : [])
    expect(h.calls).toEqual(["GET " + proofPath, "POST " + prefix + "/complete-verified"])
  })

  it.each(["missing", "invalid-list", "part-conflict", "old-server", "wrong", "malformed", "ambiguous"] as const)(
    "pauses without cancelling, restarting or marking an unconfirmed index complete · %s", async mode => {
      const h = scenario(mode)
      await expect(h.run()).rejects.toBeInstanceOf(ChunkedUploadPausedError)
      expect(h.calls).toEqual(["GET " + proofPath])
      expect(h.put.map(p => p.body.size)).toEqual(["missing", "invalid-list"].includes(mode) ? [] :
        mode === "ambiguous" ? [limit, limit] : [limit])
      expect(h.resumeStore.remove).not.toHaveBeenCalled()
      expect(h.resumeStore.set).not.toHaveBeenCalled()
    },
  )
})
