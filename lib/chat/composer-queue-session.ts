import { parseQueuedLaunch, type QueuedLaunch } from "./queued-launch"
import { safeUUID } from "../safe-uuid"
import { queueReviews, revision } from "./composer-queue-review"
import {
  composerQueueStorageKey, isUnboundComposerQueueChatId,
  readComposerQueueSnapshot, writePersistedComposerQueue,
  type PersistedComposerQueueItem as Item,
} from "./composer-queue"

// The lifetime lock names a mounted tab, not a person or a conversation.
// A separate, short write lock protects read/modify/write of the account's
// existing v1 list. Neither lock is an authorization token for the server.
const tabLock = (id: string) => "sira:queue-tab:" + id

type Options = {
  ownerId: string
  onPeers: (chats: Set<string | null>, coordinated: boolean) => void
  onRestore: (items: Item[]) => void
  onInvalidate?: (ids: ReadonlySet<string>) => void
  locks?: LockManager | null
}

function availableLocks() {
  try { return navigator.locks || null } catch { return null }
}

function restore(item: Item, review: boolean): Item {
  const unbound = isUnboundComposerQueueChatId(item.chatId)
  // Before tab leases the document was removed only after receipt. A crash
  // between POST and receipt leaves an edit indistinguishable from unsent.
  const legacyEdit = Boolean(item.documentEditTarget && !item.tabLease)
  return {
    ...item,
    ...(unbound ? { chatId: null } : {}),
    ...(unbound || review || legacyEdit || item.dispatching ? { paused: true as const } : {}),
  }
}

function sameSelection(a: Item, b: Item) {
  return JSON.stringify(a.files) === JSON.stringify(b.files) &&
    JSON.stringify(a.choices) === JSON.stringify(b.choices) &&
    JSON.stringify(a.documentEditTarget) === JSON.stringify(b.documentEditTarget) &&
    JSON.stringify(a.replyTarget) === JSON.stringify(b.replyTarget)
}

// Older lists can reuse a display ID. A Map keyed by that ID would hide
// one prompt and removing either could remove both. Change only the local
// row ID, under the account lock, before handing the rows to the UI.
function separateLegacyRows(first: Item[], rows: Item[], owned: (id: string) => boolean) {
  const ids = new Set(rows.map(row => row.id))
  if (ids.size === rows.length || first.length !== rows.length ||
      first.some((row, index) => revision(row) !== revision(rows[index]))) return rows
  const busy = new Set(rows.filter(row => row.tabLease || owned(row.id)).map(row => row.id))
  const seen = new Set<string>()
  let changed = false
  const next = rows.map(row => {
    if (busy.has(row.id) || !seen.has(row.id)) {
      seen.add(row.id)
      return row
    }
    const id = "queued-" + safeUUID()
    if (ids.has(id)) throw new Error("Ambiguous local queue ID")
    ids.add(id)
    changed = true
    // readComposerQueueSnapshot already paused all occurrences, including
    // the first. Neither the idempotency key nor a receipt can be replaced.
    return { ...row, id, paused: true as const }
  })
  return changed ? next : rows
}

/**
 * Serialise changes from this tab and merge only the rows it acquired.
 * Keep a durable dispatch marker before handing a message to any sender.
 * If the document disappears mid-flight, a later owner can review the text
 * but cannot infer failure or launch another request.
 */
export function openComposerQueueSession({ ownerId, onRestore, onPeers, onInvalidate, locks = availableLocks() }: Options) {
  const storage = composerQueueStorageKey(ownerId)
  if (!storage) throw new Error("Missing queue owner")
  const reviews = queueReviews(ownerId, storage)
  const tab = safeUUID()
  const shutdown = new AbortController()
  const stopped = () => shutdown.signal.aborted
  const known = new Map<string, string>()
  const retired = new Set<string>()
  // Capture removals when the UI requests the save. A restore can finish
  // while this save is waiting for the account lock.
  const visible = new Set<string>()
  const volatile = new Set<string>()
  const held = new Set<string>()
  const watching = new Set<string>()
  let holding = false
  let peerChats = new Set<string | null>()
  const notice = (peers?: Item[]) => {
    if (stopped()) return
    if (peers) peerChats = new Set(peers.map(row => row.chatId))
    onPeers(peerChats, holding)
  }
  // Compare the complete saved intent, including receipts. A storage event
  // may follow a local claim, so compare a fresh read, never event.newValue.
  function read() {
    const raw = readComposerQueueSnapshot(ownerId)
    if (!raw) return null
    let rows: Item[]
    try { rows = reviews.apply(raw) } catch { return null }
    if (!known.size) return rows
    const current = new Map(rows.map(row => [row.id, row]))
    const removed = new Set<string>()
    for (const [id, version] of known) {
      const row = current.get(id)
      if (row && revision(row) === version) continue
      retired.add(id)
      visible.delete(id)
      known.delete(id)
      held.delete(id)
      removed.add(id)
    }
    if (removed.size && !stopped()) onInvalidate?.(removed)
    return rows
  }
  function write(items: Item[]) {
    if (!holding || stopped() || !writePersistedComposerQueue(ownerId, items)) return false
    reviews.compact(items)
    for (const row of items) if (known.has(row.id)) known.set(row.id, revision(row))
    return true
  }
  let releaseTab!: () => void
  const release = new Promise<void>(resolve => { releaseTab = resolve })
  shutdown.signal.addEventListener("abort", releaseTab, { once: true })
  function relinquish() {
    const lost = holding
    holding = false
    releaseTab()
    // Closing a peer cannot notify a tab which lost its lock manager.
    if (lost) notice()
  }
  const ready = new Promise<boolean>(resolve => {
    if (!locks) return resolve(false)
    const lost = () => {
      relinquish()
      resolve(false)
    }
    try {
      void locks.request(tabLock(tab), { signal: shutdown.signal }, async lock => {
        if (!lock || stopped()) return lost()
        holding = true
        resolve(true)
        await release
      }).then(lost, lost)
    } catch { lost() }
  })

  let serial: Promise<unknown> = Promise.resolve()
  function update(work: (coordinated: boolean) => boolean | Promise<boolean>) {
    const task = serial.then(async () => {
      const coordinated = await ready
      if (stopped()) return false
      if (!coordinated || !holding || !locks) return work(false)
      let entered = false
      try {
        return await locks.request(storage!, { signal: shutdown.signal }, lock => {
          entered = true
          if (!lock) relinquish()
          return !stopped() && work(holding)
        })
      } catch {
        // A rejected promise can mean the lock was lost while a callback
        // was awaiting a probe. Never replay a callback which already ran.
        relinquish()
        return !entered && !stopped() && work(false)
      }
    }).catch(() => false)
    serial = task
    return task
  }

  // Only watch locks belonging to rows in this account. Take over with a
  // fresh storage read after a tab closes, never from an old event payload.
  function watch(lease: string) {
    if (!locks || watching.has(lease) || stopped()) return
    watching.add(lease)
    void locks.request(tabLock(lease), { mode: "shared", signal: shutdown.signal }, () => undefined)
      .then(() => { watching.delete(lease); if (!stopped()) void recover() })
      .catch(() => watching.delete(lease))
  }

  function recover() {
    return update(async coordinated => {
      const first = read()
      if (!first) return false
      if (reviews.paused.size) await reviews.verify(first)
      const active = new Set<string>()
      if (coordinated && locks) {
        const owners = new Set(first.map(row => row.tabLease).filter((id): id is string => !!id && id !== tab))
        for (const id of owners) {
          // Web Locks disallows signal together with an immediate probe.
          if (stopped()) return false
          const live = await locks.request(tabLock(id), { ifAvailable: true, mode: "shared" }, lock => !lock)
          if (live) { active.add(id); watch(id) }
        }
      }
      if (stopped() || (coordinated && !holding)) return false
      // A sign-out can clear storage even while another tab holds the write
      // lock. Never repopulate a snapshot erased during the async lease probe.
      const latest = read()
      if (!latest) return false
      const distinct = coordinated ? separateLegacyRows(first, latest, id => known.has(id) || retired.has(id) || volatile.has(id)) : latest
      const original = new Map((distinct === latest ? first : distinct).map(row => [row.id, revision(row)]))
      const acquired: Item[] = []
      const peers: Item[] = []
      const next = distinct.map(row => {
        if (known.has(row.id)) return row
        if (retired.has(row.id) || original.get(row.id) !== revision(row) ||
            (row.tabLease && (!coordinated || active.has(row.tabLease)))) {
          peers.push(row)
          return row
        }
        if (!coordinated) reviews.pause(row)
        const item = restore(row, !coordinated || reviews.paused.has(row.chatId) || Boolean(row.tabLease && row.tabLease !== tab))
        if (coordinated) item.tabLease = tab
        acquired.push(item)
        return item
      })
      notice(peers)
      if (!acquired.length) return !coordinated || !reviews.filtered() || write(next)
      const saved = coordinated && write(next)
      if (!saved && distinct !== latest) {
        notice(latest)
        return false
      }
      const stored = new Map((saved ? next : latest).map(row => [row.id, revision(row)]))
      for (const row of acquired) {
        known.set(row.id, stored.get(row.id)!)
        visible.add(row.id)
        // With no Web Locks (or no durable space), old messages are
        // review-only. Fresh memory-only items never enter shared storage.
        if (!saved) row.paused = true
      }
      if (!stopped()) onRestore(acquired)
      return saved
    })
  }

  function onStorage(event: StorageEvent) {
    if (stopped() || (event.key !== null && event.key !== storage && !event.key.startsWith(reviews.prefix))) return
    void recover()
  }
  window.addEventListener("storage", onStorage)
  const loaded = recover()

  function save(items: readonly Item[]) {
    const local = items.filter(item => item.ownerId === ownerId).map(item => ({ ...item }))
    const localIds = new Set(local.map(row => row.id))
    const removed = new Set(Array.from(visible).filter(id => !localIds.has(id)))
    for (const id of removed) visible.delete(id)
    for (const id of localIds) visible.add(id)
    return update(async coordinated => {
      const latest = read()
      if (!latest) {
        for (const row of local) if (!known.has(row.id) && !retired.has(row.id)) volatile.add(row.id)
        return false
      }
      const peers = latest.filter(row => coordinated ? row.tabLease !== tab : !known.has(row.id))
      notice(peers)
      const previous = new Map(latest.map(row => [row.id, row]))
      if (!coordinated) {
        for (const row of local) {
          if (!previous.has(row.id) && !known.has(row.id) && !retired.has(row.id)) volatile.add(row.id)
        }
        for (const id of removed) {
          const old = previous.get(id)
          if (old && known.has(id) && await reviews.dismiss(old, () => !stopped() && !visible.has(id))) {
            known.delete(id)
            retired.add(id)
          }
          volatile.delete(id)
          held.delete(id)
        }
        return false
      }
      const next = new Map<string, Item>()
      for (const row of local) {
        const old = previous.get(row.id)
        // A different tab cleared or replaced a formerly owned entry.
        if (retired.has(row.id) || (known.has(row.id) && old?.tabLease !== tab)) continue
        if (peers.some(other => other.id === row.id || other.chatId === row.chatId)) return false
        next.set(row.id, { ...row, tabLease: tab,
          ...(held.has(row.id) || old?.dispatching ? { dispatching: true } : {}),
          ...(old?.launch !== undefined ? { launch: old.launch } : {}) })
      }
      // Preserve the order and contents of other tabs' rows. New arrivals
      // go at the end. Never evict a previously accepted item to make room.
      const merged: Item[] = []
      for (const old of latest) {
        if (!known.has(old.id) || old.tabLease !== tab) merged.push(old)
        else if (!removed.has(old.id)) merged.push(next.get(old.id) || old)
      }
      for (const row of next.values()) if (!previous.has(row.id)) merged.push(row)
      const saved = write(merged)
      if (saved) {
        for (const id of removed) { known.delete(id); held.delete(id); retired.add(id) }
        for (const [id, row] of next) { known.set(id, revision(row)); volatile.delete(id) }
      }
      if (!saved) {
        for (const row of local) if (!previous.has(row.id) && !known.has(row.id)) volatile.add(row.id)
      }
      for (const id of removed) { volatile.delete(id); held.delete(id) }
      return saved
    })
  }

  function begin(item: Item) {
    return update(coordinated => {
      if (item.ownerId !== ownerId || isUnboundComposerQueueChatId(item.chatId) ||
          item.paused || item.dispatching || held.has(item.id) || retired.has(item.id)) return false
      const latest = read() ?? (volatile.has(item.id) ? [] : null)
      if (!latest || retired.has(item.id)) return false
      const first = latest.find(row => row.chatId === item.chatId)
      if (volatile.has(item.id) && !first) {
        held.add(item.id)
        return true
      }
      if (!coordinated || reviews.paused.has(item.chatId) || !first || !known.has(item.id) || first.id !== item.id ||
          first.tabLease !== tab || first.idempotencyKey !== item.idempotencyKey ||
          first.msg !== item.msg || first.paused || first.dispatching || !sameSelection(first, item)) return false
      first.dispatching = true
      if (!write(latest)) return false
      held.add(item.id)
      return true
    })
  }

  // Store a pointer *before* handing the payload to the POST transport.
  // Neither two callbacks racing nor a reloaded page may acquire it again.
  function recordLaunch(item: Item, launch: QueuedLaunch, current: () => boolean) {
    return update(coordinated => {
      const pointer = parseQueuedLaunch(launch, item.chatId)
      if (!pointer || item.ownerId !== ownerId || item.paused || item.launch !== undefined ||
          !visible.has(item.id) || !held.has(item.id) || retired.has(item.id) || !current()) return false
      const latest = read() ?? (volatile.has(item.id) ? [] : null)
      if (!latest || retired.has(item.id)) return false
      const first = latest.find(row => row.chatId === item.chatId)
      if (!volatile.has(item.id) || first) {
        if (!coordinated || !first || !known.has(item.id) || first.id !== item.id ||
            first.tabLease !== tab || first.idempotencyKey !== item.idempotencyKey ||
            first.msg !== item.msg || first.paused || !first.dispatching || first.launch !== undefined ||
            !sameSelection(first, item)) return false
        first.launch = pointer
        if (!write(latest)) return false
      }
      item.dispatching = true
      item.launch = pointer
      return true
    })
  }

  // Only retire the row that was checked. The application callback runs
  // under the short-lived write lock, after a final scope and record check.
  function confirm(item: Item, current: () => boolean, install: () => void) {
    return update(async coordinated => {
      if (item.ownerId !== ownerId || !item.chatId || !item.paused || !item.dispatching ||
          item.launch === null || !visible.has(item.id) || retired.has(item.id) || !current()) return false
      const latest = read() ?? (volatile.has(item.id) ? [] : null)
      if (!latest || retired.has(item.id)) return false
      const rows = latest.filter(row => row.id === item.id)
      if (!volatile.has(item.id) || rows.length) {
        const [row] = rows
        if (!known.has(item.id) || rows.length !== 1 || (coordinated ? row.tabLease !== tab : !!row.tabLease) ||
            row.chatId !== item.chatId || row.idempotencyKey !== item.idempotencyKey || row.msg !== item.msg ||
            row.createdAt !== item.createdAt || !sameSelection(row, item) ||
            !row.dispatching || JSON.stringify(row.launch) !== JSON.stringify(item.launch)) return false
        if (coordinated) {
          if (!write(latest.filter(row => row.id !== item.id))) return false
        } else if (!await reviews.dismiss(row, () => !stopped() && current()) || stopped() || !current()) return false
      }
      visible.delete(item.id)
      held.delete(item.id)
      known.delete(item.id)
      volatile.delete(item.id)
      retired.add(item.id)
      install()
      return true
    })
  }

  // The composer can become busy in the same tick as the dispatch claim.
  // This path is for a proven pre-send deferral only, never an I/O failure.
  function defer(id: string) {
    return update(coordinated => {
      const latest = read()
      if (!latest || retired.has(id)) return false
      const item = latest.find(row => row.id === id && row.tabLease === tab)
      if (item && coordinated) {
        if (item.launch !== undefined) return false
        delete item.dispatching
        if (!write(latest)) return false
      }
      return held.delete(id)
    })
  }

  function close() {
    window.removeEventListener("storage", onStorage)
    shutdown.abort()
  }

  return { ownerId, loaded, save, begin, recordLaunch, confirm, defer, close }
}

export type ComposerQueueSession = ReturnType<typeof openComposerQueueSession>
