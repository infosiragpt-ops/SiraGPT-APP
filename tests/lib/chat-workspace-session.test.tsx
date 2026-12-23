import React from "react"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SettingsProvider } from "@/lib/settings-context"
import { BackgroundStreamsProvider, useBackgroundStreams } from "@/lib/background-streams-context"
import { ChatProvider, useChat, useChatList, type Chat } from "@/lib/chat-context-integrated"
import { authSessionGeneration, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { getTurn } from "@/lib/pending-messages"

const auth = vi.hoisted(() => ({
  user: { id: "owner" } as { id: string } | null,
  isAuthenticated: true,
  sessionStatus: "authenticated",
}))
const api = vi.hoisted(() => ({
  getAIModels: vi.fn(async () => ({ models: [{ name: "deepseek-v4-flash", provider: "DeepSeek", type: "TEXT" }] })),
  getChats: vi.fn(async () => ({ chats: [] })),
  getChat: vi.fn(),
  generateAIStream: vi.fn(),
  stopAIStream: vi.fn(async () => ({ stopped: true })),
  isGenerateTurnInFlight: vi.fn(() => false),
}))
vi.mock("@/lib/auth-context-integrated", () => ({ useAuth: () => auth }))
vi.mock("@/lib/authenticated-fetch", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/authenticated-fetch")>(),
  authenticatedFetch: vi.fn(async () => new Response(JSON.stringify({ settings: {} }))),
}))
vi.mock("@/lib/api", () => ({ apiClient: api }))
vi.mock("@/lib/ai-service", () => ({
  aiService: { classifyIntent: vi.fn(async () => "text") },
  buildProfessionalCapabilityPrompt: vi.fn(() => ""),
  isLightweightConversationalPrompt: vi.fn(() => false),
  shouldUseExistingDocumentFileContext: vi.fn(() => false),
}))
vi.mock("@/lib/dev-log", () => ({ devLog: vi.fn() }))

const chat: Chat = {
  id: "chat-a", userId: "owner", title: "Título privado", model: "deepseek-v4-flash",
  messages: [], createdAt: "2025-01-01", updatedAt: "2025-01-01",
}
const key = "test-turn-owner"
const pending = () => getTurn(chat.id, key, chat.userId)
let ctx: ReturnType<typeof useChat>
let list: ReturnType<typeof useChatList>
let bg: ReturnType<typeof useBackgroundStreams>

function Probe() {
  ctx = useChat()
  list = useChatList()
  bg = useBackgroundStreams()
  return null
}

function Workspace() {
  return (
    <SettingsProvider>
      <BackgroundStreamsProvider>
        <ChatProvider><Probe /></ChatProvider>
      </BackgroundStreamsProvider>
    </SettingsProvider>
  )
}

async function start({ accepted = true, closeOnAbort = false } = {}) {
  const view = render(<Workspace />)
  const gate = Promise.withResolvers<void>()
  api.generateAIStream.mockImplementationOnce(async (_data, chunk, done, fail, signal, options) => {
    if (closeOnAbort) signal.addEventListener("abort", () => void done(), { once: true })
    if (accepted) {
      options.onTurnAccepted()
      chunk("Texto incompleto")
    }
    await gate.promise
    if (signal.aborted) fail(Object.assign(new Error("aborted"), { name: "AbortError" }))
  })
  await act(async () => { ctx.setCurrentChat(chat) })
  let turn!: Promise<boolean>
  await act(async () => { turn = ctx.addMessage("Pregunta", [], chat, false, "text", { idempotencyKey: key }) })
  await act(async () => { ctx.setUploadedFiles([{ id: "local-a" }]) })
  const signal = api.generateAIStream.mock.calls[0][4] as AbortSignal
  const finish = () => act(async () => { gate.resolve(); await turn })
  const change = async (id: string | null, status: string) => {
    auth.user = id ? { id } : null
    auth.isAuthenticated = status === "authenticated" && !!auth.user
    auth.sessionStatus = status
    await act(async () => { view.rerender(<Workspace />) })
  }
  expect(bg.get(chat.id)?.partialContent).toBe(accepted ? "Texto incompleto" : "")
  expect(pending()?.terminalKind).toBe(accepted ? "turn_accepted" : "turn_dispatching")
  return { view, signal, change, finish }
}

function expectBlank() {
  expect(ctx.currentChat).toBeNull()
  expect(list.getCurrentChatSnapshot()).toBeNull()
  expect(list.currentChatId).toBeNull()
  expect(list.currentChatTitle).toBeNull()
  expect(ctx.uploadedFiles).toEqual([])
  expect(ctx.activeStreamingChatIds).toEqual([])
  expect(bg.get(chat.id)).toBeUndefined()
  expect(bg.activeCount).toBe(0)
}

describe("private chat workspace with the real settings and streams boundaries", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    localStorage.clear()
    auth.user = { id: "owner" }
    auth.isAuthenticated = true
    auth.sessionStatus = "authenticated"
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it.each(["another", "unknown", "same", "transient"] as const)(
    "detaches the previous session but retains its durable receipt (%s)", async mode => {
      const { change, signal, finish } = await start()
      const formerSnapshot = list.getCurrentChatSnapshot
      if (mode !== "transient") invalidateAuthSession()
      if (mode === "another") await change("peer", "authenticated")
      if (mode === "unknown") await change(null, "loading")
      if (mode === "same") await change("owner", "authenticated")
      if (mode === "transient") await change("owner", "loading")
      expectBlank()
      expect(formerSnapshot()).toBeNull()
      expect(signal.aborted).toBe(true)
      await finish()
      expect(api.stopAIStream).not.toHaveBeenCalled()
      expect(pending()).toMatchObject({ retryPolicy: "manual", terminalKind: "turn_accepted" })
      expect(pending()?.inFlightUntil).toBeUndefined()
      expect(getTurn(chat.id, key, "peer")).toBeUndefined()
      await change("owner", "authenticated")
      expectBlank()
      expect(api.generateAIStream).toHaveBeenCalledOnce()
    },
  )

  it.each([true, false])("a synchronous socket close on unmount retains the pending turn (accepted=%s)", async accepted => {
    const { view, signal, finish } = await start({ accepted, closeOnAbort: true })
    view.unmount()
    expect(signal.aborted).toBe(true)
    await finish()
    expect(api.stopAIStream).not.toHaveBeenCalled()
    expect(api.generateAIStream).toHaveBeenCalledOnce()
    expect(pending()).toMatchObject({ retryPolicy: "manual", terminalKind: accepted ? "turn_accepted" : "turn_dispatching" })
  })

  it("does not revive an explicit Stop when the account changes before the transport settles", async () => {
    const { change, finish } = await start()
    await act(async () => { ctx.stopStreaming() })
    invalidateAuthSession()
    await change("peer", "authenticated")
    await finish()
    expectBlank()
    expect(api.stopAIStream).toHaveBeenCalledOnce()
    expect(pending()).toBeUndefined()
  })

  it("preserves an active turn across normal profile refresh and navigation until explicit Stop", async () => {
    const { change, signal, finish } = await start()
    const generation = authSessionGeneration()
    localStorage.setItem("auth-token", "synthetic-test-rotation")
    await act(async () => {
      window.dispatchEvent(new Event("focus"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await change("owner", "authenticated")
    expect(authSessionGeneration()).toBe(generation)
    expect(bg.activeCount).toBe(1)
    expect(ctx.activeStreamingChatIds).toEqual([chat.id])
    expect(list.getCurrentChatSnapshot()?.title).toBe(chat.title)
    expect(ctx.uploadedFiles).toEqual([{ id: "local-a" }])
    await act(async () => { ctx.setCurrentChat({ ...chat, id: "chat-b" }) })
    expect(bg.get(chat.id)?.partialContent).toBe("Texto incompleto")
    expect(signal.aborted).toBe(false)
    expect(api.stopAIStream).not.toHaveBeenCalled()
    await act(async () => { ctx.setCurrentChat(chat); await vi.advanceTimersByTimeAsync(10) })
    await act(async () => { ctx.stopStreaming() })
    await finish()
    expect(signal.aborted).toBe(true)
    expect(api.stopAIStream).toHaveBeenCalledOnce()
    expect(api.generateAIStream).toHaveBeenCalledOnce()
    expect(pending()).toBeUndefined()
  })
})
