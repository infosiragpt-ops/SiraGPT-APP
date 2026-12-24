import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useLayoutEffect, useRef } from "react"

import { clearAllChatDrafts, useChatDraft } from "@/hooks/use-chat-draft"
import { useComposerPrefill } from "@/hooks/use-composer-prefill"
import { COMPOSER_PREFILL_EVENT, consumeComposerPrefill, setComposerPrefill } from "@/lib/chat/chat-actions"

const alice = { ownerId: "alice" as string | null, chatId: "chat-A" as string | null }
const request = () => setComposerPrefill("A brief", { ownerId: "alice", sourceChatId: "chat-A", skill: "skill-creator" })
function composer() {
  const occupied = vi.fn()
  const creator = vi.fn()
  const setInput = vi.fn()
  const hook = renderHook(({ ownerId, chatId }: typeof alice) => {
    const draft = useChatDraft(chatId, ownerId)
    const inputRef = useRef("")
    useLayoutEffect(() => { inputRef.current = draft.loadInitial() ?? "" }, [ownerId, chatId, draft.loadInitial])
    useComposerPrefill({ ownerId, chatId, draft, inputRef, setInput, onOccupied: occupied, onCreateSkill: creator })
    return { draft, inputRef }
  }, { initialProps: alice })
  return { ...hook, occupied, setInput, creator }
}

describe("useChatDraft", () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    window.localStorage.clear()
    window.sessionStorage.clear()
  })

  it("hands a brief to the requested new chat only once and leaves the source unchanged", () => {
    const h = composer()
    act(() => { h.result.current.draft.save("original"); request() })
    expect(h.setInput).not.toHaveBeenCalled()
    h.rerender({ ...alice, chatId: null })
    expect(h.setInput).toHaveBeenCalledExactlyOnceWith("A brief")
    expect(h.creator).toHaveBeenCalledExactlyOnceWith(true)
    expect(h.result.current.inputRef.current).toBe("A brief")
    expect(h.result.current.draft.loadInitial()).toBe("A brief")
    h.rerender(alice)
    expect(h.result.current.draft.loadInitial()).toBe("original")
    h.rerender({ ...alice, chatId: null })
    expect(h.setInput).toHaveBeenCalledTimes(1)
  })

  it.each([{ ownerId: "bob", chatId: null }, { ownerId: "alice", chatId: "another" },
    { ownerId: null, chatId: null }])("cancels the handoff after moving to %j", destination => {
    const h = composer()
    act(request)
    h.rerender(destination)
    h.rerender({ ...alice, chatId: null })
    act(() => vi.advanceTimersByTime(600))
    expect(h.setInput).not.toHaveBeenCalled()
    expect(h.result.current.draft.loadInitial()).toBeNull()
    expect(h.creator).not.toHaveBeenCalled()
    expect(window.localStorage.length).toBe(0)
  })

  it("ignores a handoff from another source and an unowned legacy event", () => {
    const h = composer()
    act(() => {
      setComposerPrefill("wrong source", { ownerId: "alice", sourceChatId: "elsewhere" })
      window.dispatchEvent(new CustomEvent(COMPOSER_PREFILL_EVENT, { detail: { text: "legacy" } }))
    })
    h.rerender({ ...alice, chatId: null })
    expect(h.setInput).not.toHaveBeenCalled()
  })

  it("keeps the existing home draft and warns once instead of replacing it", () => {
    window.localStorage.setItem("sira:chat-draft:alice:__new__", "mine")
    const h = composer()
    act(request)
    h.rerender({ ...alice, chatId: null })
    expect(h.occupied).toHaveBeenCalledTimes(1)
    expect(h.creator).toHaveBeenCalledExactlyOnceWith(false)
    expect(h.setInput).not.toHaveBeenCalled()
    expect(h.result.current.draft.loadInitial()).toBe("mine")
    expect(consumeComposerPrefill("alice")).toBeNull()
  })

  it("allows the immediate correction only on the mounted chat and does not defer it", () => {
    const h = composer()
    act(() => setComposerPrefill("No era eso. Lo que quiero es: "))
    expect(h.result.current.inputRef.current).toBe("No era eso. Lo que quiero es:")
    expect(h.creator).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
    h.rerender({ ownerId: "bob", chatId: null })
    act(() => vi.advanceTimersByTime(600))
    expect(h.result.current.inputRef.current).toBe("")
    expect(h.result.current.draft.loadInitial()).toBeNull()
    expect(h.setInput).toHaveBeenCalledTimes(1)
  })

  it("keeps the deliberate live handoff with session storage blocked", () => {
    const h = composer()
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("blocked") })
    try { act(request) } finally { set.mockRestore() }
    h.rerender({ ...alice, chatId: null })
    expect(h.setInput).toHaveBeenCalledExactlyOnceWith("A brief")
  })

  it("does not transfer a temporary follow-up after leaving and returning to the same account", () => {
    const temporary = "temp-chat-one"
    const hook = renderHook((owner: string) => useChatDraft(temporary, owner), { initialProps: "alice" })
    const previous = hook.result.current
    hook.rerender("bob")
    hook.rerender("alice")
    act(() => { hook.result.current.save("new version"); previous.adoptTemporary(temporary, "real") })
    expect(hook.result.current.loadInitial()).toBe("new version")
    expect(localStorage.getItem("sira:chat-draft:alice:real")).toBeNull()
  })

  it("drops unowned, expired and signed-out handoffs without importing the text", () => {
    window.sessionStorage.setItem("sira:composer-prefill", JSON.stringify({ text: "legacy", at: Date.now() }))
    expect(consumeComposerPrefill("alice")).toBeNull()
    request()
    vi.advanceTimersByTime(301000)
    expect(consumeComposerPrefill("alice")).toBeNull()
    request()
    clearAllChatDrafts()
    expect(consumeComposerPrefill("alice")).toBeNull()
  })

  it("checks the recipient before reading the saved text and rechecks a partial write", () => {
    request()
    const read = vi.spyOn(Storage.prototype, "getItem")
    try {
      expect(consumeComposerPrefill("bob")).toBeNull()
      expect(read).not.toHaveBeenCalledWith("sira:composer-prefill:v2")
    } finally { read.mockRestore() }
    request()
    window.sessionStorage.setItem("sira:composer-prefill:owner", "bob")
    expect(consumeComposerPrefill("bob")).toBeNull()
  })

  it("persists and restores a draft before the first chat exists", () => {
    const first = renderHook(() => useChatDraft(null, "user-a"))

    act(() => {
      first.result.current.save("primer prompt importante")
      vi.advanceTimersByTime(350)
    })

    expect(window.localStorage.getItem("sira:chat-draft:user-a:__new__"))
      .toBe("primer prompt importante")

    first.unmount()
    const restored = renderHook(() => useChatDraft(undefined, "user-a"))
    expect(restored.result.current.loadInitial()).toBe("primer prompt importante")
  })

  it("keeps the new-chat draft isolated per account and clears it on send", () => {
    const accountA = renderHook(() => useChatDraft(null, "user-a"))
    const accountB = renderHook(() => useChatDraft(null, "user-b"))

    act(() => {
      accountA.result.current.save("solo A")
      accountB.result.current.save("solo B")
      vi.advanceTimersByTime(350)
    })

    expect(accountA.result.current.loadInitial()).toBe("solo A")
    expect(accountB.result.current.loadInitial()).toBe("solo B")

    act(() => accountA.result.current.clear())
    expect(accountA.result.current.loadInitial()).toBeNull()
    expect(accountB.result.current.loadInitial()).toBe("solo B")

    clearAllChatDrafts()
    expect(accountB.result.current.loadInitial()).toBeNull()
  })

  it("flushes a pending write into the chat scope captured at save time", () => {
    const hook = renderHook(
      ({ chatId }) => useChatDraft(chatId, "user-a"),
      { initialProps: { chatId: "chat-a" as string | null } },
    )

    act(() => hook.result.current.save("borrador de A"))
    hook.rerender({ chatId: "chat-b" })
    act(() => vi.advanceTimersByTime(350))

    expect(window.localStorage.getItem("sira:chat-draft:user-a:chat-a")).toBe("borrador de A")
    expect(window.localStorage.getItem("sira:chat-draft:user-a:chat-b")).toBeNull()
  })

  it("restores an unflushed (<350ms) draft immediately when navigating Back/Forward between Boreal and /agentes", () => {
    const hook = renderHook(
      ({ chatId }) => useChatDraft(chatId, "user-a"),
      { initialProps: { chatId: "qa-chat-boreal" as string | null } },
    )

    // Type in Boreal and leave before the 350ms debounce flushes
    act(() => hook.result.current.save("borrador Boreal rapido"))
    hook.rerender({ chatId: null })
    expect(hook.result.current.loadInitial()).toBeNull()

    // Type in /agentes (__new__) and immediately press Back to Boreal (<350ms)
    act(() => hook.result.current.save("borrador nuevo agente"))
    hook.rerender({ chatId: "qa-chat-boreal" })
    expect(hook.result.current.loadInitial()).toBe("borrador Boreal rapido")

    // Immediately press Forward to /agentes (<350ms) -> restores __new__ draft without losing Boreal's
    hook.rerender({ chatId: null })
    expect(hook.result.current.loadInitial()).toBe("borrador nuevo agente")

    act(() => vi.advanceTimersByTime(350))
    expect(window.localStorage.getItem("sira:chat-draft:user-a:qa-chat-boreal")).toBe("borrador Boreal rapido")
    expect(window.localStorage.getItem("sira:chat-draft:user-a:__new__")).toBe("borrador nuevo agente")
  })

  it("does not revive an old debounce over a more recent tab after A → B → A", () => {
    const first = renderHook((owner: string) => useChatDraft("chat", owner), { initialProps: "alice" })
    act(() => first.result.current.save("first"))
    const stale = first.result.current
    first.rerender("bob")
    const peer = renderHook(() => useChatDraft("chat", "alice"))
    act(() => peer.result.current.save("newer"))
    peer.unmount()
    act(() => stale.save("late Alice text"))
    expect(first.result.current.loadInitial()).toBeNull()
    first.rerender("alice")
    expect(first.result.current.loadInitial()).toBe("newer")
    act(() => { stale.clear(); vi.advanceTimersByTime(500) })
    expect(window.localStorage.getItem("sira:chat-draft:alice:chat")).toBe("newer")
    expect(window.localStorage.getItem("sira:chat-draft:bob:chat")).toBeNull()
  })

  it("keeps an immediate empty edit across Back without clearing a later change in another tab", () => {
    const key = "sira:chat-draft:alice:chat"
    localStorage.setItem(key, "original")
    const hook = renderHook((id: string | null) => useChatDraft(id, "alice"), { initialProps: "chat" as string | null })
    expect(hook.result.current.loadInitial()).toBe("original")
    act(() => hook.result.current.save(""))
    hook.rerender(null)
    hook.rerender("chat")
    expect(hook.result.current.loadInitial()).toBeNull()
    localStorage.setItem(key, "otra pestaña")
    act(() => vi.advanceTimersByTime(350))
    expect(hook.result.current.loadInitial()).toBe("otra pestaña")
  })

  it.each(["save", "clear"] as const)("leaves another tab's draft intact on a late %s", operation => {
    const key = "sira:chat-draft:alice:chat"
    window.localStorage.setItem(key, "initial")
    const hook = renderHook(() => useChatDraft("chat", "alice"))
    expect(hook.result.current.loadInitial()).toBe("initial")
    act(() => hook.result.current.save("unsaved"))
    window.localStorage.setItem(key, "another tab")
    if (operation === "clear") act(() => hook.result.current.clear())
    act(() => vi.advanceTimersByTime(500))
    expect(window.localStorage.getItem(key)).toBe("another tab")
    expect(hook.result.current.loadInitial()).toBe("another tab")
  })

  it("does not assume a missing draft when the first read fails", () => {
    const key = "sira:chat-draft:alice:chat"
    window.localStorage.setItem(key, "initial")
    const hook = renderHook(() => useChatDraft("chat", "alice"))
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
      throw new DOMException("Storage unavailable")
    })
    try { act(() => hook.result.current.save("unconfirmed")) } finally { get.mockRestore() }
    act(() => vi.advanceTimersByTime(500))
    expect(window.localStorage.getItem(key)).toBe("initial")
  })

  it.each([0, 400])("adopts the latest follow-up after %i ms and never rewrites the temporary key", delay => {
    const { result, rerender, unmount } = renderHook(
      ({ chatId }) => useChatDraft(chatId, "user-a"), { initialProps: { chatId: "" } },
    )
    const confirm = result.current.adoptTemporary
    rerender({ chatId: "temp-chat-1" })
    act(() => {
      result.current.save("antes")
      vi.advanceTimersByTime(400)
      result.current.save("segunda instrucción")
      vi.advanceTimersByTime(delay)
      confirm("temp-chat-1", "confirmed")
    })
    rerender({ chatId: "confirmed" })
    expect(result.current.loadInitial()).toBe("segunda instrucción")
    unmount()
    expect(window.localStorage.getItem("sira:chat-draft:user-a:confirmed")).toBe("segunda instrucción")
    expect(window.localStorage.getItem("sira:chat-draft:user-a:temp-chat-1")).toBeNull()
  })

  it("rejects unrelated handoffs and keeps the target draft when already saved", () => {
    const { result, rerender } = renderHook(({ owner }) => useChatDraft("temp-chat-1", owner), {
      initialProps: { owner: "user-a" },
    })
    const confirm = result.current.adoptTemporary
    window.localStorage.setItem("sira:chat-draft:user-a:confirmed", "ya escrito")
    act(() => {
      result.current.save("borrador")
      confirm("temp-chat-other", "other")
      confirm("temp-chat-1", "temp-chat-2")
      confirm("temp-chat-1", "confirmed")
      vi.advanceTimersByTime(400)
    })
    expect(result.current.loadInitial()).toBe("borrador")
    expect(window.localStorage.getItem("sira:chat-draft:user-a:other")).toBeNull()
    expect(window.localStorage.getItem("sira:chat-draft:user-a:temp-chat-2")).toBeNull()
    expect(window.localStorage.getItem("sira:chat-draft:user-a:confirmed")).toBe("ya escrito")
    rerender({ owner: "user-b" })
    act(() => confirm("temp-chat-1", "later"))
    expect(window.localStorage.getItem("sira:chat-draft:user-a:later")).toBeNull()
    expect(result.current.loadInitial()).toBeNull()
  })

  it("does not restore drafts from the debounce queue after sign-out", () => {
    const { result, unmount } = renderHook(() => useChatDraft("temp-chat-1", "user-a"))
    act(() => {
      result.current.save("pendiente de guardar")
      clearAllChatDrafts()
      result.current.adoptTemporary("temp-chat-1", "confirmed")
    })
    unmount()
    expect(window.localStorage.length).toBe(0)
  })

  it("restores only the destination draft and web choice during navigation", () => {
    const home = { owner: "alice", id: null as string | null }
    const existing = { owner: "alice", id: "B" }
    const { result, rerender } = renderHook(({ owner, id }) => useChatDraft(id, owner), { initialProps: home })
    act(() => {
      result.current.save("Cita la fuente")
      result.current.setWebSearch(true)
    })
    rerender(existing)
    expect(result.current.loadInitial()).toBeNull()
    expect(result.current.webSearch).toBe(false)
    act(() => result.current.save("Texto propio"))
    rerender(home)
    expect(result.current.loadInitial()).toBe("Cita la fuente")
    expect(result.current.webSearch).toBe(true)
    rerender(existing)
    expect(result.current.loadInitial()).toBe("Texto propio")
    expect(result.current.webSearch).toBe(false)
    rerender({ ...home, owner: "bob" })
    expect(result.current.loadInitial()).toBeNull()
    expect(result.current.webSearch).toBe(false)
    rerender(home)
    expect(result.current.loadInitial()).toBe("Cita la fuente")
    expect(result.current.webSearch).toBe(false)
  })

  it("transfers a deliberate web choice only with that submission and keeps a later deselection", () => {
    const { result, rerender } = renderHook(({ id }) => useChatDraft(id, "alice"), {
      initialProps: { id: null as string | null },
    })
    const first = result.current
    act(() => {
      first.setWebSearch(true)
      first.startTemporary("temp-chat-1")
    })
    rerender({ id: "temp-chat-1" })
    expect(result.current.webSearch).toBe(true)
    act(() => {
      result.current.save("El segundo mensaje")
      result.current.setWebSearch(false)
      first.adoptTemporary("temp-chat-1", "C")
    })
    rerender({ id: "C" })
    expect(result.current.loadInitial()).toBe("El segundo mensaje")
    expect(result.current.webSearch).toBe(false)
    rerender({ id: null })
    expect(result.current.loadInitial()).toBeNull()
    expect(result.current.webSearch).toBe(false)
  })

  it("moves the first follow-up only when its exact pending scope is confirmed", () => {
    const { result, rerender } = renderHook(({ id }) => useChatDraft(id, "alice"), {
      initialProps: { id: null as string | null },
    })
    const initial = result.current
    act(() => {
      initial.save("Siguiente consulta")
      initial.setWebSearch(true)
    })
    rerender({ id: "B" })
    act(() => initial.adoptTemporary(null, "C"))
    expect(result.current.webSearch).toBe(false)
    expect(result.current.loadInitial()).toBeNull()
    rerender({ id: null })
    expect(result.current.webSearch).toBe(true)
    expect(result.current.loadInitial()).toBe("Siguiente consulta")
    act(() => initial.adoptTemporary(null, "C"))
    expect(result.current.loadInitial()).toBe("Siguiente consulta")
    act(() => result.current.adoptTemporary(null, "D"))
    rerender({ id: "D" })
    expect(result.current.webSearch).toBe(true)
    expect(result.current.loadInitial()).toBe("Siguiente consulta")
    rerender({ id: null })
    expect(result.current.webSearch).toBe(false)
    expect(result.current.loadInitial()).toBeNull()
    expect(window.localStorage.getItem("sira:chat-draft:alice:C")).toBeNull()
  })

  it("preserves the last durable follow-up if a full store refuses the confirmed key", () => {
    const source = "sira:chat-draft:alice:temp-chat-full"
    window.localStorage.setItem(source, "Texto pendiente")
    const { result, rerender, unmount } = renderHook(({ id }) => useChatDraft(id, "alice"), {
      initialProps: { id: "temp-chat-full" },
    })
    const denied = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage full", "QuotaExceededError")
    })
    try {
      act(() => result.current.adoptTemporary("temp-chat-full", "C"))
      rerender({ id: "C" })
      expect(result.current.loadInitial()).toBe("Texto pendiente")
      unmount()
      expect(window.localStorage.getItem(source)).toBe("Texto pendiente")
      expect(window.localStorage.getItem("sira:chat-draft:alice:C")).toBeNull()
    } finally { denied.mockRestore() }
  })
})
