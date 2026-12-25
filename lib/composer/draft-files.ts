import { UploadReceipts } from "@/lib/composer/upload-receipts"

/** A chat's id, or null for the message that will start a new one. */
type ChatId = string | null
type Files = any[]
type Progress = Record<string, number>
type Change<T> = T | ((before: T) => T)
type Draft = { rows: Files; progress: Progress }
/** Where uploaded files wait for a reload. */
export type SavedFiles = { read: (chatId: ChatId) => Files; write: (chatId: ChatId, before: Files, after: Files) => void }
export type Destination = { owner: string; chatId: ChatId; projectId: string | null; workspaceId: string | null }

/** The composer on screen. `free` says that its chat is the one the person
 * wants: another may have been picked and still be loading. */
type Screen = { destination: Destination; free: (chatId: ChatId) => boolean; onClose: () => void }

/** The uploads of one chat's unsent message. */
export type DraftUploads = {
  destination: Destination
  /** Stops with the session, the chat or the project they were chosen for. */
  readonly signal: AbortSignal
  readonly receipts: UploadReceipts
  alive: () => boolean
  /** Its chat is also the one on screen. */
  current: () => boolean
  rows: () => Files
  /** False once its chip is gone. */
  has: (tempId: string) => boolean
  setRows: (change: Change<Files>) => void
  setProgress: (change: Change<Progress>) => void
  /** Stops a request when none of its chips is left. */
  track: (request: AbortController, tempIds: string[]) => () => void
  close: () => void
}

const EMPTY: Draft = { rows: [], progress: {} }
const resolve = <T>(change: Change<T>, before: T) =>
  typeof change === "function" ? (change as (before: T) => T)(before) : change

/**
 * The files attached to each chat's unsent message, for one account. It
 * lives above the pages: opening another chat or another page neither drops
 * them nor stops the ones being uploaded.
 */
export function createDraftFiles(owner: string, saved?: SavedFiles) {
  const drafts = new Map<ChatId, Draft>()
  const uploads = new Set<DraftUploads>()
  const requests = new Map<AbortController, { from: DraftUploads; tempIds: string[] }>()
  const listeners = new Set<() => void>()
  // What a new chat is still called on screen after it got its id.
  const renamed = new Map<ChatId, ChatId>()
  let screen: Screen | null = null
  let closing = false

  const named = (chatId: ChatId): ChatId => renamed.has(chatId) ? named(renamed.get(chatId)!) : chatId
  function read(chatId: ChatId): Draft {
    const name = named(chatId)
    if (saved && !closing && !drafts.has(name)) {
      const rows = saved.read(name)
      drafts.set(name, rows.length ? { ...EMPTY, rows } : EMPTY)
    }
    return drafts.get(name) ?? EMPTY
  }
  const notify = () => { for (const listener of [...listeners]) listener() }
  function write(chatId: ChatId, change: Partial<Draft>) {
    const name = named(chatId), before = read(name), next = { ...before, ...change }
    if (next.rows === before.rows && next.progress === before.progress) return
    drafts.set(name, next)
    if (!closing && next.rows !== before.rows) saved?.write(name, before.rows, next.rows)
    for (const [request, { from, tempIds }] of requests) {
      if (from.destination.chatId === name && !tempIds.some(from.has)) request.abort()
    }
    notify()
  }
  const setRows = (chatId: ChatId, change: Change<Files>) => write(chatId, { rows: resolve(change, read(chatId).rows) })
  const onScreen = (chatId: ChatId) => Boolean(screen && named(screen.destination.chatId) === chatId &&
    screen.free(screen.destination.chatId))
  const uploadsOf = (chatId: ChatId) => [...uploads].filter(visit => visit.destination.chatId === named(chatId))

  function open(destination: Destination): DraftUploads {
    const controller = new AbortController()
    const chatId = () => visit.destination.chatId
    const visit: DraftUploads = {
      destination,
      signal: controller.signal,
      receipts: new UploadReceipts(),
      alive: () => uploads.has(visit),
      current: () => visit.alive() && onScreen(chatId()),
      rows: () => read(chatId()).rows,
      has: tempId => visit.rows().some(row => row?.tempId === tempId),
      setRows: change => { if (visit.alive()) setRows(chatId(), change) },
      setProgress: change => {
        if (visit.alive()) write(chatId(), { progress: resolve(change, read(chatId()).progress) })
      },
      track(request, tempIds) {
        requests.set(request, { from: visit, tempIds })
        return () => { requests.delete(request) }
      },
      close() {
        if (!uploads.delete(visit)) return
        controller.abort()
        visit.receipts.clear()
        setRows(chatId(), rows => rows.some(row => row?.file) ? rows.filter(row => !row?.file) : rows)
        if (onScreen(chatId())) screen?.onClose()
      },
    }
    uploads.add(visit)
    return visit
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    rows: (chatId: ChatId) => read(chatId).rows,
    progress: (chatId: ChatId) => read(chatId).progress,
    uploading: () => [...drafts.values()].some(({ rows }) => rows.some(row => row?.status === "uploading")),
    setRows,
    /** The same file can be attached to several chats. */
    update(change: (row: any) => any) {
      for (const chatId of [...drafts.keys()]) setRows(chatId, rows => {
        const next = rows.map(change)
        return next.some((row, index) => row !== rows[index]) ? next : rows
      })
    },
    /** The uploads of the chat on screen. */
    capture(): DraftUploads | undefined {
      const at = screen?.destination
      if (!at || !owner || at.owner !== owner) return
      const chatId = named(at.chatId)
      if (onScreen(chatId)) return uploadsOf(chatId)[0] ?? open({ ...at, chatId })
    },
    /** A new chat got its id: what was attached to it goes along. */
    move(from: ChatId, to: ChatId) {
      const name = named(from)
      if (name === to) return
      const moved = read(name), there = read(to)
      for (const visit of uploadsOf(name)) visit.destination = { ...visit.destination, chatId: to }
      renamed.delete(to)
      renamed.set(name, to)
      const rows = [...moved.rows, ...there.rows]
      drafts.delete(name)
      drafts.set(to, { rows, progress: { ...there.progress, ...moved.progress } })
      saved?.write(name, moved.rows, EMPTY.rows)
      saved?.write(to, there.rows, rows)
      notify()
    },
    /** What the composer on screen belongs to, on every render. */
    show(next: Screen | null) {
      const before = screen?.destination
      const stays = Boolean(before && next && named(before.chatId) === named(next.destination.chatId))
      screen = next
      if (!next) return
      const { destination } = next
      // The home composer starts over once the chat it began is open.
      if (destination.chatId !== null) renamed.delete(null)
      if (before && !stays) next.onClose()
      for (const visit of uploadsOf(destination.chatId)) {
        const known = visit.destination
        // A known project replaced or removed asks for the files again. One
        // still being looked up after the chat opens is not a change.
        const replaced = (key: "projectId" | "workspaceId") => Boolean(known[key]) && known[key] !== destination[key] &&
          (Boolean(destination[key]) || (stays && before?.[key] === known[key]))
        if (known.owner !== destination.owner || replaced("projectId") || replaced("workspaceId")) visit.close()
        else visit.destination = {
          ...known,
          projectId: destination.projectId ?? known.projectId,
          workspaceId: destination.workspaceId ?? known.workspaceId,
        }
      }
    },
    /** The chat was deleted. */
    forget(chatId: ChatId) {
      for (const visit of uploadsOf(chatId)) visit.close()
      setRows(chatId, EMPTY.rows)
    },
    /** The session ended. What was saved waits for the same account. */
    close() {
      closing = true
      for (const visit of [...uploads]) visit.close()
      drafts.clear()
      closing = false
      notify()
    },
  }
}

export type DraftFiles = ReturnType<typeof createDraftFiles>
