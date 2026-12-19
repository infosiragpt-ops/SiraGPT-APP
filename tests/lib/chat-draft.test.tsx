import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { clearAllChatDrafts, useChatDraft } from "@/hooks/use-chat-draft"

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
})
