import { beforeEach, describe, expect, it, vi } from "vitest"
import { createPersistedComposerQueueItem } from "@/lib/chat/composer-queue"
import { checkQueueDelivery, installQueueDelivery } from "@/lib/chat/queue-confirmation"
import type { Chat, Message } from "@/lib/chat-context-integrated"

const { getChat, checkQueuedLaunch, current } = vi.hoisted(() => ({
  getChat: vi.fn(), checkQueuedLaunch: vi.fn(), current: vi.fn(),
}))
vi.mock("@/lib/api", () => ({ apiClient: { getChat } }))
vi.mock("@/lib/chat/check-queued-launch", () => ({ checkQueuedLaunch }))
vi.mock("@/lib/authenticated-fetch", () => ({ captureAuthSession: () => ({}), isAuthSessionCurrent: current }))

const chatId = "chat-a"
const ownerId = "user-a"
const idempotencyKey = "turn-1"
const when = "2026-10-03T18:24:00.000Z"
const item = {
  ...createPersistedComposerQueueItem({ id: "entry", ownerId, chatId, idempotencyKey, msg: "Analiza la tabla", files: [] }),
  paused: true as const, dispatching: true as const,
}
const message = (id: string, role: Message["role"], key: string, content: string): Message =>
  ({ id, role, chatId, content, timestamp: when, metadata: { idempotencyKey: key } })
const first = message("a0", "ASSISTANT", "before", "Listo.")
const question = message("q1", "USER", idempotencyKey, item.msg)
const answer = { ...message("a1", "ASSISTANT", idempotencyKey, "Terminado."), metadata: JSON.stringify({ idempotencyKey }) }
const later = message("q2", "USER", "later", item.msg)
const laterAnswer = message("a2", "ASSISTANT", "later", "Otra respuesta.")
const chat = (messages: Message[]): Chat => ({
  id: chatId, userId: ownerId, title: "Proyecto", model: "fixture", createdAt: when, updatedAt: when, messages,
})
const history = chat([first, question, answer, later, laterAnswer])
const verified = { history, q: 1, a: 2 }

beforeEach(() => {
  vi.resetAllMocks()
  current.mockReturnValue(true)
  getChat.mockResolvedValue({ chat: history })
})

describe("read-only queue reconciliation", () => {
  it("uses one uncached read for the reviewed row and keeps repeated prompts distinct", async () => {
    const { signal } = new AbortController()
    expect(await checkQueueDelivery(item, signal)).toEqual(verified)
    expect(getChat).toHaveBeenCalledExactlyOnceWith(chatId, { readOnly: true, cache: "no-store", signal })
    expect(checkQueuedLaunch).not.toHaveBeenCalled()
  })

  it.each([{ chatId: "temp-chat-a" }, { chatId: null }, { launch: null }, { paused: undefined },
    { dispatching: undefined }, { ownerId: "" }, { idempotencyKey: "" }, { msg: " " }])(
    "cannot consult an ineligible pending row %j", async patch => {
      expect(await checkQueueDelivery({ ...item, ...patch }, new AbortController().signal)).toBeUndefined()
      expect(getChat).not.toHaveBeenCalled()
      expect(checkQueuedLaunch).not.toHaveBeenCalled()
    })

  it.each(["abort", "change-owner"])("discards an expired check (%s)", async change => {
    const controller = new AbortController()
    const pending = Promise.withResolvers<{chat: Chat}>()
    getChat.mockReturnValue(pending.promise)
    const result = checkQueueDelivery(item, controller.signal)
    if (change === "abort") controller.abort()
    else current.mockReturnValue(false)
    pending.resolve({ chat: history })
    expect(await result).toBeUndefined()
  })

  it("never looks for a plain answer when the specialized receipt does not match", async () => {
    const launch = { kind: "document-edit" as const, streamId: "de-1", chatId }
    const { signal } = new AbortController()
    expect(await checkQueueDelivery({ ...item, launch }, signal)).toBeUndefined()
    expect(checkQueuedLaunch).toHaveBeenCalledExactlyOnceWith({
      owner: ownerId, chatId, key: idempotencyKey, prompt: item.msg, launch, signal,
    })
    expect(getChat).not.toHaveBeenCalled()
  })
})

describe("install a delivery without replacing the conversation", () => {
  it("inserts once, preserving the local title, later prompts and their local annotations", () => {
    const annotated = { ...laterAnswer, reasoning: "private local note" }
    const source = { ...chat([first, later, annotated]), title: "Nombre corregido" }
    const next = installQueueDelivery(source, item, verified)!
    expect(next.title).toEqual(source.title)
    expect(source.messages).toEqual([first, later, annotated])
    expect(next.messages).toEqual([first, question, answer, later, annotated])
    expect(next.messages.at(-1)).toBe(annotated)
    expect(installQueueDelivery(next, item, verified)).toEqual(next)
  })

  it("updates only the failed placeholder pair and keeps its attachment preview", () => {
    const files = [{ id: "file-1" }]
    const source = chat([first, { ...question, id: "tmp-q", files }, { ...answer, id: "tmp-a", error: "offline" }, later])
    expect(installQueueDelivery(source, item, verified)?.messages).toEqual([first, { ...question, files }, answer, later])
  })

  it("connects a real task by its taskId even when the original prompt was repeated", () => {
    const qTask = { ...question, metadata: { taskId: "task-88", source: "agent-task-user" } }
    const aTask = { ...answer, metadata: { taskId: "task-88", source: "agent-task" } }
    const source = chat([first, { ...qTask, id: "ui-q" }, { ...aTask, id: "ui-a", content: "pendiente" }, later])
    const result = installQueueDelivery(source, item, { ...verified, history: chat([first, qTask, aTask]) })
    expect(result?.messages).toEqual([first, qTask, aTask, later])
  })

  it.each([
    ["foreign owner", { ...history, userId: "another" }],
    ["different chat", { ...history, id: "different" }],
    ["unrelated", chat([{ ...later, id: "unrelated" }])],
    ["half", chat([first, question])],
    ["changed", chat([first, { ...question, content: "Otro" }, answer])],
    ["collision", chat([first, { ...later, id: question.id }, answer])],
    ["duplicate", chat([first, question, answer, answer])],
    ["not adjacent", chat([first, question, later, answer])],
  ] as const)("leaves a locally changed conversation intact (%s)", (_, source) => {
    expect(installQueueDelivery(source, item, verified)).toBeUndefined()
  })
})
