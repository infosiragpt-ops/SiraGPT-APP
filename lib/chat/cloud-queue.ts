// The messages that wait for their chat wait in the cloud too. An open page
// sends each one itself, as soon as the chat is free. With no page they leave
// from there, in the same order.
import type { ChatQueueState } from "../api"
import { shouldUseDedicatedAcademicSearch } from "../academic-search-intent"
import { resolveDocumentSandboxAdmission } from "../document-sandbox-routing"
import { safeUUID } from "../safe-uuid"
import { parseSlashPrefix, researchQueryIssue } from "./composer-command"
import { isMediaFollowupPrompt, isMediaUnderstandingTurn, mayReachMediaBatch } from "./composer-files"
import { isUnboundComposerQueueChatId, type PersistedComposerQueueItem as Row } from "./composer-queue"
import { sameComposerRevision, subscribeComposerSession } from "./composer-session"
import { ownVideoForGif } from "./video-references"
import type { WaitingTurn } from "./turn-request"

const HOLDER = "sira:cloud-queue-holder"
const MAX_PER_CHAT = 20
const MAX_BODY = 700_000
/** While something waits there: a restarted server forgets, a session renews its token. */
const REPEAT_MS = 60_000
const RETRY_MS = [5_000, 10_000, 20_000, 30_000]
/** While something else works in the chat and this page waits for it. */
const BUSY_MS = 5_000
/** Asking must not hold back a message that can already leave. */
const TAKE_MS = 4_000

/** Can this waiting message leave without the page of its chat? */
export function leavesOnItsOwn(item: Row): boolean {
  if (item.choices?.workMode || item.choices?.foreground || !item.msg?.trim()) return false
  // Commands need their original chat context. Research needs the
  // public query check and its own task, never addMessage.
  if (parseSlashPrefix(item.msg)
    || (shouldUseDedicatedAcademicSearch(item.msg, { attachmentCount: item.files?.length }) && !researchQueryIssue(item.msg))) return false
  // Original-file editing needs the canonical admission path. Keep these
  // queued turns until their chat is opened; never bypass it via addMessage.
  // So does a reply to a picture, or a change to it would only be answered.
  if (item.documentEditTarget || item.replyTarget) return false
  if (resolveDocumentSandboxAdmission(item.msg, { attachments: item.files || [] }).route) return false
  // Media follow-ups need the opened chat's full attachment history and
  // durable agent-task path, not the background inline generate shortcut.
  if (!(item.files || []).length && isMediaFollowupPrompt(item.msg)) return false
  // So do a resume after «Detuve…» and a short instruction for a batch
  // still transcribing: drained here they would reach the plain chat
  // with no recordings. The background never has that chat's whole
  // history (a chat-list row keeps one message): any that could wait.
  if (!(item.files || []).length && mayReachMediaBatch(item.msg)) return false
  return !isMediaUnderstandingTurn(item.msg, item.files || []) && !ownVideoForGif(item.msg, item.files || [], [])
}

/** Names this browser to the cloud, so a reload finds its own messages there. */
function browserHolder(): string {
  try {
    const saved = localStorage.getItem(HOLDER)
    if (saved) return saved
    const holder = safeUUID()
    localStorage.setItem(HOLDER, holder)
    return holder
  } catch { return safeUUID() }
}

export interface CloudQueueOptions {
  /** The messages of this page that wait, in order. */
  rows: () => readonly Row[]
  /** The request a message will make. Null: only its page can. Undefined: not known yet. */
  turnOf: (row: Row) => Promise<WaitingTurn | null | undefined>
  call: (chatId: string, ask: { holder: string; turns?: WaitingTurn[]; sending?: string; keys?: string[] }) => Promise<ChatQueueState>
  /** These already left from another place. */
  onLeft: (chatId: string, rows: Row[]) => void
  /** These failed there: the person decides about the rest. */
  onFailed: (rows: Row[]) => void
  /** The queue of this chat goes on: what a reload put on hold needs no review. */
  onMoving: (chatId: string, held: ReadonlySet<string>) => Promise<void>
  /** The chat that something else was working in is free. */
  onFree: () => void
  /** Is this page showing the answer that is being written there? Then it sees it end. */
  follows: (chatId: string) => boolean
}

type Chat = {
  /** One call at a time, in order. */
  line: Promise<unknown>
  timer?: ReturnType<typeof setTimeout>
  /** An offer already waits in line: it reads the messages when its turn comes. */
  offering: boolean
  /** What this page put on hold after a reload may still wait there. */
  asking: boolean
  /** The keys that wait there, as far as this page knows. Null: it may have some. */
  held: string | null
  /** Something here has not got there. */
  pending: boolean
  tries: number
  /** Those that this page is sending. */
  taken: Set<string>
  /** Failures already told. */
  told: Set<string>
  /** Something works in this chat, and not from this page. */
  busy: boolean
}

export function createCloudQueue({ rows, turnOf, call, onLeft, onFailed, onMoving, onFree, follows }: CloudQueueOptions) {
  const holder = browserHolder()
  const chats = new Map<string, Chat>()
  const requests = new WeakMap<Row, WaitingTurn | null>()
  let closed = false

  function chatOf(chatId: string) {
    let chat = chats.get(chatId)
    if (!chat) {
      chat = { line: Promise.resolve(), offering: false, asking: false, held: "", pending: false, tries: 0,
        taken: new Set(), told: new Set(), busy: false }
      chats.set(chatId, chat)
    }
    return chat
  }
  const rowsOf = (chatId: string) => rows().filter(row => row.chatId === chatId)
  const keyOf = (item: WaitingTurn) => item.request.idempotencyKey

  function inLine<T>(chat: Chat, work: () => Promise<T>): Promise<T> {
    const done = chat.line.then(work, work)
    chat.line = done.catch(() => undefined)
    return done
  }
  function later(chat: Chat, work: () => void) {
    clearTimeout(chat.timer)
    if (closed) return
    const wait = chat.busy ? BUSY_MS : chat.pending || chat.asking ? RETRY_MS[Math.min(chat.tries++, RETRY_MS.length - 1)] : REPEAT_MS
    chat.timer = setTimeout(work, wait)
  }

  /** Its first messages that need no page. Undefined while one is not known yet. */
  async function waiting(chatId: string, chat: Chat): Promise<WaitingTurn[] | undefined> {
    const turns: WaitingTurn[] = []
    const here = rowsOf(chatId)
    // One on hold holds those after it, here and there.
    if (here.some(row => row.paused)) return turns
    let size = 0
    for (const row of here) {
      if (chat.taken.has(row.idempotencyKey)) continue
      // Other permissions than those it was written with need the person.
      if (turns.length === MAX_PER_CHAT || !leavesOnItsOwn(row) || !sameComposerRevision(row.ownerId, row.choices?.accessRevision)) break
      let turn = requests.get(row)
      if (turn === undefined) {
        turn = await turnOf(row)
        if (turn === undefined) return undefined
        requests.set(row, turn)
      }
      size += turn ? JSON.stringify(turn).length : 0
      if (!turn || size > MAX_BODY) break
      turns.push(turn)
    }
    return turns
  }

  /** Takes note of what the cloud has, and tells the page what left from there. */
  function hear(chatId: string, chat: Chat, state: ChatQueueState, turns?: WaitingTurn[]) {
    if (closed) return
    const wanted = turns?.map(keyOf)
    chat.held = (wanted ? wanted.filter(key => state.held.includes(key)) : state.held).join(" ")
    chat.pending = Boolean(wanted) && chat.held !== wanted!.join(" ")
    if (!chat.pending) chat.tries = 0
    if (chat.busy && !state.busy) {
      chat.busy = false
      onFree()
    }
    const here = rowsOf(chatId).filter(row => !chat.taken.has(row.idempotencyKey))
    const left = here.filter(row => ["running", "done"].includes(state.left[row.idempotencyKey]))
    const failed = here.filter(row => state.left[row.idempotencyKey] === "failed" && !chat.told.has(row.idempotencyKey))
    for (const row of failed) chat.told.add(row.idempotencyKey)
    if (left.length) onLeft(chatId, left)
    if (failed.length) onFailed(failed)
  }

  /** Gives the cloud the messages of a chat as they are now. */
  function offer(chatId: string, again = false) {
    const chat = chatOf(chatId)
    if (chat.offering || closed) return
    chat.offering = true
    const repeat = () => offer(chatId, true)
    void inLine(chat, async () => {
      chat.offering = false
      if (closed || chat.asking) return
      const turns = await waiting(chatId, chat)
      if (!turns) {
        chat.pending = true
        return later(chat, repeat)
      }
      const keys = turns.map(keyOf).join(" ")
      const settled = !chat.busy && !chat.pending && keys === chat.held
      if (settled && (!again || !keys)) return
      const before = chat.held
      chat.held = null
      try { hear(chatId, chat, await call(chatId, { holder, turns }), turns) }
      catch {
        // Nothing there and nothing to give: there is nothing to repeat.
        chat.pending = Boolean(keys || before !== "")
      }
      if (keys || chat.pending || chat.busy) later(chat, repeat)
      else clearTimeout(chat.timer)
    }).catch(() => undefined)
  }

  /** After a reload the messages are on hold here. The cloud knows if they still wait, and which ones left. */
  function ask(chatId: string) {
    const chat = chatOf(chatId)
    chat.asking = true
    void inLine(chat, async () => {
      const keys = rowsOf(chatId).map(row => row.idempotencyKey).slice(0, MAX_PER_CHAT)
      if (closed) return
      const state = await call(chatId, { holder, keys })
      const became = keys.map(key => state.left[key])
      chat.busy = state.busy && !follows(chatId)
      hear(chatId, chat, state)
      if (closed) return
      if (!became.includes("failed") && (state.held.length || became.includes("running"))) {
        await onMoving(chatId, new Set(state.held))
      }
      chat.asking = false
      offer(chatId, true)
    }).catch(() => later(chat, () => ask(chatId)))
  }

  function changed() {
    const open = new Set(rows().map(row => row.chatId).filter((id): id is string => !isUnboundComposerQueueChatId(id)))
    for (const id of new Set([...open, ...chats.keys()])) offer(id)
  }
  const unsubscribe = subscribeComposerSession(changed)

  return {
    /** The messages of the page changed. */
    changed,
    ask,
    /** Its page is about to send this one. May it? */
    async take(row: Row): Promise<"mine" | "left" | "busy"> {
      const chatId = row.chatId as string
      const chat = chatOf(chatId)
      const key = row.idempotencyKey
      chat.taken.add(key)
      if (chat.held === "") return "mine"
      const answer = inLine(chat, async () => {
        const turns = await waiting(chatId, chat) ?? []
        const state = await call(chatId, { holder, turns, sending: key })
        hear(chatId, chat, state, turns)
        return state
      })
      const state = await Promise.race([
        answer.catch(() => null),
        new Promise<null>(resolve => { setTimeout(() => resolve(null), TAKE_MS) }),
      ])
      if (["running", "done"].includes(state?.left[key] ?? "")) return "left"
      if (!state?.busy) return "mine"
      // It goes back to its place and leaves when the other work ends.
      chat.busy = true
      chat.taken.delete(key)
      offer(chatId, true)
      return "busy"
    },
    /** It was sent, or it goes on waiting. */
    release(row: Row) { chats.get(row.chatId as string)?.taken.delete(row.idempotencyKey) },
    /** Does something that is not of this page work in this chat? */
    isBusy: (chatId: string | null) => Boolean(chatId && chats.get(chatId)?.busy),
    /** From now on this page shows the answers of these chats. */
    following(chatIds: readonly string[]) { for (const id of chatIds) if (chats.has(id)) chatOf(id).busy = false },
    /** The page may be closing. What the cloud does not have yet goes now. */
    flush() { for (const [id, chat] of chats) if (chat.pending) offer(id, true) },
    close() {
      closed = true
      unsubscribe()
      for (const chat of chats.values()) clearTimeout(chat.timer)
    },
  }
}

export type CloudQueue = ReturnType<typeof createCloudQueue>
