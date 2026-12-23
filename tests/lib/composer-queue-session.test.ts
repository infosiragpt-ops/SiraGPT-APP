import { afterEach, describe, expect, it, vi } from "vitest"
import * as checksum from "@/lib/documents/checksum"
import {
  adoptUnboundComposerQueueItems, composerQueueStorageKey, createPersistedComposerQueueItem, readPersistedComposerQueue, writePersistedComposerQueue,
  type PersistedComposerQueueItem as Item,
} from "@/lib/chat/composer-queue"
import { openComposerQueueSession } from "@/lib/chat/composer-queue-session"

// Serialize even shared probes here. Real Web Locks are exercised in
// chat-queue-tabs.spec.ts by independent Chromium documents.
function lockManager(beforeProbe?: () => void): LockManager {
  const tails = new Map<string, Promise<void>>()
  return {
    async request(name: string, options: LockOptions, run: (lock: unknown) => unknown) {
      if (options.ifAvailable && options.signal) throw new DOMException("Invalid lock request", "NotSupportedError")
      const previous = tails.get(name)
      if (options.ifAvailable) beforeProbe?.()
      if (options.ifAvailable && previous) return run(null)
      let release!: () => void
      const mine = new Promise<void>(resolve => { release = resolve })
      tails.set(name, mine)
      try {
        if (previous) await previous
        if (options.signal?.aborted) throw Error("aborted")
        return await run({ name })
      } finally {
        if (tails.get(name) === mine) tails.delete(name)
        release()
      }
    },
  } as unknown as LockManager
}

const sessions = new Set<() => void>()
const item = (id: string, chatId = "chat", ownerId = "person") => createPersistedComposerQueueItem({
  id, ownerId, chatId, msg: "Mensaje " + id, files: [], idempotencyKey: "turn-" + id,
})
function open(locks: LockManager | null, ownerId = "person") {
  const rows: Item[] = []
  const onPeers = vi.fn()
  const onInvalidate = vi.fn()
  const session = openComposerQueueSession({ ownerId, locks, onPeers, onInvalidate, onRestore: items => rows.push(...items) })
  sessions.add(session.close)
  return { ...session, rows, onPeers, onInvalidate }
}
afterEach(() => {
  sessions.forEach(close => close())
  sessions.clear()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe("scoped queue ownership", () => {
  it("never dispatches an unresolved or recovered temporary turn into a different conversation", async () => {
    const locks = lockManager()
    const row = item("intro", "temp-chat-intro")
    const first = open(locks)
    await first.save([row])
    expect(await first.begin(row)).toBe(false)
    first.close()
    const second = open(locks)
    await second.loaded
    expect(second.rows).toHaveLength(1)
    expect(second.rows[0]).toMatchObject({ paused: true, id: row.id, idempotencyKey: row.idempotencyKey })
    expect(adoptUnboundComposerQueueItems(second.rows, "chat-b", null, "person").changed).toBe(false)
    expect(await second.begin(second.rows[0])).toBe(false)
    expect(readPersistedComposerQueue("person")[0].dispatching).toBeUndefined()
  })

  it("checks the exact document target on both dispatch and receipt recovery", async () => {
    const row = { ...item("doc"), documentEditTarget: { fileIds: ["first"], followLatest: false, attachmentIds: [] } }
    const replacement = { ...row.documentEditTarget, fileIds: ["second"] }
    const locks = lockManager()
    const a = open(locks)
    await a.save([row])
    expect(await a.begin({ ...row, documentEditTarget: replacement })).toBe(false)
    expect(await a.begin(row)).toBe(true)
    a.close()
    const b = open(locks)
    await b.loaded
    const saved = b.rows[0]
    const install = vi.fn()
    expect(await b.confirm({ ...saved, documentEditTarget: replacement }, () => true, install)).toBe(false)
    expect(install).not.toHaveBeenCalled()
    expect(await b.confirm(saved, () => true, install)).toBe(true)
    expect(install).toHaveBeenCalledOnce()
  })

  it("holds an unleased legacy edit until explicit review and never replays its recorded launch", async () => {
    const row = { ...item("legacy-edit"), documentEditTarget: { fileIds: ["artifact:aa11bb22"], followLatest: true, attachmentIds: [] } }
    writePersistedComposerQueue("person", [row])
    const locks = lockManager()
    const a = open(locks)
    await a.loaded
    expect(a.rows[0]).toMatchObject({ ...row, paused: true })
    expect(await a.begin(row)).toBe(false)
    expect(readPersistedComposerQueue("person")[0].dispatching).toBeUndefined()

    // Exercise the session API: only the exact, explicitly reviewed item
    // is released. A draft changed in the composer is a separate turn.
    const reviewed = { ...a.rows[0], paused: undefined }
    expect(await a.save([reviewed])).toBe(true)
    expect(await a.begin(reviewed)).toBe(true)
    const launch = { kind: "document-edit", chatId: "chat", streamId: "stream-a" } as const
    const other = { ...reviewed, documentEditTarget: { ...row.documentEditTarget, fileIds: ["second"] } }
    expect(await a.recordLaunch(other, launch, () => true)).toBe(false)
    expect(await a.recordLaunch(reviewed, launch, () => true)).toBe(true)
    a.close()
    const b = open(locks)
    await b.loaded
    expect(b.rows[0]).toMatchObject({ ...row, launch, dispatching: true, paused: true })
    expect(await b.begin(row)).toBe(false)
    expect(await b.confirm(b.rows[0], () => true, vi.fn())).toBe(true)
    expect(readPersistedComposerQueue("person")).toEqual([])
  })

  it("does not erase a peer's replacement that differs only in the queued document reference", async () => {
    const a = open(lockManager())
    const row = { ...item("doc"), documentEditTarget: { fileIds: ["first"], followLatest: false, attachmentIds: [] } }
    await a.save([row])
    const [saved] = readPersistedComposerQueue("person")
    const changed = { ...saved, documentEditTarget: { ...row.documentEditTarget, followLatest: true } }
    expect(writePersistedComposerQueue("person", [changed])).toBe(true)
    await a.save([])
    expect(a.onInvalidate).toHaveBeenCalledWith(new Set([row.id]))
    expect(readPersistedComposerQueue("person")).toEqual([changed])
  })

  it("accepts one claimant for simultaneous legacy recovery and marks the turn before dispatch", async () => {
    const locks = lockManager()
    const row = item("one")
    writePersistedComposerQueue("person", [row])
    const first = open(locks)
    const second = open(locks)
    await Promise.all([first.loaded, second.loaded])
    expect(first.rows).toHaveLength(1)
    expect(first.rows[0].paused).toBeUndefined()
    expect(second.rows).toEqual([])
    expect(second.onPeers).toHaveBeenCalledWith(new Set(["chat"]), true)
    expect(await Promise.all([first.begin(row), first.begin(row), second.begin(row)])).toEqual([true, false, false])
    expect(readPersistedComposerQueue("person")[0].dispatching).toBe(true)
    await second.save([])
    expect(readPersistedComposerQueue("person")).toHaveLength(1)
    first.close()
    await vi.waitFor(() => expect(second.rows).toHaveLength(1))
    expect(second.rows[0]).toMatchObject({ id: "one", paused: true, dispatching: true })
    expect(await second.begin(second.rows[0])).toBe(false)
    expect(await second.save([])).toBe(true)
    expect(readPersistedComposerQueue("person")).toEqual([])
  })

  it("merges disjoint chats, includes new rows in order and survives a stale cleanup", async () => {
    const locks = lockManager()
    const a = open(locks)
    const b = open(locks)
    const one = item("one")
    const two = item("two")
    const other = item("three", "other")
    expect(await Promise.all([a.save([one, two]), b.save([other])])).toEqual([true, true])
    const ids = () => readPersistedComposerQueue("person").map(r => r.id)
    expect(ids()).toEqual(["one", "two", "three"])
    expect(await a.begin(two)).toBe(false)
    expect(await b.begin(other)).toBe(true)
    expect(await a.begin(one)).toBe(true)
    await a.save([two])
    expect(ids()).toEqual(["two", "three"])
    await b.save([])
    expect(ids()).toEqual(["two"])
    await a.save([])
    expect(ids()).toEqual([])
  })

  it("preserves an older row restored between a save request and acquisition of the account lock", async () => {
    const locks = lockManager()
    writePersistedComposerQueue("person", [item("old", "chat-a")])
    const a = open(locks)
    await a.save([item("fresh", "chat-b")])
    expect(readPersistedComposerQueue("person").map(row => row.id)).toEqual(["old", "fresh"])
  })

  it("does not treat a missing, paused, replaced or foreign entry as permission to send", async () => {
    const locks = lockManager()
    const a = open(locks)
    const row = item("one")
    expect(await a.save([row])).toBe(true)
    expect(await a.begin({ ...row, paused: true })).toBe(false)
    expect(await a.begin({ ...row, idempotencyKey: "different" })).toBe(false)
    expect(await a.begin({ ...row, msg: "Otro mensaje" })).toBe(false)
    expect(await a.begin({ ...row, ownerId: "peer" })).toBe(false)
    expect(await a.begin({ ...row, files: [{ id: "another-upload" }] })).toBe(false)
    expect(await a.begin({ ...row, choices: { webSearchMode: "dedicated" } })).toBe(false)
    localStorage.clear()
    expect(await a.begin(row)).toBe(false)
    await a.save([row])
    expect(readPersistedComposerQueue("person")).toEqual([])
    a.close()
    expect(await a.save([item("two")])).toBe(false)
  })

  it("defers only a known pre-send conflict and keeps a reused ID independent per account", async () => {
    const locks = lockManager()
    const a = open(locks)
    const b = open(locks, "peer")
    const row = item("same")
    const peer = item("same", "chat", "peer")
    await Promise.all([a.save([row]), b.save([peer])])
    expect(await a.begin(row)).toBe(true)
    expect(await a.defer(row.id)).toBe(true)
    expect(readPersistedComposerQueue("person")[0].dispatching).toBeUndefined()
    expect(await a.begin(row)).toBe(true)
    expect(await b.begin(peer)).toBe(true)
  })

  it("does not auto-send persisted work when locks are unavailable", async () => {
    const row = item("old")
    writePersistedComposerQueue("person", [row])
    const original = localStorage.getItem(composerQueueStorageKey("person")!)
    const a = open(null)
    await a.loaded
    expect(a.onPeers).toHaveBeenCalledWith(new Set(), false)
    expect(a.rows[0].paused).toBe(true)
    expect(await a.begin(row)).toBe(false)
    await a.save([])
    // Without a lock the shared v1 list must be byte-for-byte unchanged.
    expect(localStorage.getItem(composerQueueStorageKey("person")!)).toBe(original)
    const reviewer = open(null)
    await reviewer.loaded
    expect(reviewer.rows).toEqual([])
    const fresh = item("local")
    expect(await a.save([fresh])).toBe(false)
    expect(localStorage.getItem(composerQueueStorageKey("person")!)).toBe(original)
    expect(await a.begin(fresh)).toBe(true)
    expect(await a.begin(fresh)).toBe(false)
    const coordinated = open(lockManager())
    await coordinated.loaded
    expect(coordinated.rows).toEqual([])
    expect(readPersistedComposerQueue("person")).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it("an unavailable store cannot turn a failed durable claim into a second attempt", async () => {
    const locks = lockManager()
    const a = open(locks)
    const row = item("test")
    await a.save([row])
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota") })
    expect(await a.begin(row)).toBe(false)
    expect(readPersistedComposerQueue("person")[0].dispatching).toBeUndefined()
    const fresh = item("new", "elsewhere")
    expect(await a.save([row, fresh])).toBe(false)
    expect(await a.begin(fresh)).toBe(true)
    expect(await a.begin(fresh)).toBe(false)
  })
})

describe("durable receipt markers", () => {
  const pointer = { kind: "task", chatId: "chat", keyHash: "a".repeat(64), requestHash: "b".repeat(64) } as const
  const valid = () => true

  it("binds one confirmation to one owned message before POST and preserves it over stale saves", async () => {
    const locks = lockManager()
    const a = open(locks)
    const row = item("task")
    await a.save([row])
    const stale = { ...row }
    expect(await a.recordLaunch(row, pointer, valid)).toBe(false)
    expect(await a.begin(row)).toBe(true)
    expect(await a.recordLaunch(row, pointer, () => false)).toBe(false)
    expect(await a.recordLaunch(row, { ...pointer, chatId: "elsewhere" }, valid)).toBe(false)
    expect(await Promise.all([a.recordLaunch(row, pointer, valid), a.recordLaunch(row, pointer, valid)])).toEqual([true, false])
    expect(await a.save([stale])).toBe(true)
    expect(await a.defer(row.id)).toBe(false)
    expect(readPersistedComposerQueue("person")[0]).toMatchObject({ launch: pointer, dispatching: true })
    a.close()
    const b = open(locks)
    await b.loaded
    const [review] = b.rows
    expect(review).toMatchObject({ launch: pointer, paused: true })
    const install = vi.fn()
    expect(await b.begin(review)).toBe(false)
    expect(await b.confirm({ ...review, launch: { ...pointer, keyHash: "b".repeat(64) } }, valid, install)).toBe(false)
    expect(await b.confirm({ ...review, ownerId: "peer" }, valid, install)).toBe(false)
    expect(await b.confirm(review, () => false, install)).toBe(false)
    expect(install).not.toHaveBeenCalled()
    expect(await Promise.all([b.confirm(review, valid, install), b.confirm(review, valid, install), b.save([review])])).toEqual([true, false, true])
    expect(install).toHaveBeenCalledTimes(1)
    expect(readPersistedComposerQueue("person")).toEqual([])
  })

  it("does not install after logout or after another process replaced the launch", async () => {
    const locks = lockManager()
    const a = open(locks)
    const row = item("edit")
    await a.save([row])
    await a.begin(row)
    expect(await a.recordLaunch(row, { kind: "document-edit", chatId: "chat", streamId: "de-1" }, valid)).toBe(true)
    row.paused = true
    await a.save([row])
    const install = vi.fn()
    const [saved] = readPersistedComposerQueue("person")
    writePersistedComposerQueue("person", [{ ...saved, launch: pointer }])
    expect(await a.confirm(row, valid, install)).toBe(false)
    localStorage.clear()
    expect(await a.confirm(row, valid, install)).toBe(false)
    expect(install).not.toHaveBeenCalled()
  })

  it("holds corrupt or ambiguous legacy launches for human review without falling back to chat", async () => {
    const a = item("one")
    const b = { ...item("two"), idempotencyKey: a.idempotencyKey }
    const bad = { ...item("bad", "other"), launch: pointer }
    writePersistedComposerQueue("person", [a, b, bad])
    const s = open(lockManager())
    await s.loaded
    expect(s.rows.every(x => x.paused)).toBe(true)
    expect(s.rows[2]).toMatchObject({ launch: null, dispatching: true })
    expect(await s.begin(s.rows[0])).toBe(false)
    expect(await s.confirm(s.rows[2], valid, vi.fn())).toBe(false)
  })
})

describe("other documents replacing queue storage", () => {
  const notify = (key: string | null) => window.dispatchEvent(new StorageEvent("storage", { key }))

  it("retires removed rows on a clear and never writes them back from a pending save", async () => {
    const a = open(lockManager())
    const row = item("gone")
    await a.save([row])
    localStorage.clear()
    notify(null)
    await vi.waitFor(() => expect(a.onInvalidate).toHaveBeenCalledWith(new Set(["gone"])))
    const next = item("later")
    await a.save([row, next])
    expect(readPersistedComposerQueue("person").map(r => r.id)).toEqual(["later"])
    expect(await a.begin(row)).toBe(false)
    expect(await a.begin(next)).toBe(true)
  })

  it("leaves an external replacement with the same ID and lease untouched on save and claim", async () => {
    const a = open(lockManager())
    const row = item("one")
    const other = item("other", "chat-b")
    await a.save([row, other])
    const [first, last] = readPersistedComposerQueue("person")
    const changed = { ...first, msg: "Contenido posterior", idempotencyKey: "later" }
    writePersistedComposerQueue("person", [changed, last])
    notify(composerQueueStorageKey("person"))
    await a.save([row, other])
    expect(a.onInvalidate).toHaveBeenCalledWith(new Set(["one"]))
    expect(readPersistedComposerQueue("person")).toEqual([changed, last])
    expect(await a.begin(row)).toBe(false)
    expect(await a.begin(changed)).toBe(false)
    expect(await a.begin(other)).toBe(true)
    await a.save([])
    expect(readPersistedComposerQueue("person")).toEqual([changed])
  })

  it("never edits work belonging to a live lock from an uncoordinated tab", async () => {
    const a = open(lockManager())
    const row = item("owned")
    await a.save([row])
    const before = readPersistedComposerQueue("person")
    const b = open(null)
    await b.loaded
    expect(b.rows).toEqual([])
    expect(b.onPeers).toHaveBeenCalledWith(new Set(["chat"]), false)
    await b.save([])
    expect(readPersistedComposerQueue("person")).toEqual(before)
    expect(await a.begin(row)).toBe(true)
  })

  it("distinguishes a blocked read from a clear and refuses to overwrite unreadable rows", async () => {
    const a = open(lockManager())
    const row = item("owned")
    await a.save([row])
    const before = readPersistedComposerQueue("person")
    const unreadable = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("denied") })
    notify(null)
    expect(await a.save([row, item("fresh", "chat-b")])).toBe(false)
    expect(await a.begin(row)).toBe(false)
    unreadable.mockRestore()
    expect(a.onInvalidate).not.toHaveBeenCalled()
    expect(readPersistedComposerQueue("person")).toEqual(before)
    expect(await a.begin(row)).toBe(true)
  })

  it("does not claim an unprobed replacement inserted under the same ID while checking the lease", async () => {
    const initial = { ...item("shared"), tabLease: "11111111-1111-4111-8111-111111111111" }
    const replacement = { ...initial, msg: "Nueva pestaña", tabLease: "22222222-2222-4222-8222-222222222222" }
    writePersistedComposerQueue("person", [initial])
    const a = open(lockManager(() => writePersistedComposerQueue("person", [replacement])))
    await a.loaded
    expect(a.rows).toEqual([])
    expect(a.onPeers).toHaveBeenCalledWith(new Set(["chat"]), true)
    expect(await a.begin(initial)).toBe(false)
    expect(await a.begin(replacement)).toBe(false)
    expect(readPersistedComposerQueue("person")).toEqual([replacement])
  })

  it("releases ownership if unmounted before lock acquisition", async () => {
    const locks = lockManager()
    writePersistedComposerQueue("person", [item("first")])
    const a = open(locks)
    a.close()
    expect(await a.loaded).toBe(false)
    const b = open(locks)
    await b.loaded
    expect(a.rows).toEqual([])
    expect(await b.begin(b.rows[0])).toBe(true)
  })
})

describe("queue review without Web Locks", () => {
  const markerKeys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter(key => key.startsWith(composerQueueStorageKey("person")! + ":review:"))
  const unconfirmed = () => ({
    ...item("unconfirmed"), dispatching: true as const,
    launch: { kind: "document-edit" as const, chatId: "chat", streamId: "receipt" },
  })

  it("does not silently send a message previously shown as paused when lock support comes back", async () => {
    const original = item("old")
    writePersistedComposerQueue("person", [original])
    const unsupported = open(null)
    await unsupported.loaded
    expect(unsupported.rows[0].paused).toBe(true)
    unsupported.close()
    const next = open(lockManager())
    await next.loaded
    expect(await next.begin(next.rows[0])).toBe(false)
    expect(next.rows[0]).toMatchObject({ ...original, paused: true })
    expect(markerKeys()).toHaveLength(0)
  })

  it("merges simultaneous dismissals with no locks without resurrecting either pending turn", async () => {
    const items = [item("first"), item("second", "second-chat"), item("still-here", "third-chat")]
    writePersistedComposerQueue("person", items)
    const a = open(null)
    const b = open(null)
    await Promise.all([a.loaded, b.loaded])
    await Promise.all([a.save(a.rows.slice(1)), b.save([b.rows[0], b.rows[2]])])
    expect(readPersistedComposerQueue("person")).toEqual(items)
    const locks = lockManager()
    const first = open(locks)
    const sibling = open(locks)
    await Promise.all([first.loaded, sibling.loaded])
    expect(first.rows).toHaveLength(1)
    expect(first.rows[0]).toMatchObject({ ...items[2], paused: true })
    expect(await first.begin(first.rows[0])).toBe(false)
    expect(sibling.rows).toEqual([])
    expect(markerKeys()).toHaveLength(0)
  })

  it("keeps the second duplicate visible to the next owner after confirming only the first", async () => {
    const first = { ...unconfirmed(), files: [{ id: "first" }] }
    const second = { ...first, files: [{ id: "second" }], launch: { ...first.launch, streamId: "second" } }
    writePersistedComposerQueue("person", [first, second])
    const offline = open(null)
    await offline.loaded
    expect(await offline.confirm(offline.rows[0], () => true, vi.fn())).toBe(false)
    offline.close()
    const locks = lockManager()
    const a = open(locks)
    const b = open(locks)
    await Promise.all([a.loaded, b.loaded])
    expect(a.rows).toHaveLength(2)
    expect(b.rows).toEqual([])
    expect(a.rows[0].id).not.toBe(a.rows[1].id)
    expect(a.rows.map(row => row.idempotencyKey)).toEqual([first.idempotencyKey, second.idempotencyKey])
    expect(a.rows.map(row => row.launch)).toEqual([first.launch, second.launch])
    const show = vi.fn()
    expect(await a.confirm(a.rows[0], () => true, show)).toBe(true)
    expect(show).toHaveBeenCalledOnce()
    expect(readPersistedComposerQueue("person")).toEqual([a.rows[1]])
    a.close()
    await vi.waitFor(() => expect(b.rows).toHaveLength(1))
    expect(b.rows[0]).toMatchObject({ ...second, id: a.rows[1].id, paused: true })
    expect(await b.begin(b.rows[0])).toBe(false)
    expect(await b.confirm(a.rows[0], () => true, show)).toBe(false)
    expect(show).toHaveBeenCalledOnce()
  })

  it("preserves ambiguous rows as-is if the unique local IDs cannot be committed", async () => {
    const row = unconfirmed()
    writePersistedComposerQueue("person", [row, row])
    const original = localStorage.getItem(composerQueueStorageKey("person")!)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota") })
    const next = open(lockManager())
    expect(await next.loaded).toBe(false)
    expect(next.rows).toEqual([])
    expect(next.onPeers).toHaveBeenCalledWith(new Set([row.chatId]), true)
    expect(localStorage.getItem(composerQueueStorageKey("person")!)).toBe(original)
    expect(await next.begin(row)).toBe(false)
  })

  it("treats a denied account lock like missing coordination and never writes the shared list", async () => {
    const manager = lockManager()
    const request = manager.request.bind(manager)
    const raw = item("older")
    writePersistedComposerQueue("person", [raw])
    const key = composerQueueStorageKey("person")!
    const original = localStorage.getItem(key)
    const denied = { request(name: string, options: LockOptions, run: LockGrantedCallback<unknown>) {
      if (name === key) throw Error("denied")
      return request(name, options, run)
    } } as unknown as LockManager
    const a = open(denied)
    expect(await a.loaded).toBe(false)
    expect(a.rows[0]).toMatchObject({ ...raw, paused: true })
    expect(await a.begin(raw)).toBe(false)
    expect(await a.save([])).toBe(false)
    expect(localStorage.getItem(key)).toEqual(original)
    const b = open(manager)
    await b.loaded
    expect(b.rows).toEqual([])
    expect(readPersistedComposerQueue("person")).toEqual([])
  })

  it("stops writing after its tab lock is lost, even when account lock requests still work", async () => {
    const lost = Promise.withResolvers<never>()
    const manager = {
      request(name: string, _options: LockOptions, run: (lock: unknown) => unknown) {
        const result = Promise.resolve(run({ name }))
        return name.startsWith("sira:queue-tab:") ? Promise.race([result, lost.promise]) : result
      },
    } as unknown as LockManager
    const row = item("formerly-locked")
    const a = open(manager)
    expect(await a.save([row])).toBe(true)
    const before = readPersistedComposerQueue("person")
    lost.reject(new Error("lost"))
    await lost.promise.catch(() => {})
    expect(await a.begin(row)).toBe(false)
    expect(await a.save([])).toBe(false)
    expect(readPersistedComposerQueue("person")).toEqual(before)
    const b = open(lockManager())
    await b.loaded
    expect(b.rows[0]).toMatchObject({ ...row, paused: true })
    expect(await b.begin(b.rows[0])).toBe(false)
  })

  it("updates peer guidance as soon as the tab loses coordination without waiting for storage writes", async () => {
    const locks = lockManager()
    const a = open(locks)
    expect(await a.save([item("elsewhere")])).toBe(true)
    const before = readPersistedComposerQueue("person")
    const loss = Promise.withResolvers<never>()
    const observerLocks = {
      request(name: string, options: LockOptions, run: LockGrantedCallback<unknown>) {
        const request = locks.request(name, options, run)
        return name.startsWith("sira:queue-tab:") && !options.mode ? Promise.race([request, loss.promise]) : request
      },
    } as unknown as LockManager
    const observer = open(observerLocks)
    await observer.loaded
    expect(observer.onPeers).toHaveBeenLastCalledWith(new Set(["chat"]), true)
    loss.reject(Error("lost"))
    await vi.waitFor(() => expect(observer.onPeers).toHaveBeenLastCalledWith(new Set(["chat"]), false))
    expect(observer.rows).toEqual([])
    expect(readPersistedComposerQueue("person")).toEqual(before)
  })

  it("does not resume a suspended write after the account lock has been lost", async () => {
    const old = item("during-verification")
    writePersistedComposerQueue("person", [old])
    const a = open(null)
    await a.loaded
    await a.save([])
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    const lost = Promise.withResolvers<never>()
    const hash = checksum.sha256
    vi.spyOn(checksum, "sha256").mockImplementationOnce(async bytes => {
      started.resolve()
      await resume.promise
      return hash(bytes)
    })
    const manager = {
      request(name: string, _options: LockOptions, run: (lock: unknown) => unknown) {
        const result = Promise.resolve(run({ name }))
        if (name !== composerQueueStorageKey("person")) return result
        return Promise.race([result.finally(finished.resolve), lost.promise])
      },
    } as unknown as LockManager
    const suspended = open(manager)
    await started.promise
    lost.reject(Error("no longer held"))
    expect(await suspended.loaded).toBe(false)
    resume.resolve()
    await finished.promise
    expect(suspended.rows).toEqual([])
    expect(readPersistedComposerQueue("person")).toEqual([old])
    const final = open(lockManager())
    await final.loaded
    expect(final.rows).toEqual([])
    expect(readPersistedComposerQueue("person")).toEqual([])
  })

  it("settles one exact legacy receipt after a GET without replaying or copying the content", async () => {
    const sent = { ...unconfirmed(), msg: "Un texto de ejemplo único", files: [{ id: "upload-a", name: "Privado.md" }] }
    writePersistedComposerQueue("person", [sent])
    const a = open(null)
    const b = open(null)
    await Promise.all([a.loaded, b.loaded])
    const install = vi.fn()
    const review = a.rows[0]
    expect(await a.begin(review)).toBe(false)
    expect(await a.confirm({ ...review, files: [] }, () => true, install)).toBe(false)
    expect(await a.confirm({ ...review, launch: { ...sent.launch, streamId: "other" } }, () => true, install)).toBe(false)
    expect(install).not.toHaveBeenCalled()
    expect(await a.confirm(review, () => true, install)).toBe(true)
    const [key] = markerKeys()
    expect(key).not.toContain(sent.msg)
    expect(key).not.toContain("Privado.md")
    expect(localStorage.getItem(key)).toMatch(/^[a-f0-9]{64}$/)
    window.dispatchEvent(new StorageEvent("storage", { key }))
    await vi.waitFor(() => expect(b.onInvalidate).toHaveBeenCalledWith(new Set([sent.id])))
    expect(await b.confirm(b.rows[0], () => true, install)).toBe(false)
    expect(await a.confirm(review, () => true, install)).toBe(false)
    expect(install).toHaveBeenCalledOnce()
    expect(readPersistedComposerQueue("person")).toEqual([sent])
    const recovered = open(lockManager())
    await recovered.loaded
    expect(recovered.rows).toEqual([])
    expect(readPersistedComposerQueue("person")).toEqual([])
    expect(markerKeys()).toEqual([])
  })

  it.each(["owner", "content", "logout"] as const)("revalidates %s after a delayed checksum before delivery", async change => {
    const old = unconfirmed()
    writePersistedComposerQueue("person", [old])
    const reader = open(null)
    await reader.loaded
    const hashing = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const hash = checksum.sha256
    vi.spyOn(checksum, "sha256").mockImplementationOnce(async bytes => {
      hashing.resolve()
      await gate.promise
      return hash(bytes)
    })
    let active = true
    const install = vi.fn()
    const checking = reader.confirm(reader.rows[0], () => active, install)
    await hashing.promise
    const changed = { ...old, msg: "Revisión posterior" }
    if (change === "owner") active = false
    if (change === "content") writePersistedComposerQueue("person", [changed])
    if (change === "logout") { reader.close(); localStorage.clear() }
    gate.resolve()
    expect(await checking).toBe(false)
    expect(install).not.toHaveBeenCalled()
    const later = open(lockManager())
    await later.loaded
    if (change === "logout") {
      expect(later.rows).toEqual([])
      expect(localStorage.length).toBe(0)
    } else {
      expect(later.rows[0]).toMatchObject({ paused: true, msg: change === "owner" ? old.msg : changed.msg })
      expect(await later.begin(later.rows[0])).toBe(false)
    }
  })

  it("does not hide a different revision, duplicated ID, or another account with the same identifiers", async () => {
    const old = item("same")
    const peer = { ...old, ownerId: "elsewhere" }
    writePersistedComposerQueue("person", [old])
    writePersistedComposerQueue("elsewhere", [peer])
    const reader = open(null)
    await reader.loaded
    await reader.save([])
    const other = open(lockManager(), "elsewhere")
    await other.loaded
    expect(other.rows[0]).toMatchObject(peer)
    expect(other.rows[0].paused).toBeUndefined()
    const changed = { ...old, files: [{ id: "replacement" }] }
    writePersistedComposerQueue("person", [changed])
    const another = open(null)
    await another.loaded
    expect(another.rows[0]).toMatchObject({ ...changed, paused: true })
    writePersistedComposerQueue("person", [old, changed])
    const next = open(lockManager())
    await next.loaded
    expect(next.rows.map(row => row.files)).toEqual([[], changed.files])
    expect(next.rows.every(row => row.paused)).toBe(true)
    expect(await next.begin(next.rows[0])).toBe(false)
  })

  it("pauses instead of deleting a row when WebCrypto cannot verify the revision", async () => {
    const old = item("without-digest")
    writePersistedComposerQueue("person", [old])
    const reader = open(null)
    await reader.loaded
    vi.spyOn(checksum, "sha256").mockRejectedValueOnce(new Error("unavailable"))
    await reader.save([])
    const next = open(lockManager())
    await next.loaded
    expect(next.rows[0]).toMatchObject({ ...old, paused: true })
    expect(await next.begin(next.rows[0])).toBe(false)
    expect(markerKeys()).toEqual([])
  })

  it("cannot erase a replacement written during verification of an earlier marker", async () => {
    const old = item("old")
    writePersistedComposerQueue("person", [old])
    const reader = open(null)
    await reader.loaded
    await reader.save([])
    const replacement = { ...old, choices: { skills: ["replacement"] } }
    const hash = checksum.sha256
    vi.spyOn(checksum, "sha256").mockImplementationOnce(async bytes => {
      const result = await hash(bytes)
      writePersistedComposerQueue("person", [replacement])
      return result
    })
    const next = open(lockManager())
    await next.loaded
    expect(next.rows).toEqual([])
    expect(next.onPeers).toHaveBeenCalledWith(new Set(["chat"]), true)
    expect(readPersistedComposerQueue("person")).toEqual([replacement])
    const retry = open(lockManager())
    await retry.loaded
    expect(retry.rows[0]).toMatchObject({ ...replacement, paused: true })
    expect(await retry.begin(retry.rows[0])).toBe(false)
  })

  it("keeps the following legacy turn paused when the first is moved into a draft and locks return", async () => {
    writePersistedComposerQueue("person", [item("draft"), item("following")])
    const reader = open(null)
    await reader.loaded
    expect(reader.rows.every(row => row.paused)).toBe(true)
    // restoreLastQueuedMessage moves the first item into the editor and pauses the rest.
    await reader.save([reader.rows[1]])
    reader.close()
    const next = open(lockManager())
    await next.loaded
    expect(next.rows.map(row => row.id)).toEqual(["following"])
    expect(await next.begin(next.rows[0])).toBe(false)
    expect(next.rows[0].paused).toBe(true)
  })

  it("does not erase a concurrent dispatch receipt when a stale tab takes another chat out of review", async () => {
    const locks = lockManager()
    const legacy = [item("draft", "chat-a"), item("second", "chat-b")]
    writePersistedComposerQueue("person", legacy)
    // The first tab was able to read while writes were unavailable. Its
    // precautionary pause could not reach the second tab.
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota") })
    const reader = open(null)
    await reader.loaded
    quota.mockRestore()
    const key = composerQueueStorageKey("person")!
    const stale = localStorage.getItem(key)
    const sender = open(locks)
    await sender.loaded
    const launched = sender.rows.find(row => row.chatId === "chat-b")!
    const effects = vi.fn()
    if (await sender.begin(launched)) effects(launched.idempotencyKey)
    expect(effects).toHaveBeenCalledOnce()
    const receipt = readPersistedComposerQueue("person").find(row => row.chatId === "chat-b")
    expect(receipt?.dispatching).toBe(true)
    // Model the uncoordinated reader's last load just before the second tab
    // claimed the list. Its write would now replace a completed reservation.
    vi.spyOn(Storage.prototype, "getItem").mockReturnValueOnce(stale)
    await reader.save([reader.rows[1]])
    reader.close()
    const third = open(locks)
    await third.loaded
    for (const row of third.rows) if (row.chatId === "chat-b" && await third.begin(row)) effects(row.idempotencyKey)
    expect(effects).toHaveBeenCalledTimes(1)
    expect(readPersistedComposerQueue("person").find(row => row.chatId === "chat-b")).toEqual(receipt)
  })
})
