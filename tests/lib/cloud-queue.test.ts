import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
// The two halves of the queue, as they talk: this page and the server.
import { createChatQueue } from "@/backend/src/services/chat-queue"
import { createCloudQueue, leavesOnItsOwn } from "@/lib/chat/cloud-queue"
import { createPersistedComposerQueueItem, type PersistedComposerQueueItem as Row } from "@/lib/chat/composer-queue"
import { clearComposerSessions, composerRevision, writeComposerPermission } from "@/lib/chat/composer-session"
import type { WaitingTurn } from "@/lib/chat/turn-request"

const row = (id: string, msg = "Y ahora explica la parte " + id, more: Partial<Row> = {}) => createPersistedComposerQueueItem({
  id: "queued-" + id, ownerId: "ana", chatId: "chat", msg, files: [], idempotencyKey: id,
  choices: { accessRevision: composerRevision("ana") }, ...more,
})
const ids = (rows: readonly Row[]) => rows.map(item => item.idempotencyKey)

function scene() {
  const s = { working: true, online: true, slow: false, history: new Set<string>(), sent: [] as string[], calls: 0, fails: new Set<string>() }
  const server = createChatQueue({
    busy: async () => s.working,
    find: async ({ key }: { key: string }) => s.history.has(key) ? "done" : null,
  })
  const send = async (request: { idempotencyKey: string }) => {
    s.sent.push(request.idempotencyKey)
    if (s.fails.has(request.idempotencyKey)) return { failed: true }
    s.history.add(request.idempotencyKey)
    return {}
  }
  // What PUT /api/chats/:id/queue does.
  const call = async (chatId: string, { holder, turns, sending, keys = [] }: any) => {
    s.calls += 1
    if (s.slow) await new Promise(() => {})
    if (!s.online) throw new Error("offline")
    const who = { userId: "ana", chatId, holder }
    if (turns) await server.sync({ ...who, turns, sending, send })
    return server.look({ ...who, keys: sending ? [...keys, sending] : keys })
  }
  function page(rows: Row[]) {
    const p = { rows, left: [] as string[], failed: [] as string[], free: 0, streaming: false, cloud: null as any }
    const drop = (gone: Row[]) => { p.rows = p.rows.filter(item => !gone.includes(item)); p.cloud.changed() }
    p.cloud = createCloudQueue({
      rows: () => p.rows,
      turnOf: async item => ({ to: "answer", request: { prompt: item.msg, chatId: item.chatId, idempotencyKey: item.idempotencyKey } }) as WaitingTurn,
      call,
      onLeft: (_chatId, gone) => { p.left.push(...ids(gone)); drop(gone) },
      onFailed: gone => { p.failed.push(...ids(gone)); for (const item of gone) item.paused = true; p.cloud.changed() },
      onMoving: async () => { for (const item of p.rows) delete item.paused; p.cloud.changed() },
      onFree: () => { p.free += 1 },
      follows: () => p.streaming,
    })
    return { ...p, get rows() { return p.rows }, get free() { return p.free }, drop,
      /** Sends one as the open page does. */
      async drain(item: Row) {
        const turn = await p.cloud.take(item)
        if (turn === "mine") s.sent.push("page:" + item.idempotencyKey)
        if (turn === "left") drop([item])
        return turn
      },
      follow(value: boolean) { p.streaming = value },
    }
  }
  return { s, page }
}
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000)

describe("messages that wait for their chat, here and in the cloud", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); clearComposerSessions(); localStorage.clear() })

  it("they leave in order with the page closed", async () => {
    const { s, page } = scene()
    const p = page([row("a"), row("b")])
    p.cloud.changed()
    await pass(1)
    p.cloud.close()
    await pass(120)
    expect(s.sent).toEqual([])
    s.working = false
    await pass(60)
    expect(s.sent).toEqual(["a", "b"])
  })

  it("an open page sends its own as soon as the chat is free, and nothing twice", async () => {
    const { s, page } = scene()
    const [a, b] = [row("a"), row("b")]
    const p = page([a, b])
    p.cloud.changed()
    await pass(1)
    s.working = false
    expect(await p.drain(a)).toBe("mine")
    s.working = true
    await pass(30)
    s.history.add("a")
    s.working = false
    p.drop([a])
    p.cloud.release(a)
    expect(await p.drain(b)).toBe("mine")
    p.drop([b])
    p.cloud.release(b)
    await pass(300)
    expect(s.sent).toEqual(["page:a", "page:b"])
    // Nothing waits: nobody asks any more.
    const calls = s.calls
    await pass(600)
    expect(s.calls).toBe(calls)
  })

  it("one that leaves at once is not given to the cloud while its page sends it", async () => {
    const { s, page } = scene()
    s.working = false
    const [a, b] = [row("a"), row("b")]
    const p = page([a])
    p.cloud.changed()
    expect(await p.drain(a)).toBe("mine")
    s.working = true
    // Another is written meanwhile, and the page closes.
    p.rows.push(b)
    p.cloud.changed()
    await pass(1)
    p.cloud.close()
    s.history.add("a")
    s.working = false
    await pass(60)
    expect(s.sent).toEqual(["page:a", "b"])
  })

  it("a page that slept learns what left without it", async () => {
    const { s, page } = scene()
    const [a, b] = [row("a"), row("b")]
    const p = page([a, b])
    p.cloud.changed()
    await pass(1)
    s.working = false
    s.online = false // its connection, not the server's
    await pass(21)
    s.online = true
    expect(s.sent[0]).toBe("a")
    expect(await p.drain(a)).toBe("left")
    expect(ids(p.rows)).not.toContain("a")
  })

  it("after a reload the queue goes on, without those that already left", async () => {
    const { s, page } = scene()
    const first = page([row("a"), row("b"), row("c")])
    first.cloud.changed()
    await pass(1)
    first.cloud.close()
    s.working = false
    await pass(18)
    expect(s.sent).toEqual(["a"])
    s.working = true
    // The new page puts everything on hold and asks.
    const second = page(["a", "b", "c"].map(id => ({ ...row(id), paused: true as const })))
    second.cloud.ask("chat")
    await pass(1)
    expect(second.left).toEqual(["a"])
    expect(second.rows.map(item => [item.idempotencyKey, item.paused])).toEqual([["b", undefined], ["c", undefined]])
    second.cloud.close()
    s.working = false
    await pass(60)
    expect(s.sent).toEqual(["a", "b", "c"])
  })

  it("a reload that cannot ask yet takes nothing away from the cloud", async () => {
    const { s, page } = scene()
    const first = page([row("a")])
    first.cloud.changed()
    await pass(1)
    first.cloud.close()
    s.online = false
    const second = page([{ ...row("a"), paused: true as const }])
    second.cloud.ask("chat")
    second.cloud.changed()
    await pass(4)
    expect(second.rows[0].paused).toBe(true)
    s.online = true
    await pass(30)
    expect(second.rows[0].paused).toBeUndefined()
  })

  it("without the cloud's word a reload leaves them for the person, as always", async () => {
    const { page, s } = scene()
    s.working = false
    const p = page([{ ...row("a"), paused: true as const }])
    p.cloud.ask("chat")
    p.cloud.changed()
    await pass(120)
    expect(p.rows[0].paused).toBe(true)
    expect(s.sent).toEqual([])
  })

  it("one that failed there stays with those after it for the person", async () => {
    const { s, page } = scene()
    s.fails.add("a")
    const first = page([row("a"), row("b")])
    first.cloud.changed()
    await pass(1)
    first.cloud.close()
    s.working = false
    await pass(120)
    expect(s.sent).toEqual(["a"])
    const second = page(["a", "b"].map(id => ({ ...row(id), paused: true as const })))
    second.cloud.ask("chat")
    await pass(120)
    expect(second.failed).toEqual(["a"])
    expect(second.rows.every(item => item.paused)).toBe(true)
    expect(s.sent).toEqual(["a"])
  })

  it("only the first ones that need no page wait there; one deleted or on hold does not leave", async () => {
    const { s, page } = scene()
    const [a, b] = [row("a"), row("b")]
    const p = page([a, b, row("c", "Cambia el título", { documentEditTarget: { fileIds: ["file-1"], followLatest: false, attachmentIds: [] } }), row("d")])
    p.cloud.changed()
    await pass(1)
    p.drop([a])
    await pass(1)
    p.cloud.close()
    s.working = false
    await pass(120)
    expect(s.sent).toEqual(["b"])

    const other = scene()
    const q = other.page([row("a"), row("b")])
    q.cloud.changed()
    await pass(1)
    q.rows[0].paused = true
    q.cloud.changed()
    await pass(1)
    q.cloud.close()
    other.s.working = false
    await pass(120)
    expect(other.s.sent).toEqual([])
  })

  it("a change of permissions takes back what was written with the old ones", async () => {
    const { s, page } = scene()
    const p = page([row("a")])
    p.cloud.changed()
    await pass(1)
    writeComposerPermission("read", "ana")
    await pass(1)
    p.cloud.close()
    s.working = false
    await pass(120)
    expect(s.sent).toEqual([])
  })

  it("it insists until the cloud has them, at once when the page is hidden", async () => {
    const { s, page } = scene()
    s.online = false
    const p = page([row("a")])
    p.cloud.changed()
    await pass(1)
    s.online = true
    p.cloud.flush()
    await pass(1)
    p.cloud.close()
    s.working = false
    await pass(21)
    expect(s.sent).toEqual(["a"])
  })

  it("while something else works in the chat they wait, and go on when it ends", async () => {
    const { s, page } = scene()
    const [a] = [row("a")]
    const p = page([a])
    p.cloud.changed()
    await pass(1)
    expect(await p.drain(a)).toBe("busy")
    p.cloud.release(a)
    expect(p.cloud.isBusy("chat")).toBe(true)
    await pass(60)
    expect(p.free).toBe(0)
    s.working = false
    await pass(6)
    expect(p.free).toBe(1)
    expect(p.cloud.isBusy("chat")).toBe(false)
    expect(await p.drain(a)).toBe("mine")
    // A page that shows the answer itself needs no notice of its end.
    s.working = true
    p.cloud.release(a)
    p.cloud.changed()
    await pass(1)
    await p.drain(a)
    p.cloud.following(["chat"])
    expect(p.cloud.isBusy("chat")).toBe(false)
  })

  it("asking never holds back a message for long", async () => {
    const { s, page } = scene()
    const a = row("a")
    const p = page([a])
    p.cloud.changed()
    await pass(1)
    s.working = false
    s.slow = true
    const sent = p.drain(a)
    await pass(5)
    expect(await sent).toBe("mine")
  })
})

describe("which messages can leave without their page", () => {
  it("ordinary ones, with or without files", () => {
    expect(leavesOnItsOwn(row("a"))).toBe(true)
    expect(leavesOnItsOwn(row("a", "¿Qué dice esta foto?", { files: [{ id: "f1", name: "foto.png", type: "image/png" }] }))).toBe(true)
  })
  it("not commands, searches of articles, changes to a document or a picture, recordings or tools of the page", () => {
    for (const item of [
      row("a", "/research energía solar"),
      row("a", "Busca artículos científicos sobre energía solar"),
      row("a", "Cambia el título", { documentEditTarget: { fileIds: ["file-1"], followLatest: false, attachmentIds: [] } }),
      row("a", "Corrige el título de este documento", { files: [{ id: "f1", name: "tesis.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }] }),
      row("a", "Ponla en azul", { files: [{ id: "f1", name: "foto.png", type: "image/png" }], replyTarget: { fileId: "f1", intent: "edit" } }),
      row("a", "Transcribe este audio", { files: [{ id: "f1", name: "clase.mp3", type: "audio/mpeg" }] }),
      row("a", "Pásalo a Word y tradúcelo al inglés"),
      row("a", "Haz un gif de este video", { files: [{ id: "f1", name: "viaje.mp4", type: "video/mp4" }] }),
      row("a", "Hola", { choices: { foreground: "gmail" } }),
      row("a", " "),
    ]) expect(leavesOnItsOwn(item), item.msg).toBe(false)
  })
})
