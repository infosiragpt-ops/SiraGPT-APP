import { folded } from "./find-in-page"

export const chatWorkPageSize = 40
export type WorkThread = {
  id: string
  title?: string
  userId?: string
  projectId?: string | null
  isArchived?: boolean
  deletedAt?: unknown
}
const phases = ["queued", "planning", "running", "executing", "verifying", "shipping", "stopping", "stale"] as const
const kinds = ["agent", "document", "response"] as const
export type Phase = typeof phases[number]
export type Kind = typeof kinds[number]
export type Category = "live" | "waiting" | "unconfirmed"
export type ChatSignal = { chatId: string; phase: Phase; kind: Kind; updatedAt: number }
export type Observed = { now: number; items: ChatSignal[] }

export function category(phase: Phase): Category {
  return phase === "stale" ? "unconfirmed" : phase === "queued" ? "waiting" : "live"
}

export function listedThreads(owner: string, threads: readonly WorkThread[]) {
  const map = new Map<string, WorkThread>()
  for (const row of threads) {
    if (owner && row.userId === owner && !row.deletedAt && !row.projectId && !row.isArchived &&
        /^[a-zA-Z0-9_.:-]{1,128}$/.test(row.id) && !map.has(row.id)) map.set(row.id, row)
  }
  return map
}

// Only titles already visible to the owner are searchable. Never serialize
// the query or send it to the status endpoint (which accepts IDs only).
export function matchingThreads(eligible: Map<string, WorkThread>, query: string) {
  const terms = folded(query).trim().split(" ").filter(Boolean)
  if (!terms.length) return eligible
  const matches = new Map<string, WorkThread>()
  for (const [key, thread] of eligible) {
    if (typeof thread.title !== "string") continue
    const text = folded(thread.title)
    if (terms.every(term => text.includes(term))) matches.set(key, thread)
  }
  return matches
}

// The server supplies signals only. In particular it cannot supply a visible
// chat title, a URL, executable actions, in-progress content or unlisted ids.
export function readSummary(data: unknown, ids: readonly string[]): Observed | null {
  if (!data || typeof data !== "object") return null
  const { now, items } = data as Observed
  if (!Number.isSafeInteger(now) || now < 1 || now > 8.64e15 || !Array.isArray(items) ||
      items.length > ids.length || ids.length > chatWorkPageSize) return null
  const allowed = new Set(ids)
  const result: ChatSignal[] = []
  for (const row of items) {
    if (!row || !allowed.delete(row.chatId) || !kinds.includes(row.kind) || !phases.includes(row.phase) ||
        !Number.isSafeInteger(row.updatedAt) || row.updatedAt <= 0 || row.updatedAt > now) return null
    const { chatId, phase, kind, updatedAt } = row
    result.push({ chatId, phase, kind, updatedAt })
  }
  return { now, items: result }
}
