import { createHash, webcrypto } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { runStream } from "@/lib/agent-task-service"
import { apiClient } from "@/lib/api"
import { authenticatedFetch, authSessionSignal, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { restrictAutomaticMemory } from "@/lib/chat/automatic-memory"
import { parseQueuedLaunch, type QueuedLaunch } from "@/lib/chat/queued-launch"
import { checkQueuedLaunch } from "@/lib/chat/check-queued-launch"

const transport = vi.fn<typeof fetch>()
const owner = "owner-a", chatId = "chat-one", key = "chat-send-synthetic", prompt = "Analiza el archivo"
const taskId = "9b312454-5c77-4e71-ad17-45e83e45473e"
const args = { goal: prompt, files: [" file-id "], model: "deepseek-v4-flash", idempotencyKey: key, chatId }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const keyHash = hash(key)
const launch = { kind: "task" as const, chatId, keyHash,
  requestHash: hash({ chatId, disableMemory: true, files: ["file-id"], goal: prompt, model: args.model }) }
const edit = { kind: "document-edit" as const, chatId, streamId: "stream-one" }
const receipt = { owner, chatId, key, prompt, launch }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } })
const requests = () => transport.mock.calls.map(([url, init]) => [init?.method || "GET", new URL(String(url), "https://qa.invalid").pathname])
const noShipment = () => expect(transport).not.toHaveBeenCalled()

beforeEach(() => {
  transport.mockReset()
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("fetch", transport)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); invalidateAuthSession() })

describe("queued launches", () => {
  it("projects opaque data only and rejects invalid chat, key, kind, stream and path segments", () => {
    for (const input of [launch, edit]) {
      expect(parseQueuedLaunch({ ...input, path: "/old", goal: prompt, key }, chatId)).toEqual(input)
      expect(parseQueuedLaunch(input, null)).toBeUndefined()
      expect(parseQueuedLaunch(input, "other")).toBeUndefined()
    }
    for (const bad of [null, [], { ...launch, kind: "other" }, { ...launch, requestHash: "abc" },
      { ...launch, keyHash: "Z".repeat(64) }, { ...edit, streamId: "" }, { ...edit, streamId: "x\ny" }]) {
      expect(parseQueuedLaunch(bad, chatId)).toBeUndefined()
    }
    for (const chat of ["", "..", "/api/ai/generate", "chat#x", "a?b=3", "a\nb"]) {
      expect(parseQueuedLaunch({ ...launch, chatId: chat }, chat)).toBeUndefined()
    }
  })

  it("persists a fingerprint of the exact outgoing model and memory policy before its sole dispatch", async () => {
    const restore = restrictAutomaticMemory(authSessionSignal())
    let saved: QueuedLaunch | undefined
    let atDispatch: QueuedLaunch | undefined
    transport.mockImplementationOnce(async () => { atDispatch = saved; return json({}, 401) })
    try {
      const result = await runStream({ ...args, onLaunchReceipt: async value => { saved = value; return true } })
      expect(result.error).toBeTruthy()
      expect(atDispatch).toEqual(launch)
      expect(requests()).toEqual([["POST", "/api/agent/task"]])
      const init = transport.mock.calls[0][1]
      expect(init?.redirect).toBe("error")
      expect(JSON.parse(String(init?.body))).toEqual({ ...args, disableMemory: true })
    } finally { restore() }
  })

  it("does not send an older permission when memory is disabled during the reservation", async () => {
    const save = vi.fn(async () => { restrictAutomaticMemory(authSessionSignal()); return true })
    const result = await runStream({ ...args, onLaunchReceipt: save })
    expect(result.error).toBeTruthy()
    expect(save).toHaveBeenCalledOnce()
    noShipment()
  })

  it("rejects an unconfirmed launch even when a different task or chat has a complete answer", async () => {
    for (const mismatch of [{ chatId: "another" }, { taskId: "another" }]) {
      transport.mockReset()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(json({ ok: true, taskId }))
        .mockResolvedValueOnce(json({ ...taskFixture().events, ...mismatch }))
      const result = await runStream({ ...args, onLaunchReceipt: async () => true })
      expect(result.error).toBeTruthy()
      expect(result.finalText).toBe("")
      expect(requests()).toEqual([["POST", "/api/agent/task"], ["GET", "/api/agent/task-launch"],
        ["GET", "/api/agent/task/" + taskId + "/events"]])
    }
  })

  it.each(["disk", "session", "cancel", "signal", "crypto"] as const)("refuses to start on %s during the claim", async reason => {
    const controller = new AbortController()
    if (reason === "crypto") vi.stubGlobal("crypto", {})
    const result = await runStream({ ...args, signal: controller.signal, onLaunchReceipt: async () => {
      if (reason === "signal") controller.abort()
      if (reason === "session") invalidateAuthSession()
      if (reason === "disk") throw Error("storage unavailable")
      return reason !== "cancel"
    } })
    noShipment()
    expect(result.error).toBeTruthy()
  })

  it("separates a staged document cycle from a task", async () => {
    let saved: QueuedLaunch | undefined
    await runStream({ ...args, endpoint: "/agent/document-cycle", code: " alpha ", topic: " Informe ",
      onLaunchReceipt: async value => { saved = value; return false } })
    expect(saved).toEqual({ kind: "document-cycle", keyHash, chatId,
      requestHash: hash({ chatId, code: "alpha", files: args.files, goal: prompt, model: args.model, topic: "Informe" }) })
    noShipment()
  })
})

function taskFixture() {
  const status = "completed", stoppedReason = "finalized", finalText = "Listo"
  const state = { meta: { taskId, assistantMessageId: "answer" }, finalText, done: true, stoppedReason, artifacts: [] }
  const events = { ok: true, status, taskId, chatId, jobId: "job", streamState: state, events: [], artifacts: [] }
  const user = { id: "question", chatId, role: "USER", content: prompt, metadata: { source: "agent-task-user", taskId, fileIds: [] } }
  const assistant = { id: "answer", chatId, role: "ASSISTANT", content: fence(state),
    metadata: { source: "agent-task", displayGoal: prompt, status, taskId, stoppedReason, artifacts: [] } }
  const rows = [user, assistant]
  const history = { id: chatId, userId: owner, messages: rows }
  return { events, history, state, user, assistant, rows }
}
function fence(state: { finalText: string }) {
  return "\x60\x60\x60agent-task-state\n" + JSON.stringify(state) + "\n\x60\x60\x60" + (state.finalText ? "\n\n" + state.finalText : "")
}
function serveTask({ events, history }: ReturnType<typeof taskFixture>) {
  transport.mockResolvedValueOnce(json({ ok: true, taskId })).mockResolvedValueOnce(json(events))
  vi.spyOn(apiClient, "getChat").mockResolvedValueOnce({ chat: history })
}
describe("task and cycle recovery after a reload", () => {
  it.each(["task", "document-cycle"] as const)("accepts the unique %s pair through authenticated GETs", async kind => {
    const fixture = taskFixture()
    if (kind === "document-cycle") {
      fixture.user.content = fixture.assistant.metadata.displayGoal = 'Documento profesional: Informe sobre "' + prompt + '" (campo: Historia).'
      const artifacts = ["docx", "pdf"].map((format, i) => ({
        id: "abcde123" + i, format, downloadUrl: "/api/agent/artifact/abcde123" + i, filename: "Entrega." + format,
      }))
      for (const target of [fixture.state, fixture.events, fixture.assistant.metadata]) Object.assign(target, { artifacts })
      fixture.assistant.content = fence(fixture.state)
    }
    fixture.rows.unshift({ ...fixture.user, id: "other", metadata: { ...fixture.user.metadata, taskId: "other" } })
    serveTask(fixture)
    expect(await checkQueuedLaunch({ ...receipt, launch: { ...launch, kind } })).toEqual({ history: fixture.history, q: 1, a: 2 })
    expect(requests()).toEqual([["GET", "/api/agent/task-launch"], ["GET", "/api/agent/task/" + taskId + "/events"]])
    const url = String(transport.mock.calls[0][0])
    expect(url).toContain("kind=" + kind)
    expect(url).toContain("keyHash=" + keyHash)
    expect(url).toContain("requestHash=" + launch.requestHash)
    expect(url).not.toContain(key)
    expect(url).not.toContain("archivo")
    expect(apiClient.getChat).toHaveBeenCalledWith(chatId, expect.objectContaining({ cache: "no-store", readOnly: true }))
    for (const [, init] of transport.mock.calls) expect(init).toMatchObject({ cache: "no-store", redirect: "error" })
  })

  it("expects the original key even when the text is identical", async () => {
    expect(await checkQueuedLaunch({ ...receipt, key: key + "-duplicate" })).toBeUndefined()
    noShipment()
  })

  it.each([202, 401, 403, 404, 409, 410, 503])("keeps the item paused on launch status %i without refresh or replay", async status => {
    transport.mockResolvedValueOnce(json({ ok: true, taskId }, status))
    expect(await checkQueuedLaunch(receipt)).toBeUndefined()
    expect(requests()).toEqual([["GET", "/api/agent/task-launch"]])
  })

  const changes: Record<string, (f: ReturnType<typeof taskFixture>) => void> = {
    owner: f => { f.history.userId = "other" },
    chat: f => { f.history.id = "chat-other" },
    question: f => { f.user.content += " cambiado" },
    source: f => { f.user.metadata.source = "document-editor" },
    duplicate: f => { f.rows.push({ ...f.user, id: "extra" }) },
    interleaved: f => { f.rows.splice(1, 0, { ...f.user, id: "another", metadata: { ...f.user.metadata, taskId: "other" } }) },
    answer: f => { f.assistant.metadata.taskId = "other" },
    messageId: f => { f.assistant.id = "other" },
    interrupted: f => { f.assistant.metadata.status = "cancelled" },
    failed: f => { f.assistant.metadata.stoppedReason = "model_error" },
    task: f => { f.events.taskId = "other" },
    scope: f => { f.events.chatId = "chat-other" },
    active: f => { f.events.status = "running" },
    unconfirmed: f => { f.state.done = false },
    empty: f => { f.state.finalText = "" },
    body: f => { f.assistant.content = "Otra respuesta" },
    card: f => { f.assistant.content = fence({ ...f.state, finalText: "Sin guardar" }) },
    payload: f => { f.state.meta.taskId = "another" },
    previous: f => { f.state.stoppedReason = "queue_outcome_unknown" },
    halted: f => { Object.assign(f.events, { lastError: "lost" }) },
    removed: f => { Object.assign(f.assistant, { deletedAt: new Date().toISOString() }) },
  }
  it.each(Object.entries(changes))("rejects a mismatched or unfinished %s", async (_name, change) => {
    const fixture = taskFixture()
    change(fixture)
    serveTask(fixture)
    expect(await checkQueuedLaunch(receipt)).toBeUndefined()
    expect(requests().every(([verb]) => verb === "GET")).toBe(true)
  })

  it("discards account switches while reading history", async () => {
    const fixture = taskFixture()
    transport.mockResolvedValueOnce(json({ ok: true, taskId })).mockResolvedValueOnce(json(fixture.events))
    vi.spyOn(apiClient, "getChat").mockImplementationOnce(async () => { invalidateAuthSession(); return { chat: fixture.history } })
    expect(await checkQueuedLaunch(receipt)).toBeUndefined()
    expect(apiClient.getChat).toHaveBeenCalledOnce()
  })

  it.each(["tab", "session"])("cancels an unanswered GET immediately on %s change", async reason => {
    const controller = new AbortController()
    const get = vi.spyOn(apiClient, "getChat")
    const pending = Promise.withResolvers<void>()
    transport.mockImplementationOnce(async () => {
      pending.resolve()
      return new Promise<Response>(() => {})
    })
    const read = checkQueuedLaunch({ ...receipt, signal: controller.signal })
    await pending.promise
    if (reason === "session") invalidateAuthSession()
    else controller.abort()
    expect(await read).toBeUndefined()
    expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(requests()).toEqual([["GET", "/api/agent/task-launch"]])
    expect(get).not.toHaveBeenCalled()
  })
})

function documentFixture() {
  const suffix = hash([owner, chatId, key])
  const userMessageId = "deu" + suffix, assistantMessageId = "dea" + suffix
  const artifactId = "af8f5aa8437e664a"
  const file = { artifactId, url: "/api/agent/artifact/" + artifactId, filename: "Copia.docx" }
  const metadata = { idempotencyKey: key, source: "document-editor", streamId: edit.streamId }
  const content = "Se guardó una copia."
  const reply = { ok: true, type: "done", chatId, replayed: true, userMessageId, assistantMessageId, content,
    streamId: edit.streamId, files: [file] }
  const history = { id: chatId, userId: owner, messages: [
    { id: userMessageId, chatId, role: "USER", content: prompt, metadata: { ...metadata, documentEdit: { state: "closed" } } },
    { id: assistantMessageId, chatId, role: "ASSISTANT", content, files: [file], metadata: { ...metadata, documentResult: { ok: true } } },
  ] }
  return { reply, history }
}

describe("edit delivery only from the matching persisted document receipt", () => {
  it("uses the key header and SHA-256 pair and checks the visible artifact", async () => {
    const fixture = documentFixture()
    transport.mockResolvedValueOnce(json(fixture.reply))
    vi.spyOn(apiClient, "getChat").mockResolvedValueOnce({ chat: fixture.history })
    expect(await checkQueuedLaunch({ ...receipt, launch: edit })).toEqual({ history: fixture.history, q: 0, a: 1 })
    expect(requests()).toEqual([["GET", "/api/chats/chat-one/document-edit/receipt"]])
    expect(new Headers(transport.mock.calls[0][1]?.headers).get("Idempotency-Key")).toBe(key)
  })

  it.each(["active", "owner", "stream", "pair", "empty", "partial", "failure", "unsaved", "artifact", "question", "history", "stopped"])
  ("rejects an %s mismatch", async reason => {
    const f = documentFixture()
    if (reason === "owner") f.history.userId = "other"
    if (reason === "stream") f.reply.streamId = "other"
    if (reason === "pair") { f.reply.userMessageId = "deu" + "b".repeat(64); f.reply.assistantMessageId = "dea" + "b".repeat(64) }
    if (reason === "empty") f.reply.files = []
    if (reason === "partial") Object.assign(f.reply, { partial: true })
    if (reason === "failure") f.reply.ok = false
    if (reason === "unsaved") f.reply.replayed = false
    if (reason === "artifact") f.history.messages[1].files = [{ ...f.reply.files[0], artifactId: "wrong" }]
    if (reason === "question") f.history.messages[0].content = "otra"
    if (reason === "history") f.history.messages[1].metadata.documentResult!.ok = false
    if (reason === "stopped") f.history.messages[0].metadata.documentEdit!.state = "interrupted"
    transport.mockResolvedValueOnce(json(f.reply, reason === "active" ? 202 : 200))
    vi.spyOn(apiClient, "getChat").mockResolvedValueOnce({ chat: f.history })
    expect(await checkQueuedLaunch({ ...receipt, launch: edit })).toBeUndefined()
    expect(requests()).toEqual([["GET", "/api/chats/chat-one/document-edit/receipt"]])
  })
})
