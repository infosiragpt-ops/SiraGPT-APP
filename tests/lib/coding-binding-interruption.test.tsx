import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useChatCodingWorkspace } from "@/hooks/use-chat-coding-workspace"
import { useEditorDraftBuffer } from "@/hooks/use-editor-draft-buffer"
import { draftKey } from "@/lib/agentes-coding/editor-files"

const project = { id: "p1", chatId: "chat-a", name: "Demo", status: "ready" }
const envelope = { chatId: project.chatId, project }
const key = draftKey("owner-a", project.id, "index.ts", project.chatId)
const network = vi.fn()
function useProject(user = "owner-a", chatId = project.chatId) {
  const binding = useChatCodingWorkspace(user, chatId)
  const buffer = useEditorDraftBuffer(user, chatId, binding.workspace?.projectId)
  return { ...binding, buffer }
}
function cutAfterHeaders(status = 200) {
  let source!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(c) { source = c } })
  source.enqueue(new TextEncoder().encode('{"chatId":"chat-a",'))
  const response = new Response(body, { status, headers: { "Content-Type": "application/json" } })
  return { response, cut: () => source.error(new TypeError("Connection interrupted")) }
}
function pending() {
  return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
}
beforeEach(() => {
  vi.stubGlobal("fetch", network.mockReset())
  vi.stubGlobal("sessionStorage", {
    getItem: () => null, removeItem() {}, setItem() { throw new DOMException("Full", "QuotaExceededError") },
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it("retains a same-project draft if the recheck loses its response body after HTTP 200", async () => {
  const recheck = cutAfterHeaders()
  network.mockResolvedValueOnce(Response.json(envelope))
    .mockResolvedValueOnce(recheck.response)
    .mockResolvedValueOnce(Response.json(envelope))
  const { result } = renderHook(() => useProject())
  await waitFor(() => expect(result.current.workspace?.projectId).toBe(project.id))
  const buffer = result.current.buffer!
  act(() => result.current.onProjectReady(true, project.id))
  await waitFor(() => expect(recheck.response.bodyUsed).toBe(true))
  const draft = { draft: "let value = 2", original: "let value = 1", revision: "a".repeat(64), savedAt: Date.now() }
  expect(buffer.storeDraft(key, draft)).toBe(false)
  expect(pending()).toBe(true)
  await act(async () => { recheck.cut() })
  expect(result.current.buffer?.readDraft(key)).toEqual(draft)
  expect(result.current.projectCheck).toBe("interrupted")
  expect(pending()).toBe(true)
  expect(network).toHaveBeenCalledTimes(2)
  await act(async () => { result.current.onProjectReady(true, project.id) })
  expect(result.current.projectCheck).toBeUndefined()
  expect(result.current.buffer?.readDraft(key)).toEqual(draft)
  expect(network).toHaveBeenCalledTimes(3)
  for (const [url, init] of network.mock.calls) {
    expect(new URL(url).pathname).toBe("/api/codex/projects/by-chat/chat-a")
    expect(init.method || "GET").toBe("GET")
    expect(init.body).toBeUndefined()
  }
})

it.each([403, 404, 409])("does not turn HTTP %i with a cut body into an interrupted confirmation", async status => {
  const denied = cutAfterHeaders(status)
  network.mockResolvedValueOnce(Response.json(envelope)).mockResolvedValueOnce(denied.response)
  const { result } = renderHook(() => useProject())
  await waitFor(() => expect(result.current.workspace?.projectId).toBe(project.id))
  act(() => result.current.onProjectReady(true, project.id))
  await waitFor(() => expect(denied.response.bodyUsed).toBe(true))
  await act(async () => { denied.cut() })
  expect(result.current.workspace).toBeNull()
  expect(result.current.buffer).toBeUndefined()
  expect(network).toHaveBeenCalledTimes(2)
})

it.each(["invalid-json", "missing", "mismatch"])("does not keep an invalid binding (%s)", async kind => {
  const invalid = kind === "invalid-json" ? new Response('{"chatId":')
    : Response.json(kind === "missing" ? {} : { ...envelope, chatId: "other" })
  network.mockResolvedValueOnce(Response.json(envelope)).mockResolvedValueOnce(invalid)
  const { result } = renderHook(() => useProject())
  await waitFor(() => expect(result.current.workspace?.projectId).toBe(project.id))
  await act(async () => { result.current.onProjectReady(true, project.id) })
  expect(result.current.workspace).toBeNull()
  expect(result.current.buffer).toBeUndefined()
  expect(network).toHaveBeenCalledTimes(2)
})

it("cannot infer the initial binding from a partial 200", async () => {
  const first = cutAfterHeaders()
  network.mockResolvedValueOnce(first.response)
  const { result } = renderHook(() => useProject())
  await waitFor(() => expect(first.response.bodyUsed).toBe(true))
  await act(async () => { first.cut() })
  expect(result.current.workspace).toBeNull()
  expect(result.current.buffer).toBeUndefined()
  expect(result.current.projectCheck).toBeUndefined()
  expect(network).toHaveBeenCalledOnce()
})
