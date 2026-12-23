import { act, cleanup, renderHook } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearComposerSessions, writeComposerPermission } from "@/lib/chat/composer-session"
import { useDocumentEditorChat } from "@/lib/use-document-editor-chat"
import { resolveDocumentSandboxAdmission } from "@/lib/document-sandbox-routing"

// Transport regression only: proves target/model pinning, not real Office editing.
const api = vi.hoisted(() => ({ createChat: vi.fn(), followDocumentEdit: vi.fn(), editDocumentStream: vi.fn(), stopAIStream: vi.fn() }))
vi.mock("@/lib/api", () => ({ apiClient: api }))
type Chat = NonNullable<Parameters<typeof useDocumentEditorChat>[0]["currentChat"]>
function harness() {
  return renderHook(({ owner }) => {
    const [currentChat, setCurrentChat] = useState<Chat | null>({
      id: "chat-1", title: "Documentos", userId: "user-1", model: "chosen", messages: [],
      createdAt: "2026-09-26T00:00:00Z", updatedAt: "2026-09-26T00:00:00Z",
    })
    const [spies] = useState(() => ({ selectChat: vi.fn(), markBusy: vi.fn(), markIdle: vi.fn(), notify: vi.fn() }))
    const editor = useDocumentEditorChat({ currentChat, setCurrentChat, userId: owner, selectedModel: "chosen",
      selectProvider: "picked-provider", ...spies })
    return { ...editor, currentChat, setCurrentChat, spies }
  }, { initialProps: { owner: "user-1" } })
}

describe("document editor selected target", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.editDocumentStream.mockImplementation(async (_request, emit) => {
      emit({ type: "start", streamId: "stream-1" })
      emit({ type: "done", ok: true, content: "Edición terminada", files: [], assistantMessageId: "result-1", chatId: "chat-1" })
    })
  })
  afterEach(() => { cleanup(); clearComposerSessions() })

  it("saves the queued edit stream before its only dispatch and accepts only a confirmed delivery", async () => {
    const view = harness()
    const save = vi.fn(async () => true)
    api.editDocumentStream.mockImplementationOnce(async (request, emit) => {
      expect(save).toHaveBeenCalledExactlyOnceWith({ kind: "document-edit", chatId: request.chatId, streamId: request.streamId })
      expect(request).not.toHaveProperty("onLaunchReceipt")
      emit({ type: "done", chatId: request.chatId, ok: true, assistantMessageId: "answer",
        content: "Copia entregada", files: [{ url: "/api/agent/artifact/1234abcd" }] })
    })
    await act(async () => {
      expect(await view.result.current.start("Ajusta el título", [{ id: "file" }], "key-1", undefined,
        undefined, "attached", save)).toBe(true)
    })
    expect(api.editDocumentStream).toHaveBeenCalledOnce()
    expect(api.editDocumentStream.mock.calls[0][3]).toEqual({ fromComposerQueue: true })
  })

  it.each(["write", "changed", "cancelled", "chat"] as const)("does not dispatch a queued edit after %s during receipt storage", async reason => {
    const view = harness()
    const controller = new AbortController()
    const save = vi.fn(async () => {
      if (reason === "changed") writeComposerPermission("read", "user-1")
      if (reason === "cancelled") controller.abort()
      if (reason === "chat") act(() => view.result.current.setCurrentChat(null))
      return reason !== "write"
    })
    const run = view.result.current.start("Ajusta el título", [{ id: "file" }], "key-1", controller.signal,
      undefined, "attached", save)
    expect(await run.catch(() => false)).toBe(false)
    expect(save).toHaveBeenCalledOnce()
    expect(api.editDocumentStream).not.toHaveBeenCalled()
    expect(view.result.current.spies.markBusy).not.toHaveBeenCalled()
    expect(view.result.current.currentChat?.messages || []).toEqual([])
  })

  it.each(["dropped", "cancelled", "partial", "unsaved"] as const)("leaves a queued %s edit paused for review", async reason => {
    const view = harness()
    const save = vi.fn(async () => true)
    api.editDocumentStream.mockImplementationOnce(async (request, emit) => {
      if (reason === "dropped") throw Object.assign(new Error("Pendiente"), { code: "DOCUMENT_EDIT_UNCONFIRMED" })
      emit({ type: "done", chatId: request.chatId, ok: false, code: reason === "cancelled" ? "CANCELLED" : "FAILED",
        content: "Edición sin confirmar", files: reason === "partial" ? [{ url: "/api/agent/artifact/1234abcd" }] : [],
        assistantMessageId: reason === "unsaved" ? null : "reply" })
    })
    await act(async () => {
      expect(await view.result.current.start("Ajusta el título", [{ id: "file" }], "key-1", undefined,
        undefined, "attached", save)).toBe(false)
    })
    expect(api.editDocumentStream).toHaveBeenCalledOnce()
  })

  it.each(["protected", "read"] as const)("refuses %s before creating a chat or starting a direct edit", async permission => {
    const view = harness()
    act(() => view.result.current.setCurrentChat(null))
    writeComposerPermission(permission, "user-1")
    await act(async () => {
      await expect(view.result.current.start("Ajusta el título", [{ id: "file", name: "a.docx" }], "test"))
        .rejects.toThrow(/permisos/)
    })
    expect(api.createChat).not.toHaveBeenCalled()
    expect(api.editDocumentStream).not.toHaveBeenCalled()
    expect(view.result.current.spies.markBusy).not.toHaveBeenCalled()
  })

  it("rechecks the owner permission after asynchronous chat creation", async () => {
    const view = harness()
    act(() => view.result.current.setCurrentChat(null))
    api.createChat.mockImplementationOnce(async () => {
      writeComposerPermission("read", "user-1")
      return { chat: { id: "chat-2" } }
    })
    await act(async () => {
      await expect(view.result.current.start("Ajusta el título", [{ id: "file", name: "a.docx" }], "test"))
        .rejects.toThrow(/permisos/)
    })
    expect(api.createChat).toHaveBeenCalledOnce()
    expect(api.editDocumentStream).not.toHaveBeenCalled()
    expect(view.result.current.spies.selectChat).not.toHaveBeenCalled()
  })

  it("only stops the pending document edit in its own chat", async () => {
    const view = harness()
    api.stopAIStream.mockResolvedValueOnce({ stopped: true })
    api.editDocumentStream.mockImplementationOnce((_request, _emit, signal: AbortSignal) =>
      new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })))
    await act(async () => {
      const run = view.result.current.start("Ajusta el título", [{ id: "file", name: "a.docx" }], "prueba")
      expect(view.result.current.stop("other")).toBe(false)
      expect(api.stopAIStream).not.toHaveBeenCalled()
      expect(view.result.current.stop("chat-1")).toBe(true)
      await run
    })
    expect(api.stopAIStream).toHaveBeenCalledExactlyOnceWith(api.editDocumentStream.mock.calls[0][0].streamId, "chat-1", "document")
  })

  it("forwards only the requesting account's active choice", async () => {
    const view = harness()
    writeComposerPermission("read", "other")
    writeComposerPermission("workspace", "user-1")
    await act(async () => { await view.result.current.start("Editar", [{ id: "file", name: "a.docx" }], "test") })
    expect(api.editDocumentStream.mock.calls[0][0].permission).toBe("workspace")
  })

  it("sends the opened artifact version instead of the last document of a mixed conversation", async () => {
    const view = harness()
    const decision = resolveDocumentSandboxAdmission("cambia el título", {
      previewAttachments: [{ filename: "Presentación.pptx", artifactId: "ABCDEF123456", sourceFileId: "original-upload" }],
      historyAttachments: [{ id: "newer-upload", name: "Tabla.xlsx" }],
    })
    await act(async () => { await view.result.current.start("cambia el título", decision.attachments, "turn-1") })
    expect(api.editDocumentStream).toHaveBeenCalledOnce()
    expect(api.editDocumentStream.mock.calls[0][0]).toMatchObject({ fileIds: ["artifact:abcdef123456"], model: "chosen", provider: "picked-provider" })
  })

  it("sends all newly attached documents ahead of an opened artifact", async () => {
    const view = harness()
    const decision = resolveDocumentSandboxAdmission("corrige el título en ambos documentos", {
      attachments: [{ id: "new-word", name: "Informe.docx" }, { id: "new-excel", name: "Tabla.xlsx" }],
      previewAttachments: [{ filename: "Anterior.pptx", artifactId: "abcdef123456" }],
    })
    await act(async () => { await view.result.current.start("corrige el título en ambos documentos", decision.attachments, "turn-2") })
    expect(api.editDocumentStream.mock.calls[0][0].fileIds).toEqual(["new-word", "new-excel"])
  })

  it("retains server latest-version lookup for a follow-up with no active preview", async () => {
    const view = harness()
    const decision = resolveDocumentSandboxAdmission("cambia el título", { historyAttachments: [{ id: "old-upload", name: "Informe.docx" }] })
    await act(async () => { await view.result.current.start("cambia el título", decision.attachments, "turn-3") })
    expect(api.editDocumentStream.mock.calls[0][0].fileIds).toEqual([])
  })

  it("rejects an unresolved selected source before dispatch instead of editing the latest document", async () => {
    const view = harness()
    await act(async () => {
      await expect(view.result.current.start("cambia el título", [{ name: "Informe.docx", url: "https://example.com/informe.docx" }], "turn-4"))
        .rejects.toMatchObject({ code: "E_PARAMS" })
    })
    expect(api.editDocumentStream).not.toHaveBeenCalled()
    expect(api.createChat).not.toHaveBeenCalled()
  })
  it("keeps the rejected request and attachment visible and returns the error for draft recovery", async () => {
    const error = Object.assign(new Error("Alcanzaste el límite de tu plan. Revisa tu consumo."), { code: "E_QUOTA", status: 429, retryable: false })
    api.editDocumentStream.mockRejectedValue(error)
    const view = harness()
    const spies = view.result.current.spies
    await act(async () => {
      await expect(view.result.current.start("corrige mi documento", [{ id: "doc-1", name: "Informe.docx" }], "turn-quota"))
        .rejects.toBe(error)
    })
    expect(view.result.current.currentChat?.messages).toHaveLength(2)
    const [user, assistant] = view.result.current.currentChat!.messages
    expect(user).toMatchObject({ role: "USER", content: "corrige mi documento", files: [expect.objectContaining({ name: "Informe.docx" })] })
    expect(assistant).toMatchObject({ role: "ASSISTANT", content: error.message })
    expect(assistant.activityLog?.every((step) => step.status !== "active")).toBe(true)
    expect(spies.selectChat).not.toHaveBeenCalled()
    expect(api.editDocumentStream).toHaveBeenCalledOnce()
    expect(view.result.current.spies.notify).not.toHaveBeenCalled()
  })

  it("keeps a terminal answer when the server did not persist its message", async () => {
    api.editDocumentStream.mockImplementation(async (_request, emit) => {
      emit({ type: "start" })
      emit({ type: "done", chatId: "chat-1", ok: false, content: "No se pudo guardar la edición.", assistantMessageId: null })
    })
    const view = harness()
    const spies = view.result.current.spies
    await act(async () => { await view.result.current.start("corrige el título", [], "turn-unsaved") })
    expect(spies.selectChat).not.toHaveBeenCalled()
    expect(view.result.current.currentChat!.messages[1].content).toBe("No se pudo guardar la edición.")
  })

  it("reconciles a persisted final answer with server history", async () => {
    const view = harness()
    const spies = view.result.current.spies
    await act(async () => { await view.result.current.start("corrige el título", [], "turn-saved") })
    expect(spies.selectChat).toHaveBeenCalledExactlyOnceWith("chat-1")
  })

  it("keeps a distinct turn when an immediate retry has the same text", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1000)
    api.editDocumentStream.mockRejectedValue(new Error("Alcanzaste el límite de tu plan."))
    const view = harness()
    try {
      for (const id of ["attempt-1", "attempt-2"]) {
        await act(async () => { await view.result.current.start("corrige", [{ id, name: id + ".docx" }], id).catch(() => {}) })
      }
      const messages = view.result.current.currentChat!.messages
      expect(messages).toHaveLength(4)
      expect(new Set(messages.map((message) => message.id)).size).toBe(4)
    } finally { vi.restoreAllMocks() }
  })

})

describe("existing direct edit in this conversation", () => {
  const edit = {
    chatId: "chat-1", userMessageId: "deu" + "a".repeat(64), assistantMessageId: "dea" + "a".repeat(64),
    idempotencyKey: "my-edit", streamId: "stream-1", type: "active", stopping: false, budgetMs: 60000,
    startedAt: 1000, elapsedMs: 4000, trace: { activityTrace: [
      { at: 200, tool: "doc_read", callId: "x", step: "tool_call", label: "Abriendo el documento" },
      { at: 500, tool: "doc_read", callId: "x", step: "tool_result", label: "Abierto", ok: true },
      { at: 2500, tool: "locate", callId: "y", step: "tool_call", label: "Buscando la frase" },
    ] },
  }
  const original = { id: edit.userMessageId, role: "USER" as const, content: "Cambia la segunda mención",
    timestamp: "2026-01-01T00:00:00Z", chatId: edit.chatId }
  const reply = { ...edit, type: "done", content: "Revisión disponible", ok: true,
    files: [{ name: "Informe.docx", artifactId: "12345678" }] }
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => { cleanup(); clearComposerSessions() })

  async function open() {
    const view = harness()
    let finish!: (result?: typeof reply) => void
    let signal!: AbortSignal
    api.followDocumentEdit.mockImplementationOnce((_pointer, onEvent, cancel) => {
      signal = cancel
      return new Promise<void>(resolve => {
        finish = (result = reply) => { onEvent(result); resolve() }
      })
    })
    act(() => view.result.current.setCurrentChat(c => ({ ...c!, messages: [original] })))
    let running!: Promise<boolean>
    act(() => { running = view.result.current.follow(edit.chatId, edit) })
    return { view, running, finish, signal, spies: view.result.current.spies }
  }

  it("resumes the exact question and its unfinished timeline without a new send", async () => {
    const { view, running, finish, spies } = await open()
    const active = view.result.current.currentChat!.messages
    expect(active.map(m => m.id)).toEqual([edit.userMessageId, edit.assistantMessageId])
    expect(active[1].activityLog?.map(step => [step.label, step.status])).toEqual([
      ["Abriendo el documento", "done"], ["Buscando la frase", "active"],
    ])
    expect(spies.markBusy).toHaveBeenCalledOnce()
    expect(await view.result.current.follow(edit.chatId, edit)).toBe(false)
    expect(await view.result.current.follow("other", edit)).toBe(false)
    await act(async () => { finish(); await running })
    const result = view.result.current.currentChat!.messages
    expect(result).toHaveLength(2)
    expect(result[0]).toBe(original)
    expect(result[1]).toMatchObject({ id: edit.assistantMessageId, files: reply.files, content: reply.content })
    expect(result[1].activityLog?.some(step => step.status === "active")).toBe(false)
    expect(api.editDocumentStream).not.toHaveBeenCalled()
    expect(api.followDocumentEdit).toHaveBeenCalledOnce()
    expect(spies.selectChat).toHaveBeenCalledExactlyOnceWith(edit.chatId)
    expect(spies.markIdle).toHaveBeenCalledOnce()
    expect(await view.result.current.follow(edit.chatId, edit)).toBe(false)
  })


  it("keeps the stream when the stop request lost a race to a confirmed copy", async () => {
    api.stopAIStream.mockResolvedValueOnce({ stopped: false })
    const { view, running, finish, signal, spies } = await open()
    await act(async () => {
      expect(view.result.current.stop("chat-2")).toBe(false)
      expect(view.result.current.stop(edit.chatId)).toBe(true)
      expect(view.result.current.stop(edit.chatId)).toBe(true)
    })
    expect(api.stopAIStream).toHaveBeenCalledExactlyOnceWith(edit.streamId, edit.chatId, "document")
    expect(signal.aborted).toBe(false)
    expect(spies.markIdle).not.toHaveBeenCalled()
    expect(spies.notify).toHaveBeenCalledOnce()
    await act(async () => { finish(); await running })
    expect(view.result.current.currentChat!.messages[1]).toMatchObject({ files: reply.files, content: reply.content })
  })

  it("never delivers or navigates to a background conversation after a switch", async () => {
    const { view, running, finish, signal, spies } = await open()
    act(() => view.result.current.setCurrentChat(c => ({ ...c!, id: "chat-2", messages: [] })))
    await act(async () => { finish(); await running })
    expect(view.result.current.currentChat?.messages).toEqual([])
    expect(spies.selectChat).not.toHaveBeenCalled()
    expect(api.stopAIStream).not.toHaveBeenCalled()
    expect(signal.aborted).toBe(false)
    expect(spies.markIdle).toHaveBeenCalledOnce()
  })

  it("detaches only the reader when the owner changes and drops late packets", async () => {
    const { view, running, finish, signal, spies } = await open()
    const state = view.result.current.currentChat
    view.rerender({ owner: "user-2" })
    expect(signal.aborted).toBe(true)
    await act(async () => { finish(); await running })
    expect(view.result.current.currentChat).toBe(state)
    expect(api.stopAIStream).not.toHaveBeenCalled()
    expect(spies.selectChat).not.toHaveBeenCalled()
    expect(spies.markIdle).toHaveBeenCalledOnce()
  })

  it("adopts a saved pair even if history refresh beat the first stage", async () => {
    const view = harness()
    let finish!: () => void
    api.editDocumentStream.mockImplementationOnce((_request, emit) => new Promise<void>(resolve => {
      finish = () => {
        emit({ type: "start", streamId: edit.streamId, userMessageId: edit.userMessageId })
        emit(reply)
        resolve()
      }
    }))
    let run!: Promise<boolean>
    act(() => { run = view.result.current.start(original.content, [], edit.idempotencyKey) })
    const optimistic = view.result.current.currentChat!.messages
    const server = { ...original, id: edit.assistantMessageId, content: reply.content, role: "ASSISTANT" as const }
    act(() => view.result.current.setCurrentChat(c => ({ ...c!, messages: [original, server, ...optimistic] })))
    await act(async () => { finish(); await run })
    expect(view.result.current.currentChat!.messages.map(m => m.id)).toEqual([original.id, server.id])
  })
})
