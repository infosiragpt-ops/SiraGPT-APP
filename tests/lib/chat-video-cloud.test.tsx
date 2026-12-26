import React from "react"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SettingsProvider } from "@/lib/settings-context"
import { BackgroundStreamsProvider } from "@/lib/background-streams-context"
import { ChatProvider, useChat, type Chat } from "@/lib/chat-context-integrated"
import { runningVideos, withVideoEnd } from "@/lib/chat/running-videos"

// A video is made in the server: the page only shows how it goes. The real
// chat state runs here; the server is a fixture.
const api = vi.hoisted(() => ({
  getAIModels: vi.fn(async () => ({ models: [{ name: "veo-fast", provider: "FAL", type: "VIDEO" }] })),
  getChats: vi.fn(async () => ({ chats: [] })),
  getChat: vi.fn(),
  getVideoStatus: vi.fn(),
  generateVideo: vi.fn(),
  cancelVideoGeneration: vi.fn(),
  isGenerateTurnInFlight: vi.fn(() => false),
}))
vi.mock("@/lib/auth-context-integrated", () => ({
  useAuth: () => ({ user: { id: "owner" }, isAuthenticated: true, sessionStatus: "authenticated" }),
}))
vi.mock("@/lib/authenticated-fetch", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/authenticated-fetch")>(),
  authenticatedFetch: vi.fn(async () => new Response(JSON.stringify({ settings: {} }))),
}))
vi.mock("@/lib/api", () => ({ apiClient: api }))
vi.mock("@/lib/dev-log", () => ({ devLog: vi.fn() }))

const line = (status = "processing", fields = {}, text = "Creando video: «un gato»") => ({
  id: "m2", chatId: "chat-a", role: "ASSISTANT", content: text, timestamp: "2026-12-24T10:00:01Z",
  files: JSON.stringify([{ type: "video", operationId: "op-1", status, filename: "gato.mp4", ...fields }]),
})
const chatWith = (...messages: any[]) => ({
  id: "chat-a", userId: "owner", title: "Gato", model: "veo-fast", createdAt: "2026-12-24", updatedAt: "2026-12-24",
  messages: [{ id: "m1", chatId: "chat-a", role: "USER", content: "un gato", timestamp: "2026-12-24T10:00:00Z" }, ...messages],
}) as unknown as Chat
const other = { ...chatWith(), id: "chat-b", title: "Otro", messages: [] } as Chat
const failure = (status?: number) => Object.assign(new Error("no"), { status })

let ctx: ReturnType<typeof useChat>
function Probe() {
  ctx = useChat()
  return null
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const open = (chat: Chat) => act(async () => { ctx.setCurrentChat(chat) })
const card = () => {
  const { files } = (ctx.currentChat?.messages as any[]).find(message => message.id === "m2")
  return (typeof files === "string" ? JSON.parse(files) : files)[0]
}

describe("a video goes on in the cloud", () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    for (const call of Object.values(api)) call.mockClear()
    api.getVideoStatus.mockReset().mockResolvedValue({ status: "processing" })
    api.getChat.mockReset().mockResolvedValue({ chat: chatWith(line()) })
    localStorage.clear()
    await act(async () => {
      render(
        <SettingsProvider><BackgroundStreamsProvider><ChatProvider><Probe /></ChatProvider></BackgroundStreamsProvider></SettingsProvider>,
      )
    })
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("coming back to the chat follows the video until it ends", async () => {
    await open(chatWith(line()))
    await wait(5_000)
    expect(api.getVideoStatus).toHaveBeenCalledWith("op-1", "chat-a")
    expect(card().status).toBe("processing")

    const end = { status: "completed", filename: "gato.mp4", result: { resolution: "1280x720" } }
    api.getVideoStatus.mockResolvedValue(end)
    api.getChat.mockResolvedValue({ chat: chatWith(line("completed", { resolution: "1280x720" }, "Video terminado: «un gato»")) })
    await wait(5_000)
    expect(card()).toMatchObject({ status: "completed", filename: "gato.mp4", resolution: "1280x720" })
    expect((ctx.currentChat?.messages as any[]).at(-1).content).toBe("Video terminado: «un gato»")

    const asked = api.getVideoStatus.mock.calls.length
    await wait(60_000)
    expect(api.getVideoStatus.mock.calls.length).toBe(asked)
  })

  it("a lost connection or a long render never fails the video", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await open(chatWith(line()))
    api.getVideoStatus.mockRejectedValue(failure(502))
    await wait(60_000)
    expect(card().status).toBe("processing")
    api.getVideoStatus.mockResolvedValue({ status: "processing" })
    await wait(20 * 60_000)
    expect(card().status).toBe("processing")
    api.getVideoStatus.mockResolvedValue({ status: "failed", error: "El modelo rechazó el pedido." })
    await wait(5_000)
    expect(card()).toMatchObject({ status: "failed", error: "El modelo rechazó el pedido." })
  })

  it.each([403, 404])("a video the server cannot give stops showing as under way (%s)", async status => {
    await open(chatWith(line()))
    api.getVideoStatus.mockRejectedValue(failure(status))
    await wait(60_000)
    expect(api.getVideoStatus).toHaveBeenCalledTimes(1)
    expect(card()).toMatchObject({ status: "failed", error: "Este video ya no está disponible en este chat." })
    // Coming back asks once more, and says the same.
    await open(other)
    await open(chatWith(line()))
    await wait(60_000)
    expect(api.getVideoStatus).toHaveBeenCalledTimes(2)
    expect(card().status).toBe("failed")
  })

  it("the end of a video never takes the person out of another chat", async () => {
    await open(chatWith(line()))
    await open(other)
    api.getVideoStatus.mockResolvedValue({ status: "completed", filename: "gato.mp4" })
    await wait(10_000)
    expect(ctx.currentChat?.id).toBe("chat-b")
    expect(api.getChat).not.toHaveBeenCalled()
  })

  it("the one who asked follows it once and frees the composer when it ends", async () => {
    await open(chatWith())
    api.generateVideo.mockResolvedValue({ operationId: "op-1" })
    const started = vi.fn(); const settled = vi.fn()
    await act(async () => {
      await ctx.addVideoMessage("un gato", [], undefined, { onOperationStarted: started, onGenerationSettled: settled } as any)
    })
    expect(started).toHaveBeenCalledWith("op-1")
    expect(card().status).toBe("processing")
    await wait(5_000)
    expect(api.getVideoStatus).toHaveBeenCalledTimes(1)
    api.getVideoStatus.mockResolvedValue({ status: "completed", filename: "gato.mp4" })
    await wait(5_000)
    expect(settled.mock.calls).toEqual([["completed", { status: "completed", filename: "gato.mp4" }]])
  })

  it("Stop shows at once and stays", async () => {
    await open(chatWith())
    api.generateVideo.mockResolvedValue({ operationId: "op-1" })
    const stop = new AbortController(); const settled = vi.fn()
    await act(async () => {
      await ctx.addVideoMessage("un gato", [], undefined, { signal: stop.signal, onGenerationSettled: settled } as any)
    })
    await act(async () => { stop.abort() })
    expect(card().status).toBe("cancelled")
    expect(settled).toHaveBeenCalledWith("cancelled", undefined)
    await wait(30_000)
    expect(api.getVideoStatus).not.toHaveBeenCalled()
  })

  it("Stop before the server answers frees the composer and stops the video it started", async () => {
    await open(chatWith())
    let answer!: (started: { operationId: string }) => void
    api.generateVideo.mockReturnValue(new Promise(resolve => { answer = resolve }))
    api.cancelVideoGeneration.mockResolvedValue({ success: true })
    api.getChat.mockResolvedValue({ chat: chatWith(line("cancelled", {}, "Video detenido: «un gato»")) })
    const stop = new AbortController(); const sent = vi.fn(); const started = vi.fn(); const ended = vi.fn()
    let making!: Promise<unknown>
    await act(async () => {
      making = ctx.addVideoMessage("un gato", [], undefined, { signal: stop.signal, onSent: sent, onOperationStarted: started } as any).catch(ended)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(sent).toHaveBeenCalledTimes(1)
    expect(ctx.isLoading).toBe(true)
    await act(async () => { stop.abort(); await making })
    expect(ended.mock.calls[0][0].name).toBe("AbortError")
    expect(ctx.isLoading).toBe(false)
    expect(api.cancelVideoGeneration).not.toHaveBeenCalled()

    await act(async () => { answer({ operationId: "op-1" }); await vi.advanceTimersByTimeAsync(0) })
    expect(api.cancelVideoGeneration.mock.calls).toEqual([["op-1", "chat-a"]])
    expect(card().status).toBe("cancelled")
    await wait(30_000)
    expect(started).not.toHaveBeenCalled()
    expect(api.getVideoStatus).not.toHaveBeenCalled()
  })

  it("Stop before anything is sent asks for no video", async () => {
    await open(chatWith())
    const stop = new AbortController(); const sent = vi.fn()
    stop.abort()
    await act(async () => {
      await expect(ctx.addVideoMessage("un gato", [], undefined, { signal: stop.signal, onSent: sent } as any)).rejects.toThrow("Stopped")
    })
    expect(api.generateVideo).not.toHaveBeenCalled()
    expect(sent).not.toHaveBeenCalled()
  })
})

describe("the videos of a chat", () => {
  it("finds only those under way, and the first end stays", () => {
    const messages = [line(), { id: "x", role: "ASSISTANT", files: "not json operationId" }, { id: "y", role: "USER", files: ["file-1"] }, line("completed", { operationId: "op-2" })]
    expect(runningVideos(messages)).toEqual([{ operationId: "op-1", messageId: "m2" }])
    expect(runningVideos(undefined)).toEqual([])

    const stopped = withVideoEnd(messages[0], "op-1", { status: "cancelled", error: "Detenido" })
    expect(JSON.parse(stopped.files as string)[0]).toMatchObject({ status: "cancelled", error: "Detenido" })
    expect(withVideoEnd(stopped, "op-1", { status: "completed", filename: "tarde.mp4" })).toBe(stopped)
    expect(withVideoEnd(messages[1], "op-1", { status: "completed" })).toBe(messages[1])
  })

  it("one asked for as a GIF ends as a picture, also after the server restarted", () => {
    const picture = { type: "image", url: "/uploads/images/generated-1.gif", fileId: "gif-1", mimeType: "image/gif", name: "animacion.gif", width: 270, height: 480 }
    const ends = [{ status: "completed", filename: "gato.mp4", result: { picture } }, { status: "completed", operationId: "op-1", ...picture }]
    for (const end of ends) {
      const shown = withVideoEnd(line() as any, "op-1", end)
      expect(shown.content).toBe(picture.url)
      expect(JSON.parse(shown.files)[0]).toMatchObject({ ...picture, status: "completed", operationId: "op-1" })
      expect(runningVideos([shown])).toEqual([])
    }
  })
})
