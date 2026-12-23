// Two independent Vitest processes. One loses every acknowledgement before
// the first byte and exits. The other has only the persisted, opaque pointers.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { webcrypto } from "node:crypto"
import { act, cleanup, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { runStream } from "@/lib/agent-task-service"
import { useDocumentEditorChat } from "@/lib/use-document-editor-chat"
import { parseQueuedLaunch, type QueuedLaunch } from "@/lib/chat/queued-launch"
import { checkQueuedLaunch } from "@/lib/chat/check-queued-launch"

vi.mock("@/lib/client-logs", () => ({ reportClientLog: vi.fn() }))

const producing = process.env.SIRA_QA_QUEUE_PHASE === "dispatch"
const chatId = "chat-1", owner = "owner"
const prompt = "Explica qué es un círculo con un ejemplo de dos frases."
const editPrompt = String(process.env.SIRA_QA_EDIT_PROMPT)
const file = path.join(os.tmpdir(), "receipts.json")
const key = (i: number) => "chat-send-qa-" + i

it(producing ? "captures the exact launch before a lost response" : "recovers after restart exclusively by GET", async () => {
  const origin = String(process.env.SIRA_QA_COMPOSER_ORIGIN)
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const native = globalThis.fetch
  const calls: string[] = []
  const launches: QueuedLaunch[] = []
  const save = async (launch: QueuedLaunch) => {
    const projection = parseQueuedLaunch(JSON.parse(JSON.stringify(launch)), chatId)
    expect(projection).toEqual(launch)
    launches.push(launch)
    fs.writeFileSync(file, JSON.stringify(launches), { mode: 0o600 })
    return true
  }
  apiClient.setToken("local-queue-fixture")
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input), origin)
    const method = init.method || "GET"
    calls.push(method + " " + url.pathname)
    expect(method).toBe(producing ? "POST" : "GET")
    expect(init.redirect).toBe("error")
    const headers = new Headers({ "Content-Type": "application/json" })
    if (producing) {
      const pointers = JSON.parse(fs.readFileSync(file, "utf8"))
      expect(pointers).toEqual(launches)
      expect(launches).toHaveLength(calls.length)
    } else {
      const lookup = new Headers(init.headers).get("Idempotency-Key")
      if (lookup) headers.set("Idempotency-Key", lookup)
      expect(init.cache).toBe("no-store")
      expect(init.body).toBeUndefined()
    }
    try {
      return await native(origin + url.pathname + url.search, { ...init, headers, redirect: "error" })
    } catch (error) {
      // Simulate closing the sending page before its live reader can poll.
      if (producing) invalidateAuthSession()
      throw error
    }
  })
  try {
    if (producing) {
      for (let i = 0; i < 2; i++) {
        const state = await runStream({ goal: prompt, displayGoal: prompt, permission: "default",
          chatId, model: "gpt-4o", files: [], idempotencyKey: key(i), onLaunchReceipt: save,
          closedStreamRecoveryMs: 0, disableMemory: true })
        expect(state.error).toBeTruthy()
        expect(state.finalText).toBe("")
      }
      const noop = () => {}
      const view = renderHook(() => useDocumentEditorChat({
        // Match the chat panel. It owns discovery, and this sender vanishes
        // before any receipt checks. Only the fresh process can recover.
        externalRecovery: true,
        currentChat: { id: chatId, userId: owner, title: "QA", model: "gpt-6-luna", messages: [], createdAt: "", updatedAt: "" },
        userId: owner, selectedModel: "gpt-6-luna", selectProvider: "OpenAI",
        selectChat: async () => {}, setCurrentChat: noop, markBusy: noop, markIdle: noop, notify: noop,
      }))
      await act(async () => {
        const run = view.result.current.start(editPrompt, [{ id: "pdf-owner", name: "ventas.pdf" }], key(2),
          undefined, undefined, "attached", save)
        expect(await run.catch(() => false)).toBe(false)
      })
      expect(calls).toEqual(["POST /api/agent/task", "POST /api/agent/task", "POST /api/ai/document-edit"])
      expect(launches.map(item => item.kind)).toEqual(["task", "task", "document-edit"])
      const stored = fs.readFileSync(file, "utf8")
      for (const value of [prompt, editPrompt, "ventas.pdf", "chat-send-", "pdf-owner", "gpt-4o", "owner"]) {
        expect(stored).not.toContain(value)
      }
      return
    }

    const saved: unknown[] = JSON.parse(fs.readFileSync(file, "utf8"))
    expect(saved).toHaveLength(3)
    const targets = saved.map((item, i) => ({
      owner, chatId, key: key(i), launch: parseQueuedLaunch(item, chatId)!, prompt: i === 2 ? editPrompt : prompt,
    }))
    const answers = new Set<string>()
    for (const [i, target] of targets.entries()) {
      const pair = await checkQueuedLaunch(target)
      expect(pair, "receipt " + i).toBeDefined()
      expect(pair!.q).toBe(i * 2)
      expect(pair!.a).toBe(i * 2 + 1)
      answers.add(pair!.history.messages[pair!.a].id)
    }
    expect(answers.size).toBe(3)
    expect(calls.filter(call => call === "GET /api/agent/task-launch")).toHaveLength(2)
    expect(calls.filter(call => call === "GET /api/chats/chat-1/document-edit/receipt")).toHaveLength(1)
    expect(calls.filter(call => call === "GET /api/chats/chat-1")).toHaveLength(3)
    expect(await checkQueuedLaunch({ ...targets[0], key: key(1) })).toBeUndefined()
    expect(calls).toHaveLength(8)
    const task = targets[0]
    if (task.launch.kind === "task") {
      expect(await checkQueuedLaunch({ ...task, launch: { ...task.launch, requestHash: "0".repeat(64) } })).toBeUndefined()
      expect(await checkQueuedLaunch({ ...task, chatId: "other-chat", launch: { ...task.launch, chatId: "other-chat" } })).toBeUndefined()
    } else throw Error("Missing task pointer")
    expect(await checkQueuedLaunch({ ...targets[2], owner: "other" })).toBeUndefined()
    expect(await checkQueuedLaunch({ ...targets[2], key: "unknown-key" })).toBeUndefined()
    expect(await checkQueuedLaunch({ ...targets[2], prompt: "Cambio en el pedido" })).toBeUndefined()
    expect(calls.every(call => call.startsWith("GET "))).toBe(true)
  } finally {
    cleanup()
    apiClient.setToken(null)
    vi.unstubAllGlobals()
  }
})
