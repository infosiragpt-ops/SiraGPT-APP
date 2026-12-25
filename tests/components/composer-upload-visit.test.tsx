import { readFileSync } from "node:fs"
import ts from "typescript"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { createUploadNavigation, useComposerUploads } from "@/hooks/use-composer-uploads"
import { authSessionSignal, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { createDraftFiles } from "@/lib/composer/draft-files"
import { dedupeFiles } from "@/lib/attachments/file-hash"
import { validateBatch, isMediaUpload } from "@/lib/attachment-ingest"
import { buildComposerUploadChunks, COMPOSER_UPLOAD_BATCH_LIMITS } from "@/lib/composer/upload-batching"
import { DEFAULT_PARALLEL_UPLOADS, runUploadQueue, uploadConcurrencyFor } from "@/lib/composer/upload-scheduler"
import { isAudioComposerFile, isVideoComposerFile, resolveUploadFileId, shouldCreateLocalMediaPreview } from "@/lib/chat/composer-files"
import { getAttachmentLocalFile } from "@/lib/document-viewer-attachment"
import { getLongPasteMetadata } from "@/lib/long-paste"
import { getAttachmentRelativePath } from "@/lib/attachments/folder-selection"
import { isActiveProcessingStage } from "@/lib/file-processing-vocab"
import { shouldUseChunkedUpload } from "@/lib/composer/chunked-upload"

// Exercise the real composer callbacks as in queued-generation-attachments.
// All API calls, media encoding and the surrounding UI are local doubles.
const source = readFileSync("components/chat-interface-enhanced.tsx", "utf8")
const tree = ts.createSourceFile("chat.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const handlers = new Map<string, string>()
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const name = node.name.getText(tree)
    if (["handleAndUploadFiles", "handleDrop", "retryUpload", "removeFile"].includes(name)) {
      const { outputText } = ts.transpileModule("const run = " + node.initializer.getText(tree), {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
      })
      handlers.set(name, outputText)
    }
  }
  ts.forEachChild(node, visit)
}
visit(tree)
function handler(name: string, host: Record<string, unknown>) {
  const js = handlers.get(name)
  if (!js) throw new Error("Missing callback " + name)
  return new Function(...Object.keys(host), js + "; return run")(...Object.values(host))
}

const ref = <T,>(current: T) => ({ current })
const home = { owner: "reader", chatId: null, projectId: null, workspaceId: null }
const chat = { ...home, chatId: "A", projectId: "project", workspaceId: "workspace" }
type Scope = Parameters<typeof useComposerUploads>[0]
type Host = ReturnType<typeof setup>["host"]
function setup(initial: Scope = chat) {
  const file = new File(["synthetic"], "A.ts", { type: "text/plain" })
  const bytes = Promise.withResolvers<ArrayBuffer>()
  Object.defineProperty(file, "arrayBuffer", { value: () => bytes.promise })
  const release = () => bytes.resolve(new TextEncoder().encode("synthetic").buffer)
  const draftFiles = createDraftFiles("reader")
  authSessionSignal().addEventListener("abort", draftFiles.close)
  let pending: string | null = null
  let chatId = initial.chatId
  const navigation = createUploadNavigation(() => pending)
  const host = {
    React: { useCallback: (fn: unknown) => fn }, chatType: "text", studio: null, draftFiles,
    validateBatch, isMediaUpload, dedupeFiles, buildComposerUploadChunks, COMPOSER_UPLOAD_BATCH_LIMITS,
    DEFAULT_PARALLEL_UPLOADS, runUploadQueue, uploadConcurrencyFor, shouldUseChunkedUpload,
    isAudioComposerFile, isVideoComposerFile, resolveUploadFileId, shouldCreateLocalMediaPreview,
    getLongPasteMetadata, getAttachmentRelativePath, isActiveProcessingStage, getAttachmentLocalFile,
    setCopyChoice: vi.fn((_choice: { name: string; accept(): void } | null) => {}),
    setComposerPreviewIndex: vi.fn(), contentHashes: new WeakMap(),
    setUploadedFiles: (change: any) => draftFiles.setRows(chatId, change),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
    filesToFileList: (items: File[]) => items, scheduleMediaMetadata: async () => null,
    prepareMediaForUpload: vi.fn(async (files: File[]) => ({ files, clientExtracted: new Map() })),
    apiClient: { getUploadReceipt: vi.fn(async (_intent: unknown, _signal: AbortSignal): Promise<unknown> => ({ receiptStatus: "pending" })),
      uploadFiles: vi.fn(async (..._args: unknown[]) => ({ files: [{ id: "up-a", name: file.name }] })),
      uploadFileChunked: vi.fn(async (..._args: unknown[]) => ({ files: [{ id: "large" }] })) },
  }
  const closed = () => host.setCopyChoice(null)
  const hook = renderHook((scope: Scope) => useComposerUploads(scope, draftFiles, navigation.signal, closed), { initialProps: initial })
  const attach = handler("handleAndUploadFiles", host)
  const retry = handler("retryUpload", { ...host, handleAndUploadFiles: attach, updateUploadedFileById: vi.fn() })
  return { host, hook, draftFiles, file, attach, release, retry, drop: handler("removeFile", host),
    rows: (id: string | null = chatId) => draftFiles.rows(id),
    navigate: (target: string) => { pending = target; navigation.cancel() },
    commit: (next: Scope) => { pending = null; chatId = next.chatId; hook.rerender(next) },
  }
}
afterEach(cleanup)

const ids = (rows: any[]) => rows.map(row => row.id)
const large = (name: string) => {
  const media = new File(["example"], name, { type: "video/mp4" })
  // Exercise the exact branch threshold without allocating a real recording.
  Object.defineProperty(media, "size", { value: 96 * 1024 * 1024 })
  return media
}
const nothingSent = (host: Host) => {
  expect(host.apiClient.uploadFiles).not.toHaveBeenCalled()
  expect(host.apiClient.uploadFileChunked).not.toHaveBeenCalled()
}

it.each(["picker", "document-studio"])("a late %s selection stays with the chat it was made in", async channel => {
  const f = setup()
  const upload = f.attach([f.file], channel)
  f.navigate("B")
  // B is still being read: nothing can be attached to either.
  expect(await f.attach([f.file])).toBe(false)
  f.commit({ ...chat, chatId: "B" })
  f.draftFiles.setRows("B", [{ id: "new" }])
  f.release()
  expect(await upload).toBe(true)
  expect(f.rows("B")).toEqual([{ id: "new" }])
  expect(f.rows("A")).toMatchObject([{ id: "up-a", status: "ready", file: f.file }])
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
})

it.each(["another chat", "there and back", "another page", "a new chat"])("opening %s does not stop an upload", async kind => {
  const f = setup()
  const entered = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<{ files: { id: string; name: string }[] }>()
  f.host.apiClient.uploadFiles.mockImplementationOnce((...args: any[]) => {
    entered.resolve(args[1].signal)
    args[1].onProgress(40)
    return reply.promise
  })
  const upload = f.attach([f.file])
  f.release()
  const signal = await entered.promise
  await vi.waitFor(() => expect(Object.values(f.hook.result.current)).toEqual([40]))
  if (kind === "another page") f.hook.unmount()
  else f.commit({ ...chat, chatId: kind === "a new chat" ? null : "B" })
  if (kind === "there and back") f.commit(chat)
  expect(signal.aborted).toBe(false)
  expect(f.rows("A")).toMatchObject([{ status: "uploading" }])
  if (kind !== "another page") {
    // Each chat shows its own progress.
    expect(Object.values(f.hook.result.current)).toEqual(kind === "there and back" ? [40] : [])
  }
  reply.resolve({ files: [{ id: "up-a", name: "A.ts" }] })
  expect(await upload).toBe(true)
  expect(ids(f.rows("A"))).toEqual(["up-a"])
  expect(f.rows("B")).toEqual([])
  expect(f.rows(null)).toEqual([])
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
})

it("a page that comes back can still work with what it left uploading", async () => {
  const f = setup()
  f.host.apiClient.uploadFiles.mockRejectedValueOnce(new Error("Sin conexión"))
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
  const upload = f.attach([f.file])
  f.hook.unmount()
  f.release()
  expect(await upload).toBe(false)
  logged.mockRestore()
  // Nobody is looking at that chat: its chip tells it.
  expect(f.host.toast.error).not.toHaveBeenCalled()
  expect(f.rows("A")).toMatchObject([{ status: "failed", uploadError: "Sin conexión" }])
  renderHook(() => useComposerUploads(chat, f.draftFiles, undefined, vi.fn()))
  await f.retry(f.rows("A")[0])
  expect(f.rows("A")).toMatchObject([{ id: "up-a", status: "ready" }])
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledTimes(2)
})

it.each(["project", "workspace", "session", "deleted chat"])(
  "cancels a pending selection on %s", async kind => {
    const f = setup()
    const upload = f.attach([f.file])
    if (kind === "project") f.commit({ ...chat, projectId: "project-2" })
    else if (kind === "workspace") f.commit({ ...chat, workspaceId: null })
    else if (kind === "session") act(() => invalidateAuthSession())
    else act(() => f.draftFiles.forget("A"))
    f.release()
    expect(await upload).toBe(false)
    nothingSent(f.host)
    expect(f.rows()).toEqual([])
    expect(f.host.setCopyChoice).toHaveBeenLastCalledWith(null)
  },
)

it("the files of one account are never attached for another", async () => {
  const f = setup()
  f.commit({ ...chat, owner: "other" })
  expect(await f.attach([f.file])).toBe(false)
  f.commit({ ...chat, owner: "" })
  expect(await f.attach([f.file])).toBe(false)
  nothingSent(f.host)
})

it.each(["mode", "temporary", "direct", "hydrate"])("keeps the same selection through a legitimate %s transition", async change => {
  const f = setup(change === "mode" ? chat : change === "hydrate" ? { ...chat, workspaceId: null } : home)
  const upload = f.attach([f.file])
  if (change === "temporary") {
    f.draftFiles.move(null, "temp-chat-1")
    f.commit({ ...home, chatId: "temp-chat-1" })
    f.draftFiles.move("temp-chat-1", "A")
    // The page may still be calling it by its first name.
    f.draftFiles.setRows("temp-chat-1", (rows: any[]) => [...rows, { id: "second" }])
  } else if (change === "direct") f.draftFiles.move(null, "A")
  f.commit({ ...chat })
  f.release()
  expect(await upload).toBe(true)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
  expect(ids(f.rows("A"))).toEqual(change === "temporary" ? ["second", "up-a"] : ["up-a"])
  f.commit(home)
  expect(f.rows(null)).toEqual([])
})

it("a chat that is opened again waits for its project before deciding that it changed", async () => {
  const f = setup()
  const upload = f.attach([f.file])
  f.commit({ ...chat, chatId: "B", projectId: null, workspaceId: "other-workspace" })
  f.commit({ ...chat, workspaceId: null })
  f.commit(chat)
  f.release()
  expect(await upload).toBe(true)
  f.commit({ ...chat, chatId: "B", projectId: null, workspaceId: null })
  f.commit({ ...chat, workspaceId: "replaced" })
  expect(f.rows("A")).toEqual([])
})

it("does not let another chat take an unbound selection", async () => {
  const f = setup(home)
  const upload = f.attach([f.file])
  f.draftFiles.move(null, "temp-chat-1")
  f.commit({ ...home, chatId: "temp-chat-1" })
  f.draftFiles.move("temp-chat-2", "A")
  f.commit(chat)
  f.release()
  expect(await upload).toBe(true)
  expect(f.rows("A")).toEqual([])
  expect(ids(f.rows("temp-chat-1"))).toEqual(["up-a"])
})

it("the same file is attached once to a message, and again to the next one", async () => {
  const f = setup()
  f.release()
  expect(await f.attach([f.file])).toBe(true)
  const copy = new File(["synthetic"], "copia.ts", { type: "text/plain" })
  await f.attach([copy])
  expect(f.host.toast.info).toHaveBeenCalledOnce()
  expect(f.rows()).toHaveLength(1)
  f.draftFiles.setRows("A", [])
  expect(await f.attach([copy])).toBe(true)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledTimes(2)
})

it("removing a chip stops its request and never brings it back", async () => {
  const f = setup()
  const second = new File(["other"], "B.ts", { type: "text/plain" })
  const entered = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<{ files: { id: string; name: string }[] }>()
  f.host.apiClient.uploadFiles.mockImplementationOnce((...args: any[]) => {
    entered.resolve(args[1].signal)
    return reply.promise
  })
  const upload = f.attach([f.file, second])
  f.release()
  const signal = await entered.promise
  f.drop(0)
  // The other file travels in the same request.
  expect(signal.aborted).toBe(false)
  f.commit({ ...chat, chatId: "B" })
  f.commit(chat)
  f.drop(0)
  expect(signal.aborted).toBe(true)
  reply.resolve({ files: [{ id: "up-a", name: "A.ts" }, { id: "up-b", name: "B.ts" }] })
  await upload
  expect(f.rows()).toEqual([])
  expect(f.host.toast.error).not.toHaveBeenCalled()
})

it("a large recording is prepared and uploaded in its chat, wherever the person goes", async () => {
  const f = setup()
  const media = large("demo.mp4")
  const entered = Promise.withResolvers<AbortSignal>()
  const prepare = Promise.withResolvers<{ files: File[]; clientExtracted: Map<File, unknown> }>()
  f.host.prepareMediaForUpload.mockImplementationOnce((...args: any[]) => {
    entered.resolve(args[1].signal)
    return prepare.promise
  })
  const upload = f.attach([media])
  const signal = await entered.promise
  expect(shouldUseChunkedUpload(media)).toBe(true)
  f.commit({ ...chat, chatId: "B" })
  expect(signal.aborted).toBe(false)
  prepare.resolve({ files: [media], clientExtracted: new Map() })
  expect(await upload).toBe(true)
  expect(f.host.apiClient.uploadFileChunked).toHaveBeenCalledOnce()
  expect(ids(f.rows("A"))).toEqual(["large"])
  expect(f.rows("B")).toEqual([])
})

it("a pending second copy is accepted once, only for the chat it was asked in", async () => {
  const f = setup()
  const media = large("pending.mp4")
  const transport = f.host.apiClient.uploadFileChunked
  const loss = Object.assign(new Error("unconfirmed"), { needsCopyConfirmation: true })
  transport.mockRejectedValueOnce(loss)
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
  expect(await f.attach([media])).toBe(false)
  expect(logged).toHaveBeenCalledWith("File upload chunk failed:", loss)
  logged.mockRestore()
  const row = f.rows()[0]
  expect(row).toMatchObject({ status: "failed", needsCopyConfirmation: true })
  const ask = async () => {
    await f.retry(row)
    return f.host.setCopyChoice.mock.calls.at(-1)![0]!
  }
  const first = await ask()
  expect(first.name).toBe(media.name)
  // The question closes with its chat, and its file waits there.
  f.commit({ ...chat, chatId: "B" })
  expect(f.host.setCopyChoice).toHaveBeenLastCalledWith(null)
  first.accept()
  expect(transport).toHaveBeenCalledOnce()
  f.commit(chat)
  expect(f.rows()).toEqual([row])
  const choice = await ask()
  choice.accept()
  choice.accept()
  await vi.waitFor(() => expect(f.rows()[0]?.id).toBe("large"))
  expect(transport).toHaveBeenCalledTimes(2)
  expect(transport).toHaveBeenLastCalledWith(media, expect.objectContaining({ createAnotherCopy: true }))
  expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
})

it.each(["session", "project", "remove"])("a second copy is not sent after %s", async kind => {
  const f = setup()
  const media = large("pending.mp4")
  const transport = f.host.apiClient.uploadFileChunked
  transport.mockRejectedValueOnce(Object.assign(new Error("unconfirmed"), { needsCopyConfirmation: true }))
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
  await f.attach([media])
  logged.mockRestore()
  const row = f.rows()[0]
  await f.retry(row)
  const choice = f.host.setCopyChoice.mock.calls.at(-1)![0]!
  if (kind === "session") act(() => invalidateAuthSession())
  else if (kind === "project") f.commit({ ...chat, projectId: "other" })
  else f.drop(0)
  // Not even with the same id, file and row put back in the new scope.
  if (kind !== "remove") {
    expect(f.host.setCopyChoice).toHaveBeenLastCalledWith(null)
    f.draftFiles.setRows("A", [row])
  }
  choice.accept()
  expect(f.rows()).toEqual(kind === "remove" ? [] : [row])
  expect(transport).toHaveBeenCalledOnce()
})

it("a folder still being read when another chat opens is attached where it was dropped", async () => {
  const f = setup()
  const directory = Promise.withResolvers<File[]>()
  const drop = handler("handleDrop", { ...f.host,
    handleAndUploadFiles: f.attach, dtHasFiles: () => true, dragCounter: ref(0), setIsDragging: vi.fn(),
    extractFilesFromDataTransferAsync: () => directory.promise, logIngest: vi.fn(),
  })
  const dropped = drop({ dataTransfer: {}, preventDefault() {}, stopPropagation() {} })
  f.commit({ ...chat, chatId: "B" })
  f.release()
  directory.resolve([f.file])
  await dropped
  await vi.waitFor(() => expect(ids(f.rows("A"))).toEqual(["up-a"]))
  expect(f.rows("B")).toEqual([])
})

it("keeps the selected filename, type and size when a receipt omits details for a failed part", async () => {
  const f = setup()
  f.host.apiClient.uploadFiles.mockRejectedValueOnce(Object.assign(new Error("lost"), { uploadUnconfirmed: true }))
  f.host.apiClient.getUploadReceipt.mockResolvedValueOnce({
    receiptStatus: "ready",
    files: [{ success: false, index: 0, code: "db_create_failed", error: "No se pudo procesar este archivo de la subida." }],
  })
  const upload = f.attach([f.file])
  f.release()
  expect(await upload).toBe(false)
  expect(f.rows()).toHaveLength(1)
  expect(f.rows()[0]).toMatchObject({ name: f.file.name, type: f.file.type, size: f.file.size,
    status: "failed", file: f.file, uploadError: "No se pudo procesar este archivo de la subida." })
  expect(f.rows()[0]).not.toHaveProperty("uploadCheck")
  expect(resolveUploadFileId(f.rows()[0])).toBeNull()
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
  expect(f.host.apiClient.getUploadReceipt).toHaveBeenCalledOnce()
})

it("checks the same multipart intent after acknowledgement loss without uploading it again", async () => {
  const f = setup()
  f.host.apiClient.uploadFiles.mockRejectedValueOnce(Object.assign(new Error("lost"), { uploadUnconfirmed: true }))
  const received = f.host.apiClient.getUploadReceipt
  received.mockRejectedValueOnce({ status: 404 })
  const upload = f.attach([f.file])
  f.release()
  expect(await upload).toBe(false)
  expect(f.rows()[0]).toMatchObject({ status: "failed", uploadCheck: true, checkingUpload: false })
  const old = f.rows()[0]
  const [, sent] = f.host.apiClient.uploadFiles.mock.calls[0] as unknown as [unknown, any]
  expect(sent.uploadReceipt).toEqual({ chatId: "A" })
  expect(received).toHaveBeenCalledWith({ key: sent.idempotencyKey, chatId: "A" }, expect.any(AbortSignal))
  const late = Promise.withResolvers<unknown>()
  received.mockReturnValueOnce(late.promise)
  const first = f.retry(old)
  expect(f.rows()[0].checkingUpload).toBe(true)
  const duplicate = f.retry(old)
  expect(received).toHaveBeenCalledTimes(2)
  late.resolve({ receiptStatus: "ready", files: [{ success: true, index: 0, id: "server-file",
    name: f.file.name, processingStage: "ready" }] })
  await Promise.all([first, duplicate])
  expect(f.rows()).toHaveLength(1)
  expect(f.rows()[0]).toMatchObject({ id: "server-file", status: "ready", tempId: old.tempId, file: f.file })
  expect(f.rows()[0]).not.toHaveProperty("uploadCheck")
  expect(f.rows()[0]).not.toHaveProperty("idempotencyKey")
  await f.retry(old)
  expect(received).toHaveBeenCalledTimes(2)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
})

it.each(["remove", "navigate", "session"])("answers an in-flight manual upload check only where it was asked (%s)", async mode => {
  const f = setup()
  f.host.apiClient.uploadFiles.mockRejectedValueOnce(Object.assign(new Error("lost"), { uploadUnconfirmed: true }))
  const receive = f.host.apiClient.getUploadReceipt
  const upload = f.attach([f.file])
  f.release()
  expect(await upload).toBe(false)
  const old = f.rows()[0]
  const late = Promise.withResolvers<unknown>()
  receive.mockReturnValueOnce(late.promise)
  const first = f.retry(old)
  if (mode === "remove") f.drop(0)
  else if (mode === "navigate") f.commit({ ...chat, chatId: "B" })
  else act(() => invalidateAuthSession())
  expect(receive.mock.calls[1][1].aborted).toBe(mode === "session")
  late.resolve({ receiptStatus: "ready", files: [{ success: true, index: 0, id: "up-a" }] })
  await first
  expect(f.rows("B")).toEqual([])
  expect(ids(f.rows("A"))).toEqual(mode === "navigate" ? ["up-a"] : [])
  await f.retry(old)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
  expect(receive).toHaveBeenCalledTimes(2)
})
