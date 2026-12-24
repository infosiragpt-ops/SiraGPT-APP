import { readFileSync } from "node:fs"
import ts from "typescript"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { createUploadNavigation, useComposerUploads } from "@/hooks/use-composer-uploads"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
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
    if (["releaseUploads", "handleAndUploadFiles", "handleDrop", "retryUpload"].includes(name)) {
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
function setup(initial: Scope = chat) {
  const file = new File(["synthetic"], "A.ts", { type: "text/plain" })
  const bytes = Promise.withResolvers<ArrayBuffer>()
  Object.defineProperty(file, "arrayBuffer", { value: () => bytes.promise })
  const release = () => bytes.resolve(new TextEncoder().encode("synthetic").buffer)
  const files = ref<any[]>([])
  let pending: string | null = null
  const navigation = createUploadNavigation(() => pending)
  const host = {
    React: { useCallback: (fn: unknown) => fn }, chatType: "text", studio: null,
    validateBatch, isMediaUpload, dedupeFiles, buildComposerUploadChunks, COMPOSER_UPLOAD_BATCH_LIMITS,
    DEFAULT_PARALLEL_UPLOADS, runUploadQueue, uploadConcurrencyFor, shouldUseChunkedUpload,
    isAudioComposerFile, isVideoComposerFile, resolveUploadFileId, shouldCreateLocalMediaPreview,
    getLongPasteMetadata, getAttachmentRelativePath, isActiveProcessingStage, getAttachmentLocalFile,
    setCopyChoice: vi.fn((_choice: { name: string; accept(): void } | null) => {}),
    uploadedFilesRef: files, setUploadedFiles: (fn: any) => { files.current = fn(files.current) },
    setIsUploading: vi.fn(), setUploadProgress: vi.fn(), activeUploadsRef: ref(0),
    cancelledTempIdsRef: ref(new Set()), attachmentHashesRef: ref(new Set()),
    attachmentHashByIdRef: ref(new Map()), uploadAbortByTempRef: ref(new Map()),
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
    filesToFileList: (items: File[]) => items, scheduleMediaMetadata: async () => null,
    prepareMediaForUpload: vi.fn(async (files: File[]) => ({ files, clientExtracted: new Map() })),
    apiClient: { getUploadReceipt: vi.fn(async (_intent: unknown, _signal: AbortSignal): Promise<unknown> => ({ receiptStatus: "pending" })),
      uploadFiles: vi.fn(async () => ({ files: [{ id: "up-a", name: file.name }] })),
      uploadFileChunked: vi.fn(async () => ({ files: [{ id: "large" }] })) },
  }
  const releaseUploads = handler("releaseUploads", host)
  const hook = renderHook((scope: Scope) => useComposerUploads(scope, navigation.signal, releaseUploads), { initialProps: initial })
  const attach = handler("handleAndUploadFiles", { ...host, uploadVisit: hook.result.current })
  const retry = handler("retryUpload", { ...host, uploadVisit: hook.result.current, handleAndUploadFiles: attach,
    updateUploadedFileById: vi.fn() })
  return { host, hook, files, file, attach, release, retry,
    navigate: (target: string) => { pending = target; navigation.cancel(); files.current = [] },
    commit: (next: Scope) => { pending = null; hook.rerender(next) },
  }
}
afterEach(cleanup)

it.each(["picker", "document-studio"])("does not attach a late %s selection to a different chat", async channel => {
  const f = setup()
  const upload = f.attach([f.file], channel)
  f.navigate("B")
  f.commit({ ...chat, chatId: "B" })
  f.files.current = [{ id: "new" }]
  f.release()
  expect(await upload).toBe(false)
  expect(f.files.current).toEqual([{ id: "new" }])
  expect(f.host.attachmentHashesRef.current.size).toBe(0)
  expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
})

it.each(["pending history", "A→B→A", "project", "workspace", "account", "session", "unmount", "new chat"])(
  "cancels pending file hashing on %s", async kind => {
    const f = setup()
    const upload = f.attach([f.file])
    if (kind === "pending history") {
      f.navigate("B")
      expect(await f.attach([f.file])).toBe(false)
    } else if (kind === "A→B→A") {
      f.commit({ ...chat, chatId: "B" })
      f.commit(chat)
    } else if (kind === "project") f.commit({ ...chat, projectId: "project-2" })
    else if (kind === "workspace") f.commit({ ...chat, workspaceId: "workspace-2" })
    else if (kind === "account") f.commit({ ...chat, owner: "other" })
    else if (kind === "session") act(() => invalidateAuthSession())
    else if (kind === "new chat") act(() => f.hook.result.current.reset())
    else f.hook.unmount()
    f.release()
    expect(await upload).toBe(false)
    expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
    expect(f.files.current).toEqual([])
    if (kind === "unmount") expect(f.host.setCopyChoice).not.toHaveBeenCalled()
    else expect(f.host.setCopyChoice).toHaveBeenLastCalledWith(null)
  },
)

it.each(["mode", "temporary", "direct", "hydrate"])("keeps the same selection through a legitimate %s transition", async change => {
  const f = setup(change === "mode" ? chat : change === "hydrate" ? { ...chat, workspaceId: null } : home)
  const upload = f.attach([f.file])
  if (change === "temporary") {
    f.hook.result.current.adopt(null, "temp-chat-1")
    f.commit({ ...home, chatId: "temp-chat-1" })
    f.hook.result.current.adopt("temp-chat-1", "A")
  } else if (change === "direct") f.hook.result.current.adopt(null, "A")
  f.commit({ ...chat })
  f.release()
  expect(await upload).toBe(true)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
  expect(f.files.current.map(row => row.id)).toEqual(["up-a"])
})

it("does not let another chat adopt an unbound selection", async () => {
  const f = setup(home)
  const upload = f.attach([f.file])
  f.hook.result.current.adopt(null, "temp-chat-1")
  f.commit({ ...home, chatId: "temp-chat-1" })
  f.hook.result.current.adopt("temp-chat-2", "A")
  f.commit(chat)
  f.release()
  expect(await upload).toBe(false)
  expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
})

it("cancels an isolated large recording even when preparation finishes after navigation", async () => {
  const f = setup()
  const media = new File(["example"], "demo.mp4", { type: "video/mp4" })
  Object.defineProperty(media, "size", { value: 96 * 1024 * 1024 })
  const entered = Promise.withResolvers<AbortSignal>()
  const prepare = Promise.withResolvers<{ files: File[]; clientExtracted: Map<File, unknown> }>()
  f.host.prepareMediaForUpload.mockImplementationOnce((...args: any[]) => {
    entered.resolve(args[1].signal)
    return prepare.promise
  })
  const upload = f.attach([media])
  const signal = await entered.promise
  expect(shouldUseChunkedUpload(media)).toBe(true)
  f.navigate("B")
  expect(signal.aborted).toBe(true)
  prepare.resolve({ files: [media], clientExtracted: new Map() })
  expect(await upload).toBe(false)
  expect(f.host.apiClient.uploadFileChunked).not.toHaveBeenCalled()
  expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
  expect(f.host.activeUploadsRef.current).toBe(0)
})

it.each([false, true])("uses just the chunked transport for large prepared media, with navigation %s", async navigate => {
  const f = setup()
  const media = new File(["fixture"], "large.mp4", { type: "video/mp4" })
  // Exercise the exact branch threshold without allocating a real recording.
  Object.defineProperty(media, "size", { value: 96 * 1024 * 1024 })
  const entered = Promise.withResolvers<void>()
  const result = Promise.withResolvers<{ files: { id: string }[] }>()
  f.host.apiClient.uploadFileChunked.mockImplementationOnce(() => {
    entered.resolve()
    return result.promise
  })
  const upload = f.attach([media])
  await entered.promise
  expect(f.host.apiClient.uploadFileChunked).toHaveBeenCalledWith(media, expect.objectContaining({
    signal: expect.any(AbortSignal), onProgress: expect.any(Function),
  }))
  if (navigate) f.navigate("other")
  result.resolve({ files: [{ id: "saved-large" }] })
  expect(await upload).toBe(!navigate)
  expect(f.host.apiClient.uploadFileChunked).toHaveBeenCalledOnce()
  expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
  expect(f.host.apiClient.getUploadReceipt).not.toHaveBeenCalled()
  if (navigate) expect(f.files.current).toEqual([])
  else expect(f.files.current).toMatchObject([{ file: media, status: "ready", id: "saved-large" }])
})

it.each(["same", "navigate", "session", "project", "remove"])(
  "only accepts a pending second copy once for the original upload in its live visit (%s)", async kind => {
    const f = setup()
    const media = new File(["example"], "pending.mp4", { type: "video/mp4" })
    Object.defineProperty(media, "size", { value: 96 * 1024 * 1024 })
    const transport = f.host.apiClient.uploadFileChunked
    const loss = Object.assign(new Error("unconfirmed"), { needsCopyConfirmation: true })
    transport.mockRejectedValueOnce(loss)
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      expect(await f.attach([media])).toBe(false)
      expect(logged.mock.calls).toEqual([["File upload chunk failed:", loss]])
    } finally { logged.mockRestore() }
    const row = f.files.current[0]
    expect(row).toMatchObject({ status: "failed", needsCopyConfirmation: true })
    await f.retry(row)
    const choice = f.host.setCopyChoice.mock.calls.at(-1)![0]!
    expect(choice.name).toBe(media.name)
    expect(transport).toHaveBeenCalledOnce()
    if (kind === "navigate") {
      f.navigate("B")
      f.commit({ ...chat, chatId: "B" })
      f.commit(chat)
    } else if (kind === "session") act(() => invalidateAuthSession())
    else if (kind === "project") f.commit({ ...chat, projectId: "other" })
    else if (kind === "remove") f.files.current = []
    // Reusing the same id, file and even row after a visit change
    // must not make a late click valid in the new scope.
    if (kind !== "same" && kind !== "remove") {
      expect(f.host.setCopyChoice).toHaveBeenLastCalledWith(null)
      f.files.current = [row]
    }
    choice.accept()
    choice.accept()
    if (kind === "same") {
      await vi.waitFor(() => expect(f.files.current[0]?.id).toBe("large"))
      expect(transport).toHaveBeenCalledTimes(2)
      expect(transport).toHaveBeenLastCalledWith(media, expect.objectContaining({ createAnotherCopy: true }))
    } else {
      expect(f.files.current).toEqual(kind === "remove" ? [] : [row])
      expect(transport).toHaveBeenCalledOnce()
    }
    expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
  },
)

it("stops a directory traversal that has not yet produced files", async () => {
  const f = setup()
  const directory = Promise.withResolvers<File[]>()
  const drop = handler("handleDrop", { ...f.host, uploadVisit: f.hook.result.current,
    handleAndUploadFiles: f.attach, dtHasFiles: () => true, dragCounter: ref(0), setIsDragging: vi.fn(),
    extractFilesFromDataTransferAsync: () => directory.promise, logIngest: vi.fn(),
  })
  const dropped = drop({ dataTransfer: {}, preventDefault() {}, stopPropagation() {} })
  f.commit({ ...chat, chatId: "B" })
  f.release()
  directory.resolve([f.file])
  await dropped
  expect(f.host.apiClient.uploadFiles).not.toHaveBeenCalled()
  expect(f.files.current).toEqual([])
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
  expect(f.files.current).toHaveLength(1)
  expect(f.files.current[0]).toMatchObject({ name: f.file.name, type: f.file.type, size: f.file.size,
    status: "failed", file: f.file, uploadError: "No se pudo procesar este archivo de la subida." })
  expect(f.files.current[0]).not.toHaveProperty("uploadCheck")
  expect(resolveUploadFileId(f.files.current[0])).toBeNull()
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
  expect(f.files.current[0]).toMatchObject({ status: "failed", uploadCheck: true, checkingUpload: false })
  const old = f.files.current[0]
  const [, sent] = f.host.apiClient.uploadFiles.mock.calls[0] as unknown as [unknown, any]
  expect(sent.uploadReceipt).toEqual({ chatId: "A" })
  expect(received).toHaveBeenCalledWith({ key: sent.idempotencyKey, chatId: "A" }, expect.any(AbortSignal))
  const late = Promise.withResolvers<unknown>()
  received.mockReturnValueOnce(late.promise)
  const first = f.retry(old)
  expect(f.files.current[0].checkingUpload).toBe(true)
  const duplicate = f.retry(old)
  expect(received).toHaveBeenCalledTimes(2)
  late.resolve({ receiptStatus: "ready", files: [{ success: true, index: 0, id: "server-file",
    name: f.file.name, processingStage: "ready" }] })
  await Promise.all([first, duplicate])
  expect(f.files.current).toHaveLength(1)
  expect(f.files.current[0]).toMatchObject({ id: "server-file", status: "ready", tempId: old.tempId, file: f.file })
  expect(f.files.current[0]).not.toHaveProperty("uploadCheck")
  expect(f.files.current[0]).not.toHaveProperty("idempotencyKey")
  await f.retry(old)
  expect(received).toHaveBeenCalledTimes(2)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
})

it.each(["remove", "navigate", "session"])("ignores an in-flight manual upload check after %s", async mode => {
  const f = setup()
  f.host.apiClient.uploadFiles.mockRejectedValueOnce(Object.assign(new Error("lost"), { uploadUnconfirmed: true }))
  const receive = f.host.apiClient.getUploadReceipt
  const upload = f.attach([f.file])
  f.release()
  expect(await upload).toBe(false)
  const old = f.files.current[0]
  const late = Promise.withResolvers<unknown>()
  receive.mockReturnValueOnce(late.promise)
  const first = f.retry(old)
  if (mode === "remove") {
    f.host.cancelledTempIdsRef.current.add(old.tempId)
    f.hook.result.current.remove(old.tempId)
  } else if (mode === "navigate") {
    f.navigate("B")
    f.commit({ ...chat, chatId: "B" })
  } else invalidateAuthSession()
  if (mode !== "remove") expect(receive.mock.calls[1][1].aborted).toBe(true)
  f.files.current = [{ id: "local-other" }]
  late.resolve({ receiptStatus: "ready", files: [{ success: true, index: 0, id: "obsolete" }] })
  await first
  await f.retry(old)
  expect(f.files.current).toEqual([{ id: "local-other" }])
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
  expect(receive).toHaveBeenCalledTimes(2)
})

it("never restores a cleared chip or consumes the next upload's counter on a delayed response", async () => {
  const f = setup()
  const entered = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<{ files: { id: string; name: string }[] }>()
  f.host.apiClient.uploadFiles.mockImplementationOnce((...args: any[]) => {
    entered.resolve(args[1].signal)
    return reply.promise
  })
  const upload = f.attach([f.file])
  f.release()
  const signal = await entered.promise
  f.navigate("B")
  expect(signal.aborted).toBe(true)
  f.commit({ ...chat, chatId: "B" })
  f.files.current = [{ id: "next" }]
  f.host.activeUploadsRef.current = 1
  reply.resolve({ files: [{ id: "up-a", name: "A.ts" }] })
  expect(await upload).toBe(false)
  expect(f.files.current).toEqual([{ id: "next" }])
  expect(f.host.activeUploadsRef.current).toBe(1)
  expect(f.host.apiClient.uploadFiles).toHaveBeenCalledOnce()
})
