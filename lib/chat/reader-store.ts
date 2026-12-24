import { COPY_LIFETIME, decodeReaderCopy, type ReaderCopy } from "./reader-snapshot"

const DATABASE = "sira-reader"
const STORE = "sessions"

export type ReaderScope = { owner: string; chatId: string | null }
export type LocalCopy = { revision: string; copy: ReaderCopy | null }
type Row = { revision: string; payload: string; expires: number }
type Action = { method: "read" } | { method: "write"; expected: string | null; payload: string } |
  { method: "remove"; expected: string }

function connect() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DATABASE, 1)
    let blocked = false
    open.onupgradeneeded = () => {
      open.result.createObjectStore(STORE).createIndex("expires", "expires")
    }
    open.onerror = () => reject(open.error)
    open.onblocked = () => { blocked = true; reject(new Error("blocked")) }
    open.onsuccess = () => {
      const db = open.result
      if (blocked) { db.close(); return }
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}

function activeCopy(row?: Row): LocalCopy | null {
  if (!row || row.expires <= Date.now()) return null
  if (typeof row.revision !== "string" || !row.revision) throw new Error("invalid")
  try {
    const copy = decodeReaderCopy(row.payload)
    return { revision: row.revision, copy: row.expires === copy.savedAt + COPY_LIFETIME ? copy : null }
  } catch {
    // Retain the revision so an unreadable copy can still be removed.
    return { revision: row.revision, copy: null }
  }
}

// No automatic writes of browsing history. Reading, replacing or deleting
// one explicit copy uses a single transaction across all tabs on this origin.
export async function localReaderCopy(scope: ReaderScope, action: Action, signal: AbortSignal, current: () => boolean) {
  if (!scope.owner || signal.aborted || !current()) throw new Error("unavailable")
  const key = JSON.stringify([scope.owner, scope.chatId])
  const db = await connect()
  try {
    if (signal.aborted || !current()) throw new Error("unavailable")
    return await new Promise<LocalCopy | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite")
      const table = tx.objectStore(STORE)
      let output: LocalCopy | null = null
      let failure = "unavailable"
      const abort = () => { try { tx.abort() } catch { /* transaction settled */ } }
      signal.addEventListener("abort", abort, { once: true })
      tx.oncomplete = () => {
        signal.removeEventListener("abort", abort)
        resolve(output)
      }
      tx.onabort = () => {
        signal.removeEventListener("abort", abort)
        reject(new Error(failure))
      }

      const expired = table.index("expires").openKeyCursor(IDBKeyRange.upperBound(Date.now()))
      expired.onsuccess = () => {
        const cursor = expired.result
        if (!cursor) return
        // An expired record for this key is handled with the read below.
        if (cursor.primaryKey !== key) table.delete(cursor.primaryKey)
        cursor.continue()
      }
      const read = table.get(key)
      read.onsuccess = () => {
        try {
          if (signal.aborted || !current()) { abort(); return }
          const row: Row | undefined = read.result
          const previous = activeCopy(row)
          if (row && !previous) table.delete(key)
          if (action.method === "read") { output = previous; return }
          if (action.expected !== (previous?.revision ?? null)) {
            failure = "changed"
            abort()
            return
          }
          if (action.method === "remove") { table.delete(key); return }
          const copy = decodeReaderCopy(action.payload)
          const revision = crypto.randomUUID()
          table.put({ revision, payload: action.payload, expires: copy.savedAt + COPY_LIFETIME } satisfies Row, key)
          output = { revision, copy }
        } catch { abort() }
      }
    })
  } finally { db.close() }
}
