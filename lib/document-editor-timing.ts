/**
 * Real elapsed time and strictly grounded duration estimation for Word edits.
 *
 * Rules:
 * - Never invent progress, percentage bars, or arbitrary ETAs.
 * - An estimate is returned ONLY when backed by >= MIN_GROUNDED_SAMPLES real
 *   completed edits of the same operation class for the same account, and ONLY
 *   while elapsed time remains within the measured historical range.
 * - Stored samples contain only finite millisecond durations — never filenames,
 *   document excerpts, prompts, or model/vendor identifiers.
 */

export type DocumentEditOperationClass = "local_word" | "model_word"

export interface GroundedDurationEstimate {
  minRemainingMs: number
  maxRemainingMs: number
  sampleCount: number
  basis: "session_history"
}

export const MIN_GROUNDED_SAMPLES = 3
const MAX_STORED_SAMPLES = 12
const MIN_RECORDABLE_MS = 250
const MAX_RECORDABLE_MS = 20 * 60_000
const STORAGE_PREFIX = "sira:doc-edit-timing:v1:"

type SampleStore = Partial<Record<DocumentEditOperationClass, number[]>>

const memoryStore = new Map<string, SampleStore>()

function storageKey(userId: string | null | undefined): string | null {
  const normalized = typeof userId === "string" ? userId.trim() : ""
  return normalized ? `${STORAGE_PREFIX}${encodeURIComponent(normalized)}` : null
}

function sanitizeDurations(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n >= MIN_RECORDABLE_MS && n <= MAX_RECORDABLE_MS)
    .map((n) => Math.round(n))
    .slice(-MAX_STORED_SAMPLES)
}

function readStore(userId: string | null | undefined): SampleStore {
  const key = storageKey(userId)
  if (!key) return {}
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(key)
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const clean: SampleStore = {
            local_word: sanitizeDurations(parsed.local_word),
            model_word: sanitizeDurations(parsed.model_word),
          }
          memoryStore.set(key, clean)
          return clean
        }
      }
    } catch {
      // Storage unavailable (private browsing / restricted webview) — fall back to memory.
    }
  }
  return memoryStore.get(key) || {}
}

function writeStore(userId: string | null | undefined, store: SampleStore): void {
  const key = storageKey(userId)
  if (!key) return
  const clean: SampleStore = {
    ...(store.local_word?.length ? { local_word: sanitizeDurations(store.local_word) } : {}),
    ...(store.model_word?.length ? { model_word: sanitizeDurations(store.model_word) } : {}),
  }
  memoryStore.set(key, clean)
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(key, JSON.stringify(clean))
    } catch {
      // Best effort; in-memory samples remain valid for the session.
    }
  }
}

export function readDocumentEditDurations(
  userId: string | null | undefined,
  operationClass: DocumentEditOperationClass,
): number[] {
  return [...(readStore(userId)[operationClass] || [])]
}

export function recordDocumentEditDuration(
  userId: string | null | undefined,
  operationClass: DocumentEditOperationClass,
  durationMs: number,
): number[] {
  if (!Number.isFinite(durationMs) || durationMs < MIN_RECORDABLE_MS || durationMs > MAX_RECORDABLE_MS) {
    return readDocumentEditDurations(userId, operationClass)
  }
  const store = readStore(userId)
  const next = [...(store[operationClass] || []), Math.round(durationMs)].slice(-MAX_STORED_SAMPLES)
  writeStore(userId, { ...store, [operationClass]: next })
  return next
}

export function clearDocumentEditDurations(userId?: string | null): void {
  if (userId) {
    const key = storageKey(userId)
    if (!key) return
    memoryStore.delete(key)
    if (typeof window !== "undefined") {
      try { window.localStorage.removeItem(key) } catch { /* noop */ }
    }
    return
  }
  memoryStore.clear()
  if (typeof window !== "undefined") {
    try {
      const keys: string[] = []
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i)
        if (k?.startsWith(STORAGE_PREFIX)) keys.push(k)
      }
      keys.forEach((k) => window.localStorage.removeItem(k))
    } catch { /* noop */ }
  }
}

export function elapsedDocumentEditMs(startedAt: number | null | undefined, now: number = Date.now()): number | null {
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt) || startedAt <= 0) return null
  if (!Number.isFinite(now)) return null
  return Math.max(0, Math.round(now - startedAt))
}

function quantile(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Returns a grounded remaining-time window ONLY when >= 3 real completed runs
 * of the same class exist and elapsed time is still within that empirical band.
 * Returns null in every ungrounded case so the UI never fabricates an ETA.
 */
export function estimateDocumentEditRemainingMs(options: {
  elapsedMs: number | null | undefined
  samplesMs: readonly number[]
  budgetMs?: number | null
  stopping?: boolean
}): GroundedDurationEstimate | null {
  if (options.stopping) return null
  const elapsed = options.elapsedMs
  if (typeof elapsed !== "number" || !Number.isFinite(elapsed) || elapsed < 0) return null
  const clean = sanitizeDurations(options.samplesMs)
  if (clean.length < MIN_GROUNDED_SAMPLES) return null
  if (typeof options.budgetMs === "number" && Number.isFinite(options.budgetMs) && elapsed >= options.budgetMs) {
    return null
  }
  const sorted = [...clean].sort((a, b) => a - b)
  const p50 = quantile(sorted, 0.5)
  const p75 = quantile(sorted, 0.75)
  // Once real elapsed time exceeds the empirical upper quartile, stop claiming
  // an ETA rather than sticking at "0 s" or inventing extra minutes.
  if (elapsed >= p75) return null
  const minRemainingMs = Math.max(1000, Math.round(Math.max(0, p50 - elapsed)))
  const maxRemainingMs = Math.max(minRemainingMs, Math.round(p75 - elapsed))
  return {
    minRemainingMs,
    maxRemainingMs,
    sampleCount: clean.length,
    basis: "session_history",
  }
}

export function formatElapsedDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 s"
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds} s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`
}

export function formatStepDuration(ms: number | undefined | null): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`
  return formatElapsedDuration(ms)
}

export function formatGroundedEstimate(estimate: GroundedDurationEstimate | null | undefined): string | null {
  if (!estimate || estimate.sampleCount < MIN_GROUNDED_SAMPLES) return null
  const low = Math.max(1, Math.round(estimate.minRemainingMs / 1000))
  const high = Math.max(low, Math.round(estimate.maxRemainingMs / 1000))
  const windowLabel = low === high
    ? `~${formatElapsedDuration(low * 1000)}`
    : `~${formatElapsedDuration(low * 1000)}–${formatElapsedDuration(high * 1000)}`
  return `restante ${windowLabel} (${estimate.sampleCount} ediciones previas)`
}
