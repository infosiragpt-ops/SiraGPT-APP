import { getAttachmentRelativePath } from "../attachments/folder-selection"
import { MAX_PROXIED_UPLOAD_BYTES as blockBytes } from "./upload-batching"

export type ResumeContent = { key: string; blocks: string[] }
type Source = Blob & { name: string; lastModified?: number }
type Confirmed = {
  size: number
  chunkSize: number
  totalChunks: number
  received: number[]
  completed?: boolean
  receivedParts?: Record<string, number[]>
  partSize?: number
  contentProof?: { version: number; ranges: { offset: number; length: number; sha256: string }[] }
}

// 10 GiB at the server's minimum index size of 1 MiB. Refuse an inconsistent
// layout before building any loops from values returned by an older server.
const maxIndexes = 10240
const hashPattern = /^[0-9a-f]{64}$/

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Upload cancelled", "AbortError")
}

async function read(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  checkSignal(signal)
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer()
  // Some embedded WebViews still expose only FileReader.
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const cancel = () => reader.abort()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error ?? new Error("File unavailable"))
    reader.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"))
    reader.onloadend = () => signal?.removeEventListener("abort", cancel)
    signal?.addEventListener("abort", cancel, { once: true })
    reader.readAsArrayBuffer(blob)
  })
}

async function sha256(input: ArrayBuffer, signal?: AbortSignal): Promise<string> {
  checkSignal(signal)
  const hash = await globalThis.crypto.subtle.digest("SHA-256", input)
  checkSignal(signal)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}

async function rangeHash(file: Source, start: number, length: number, signal?: AbortSignal) {
  const bytes = await read(file.slice(start, start + length), signal)
  if (bytes.byteLength !== length) throw new Error("Incomplete upload source")
  return sha256(bytes, signal)
}

/**
 * The storage key includes all bytes, the selection and its destination.
 * Only the opaque key and the existing upload metadata go to localStorage.
 * At most one block is read at a time. Never substitute a sample or a weak
 * fallback hash for proof that the user reattached the same file.
 */
export async function identifyUpload(
  file: Source, scope: string, signal?: AbortSignal, onRead?: (bytes: number) => void,
): Promise<ResumeContent | null> {
  checkSignal(signal)
  if (!file.size || !Number.isSafeInteger(file.size) || file.size > 10 * 1024 ** 3) return null
  try {
    if (!globalThis.crypto?.subtle) return null
    const blocks = []
    // Report local reads separately. They are never uploaded bytes.
    const progress = (bytes: number) => {
      try { onRead?.(bytes) } catch { /* observers cannot weaken content checks */ }
    }
    progress(0)
    for (let offset = 0; offset < file.size; offset += blockBytes) {
      const length = Math.min(file.size - offset, blockBytes)
      blocks.push(await rangeHash(file, offset, length, signal))
      progress(offset + length)
    }
    const encoded = new TextEncoder().encode(JSON.stringify([
      "upload-v2", scope, getAttachmentRelativePath(file), file.name, file.type, file.size, file.lastModified, blocks,
    ]))
    return { key: "v2:" + await sha256(encoded.buffer, signal), blocks }
  } catch {
    checkSignal(signal)
    return null
  }
}

export type ContentMatch = "match" | "different" | "unknown"

export async function checkUploadProof(
  file: Source,
  content: ResumeContent,
  state: Confirmed,
  signal?: AbortSignal,
): Promise<ContentMatch> {
  checkSignal(signal)
  const { chunkSize, size, totalChunks, received, receivedParts, contentProof } = state
  if (size !== file.size || !Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 64 * 1024 ** 2 ||
      totalChunks !== Math.ceil(size / chunkSize) || totalChunks > maxIndexes ||
      !Array.isArray(received) || received.length > totalChunks ||
      (state.completed && received.length !== totalChunks) ||
      received.some(i => !Number.isInteger(i) || i < 0 || i >= totalChunks) ||
      new Set(received).size !== received.length ||
      contentProof?.version !== 1 || !Array.isArray(contentProof.ranges) ||
      contentProof.ranges.length > 2 * maxIndexes) return "unknown"
  const done = new Set(received)
  const pieces = receivedParts ?? {}
  if (typeof pieces !== "object" || Array.isArray(pieces)) return "unknown"
  for (const key of Object.keys(pieces)) {
    const index = Number(key)
    if (state.partSize !== blockBytes || !Number.isInteger(index) || String(index) !== key ||
        index < 0 || index >= totalChunks || done.has(index)) return "unknown"
    const count = Math.ceil(Math.min(chunkSize, size - index * chunkSize) / blockBytes)
    const parts = pieces[key]
    if (!Array.isArray(parts) || !parts.length || parts.length >= count || new Set(parts).size !== parts.length ||
        parts.some(n => !Number.isInteger(n) || n < 0 || n >= count)) return "unknown"
  }
  // Require exact correspondence to recorded bytes, including disjoint
  // indexes and a legacy layout whose boundaries do not align with ours.
  let cursor = 0
  let different = false
  for (let index = 0; index < totalChunks; index++) {
    const start = index * chunkSize
    const end = Math.min(start + chunkSize, size)
    for (let offset = start, part = 0; offset < end; offset += blockBytes, part++) {
      if (!done.has(index) && !pieces[String(index)]?.includes(part)) continue
      const item = contentProof.ranges[cursor++]
      const length = Math.min(blockBytes, end - offset)
      if (item?.offset !== offset || item.length !== length ||
          typeof item.sha256 !== "string" || !hashPattern.test(item.sha256)) return "unknown"
      try {
        const expected = offset % blockBytes === 0 && length === Math.min(size - offset, blockBytes)
          ? content.blocks[offset / blockBytes] : await rangeHash(file, offset, length, signal)
        if (expected !== item.sha256) different = true
      } catch {
        checkSignal(signal)
        return "unknown"
      }
    }
  }
  if (cursor !== contentProof.ranges.length) return "unknown"
  return different ? "different" : "match"
}
