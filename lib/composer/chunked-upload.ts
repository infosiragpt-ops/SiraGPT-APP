/**
 * New transfers must fit the smallest hop, including Next's request clone.
 * Previously accepted chunk sizes still identify their original byte ranges.
 */

import { isMediaUpload } from "../attachment-ingest"
import { MAX_PROXIED_UPLOAD_BYTES } from "./upload-batching"

function envInt(value: string | undefined, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function proxiedBytes(valueInMiB: string | undefined): number {
  const requested = Math.floor(envInt(valueInMiB, 8) * 1024 * 1024)
  return Math.max(1024 * 1024, Math.min(requested, MAX_PROXIED_UPLOAD_BYTES))
}

/** Both limits may be reduced for unstable connections. */
export const CHUNKED_UPLOAD_THRESHOLD_BYTES =
  proxiedBytes(process.env.NEXT_PUBLIC_CHUNKED_UPLOAD_THRESHOLD_MB)

export const CHUNKED_MEDIA_THRESHOLD_BYTES =
  proxiedBytes(process.env.NEXT_PUBLIC_CHUNKED_MEDIA_THRESHOLD_MB)

export const CHUNKED_UPLOAD_CHUNK_BYTES =
  proxiedBytes(process.env.NEXT_PUBLIC_CHUNKED_UPLOAD_CHUNK_MB)

/** Chunks in flight at once (2-3 fill a lossy / high-RTT uplink; capped at 4). */
export const CHUNKED_UPLOAD_PARALLEL =
  Math.min(4, Math.max(1, Math.floor(envInt(process.env.NEXT_PUBLIC_CHUNKED_UPLOAD_PARALLEL, 3))))

export type ChunkPlan = { index: number; start: number; end: number; bytes: number }

export type UploadSizeLike = { size?: number | null; type?: string | null; name?: string | null }

export function shouldUseChunkedUpload(
  file: UploadSizeLike | null | undefined,
  threshold: number = CHUNKED_UPLOAD_THRESHOLD_BYTES,
  mediaThreshold: number = CHUNKED_MEDIA_THRESHOLD_BYTES,
): boolean {
  const size = Number(file?.size)
  if (!Number.isFinite(size)) return false
  if (size >= threshold) return true
  if (!(size >= mediaThreshold)) return false
  return isMediaUpload({ type: file?.type ?? undefined, name: file?.name ?? undefined, size })
}

export function planChunks(totalBytes: number, chunkBytes: number = CHUNKED_UPLOAD_CHUNK_BYTES): ChunkPlan[] {
  const total = Math.max(0, Math.floor(Number(totalBytes) || 0))
  const chunk = Math.max(1, Math.floor(Number(chunkBytes) || CHUNKED_UPLOAD_CHUNK_BYTES))
  const plans: ChunkPlan[] = []
  for (let start = 0, index = 0; start < total; start += chunk, index += 1) {
    const end = Math.min(total, start + chunk)
    plans.push({ index, start, end, bytes: end - start })
  }
  return plans
}

/** 0–100 across the whole file: completed chunks plus the in-flight one. */
export function chunkedUploadPercent(
  totalBytes: number,
  completedBytes: number,
  inFlightLoaded: number = 0,
): number {
  const total = Math.max(1, Number(totalBytes) || 0)
  const done = Math.min(total, Math.max(0, (Number(completedBytes) || 0) + (Number(inFlightLoaded) || 0)))
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

/** Transient failures worth a retry on the same chunk. */
export function isRetriableChunkStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 425 || status === 429 || status === 502 || status === 503 || status === 504
}
