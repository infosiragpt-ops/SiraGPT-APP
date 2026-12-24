import * as React from "react"
import { readFileSync } from "node:fs"
import path from "node:path"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  AGENTS_NEW_CHAT_HISTORY_FLAG,
  conversationIdFromLocation,
  isAgentsNewChatHistoryState,
  isPersistableConversationId,
  markAgentsNewChatHistoryState,
  resolveAgentsBaseRouteDecision,
  resolveAgentsConversationUrl,
  syncAgentsConversationUrl,
} from "@/lib/agents-home-path"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { ChatSearchDialog } from "@/components/ChatSearchDialog"

const mockSelectChat = vi.hoisted(() => vi.fn())
const mockRouterPush = vi.hoisted(() => vi.fn())
const mockPathname = vi.hoisted(() => ({ value: "/agentes/qa-chat-alta" }))
const mockSearchChats = vi.hoisted(() => vi.fn(async () => ({ chats: [], hasMore: false })))
const mockListProjects = vi.hoisted(() => vi.fn(async () => []))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush, replace: vi.fn() }),
  usePathname: () => mockPathname.value,
}))

vi.mock("@/lib/auth-context-integrated", () => ({
  useAuth: () => ({ user: { id: "qa-owner" }, isAuthenticated: true }),
}))

vi.mock("@/lib/chat-context-integrated", () => {
  const listValue = {
    chats: [
      { id: "qa-other", userId: "qa-other-owner", title: "Another user's document", updatedAt: "2026-12-18T10:10:00Z" },
      { id: "qa-chat-alta", userId: "qa-owner", title: "QA Word · Dos «alta» mismo párrafo", updatedAt: "2026-12-18T10:00:00Z" },
      { id: "qa-chat-boreal", userId: "qa-owner", title: "QA Word · Presupuesto Boreal", updatedAt: "2026-12-18T10:05:00Z" },
    ],
    selectChat: mockSelectChat,
    currentChat: { id: "qa-chat-alta" },
    loadMoreChats: vi.fn(),
    hasMoreChats: false,
    isLoadingMore: false,
  }
  return {
    useChat: () => listValue,
    useChatList: () => listValue,
  }
})

vi.mock("@/lib/api", () => ({
  apiClient: {
    searchChats: mockSearchChats,
    listProjects: mockListProjects,
  },
}))

describe("agents conversation URL sync & reload preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPathname.value = "/agentes/qa-chat-alta"
    window.history.replaceState(null, "", "/agentes/qa-chat-alta")
    if (typeof HTMLElement !== "undefined") {
      HTMLElement.prototype.scrollIntoView = vi.fn()
    }
  })

  afterEach(() => {
    cleanup()
    window.history.replaceState(null, "", "/")
  })

  it("updates browser URL bidirectionally (Alta -> Boreal -> Alta) so reload preserves the active chat", () => {
    // 1. Start on Alta, switch to Boreal
    expect(conversationIdFromLocation(window.location.pathname, window.location.search)).toBe("qa-chat-alta")
    const pushSpy = vi.spyOn(window.history, "pushState")

    expect(syncAgentsConversationUrl("qa-chat-boreal")).toBe("/agentes/qa-chat-boreal")
    expect(window.location.pathname).toBe("/agentes/qa-chat-boreal")
    expect(conversationIdFromLocation(window.location.pathname, window.location.search)).toBe("qa-chat-boreal")
    expect(pushSpy).toHaveBeenCalledTimes(1)

    // Idempotent when already on Boreal (no duplicate history entry)
    expect(syncAgentsConversationUrl("qa-chat-boreal")).toBeNull()
    expect(pushSpy).toHaveBeenCalledTimes(1)

    // 2. Reverse direction: from Boreal, switch back to Alta
    expect(syncAgentsConversationUrl("qa-chat-alta")).toBe("/agentes/qa-chat-alta")
    expect(window.location.pathname).toBe("/agentes/qa-chat-alta")
    expect(conversationIdFromLocation(window.location.pathname, window.location.search)).toBe("qa-chat-alta")
    expect(pushSpy).toHaveBeenCalledTimes(2)
    pushSpy.mockRestore()
  })

  it("canonicalizes legacy ?id= query URLs, preserves non-id params, and resets URL on Nuevo chat", () => {
    window.history.replaceState(null, "", "/agentes?id=qa-chat-alta&computer=1")
    expect(syncAgentsConversationUrl("qa-chat-boreal")).toBe("/agentes/qa-chat-boreal?computer=1")
    expect(window.location.pathname).toBe("/agentes/qa-chat-boreal")
    expect(window.location.search).toBe("?computer=1")

    // Nuevo chat clears stale path id so reload stays on /agentes instead of reopening Boreal
    expect(syncAgentsConversationUrl(null)).toBe("/agentes?computer=1")
    expect(window.location.pathname).toBe("/agentes")
    expect(conversationIdFromLocation(window.location.pathname, window.location.search)).toBe("")
    expect(isAgentsNewChatHistoryState(window.history.state)).toBe(true)
  })

  it("Boreal -> Nuevo agente -> Back -> Forward stays on /agentes with empty new chat and preserves drafts (both soft popstate and remount)", () => {
    window.localStorage.clear()
    // Simulate browser history stack explicitly (jsdom pushState + popstate)
    const historyStack: Array<{ href: string; state: unknown }> = [
      { href: "/agentes/qa-chat-boreal", state: { __NA: true } },
    ]
    let historyIndex = 0
    const applyEntry = (idx: number) => {
      historyIndex = idx
      const entry = historyStack[idx]
      window.history.replaceState(entry.state, "", entry.href)
    }
    const pushEntry = (state: unknown, href: string) => {
      historyStack.splice(historyIndex + 1)
      historyStack.push({ href, state })
      applyEntry(historyStack.length - 1)
    }
    const fakeWin = {
      get location() { return window.location },
      history: {
        get state() { return historyStack[historyIndex].state },
        pushState: (state: unknown, _unused: string, url?: string | URL | null) => {
          pushEntry(state, String(url || window.location.pathname))
        },
        replaceState: (state: unknown, _unused: string, url?: string | URL | null) => {
          historyStack[historyIndex] = { href: String(url || window.location.pathname), state }
          window.history.replaceState(state, "", historyStack[historyIndex].href)
        },
      },
    } as unknown as Pick<Window, "location" | "history">

    applyEntry(0)
    window.localStorage.setItem("currentChatId", "qa-chat-boreal")

    // Mount a lightweight harness exercising the real useChatDraft + resolveAgentsBaseRouteDecision + syncAgentsConversationUrl
    const openedChats: Array<string | null> = []
    function NavDraftHarness({
      initialOpenChatId,
      onInspect,
    }: {
      initialOpenChatId: string | null
      onInspect: (api: {
        getOpenChatId: () => string | null
        getInput: () => string
        typeDraft: (text: string) => void
        clickNewAgent: () => void
        popTo: (index: number) => void
        selectChatId: (id: string) => void
      }) => void
    }) {
      const [openChatId, setOpenChatId] = React.useState<string | null>(initialOpenChatId)
      const [input, setInput] = React.useState("")
      const openRef = React.useRef<string | null>(openChatId)
      openRef.current = openChatId
      const draft = useChatDraft(openChatId, "user-qa")
      const didInitRef = React.useRef(false)
      const suppressSavedRef = React.useRef(false)

      // Initial mount / base-route guard (mirrors ChatInterface)
      React.useEffect(() => {
        const isInitialMount = !didInitRef.current
        didInitRef.current = true
        const decision = resolveAgentsBaseRouteDecision({
          pathname: window.location.pathname,
          search: window.location.search,
          historyState: fakeWin.history.state,
          openChatId: openRef.current,
          savedChatId: window.localStorage.getItem("currentChatId"),
          pendingUrlChatId: null,
          chatCreationInitiated: false,
          isInitialMount,
          suppressSavedRestore: suppressSavedRef.current,
        })
        if (decision === "clear_to_new") {
          suppressSavedRef.current = true
          window.localStorage.removeItem("currentChatId")
          markAgentsNewChatHistoryState({ win: fakeWin })
          setOpenChatId(null)
          openedChats.push(null)
        } else if (decision === "restore_saved") {
          const saved = window.localStorage.getItem("currentChatId")
          if (saved) {
            setOpenChatId(saved)
            syncAgentsConversationUrl(saved, { replace: true, win: fakeWin })
            openedChats.push(saved)
          }
        }
      }, [])

      // Restore per-chat draft on chat switch without losing pending (<350ms) drafts
      const prevScopeRef = React.useRef<string | null>(openChatId ?? "__new__")
      React.useEffect(() => {
        const scope = openChatId ?? "__new__"
        if (prevScopeRef.current === scope) return
        prevScopeRef.current = scope
        const restored = draft.loadInitial()
        setInput(restored ?? "")
      }, [openChatId, draft])

      React.useEffect(() => {
        onInspect({
          getOpenChatId: () => openRef.current,
          getInput: () => input,
          typeDraft: (text: string) => {
            setInput(text)
            draft.save(text)
          },
          clickNewAgent: () => {
            suppressSavedRef.current = true
            setOpenChatId(null)
            window.localStorage.removeItem("currentChatId")
            syncAgentsConversationUrl(null, { win: fakeWin })
            openedChats.push(null)
          },
          selectChatId: (id: string) => {
            suppressSavedRef.current = false
            setOpenChatId(id)
            window.localStorage.setItem("currentChatId", id)
            syncAgentsConversationUrl(id, { win: fakeWin })
            openedChats.push(id)
          },
          popTo: (index: number) => {
            applyEntry(index)
            const nextId = conversationIdFromLocation(window.location.pathname, window.location.search)
            if (!nextId) {
              const decision = resolveAgentsBaseRouteDecision({
                pathname: window.location.pathname,
                search: window.location.search,
                historyState: fakeWin.history.state,
                openChatId: openRef.current,
                savedChatId: window.localStorage.getItem("currentChatId"),
                pendingUrlChatId: null,
                chatCreationInitiated: false,
                fromPopState: true,
              })
              if (decision === "clear_to_new") {
                suppressSavedRef.current = true
                window.localStorage.removeItem("currentChatId")
                markAgentsNewChatHistoryState({ win: fakeWin })
                setOpenChatId(null)
                openedChats.push(null)
              }
            } else {
              suppressSavedRef.current = false
              setOpenChatId(nextId)
              window.localStorage.setItem("currentChatId", nextId)
              openedChats.push(nextId)
            }
          },
        })
      })

      return <div data-testid="nav-state">{`${openChatId ?? "__new__"}|${input}`}</div>
    }

    let api!: {
      getOpenChatId: () => string | null
      getInput: () => string
      typeDraft: (text: string) => void
      clickNewAgent: () => void
      popTo: (index: number) => void
      selectChatId: (id: string) => void
    }
    const view = render(<NavDraftHarness initialOpenChatId="qa-chat-boreal" onInspect={(a) => { api = a }} />)

    // Type a draft on Boreal (unsaved / inside debounce window!)
    act(() => { api.typeDraft("Borrador Boreal sin enviar") })
    expect(api.getInput()).toBe("Borrador Boreal sin enviar")

    // 1. From Boreal, click "Nuevo agente" -> pushes /agentes (does NOT overwrite Boreal in history)
    act(() => { api.clickNewAgent() })
    expect(historyStack.map((e) => e.href)).toEqual(["/agentes/qa-chat-boreal", "/agentes"])
    expect(isAgentsNewChatHistoryState(historyStack[1].state)).toBe(true)
    expect((historyStack[1].state as Record<string, unknown>).__NA).toBe(true)
    expect(window.location.pathname).toBe("/agentes")
    expect(api.getOpenChatId()).toBeNull()
    expect(api.getInput()).toBe("")

    // Type an independent draft on /agentes
    act(() => { api.typeDraft("Borrador nuevo agente") })
    expect(api.getInput()).toBe("Borrador nuevo agente")

    // 2. Back -> returns to Boreal and restores Boreal's draft (even within debounce!)
    act(() => { api.popTo(0) })
    expect(window.location.pathname).toBe("/agentes/qa-chat-boreal")
    expect(api.getOpenChatId()).toBe("qa-chat-boreal")
    expect(api.getInput()).toBe("Borrador Boreal sin enviar")
    expect(window.localStorage.getItem("currentChatId")).toBe("qa-chat-boreal")

    // 3a. Forward (soft popstate) -> stays on /agentes with empty new chat AND preserves /agentes draft
    act(() => { api.popTo(1) })
    expect(window.location.pathname).toBe("/agentes")
    expect(api.getOpenChatId()).toBeNull()
    expect(api.getInput()).toBe("Borrador nuevo agente")
    expect(window.localStorage.getItem("currentChatId")).toBeNull()

    // 3b. Simulate Next.js App Router remount on Forward (Boreal still held in ChatProvider + localStorage!)
    view.unmount()
    window.localStorage.setItem("currentChatId", "qa-chat-boreal")
    applyEntry(1)
    let remountedApi!: typeof api
    const remounted = render(<NavDraftHarness initialOpenChatId="qa-chat-boreal" onInspect={(a) => { remountedApi = a }} />)
    expect(window.location.pathname).toBe("/agentes")
    expect(remountedApi.getOpenChatId()).toBeNull()
    expect(window.localStorage.getItem("currentChatId")).toBeNull()
    // Boreal draft is still preserved when returning Back to Boreal
    act(() => { remountedApi.popTo(0) })
    expect(window.location.pathname).toBe("/agentes/qa-chat-boreal")
    expect(remountedApi.getOpenChatId()).toBe("qa-chat-boreal")
    expect(remountedApi.getInput()).toBe("Borrador Boreal sin enviar")
    remounted.unmount()
  })

  it("negative controls: Back/Forward between existing chats, base route cold load, and pending states", () => {
    // 1. Existing chats Alta <-> Boreal strip new-chat history flag and stay on their IDs
    window.history.replaceState({ [AGENTS_NEW_CHAT_HISTORY_FLAG]: true, __NA: true }, "", "/agentes")
    expect(syncAgentsConversationUrl("qa-chat-alta")).toBe("/agentes/qa-chat-alta")
    expect(isAgentsNewChatHistoryState(window.history.state)).toBe(false)
    expect(syncAgentsConversationUrl("qa-chat-boreal")).toBe("/agentes/qa-chat-boreal")
    expect(isAgentsNewChatHistoryState(window.history.state)).toBe(false)

    // Existing chat URL never triggers base-route clear
    expect(resolveAgentsBaseRouteDecision({
      pathname: "/agentes/qa-chat-boreal",
      historyState: { [AGENTS_NEW_CHAT_HISTORY_FLAG]: true },
      openChatId: "qa-chat-boreal",
      savedChatId: "qa-chat-boreal",
      pendingUrlChatId: null,
      chatCreationInitiated: false,
      isInitialMount: true,
      fromPopState: true,
    })).toBe("noop")

    // 2. Cold direct load of base /agentes (no new-chat marker, no popstate) still restores savedChatId
    expect(resolveAgentsBaseRouteDecision({
      pathname: "/agentes",
      historyState: null,
      openChatId: null,
      savedChatId: "qa-chat-boreal",
      pendingUrlChatId: null,
      chatCreationInitiated: false,
      isInitialMount: true,
      fromPopState: false,
    })).toBe("restore_saved")

    // Returning from /projects to /agentes without new-chat marker keeps the open chat synced
    expect(resolveAgentsBaseRouteDecision({
      pathname: "/agentes",
      historyState: null,
      openChatId: "qa-chat-boreal",
      savedChatId: "qa-chat-boreal",
      pendingUrlChatId: null,
      chatCreationInitiated: false,
      isInitialMount: true,
      fromPopState: false,
    })).toBe("sync_open_chat")

    // After Forward cleared to empty new chat, creating a brand-new chat (not initial mount) syncs its URL
    expect(resolveAgentsBaseRouteDecision({
      pathname: "/agentes",
      historyState: { [AGENTS_NEW_CHAT_HISTORY_FLAG]: true },
      openChatId: "qa-chat-new-1",
      savedChatId: null,
      pendingUrlChatId: null,
      chatCreationInitiated: false,
      isInitialMount: false,
      fromPopState: false,
    })).toBe("sync_open_chat")

    // 3. Pending states: temp-chat-*, isNewChatPending, chatCreationInitiated, and pendingUrlChatId MUST be noop
    for (const pendingInput of [
      { openChatId: "temp-chat-123", isNewChatPending: false, chatCreationInitiated: false, pendingUrlChatId: null },
      { openChatId: null, isNewChatPending: true, chatCreationInitiated: false, pendingUrlChatId: null },
      { openChatId: null, isNewChatPending: false, chatCreationInitiated: true, pendingUrlChatId: null },
      { openChatId: null, isNewChatPending: false, chatCreationInitiated: false, pendingUrlChatId: "qa-chat-alta" },
    ]) {
      expect(resolveAgentsBaseRouteDecision({
        pathname: "/agentes",
        historyState: { [AGENTS_NEW_CHAT_HISTORY_FLAG]: true },
        savedChatId: "qa-chat-boreal",
        isInitialMount: true,
        fromPopState: true,
        ...pendingInput,
      })).toBe("noop")
    }
  })

  it("negative controls: never writes temp/pending ids or mutates non-/agentes routes", () => {
    expect(isPersistableConversationId("temp-chat-123")).toBe(false)
    expect(isPersistableConversationId("pending")).toBe(false)
    expect(isPersistableConversationId("")).toBe(false)
    expect(isPersistableConversationId("qa-chat-boreal")).toBe(true)

    // Outside /agentes*, sync is strictly a no-op
    expect(resolveAgentsConversationUrl("/settings", "", "", "qa-chat-boreal")).toBeNull()
    expect(resolveAgentsConversationUrl("/projects/proj-1", "", "", "qa-chat-boreal")).toBeNull()
    expect(resolveAgentsConversationUrl("/auth/login", "", "", "qa-chat-boreal")).toBeNull()

    window.history.replaceState(null, "", "/projects/proj-1")
    expect(syncAgentsConversationUrl("qa-chat-boreal")).toBeNull()
    expect(window.location.pathname).toBe("/projects/proj-1")
  })

  it("ChatSearchDialog updates URL bidirectionally when switching chats already on /agentes/<id>", async () => {
    const onOpenChange = vi.fn()
    const { rerender } = render(<ChatSearchDialog open onOpenChange={onOpenChange} />)

    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.queryByText("Another user's document")).toBeNull()
    // On Alta, pick Boreal from search
    fireEvent.click(screen.getByText("QA Word · Presupuesto Boreal"))
    expect(mockSelectChat).toHaveBeenCalledWith("qa-chat-boreal")
    expect(window.location.pathname).toBe("/agentes/qa-chat-boreal")
    expect(mockRouterPush).not.toHaveBeenCalled()

    // Reverse: now on Boreal, pick Alta from search
    mockPathname.value = "/agentes/qa-chat-boreal"
    rerender(<ChatSearchDialog open onOpenChange={onOpenChange} />)
    fireEvent.click(screen.getByText("QA Word · Dos «alta» mismo párrafo"))
    expect(mockSelectChat).toHaveBeenCalledWith("qa-chat-alta")
    expect(window.location.pathname).toBe("/agentes/qa-chat-alta")
  })

  it("product wiring contract: sidebar handleChatClick, startNewChat, and chat-interface-enhanced keep URL synced on /agentes*", () => {
    const sidebarSrc = readFileSync(path.resolve(process.cwd(), "components/app-sidebar.tsx"), "utf8")
    const chatSrc = readFileSync(path.resolve(process.cwd(), "components/chat-interface-enhanced.tsx"), "utf8")

    const clickIdx = sidebarSrc.indexOf("const handleChatClick = (chatId: string)")
    expect(clickIdx).toBeGreaterThan(0)
    expect(sidebarSrc.slice(clickIdx, clickIdx + 700)).toContain("syncAgentsConversationUrl(chatId)")

    const newIdx = sidebarSrc.indexOf("const startNewChat = (mediaMode?: MediaMode)")
    expect(newIdx).toBeGreaterThan(0)
    const newChatSlice = sidebarSrc.slice(newIdx, newIdx + 1500)
    expect(newChatSlice).toContain("if (hasPathChatId) syncAgentsConversationUrl(null)")
    expect(newChatSlice).toContain("markAgentsNewChatHistoryState()")
    expect(newChatSlice).not.toContain("syncAgentsConversationUrl(null, { replace: true })")

    expect(chatSrc).toContain("syncAgentsConversationUrl(openId")
    expect(chatSrc).toContain("resolveAgentsBaseRouteDecision(")
    expect(chatSrc).toContain("window.addEventListener('popstate', onPopState)")
    expect(chatSrc).toContain("if (!pendingUrlChatIdRef.current || pendingUrlChatIdRef.current === currentChat.id)")
    // Base-route noop (e.g. pending new chat in another tab) must return instead of falling through to selectChat(savedChatId).
    expect(chatSrc).toMatch(/if \(decision === 'noop'\) \{\s*if \(!currentChat\?\.id && !isNewChatPending && !pendingUrlChatIdRef\.current\) \{\s*markAgentsNewChatHistoryState\(\);\s*\}\s*return;\s*\}/)
    // Foreground queue drain must wait for initial document-edit recovery check before posting a queued edit.
    expect(chatSrc).toContain("isCurrentChatLocalJobBusy || isDocumentEditRecoveryChecking")
    expect(chatSrc).toContain("hasRenderableMessages = (currentChat?.messages?.length || 0) > 0 || queuedDisplayMessages.length > 0")

    const contextSrc = readFileSync(path.resolve(process.cwd(), "lib/chat-context-integrated.tsx"), "utf8")
    expect(contextSrc).toMatch(/if \(action === null\) \{\s*latestSelectedChatIdRef\.current = null/)
  })
})
