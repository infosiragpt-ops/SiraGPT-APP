import * as React from "react"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { clearDocumentEditDurations } from "@/lib/document-editor-timing"

/**
 * Real isolated-HTTP-server recovery tests (NOT mocked API transport):
 * - Spawns an isolated Express backend (`word-http-server-harness.js`) on 127.0.0.1:0.
 * - Uses the REAL `ApiClient` (`lib/api.ts`) + REAL `useDocumentEditorChat` hook over real HTTP.
 * - Simulates client-side TCP/SSE stream disconnects while the isolated server keeps running.
 * - Counts exact HTTP `POST /api/ai/document-edit`, `GET /document-edit/receipt`, backend engine executions,
 *   and enforces a negative control against double-launching while disconnected/recovering.
 *
 * Scope boundary: Express routers, SSE, auth middleware, DOCX engine and artifact storage are REAL;
 * Prisma DB, user session lookup and LibreOffice are in-memory/offline test doubles (not full browser/Postgres E2E).
 */

interface HarnessInfo {
  origin: string
  token: string
  chatId: string
}

interface ServerMetrics {
  http: { postDocumentEdit: number; getPendingStream: number; postStopStream: number; getChat: number }
  counts: { engine: number; usage: number; quota: number }
  messages: Array<{ id: string; role: string; content: string; files: any[]; agentMetadata: any; metadata: any }>
  originalHash: string | null
  currentOriginalHash: string | null
}

function startHarness(): Promise<{ proc: ChildProcessWithoutNullStreams; info: HarnessInfo }> {
  return new Promise((resolve, reject) => {
    const script = path.resolve(process.cwd(), "backend/tests/helpers/word-http-server-harness.js")
    const guard = path.resolve(process.cwd(), "scripts/workspace-qa/loopback.cjs")
    const proc = spawn(process.execPath, ["--require", guard, script], {
      cwd: path.resolve(process.cwd(), "backend"),
      env: { NODE_ENV: "test", PATH: process.env.PATH || "", HOME: process.env.HOME || "", TMPDIR: process.env.TMPDIR || "/tmp" },
      stdio: ["pipe", "pipe", "pipe"],
    })
    let buf = ""
    let stderr = ""
    const timeout = setTimeout(() => {
      proc.kill("SIGTERM")
      reject(new Error(`Harness start timeout. stderr: ${stderr.slice(0, 400)}`))
    }, 45_000)

    proc.stderr.on("data", (chunk) => { stderr += chunk.toString() })
    proc.stdout.on("data", (chunk) => {
      buf += chunk.toString()
      const idx = buf.indexOf("\n")
      if (idx !== -1) {
        for (const line of buf.split("\n")) {
          if (line.startsWith("READY ")) {
            clearTimeout(timeout)
            resolve({ proc, info: JSON.parse(line.slice(6)) as HarnessInfo })
            return
          }
        }
      }
    })
    proc.once("exit", (code) => {
      clearTimeout(timeout)
      reject(new Error(`Harness exited early (${code}). stderr: ${stderr.slice(0, 400)}`))
    })
  })
}

async function stopHarness(proc: ChildProcessWithoutNullStreams | null) {
  if (!proc || proc.killed) return
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => { proc.kill("SIGKILL"); resolve() }, 3000)
    proc.once("exit", () => { clearTimeout(t); resolve() })
    proc.kill("SIGTERM")
  })
}

async function loadClientModules(origin: string, token: string) {
  process.env.NEXT_PUBLIC_API_URL = `${origin}/api`
  vi.resetModules()
  const [{ apiClient }, { useDocumentEditorChat }] = await Promise.all([
    import("@/lib/api"),
    import("@/lib/use-document-editor-chat"),
  ])
  apiClient.setToken(token)
  return { apiClient, useDocumentEditorChat }
}

describe("UI automatic disconnect recovery against real isolated HTTP server", () => {
  // Start a clean Express process before timing the edit. Loading its
  // dependency graph under concurrent CI load can otherwise consume the
  // entire 30 s operation budget before the first HTTP request.
  let harness: Awaited<ReturnType<typeof startHarness>>
  beforeEach(async () => {
    harness = await startHarness()
    const { proc } = harness
    // A timed-out test can exit before its own finally block.
    return () => stopHarness(proc)
  }, 50_000)

  const realFetch = globalThis.fetch.bind(globalThis)
  const originalNextPublicApiUrl = process.env.NEXT_PUBLIC_API_URL

  function observeReceipts(info: HarnessInfo, key: string) {
    const endpoint = `${info.origin}/api/chats/${info.chatId}/document-edit/receipt`
    const attempts: Array<{ exact: boolean; status?: number }> = []
    const request = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes("/document-edit/receipt")) return realFetch(input, init)
      const attempt: typeof attempts[number] = { exact: url === endpoint && init?.method === "GET" &&
        new Headers(init.headers).get("Idempotency-Key") === key && !init.body && init.cache === "no-store" }
      attempts.push(attempt)
      const response = await realFetch(input, init)
      attempt.status = response.status
      return response
    }
    return {
      request,
      statuses: () => {
        expect(attempts.every(item => item.exact)).toBe(true)
        return attempts.map(item => item.status)
      },
    }
  }

  afterEach(() => {
    cleanup()
    globalThis.fetch = realFetch
    if (originalNextPublicApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL
    else process.env.NEXT_PUBLIC_API_URL = originalNextPublicApiUrl
    window.localStorage.clear()
    clearDocumentEditDurations()
  })

  it("mid-stream disconnect triggers automatic receipt recovery with 1 POST, 1 engine run, zero idle gap, and blocks double-launch", async () => {
    const { proc, info } = harness
    try {
      const { apiClient, useDocumentEditorChat } = await loadClientModules(info.origin, info.token)
      const receipts = observeReceipts(info, "idem-cut-1")

      const uploadRes = await realFetch(`${info.origin}/_test/upload-fictitious`, { method: "POST" })
      const { fileId, originalHash } = await uploadRes.json() as { fileId: string; originalHash: string }
      await realFetch(`${info.origin}/_test/hold`, { method: "POST" })

      // Wrap fetch ONLY to sever the client's SSE ReadableStream right after receiving `start`
      // (simulating a dropped client socket while the server keeps editing). All other requests go straight to TCP.
      let cutTriggered = false
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const resp = await receipts.request(input, init)
        if (!cutTriggered && init?.method === "POST" && url.endsWith("/ai/document-edit") && resp.ok && resp.body) {
          cutTriggered = true
          const upstream = resp.body.getReader()
          const decoder = new TextDecoder()
          const severedBody = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { value, done } = await upstream.read()
              if (done) { controller.close(); return }
              controller.enqueue(value)
              const text = decoder.decode(value, { stream: true })
              if (text.includes('"type":"start"')) {
                // Simulate abrupt TCP disconnect on client side (do NOT send Stop to server).
                void upstream.cancel().catch(() => {})
                controller.error(new TypeError("network connection lost mid-stream"))
              }
            },
          })
          return new Response(severedBody, { status: resp.status, headers: resp.headers })
        }
        return resp
      }) as typeof fetch

      const idleEvents: number[] = []
      const busyEvents: number[] = []
      const onDocumentDelivered = vi.fn()
      const onRecoveryCompleted = vi.fn()

      const view = renderHook(() => {
        const [currentChat, setCurrentChat] = React.useState<any>({
          id: info.chatId,
          title: "Recuperación HTTP",
          userId: "owner",
          model: "gpt-6-luna",
          messages: [],
          createdAt: "2026-12-18T00:00:00Z",
          updatedAt: "2026-12-18T00:00:00Z",
        })
        const selectChat = React.useCallback(async (chatId: string) => {
          const data = await apiClient.getChat(chatId)
          setCurrentChat((prev: any) => (
            prev?.id === chatId
              ? { ...prev, messages: (data.chat?.messages || []).map((m: any) => ({ ...m, files: typeof m.files === "string" ? JSON.parse(m.files) : (m.files || []) })) }
              : prev
          ))
        }, [])
        const markBusy = React.useCallback((_cid: string) => { busyEvents.push(Date.now()) }, [])
        const markIdle = React.useCallback((_cid: string) => { idleEvents.push(Date.now()) }, [])
        const notify = React.useCallback(() => {}, [])
        const editor = useDocumentEditorChat({
          currentChat,
          setCurrentChat,
          userId: "owner",
          selectedModel: "gpt-6-luna",
          selectProvider: "OpenAI",
          selectChat,
          markBusy,
          markIdle,
          notify,
          onDocumentDelivered,
          onRecoveryCompleted,
          recoveryPollMs: 60,
        })
        return { ...editor, currentChat }
      })

      // Finish the passive GET before exercising this case. A new foreground
      // edit can cancel that GET before it ever reaches the HTTP listener.
      await waitFor(() => expect(view.result.current.isRecoveryChecking).toBe(false), { timeout: 5000 })

      // Launch the single Word edit; client socket will drop right after `start`.
      let running!: Promise<boolean>
      act(() => {
        running = view.result.current.start(
          "Cambia solo la primera aparición de «alta» por «media».",
          [{ id: fileId, name: "Recuperacion_Ficticia.docx" }],
          "idem-cut-1",
          undefined,
          undefined,
          { followLatest: false, attachmentIds: [fileId], userFiles: [{ id: fileId, name: "Recuperacion_Ficticia.docx" }] },
        )
      })

      // Confirm server is still running inside beforeEdit and client has NOT become idle prematurely.
      await act(async () => {
        await realFetch(`${info.origin}/_test/wait-before-edit`)
      })

      // Confirm the recovered stream and exact read before releasing the edit.
      await waitFor(() => {
        expect(cutTriggered).toBe(true)
        expect(receipts.statuses()).toContain(202)
        expect(view.result.current.currentChat.messages[1]?.documentEditMeta?.recovered).toBe(true)
      }, { timeout: 5000 })
      expect(busyEvents).toHaveLength(1)

      // Must NOT have released busy state during disconnect→recovery handoff!
      expect(idleEvents.length).toBe(0)

      // Negative control: attempting a double launch while recovering MUST fail locally without sending a 2nd POST!
      await act(async () => {
        await expect(
          view.result.current.start(
            "Cambia solo la primera aparición de «alta» por «media».",
            [{ id: fileId, name: "Recuperacion_Ficticia.docx" }],
            "idem-cut-double",
          ),
        ).rejects.toThrow(/edición de documento en curso/i)
      })

      // Also verify an external rogue POST hitting the server directly gets 409 DOCUMENT_EDIT_BUSY and 0 extra engine runs.
      const rogue = await realFetch(`${info.origin}/api/ai/document-edit`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${info.token}` },
        body: JSON.stringify({
          prompt: "Cambia la segunda aparición de «alta» por «baja».",
          fileIds: [fileId],
          chatId: info.chatId,
          idempotencyKey: "rogue-second-post",
          streamId: "stream-rogue",
          model: "gpt-6-luna",
          provider: "OpenAI",
        }),
      })
      expect(rogue.status).toBe(409)
      expect((await rogue.json()).error).toBe("DOCUMENT_EDIT_BUSY")

      // Assistant bubble while recovering must NOT duplicate and must NOT show a stale failure error string.
      const recoveringAssistants = view.result.current.currentChat.messages.filter((m: any) => m.role === "ASSISTANT")
      expect(recoveringAssistants).toHaveLength(1)
      expect(recoveringAssistants[0].content).toBe("")
      expect(recoveringAssistants[0].documentEditMeta?.recovered).toBe(true)

      // Release server edit so it finishes and persists the edited Word copy.
      await act(async () => {
        await realFetch(`${info.origin}/_test/release`, { method: "POST" })
        await running
      })
      expect(receipts.statuses().at(-1)).toBe(200)
      expect(receipts.statuses().filter(status => status === 200)).toHaveLength(1)

      // UI automatically detects completion, reloads persisted messages, notifies recovery complete, and becomes idle.
      await waitFor(() => {
        expect(onRecoveryCompleted).toHaveBeenCalledWith(info.chatId)
        expect(idleEvents.length).toBe(1)
      }, { timeout: 8000 })

      const finalMetrics = await (await realFetch(`${info.origin}/_test/metrics`)).json() as ServerMetrics
      // Exactly 1 UI POST + 1 intentional rogue control POST = 2 total HTTP POSTs, and EXACTLY 1 engine/usage/quota execution!
      expect(finalMetrics.http.postDocumentEdit).toBe(2)
      expect(finalMetrics.http.getPendingStream).toBe(1)
      expect(onDocumentDelivered).toHaveBeenCalledExactlyOnceWith(info.chatId, finalMetrics.messages[1].files)
      expect(finalMetrics.http.postStopStream).toBe(0)
      expect(finalMetrics.http.getChat).toBeGreaterThanOrEqual(1)
      expect(finalMetrics.counts).toEqual({ engine: 1, usage: 1, quota: 1 })
      expect(finalMetrics.messages.map((m) => m.role)).toEqual(["USER", "ASSISTANT"])
      expect(finalMetrics.messages[1].files).toHaveLength(1)
      expect(finalMetrics.currentOriginalHash).toBe(originalHash)

      // Delivered copy is genuinely downloadable via authenticated GET and is distinct from preserved original.
      const deliveredUrl = finalMetrics.messages[1].files[0].downloadUrl
      const dl = await realFetch(`${info.origin}${deliveredUrl}`, {
        headers: { authorization: `Bearer ${info.token}` },
      })
      expect(dl.status).toBe(200)
      const downloadedBytes = new Uint8Array(await dl.arrayBuffer())
      expect(downloadedBytes.byteLength).toBeGreaterThan(500)
      // Verify PKZIP header (`PK\x03\x04`) and actual edited Word XML content & run formatting.
      expect(downloadedBytes[0]).toBe(0x50)
      expect(downloadedBytes[1]).toBe(0x4b)
      const inspected = await (await realFetch(`${info.origin}/_test/inspect-docx`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: downloadedBytes,
      })).json() as { xml: string; paragraphs: string[] }
      expect(inspected.paragraphs).toContain("Prioridad media con alerta alta en el turno.")
      expect(inspected.paragraphs).toContain("Referencia externa: alta.")
      expect(inspected.xml).toContain("<w:b/>")
      expect(inspected.xml).toContain("<w:i/>")

      // UI state shows the persisted assistant answer and delivered file without duplicate bubbles.
      const uiAssistants = view.result.current.currentChat.messages.filter((m: any) => m.role === "ASSISTANT")
      expect(uiAssistants).toHaveLength(1)
      expect(uiAssistants[0].files).toHaveLength(1)
    } finally {
      await stopHarness(proc)
    }
  }, 30_000)

  it("true drop-vs-completion race: server finishes BEFORE first receipt GET (returns terminal 200), UI still reconciles automatically with 1 POST and 1 execution", async () => {
    const { proc, info } = harness
    try {
      const { apiClient, useDocumentEditorChat } = await loadClientModules(info.origin, info.token)
      const receipts = observeReceipts(info, "idem-race-1")

      const uploadRes = await realFetch(`${info.origin}/_test/upload-fictitious`, { method: "POST" })
      const { fileId, originalHash } = await uploadRes.json() as { fileId: string; originalHash: string }

      // Sever client SSE stream right after `start`, AND delay the first receipt GET
      // until the server has ALREADY persisted the completed turn (forcing a terminal receipt on read #1).
      let cutTriggered = false
      let firstReceiptDelayed = false
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!firstReceiptDelayed && url.includes("/document-edit/receipt")) {
          // Wait for the transaction to close, even on a busy CPU. If the
          // receipt deadline expires, never release a stale GET from the gate.
          await waitFor(async () => {
            const metrics = await realFetch(`${info.origin}/_test/metrics`, { signal: init?.signal })
            const { messages } = await metrics.json() as ServerMetrics
            expect(messages[0]?.metadata?.documentEdit?.state).toBe("closed")
            expect(messages[1]?.role).toBe("ASSISTANT")
            expect(messages[1]?.files).toHaveLength(1)
          }, { timeout: 6500, interval: 100 })
          init?.signal?.throwIfAborted()
          firstReceiptDelayed = true
          return receipts.request(input, init)
        }
        const resp = await receipts.request(input, init)
        if (!cutTriggered && init?.method === "POST" && url.endsWith("/ai/document-edit") && resp.ok && resp.body) {
          cutTriggered = true
          const upstream = resp.body.getReader()
          const decoder = new TextDecoder()
          const severedBody = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { value, done } = await upstream.read()
              if (done) { controller.close(); return }
              controller.enqueue(value)
              if (decoder.decode(value, { stream: true }).includes('"type":"start"')) {
                void upstream.cancel().catch(() => {})
                controller.error(new TypeError("socket closed right before done"))
              }
            },
          })
          return new Response(severedBody, { status: resp.status, headers: resp.headers })
        }
        return resp
      }) as typeof fetch

      const idleEvents: number[] = []
      const onRecoveryCompleted = vi.fn()
      const view = renderHook(() => {
        const [currentChat, setCurrentChat] = React.useState<any>({
          id: info.chatId, title: "Race", userId: "owner", model: "gpt-6-luna", messages: [],
          createdAt: "2026-12-18T00:00:00Z", updatedAt: "2026-12-18T00:00:00Z",
        })
        const selectChat = React.useCallback(async (chatId: string) => {
          const data = await apiClient.getChat(chatId)
          setCurrentChat((prev: any) => (
            prev?.id === chatId
              ? { ...prev, messages: (data.chat?.messages || []).map((m: any) => ({ ...m, files: typeof m.files === "string" ? JSON.parse(m.files) : (m.files || []) })) }
              : prev
          ))
        }, [])
        const markIdle = React.useCallback(() => { idleEvents.push(Date.now()) }, [])
        const editor = useDocumentEditorChat({
          currentChat, setCurrentChat, userId: "owner", selectedModel: "gpt-6-luna", selectProvider: "OpenAI",
          selectChat, markBusy: vi.fn(), markIdle, notify: vi.fn(), onRecoveryCompleted, recoveryPollMs: 50,
        })
        return { ...editor, currentChat }
      })

      // Finish the passive GET before exercising this case. A new foreground
      // edit can cancel that GET before it ever reaches the HTTP listener.
      await waitFor(() => expect(view.result.current.isRecoveryChecking).toBe(false), { timeout: 5000 })

      await act(async () => {
        await view.result.current.start(
          "Cambia solo la primera aparición de «alta» por «media».",
          [{ id: fileId, name: "Recuperacion_Ficticia.docx" }],
          "idem-race-1",
        )
      })

      await waitFor(() => {
        expect(onRecoveryCompleted).toHaveBeenCalledWith(info.chatId)
        expect(view.result.current.currentChat.messages.some((m: any) => m.role === "ASSISTANT" && m.files?.length === 1)).toBe(true)
      }, { timeout: 8000 })

      const finalMetrics = await (await realFetch(`${info.origin}/_test/metrics`)).json() as ServerMetrics
      expect(finalMetrics.http.postDocumentEdit).toBe(1)
      expect(cutTriggered).toBe(true)
      expect(firstReceiptDelayed).toBe(true)
      expect(receipts.statuses()).toEqual([200])
      expect(finalMetrics.http.getPendingStream).toBe(1)
      expect(finalMetrics.http.getChat).toBeGreaterThanOrEqual(1)
      expect(finalMetrics.http.postStopStream).toBe(0)
      expect(finalMetrics.counts).toEqual({ engine: 1, usage: 1, quota: 1 })
      expect(finalMetrics.currentOriginalHash).toBe(originalHash)
      expect(idleEvents.length).toBe(1)
    } finally {
      await stopHarness(proc)
    }
  }, 30_000)

  it("pre-start transport drop + transient receipt error still recovers automatically with 1 POST, 1 execution, zero idle gap, and blocks double-launch", async () => {
    const { proc, info } = harness
    try {
      const { apiClient, useDocumentEditorChat } = await loadClientModules(info.origin, info.token)
      const receipts = observeReceipts(info, "idem-prestart-1")

      const uploadRes = await realFetch(`${info.origin}/_test/upload-fictitious`, { method: "POST" })
      const { fileId, originalHash } = await uploadRes.json() as { fileId: string; originalHash: string }
      await realFetch(`${info.origin}/_test/hold`, { method: "POST" })

      // Drop client fetch with a TypeError BEFORE returning the SSE Response (so `start` never arrives),
      // AFTER the isolated server has already admitted the POST and entered `beforeEdit`.
      // Also fail the first receipt GET with a transient network error to verify retry resilience.
      let droppedPreStart = false
      let failedFirstPoll = false
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (!droppedPreStart && init?.method === "POST" && url.endsWith("/ai/document-edit")) {
          droppedPreStart = true
          // Fire the real POST, wait until server admits it, then simulate client TCP reset before any SSE frame arrives.
          const realRespPromise = receipts.request(input, init)
          await realFetch(`${info.origin}/_test/wait-before-edit`)
          void realRespPromise.then((r) => r.body?.cancel().catch(() => {})).catch(() => {})
          throw new TypeError("TCP reset before SSE start frame")
        }
        if (droppedPreStart && !failedFirstPoll && url.includes("/document-edit/receipt")) {
          failedFirstPoll = true
          throw new TypeError("transient network blip on first recovery poll")
        }
        return receipts.request(input, init)
      }) as typeof fetch

      const idleEvents: number[] = []
      const onRecoveryCompleted = vi.fn()
      const view = renderHook(() => {
        const [currentChat, setCurrentChat] = React.useState<any>({
          id: info.chatId, title: "PreStartCut", userId: "owner", model: "gpt-6-luna", messages: [],
          createdAt: "2026-12-18T00:00:00Z", updatedAt: "2026-12-18T00:00:00Z",
        })
        const selectChat = React.useCallback(async (chatId: string) => {
          const data = await apiClient.getChat(chatId)
          setCurrentChat((prev: any) => (
            prev?.id === chatId
              ? { ...prev, messages: (data.chat?.messages || []).map((m: any) => ({ ...m, files: typeof m.files === "string" ? JSON.parse(m.files) : (m.files || []) })) }
              : prev
          ))
        }, [])
        const markIdle = React.useCallback(() => { idleEvents.push(Date.now()) }, [])
        const editor = useDocumentEditorChat({
          currentChat, setCurrentChat, userId: "owner", selectedModel: "gpt-6-luna", selectProvider: "OpenAI",
          selectChat, markBusy: vi.fn(), markIdle, notify: vi.fn(), onRecoveryCompleted, recoveryPollMs: 50,
        })
        return { ...editor, currentChat }
      })

      // Finish the passive GET before exercising this case. A new foreground
      // edit can cancel that GET before it ever reaches the HTTP listener.
      await waitFor(() => expect(view.result.current.isRecoveryChecking).toBe(false), { timeout: 5000 })

      let running!: Promise<boolean>
      act(() => {
        running = view.result.current.start(
          "Cambia la segunda aparición de «alta» por «media».",
          [{ id: fileId, name: "Recuperacion_Ficticia.docx" }],
          "idem-prestart-1",
        )
      })

      // The first attempted read failed in transit. A fresh GET must
      // confirm the active turn before the held engine is released.
      await waitFor(() => {
        expect(droppedPreStart).toBe(true)
        expect(failedFirstPoll).toBe(true)
        expect(receipts.statuses()).toContain(202)
        expect(view.result.current.currentChat.messages[1]?.documentEditMeta?.recovered).toBe(true)
      }, { timeout: 6000 })

      // Still busy (zero premature idle gap) and double-launch is blocked locally without a 2nd POST!
      expect(idleEvents.length).toBe(0)
      await act(async () => {
        await expect(
          view.result.current.start("Intento duplicado", [{ id: fileId, name: "Recuperacion_Ficticia.docx" }], "idem-prestart-dup"),
        ).rejects.toThrow(/edición de documento en curso/i)
      })

      // Single assistant bubble (matched by streamId, not duplicated!).
      expect(view.result.current.currentChat.messages.filter((m: any) => m.role === "ASSISTANT")).toHaveLength(1)

      await act(async () => {
        await realFetch(`${info.origin}/_test/release`, { method: "POST" })
        await running
      })
      expect(receipts.statuses().at(-1)).toBe(200)
      expect(receipts.statuses().filter(status => status === 200)).toHaveLength(1)

      await waitFor(() => {
        expect(onRecoveryCompleted).toHaveBeenCalledWith(info.chatId)
        expect(idleEvents.length).toBe(1)
      }, { timeout: 8000 })

      const finalMetrics = await (await realFetch(`${info.origin}/_test/metrics`)).json() as ServerMetrics
      expect(finalMetrics.http.postDocumentEdit).toBe(1)
      expect(finalMetrics.http.postStopStream).toBe(0)
      expect(finalMetrics.http.getPendingStream).toBe(1)
      expect(finalMetrics.http.getChat).toBeGreaterThanOrEqual(1)
      expect(finalMetrics.counts).toEqual({ engine: 1, usage: 1, quota: 1 })
      expect(finalMetrics.currentOriginalHash).toBe(originalHash)
      expect(view.result.current.currentChat.messages.filter((m: any) => m.role === "ASSISTANT")).toHaveLength(1)
      expect(view.result.current.currentChat.messages[1].files).toHaveLength(1)
      const dl = await realFetch(`${info.origin}${view.result.current.currentChat.messages[1].files[0].downloadUrl}`, {
        headers: { authorization: `Bearer ${info.token}` },
      })
      expect(dl.status).toBe(200)
      const inspected = await (await realFetch(`${info.origin}/_test/inspect-docx`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array(await dl.arrayBuffer()),
      })).json() as { xml: string; paragraphs: string[] }
      expect(inspected.paragraphs).toContain("Prioridad alta con alerta media en el turno.")
      expect(inspected.paragraphs).toContain("Referencia externa: alta.")
    } finally {
      await stopHarness(proc)
    }
  }, 30_000)

  it("negative control: offline pre-start failure that never reached server confirms absence read-only, surfaces error, preserves original, and sends 0 retries", async () => {
    const { proc, info } = harness
    try {
      const { apiClient, useDocumentEditorChat } = await loadClientModules(info.origin, info.token)
      const receipts = observeReceipts(info, "idem-offline-1")
      const uploadRes = await realFetch(`${info.origin}/_test/upload-fictitious`, { method: "POST" })
      const { fileId, originalHash } = await uploadRes.json() as { fileId: string; originalHash: string }

      let posts = 0
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (init?.method === "POST" && url.endsWith("/ai/document-edit")) {
          posts += 1
          throw new TypeError("offline before POST reached server")
        }
        return receipts.request(input, init)
      }) as typeof fetch

      const idleEvents: number[] = []
      const notify = vi.fn()
      const onRecoveryCompleted = vi.fn()
      const view = renderHook(() => {
        const [currentChat, setCurrentChat] = React.useState<any>({
          id: info.chatId, title: "Offline", userId: "owner", model: "gpt-6-luna", messages: [],
          createdAt: "2026-12-18T00:00:00Z", updatedAt: "2026-12-18T00:00:00Z",
        })
        const selectChat = React.useCallback(async () => {}, [])
        const editor = useDocumentEditorChat({
          currentChat, setCurrentChat, userId: "owner", selectedModel: "gpt-6-luna", selectProvider: "OpenAI",
          selectChat, markBusy: vi.fn(), markIdle: () => { idleEvents.push(Date.now()) }, notify, onRecoveryCompleted, recoveryPollMs: 50,
        })
        return { ...editor, currentChat }
      })

      // Finish the passive GET before exercising this case. A new foreground
      // edit can cancel that GET before it ever reaches the HTTP listener.
      await waitFor(() => expect(view.result.current.isRecoveryChecking).toBe(false), { timeout: 5000 })

      await act(async () => {
        await view.result.current.start(
          "Cambia solo la primera aparición de «alta» por «media».",
          [{ id: fileId, name: "Recuperacion_Ficticia.docx" }],
          "idem-offline-1",
        )
      })

      await waitFor(() => {
        expect(idleEvents.length).toBe(1)
        expect(notify).toHaveBeenCalledTimes(1)
      }, { timeout: 6000 })

      expect(onRecoveryCompleted).not.toHaveBeenCalled()
      const finalMetrics = await (await realFetch(`${info.origin}/_test/metrics`)).json() as ServerMetrics
      expect(finalMetrics.http.postDocumentEdit).toBe(0)
      expect(posts).toBe(1)
      // Only the initial discovery and bounded exact receipt checks. Nothing
      // authorizes replaying the write or treating a different answer as this one.
      expect(finalMetrics.http.getPendingStream).toBe(1)
      expect(receipts.statuses()).toEqual([404, 404, 404, 404])
      expect(finalMetrics.http.getChat).toBe(0)
      expect(finalMetrics.messages).toHaveLength(0)
      expect(finalMetrics.counts).toEqual({ engine: 0, usage: 0, quota: 0 })
      expect(finalMetrics.currentOriginalHash).toBe(originalHash)
      expect(view.result.current.currentChat.messages[1].content).toContain("No pude confirmar la edición")
    } finally {
      await stopHarness(proc)
    }
  }, 30_000)
})
