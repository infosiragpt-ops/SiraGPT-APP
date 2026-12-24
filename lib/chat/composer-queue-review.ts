import { sha256 } from "../documents/checksum"
import { readComposerQueueSnapshot, type PersistedComposerQueueItem as Item } from "./composer-queue"

export function revision(row: Item) {
  // Preserve existing v1 checksums for plain turns. For queued edits the
  // selected version is part of the intent, even with no visible attachment.
  return JSON.stringify([row.ownerId, row.id, row.chatId, row.idempotencyKey, row.msg, row.files, row.choices,
    row.tabLease, row.createdAt, row.paused, row.dispatching, row.launch !== undefined, row.launch,
    ...(row.documentEditTarget || row.replyTarget ? [row.documentEditTarget] : []), ...(row.replyTarget ? [row.replyTarget] : [])])
}

const digest = (version: string) => sha256(new TextEncoder().encode(version).buffer)
const hold = "paused"

/**
 * An uncoordinated document must never replace the shared v1 list, even
 * when the only apparent change is a deletion. Leave a separate receipt
 * for the exact legacy row. Only a coordinated writer can compact it.
 * Pending-message replay can still see the original key in the meantime.
 */
export function queueReviews(owner: string, storage: string) {
  const prefix = storage + ":review:"
  const key = (id: string) => prefix + JSON.stringify(id)
  const proofs = new Map<string, { version: string; marker: string }>()
  const observed = new Map<string, string>()
  const paused = new Set<string | null>()
  const single = (rows: Item[], id: string) => rows.filter(row => row.id === id).length === 1
  let filtered = false

  // Do not silently reactivate a turn previously shown to the user on hold.
  // This is only needed on an unleased, otherwise eligible legacy row.
  function pause(row: Item) {
    if (row.tabLease || row.paused || row.dispatching || observed.has(row.id)) return
    try {
      const name = key(row.id)
      if (localStorage.getItem(name) === null) localStorage.setItem(name, hold)
    } catch { /* Storage denied. Keep the tab's in-memory pause. */ }
  }

  // Recheck the marker and version on every synchronous access, including
  // after the digest await. Never suppress another revision or an ambiguous ID.
  function apply(rows: Item[]) {
    observed.clear()
    paused.clear()
    filtered = false
    const visible = rows.filter(row => {
      const marker = localStorage.getItem(key(row.id))
      if (marker === null) return true
      observed.set(row.id, marker)
      paused.add(row.chatId)
      const proof = proofs.get(row.id)
      if (row.tabLease || proof?.marker !== marker || proof.version !== revision(row) || !single(rows, row.id)) return true
      filtered = true
      return false
    })
    for (const id of proofs.keys()) if (!observed.has(id)) proofs.delete(id)
    return visible
  }

  async function verify(rows: Item[]) {
    for (const row of rows) {
      const marker = observed.get(row.id)
      if (row.tabLease || !marker || !/^[a-f0-9]{64}$/.test(marker) || !single(rows, row.id)) continue
      const version = revision(row)
      try {
        if (await digest(version) === marker) proofs.set(row.id, { version, marker })
      } catch { /* Without WebCrypto the row remains paused for review. */ }
    }
  }

  async function dismiss(row: Item, current: () => boolean) {
    if (row.ownerId !== owner || row.tabLease || !current()) return false
    const name = key(row.id)
    const version = revision(row)
    try {
      // A failure or interruption during verification must not authorize a send.
      const previous = localStorage.getItem(name) ?? hold
      if (previous === hold) localStorage.setItem(name, hold)
      const marker = await digest(version)
      const rows = readComposerQueueSnapshot(owner)
      if (!rows || !single(rows, row.id) || revision(rows.find(item => item.id === row.id)!) !== version ||
          localStorage.getItem(name) !== previous || !current()) return false
      localStorage.setItem(name, marker)
      proofs.set(row.id, { version, marker })
      return true
    } catch { return false }
  }

  function compact(saved: Item[]) {
    // Only collect markers seen before this successful, locked write.
    for (const [id, marker] of observed) {
      if (saved.some(row => row.id === id && !row.paused)) continue
      try {
        if (localStorage.getItem(key(id)) === marker) localStorage.removeItem(key(id))
      } catch { /* A leftover marker can only keep a matching row on hold. */ }
      proofs.delete(id)
    }
  }

  return { prefix, apply, verify, dismiss, pause, compact, paused, filtered: () => filtered }
}
