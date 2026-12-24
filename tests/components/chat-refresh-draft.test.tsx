import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { createUploadNavigation } from '@/hooks/use-composer-uploads'

const source = readFileSync('lib/chat-context-integrated.tsx', 'utf8')
const tree = ts.createSourceFile('chat-context.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let expression = ''
let clearExpression = ''
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'selectChat' && node.initializer && ts.isCallExpression(node.initializer)) expression = node.initializer.arguments[0].getText(tree)
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'clearCurrentChat' && node.initializer && ts.isCallExpression(node.initializer)) clearExpression = node.initializer.arguments[0].getText(tree)
  ts.forEachChild(node, visit)
}
visit(tree)
const compile = (code: string) => ts.transpileModule(`const callback = ${code}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
}).outputText
const selectCode = compile(expression)
const clearCode = compile(clearExpression)
function fixture(currentId = 'chat-a') {
  const target = { id: 'chat-a', messages: [{ id: 'answer', role: 'ASSISTANT', content: 'Listo' }] }
  type Request = { resolve: (response: unknown) => void; reject: (error: unknown) => void }
  const reads: Request[] = []
  const session = new AbortController()
  let draftFiles = ['draft.docx']
  const host: Record<string, any> = {
    authSessionSignal: () => session.signal, currentUserIdRef: { current: "owner" },
    deliveryNotice: { current: null }, getAllPending: () => [],
    activeVisitRef: { current: null }, historyReadsRef: { current: new Map() },
    toast: { error: vi.fn() }, console: { error: vi.fn() },
    currentChatRef: { current: { ...target, id: currentId } }, latestSelectedChatIdRef: { current: currentId },
    streamControllersRef: { current: new Map() }, bg: { get: () => undefined }, chatsRef: { current: [target] },
    setCurrentChat: vi.fn(), setChats: vi.fn(), applyChatModelSelection: vi.fn(),
    setUploadedFiles: vi.fn((files) => { draftFiles = files }),
    apiClient: { getChat: vi.fn(() => new Promise((resolve, reject) => { reads.push({ resolve, reject }) })) },
    localStorage: window.localStorage,
  }
  const uploadNavigation = createUploadNavigation(() => {
    const selected = host.latestSelectedChatIdRef.current
    return host.historyReadsRef.current.has(selected) ? selected : null
  })
  host.uploadNavigation = uploadNavigation
  const select = new Function(...Object.keys(host), `${selectCode}; return callback`)(...Object.values(host))
  return { host, target, select, session, reads, uploadNavigation, finish: () => reads[0].resolve({ chat: target }), files: () => draftFiles, attach: (files: string[]) => { draftFiles = files } }
}

describe('chat refresh preserves a follow-up draft', () => {
  it('confirms a destination only after a fresh read for the same account and visit', async () => {
    const f = fixture('chat-b')
    const confirmed = vi.fn()
    const load = f.select('chat-a', confirmed)
    expect(confirmed).not.toHaveBeenCalled()
    f.reads[0].resolve({ chat: { ...f.target, userId: "owner" } })
    await load
    expect(confirmed).toHaveBeenCalledOnce()
    const stillThere = confirmed.mock.calls[0][0]
    expect(stillThere()).toBe(true)
    const next = f.select('chat-b')
    expect(stillThere()).toBe(false)
    f.reads[1].resolve({ chat: { id: "chat-b", userId: "owner", messages: [] } })
    await next
    expect(stillThere()).toBe(false)
  })

  it.each(['failure', 'wrong chat', 'wrong owner', 'missing owner', 'deleted', 'other selection', 'logout'])(
    'does not attach to a cached preview after %s', async cause => {
      const f = fixture('chat-b')
      const confirmed = vi.fn()
      const load = f.select('chat-a', confirmed)
      const next = cause === 'other selection' ? f.select('chat-c') : null
      if (cause === 'logout') f.session.abort()
      if (cause === 'failure') f.reads[0].reject(new Error('failed'))
      else f.reads[0].resolve({ chat: {
        ...f.target, id: cause === 'wrong chat' ? 'other' : f.target.id,
        userId: cause === 'missing owner' ? undefined : cause === 'wrong owner' ? 'other' : 'owner',
        deletedAt: cause === 'deleted' ? '2026-01-01' : null,
      } })
      await load
      if (next) {
        f.reads[1].resolve({ chat: { id: 'chat-c', userId: 'owner', messages: [] } })
        await next
      }
      expect(confirmed).not.toHaveBeenCalled()
    },
  )

  it('keeps attachments during the same-chat completion refresh', async () => {
    const f = fixture()
    const upload = f.uploadNavigation.signal('chat-a')
    const load = f.select('chat-a')
    f.finish()
    await load
    expect(f.files()).toEqual(['draft.docx'])
    expect(f.host.setUploadedFiles).not.toHaveBeenCalled()
    expect(upload?.aborted).toBe(false)
    expect(f.uploadNavigation.signal('chat-a')).toBe(upload)
  })

  it('clears on navigation once and keeps attachments added while loading the new chat', async () => {
    const f = fixture('chat-b')
    const upload = f.uploadNavigation.signal('chat-b')
    const load = f.select('chat-a')
    expect(upload?.aborted).toBe(true)
    expect(f.uploadNavigation.signal('chat-b')).toBeNull()
    const next = f.uploadNavigation.signal('chat-a')
    expect(f.files()).toEqual([])
    f.attach(['new-chat-draft.xlsx'])
    f.finish()
    await load
    expect(f.files()).toEqual(['new-chat-draft.xlsx'])
    expect(f.host.setUploadedFiles).toHaveBeenCalledTimes(1)
    expect(next?.aborted).toBe(false)
    expect(f.uploadNavigation.signal('chat-a')).toBe(next)
  })

  it('retires a selection while a different uncached history is still pending', async () => {
    const f = fixture()
    const upload = f.uploadNavigation.signal('chat-a')
    const load = f.select('uncached')
    expect(f.host.setCurrentChat).not.toHaveBeenCalled()
    expect(upload?.aborted).toBe(true)
    expect(f.uploadNavigation.signal('chat-a')).toBeNull()
    f.reads[0].reject(new Error('temporary failure'))
    await load
    expect(f.files()).toEqual([])
    expect(f.uploadNavigation.signal('chat-a')?.aborted).toBe(false)
    expect(upload?.aborted).toBe(true)
  })

  it.each(["owner", "logout"])("ignores delayed history after a change of %s", async change => {
    const f = fixture()
    const load = f.select("chat-a")
    if (change === "owner") f.host.currentUserIdRef.current = "other"
    else f.session.abort()
    f.host.setCurrentChat.mockClear()
    f.host.applyChatModelSelection.mockClear()
    localStorage.removeItem("currentChatId")
    f.finish()
    await load
    expect(f.host.setChats).not.toHaveBeenCalled()
    expect(f.host.setCurrentChat).not.toHaveBeenCalled()
    expect(f.host.applyChatModelSelection).not.toHaveBeenCalled()
    expect(localStorage.getItem("currentChatId")).toBeNull()
    expect(f.host.historyReadsRef.current.size).toBe(0)
  })

  it("lets a different chat fill its own cache without stealing focus", async () => {
    const f = fixture()
    const first = f.select("chat-a")
    const second = f.select("chat-b")
    f.host.setCurrentChat.mockClear()
    f.host.applyChatModelSelection.mockClear()
    f.finish()
    await first
    const other = { id: "chat-b", messages: [] }
    expect(f.host.setChats.mock.calls[0][0]([])).toEqual([f.target])
    expect(f.host.setCurrentChat.mock.calls[0][0](other)).toBe(other)
    expect(f.host.applyChatModelSelection).not.toHaveBeenCalled()
    f.reads[1].resolve({ chat: other })
    await second
    expect(f.host.applyChatModelSelection).toHaveBeenCalledWith(other)
    expect(f.host.historyReadsRef.current.size).toBe(0)
  })

  it("rejects history with a different conversation id, including on retry", async () => {
    const f = fixture()
    const first = f.select("chat-a")
    f.host.setCurrentChat.mockClear()
    f.reads[0].resolve({ chat: { ...f.target, id: "chat-b" } })
    await first
    expect(f.host.setChats).not.toHaveBeenCalled()
    expect(f.host.setCurrentChat).not.toHaveBeenCalled()
    const { action } = f.host.toast.error.mock.calls[0][1]
    const next = f.select("chat-b")
    action.onClick()
    expect(f.host.apiClient.getChat).toHaveBeenCalledTimes(2)
    f.reads[1].resolve({ chat: { ...f.target, id: "chat-b" } })
    await next
  })

  it("does not let the finishing catch-up poll update another visit to the same chat", async () => {
    vi.useFakeTimers()
    try {
      const f = fixture()
      const load = f.select("chat-a")
      const prompt = { id: "request", role: "USER", content: "¿Está listo?" }
      f.reads[0].resolve({ chat: { ...f.target, messages: [prompt] } })
      await load
      await vi.advanceTimersByTimeAsync(1200)
      expect(f.reads).toHaveLength(2)
      const next = f.select("chat-a")
      f.reads[2].resolve({ chat: f.target })
      await next
      f.host.setCurrentChat.mockClear()
      f.host.setChats.mockClear()
      f.reads[1].resolve({ chat: { ...f.target, messages: [prompt, ...f.target.messages] } })
      await vi.runAllTimersAsync()
      expect(f.reads).toHaveLength(3)
      expect(f.host.setCurrentChat).not.toHaveBeenCalled()
      expect(f.host.setChats).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})

describe('explicit clearing never clears an unsent draft or adopts a different visit', () => {
  function clearing() {
    const f = fixture()
    const h = f.host
    const ack = Promise.withResolvers<unknown>()
    const currentChat = { ...f.target, userId: 'owner' }
    h.currentChatRef.current = currentChat
    h.currentChat = currentChat
    h.chatsRef.current = [currentChat]
    h.user = { id: 'owner' }
    h.isAuthenticated = true
    h.retrySignalRef = { current: new AbortController().signal }
    h.apiClient.clearChat = vi.fn(() => ack.promise)
    const clear = new Function(...Object.keys(h), clearCode + ';return callback')(...Object.values(h))
    return { f, h, currentChat, clear, ack }
  }
  it.each(['owner', 'missing identity'])('does not clear a chat with a different %s', async cause => {
    const { h, currentChat, clear, ack } = clearing()
    currentChat.userId = cause === 'owner' ? 'other' : ''
    ack.resolve({ message: 'ok' })
    await clear()
    expect(h.apiClient.clearChat).not.toHaveBeenCalled()
  })
  it.each(['different chat', 'pending navigation', 'return to A', 'account', 'session', 'new messages', 'failed clear'])(
    'ignores a stale clear result after %s', async cause => {
      const { h, f, clear, ack, currentChat } = clearing()
      const wait = clear()
      expect(h.apiClient.clearChat).toHaveBeenCalledWith(currentChat.id)
      if (cause === 'different chat') h.currentChatRef.current = { ...currentChat, id: 'B' }
      if (cause === 'pending navigation') h.latestSelectedChatIdRef.current = 'B'
      if (cause === 'return to A') h.activeVisitRef.current = Symbol('other visit')
      if (cause === 'account') h.currentUserIdRef.current = 'other'
      if (cause === 'session') f.session.abort()
      if (cause === 'new messages') h.currentChatRef.current = { ...currentChat, messages: [...currentChat.messages, { id: 'second' }] }
      f.attach(['new.xlsx'])
      if (cause === 'failed clear') ack.reject(new Error('failed'))
      else ack.resolve({ message: 'ok' })
      await wait
      expect(h.setCurrentChat).not.toHaveBeenCalled()
      expect(h.setChats).not.toHaveBeenCalled()
      expect(f.files()).toEqual(['new.xlsx'])
    },
  )
  it('clears only the confirmed chat while preserving the next attachment', async () => {
    const { h, f, clear, ack, currentChat } = clearing()
    const wait = clear()
    f.attach(['new.xlsx'])
    ack.resolve({ message: 'ok' })
    await wait
    const other = { ...currentChat, id: 'different' }
    expect(h.setCurrentChat.mock.calls[0][0](currentChat).messages).toEqual([])
    expect(h.setCurrentChat.mock.calls[0][0](other)).toBe(other)
    const update = h.setChats.mock.calls[0][0]
    expect(update([currentChat, other])[0].messages).toEqual([])
    expect(update([currentChat, other])[1]).toBe(other)
    expect(f.files()).toEqual(['new.xlsx'])
  })
})
