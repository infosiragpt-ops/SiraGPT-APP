/**
 * Behaviour test (real ChatProvider + real lib/pending-messages): a failed
 * generate turn has ONE retry path. After a retryable failure the durable
 * draft replays automatically — unless the user already took over with
 * «Reintentar» (regenerate) or sent a newer message; then the old key is
 * never POSTed again (no second answer to the same prompt, no out-of-order
 * answer).
 */
import React from 'react'
import { readFileSync } from "node:fs"
import ts from "typescript"
import { isActiveCatalogSelection } from "@/lib/chat/catalog-model"
import { extractChatDecisionRequestFromMessages } from "@/lib/chat-work-status"
import { sendReadingQuestion } from "@/lib/chat/send-reading-question"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { prepareReadingQuestion } from "@/lib/chat/reader-excerpts"
import { composerRevision, sameComposerRevision } from "@/lib/chat/composer-session"
import { installQueueDelivery } from "@/lib/chat/queue-confirmation"
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type StreamCall = {
  data: Record<string, any>
  onData: (chunk: string) => void
  onClose: () => void | Promise<void>
  onError: (error: Error) => void
}

const streamCalls: StreamCall[] = []
const streamBehaviour = vi.hoisted(() => ({
  next: [] as Array<'fail-retryable' | 'succeed'>,
}))

const probe = vi.hoisted(() => ({ ctx: null as any }))
const authState = vi.hoisted(() => ({
  user: { id: 'user-1', name: 'Ana', email: 'ana@example.com' },
  token: 'token-1',
  isAuthenticated: true,
}))

// Any apiClient method the provider touches resolves to {} unless a test
// sets it explicitly below.
const apiClientMock = vi.hoisted(() => new Proxy({} as Record<string, any>, {
  get(target, prop: string) {
    if (!(prop in target)) target[prop] = vi.fn(async () => ({}))
    return target[prop]
  },
}))

vi.mock('@/lib/auth-context-integrated', () => ({
  useAuth: () => authState,
}))

vi.mock('@/lib/api', () => ({ apiClient: apiClientMock }))

vi.mock('@/lib/background-streams-context', () => ({
  useBackgroundStreams: () => ({
    register: vi.fn(),
    appendChunk: vi.fn(),
    complete: vi.fn(),
    fail: vi.fn(),
    cancel: vi.fn(),
    get: vi.fn(() => undefined),
  }),
}))

vi.mock('@/lib/ai-service', () => ({
  aiService: { classifyIntent: vi.fn(async () => 'text') },
  buildProfessionalCapabilityPrompt: vi.fn(() => ''),
  isLightweightConversationalPrompt: vi.fn(() => false),
  shouldUseExistingDocumentFileContext: vi.fn(() => false),
}))

vi.mock('@/lib/dev-log', () => ({ devLog: vi.fn() }))

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}))

import { ChatProvider, useChat, useChatList } from '@/lib/chat-context-integrated'
import * as pending from '@/lib/pending-messages'
import { captureAuthSession, invalidateAuthSession, isAuthSessionCurrent } from '@/lib/authenticated-fetch'
import { GENERATE_ERROR_COPY } from '@/lib/generate-retry-policy'
import { toast } from 'sonner'
import { useComposerPrefill } from '@/hooks/use-composer-prefill'
import { useChatDraft } from '@/hooks/use-chat-draft'

const CHAT = { id: 'chat-1', userId: 'user-1', title: 'Chat', messages: [] as any[] }

let listLoading = false
let retryHistory: (() => void) | undefined
function Probe() {
  probe.ctx = useChat()
  const list = useChatList()
  listLoading = list.isLoadingChats
  retryHistory = list.retryChatList
  return null
}

function retryableTransportError(): Error {
  // Shape delivered by lib/api.ts after its own retry budget ran out.
  return Object.assign(new Error(GENERATE_ERROR_COPY.transport), {
    kind: 'transport',
    retryable: true,
    retryAfterMs: null,
  })
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function mount() {
  const view = render(
    <ChatProvider>
      <Probe />
    </ChatProvider>,
  )
  await flush(50)
  await act(async () => {
    probe.ctx.setCurrentChat({ ...CHAT, messages: [] })
  })
  await flush(10)
  return view
}

const MEDIA_HANDOFF = { id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Te aviso aquí.', metadata: {
  mediaDeliveryHandoff: 'md_delivery', transcriptionFileIds: ['video-1'], stoppedReason: 'media_delivery_handoff',
} }
const MEDIA_DELIVERED = { id: 'delivery-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Transcripción completa.', metadata: {
  source: 'media-delivery', mediaDelivery: 'md_delivery', transcriptionFileIds: ['video-1'], artifacts: [{ filename: 'transcripcion.txt' }],
} }
const mediaReads = () => apiClientMock.getChat.mock.calls.filter((args: any[]) => args[1]?.signal)

function postsFor(key: string): StreamCall[] {
  return streamCalls.filter((call) => call.data.idempotencyKey === key)
}

describe('ChatProvider: one retry path per failed turn', () => {
  it("keeps an authenticated legacy flat list without inventing an owner or a second page", async () => {
    const { userId: _owner, ...old } = CHAT
    apiClientMock.getChats = vi.fn().mockResolvedValueOnce({ chats: [old, { ...CHAT, id: "wrong", userId: "user-2" }] })
    await mount()
    expect(probe.ctx.chats).toEqual([old])
    expect(probe.ctx.hasMoreChats).toBe(false)
    await act(async () => { expect(await probe.ctx.loadMoreChats()).toBe("ignored") })
    expect(apiClientMock.getChats).toHaveBeenCalledOnce()
  })

  it("rejects missing owners even on page one of a paginated history", async () => {
    const { userId: _owner, ...old } = CHAT
    apiClientMock.getChats = vi.fn().mockResolvedValueOnce({
      chats: [
        { ...old, title: "No owner, same id" }, CHAT,
        { ...old, id: "orphan" }, { ...old, id: "null", userId: null },
        { ...CHAT, id: "wrong", userId: "user-2" },
      ],
      pagination: { page: 1, limit: 20, total: 5, pages: 1 },
    })
    await mount()
    expect(probe.ctx.chats).toEqual([CHAT])
    expect(probe.ctx.hasMoreChats).toBe(false)
  })

  it("serializes immediate page requests and filters duplicate, archived or cross-account rows", async () => {
    const late = Promise.withResolvers<any>()
    apiClientMock.getChats = vi.fn()
      .mockResolvedValueOnce({ chats: [CHAT, CHAT], pagination: { page: 1, pages: 2, limit: 20, total: 21 } })
      .mockReturnValue(late.promise)
    await mount()
    let first!: Promise<unknown>, duplicate!: Promise<unknown>
    await act(async () => {
      first = probe.ctx.loadMoreChats()
      duplicate = probe.ctx.loadMoreChats()
    })
    expect(apiClientMock.getChats).toHaveBeenCalledTimes(2)
    expect(probe.ctx.isLoadingMore).toBe(true)
    const extra = { ...CHAT, id: "extra" }
    await act(async () => {
      late.resolve({
        chats: [CHAT, extra, { ...extra, title: "duplicate" }, { ...CHAT, id: "not-here", userId: "user-2" },
          { ...CHAT, id: "hidden", isArchived: true }],
        pagination: { page: 2, pages: 2, limit: 20, total: 21 },
      })
      expect(await first).toBe("loaded")
      expect(await duplicate).toBe("ignored")
    })
    expect(probe.ctx.chats.map((c: any) => [c.id, c.title])).toEqual([[CHAT.id, CHAT.title], [extra.id, extra.title]])
    expect(probe.ctx.hasMoreChats).toBe(false)
    expect(probe.ctx.isLoadingMore).toBe(false)
  })

  it("keeps the cursor on a failed or mismatched continuation and retries the same page", async () => {
    const pagination = { page: 1, pages: 3, limit: 20, total: 41 }
    const unexpected = { ...CHAT, id: "unexpected" }
    apiClientMock.getChats = vi.fn()
      .mockResolvedValueOnce({ chats: [CHAT], pagination })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ chats: [unexpected], pagination: { ...pagination, page: 3 } })
      .mockResolvedValueOnce({ chats: [unexpected], pagination: { ...pagination, page: 2, limit: 10 } })
      .mockResolvedValueOnce({ chats: {}, pagination: { ...pagination, page: 2 } })
      .mockResolvedValueOnce({ chats: [{ ...CHAT, id: "ok" }], pagination: { ...pagination, page: 2 } })
    await mount()
    for (let n = 0; n < 4; n++) {
      await act(async () => { expect(await probe.ctx.loadMoreChats()).toBe("failed") })
      expect(probe.ctx.isLoadingMore).toBe(false)
      expect(probe.ctx.chats.map((c: any) => c.id)).toEqual([CHAT.id])
      expect(probe.ctx.pagination.page).toBe(1)
      expect(probe.ctx.hasMoreChats).toBe(true)
    }
    await act(async () => { expect(await probe.ctx.loadMoreChats()).toBe("loaded") })
    expect(probe.ctx.chats.map((c: any) => c.id)).toEqual([CHAT.id, "ok"])
    expect(apiClientMock.getChats.mock.calls.map(([p]: any) => p.page)).toEqual([1, 2, 2, 2, 2, 2])
  })

  it.each(["reset", "switch", "round-trip", "session"] as const)(
    "drops an obsolete continuation after %s, even if its GET resolves successfully", async reason => {
      const late = Promise.withResolvers<any>()
      const pagination = { page: 1, pages: 2, limit: 20, total: 21 }
      apiClientMock.getChats = vi.fn()
        .mockResolvedValueOnce({ chats: [CHAT], pagination })
        .mockReturnValueOnce(late.promise)
        .mockImplementation(async () => ({
          chats: [{ ...CHAT, id: "refreshed-" + authState.user.id, userId: authState.user.id }], pagination,
        }))
      const view = await mount()
      let first!: Promise<unknown>
      await act(async () => { first = probe.ctx.loadMoreChats() })
      if (reason === "reset") await act(async () => { probe.ctx.resetChats() })
      else if (reason === "session") invalidateAuthSession()
      else for (const id of reason === "switch" ? ["user-2"] : ["user-2", CHAT.userId]) {
        authState.user = { ...authState.user, id }
        view.rerender(<ChatProvider><Probe /></ChatProvider>)
        await flush(10)
        expect(probe.ctx.chats.map((c: any) => c.id)).toEqual(["refreshed-" + id])
      }
      await act(async () => {
        late.resolve({ chats: [{ ...CHAT, id: "too-late" }], pagination: { ...pagination, page: 2 } })
        expect(await first).toBe("ignored")
      })
      expect(probe.ctx.chats.map((c: any) => c.id))
        .toEqual([reason === "session" ? CHAT.id : "refreshed-" + authState.user.id])
      expect(probe.ctx.pagination.page).toBe(1)
      expect(probe.ctx.isLoadingMore).toBe(false)
    },
  )

  it.each(["success", "failure"])("keeps the new owner's first page loading after a stale %s", async outcome => {
    const old = Promise.withResolvers<any>()
    const current = Promise.withResolvers<any>()
    const row = { ...CHAT, id: "new-owner", userId: "user-2" }
    const pagination = { page: 1, pages: 2, limit: 20, total: 21 }
    apiClientMock.getChats = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const view = render(<ChatProvider><Probe /></ChatProvider>)
    await flush()
    expect(apiClientMock.getChats).toHaveBeenCalledOnce()
    authState.user = { ...authState.user, id: row.userId }
    view.rerender(<ChatProvider><Probe /></ChatProvider>)
    await flush()
    expect(apiClientMock.getChats).toHaveBeenCalledTimes(2)
    await act(async () => {
      if (outcome === "success") old.resolve({ chats: [CHAT], pagination })
      else old.reject(new Error("offline"))
    })
    expect(listLoading).toBe(true)
    expect(retryHistory).toBeUndefined()
    expect(probe.ctx.chats).toEqual([])
    expect(probe.ctx.pagination).toBeNull()
    await act(async () => { expect(await probe.ctx.loadMoreChats()).toBe("ignored") })
    await act(async () => { current.resolve({ chats: [row], pagination }) })
    expect(listLoading).toBe(false)
    expect(probe.ctx.chats).toEqual([row])
    expect(probe.ctx.pagination).toEqual(pagination)
    expect(apiClientMock.getChats.mock.calls).toEqual([[{ page: 1, limit: 20 }], [{ page: 1, limit: 20 }]])
  })

  it.each(["timeout", "bad page", "missing chats"])("retries a %s with one GET and distinguishes a real empty history", async reason => {
    const empty = { chats: [], pagination: { page: 1, pages: 0, limit: 20, total: 0 } }
    const next = Promise.withResolvers<any>()
    apiClientMock.getChats = vi.fn().mockImplementationOnce(async () => {
      if (reason === "timeout") throw new Error("timeout")
      if (reason === "bad page") return { chats: [CHAT], pagination: { ...empty.pagination, page: 2 } }
      return { pagination: empty.pagination }
    }).mockReturnValueOnce(next.promise)
    render(<ChatProvider><Probe /></ChatProvider>)
    await flush()
    expect(listLoading).toBe(false)
    expect(probe.ctx.chats).toEqual([])
    expect(retryHistory).toBeTypeOf("function")
    const retry = retryHistory!
    await act(async () => { retry(); retry() })
    expect(listLoading).toBe(true)
    expect(retryHistory).toBeUndefined()
    expect(apiClientMock.getChats.mock.calls).toEqual([[{ page: 1, limit: 20 }], [{ page: 1, limit: 20 }]])
    await act(async () => { next.resolve(empty) })
    expect(listLoading).toBe(false)
    expect(retryHistory).toBeUndefined()
    expect(probe.ctx.pagination).toEqual(empty.pagination)
    await act(async () => { retry() })
    expect(apiClientMock.getChats).toHaveBeenCalledTimes(2)
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
  })

  it("can reload page one explicitly after a timeout without sending a turn", async () => {
    const pagination = { page: 1, pages: 1, limit: 20, total: 1 }
    apiClientMock.getChats = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("timeout"), { status: 408 }))
      .mockResolvedValueOnce({ chats: [CHAT], pagination })
    render(<ChatProvider><Probe /></ChatProvider>)
    await flush()
    expect(listLoading).toBe(false)
    expect(probe.ctx.pagination).toBeNull()
    await act(async () => { expect(await probe.ctx.loadMoreChats()).toBe("ignored") })
    expect(apiClientMock.getChats).toHaveBeenCalledOnce()
    await act(async () => { probe.ctx.resetChats() })
    expect(probe.ctx.chats).toEqual([CHAT])
    expect(probe.ctx.pagination).toEqual(pagination)
    expect(apiClientMock.getChats.mock.calls).toEqual([[{ page: 1, limit: 20 }], [{ page: 1, limit: 20 }]])
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
  })

  it("keeps only the newest first-page response when refreshes complete in reverse", async () => {
    await mount()
    const old = Promise.withResolvers<any>()
    const pagination = { page: 1, pages: 1, limit: 20, total: 1 }
    apiClientMock.getChats = vi.fn().mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ chats: [{ ...CHAT, id: "latest" }], pagination })
    await act(async () => { probe.ctx.resetChats(); probe.ctx.resetChats() })
    expect(listLoading).toBe(false)
    await act(async () => {
      old.resolve({ chats: [{ ...CHAT, id: "stale-first" }], pagination })
      await old.promise
    })
    expect(probe.ctx.chats.map((c: any) => c.id)).toEqual(["latest"])
  })

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
    localStorage.clear()
    streamCalls.length = 0
    streamBehaviour.next = []
    probe.ctx = null
    authState.isAuthenticated = true
    authState.user.id = 'user-1'
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    apiClientMock.getAIModels = vi.fn(async () => ({
      models: [{ name: 'deepseek-v4-flash', provider: 'DeepSeek', type: 'TEXT' }],
    }))
    apiClientMock.getChats = vi.fn(async () => ({
      chats: [{ ...CHAT }],
      pagination: { page: 1, pages: 1, limit: 20, total: 1 },
    }))
    apiClientMock.getChat = vi.fn(async () => ({ chat: probe.ctx?.currentChat || { ...CHAT } }))
    apiClientMock.isGenerateTurnInFlight = vi.fn(() => false)
    apiClientMock.clearMessageById = vi.fn(async () => ({}))
    apiClientMock.generateAIStream = vi.fn(async (
      data: Record<string, any>,
      onData: StreamCall['onData'],
      onClose: StreamCall['onClose'],
      onError: StreamCall['onError'],
    ) => {
      streamCalls.push({ data, onData, onClose, onError })
      const behaviour = streamBehaviour.next.shift() || 'succeed'
      if (behaviour === 'fail-retryable') {
        onError(retryableTransportError())
        return
      }
      onData('respuesta')
      await onClose()
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function openTraceTurn(path: 'send' | 'regenerate' | 'edit' = 'send') {
    const view = await mount()
    if (path !== 'send') {
      await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [
        { id: 'turn-user', role: 'USER', content: 'Borrador', chatId: CHAT.id },
        { id: 'turn-assistant', role: 'ASSISTANT', content: 'Anterior', chatId: CHAT.id },
      ] }) })
    }
    const release = Promise.withResolvers<void>()
    const key = 'synthetic-trace-turn'
    apiClientMock.stopAIStream = vi.fn(async () => ({ stopped: true }))
    apiClientMock.generateAIStream.mockImplementationOnce(async (
      _data: unknown, onData: StreamCall['onData'], onClose: StreamCall['onClose'], fail: StreamCall['onError'],
      signal: AbortSignal, options: any,
    ) => {
      try {
        await release.promise
        if (signal.aborted) fail(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        else { onData('Final ficticio'); await onClose() }
      } finally {
        options.finish?.()
        options.onAgentEnd?.()
      }
    })
    let work!: Promise<unknown>
    await act(async () => {
      if (path === 'edit') work = probe.ctx.editAndRegenerate('turn-user', 'Revisión')
      else if (path === 'regenerate') work = probe.ctx.regenerateMessage('turn-assistant')
      else work = probe.ctx.addMessage('Prueba de actividad', [], CHAT, false, 'text', { idempotencyKey: key })
    })
    const [data, , , , signal, options] = apiClientMock.generateAIStream.mock.calls[0]
    const finish = () => act(async () => { release.resolve(); await work })
    const last = () => probe.ctx.currentChat?.messages?.at(-1)
    return { view, data, key, options, signal, last, finish }
  }

  it.each(["before", "away", "resolved", "ended", "stopped", "session", "mismatch"] as const)(
    "restores only the live project decision for the exact streaming chat (%s)", async when => {
      const other = { ...CHAT, id: "other-chat", title: "Other" }
      apiClientMock.getChats = vi.fn(async () => ({ chats: [CHAT, other] }))
      apiClientMock.getChat = vi.fn(async (id: string) => ({ chat: id === other.id ? other : CHAT }))
      const { options, last, finish } = await openTraceTurn()
      const permissionId = "6a854c38-d1b9-4656-9eaf-b0fe6289c360"
      const call = { id: "edit-one", blockIndex: 0, name: "project_write", permissionId }
      const descriptor = { permissionId, chatId: when === "mismatch" ? other.id : CHAT.id,
        projectId: "project-1", path: "app.js", revision: "a".repeat(64), output: "b".repeat(64), bytes: 13 }
      const show = () => act(async () => {
        options.onAgentActivity()
        options.onAgentEvent({ ...call, type: "permission_request", seq: 1,
          args: JSON.stringify({ ...descriptor, after: "contenido omitido" }), humanDescription: "contenido omitido" })
      })
      const current = () => extractChatDecisionRequestFromMessages(probe.ctx.currentChat.messages, probe.ctx.currentChat.id)
      const go = (id: string) => act(async () => { await probe.ctx.selectChat(id) })
      const placeholder = last().id
      if (when !== "away" && when !== "mismatch") {
        await show()
        expect(current()?.projectReview).toEqual(descriptor)
      }
      if (when === "stopped") await act(async () => { probe.ctx.stopStreaming() })
      await go(other.id)
      expect(probe.ctx.currentChat.id).toBe(other.id)
      expect(current()).toBeNull()
      if (when === "away" || when === "mismatch") await show()
      if (when === "resolved") await act(async () => {
        options.onAgentEvent({ ...call, type: "permission_resolved", seq: 2, decision: "allow" })
      })
      if (when === "ended") await act(async () => { options.onAgentEnd() })
      if (when === "session") invalidateAuthSession()
      expect(current()).toBeNull()
      await go(CHAT.id)
      expect(probe.ctx.currentChat.id).toBe(CHAT.id)
      if (when === "before" || when === "away") {
        expect(last().id).toBe(placeholder)
        expect(last().agentRun.status).toBe("waiting_approval")
        expect(current()?.projectReview).toEqual(descriptor)
        expect(JSON.stringify(last())).not.toContain("contenido omitido")
        expect(current()?.questions[0].options.map(option => option.id)).toEqual(["allow", "deny"])
      } else expect(current()).toBeNull()
      expect(JSON.stringify(probe.ctx.chats)).not.toContain(permissionId)
      expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(permissionId)
      await finish()
      expect(current()).toBeNull()
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    },
  )

  it.each(['empty', 'pending', 'visible'] as const)(
    'Stop settles the trace before the first answer token and never reopens it (%s)', async mode => {
      const { data, key, options, signal, last, finish } = await openTraceTurn()
      if (mode !== 'empty') {
        await act(async () => {
          options.onReasoning('Paso recibido')
          options.onAgentEvent({ type: 'tool_executing', id: 'one', name: 'read_file', blockIndex: 0, seq: 1 })
        })
        await flush(mode === 'visible' ? 90 : 1)
      }
      if (mode === 'visible') {
        expect(last().reasoningStreaming).toBe(true)
        await act(async () => options.onReasoning(' segundo'))
      }
      await act(async () => { probe.ctx.stopStreaming(); probe.ctx.stopStreaming() })
      const stopped = last()
      expect(signal.aborted).toBe(true)
      expect(stopped).toMatchObject({ role: 'ASSISTANT', reasoningStreaming: false, metadata: { stoppedByUser: true } })
      if (mode !== 'empty') {
        expect(stopped.agentRun.status).toBe('interrupted')
        expect(stopped.agentSteps.map((step: any) => step.status)).toEqual(['interrupted'])
      }
      // A suspended transport can outlive both Stop and the old 80 ms batch.
      await flush(120)
      expect(last().reasoningStreaming).toBe(false)
      expect(last().reasoning).toBe(stopped.reasoning)
      await act(async () => {
        options.onReasoning('Privado tardío')
        options.onToolCall({ index: 0, name: 'late', argsDelta: 'late' })
        options.onReasoningDone(987)
      })
      await finish()
      window.dispatchEvent(new Event('online'))
      await flush(120_000)
      expect(last().reasoningStreaming).toBe(false)
      expect(last().reasoning).toBe(stopped.reasoning)
      expect(last().reasoningToolCalls).toBeUndefined()
      expect(last().metadata.stoppedByUser).toBe(true)
      expect(probe.ctx.isStreaming).toBe(false)
      expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toBeUndefined()
      expect(apiClientMock.stopAIStream).toHaveBeenCalledExactlyOnceWith(data.streamId, CHAT.id, 'chat', key)
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    },
  )

  it.each(['edit', 'regenerate'] as const)('Stop disarms the trace timer during %s', async path => {
    const { data, options, signal, last, finish } = await openTraceTurn(path)
    expect(data.regenerate).toBe(true)
    await act(async () => { options.onReasoning('Un paso'); options.onToolCall({ index: 0, argsDelta: 'primero' }) })
    await act(async () => {
      options.onToolCall({ index: 0, argsDelta: 'segundo' })
      probe.ctx.stopStreaming()
    })
    const snapshot = last()
    expect(signal.aborted).toBe(true)
    await flush(100)
    await finish()
    expect(last()).toMatchObject({ reasoningStreaming: false, metadata: { stoppedByUser: true } })
    expect(last().reasoning).toBe(snapshot.reasoning)
    expect(last().reasoningToolCalls).toEqual(snapshot.reasoningToolCalls)
    expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    expect(apiClientMock.stopAIStream).toHaveBeenCalledOnce()
  })

  it.each(['close', 'reasoning_done'] as const)(
    'closing a trace flushes all accepted fragments once and keeps tool snapshots immutable (%s)', async mode => {
      const { options, last, finish } = await openTraceTurn()
      await act(async () => {
        options.onReasoning('Primer paso')
        options.onToolCall({ index: 0, name: 'first', argsDelta: 'inicio' })
      })
      const initial = last().reasoningToolCalls
      await act(async () => {
        for (let i = 0; i < 1024; i++) options.onToolCall({ index: 0, argsDelta: 'x' })
      })
      expect(initial[0].args).toBe('inicio')
      expect(last().reasoningToolCalls).toBe(initial)
      await flush(90)
      expect(last().reasoningStreaming).toBe(true)
      expect(last().reasoningToolCalls[0].args).toBe('inicio' + 'x'.repeat(1024))
      await act(async () => {
        options.onReasoning(' y fin')
        options.onToolCall({ index: 1, name: 'second', argsDelta: 'otro' })
        options.onToolCall({ index: 0, argsDelta: 'fin' })
        if (mode === 'reasoning_done') options.onReasoningDone(123)
      })
      if (mode === 'reasoning_done') {
        expect(last().reasoningDurationMs).toBe(123)
        expect(last().reasoningStreaming).toBe(false)
        await act(async () => options.onToolCall({ index: 1, argsDelta: ' final' }))
        await flush(90)
        expect(last().reasoningStreaming).toBe(false)
      }
      await finish()
      await act(async () => {
        options.onReasoning('No se agrega')
        options.onToolCall({ index: 1, argsDelta: 'tardío' })
        options.onReasoningDone(777)
      })
      await flush(100)
      expect(last()).toMatchObject({
        reasoning: 'Primer paso y fin', reasoningStreaming: false, content: 'Final ficticio',
        reasoningToolCalls: [
          { index: 0, name: 'first', args: 'inicio' + 'x'.repeat(1024) + 'fin' },
          { index: 1, name: 'second', args: mode === 'reasoning_done' ? 'otro final' : 'otro' },
        ],
      })
      expect(last().reasoningDurationMs).toBe(mode === 'reasoning_done' ? 123 : undefined)
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    },
  )

  it.each(['chat', 'account', 'new-session'] as const)(
    'a pending trace cannot cross the chat or session boundary (%s)', async mode => {
      const { view, options, last, finish } = await openTraceTurn()
      const sameMessageId = last().id
      await act(async () => { options.onReasoning('Paso de la sesión anterior') })
      if (mode === 'account') {
        authState.user = { ...authState.user, id: 'user-2' }
        view.rerender(<ChatProvider><Probe /></ChatProvider>)
      }
      if (mode === 'new-session') invalidateAuthSession()
      // Simulate restored placeholder IDs, even in another session of the same account.
      const chat = { ...CHAT, id: mode === 'chat' ? 'new-chat' : CHAT.id, userId: authState.user.id,
        messages: [{ id: sameMessageId, role: 'ASSISTANT', content: 'Otra visita' }] }
      await act(async () => { probe.ctx.setCurrentChat(chat) })
      await flush(90)
      await act(async () => {
        options.onToolCall({ index: 0, name: 'late', argsDelta: 'otro usuario' })
        options.onAgentEvent({ type: 'tool_executing', id: 'late', name: 'read_file', blockIndex: 0, seq: 1 })
        options.onReasoningDone(100)
        options.onActivity('Otra actividad')
      })
      expect(last()).toEqual(chat.messages[0])
      await act(async () => { probe.ctx.setCurrentChat(null) })
      await finish()
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    },
  )

  it('a message that is sent takes only its own files, never those of the next one', async () => {
    await mount()
    const draft = { id: 'draft-upload', name: 'borrador.xlsx', uploading: true }
    await act(async () => { probe.ctx.setUploadedFiles([draft]) })
    await act(async () => {
      await probe.ctx.addMessage('GitHub conectado. Retoma la tarea pendiente.', [], { ...CHAT }, false, 'text')
    })
    expect(probe.ctx.uploadedFiles).toEqual([draft])
    expect(streamCalls).toHaveLength(1)
    expect(JSON.stringify(streamCalls[0].data)).not.toContain('draft-upload')
  })

  it('protects an active tool turn against lease expiry before any token or transport error', async () => {
    await mount()
    let key = ''
    apiClientMock.generateAIStream.mockImplementationOnce(async (data: any, _paint: any, _close: any, fail: any, _signal: any, options: any) => {
      key = data.idempotencyKey
      options.onAgentActivity()
      expect(pending.getTurn(CHAT.id, key, 'user-1')).toMatchObject({
        terminalKind: 'agent_started', retryPolicy: 'manual',
      })
      fail(Object.assign(retryableTransportError(), { agentActivity: true, retryable: false }))
      options.onAgentEnd()
    })
    await act(async () => {
      await probe.ctx.addMessage('Editar mi documento', [], { ...CHAT, messages: [] }, false, 'text')
    })
    expect(key).toBeTruthy()
    expect(pending.getTurn(CHAT.id, key, 'user-1')).toMatchObject({ retryPolicy: 'manual' })
    await flush(120_000)
    expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
  })

  it.each(['conflict', 'unconfirmed', 'turn_in_progress', 'activity'] as const)(
    'the keyboard action cannot start a second POST or delete messages after %s', async kind => {
      await mount()
      let key = ''
      apiClientMock.generateAIStream.mockImplementationOnce(async (data: any, _paint: any, _close: any, fail: any) => {
        key = data.idempotencyKey
        fail(Object.assign(retryableTransportError(), {
          retryable: false, kind: kind === 'activity' ? 'transport' : kind, agentActivity: kind === 'activity',
        }))
      })
      await act(async () => { await probe.ctx.addMessage('Revisa mi archivo', [], { ...CHAT }, false, 'text') })
      const chat = probe.ctx.currentChat
      const last = chat.messages.at(-1)
      expect(last.turnReview?.mode).toBe(kind === 'conflict' ? 'blocked' : 'history')
      expect(pending.getTurn(CHAT.id, key, 'user-1')?.retryPolicy).toBe('manual')
      const waiting = Promise.withResolvers<any>()
      apiClientMock.getChat = vi.fn(() => waiting.promise)
      let first: Promise<void> | undefined
      await act(async () => {
        first = probe.ctx.regenerateLastMessage()
        await probe.ctx.regenerateMessage(last.id)
      })
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(kind === 'conflict' ? 0 : 1)
      const question = { id: 'q', role: 'USER', chatId: CHAT.id, content: 'Revisa mi archivo', metadata: { idempotencyKey: key } }
      const answer = { ...question, id: 'a', role: 'ASSISTANT', content: 'Revisado' }
      const after = { ...question, metadata: {}, id: 'later', content: 'otra consulta' }
      await act(async () => {
        probe.ctx.setCurrentChat({ ...chat, messages: [...chat.messages, after] })
      })
      await act(async () => {
        waiting.resolve({ chat: { ...CHAT, userId: 'user-1', messages: [question, answer] } })
        await first
      })
      const messages = probe.ctx.currentChat.messages
      expect(messages).toHaveLength(3)
      expect(messages[1]).toEqual(kind === 'conflict' ? last : answer)
      expect(messages[2]).toEqual(after)
      if (kind !== 'conflict') expect(pending.getTurn(CHAT.id, key, 'user-1')).toBeUndefined()
      await flush(120_000)
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    },
  )

  it.each(['queued', 'accepted'] as const)('keeps one reviewable optimistic pair after a lost reply (%s)', async mode => {
    const key = 'chat-send-live-pair'
    const metadata = JSON.stringify({ idempotencyKey: key })
    const timestamp = '2026-10-24T16:00:00.000Z'
    const prompt = 'Responde con una frase'
    const question = { id: 'msg-user-1', chatId: CHAT.id, timestamp, role: 'USER' as const, content: prompt, metadata, files: [] }
    const placeholder = { id: 'msg-assistant-processing-1', chatId: CHAT.id, timestamp, role: 'ASSISTANT' as const, content: '', metadata }
    const optimisticTurn = { userMessageId: question.id, assistantMessageId: placeholder.id }
    const otherKey = JSON.stringify({ idempotencyKey: 'prior-key' })
    const previous = [
      { ...question, id: 'earlier-user', metadata: otherKey },
      { ...placeholder, id: 'earlier-answer', metadata: otherKey, content: 'Respuesta anterior' },
    ]
    const before = { ...CHAT, messages: previous }
    const other = { ...CHAT, id: 'other-chat', messages: [question, placeholder].map(row =>
      ({ ...row, chatId: 'other-chat', metadata: otherKey })) }
    apiClientMock.getChats.mockResolvedValue({ chats: [before, other], pagination: { page: 1, pages: 1, limit: 20, total: 2 } })
    await mount()
    // The real composer has already painted these two rows. It passes the
    // pre-paint chat object and skipUserMessage=true to the stream provider.
    await act(async () => probe.ctx.setCurrentChat({ ...CHAT, messages: [...previous, question, placeholder] }))
    const queued = mode === 'queued'
    apiClientMock.generateAIStream.mockImplementationOnce(async (
      _data: unknown, _paint: unknown, _done: unknown, fail: StreamCall['onError'], _signal: unknown, options: any,
    ) => {
      if (!queued) options.onTurnAccepted()
      fail(retryableTransportError())
    })
    await act(async () => {
      expect(await probe.ctx.addMessage(prompt, [], before, true, 'text', {
        idempotencyKey: key, fromComposerQueue: queued, optimisticTurn,
      })).toBe(false)
    })
    expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    expect(apiClientMock.generateAIStream.mock.calls[0][0]).not.toHaveProperty('optimisticTurn')
    expect(probe.ctx.chats.find((chat: any) => chat.id === other.id)).toEqual(other)
    expect(pending.getTurn(CHAT.id, key, CHAT.userId)?.retryPolicy).not.toBe('automatic')
    const history = { ...CHAT, model: 'text', createdAt: timestamp, updatedAt: timestamp, messages: [
      ...previous, { ...question, id: 'stored-user' },
      { ...placeholder, id: 'stored-reply', content: 'Respuesta confirmada' }] }
    const current = probe.ctx.currentChat
    const cached = probe.ctx.chats.find((chat: any) => chat.id === CHAT.id)
    const item = { id: 'queued-1', ownerId: CHAT.userId, chatId: CHAT.id, msg: prompt, files: [], idempotencyKey: key,
      createdAt: timestamp, paused: true as const, dispatching: true as const }
    for (const chat of [current, cached]) {
      expect(chat.messages.slice(0, 2)).toEqual(previous)
      expect(chat.messages.slice(2).map((row: any) => row.role)).toEqual(['USER', 'ASSISTANT'])
      expect(chat.messages[2]).toMatchObject({ chatId: CHAT.id, content: prompt })
      expect(installQueueDelivery(chat, item, { history, q: 2, a: 3 })?.messages).toEqual(history.messages)
    }
    const failed = current.messages[3]
    expect(failed.turnReview?.mode).toBe('history')
    apiClientMock.getChat.mockClear()
    apiClientMock.getChat.mockResolvedValue({ chat: history })
    await act(async () => { await probe.ctx.regenerateMessage(failed.id) })
    expect(apiClientMock.getChat).toHaveBeenCalledOnce()
    expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, {
      signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true,
    })
    expect(probe.ctx.currentChat.messages).toEqual(history.messages)
    expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
  })

  it.each(['different chat', 'different key'] as const)('never claims another optimistic pair with matching display IDs (%s)', async scope => {
    await mount()
    const id = scope === 'different chat' ? 'other-chat' : CHAT.id
    const key = 'candidate-turn'
    const metadata = JSON.stringify({ idempotencyKey: scope === 'different key' ? 'unrelated' : key })
    const prompt = 'Responde con una frase'
    const optimisticTurn = { userMessageId: 'msg-user-1', assistantMessageId: 'msg-assistant-processing-1' }
    const messages = [
      { id: optimisticTurn.userMessageId, chatId: id, metadata, role: 'USER', content: prompt },
      { id: optimisticTurn.assistantMessageId, chatId: id, metadata, role: 'ASSISTANT', content: '' },
    ]
    await act(async () => probe.ctx.setCurrentChat({ ...CHAT, id, messages }))
    streamBehaviour.next = ['fail-retryable']
    await act(async () => {
      await probe.ctx.addMessage(prompt, [], CHAT, true, 'text', { idempotencyKey: key, fromComposerQueue: true, optimisticTurn })
    })
    expect(probe.ctx.currentChat.id).toBe(id)
    expect(probe.ctx.currentChat.messages.filter((row: any) => messages.some(m => m.id === row.id))).toEqual(messages)
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
  })

  it.each(['existing', 'new'])('keeps the composer as the only retry owner in a chat (%s)', async target => {
    const view = await mount()
    const key = 'chat-send-queued'
    const input = { fromComposerQueue: true, idempotencyKey: key, initialIntent: 'text' }
    streamBehaviour.next = ['fail-retryable', 'succeed']
    apiClientMock.createChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [] } }))
    await act(async () => {
      const result = target === 'existing'
        ? await probe.ctx.addMessage('Hola', [], { ...CHAT, messages: [] }, false, 'text', input)
        : await probe.ctx.createNewChat('text', 'Hola', [], input)
      expect(result).toBeFalsy()
    })
    expect(streamCalls).toHaveLength(1)
    expect(postsFor(key)).toHaveLength(1)
    expect(streamCalls[0].data).not.toHaveProperty('fromComposerQueue')
    expect(apiClientMock.generateAIStream.mock.calls[0][5].fromComposerQueue).toBe(true)
    if (target === 'new') {
      expect(apiClientMock.createChat).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: key }), { fromComposerQueue: true })
    }
    expect(pending.getTurn(CHAT.id, key, 'user-1')?.retryPolicy).not.toBe('automatic')
    const errors = probe.ctx.currentChat.messages.filter((m: any) => m.role === 'ASSISTANT' && m.error)
    expect(errors).toHaveLength(1)
    expect(errors[0].contextRetry).toBeUndefined()
    expect(errors[0].turnReview?.mode).toBe('history')
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, userId: 'user-1', messages: [] } })
    apiClientMock.getChat.mockClear()
    await act(async () => { await probe.ctx.regenerateMessage(errors[0].id) })
    expect(apiClientMock.getChat).toHaveBeenCalledOnce()
    expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, {
      signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true,
    })
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    expect(streamCalls).toHaveLength(1)
    view.unmount()
    await mount()
    window.dispatchEvent(new Event('online'))
    await flush(pending.TURN_LEASE_TTL_MS + 65_000)
    expect(streamCalls).toHaveLength(1)
  })

  it.each(['completed', 'failed', 'cancelled', 'interrupted', 'stopped', 'unfinished', 'unknown', 'no-text'])(
    'does not acknowledge a queued run merely because its live connection closed (%s)', async outcome => {
      await mount()
      const key = 'chat-send-terminal'
      apiClientMock.generateAIStream.mockImplementationOnce(async (_data: any, paint: any, close: any, _fail: any, _signal: any, options: any) => {
        if (outcome !== 'no-text') {
          options.onAgentActivity()
          paint('Se actualizó un archivo.')
          if (outcome === 'stopped') options.onTurnStopped()
          else if (outcome !== 'unfinished') options.onAgentEvent({
            type: 'agent_done', seq: 4, steps: 3, errors: 0, toolCalls: 1, status: outcome,
            stoppedReason: outcome === 'failed' ? 'model_error' : undefined,
          })
        }
        await close()
      })
      await act(async () => {
        const delivered = await probe.ctx.addMessage('Prepara una tabla.', [], { ...CHAT }, false, 'text', {
          idempotencyKey: key, fromComposerQueue: true,
        })
        expect(delivered).toBe(outcome === 'completed')
      })
      await flush(10_000)
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
      expect(pending.getTurn(CHAT.id, key, 'user-1')).toBeFalsy()
    })

  it('a message that waited while another chat was open leaves with the model and effort it was written with', async () => {
    const models = [{ name: 'deepseek-v4-flash', provider: 'DeepSeek', type: 'TEXT' }, { name: 'claude-opus-5', provider: 'Anthropic', type: 'TEXT' }]
    apiClientMock.getAIModels = vi.fn(async () => ({ models }))
    await mount()
    const leave = async (written: object) => {
      apiClientMock.generateAIStream.mockClear()
      await act(async () => { await probe.ctx.addMessage('Resume el informe.', [], { ...CHAT }, false, undefined, { idempotencyKey: 'chat-send-waited', fromComposerQueue: true, ...written }) })
      const { provider, model, reasoningEffort } = apiClientMock.generateAIStream.mock.calls[0][0]
      return [provider, model, reasoningEffort]
    }
    const [, picked, effort] = await leave({})
    expect(picked).toBe('deepseek-v4-flash')
    expect(await leave({ model: 'claude-opus-5', effort: 'high' })).toEqual(['Anthropic', 'claude-opus-5', 'high'])
    // The picker belongs to the chat on screen, and one that is no longer offered cannot answer.
    expect(probe.ctx.selectedModel).toBe('deepseek-v4-flash')
    expect(await leave({ model: 'retired', effort: 'high' })).toEqual(['DeepSeek', 'deepseek-v4-flash', effort])
  })

  it.each(['exact', 'foreign-owner', 'foreign-chat', 'wrong-key', 'task', 'different-prompt', 'deleted', 'partial', 'failed', 'stopped', 'duplicate-answer'])(
    'only confirms a queued turn from its own persisted pair (%s)', async variant => {
      await mount()
      const key = 'chat-send-check'
      let confirmed: boolean | undefined
      apiClientMock.generateAIStream.mockImplementationOnce(async (data: any, _paint: any, close: any, fail: any, _signal: any, options: any) => {
        const meta = { idempotencyKey: key, streamId: data.streamId }
        const chat = {
          ...CHAT, id: variant === 'foreign-chat' ? 'other' : CHAT.id, userId: variant === 'foreign-owner' ? 'peer' : 'user-1',
          messages: [
            { id: 'q', chatId: CHAT.id, role: 'USER', content: variant === 'different-prompt' ? 'Otra' : 'Hola', metadata: meta },
            { id: 'a', chatId: CHAT.id, role: 'ASSISTANT', content: 'Respuesta',
              isStreaming: variant === 'partial',
              agentMetadata: variant === 'failed' ? { status: 'failed' } : null,
              deletedAt: variant === 'deleted' ? new Date().toISOString() : null,
              metadata: { ...meta, ...(variant === 'wrong-key' ? { idempotencyKey: 'other' } : {}),
                ...(variant === 'stopped' ? { stoppedByUser: true } : {}),
                ...(variant === 'task' ? { source: 'agent-task', taskId: 'elsewhere' } : {}) } },
            ...(variant === 'duplicate-answer' ? [{ id: 'a2', chatId: CHAT.id, role: 'ASSISTANT', content: 'Respuesta', metadata: meta }] : []),
          ],
        }
        apiClientMock.getChat.mockResolvedValue({ chat })
        confirmed = await options.tryRecoverPersistedTurn({ attempts: 1 })
        if (confirmed) await close()
        else fail(retryableTransportError())
      })
      await act(async () => {
        const delivered = await probe.ctx.addMessage('Hola', [], { ...CHAT }, false, 'text', {
          idempotencyKey: key, fromComposerQueue: true,
        })
        expect(delivered).toBe(variant === 'exact')
      })
      expect(confirmed).toBe(variant === 'exact')
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
      expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, { cache: 'no-store', readOnly: true })
    },
  )

  it('refuses a queued turn with no stable key before starting a chat or a generation', async () => {
    await mount()
    apiClientMock.createChat = vi.fn()
    const options = { fromComposerQueue: true }
    await act(async () => {
      expect(await probe.ctx.addMessage('Hola', [], { ...CHAT }, false, 'text', options)).toBe(false)
      expect(await probe.ctx.createNewChat('text', 'Hola', [], options)).toBeUndefined()
    })
    expect(apiClientMock.createChat).not.toHaveBeenCalled()
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
  })

  it.each(['close', 'retryable', 'terminal', 'activity'])(
    'does not apply a late stream %s to another pending draft with the same key', async finish => {
      await mount()
      const key = 'delayed-ack'
      let later: pending.PendingMessage | undefined
      apiClientMock.generateAIStream.mockImplementationOnce(async (
        _data: any, _paint: any, close: any, fail: any, _signal: any, options: any,
      ) => {
        later = pending.save('other version', CHAT.id, undefined, 'text', key, undefined, 'user-1')
        if (finish === 'close') await close()
        else if (finish === 'retryable') fail(retryableTransportError())
        else if (finish === 'activity') {
          options.onAgentActivity()
          fail(Object.assign(retryableTransportError(), { agentActivity: true, retryable: false }))
          options.onAgentEnd()
        }
        else fail(Object.assign(new Error('quota'), { kind: 'quota', status: 402, retryable: false }))
      })
      await act(async () => {
        await probe.ctx.addMessage('first', [], { ...CHAT }, false, 'text', { idempotencyKey: key })
      })
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
      expect(later).toBeDefined()
      expect(pending.getTurn(CHAT.id, key, 'user-1')).toEqual(later)
    },
  )

  it.each(['account', 'replaced', 'foreign', 'unidentified', 'other-chat', 'unchanged'])(
    'rechecks a deferred replay after history returns (%s)', async reason => {
      const view = await mount()
      const key = 'retry-identity'
      const target = 'qa-delayed-chat'
      const owner = 'user-1'
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      const save = (content: string) => {
        pending.save(content, target, undefined, 'text', key, envelope, owner)
        pending.enableAutomaticRetry(target, key, 'text', envelope, owner)
      }
      save('draft')
      let release!: (value: unknown) => void
      const result = new Promise(resolve => { release = resolve })
      apiClientMock.getChat.mockImplementationOnce(() => result)
      await flush(5100)
      expect(apiClientMock.getChat).toHaveBeenCalledWith(target, {
        cache: 'no-store', readOnly: true, signal: expect.any(AbortSignal),
      })
      expect(postsFor(key)).toHaveLength(0)
      if (reason === 'replaced') save('edited from another tab')
      if (reason === 'account') {
        for (const id of ['user-2', owner]) {
          authState.user = { ...authState.user, id }
          view.rerender(<ChatProvider><Probe /></ChatProvider>)
          await flush(50)
        }
        expect(apiClientMock.getChat.mock.calls.find(([id]: unknown[]) => id === target)?.[1].signal.aborted).toBe(true)
      }
      const userId = reason === 'foreign' ? 'user-2' : reason === 'unidentified' ? undefined : owner
      release({ chat: { ...CHAT, id: reason === 'other-chat' ? 'other' : target, userId } })
      await flush(100)
      expect(postsFor(key)).toHaveLength(reason === 'unchanged' ? 1 : 0)
      if (reason === 'unchanged') {
        expect(pending.getTurn(target, key, owner)).toBeUndefined()
      } else {
        expect(pending.getTurn(target, key, owner)).toMatchObject({
          content: reason === 'replaced' ? 'edited from another tab' : 'draft', attempts: 0,
        })
      }
    },
  )

  it.each(['late-history', 'read-error'])(
    'deleting during a recovery GET retires only the current owner’s chat before DELETE settles (%s)', async outcome => {
      await mount()
      const target = 'deleted-during-retry'
      const owner = CHAT.userId
      const key = 'same-key'
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      pending.save('Discard this', target, undefined, 'text', key, envelope, owner)
      pending.enableAutomaticRetry(target, key, 'text', envelope, owner)
      const otherChat = pending.save('Keep this chat', CHAT.id, undefined, 'text', key, envelope, owner)
      const otherOwner = pending.save('Keep this owner', target, undefined, 'text', key, envelope, 'user-2')
      const legacy = { ...otherChat, id: 'legacy', chatId: target, idempotencyKey: 'legacy' }
      const legacyPeer = { ...legacy, ownerId: 'user-2' }
      localStorage.setItem('sira_pending_messages', JSON.stringify([legacy, legacyPeer]))
      const read = Promise.withResolvers<any>()
      const deletion = Promise.withResolvers<void>()
      apiClientMock.getChat = vi.fn(() => read.promise)
      apiClientMock.deleteChat = vi.fn(() => deletion.promise)
      await flush(5100)
      expect(apiClientMock.getChat).toHaveBeenCalledWith(target, {
        cache: 'no-store', readOnly: true, signal: expect.any(AbortSignal),
      })
      expect(pending.getTurn(target, key, owner)?.retryPolicy).toBe('automatic')
      let deleted!: Promise<boolean>
      await act(async () => { deleted = probe.ctx.deleteChat(target) })
      expect(apiClientMock.deleteChat).toHaveBeenCalledWith(target)
      expect(pending.getTurn(target, key, owner)).toBeUndefined()
      expect(pending.getTurn(target, 'legacy', owner)).toBeUndefined()
      await act(async () => {
        deletion.resolve()
        expect(await deleted).toBe(true)
        if (outcome === 'late-history') read.resolve({ chat: { ...CHAT, id: target } })
        else read.reject(new Error('offline'))
      })
      window.dispatchEvent(new Event('online'))
      await flush(120_000)
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(1)
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      expect(pending.getTurn(target, key, owner)).toBeUndefined()
      expect(pending.getTurn(CHAT.id, key, owner)).toEqual(otherChat)
      expect(pending.getTurn(target, key, 'user-2')).toEqual(otherOwner)
      expect(pending.getTurn(target, 'legacy', 'user-2')).toEqual(legacyPeer)
      expect(probe.ctx.currentChat?.id).toBe(CHAT.id)
      expect(probe.ctx.chats.some((chat: any) => chat.id === target)).toBe(false)
    },
  )

  it.each(['deleted', 'failed', 'storage-still-unavailable', 'replaced', 'account-switch', 'session-expired'] as const)(
    'does not revive an interrupted history retry when local deletion fails (%s)', async outcome => {
      const view = await mount()
      const target = 'storage-error-' + outcome
      const owner = CHAT.userId
      const key = 'delayed-turn'
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      pending.save('Never replay', target, undefined, 'text', key, envelope, owner)
      pending.enableAutomaticRetry(target, key, 'text', envelope, owner)
      const other = pending.save('Keep this', CHAT.id, undefined, 'text', key, envelope, owner)
      const read = Promise.withResolvers<any>()
      const deletion = Promise.withResolvers<void>()
      apiClientMock.getChat = vi.fn(() => read.promise)
      apiClientMock.deleteChat = vi.fn(() => deletion.promise)
      await flush(5100)
      const signal = apiClientMock.getChat.mock.calls[0]?.[1]?.signal as AbortSignal
      expect(signal?.aborted).toBe(false)
      const remove = Storage.prototype.removeItem
      const failing = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, name: string) {
        if (name.includes('sira:pending-turn:v2:') && name.includes(target)) {
          throw new DOMException('storage temporarily unavailable', 'SecurityError')
        }
        return remove.call(this, name)
      })
      let deleted!: Promise<boolean>
      await act(async () => { deleted = probe.ctx.deleteChat(target) })
      expect(pending.getTurn(target, key, owner)?.retryPolicy).toBe('automatic')
      if (outcome !== 'storage-still-unavailable') failing.mockRestore()
      let replacement: pending.PendingMessage | undefined
      if (outcome === 'replaced') replacement = pending.save('New draft', target, undefined, 'text', key, envelope, owner)
      const switched = outcome === 'account-switch'
      if (switched) {
        authState.user = { ...authState.user, id: 'user-2' }
        view.rerender(<ChatProvider><Probe /></ChatProvider>)
        await flush(25)
      }
      if (outcome === 'session-expired') invalidateAuthSession()
      const current = { ...CHAT, id: switched ? target : 'different-chat', userId: authState.user.id }
      await act(async () => { probe.ctx.setCurrentChat(current) })
      const upload = { id: 'my-file', name: 'otro.xlsx', uploading: true }
      await act(async () => { probe.ctx.setUploadedFiles([upload]) })
      localStorage.setItem('currentChatId', current.id)
      await act(async () => {
        if (outcome === 'failed') deletion.reject(new Error('offline'))
        else deletion.resolve()
        await deleted
        // A transport may still deliver a successful read after being aborted.
        read.resolve({ chat: { ...CHAT, id: target } })
      })
      window.dispatchEvent(new Event('online'))
      await flush(120_000)
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(1)
      expect(signal.aborted).toBe(true)
      expect(await deleted).toBe(!['failed', 'session-expired', 'account-switch'].includes(outcome))
      expect(probe.ctx.currentChat).toEqual(current)
      expect(probe.ctx.uploadedFiles).toEqual([upload])
      expect(localStorage.getItem('currentChatId')).toBe(current.id)
      expect(pending.getTurn(CHAT.id, key, owner)).toEqual(other)
      if (outcome === 'storage-still-unavailable') {
        failing.mockRestore()
        window.dispatchEvent(new Event('online'))
        await flush(10_000)
        expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      }
      if (!switched) expect(pending.getTurn(target, key, owner)).toEqual(replacement)
    },
  )

  it('does not cancel a different chat’s recovery, even if deleting its neighbour', async () => {
    await mount()
    const key = 'live-elsewhere'
    const target = 'other-recovery'
    const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
    pending.save('Keep sending', target, undefined, 'text', key, envelope, CHAT.userId)
    pending.enableAutomaticRetry(target, key, 'text', envelope, CHAT.userId)
    const read = Promise.withResolvers<any>()
    apiClientMock.getChat = vi.fn(() => read.promise)
    apiClientMock.deleteChat = vi.fn(async () => {})
    await flush(5100)
    const signal = apiClientMock.getChat.mock.calls[0]?.[1]?.signal
    await act(async () => { expect(await probe.ctx.deleteChat(CHAT.id)).toBe(true) })
    expect(signal?.aborted).toBe(false)
    read.resolve({ chat: { ...CHAT, id: target } })
    await flush(120_000)
    expect(postsFor(key)).toHaveLength(1)
    expect(postsFor(key)[0].data.chatId).toBe(target)
    expect(pending.getTurn(target, key, CHAT.userId)).toBeUndefined()
  })

  it('reports a failed DELETE but stops the active generation and never restarts it', async () => {
    await mount()
    const key = 'stop-before-delete'
    const finish = Promise.withResolvers<void>()
    apiClientMock.deleteChat = vi.fn(async () => { throw new Error('offline') })
    apiClientMock.stopAIStream = vi.fn(async () => ({ stopped: true }))
    apiClientMock.generateAIStream.mockImplementationOnce(async (
      _data: any, _paint: any, _close: any, fail: any,
    ) => {
      await finish.promise
      fail(retryableTransportError())
    })
    let sent!: Promise<unknown>
    await act(async () => {
      sent = probe.ctx.addMessage('Stop this', [], CHAT, false, 'text', { idempotencyKey: key })
    })
    const [data, , , , signal] = apiClientMock.generateAIStream.mock.calls[0]
    expect(signal.aborted).toBe(false)
    await act(async () => { expect(await probe.ctx.deleteChat(CHAT.id)).toBe(false) })
    expect(signal.aborted).toBe(true)
    expect(apiClientMock.stopAIStream).toHaveBeenCalledWith(data.streamId, CHAT.id, 'chat', key)
    await act(async () => { finish.resolve(); await sent })
    window.dispatchEvent(new Event('online'))
    await flush(120_000)
    expect(probe.ctx.currentChat?.id).toBe(CHAT.id)
    expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toBeUndefined()
    expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
  })

  // Exercise the composer's own callback with real ChatProvider navigation.
  // Only its surrounding UI (draft, selected tools and reader controls) is static.
  let compiledReader: string | undefined
  function readerCallback(controls: Record<string, unknown>) {
    if (!compiledReader) {
      const path = "components/chat-interface-enhanced.tsx"
      const tree = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
      const find = (node: ts.Node): string | undefined => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "askAboutReadings")
          return node.initializer?.getText(tree)
        return ts.forEachChild(node, find)
      }
      const expression = find(tree)
      if (!expression) throw new Error("Missing askAboutReadings")
      compiledReader = ts.transpileModule("const ask = " + expression, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
      }).outputText
    }
    const { createNewChat, addMessage, availableModels, selectedModel, currentChat, chatType, getUploadSignal } = probe.ctx
    const host = {
      createNewChat, addMessage, availableModels, selectedModel, isActiveCatalogSelection, currentChat, chatType, getUploadSignal,
      readerOpen: true, queueOwnerId: CHAT.userId, queueOwnerRef: { current: CHAT.userId },
      currentChatId: currentChat?.id ?? null, currentChatIdRef: { get current() { return probe.ctx.currentChat?.id ?? null } },
      sendInFlightChatsRef: { current: new Set() }, pendingMsgQueueRef: { current: [] },
      activeQueueChatId: currentChat?.id ?? "temp-chat-reader", unboundComposerChatId: "temp-chat-reader", sendingChatId: null,
      isCurrentChatStreaming: false, isCurrentChatLocalJobBusy: false, isSending: false, isUploading: false,
      activeComposerTools: () => false, textareaRef: { current: null }, inputRef: { current: "" }, attachedFiles: () => [],
      codingQuote: { quote: null }, isWorkModeActive: false, isWebSearchActive: false, selectedMentionIds: [],
      composerSkills: { selectedNames: [] }, replyImageTarget: null, composerRevision, sameComposerRevision,
      captureAuthSession, isAuthSessionCurrent, setComputerTarget: vi.fn(), setSendingChatId: vi.fn(), setIsSending: vi.fn(),
      toast, tReading: (key: string) => key, safeUUID: () => "reader-example", ...controls,
    }
    return new Function(...Object.keys(host), compiledReader + "; return ask")(...Object.values(host))
  }

  it.each(["unchanged", "already loading", "loading", "opened", "returned", "new chat", "stopped", "accepted"])(
    "the first reader question respects a newer project selection while creating a chat (%s)", async mode => {
      const created = Promise.withResolvers<any>(), project = Promise.withResolvers<any>()
      const destination = { ...CHAT, id: "project-chat", projectId: "other-project" }
      const first = { ...CHAT, id: "reader-chat" }
      apiClientMock.createChat = vi.fn(() => created.promise)
      apiClientMock.getChat = vi.fn(() => project.promise)
      render(<ChatProvider><Probe /></ChatProvider>)
      await flush(100)
      expect(probe.ctx.currentChat).toBeNull()
      const bindChat = vi.fn(), returningReader = { pause: vi.fn(), hold: vi.fn() }
      const controller = { current: null as AbortController | null }
      let sent!: ReturnType<typeof sendReadingQuestion>
      const ask = readerCallback({
        returningReader, bindChat, intentAbortControllerRef: controller,
        sendReadingQuestion: (options: Parameters<typeof sendReadingQuestion>[0]) => sent = sendReadingQuestion(options),
      })
      const url = "https://report.example.org/page"
      const reading = captureReading(url, { kind: "page", domain: "report.example.org", title: "Ejemplo",
        url, text: "Prueba local", truncated: false }, 1)
      const book = addQuote(storeReading(freshNotebook(), reading), { reading, index: 0, from: 0, to: 6, note: "Nota privada" })
      const request = prepareReadingQuestion(book, book.quotes, "¿Qué significa?")
      if ("error" in request) throw new Error(request.error)
      let visit!: Promise<void>
      const select = () => act(async () => { visit = probe.ctx.selectChat(destination.id) })
      const finish = () => act(async () => { project.resolve({ chat: destination }); await visit })
      if (mode === "already loading") {
        await select()
        expect(ask(request, { book })).toBe("noChat")
        expect(returningReader.pause).not.toHaveBeenCalled()
        expect(apiClientMock.createChat).not.toHaveBeenCalled()
        await finish()
        expect(probe.ctx.currentChat?.id).toBe(destination.id)
        return
      }
      const response = Promise.withResolvers<void>()
      if (mode === "accepted") {
        const stream = apiClientMock.generateAIStream.getMockImplementation()
        apiClientMock.generateAIStream.mockImplementationOnce(async (...args: unknown[]) => { await response.promise; return stream(...args) })
      }
      await act(async () => { expect(ask(request, { book })).toBeUndefined() })
      expect(apiClientMock.createChat).toHaveBeenCalledOnce()
      if (mode === "stopped") controller.current!.abort()
      if (mode === "loading" || mode === "opened" || mode === "returned") await select()
      if (mode === "opened" || mode === "returned") await finish()
      if (mode === "returned" || mode === "new chat") await act(async () => { probe.ctx.setCurrentChat(null) })
      await act(async () => { created.resolve({ chat: first }) })
      if (mode === "accepted") {
        expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
        await select()
        await finish()
        response.resolve()
      }
      await act(async () => { await sent })
      if (mode === "loading") await finish()
      const expected = mode === "unchanged" || mode === "accepted" ? 1 : 0
      expect(apiClientMock.generateAIStream).toHaveBeenCalledTimes(expected)
      expect(bindChat).toHaveBeenCalledTimes(expected)
      expect(returningReader.hold).toHaveBeenCalledTimes(expected)
      const original = probe.ctx.chats.find((item: any) => item.id === first.id)
      if (expected) {
        expect(streamCalls[0].data.chatId).toBe(first.id)
        expect(JSON.stringify(streamCalls[0].data)).not.toContain("Nota privada")
      } else {
        expect(original?.messages).toEqual([])
      }
      expect(probe.ctx.currentChat?.id ?? null).toBe(mode === "unchanged" ? first.id :
        mode === "opened" || mode === "loading" || mode === "accepted" ? destination.id : null)
    },
  )

  it.each(['live', 'other', 'home', 'another-temporary', 'coding', 'session-change',
    'return-to-owner', 'foreign-owner', 'session-during-pins'] as const)(
    'a delayed create preserves the current draft and binds the initial turn only to its own session (%s)', async scenario => {
      const view = await mount()
      const temporaryChatId = 'temp-chat-first'
      const key = 'chat-send-first'
      const request = Promise.withResolvers<any>()
      const pins = Promise.withResolvers<void>()
      const onCreated = vi.fn((id: string, _background?: boolean) => probe.ctx.draftFiles.move(temporaryChatId, id))
      const coding = scenario === 'coding'
      const created = { ...CHAT, id: 'real', userId: scenario === 'foreign-owner' ? 'user-2' : CHAT.userId }
      apiClientMock.createChat = vi.fn(() => request.promise)
      apiClientMock.setChatPins = vi.fn(() => pins.promise)
      await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, id: temporaryChatId }) })
      let first!: Promise<unknown>
      await act(async () => {
        first = probe.ctx.createNewChat('text', 'Energía solar', [], {
          temporaryChatId, initialIntent: 'text', idempotencyKey: key, skills: ['solar'], onCreated,
          workspaceMode: coding ? 'coding' : 'chat', codingWorkspace: coding,
          pinnedAppIds: scenario === 'session-during-pins' ? ['calendar'] : undefined,
        })
      })
      expect(apiClientMock.createChat).toHaveBeenCalledOnce()
      expect(apiClientMock.createChat.mock.calls[0][0]).not.toHaveProperty('temporaryChatId')
      if (scenario === 'session-during-pins') {
        request.resolve({ chat: created })
        await flush(25)
        expect(apiClientMock.setChatPins).toHaveBeenCalledOnce()
      }
      if (scenario === 'session-change' || scenario === 'session-during-pins') invalidateAuthSession()
      if (scenario === 'return-to-owner') {
        for (const id of ['user-2', CHAT.userId]) {
          authState.user = { ...authState.user, id }
          view.rerender(<ChatProvider><Probe /></ChatProvider>)
          await flush(25)
        }
      }
      const next = scenario === 'home' ? null : scenario === 'another-temporary' ? 'temp-chat-next' : 'another'
      const file = { id: 'draft-file', name: 'próximo.xlsx', uploading: true }
      await act(async () => {
        if (scenario !== 'live') probe.ctx.setCurrentChat(next ? { ...CHAT, id: next } : null)
        probe.ctx.setUploadedFiles([file])
      })
      if (next) localStorage.setItem('currentChatId', next)
      else localStorage.removeItem('currentChatId')
      await act(async () => { request.resolve({ chat: created }); pins.resolve(); await first })
      const expectedSelection = scenario === 'live' ? created.id : next
      expect(probe.ctx.currentChat?.id ?? null).toBe(expectedSelection)
      expect(localStorage.getItem('currentChatId')).toBe(expectedSelection)
      expect(probe.ctx.uploadedFiles).toEqual([file])
      if (['session-change', 'return-to-owner', 'foreign-owner', 'session-during-pins'].includes(scenario)) {
        expect(onCreated).not.toHaveBeenCalled()
        expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
        expect(probe.ctx.chats.some((chat: any) => chat.id === created.id)).toBe(false)
        return
      }
      expect(onCreated).toHaveBeenCalledTimes(1)
      if (scenario === 'live') expect(onCreated).toHaveBeenCalledWith(created.id)
      else expect(onCreated).toHaveBeenCalledWith(created.id, true)
      expect(streamCalls).toHaveLength(1)
      expect(postsFor(key)[0].data).toMatchObject({ chatId: created.id, prompt: 'Energía solar', skills: ['solar'] })
      expect(Boolean(postsFor(key)[0].data.codingWorkspace)).toBe(coding)
      expect(JSON.stringify(postsFor(key)[0].data)).not.toContain(file.id)
      if (scenario !== 'live') expect(probe.ctx.currentChat?.messages ?? []).toEqual([])
    },
  )

  it.each(['live', 'other', 'home'] as const)(
    'the chat of a first picture never drags the person along, and takes what was queued for it (%s)', async scenario => {
      await mount()
      const temporaryChatId = 'temp-chat-picture'
      const request = Promise.withResolvers<any>()
      const onCreated = vi.fn((id: string, _background?: boolean) => probe.ctx.draftFiles.move(temporaryChatId, id))
      const created = { ...CHAT, id: 'real-picture' }
      apiClientMock.createChat = vi.fn(() => request.promise)
      await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, id: temporaryChatId }) })
      let first!: Promise<any>
      await act(async () => {
        first = probe.ctx.createNewChat('text', 'dibuja un gato', undefined, { skipInitialProcessing: true, temporaryChatId, onCreated })
      })
      const next = scenario === 'home' ? null : 'another'
      const file = { id: 'draft-file', name: 'próximo.xlsx' }
      await act(async () => {
        if (scenario !== 'live') probe.ctx.setCurrentChat(next ? { ...CHAT, id: next } : null)
        probe.ctx.setUploadedFiles([file])
      })
      await act(async () => { request.resolve({ chat: created }); await first })
      expect((await first).id).toBe(created.id)
      expect(probe.ctx.currentChat?.id ?? null).toBe(scenario === 'live' ? created.id : next)
      expect(probe.ctx.uploadedFiles).toEqual([file])
      expect(onCreated.mock.calls).toEqual([scenario === 'live' ? [created.id] : [created.id, true]])
      expect(streamCalls).toHaveLength(0)
    },
  )

  it.each(['empty', 'partial', 'full-store', 'stop', '401'] as const)(
    'an accepted ordinary stream is read-only before any tool event (%s)', async mode => {
      const view = await mount()
      const key = 'chat-send-readonly-' + mode
      const other = pending.save('Una pregunta distinta', 'other-chat', undefined, 'text', key, undefined, CHAT.userId)
      const peer = pending.save('Otra cuenta', CHAT.id, undefined, 'text', key, undefined, 'peer')
      const gate = Promise.withResolvers<void>()
      apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [] } }))
      apiClientMock.stopAIStream = vi.fn(async () => ({ stopped: true }))
      apiClientMock.generateAIStream.mockImplementationOnce(async (
        _data: unknown, paint: StreamCall['onData'], _done: unknown, fail: StreamCall['onError'],
        signal: AbortSignal, options: any,
      ) => {
        const set = Storage.prototype.setItem
        const remove = Storage.prototype.removeItem
        const denied = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, name: string) {
          if (mode === 'full-store' && name.startsWith('sira:pending-turn:')) throw new Error('blocked')
          return remove.call(this, name)
        })
        const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, raw: string) {
          if (mode === 'full-store' && name.startsWith('sira:pending-turn:')) throw new Error('full')
          return set.call(this, name, raw)
        })
        try { options.onTurnAccepted() } finally { blocked.mockRestore(); denied.mockRestore() }
        if (mode === 'partial') paint('Texto parcial')
        await gate.promise
        fail(signal.aborted ? Object.assign(new Error('Stop'), { name: 'AbortError' }) : retryableTransportError())
      })
      let result!: Promise<unknown>
      await act(async () => {
        result = probe.ctx.addMessage('Hola', [], { ...CHAT }, false, 'text', { idempotencyKey: key })
      })
      await flush(100)
      const beforeClose = pending.getTurn(CHAT.id, key, CHAT.userId)
      if (mode === 'full-store') expect(beforeClose).toMatchObject({ terminalKind: 'turn_dispatching', retryPolicy: 'manual' })
      else expect(beforeClose).toMatchObject({ terminalKind: 'turn_accepted', retryPolicy: 'manual' })
      expect(pending.getTurn(CHAT.id, key, 'peer')).toEqual(peer)
      expect(pending.getTurn(other.chatId, key, CHAT.userId)).toEqual(other)
      if (mode === 'stop') await act(async () => probe.ctx.stopStreaming())
      await act(async () => { gate.resolve(); await result })
      if (mode === 'stop') {
        expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toBeUndefined()
        expect(apiClientMock.stopAIStream).toHaveBeenCalledWith(beforeClose?.streamId, CHAT.id, 'chat', key)
      } else {
        const tail = probe.ctx.currentChat.messages.at(-1)
        expect(tail.error).toBe(GENERATE_ERROR_COPY.unconfirmed)
        expect(tail.turnReview?.mode).toBe('history')
        if (mode === 'partial') expect(tail.content).toBe('Texto parcial')
        apiClientMock.getChat.mockClear()
        if (mode === '401') apiClientMock.getChat.mockRejectedValueOnce(Object.assign(new Error('session ended'), { status: 401 }))
        await act(async () => { await probe.ctx.regenerateMessage(tail.id) })
        expect(apiClientMock.getChat).toHaveBeenCalledOnce()
        expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, {
          signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true,
        })
      }
      view.unmount()
      await flush(pending.TURN_LEASE_TTL_MS + 1)
      await mount()
      window.dispatchEvent(new Event('online'))
      await flush(10_000)
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    },
  )

  it.each(['empty', 'verified', 'text', '401'] as const)(
    'does not release an accepted draft on an empty terminator alone (%s)', async mode => {
      await mount()
      const key = 'end-' + mode
      const question = { id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola', metadata: { idempotencyKey: key } }
      const answer = { ...question, id: 'a', role: 'ASSISTANT', content: 'Entregada' }
      apiClientMock.getChat = vi.fn(async () => {
        if (mode === '401') throw Object.assign(new Error('expired'), { status: 401 })
        return { chat: { ...CHAT, messages: mode === 'verified' ? [question, answer] : [] } }
      })
      apiClientMock.generateAIStream.mockImplementationOnce(async (
        _data: unknown, paint: StreamCall['onData'], done: StreamCall['onClose'], _error: unknown, _signal: unknown, options: any,
      ) => {
        options.onTurnAccepted()
        if (mode === 'text') paint('Entregada')
        else await options.tryRecoverPersistedTurn({ attempts: 1 })
        await done()
      })
      await act(async () => {
        const delivered = await probe.ctx.addMessage('Hola', [], { ...CHAT }, false, 'text', { idempotencyKey: key })
        expect(delivered).toBe(mode === 'verified' || mode === 'text')
      })
      await flush(5000)
      const stored = pending.getTurn(CHAT.id, key, CHAT.userId)
      if (mode === 'empty' || mode === '401') {
        expect(stored).toMatchObject({ terminalKind: 'turn_accepted', retryPolicy: 'manual' })
        const tail = probe.ctx.currentChat.messages.at(-1)
        expect(tail.turnReview?.mode).toBe('history')
        expect(tail.error).toBe(GENERATE_ERROR_COPY.unconfirmed)
        await act(async () => { await probe.ctx.regenerateMessage(tail.id) })
        expect(apiClientMock.getChat).toHaveBeenCalledTimes(2)
      } else expect(stored).toBeUndefined()
      for (const args of apiClientMock.getChat.mock.calls) expect(args).toEqual([
        CHAT.id, { signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true },
      ])
      expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    },
  )

  it.each(['question', 'complete', 'partial', 'wrong-prompt', 'other-account', 'other-chat', 'empty'] as const)(
    'checks an expired lease from another tab against fresh server history (%s)', async mode => {
      await mount()
      const key = 'missed-' + mode
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      pending.save('Hola', CHAT.id, undefined, 'text', key, envelope, CHAT.userId)
      pending.enableAutomaticRetry(CHAT.id, key, 'text', envelope, CHAT.userId)
      pending.markTurnInFlight(CHAT.id, key, CHAT.userId, 'tab-that-closed')
      const question = { id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola', metadata: { idempotencyKey: key } }
      const answer = { ...question, id: 'a', role: 'ASSISTANT', content: 'Texto', isStreaming: mode === 'partial' }
      if (mode === 'wrong-prompt') question.content = 'Otra pregunta'
      apiClientMock.getChat = vi.fn(async () => ({ chat: {
        ...CHAT, id: mode === 'other-chat' ? 'other' : CHAT.id, userId: mode === 'other-account' ? 'peer' : CHAT.userId,
        messages: mode === 'empty' ? [] : ['complete', 'partial', 'wrong-prompt'].includes(mode) ? [question, answer] : [question],
      } }))
      await flush(pending.TURN_LEASE_TTL_MS - 1000)
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      await flush(7000)
      expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, {
        signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true,
      })
      expect(postsFor(key)).toHaveLength(0)
      const draft = pending.getTurn(CHAT.id, key, CHAT.userId)
      if (mode === 'complete') expect(draft).toBeUndefined()
      else if (mode === 'question' || mode === 'partial') expect(draft).toMatchObject({ terminalKind: 'turn_accepted', retryPolicy: 'manual' })
      else if (mode === 'wrong-prompt' || mode === 'empty') expect(draft).toMatchObject({ terminalKind: 'unconfirmed', retryPolicy: 'manual' })
      else expect(draft).toMatchObject({ attempts: 0, content: 'Hola' })
    },
  )

  const WHY = 'GPT 6 Luna no pudo responder: su proveedor no está respondiendo ahora.'
  const unanswered = (key: string, failure = {}) => ({ id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola',
    metadata: { idempotencyKey: key, turnFailure: { code: 'provider_unavailable', message: WHY, ...failure } } })

  it('opening a chat whose question failed shows why, and «Reintentar» asks it again', async () => {
    await mount()
    const key = 'failed-in-history'
    pending.save('Hola', CHAT.id, undefined, 'text', key, undefined, CHAT.userId)
    pending.markTurnTerminal(CHAT.id, key, CHAT.userId, 'turn_accepted')
    apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [unanswered(key)] } }))
    vi.mocked(toast.info).mockClear()
    await act(async () => { await probe.ctx.selectChat(CHAT.id) })
    await flush(10_000)
    const [question, reply] = probe.ctx.currentChat.messages
    expect(probe.ctx.currentChat.messages).toHaveLength(2)
    expect(question.id).toBe('q')
    expect(reply).toMatchObject({ role: 'ASSISTANT', error: WHY })
    expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toBeUndefined()
    expect(toast.info).not.toHaveBeenCalled()
    expect(apiClientMock.getChat).toHaveBeenCalledOnce()
    await act(async () => { await probe.ctx.regenerateMessage(reply.id) })
    expect(apiClientMock.generateAIStream).toHaveBeenCalledOnce()
    expect(apiClientMock.generateAIStream.mock.calls[0][0]).toMatchObject({ chatId: CHAT.id, prompt: 'Hola', regenerate: true })
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
  })

  it.each([false, true])('a question that the server knows as failed is sent again by itself only if it had done nothing (acted: %s)', async acted => {
    await mount()
    const key = 'replay-failed-' + acted
    const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
    pending.save('Hola', CHAT.id, undefined, 'text', key, envelope, CHAT.userId)
    pending.enableAutomaticRetry(CHAT.id, key, 'text', envelope, CHAT.userId)
    const sent = { ...unanswered(key), id: 'msg-user-1', metadata: { idempotencyKey: key } }
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [sent, { ...sent, id: 'msg-ai-1', role: 'ASSISTANT', content: '', error: WHY }] }) })
    apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [unanswered(key, { acted })] } }))
    window.dispatchEvent(new Event('online'))
    await flush(10_000)
    expect(postsFor(key)).toHaveLength(acted ? 0 : 1)
    if (acted) expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toMatchObject({ terminalKind: 'turn_accepted', retryPolicy: 'manual' })
    expect(probe.ctx.currentChat.messages.map((row: any) => row.role)).toEqual(['USER', 'ASSISTANT'])
  })

  it.each(['verified', 'different-key', 'replacement', 'navigated'] as const)(
    'opening an accepted question checks only the original receipt and keeps later drafts (%s)', async mode => {
      await mount()
      const key = 'accepted-history-' + mode
      pending.save('Hola', CHAT.id, undefined, 'text', key, undefined, CHAT.userId)
      pending.markTurnTerminal(CHAT.id, key, CHAT.userId, 'turn_accepted')
      const question = { id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola', metadata: { idempotencyKey: key } }
      const read = Promise.withResolvers<any>()
      apiClientMock.getChat = vi.fn()
        .mockResolvedValueOnce({ chat: { ...CHAT, messages: [question] } })
        .mockReturnValue(read.promise)
      vi.mocked(toast.info).mockClear()
      await act(async () => { await probe.ctx.selectChat(CHAT.id) })
      await flush(1300)
      expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('falta confirmar'), expect.anything())
      const notice = vi.mocked(toast.info).mock.calls.at(-1)?.[1]
      expect(notice?.id).toEqual(expect.stringContaining(CHAT.userId))
      vi.mocked(toast.dismiss).mockClear()
      expect(apiClientMock.getChat).toHaveBeenLastCalledWith(CHAT.id, {
        signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true,
      })
      if (mode === 'replacement') pending.save('Borrador nuevo', CHAT.id, undefined, 'text', key, undefined, CHAT.userId)
      if (mode === 'navigated') await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, id: 'other' }) })
      const server = { ...question, metadata: { idempotencyKey: mode === 'different-key' ? 'another' : key } }
      const answer = { ...server, id: 'a', role: 'ASSISTANT', content: 'Confirmada' }
      await act(async () => { read.resolve({ chat: { ...CHAT, messages: [server, answer] } }) })
      await flush(20)
      expect(probe.ctx.currentChat?.id).toBe(mode === 'navigated' ? 'other' : CHAT.id)
      expect(probe.ctx.currentChat?.messages.some((m: any) => m.id === 'a')).toBe(['verified', 'replacement'].includes(mode))
      const draft = pending.getTurn(CHAT.id, key, CHAT.userId)
      if (mode === 'verified') expect(draft).toBeUndefined()
      else expect(draft?.content).toBe(mode === 'replacement' ? 'Borrador nuevo' : 'Hola')
      if (mode !== 'different-key') expect(toast.dismiss).toHaveBeenCalledWith(notice!.id)
      else expect(toast.dismiss).not.toHaveBeenCalledWith(notice!.id)
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
    },
  )

  it.each(['missing', '401', 'delivered', 'other-key', 'replaced-during-get'] as const)(
    'pauses a tab closed before acknowledgement and checks delivery without a new POST (%s)', async mode => {
      const key = 'dispatch-' + mode
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      const input = pending.save('Hola', CHAT.id, [], 'text', key, envelope, CHAT.userId)
      const target = { ownerId: CHAT.userId, expected: input }
      pending.prepareTurnDispatch(CHAT.id, key, 'text', envelope, target)
      pending.markTurnInFlight(CHAT.id, key, target, 'gone')
      await flush(pending.TURN_LEASE_TTL_MS + 1)
      await mount()
      window.dispatchEvent(new Event('online'))
      await flush(6000)
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      const read = Promise.withResolvers<any>()
      apiClientMock.getChat = vi.fn().mockResolvedValueOnce({ chat: { ...CHAT } }).mockReturnValue(read.promise)
      vi.mocked(toast.info).mockClear()
      await act(async () => { await probe.ctx.selectChat(CHAT.id) })
      await flush(10)
      const control = vi.mocked(toast.info).mock.calls.at(-1)?.[1]?.action as any
      expect(control?.label).toBe('Comprobar entrega')
      await act(async () => { control.onClick() })
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(2)
      for (const args of apiClientMock.getChat.mock.calls) expect(args).toEqual([
        CHAT.id, { cache: 'no-store', readOnly: true, signal: expect.any(AbortSignal) },
      ])
      const question = { id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola',
        metadata: { idempotencyKey: mode === 'other-key' ? 'another' : key } }
      const answer = { ...question, id: 'a', role: 'ASSISTANT', content: 'Entregada' }
      const later = mode === 'replaced-during-get' ? pending.save('Hola', CHAT.id, [], 'text', key, envelope, CHAT.userId) : undefined
      await act(async () => {
        if (mode === '401') read.reject(Object.assign(new Error('invalid session'), { status: 401 }))
        else read.resolve({ chat: { ...CHAT, messages: mode === 'missing' ? [] : [question, answer] } })
      })
      await flush(6000)
      const row = pending.getTurn(CHAT.id, key, CHAT.userId)
      if (mode === 'delivered') {
        expect(row).toBeUndefined()
        expect(probe.ctx.currentChat.messages.at(-1)?.content).toBe('Entregada')
      } else if (later) expect(row).toEqual(later)
      else expect(row).toMatchObject({ id: input.id, terminalKind: 'turn_dispatching', retryPolicy: 'manual' })
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    },
  )

  it.each(['empty', 'occupied', 'newer-version', 'other-chat', 'expired-login'] as const)(
    'recovers only an explicitly chosen draft into the same empty composer (%s)', async mode => {
      await mount()
      const key = 'recover-' + mode
      const chatDraft = 'sira:chat-draft:' + CHAT.userId + ':' + CHAT.id
      const save = vi.fn()
      const occupied = vi.fn()
      function Composer() {
        const draft = useChatDraft(CHAT.id, CHAT.userId)
        const inputRef = React.useRef('')
        useComposerPrefill({ ownerId: CHAT.userId, chatId: CHAT.id, draft, inputRef,
          setInput: save, onOccupied: occupied, onCreateSkill: vi.fn() })
        return null
      }
      render(<Composer />)
      pending.save('Hola', CHAT.id, [], 'text', key, undefined, CHAT.userId)
      pending.markTurnTerminal(CHAT.id, key, CHAT.userId, 'turn_accepted')
      const peer = pending.save('Otra cuenta', CHAT.id, [], 'text', key, undefined, 'peer')
      vi.mocked(toast.info).mockClear()
      await act(async () => { await probe.ctx.selectChat(CHAT.id) })
      await flush(10)
      const control = vi.mocked(toast.info).mock.calls.at(-1)?.[1]?.cancel as any
      expect(control?.label).toBe('Recuperar borrador')
      expect(save).not.toHaveBeenCalled()
      if (mode === 'occupied') localStorage.setItem(chatDraft, 'Borrador nuevo')
      if (mode === 'newer-version') pending.save('Hola', CHAT.id, [], 'text', key, undefined, CHAT.userId)
      if (mode === 'other-chat') await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, id: 'other' }) })
      if (mode === 'expired-login') invalidateAuthSession()
      await act(async () => { control.onClick() })
      await flush(500)
      expect(save.mock.calls).toEqual(mode === 'empty' ? [['Hola']] : [])
      expect(occupied).toHaveBeenCalledTimes(mode === 'occupied' ? 1 : 0)
      expect(localStorage.getItem(chatDraft)).toBe(mode === 'empty' ? 'Hola' : mode === 'occupied' ? 'Borrador nuevo' : null)
      expect(pending.getTurn(CHAT.id, key, 'peer')).toEqual(peer)
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
    },
  )

  it.each(['logout', 'new-account', 'navigate', 'start', 'other-tab', 'unmount'] as const)(
    'dismisses an obsolete delivery prompt and ignores both stale actions (%s)', async mode => {
      const view = await mount()
      const key = 'old-' + mode
      pending.save('Hola', CHAT.id, [], 'text', key, undefined, CHAT.userId)
      pending.markTurnTerminal(CHAT.id, key, CHAT.userId, 'turn_accepted')
      const prefill = vi.fn()
      window.addEventListener('sira:composer-prefill', prefill)
      vi.mocked(toast.info).mockClear()
      try {
        await act(async () => { await probe.ctx.selectChat(CHAT.id) })
        await flush(20)
        const notice = vi.mocked(toast.info).mock.calls.at(-1)?.[1]
        expect(notice?.id).toEqual(expect.stringContaining(CHAT.userId))
        vi.mocked(toast.dismiss).mockClear()
        await act(async () => {
          if (mode === 'logout') invalidateAuthSession()
          if (mode === 'new-account') {
            authState.user.id = 'user-2'
            view.rerender(<ChatProvider><Probe /></ChatProvider>)
          }
          if (mode === 'navigate') probe.ctx.setCurrentChat({ ...CHAT, id: 'another-chat' })
          if (mode === 'start') await probe.ctx.addMessage('Nueva pregunta', [], { ...CHAT }, false, 'text')
          if (mode === 'other-tab') {
            pending.clearTurn(CHAT.id, key, CHAT.userId)
            window.dispatchEvent(new StorageEvent('storage'))
          }
          if (mode === 'unmount') view.unmount()
        })
        await flush(50)
        expect(toast.dismiss).toHaveBeenCalledWith(notice!.id)
        apiClientMock.getChat.mockClear()
        await act(async () => {
          ;(notice!.action as any).onClick()
          ;(notice!.cancel as any).onClick()
        })
        expect(apiClientMock.getChat).not.toHaveBeenCalled()
        expect(prefill).not.toHaveBeenCalled()
        expect(postsFor(key)).toHaveLength(0)
      } finally { window.removeEventListener('sira:composer-prefill', prefill) }
    },
  )

  it.each(['initial', 'polling', 'scheduled'] as const)(
    'does not reopen a stale check or overwrite a newer answer after a fast turn (%s)', async mode => {
      const key = 'earlier-' + mode
      const prompt = { id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola', metadata: { idempotencyKey: key } }
      const prior = { ...prompt, id: 'a', role: 'ASSISTANT', content: 'Respuesta anterior' }
      const again = { ...CHAT, messages: [prompt, prior] }
      const extra = { ...CHAT, id: 'other-visit' }
      apiClientMock.getChats = vi.fn()
        .mockResolvedValueOnce({ chats: [CHAT], pagination: { page: 1, pages: 2, limit: 20, total: 2 } })
        .mockResolvedValueOnce({ chats: [CHAT, extra], pagination: { page: 2, pages: 2, limit: 20, total: 2 } })
      await mount()
      pending.save('Hola', CHAT.id, [], 'text', key, undefined, CHAT.userId)
      pending.markTurnTerminal(CHAT.id, key, CHAT.userId, 'turn_accepted')
      const old = Promise.withResolvers<any>()
      apiClientMock.getChat = vi.fn()
      if (mode !== 'initial') apiClientMock.getChat.mockResolvedValueOnce({ chat: { ...CHAT, messages: [prompt] } })
      apiClientMock.getChat.mockReturnValue(old.promise)
      vi.mocked(toast.info).mockClear()
      let initial!: Promise<void>
      await act(async () => { initial = probe.ctx.selectChat(CHAT.id) })
      await flush(mode === 'polling' ? 1300 : 30)
      const seen = vi.mocked(toast.info).mock.calls.length
      expect(seen).toBe(mode === 'initial' ? 0 : 1)
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(mode === 'polling' ? 2 : 1)
      await act(async () => {
        await probe.ctx.addMessage('Nueva', [], probe.ctx.currentChat, false, 'text', { idempotencyKey: 'new' })
      })
      await act(async () => {
        old.resolve({ chat: mode === 'initial' ? { ...CHAT, messages: [prompt] } : again })
        await initial
      })
      await flush(5000)
      expect(probe.ctx.currentChat.messages.slice(-2).map((row: any) => row.content)).toEqual(['Nueva', 'respuesta'])
      expect(toast.info).toHaveBeenCalledTimes(seen)
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(mode === 'polling' ? 2 : 1)
      expect(postsFor(key)).toHaveLength(0)
      // The sidebar and a subsequent visit still get their own fresh reads.
      await act(async () => { await probe.ctx.loadMoreChats() })
      expect(probe.ctx.chats.map((chat: any) => chat.id)).toEqual([CHAT.id, extra.id])
      expect(probe.ctx.pagination.page).toBe(2)
      apiClientMock.getChat.mockResolvedValueOnce({ chat: extra }).mockResolvedValueOnce({ chat: {
        ...again, messages: [...again.messages, ...probe.ctx.currentChat.messages.slice(-2)],
      } })
      await act(async () => { await probe.ctx.selectChat(extra.id) })
      expect(probe.ctx.currentChat.id).toBe(extra.id)
      await act(async () => { await probe.ctx.selectChat(CHAT.id) })
      expect(probe.ctx.currentChat.messages.map((row: any) => row.content)).toEqual(['Hola', 'Respuesta anterior', 'Nueva', 'respuesta'])
      expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toBeUndefined()
    },
  )

  it.each(['automatic', 'accepted'] as const)(
    'does not reissue or confirm an original turn when GET contains a regenerated answer (%s)', async mode => {
      await mount()
      const key = 'before-regeneration'
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      const draft = pending.save('Hola', CHAT.id, [], 'text', key, envelope, CHAT.userId, 'first')
      if (mode === 'accepted') pending.markTurnTerminal(CHAT.id, key, CHAT.userId, 'turn_accepted')
      else pending.enableAutomaticRetry(CHAT.id, key, 'text', envelope, CHAT.userId)
      const user = { id: 'q', chatId: CHAT.id, role: 'USER', content: 'Hola',
        metadata: JSON.stringify({ idempotencyKey: key, streamId: 'first' }) }
      const replacement = { id: 'a', chatId: CHAT.id, role: 'ASSISTANT', content: 'Regenerada',
        metadata: JSON.stringify({ idempotencyKey: 'different-key', streamId: 'second', regeneration: { attempt: 1 } }) }
      apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [user, replacement] } }))
      if (mode === 'accepted') await act(async () => { await probe.ctx.selectChat(CHAT.id) })
      window.dispatchEvent(new Event('online'))
      await flush(pending.TURN_LEASE_TTL_MS + 5000)
      expect(apiClientMock.getChat).toHaveBeenCalledOnce()
      expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, {
        signal: expect.any(AbortSignal), cache: 'no-store', readOnly: true,
      })
      expect(pending.getTurn(CHAT.id, key, CHAT.userId)).toMatchObject({
        id: draft.id, retryPolicy: 'manual', terminalKind: mode === 'accepted' ? 'turn_accepted' : 'superseded',
      })
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    },
  )

  it('control: a retryable failure left alone is replayed once, with the same key', async () => {
    await mount()
    // No acknowledgement and no server echo. A local optimistic USER is
    // visible to the composer but is not an authenticated history response.
    apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [] } }))
    streamBehaviour.next = ['fail-retryable', 'succeed']

    await act(async () => {
      await probe.ctx.addMessage('Hola', [], { ...CHAT, messages: [] }, false, 'text', {
        idempotencyKey: 'chat-send-direct', fromComposerQueue: false,
      })
    })
    expect(streamCalls).toHaveLength(1)
    const key = streamCalls[0].data.idempotencyKey
    expect(pending.getTurn(CHAT.id, key, 'user-1')).toMatchObject({ retryPolicy: 'automatic' })

    // The automatic replay waits at least 30 s, then runs from the heartbeat.
    await flush(20_000)
    expect(postsFor(key)).toHaveLength(1)
    await flush(50_000)

    expect(postsFor(key)).toHaveLength(2)
    expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id, {
      cache: 'no-store', readOnly: true, signal: expect.any(AbortSignal),
    })
    expect(probe.ctx.currentChat.messages.filter((m: any) => m.role === 'USER')).toHaveLength(1)
    expect(pending.getTurn(CHAT.id, key, 'user-1')).toBeUndefined()
  })

  it('«Reintentar» (regenerate) owns the failed turn: the old key is never POSTed again', async () => {
    await mount()
    streamBehaviour.next = ['fail-retryable', 'succeed']

    await act(async () => {
      await probe.ctx.addMessage('Hola', [], { ...CHAT, messages: [] }, false, 'text')
    })
    const key = streamCalls[0].data.idempotencyKey
    const failed = probe.ctx.currentChat.messages.find((m: any) => m.role === 'ASSISTANT')
    expect(failed?.error).toBeTruthy()

    // The user presses «Reintentar» on the red bubble before the replay.
    await act(async () => {
      await probe.ctx.regenerateMessage(failed.id)
    })
    expect(streamCalls).toHaveLength(2)
    expect(streamCalls[1].data.regenerate).toBe(true)
    expect(pending.getTurn(CHAT.id, key, 'user-1')).toBeUndefined()

    // Well past the 30-60 s replay window: no second answer to «Hola».
    await flush(120_000)
    expect(postsFor(key)).toHaveLength(1)
    expect(streamCalls).toHaveLength(2)
  })

  it.each(['persisted-object', 'persisted-json', 'live-envelope'])(
    'refreshes a durable transcription handoff (%s) without deleting messages or starting a second job',
    async (shape) => {
      await mount()
      const handoffMetadata = { mediaDeliveryHandoff: 'md_12345678-1234-1234-1234-123456789abc', stoppedReason: 'media_delivery_handoff' }
      const handoff = {
        id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT',
        content: shape === 'live-envelope'
          ? '```agent-task-state\n' + JSON.stringify({ done: true, stoppedReason: 'media_delivery_handoff', finalText: 'Te aviso aquí.' }) + '\n```\nTe aviso aquí.'
          : 'Te aviso aquí.',
        metadata: shape === 'persisted-object' ? handoffMetadata : shape === 'persisted-json' ? JSON.stringify(handoffMetadata) : undefined,
      }
      const messages = [
        { id: 'user-1', chatId: CHAT.id, role: 'USER', content: 'Transcribe ambos videos', files: [{ id: 'video-1' }, { id: 'video-2' }] },
        handoff,
        { id: 'user-2', chatId: CHAT.id, role: 'USER', content: 'Conserva las marcas de tiempo' },
        { id: 'answer-2', chatId: CHAT.id, role: 'ASSISTANT', content: 'De acuerdo.' },
      ]
      const draft = [{ id: 'draft-file', name: 'siguiente.docx' }]
      await act(async () => {
        probe.ctx.setCurrentChat({ ...CHAT, messages })
        probe.ctx.setUploadedFiles(draft)
      })
      apiClientMock.getChat.mockClear()
      await act(async () => { await probe.ctx.regenerateMessage(handoff.id) })
      expect(apiClientMock.getChat).toHaveBeenCalledWith(CHAT.id)
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      expect(probe.ctx.currentChat.messages).toHaveLength(messages.length)
      expect(probe.ctx.currentChat.messages).toMatchObject(messages)
      expect(probe.ctx.uploadedFiles).toEqual(draft)
    },
  )

  it('loads the finished transcript from the same chat instead of regenerating its handoff', async () => {
    await mount()
    const messages = [
      { id: 'user-1', chatId: CHAT.id, role: 'USER', content: 'Transcribe el video' },
      { id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Te aviso aquí.', metadata: { mediaDeliveryHandoff: 'md_delivery' } },
    ]
    const delivered = { id: 'delivery-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Transcripción completa.',
      files: [{ id: 'transcript-1', name: 'transcripcion.txt' }], metadata: { source: 'media-delivery', mediaDelivery: 'md_delivery' } }
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages }) })
    apiClientMock.getChat.mockResolvedValueOnce({ chat: { ...CHAT, messages: [...messages, delivered] } })
    await act(async () => { await probe.ctx.regenerateMessage('handoff-1') })
    expect(probe.ctx.currentChat.messages.map((message: any) => message.id)).toEqual(['user-1', 'handoff-1', 'delivery-1'])
    expect(probe.ctx.currentChat.messages[2].files).toEqual(delivered.files)
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
  })

  it.each(['persisted-object', 'persisted-json', 'live-envelope'] as const)(
    'automatically receives a durable transcript after the stream has closed (%s)',
    async (shape) => {
      await mount()
      const handoffMetadata = { mediaDeliveryHandoff: 'md_delivery', transcriptionFileIds: ['video-1'], stoppedReason: 'media_delivery_handoff' }
      const messages = [
        { id: 'user-1', chatId: CHAT.id, role: 'USER', content: 'Transcribe el video' },
        { id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT', content: shape === 'live-envelope'
          ? '```agent-task-state\n' + JSON.stringify({ done: true, ...handoffMetadata, finalText: 'Te aviso aquí.' }) + '\n```\nTe aviso aquí.'
          : 'Te aviso aquí.', metadata: shape === 'live-envelope' ? undefined
            : shape === 'persisted-json' ? JSON.stringify(handoffMetadata) : handoffMetadata },
      ]
      // Real media-delivery messages keep artifacts in metadata, not files.
      const delivered = { id: 'delivery-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Transcripción completa.', metadata: {
        source: 'media-delivery', mediaDelivery: 'md_delivery', transcriptionFileIds: ['video-1'],
        artifacts: [{ id: 'transcript-1', filename: 'transcripcion.txt', url: '/api/artifacts/transcript-1' }],
      } }
      const optimistic = { id: 'msg-user-followup', chatId: CHAT.id, role: 'USER', content: 'Conserva las marcas de tiempo' }
      const draft = [{ id: 'draft-file', name: 'siguiente.docx' }]
      await act(async () => {
        probe.ctx.setCurrentChat({ ...CHAT, messages: [...messages, optimistic] })
        probe.ctx.setUploadedFiles(draft)
      })
      apiClientMock.getChat.mockClear()
      apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages } })
      await flush(30_000)
      expect(apiClientMock.getChat).toHaveBeenCalledTimes(1)
      apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [...messages, delivered] } })
      await flush(30_000)
      expect(probe.ctx.currentChat.messages).toEqual(expect.arrayContaining([delivered, optimistic]))
      expect(probe.ctx.uploadedFiles).toEqual(draft)
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      apiClientMock.getChat.mockClear()
      await flush(120_000)
      expect(apiClientMock.getChat).not.toHaveBeenCalled()
    },
  )

  it('keeps refreshing a batch until every transcription file has a terminal delivery', async () => {
    await mount()
    const messages = [
      { id: 'user-1', chatId: CHAT.id, role: 'USER', content: 'Transcribe ambos videos' },
      { id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Te aviso aquí.', metadata: {
        mediaDeliveryHandoff: 'md_first', transcriptionFileIds: ['video-1', 'video-2'], stoppedReason: 'media_delivery_handoff',
      } },
    ]
    const delivered = (id: string, fileId: string, reason: string) => ({ id, chatId: CHAT.id, role: 'ASSISTANT', content: reason,
      metadata: { source: 'media-delivery', mediaDelivery: id, transcriptionFileIds: [fileId], stoppedReason: reason } })
    const first = delivered('md_first', 'video-1', 'transcription_completed')
    const second = delivered('md_second', 'video-2', 'transcription_failed')
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages }) })
    apiClientMock.getChat.mockClear()
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [...messages, first] } })
    await flush(30_000)
    expect(probe.ctx.currentChat.messages).toContainEqual(first)
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [...messages, first, second] } })
    await flush(30_000)
    expect(apiClientMock.getChat).toHaveBeenCalledTimes(2)
    expect(probe.ctx.currentChat.messages).toContainEqual(second)
    apiClientMock.getChat.mockClear()
    await flush(120_000)
    expect(apiClientMock.getChat).not.toHaveBeenCalled()
  })

  it('pauses hidden chats, ignores the cancelled response and resumes when visible', async () => {
    await mount()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [MEDIA_HANDOFF] }) })
    await flush(60_000)
    expect(mediaReads()).toHaveLength(0)
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    let release!: (response: any) => void
    apiClientMock.getChat.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await flush(30_000)
    expect(mediaReads()).toHaveLength(1)
    await flush(90_000)
    expect(mediaReads()).toHaveLength(1) // A slow read never overlaps another.
    visibility.mockReturnValue('hidden')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(mediaReads()[0][1].signal.aborted).toBe(true)
    await act(async () => { release({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } }) })
    expect(probe.ctx.currentChat.messages).toEqual([MEDIA_HANDOFF])
    visibility.mockReturnValue('visible')
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await flush(30_000)
    expect(probe.ctx.currentChat.messages).toContainEqual(MEDIA_DELIVERED)
  })

  it.each(['navigate', 'logout', 'unmount'] as const)('cancels media refresh ownership on %s', async (action) => {
    const view = await mount()
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [MEDIA_HANDOFF] }) })
    let release!: (response: any) => void
    apiClientMock.getChat.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await flush(30_000)
    const signal = mediaReads()[0][1].signal
    const other = { id: 'other-chat', title: 'Otro', messages: [] }
    await act(async () => {
      if (action === 'navigate') probe.ctx.setCurrentChat(other)
      if (action === 'logout') {
        authState.isAuthenticated = false
        view.rerender(<ChatProvider><Probe /></ChatProvider>)
      }
      if (action === 'unmount') view.unmount()
    })
    expect(signal.aborted).toBe(true)
    await act(async () => { release({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } }) })
    await flush(120_000)
    expect(mediaReads()).toHaveLength(1)
    if (action === 'navigate') expect(probe.ctx.currentChat).toEqual(other)
    if (action === 'logout') expect(probe.ctx.currentChat?.messages || []).not.toContainEqual(MEDIA_DELIVERED)
  })

  it('does not let a late refresh interrupt a new streamed reply, and resumes after it closes', async () => {
    await mount()
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [MEDIA_HANDOFF] }) })
    let release!: (response: any) => void
    apiClientMock.getChat.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await flush(30_000)
    const signal = mediaReads()[0][1].signal
    let finish!: () => Promise<void>
    apiClientMock.generateAIStream.mockImplementationOnce(async (_data: any, onData: any, onClose: any) => new Promise<void>(resolve => {
      finish = async () => { onData('Respuesta nueva'); await onClose(); resolve() }
    }))
    let turn!: Promise<void>
    await act(async () => { turn = probe.ctx.addMessage('También conserva las marcas', [], probe.ctx.currentChat, false, 'text') })
    expect(signal.aborted).toBe(true)
    await act(async () => { release({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } }) })
    await flush(60_000)
    expect(mediaReads()).toHaveLength(1)
    expect(probe.ctx.currentChat.messages).not.toContainEqual(MEDIA_DELIVERED)
    expect(probe.ctx.currentChat.messages.some((message: any) => message.content === 'También conserva las marcas')).toBe(true)
    await act(async () => { await finish(); await turn })
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } })
    await flush(30_000)
    expect(probe.ctx.currentChat.messages).toContainEqual(MEDIA_DELIVERED)
    expect(probe.ctx.currentChat.messages.some((message: any) => message.content === 'También conserva las marcas')).toBe(true)
    expect(probe.ctx.currentChat.messages.some((message: any) => message.content === 'Respuesta nueva')).toBe(true)
  })

  it('waits through hours of legitimate processing without resubmitting a transcription', async () => {
    await mount()
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [MEDIA_HANDOFF] }) })
    await flush(3 * 60 * 60_000)
    expect(mediaReads()).toHaveLength(360)
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } })
    await flush(30_000)
    expect(probe.ctx.currentChat.messages).toContainEqual(MEDIA_DELIVERED)
  })

  it.each(['server-error', 'invalid-shape'] as const)('backs off %s and recovers without requiring user activity', async (failure) => {
    await mount()
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [MEDIA_HANDOFF] }) })
    if (failure === 'server-error') apiClientMock.getChat.mockRejectedValue(Object.assign(new Error('offline'), { status: 500 }))
    else apiClientMock.getChat.mockResolvedValue({ chat: { id: 'unexpected-chat', messages: [] } })
    await flush(30_000)
    expect(mediaReads()).toHaveLength(1)
    await flush(60_000)
    expect(mediaReads()).toHaveLength(2)
    await flush(270_000)
    expect(mediaReads()).toHaveLength(5)
    apiClientMock.getChat.mockResolvedValue({ chat: { ...CHAT, messages: [MEDIA_HANDOFF, MEDIA_DELIVERED] } })
    await flush(120_000)
    expect(probe.ctx.currentChat.messages).toContainEqual(MEDIA_DELIVERED)
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
  })

  it.each([401, 403, 404, 410])('stops automatic refresh after a terminal HTTP %s response', async (status) => {
    await mount()
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages: [MEDIA_HANDOFF] }) })
    apiClientMock.getChat.mockRejectedValue(Object.assign(new Error('unavailable'), { status }))
    await flush(5 * 60_000)
    expect(mediaReads()).toHaveLength(1)
  })

  it('keeps the handoff and later turns if its refresh fails', async () => {
    await mount()
    const messages = [
      { id: 'user-1', chatId: CHAT.id, role: 'USER', content: 'Transcribe el video' },
      { id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Te aviso aquí.', metadata: { mediaDeliveryHandoff: 'md_delivery' } },
      { id: 'user-2', chatId: CHAT.id, role: 'USER', content: 'Gracias' },
    ]
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages }) })
    apiClientMock.getChat.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await probe.ctx.regenerateMessage('handoff-1') })
    expect(probe.ctx.currentChat.messages).toEqual(messages)
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('No se pudo actualizar'))
  })

  it('coalesces repeated handoff refreshes and never replaces a different selected chat', async () => {
    await mount()
    const messages = [
      { id: 'user-1', chatId: CHAT.id, role: 'USER', content: 'Transcribe el video' },
      { id: 'handoff-1', chatId: CHAT.id, role: 'ASSISTANT', content: 'Te aviso aquí.', metadata: { mediaDeliveryHandoff: 'md_delivery' } },
    ]
    await act(async () => { probe.ctx.setCurrentChat({ ...CHAT, messages }) })
    let release!: (response: any) => void
    apiClientMock.getChat.mockClear()
    apiClientMock.getChat.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = probe.ctx.regenerateMessage('handoff-1')
      second = probe.ctx.regenerateMessage('handoff-1')
    })
    expect(apiClientMock.getChat).toHaveBeenCalledTimes(1)
    const otherChat = { id: 'chat-2', title: 'Otro chat', messages: [] }
    await act(async () => { probe.ctx.setCurrentChat(otherChat) })
    await act(async () => { release({ chat: { ...CHAT, messages } }); await Promise.all([first, second]) })
    expect(probe.ctx.currentChat).toEqual(otherChat)
    expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
  })

  it.each(['legitimate', 'unknown', 'invalid', 'empty', 'stopped', 'foreign', 'task', 'duplicate', 'wrong-prompt'] as const)(
    'retires a legacy automatic draft only for a proven unkeyed regeneration (%s)', async mode => {
      await mount()
      const key = 'older-question'
      const envelope = { provider: 'DeepSeek', model: 'deepseek-v4-flash' }
      const draft = pending.save('Hola', CHAT.id, [], 'text', key, envelope, CHAT.userId)
      pending.enableAutomaticRetry(CHAT.id, key, 'text', envelope, CHAT.userId)
      const question = { id: 'q', chatId: CHAT.id, role: 'USER', content: mode === 'wrong-prompt' ? 'Otra pregunta' : 'Hola',
        metadata: { idempotencyKey: key } }
      const answer = { id: 'a', chatId: mode === 'foreign' ? 'other' : CHAT.id, role: 'ASSISTANT',
        content: mode === 'empty' ? ' ' : 'Otra respuesta', metadata: JSON.stringify({
          ...(mode !== 'unknown' && { regeneration: { attempt: mode === 'invalid' ? -1 : 1 } }),
          ...(mode === 'task' && { source: 'agent-task' }),
          ...(mode === 'stopped' && { stoppedByUser: true }),
        }) }
      const messages = [question, answer, ...(mode === 'duplicate' ? [{ ...question, id: 'q2' }] : [])]
      apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages } }))
      window.dispatchEvent(new Event('online'))
      await flush(12_000)
      const saved = pending.getTurn(CHAT.id, key, CHAT.userId)
      if (mode === 'legitimate') expect(saved).toBeUndefined()
      else expect(saved).toMatchObject({ id: draft.id, content: draft.content, retryPolicy: 'manual' })
      expect(apiClientMock.generateAIStream).not.toHaveBeenCalled()
      expect(apiClientMock.clearMessageById).not.toHaveBeenCalled()
    },
  )

  it('a replay is skipped when another answer already follows the turn (draft left behind)', async () => {
    await mount()
    streamBehaviour.next = ['fail-retryable', 'succeed']

    await act(async () => {
      await probe.ctx.addMessage('Hola', [], { ...CHAT, messages: [] }, false, 'text')
    })
    const key = streamCalls[0].data.idempotencyKey
    // Simulate a regeneration that answered the turn in another way (e.g. a
    // tab whose draft survived): the conversation already has a reply.
    apiClientMock.getChat = vi.fn(async () => ({ chat: { ...CHAT, messages: [
      { id: 'stored-question', chatId: CHAT.id, role: 'USER', content: 'Hola', metadata: { idempotencyKey: key } },
      { id: 'stored-regen', chatId: CHAT.id, role: 'ASSISTANT', content: 'otra respuesta', metadata: JSON.stringify({ regeneration: { attempt: 1 } }) },
    ] } }))

    await flush(120_000)
    expect(postsFor(key)).toHaveLength(1)
    expect(pending.getTurn(CHAT.id, key, 'user-1')).toBeUndefined()
  })

  it('a newer message supersedes the failed turn: it is never answered after it', async () => {
    await mount()
    streamBehaviour.next = ['fail-retryable', 'succeed']

    await act(async () => {
      await probe.ctx.addMessage('Primera', [], { ...CHAT, messages: [] }, false, 'text')
    })
    const oldKey = streamCalls[0].data.idempotencyKey

    await act(async () => {
      await probe.ctx.addMessage('Segunda', [], probe.ctx.currentChat, false, 'text')
    })
    expect(streamCalls).toHaveLength(2)
    const newKey = streamCalls[1].data.idempotencyKey
    expect(newKey).not.toBe(oldKey)
    expect(pending.getTurn(CHAT.id, oldKey, 'user-1')).toMatchObject({ terminalKind: 'superseded' })

    await flush(120_000)
    expect(postsFor(oldKey)).toHaveLength(1)
    expect(streamCalls).toHaveLength(2)
  })
})
