import * as React from "react"
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ActivityRail } from "@/components/activity-rail"
import { appendActivity, extractActivityTraceMeta, hydrateLiveActivityTrace } from "@/lib/chat/activity-log"
import { createPersistedComposerQueueItem, readPersistedComposerQueue, writePersistedComposerQueue } from "@/lib/chat/composer-queue"
import { clearDocumentEditDurations, recordDocumentEditDuration } from "@/lib/document-editor-timing"
import { useDocumentEditorChat } from "@/lib/use-document-editor-chat"
import { isSameLogicalWordDocument, resolveUpdatedWordPreviewTarget } from "@/lib/word-preview-transition"
import { DocumentPreview } from "@/components/document-preview"

const downloadUrlAsFileMock = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("@/lib/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils")>()
  return { ...actual, downloadUrlAsFile: downloadUrlAsFileMock }
})

vi.mock("docx-preview", () => ({
  renderAsync: vi.fn(async (_buf: ArrayBuffer, root: HTMLElement) => {
    const sec = document.createElement("section")
    sec.className = "docx-preview-doc"
    sec.textContent = "Contenido Word ficticio renderizado"
    root.appendChild(sec)
  }),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    key === "thoughtFor" ? `Pensó durante ${values?.duration}` : key === "thought" ? "Pensamiento" : key,
}))

const api = vi.hoisted(() => ({
  createChat: vi.fn(),
  editDocumentStream: vi.fn(),
  stopAIStream: vi.fn(async () => ({ message: "Stop signal sent." })),
  getChatPendingStream: vi.fn(async (_chatId: string, _signal?: AbortSignal) => ({ ok: true, pending: null, documentEdit: null, activeTasks: [], latestTask: null })),
  getMediaArtifactBlob: vi.fn(async () => new Blob(["x"], { type: "image/jpeg" })),
}))

vi.mock("@/lib/api", () => ({ apiClient: api }))

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  clearDocumentEditDurations()
  api.getChatPendingStream.mockResolvedValue({ ok: true, pending: null, documentEdit: null, activeTasks: [], latestTask: null })
  api.stopAIStream.mockResolvedValue({ message: "Stop signal sent." })
})

afterEach(() => {
  cleanup()
})

describe("ActivityRail · real steps, elapsed time, expandable history, and grounded ETA", () => {
  it("shows live elapsed time, per-step measured durations, expandable history, and omits ungrounded ETA", () => {
    const startedAt = Date.now() - 12_000
    let steps = appendActivity([], {
      type: "stage", step: "tool_call", callId: "h1", tool: "open_docx", kind: "document",
      label: "Leyendo la estructura del documento", startedAt,
    }, startedAt)
    steps = appendActivity(steps, {
      type: "stage", step: "tool_result", callId: "h1", tool: "open_docx", kind: "document",
      label: "Leyendo la estructura del documento", ok: true, durationMs: 650,
    }, startedAt + 650)
    steps = appendActivity(steps, {
      type: "stage", step: "tool_call", callId: "h2", tool: "verify_scope", kind: "check",
      label: "Comprobando ubicación, contenido y formato",
    }, startedAt + 700)

    const { container } = render(
      <ActivityRail
        steps={steps}
        live
        startedAt={startedAt}
        samplesMs={[18_000, 22_000]} // Only 2 samples → MUST NOT fabricate an ETA
        omittedCount={2}
      />,
    )

    expect(screen.getByTestId("activity-rail-live-header")).toBeTruthy()
    expect(screen.getByTestId("activity-rail-elapsed").textContent).toMatch(/12 s|13 s/)
    expect(screen.queryByTestId("activity-rail-estimate")).toBeNull()
    expect(screen.getByTestId("activity-rail-omitted").textContent).toContain("2 pasos previos omitidos")
    expect(container.querySelector("[data-step-duration='1']")?.textContent).toBe("650 ms")

    // Expandable/collapsible while running
    expect(container.querySelectorAll("[data-trace-row]")).toHaveLength(2)
    fireEvent.click(screen.getByTestId("activity-rail-live-header"))
    expect(container.querySelectorAll("[data-trace-row]")).toHaveLength(0)
    fireEvent.click(screen.getByTestId("activity-rail-live-header"))
    expect(container.querySelectorAll("[data-trace-row]")).toHaveLength(2)
  })

  it("shows a grounded remaining-time window only when >= 3 empirical samples exist, and hides it when stopping", () => {
    const startedAt = Date.now() - 5_000
    const steps = appendActivity([], {
      type: "stage", step: "tool_call", callId: "m1", tool: "request_edit", kind: "edit",
      label: "Consultando al modelo elegido",
    }, startedAt)

    const { rerender } = render(
      <ActivityRail
        steps={steps}
        live
        startedAt={startedAt}
        samplesMs={[15_000, 20_000, 25_000, 30_000]}
      />,
    )
    expect(screen.getByTestId("activity-rail-estimate").textContent).toContain("4 ediciones previas")

    rerender(
      <ActivityRail
        steps={steps}
        live
        startedAt={startedAt}
        stopping
        samplesMs={[15_000, 20_000, 25_000, 30_000]}
      />,
    )
    expect(screen.getByTestId("activity-rail-live-header").textContent).toContain("Deteniendo edición")
    expect(screen.queryByTestId("activity-rail-estimate")).toBeNull()
  })

  it("replays live vs settled backend activityTrace without fabricating or leaking data", () => {
    const rawMeta = {
      activityTrace: [
        { type: "stage", step: "tool_call", callId: "abcd1234", tool: "open_docx", kind: "document", label: "Leyendo la estructura del documento", at: 10 },
        { type: "stage", step: "tool_result", callId: "abcd1234", tool: "open_docx", kind: "document", label: "Leyendo la estructura del documento", ok: true, at: 510 },
        { type: "stage", step: "tool_call", callId: "efgh5678", tool: "verify_package", kind: "check", label: "Verificando la copia", status: "running", at: 520 },
      ],
      omitted: 3,
      durationMs: 4200,
    }
    const liveHydrated = hydrateLiveActivityTrace(rawMeta)
    expect(liveHydrated.omitted).toBe(3)
    expect(liveHydrated.steps).toHaveLength(2)
    expect(liveHydrated.steps[0].status).toBe("done")
    expect(liveHydrated.steps[1].status).toBe("active")

    const settled = extractActivityTraceMeta(rawMeta)
    expect(settled.omitted).toBe(3)
    expect(settled.durationMs).toBe(4200)
    expect(settled.steps.every((s) => s.status !== "active")).toBe(true)
  })
})

type Chat = NonNullable<Parameters<typeof useDocumentEditorChat>[0]["currentChat"]>

function createEditorHarness(userId = "user-a", chatId = "chat-word-1") {
  return renderHook(
    ({ uid, cid }) => {
      const [currentChat, setCurrentChat] = React.useState<Chat | null>({
        id: cid,
        title: "Informe ficticio",
        userId: uid,
        model: "chosen-model",
        messages: [],
        createdAt: "2026-12-18T00:00:00Z",
        updatedAt: "2026-12-18T00:00:00Z",
      })
      const [spies] = React.useState(() => ({
        selectChat: vi.fn(async () => {}),
        markBusy: vi.fn(),
        markIdle: vi.fn(),
        notify: vi.fn(),
        onDocumentDelivered: vi.fn(),
        onRecoveryCompleted: vi.fn(),
      }))
      const editor = useDocumentEditorChat({
        currentChat,
        setCurrentChat,
        userId: uid,
        selectedModel: "chosen-model",
        selectProvider: "picked-provider",
        recoveryPollMs: 50,
        ...spies,
      })
      return { ...editor, currentChat, setCurrentChat, spies }
    },
    { initialProps: { uid: userId, cid: chatId } },
  )
}

describe("useDocumentEditorChat · recovery, stop scope, lineage, and concurrency", () => {
  it("cancels only the unfinished discovery read when a local edit takes over", async () => {
    const late = Promise.withResolvers<Awaited<ReturnType<typeof api.getChatPendingStream>>>()
    api.getChatPendingStream.mockReturnValueOnce(late.promise)
    const view = createEditorHarness("user-a", "chat-word-1")
    expect(view.result.current.isRecoveryChecking).toBe(true)
    expect(api.getChatPendingStream).toHaveBeenCalledTimes(1)
    const [chat, signal] = api.getChatPendingStream.mock.calls[0]
    expect(chat).toBe("chat-word-1")
    expect(signal?.aborted).toBe(false)

    api.editDocumentStream.mockImplementationOnce(async (_payload, emit, live) => {
      expect(signal?.aborted).toBe(true)
      expect(live.aborted).toBe(false)
      emit({ type: "start", streamId: "edit-1", userMessageId: "deu123", startedAt: Date.now(), budgetMs: 480_000 })
      emit({ type: "done", ok: true, chatId: chat, content: "Copia lista.", assistantMessageId: "dea123", userMessageId: "deu123",
        files: [{ type: "doc", filename: "Carta-copia.docx", format: "docx", url: "/api/agent/artifact/carta-copia" }] })
    })
    await act(async () => {
      await view.result.current.start("Corrige el título", [{ id: "doc-1", name: "Carta.docx" }], "key-1")
      late.resolve({ ok: true, pending: null, documentEdit: null, activeTasks: [], latestTask: null })
    })
    expect(view.result.current.isRecoveryChecking).toBe(false)
    expect(view.result.current.currentChat?.messages).toMatchObject([
      { id: "deu123", role: "USER" },
      { id: "dea123", role: "ASSISTANT", content: "Copia lista." },
    ])
    expect(api.editDocumentStream).toHaveBeenCalledTimes(1)
    expect(api.stopAIStream).not.toHaveBeenCalled()
    expect(view.result.current.spies.onDocumentDelivered).toHaveBeenCalledTimes(1)
    expect(view.result.current.spies.markIdle).toHaveBeenCalledTimes(1)
  })

  it("recovers an active server documentEdit from /pending-stream, supports Stop with scope=document, and reconciles on completion", async () => {
    const startedAt = Date.now() - 8_000
    let pollCount = 0
    api.getChatPendingStream.mockImplementation(async () => {
      pollCount += 1
      if (pollCount <= 2) {
        return {
          ok: true,
          pending: null,
          documentEdit: {
            userMessageId: "deu1234",
            assistantMessageId: "dea1234",
            streamId: "stream-rec-1",
            idempotencyKey: "key-rec-1",
            startedAt,
            budgetMs: 480_000,
            elapsedMs: 8_000,
            stopping: false,
            trace: {
              omitted: 1,
              activityTrace: [
                { type: "stage", step: "tool_call", callId: "op1", tool: "open_docx", kind: "document", label: "Leyendo la estructura del documento", at: 0 },
                { type: "stage", step: "tool_result", callId: "op1", tool: "open_docx", kind: "document", label: "Leyendo la estructura del documento", ok: true, at: 400 },
                { type: "stage", step: "tool_call", callId: "op2", tool: "verify_scope", kind: "check", label: "Comprobando ubicación, contenido y formato", status: "running", at: 450 },
              ],
            },
          },
          activeTasks: [],
          latestTask: null,
        }
      }
      return { ok: true, pending: null, documentEdit: null, activeTasks: [], latestTask: null }
    })

    const view = createEditorHarness()

    await waitFor(() => {
      expect(view.result.current.spies.markBusy).toHaveBeenCalledWith("chat-word-1", expect.any(AbortController))
    })

    // Recovered assistant bubble carries real backend trace without duplicating bubbles across polls.
    const assistantBubbles = view.result.current.currentChat!.messages.filter((m) => m.role === "ASSISTANT")
    expect(assistantBubbles).toHaveLength(1)
    expect(assistantBubbles[0].id).toBe("dea1234")
    expect((assistantBubbles[0] as any).activityLog).toHaveLength(2)
    expect((assistantBubbles[0] as any).documentEditMeta).toMatchObject({ startedAt, recovered: true, omitted: 1 })

    // Stop sends scope='document' even for recovered edits.
    act(() => {
      expect(view.result.current.stop("chat-word-1")).toBe(true)
    })
    expect(api.stopAIStream).toHaveBeenCalledWith("stream-rec-1", "chat-word-1", "document")

    await waitFor(() => {
      expect(view.result.current.spies.selectChat).toHaveBeenCalledWith("chat-word-1")
      expect(view.result.current.spies.onRecoveryCompleted).toHaveBeenCalledWith("chat-word-1")
      expect(view.result.current.spies.markIdle).toHaveBeenCalled()
    })
  })

  it("sends followLatest + attachmentIds, reconciles userMessageId, delivers updated Word copy, and handles 409 DOCUMENT_EDIT_BUSY", async () => {
    const deliveredFiles = [{
      type: "doc",
      format: "docx",
      filename: "Informe_Ficticio.docx",
      artifactId: "bbbbbb111111",
      url: "/api/agent/artifact/bbbbbb111111",
      downloadUrl: "/api/agent/artifact/bbbbbb111111",
      validation: { passed: true, documentEdit: { sourceFileId: "up-1", parentArtifactId: "aaaaaa111111" } },
    }]
    api.editDocumentStream.mockImplementationOnce(async (_payload, emit) => {
      emit({ type: "start", streamId: "s-1", userMessageId: "deu999", startedAt: Date.now() - 1200, budgetMs: 480_000 })
      emit({ type: "stage", step: "tool_call", callId: "t1", tool: "open_docx", kind: "document", label: "Leyendo la estructura del documento" })
      emit({ type: "stage", step: "tool_result", callId: "t1", tool: "open_docx", kind: "document", label: "Leyendo la estructura del documento", ok: true, durationMs: 320 })
      emit({ type: "done", ok: true, content: "Copia verificada.", files: deliveredFiles, assistantMessageId: "dea999", userMessageId: "deu999", chatId: "chat-word-1" })
    })

    const view = createEditorHarness("user-a", "chat-word-1")
    await act(async () => {
      await view.result.current.start(
        "Actualiza la fecha en la portada",
        [{ id: "artifact:aaaaaa111111", name: "Informe_Ficticio.docx" }],
        "idem-1",
        undefined,
        undefined,
        { followLatest: true, attachmentIds: [], userFiles: [] },
      )
    })

    expect(api.editDocumentStream).toHaveBeenCalledWith(
      expect.objectContaining({
        fileIds: ["artifact:aaaaaa111111"],
        followLatest: true,
        attachmentIds: [],
      }),
      expect.any(Function),
      expect.any(AbortSignal),
    )
    expect(view.result.current.spies.onDocumentDelivered).toHaveBeenCalledWith("chat-word-1", deliveredFiles)
    // User bubble shows server-reconciled id, zero bogus preview chips, and preserves idempotencyKey metadata.
    const userMsg = view.result.current.currentChat!.messages[0]
    expect(userMsg.id).toBe("deu999")
    expect(userMsg.files).toEqual([])
    expect(JSON.parse(String((userMsg as any).metadata))).toEqual({ idempotencyKey: "idem-1" })

    // Negative control: 409 DOCUMENT_EDIT_BUSY triggers read-only recovery instead of dropping state or fabricating success.
    const busyErr = Object.assign(new Error("Hay una edición en curso en este chat."), { code: "DOCUMENT_EDIT_BUSY", status: 409 })
    api.editDocumentStream.mockRejectedValueOnce(busyErr)
    const beforeCalls = api.getChatPendingStream.mock.calls.length
    await act(async () => {
      await expect(view.result.current.start("Otro cambio", [], "idem-2")).rejects.toBe(busyErr)
    })
    await waitFor(() => {
      expect(api.getChatPendingStream.mock.calls.length).toBeGreaterThan(beforeCalls)
    })
    // Delivered callback MUST NOT fire on error.
    expect(view.result.current.spies.onDocumentDelivered).toHaveBeenCalledTimes(1)
  })

  it("holds isRecoveryChecking synchronously across reload until /pending-stream hands off to markBusy with zero idle gap, and settles after local createChat start", async () => {
    let resolvePending!: (value: any) => void
    let pollCalls = 0
    api.getChatPendingStream.mockImplementation(() => {
      pollCalls += 1
      if (pollCalls === 1) {
        return new Promise((resolve) => {
          resolvePending = resolve
        })
      }
      return Promise.resolve({ ok: true, pending: null, documentEdit: null, activeTasks: [], latestTask: null })
    })

    const view = createEditorHarness("user-a", "chat-reload-busy")
    // On the initial render before /pending-stream resolves, recovery checking MUST already be true
    // so queued follow-up turns cannot fire prematurely and trigger 409 DOCUMENT_EDIT_BUSY.
    expect(view.result.current.isRecoveryChecking).toBe(true)
    expect(view.result.current.spies.markBusy).not.toHaveBeenCalled()

    await act(async () => {
      resolvePending({
        ok: true,
        pending: null,
        documentEdit: {
          userMessageId: "deu-busy-1",
          assistantMessageId: "dea-busy-1",
          streamId: "stream-reload-busy-1",
          idempotencyKey: "idem-reload-busy-1",
          startedAt: Date.now() - 2_000,
          budgetMs: 480_000,
          elapsedMs: 2_000,
          stopping: false,
          trace: { omitted: 0, activityTrace: [] },
        },
        activeTasks: [],
        latestTask: null,
      })
    })

    // Once active edit is reported, markBusy is claimed in the same commit as settling recovery check.
    await waitFor(() => {
      expect(view.result.current.spies.markBusy).toHaveBeenCalledWith("chat-reload-busy", expect.any(AbortController))
      expect(view.result.current.isRecoveryChecking).toBe(false)
    })

    // Subsequent poll reports completion -> markIdle runs and recovery checking remains false so queued turns can drain.
    await waitFor(() => {
      expect(view.result.current.spies.markIdle).toHaveBeenCalled()
      expect(view.result.current.isRecoveryChecking).toBe(false)
    })

    // Negative control: creating a new chat locally via start() aborts passive recovery and must NOT leave
    // isRecoveryChecking stuck true after the local edit completes.
    api.getChatPendingStream.mockImplementation(() => new Promise(() => {}))
    api.createChat.mockResolvedValueOnce({
      chat: {
        id: "chat-created-local",
        title: "Nuevo",
        userId: "user-a",
        model: "chosen-model",
        messages: [],
        createdAt: "2026-12-18T00:00:00Z",
        updatedAt: "2026-12-18T00:00:00Z",
      },
    })
    api.editDocumentStream.mockImplementationOnce(async (_payload, emit) => {
      emit({ type: "start", streamId: "s-local", userMessageId: "deu-local", startedAt: Date.now(), budgetMs: 480_000 })
      emit({ type: "done", ok: true, content: "Hecho.", files: [], assistantMessageId: "dea-local", userMessageId: "deu-local", chatId: "chat-created-local" })
    })
    const freshView = renderHook(() => {
      const [currentChat, setCurrentChat] = React.useState<Chat | null>(null)
      const selectChat = React.useCallback(async (cid: string) => {
        setCurrentChat({
          id: cid,
          title: "Nuevo",
          userId: "user-a",
          model: "chosen-model",
          messages: [],
          createdAt: "2026-12-18T00:00:00Z",
          updatedAt: "2026-12-18T00:00:00Z",
        })
      }, [])
      const editor = useDocumentEditorChat({
        currentChat,
        setCurrentChat,
        userId: "user-a",
        selectedModel: "chosen-model",
        selectProvider: "picked-provider",
        selectChat,
        markBusy: vi.fn(),
        markIdle: vi.fn(),
        notify: vi.fn(),
      })
      return { ...editor, currentChat }
    })
    await act(async () => {
      await freshView.result.current.start("Edita portada", [{ id: "up-new-1", name: "Nuevo.docx" }], "idem-new-1")
    })
    expect(freshView.result.current.currentChat?.id).toBe("chat-created-local")
    expect(freshView.result.current.isRecoveryChecking).toBe(false)
  })

  it("drops premature optimistic bubbles and re-enters recovery without error card when a queued send hits 409 DOCUMENT_EDIT_BUSY", async () => {
    const view = createEditorHarness("user-a", "chat-queued-409")
    await waitFor(() => {
      expect(view.result.current.isRecoveryChecking).toBe(false)
    })

    const busyErr = Object.assign(new Error("Hay una edición en curso en este chat."), { code: "DOCUMENT_EDIT_BUSY", status: 409 })
    api.editDocumentStream.mockRejectedValueOnce(busyErr)
    const beforeCalls = api.getChatPendingStream.mock.calls.length

    await act(async () => {
      await expect(
        view.result.current.start(
          "Turno 2 en cola",
          [{ id: "up-q2", name: "Anexo_Beta_2.docx" }],
          "idem-q2",
          undefined,
          undefined,
          { fromQueue: true },
        ),
      ).rejects.toBe(busyErr)
    })

    // Premature optimistic bubbles must be cleaned up (no duplicate or error bubble left behind).
    expect(view.result.current.currentChat?.messages).toEqual([])
    await waitFor(() => {
      expect(api.getChatPendingStream.mock.calls.length).toBeGreaterThan(beforeCalls)
    })
  })
})

describe("Word preview version transitions & queue target preservation", () => {
  it("transitions open Word preview cleanly along lineage while preserving originalVersion, and rejects invalid/unrelated files", () => {
    const openOriginal = {
      url: "/api/files/up-1/content",
      downloadUrl: "/api/files/up-1/content",
      filename: "Contrato_Ficticio.docx",
      fileId: "up-1",
    }
    const v2File = {
      type: "doc",
      format: "docx",
      filename: "Contrato_Ficticio.docx",
      artifactId: "aaaa1111",
      url: "/api/agent/artifact/aaaa1111",
      downloadUrl: "/api/agent/artifact/aaaa1111",
      validation: { passed: true, documentEdit: { sourceFileId: "up-1", sourceFilename: "Contrato_Ficticio.docx", parentArtifactId: null } },
    }
    const updatedV2 = resolveUpdatedWordPreviewTarget(openOriginal, [v2File])
    expect(updatedV2).toMatchObject({
      url: "/api/agent/artifact/aaaa1111",
      downloadUrl: "/api/agent/artifact/aaaa1111",
      artifactId: "aaaa1111",
      versionLabel: "Copia actualizada (v2)",
      originalVersion: expect.objectContaining({ url: "/api/files/up-1/content", versionLabel: "Original" }),
    })
    expect(isSameLogicalWordDocument(openOriginal, updatedV2 as any)).toBe(true)

    // Chain v2 → v3 keeps the true Original preserved in originalVersion!
    const v3File = {
      ...v2File,
      artifactId: "bbbb2222",
      url: "/api/agent/artifact/bbbb2222",
      downloadUrl: "/api/agent/artifact/bbbb2222",
      validation: { passed: true, documentEdit: { sourceFileId: "up-1", sourceFilename: "Contrato_Ficticio.docx", parentArtifactId: "aaaa1111" } },
    }
    const updatedV3 = resolveUpdatedWordPreviewTarget(updatedV2, [v3File])
    expect(updatedV3).toMatchObject({
      artifactId: "bbbb2222",
      versionLabel: "Copia actualizada (v3)",
      originalVersion: expect.objectContaining({ url: "/api/files/up-1/content", versionLabel: "Original" }),
    })

    // Negative controls:
    expect(resolveUpdatedWordPreviewTarget(openOriginal, [{ ...v2File, validation: { passed: false } }])).toBeNull()
    expect(resolveUpdatedWordPreviewTarget({ url: "/api/files/x/content", filename: "Presupuesto.xlsx" }, [v2File])).toBeNull()
    expect(resolveUpdatedWordPreviewTarget(openOriginal, [{ format: "docx", filename: "Otro_Archivo.docx", artifactId: "cccc3333", url: "/api/agent/artifact/cccc3333" }])).toBeNull()
  })

  it("persists sanitized documentEditTarget in per-user composer queue without leaking unsafe ids or cross-account data", () => {
    const item = createPersistedComposerQueueItem({
      id: "q-word-1",
      ownerId: "user-a",
      chatId: "chat-word-1",
      msg: "Agrega una observación final",
      files: [],
      idempotencyKey: "idem-q-1",
      documentEditTarget: {
        fileIds: ["artifact:aaaa1111", "../traversal/bad", "up-1"],
        followLatest: true,
        attachmentIds: ["up-1", "bad path with spaces"],
      },
    })
    expect(item.documentEditTarget).toEqual({
      fileIds: ["artifact:aaaa1111", "up-1"],
      followLatest: true,
      attachmentIds: ["up-1"],
    })
    expect(writePersistedComposerQueue("user-a", [item])).toBe(true)
    expect(readPersistedComposerQueue("user-a")[0].documentEditTarget).toEqual(item.documentEditTarget)
    expect(readPersistedComposerQueue("user-b")).toEqual([])
  })

  it("renders DocumentPreview with updated copy badge, toggles to preserved original without blanking, and downloads the active version", async () => {
    const origFetch = globalThis.fetch
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/preview.pdf")) {
        return new Response("unavailable", { status: 503 })
      }
      return new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      })
    })
    globalThis.fetch = mockFetch as unknown as typeof fetch

    try {
      const target = {
        url: "/api/agent/artifact/bbbb2222",
        downloadUrl: "/api/agent/artifact/bbbb2222",
        filename: "Acta_Ficticia.docx",
        artifactId: "bbbb2222",
        versionLabel: "Copia actualizada (v2)",
        originalVersion: {
          url: "/api/files/up-1/content",
          downloadUrl: "/api/files/up-1/content",
          filename: "Acta_Ficticia.docx",
          fileId: "up-1",
          versionLabel: "Original",
        },
      }
      render(<DocumentPreview url={target} onClose={vi.fn()} />)

      await waitFor(() => {
        expect(screen.getByTestId("document-preview-version-label").textContent).toContain("Copia actualizada (v2)")
      })
      expect(screen.getByTestId("document-preview-version-toggle").textContent).toBe("Ver original")

      // Download updated copy
      fireEvent.click(screen.getByTestId("ppt-btn-download"))
      await waitFor(() => {
        expect(downloadUrlAsFileMock).toHaveBeenCalledWith(
          "/api/agent/artifact/bbbb2222",
          "Acta_Ficticia.docx",
        )
      })

      // Toggle to preserved original and download original
      fireEvent.click(screen.getByTestId("document-preview-version-toggle"))
      await waitFor(() => {
        expect(screen.getByTestId("document-preview-version-label").textContent).toContain("Original")
        expect(screen.getByTestId("document-preview-version-toggle").textContent).toBe("Ver copia actualizada")
      })
      fireEvent.click(screen.getByTestId("ppt-btn-download"))
      await waitFor(() => {
        expect(downloadUrlAsFileMock).toHaveBeenLastCalledWith(
          "/api/files/up-1/content",
          "Acta_Ficticia.docx",
        )
      })
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
