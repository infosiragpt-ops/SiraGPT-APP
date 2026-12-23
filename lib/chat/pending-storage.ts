import type { PendingMessage } from '../pending-messages'

const LEGACY = 'sira_pending_messages'
const PREFIX = 'sira:pending-turn:v2:'
// Do not evict a recoverable turn to make room for a new one.
const MAX_PER_OWNER = 128
const MAX_ON_DEVICE = 512

export function normalizeIdempotencyKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim()
  return normalized && normalized.length <= 200 ? normalized : null
}

function prefix(ownerId?: string) {
  return ownerId ? PREFIX + JSON.stringify(ownerId) + ':' : PREFIX
}

function keyOf(row: Pick<PendingMessage, 'ownerId' | 'chatId' | 'idempotencyKey'>) {
  return prefix(row.ownerId) + JSON.stringify([row.chatId, row.idempotencyKey])
}

type Entry = { row: PendingMessage } & ({ index: number } | { raw: string })
type Snapshot = { rows: PendingMessage[]; write: (next: PendingMessage[]) => boolean }
const unavailable = (): Snapshot => ({ rows: [], write: () => false })

// Each new signed-in turn owns one key. Never rewrite an account index or
// reserialize other turns for a lease heartbeat, a late ACK or an error.
// Older clients can still finish entries in their original array. Only
// replace that array after comparing the exact snapshot it was based on.
export function pendingStorage(
  ownerId?: string | null, chatId?: string, idempotencyKey?: string,
): Snapshot {
  if (typeof window === 'undefined') return unavailable()
  try {
    const storage = localStorage
    const owner = ownerId?.trim()
    if (typeof ownerId === 'string' && !owner) return unavailable()
    const exact = owner && chatId && idempotencyKey
      ? keyOf({ ownerId: owner, chatId, idempotencyKey }) : null
    const raw = storage.getItem(LEGACY)
    const legacy: unknown[] = raw === null ? [] : JSON.parse(raw)
    if (!Array.isArray(legacy)) return unavailable()
    const entries = new Map<string, Entry>()
    const ambiguous = new Set<string>()
    const record = (key: string, entry: Entry) => {
      if (entries.has(key)) {
        entries.delete(key)
        ambiguous.add(key)
      } else if (!ambiguous.has(key)) entries.set(key, entry)
    }
    legacy.forEach((value, index) => {
      const old = value as PendingMessage
      if (!old || (owner && old.ownerId !== owner) || !old.chatId || !old.id) return
      const row = {
        ...old, idempotencyKey: normalizeIdempotencyKey(old.idempotencyKey || old.turnKey) || String(old.id),
      }
      const key = keyOf(row)
      if (!exact || key === exact) record(key, { row, index })
    })

    // Direct lookups and streaming heartbeats need no enumeration. Generic
    // scans inspect names only until they find this account's prefix.
    const scoped = prefix(owner)
    const nativeKeys = typeof storage.key === 'function'
    const keys = new Set<string>()
    let total = 0
    if (exact) keys.add(exact)
    else if (nativeKeys) {
      for (let i = 0, length = storage.length; i < length; ++i) {
        const key = storage.key(i)
        if (!key?.startsWith(PREFIX)) continue
        total++
        if (key.startsWith(scoped)) keys.add(key)
      }
    }
    for (const key of keys) {
      const saved = storage.getItem(key)
      if (saved === null) continue
      let row: PendingMessage
      try { row = JSON.parse(saved) } catch { continue }
      if (!row?.id || !row.ownerId || !row.chatId || !normalizeIdempotencyKey(row.idempotencyKey)
          || typeof row.content !== 'string' || key !== keyOf(row) || (owner && owner !== row.ownerId)) continue
      record(key, { row, raw: saved })
    }

    const write = (next: PendingMessage[]) => {
      try {
        const after = new Map(next.map(row => [keyOf(row), row]))
        const edits = new Map<number, PendingMessage | undefined>()
        const additions: PendingMessage[] = []
        let ok = true
        for (const [key, entry] of entries) {
          const update = after.get(key)
          after.delete(key)
          if (entry.row === update) continue
          if ('index' in entry) edits.set(entry.index, update)
          else if (storage.getItem(key) !== entry.raw) ok = false
          else if (update) storage.setItem(key, JSON.stringify(update))
          else {
            storage.removeItem(key)
            keys.delete(key)
            total--
          }
        }
        for (const [key, row] of after) {
          if (ambiguous.has(key) || (owner && row.ownerId !== owner)) return false
          if (!row.ownerId) additions.push(row)
          else {
            if (!nativeKeys || exact || keys.size >= MAX_PER_OWNER || total >= MAX_ON_DEVICE ||
                storage.getItem(key) !== null) return false
            storage.setItem(key, JSON.stringify(row))
            keys.add(key)
            total++
          }
        }
        if (edits.size || additions.length) {
          const remaining = legacy.map((row, index) => edits.has(index) ? edits.get(index) : row)
            .filter(row => row !== undefined).concat(additions)
          if (storage.getItem(LEGACY) !== raw) return false
          if (remaining.length) storage.setItem(LEGACY, JSON.stringify(remaining))
          else storage.removeItem(LEGACY)
        }
        return ok
      } catch { return false }
    }
    return { rows: Array.from(entries.values(), entry => entry.row), write }
  } catch { return unavailable() }
}
