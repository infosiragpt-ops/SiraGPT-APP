import { renderHook, act } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useWorkspaceMode } from "@/lib/chat/use-workspace-mode"

const run = (chat: string | null = null) => renderHook(
  ({ owner, chat }: { owner: string; chat: string | null }) => useWorkspaceMode(owner, chat),
  { initialProps: { owner: "alice", chat } },
)

describe("explicit mode for each conversation", () => {
  it("remembers a coding preference across another chat without imposing chat on neutral conversations", () => {
    const { result, rerender } = run("a")
    expect(result.current.choice).toBeNull()
    act(() => result.current.selectMode("coding"))
    rerender({ owner: "alice", chat: "b" })
    expect(result.current.choice).toBeNull()
    act(() => result.current.selectMode("chat"))
    rerender({ owner: "alice", chat: "a" })
    expect(result.current.choice).toBe("coding")
    rerender({ owner: "alice", chat: "b" })
    expect(result.current.choice).toBe("chat")
    rerender({ owner: "alice", chat: null })
    expect(result.current.choice).toBeNull()
  })

  it("a draft belongs only to the chat actually created, even if the sidebar changes first", () => {
    const { result, rerender } = run()
    act(() => result.current.selectMode("coding"))
    const confirm = result.current.bindChat
    rerender({ owner: "alice", chat: "temp-chat-1" })
    expect(result.current.choice).toBe("coding")
    act(() => confirm("temp-chat-1"))
    rerender({ owner: "alice", chat: "unrelated" })
    expect(result.current.choice).toBeNull()
    act(() => confirm("created"))
    act(() => confirm("unrelated"))
    expect(result.current.choice).toBeNull()
    rerender({ owner: "alice", chat: "created" })
    expect(result.current.choice).toBe("coding")
    rerender({ owner: "alice", chat: null })
    expect(result.current.choice).toBeNull()
  })

  it("never reassigns a replacement draft or overrides a later selection", () => {
    const { result, rerender } = run()
    act(() => result.current.selectMode("coding"))
    const old = result.current.bindChat
    act(() => result.current.selectMode("chat"))
    const latest = result.current.bindChat
    act(() => old("first"))
    rerender({ owner: "alice", chat: "first" })
    expect(result.current.choice).toBeNull()
    act(() => result.current.selectMode("coding"))
    act(() => latest("first"))
    expect(result.current.choice).toBe("coding")
  })

  it("does not mix temporary chats", () => {
    const { result, rerender } = run("temp-chat-a")
    act(() => result.current.selectMode("coding"))
    rerender({ owner: "alice", chat: "temp-chat-b" })
    expect(result.current.choice).toBeNull()
    act(() => result.current.bindChat("b"))
    rerender({ owner: "alice", chat: "b" })
    expect(result.current.choice).toBeNull()
  })

  it.each([null, "chat", "coding"] as const)("keeps the mode selected while the first %s turn is being created", initial => {
    const { result, rerender } = run()
    if (initial) act(() => result.current.selectMode(initial))
    const confirm = result.current.bindChat
    const selected = initial === "coding" ? "chat" : "coding"
    rerender({ owner: "alice", chat: "temp-chat-first" })
    act(() => result.current.selectMode(selected))
    act(() => confirm("created", "temp-chat-first"))
    rerender({ owner: "alice", chat: "created" })
    expect(result.current.choice).toBe(selected)
    act(() => result.current.selectMode(initial ?? "chat"))
    act(() => confirm("created", "temp-chat-first"))
    expect(result.current.choice).toBe(initial ?? "chat")
    rerender({ owner: "alice", chat: null })
    expect(result.current.choice).toBeNull()
  })

  it("ignores an earlier chat's confirmation without consuming the next temporary choice", () => {
    const { result, rerender } = run()
    const old = result.current.bindChat
    rerender({ owner: "alice", chat: "temp-chat-second" })
    act(() => result.current.selectMode("coding"))
    const current = result.current.bindChat
    act(() => old("first", "temp-chat-first"))
    expect(result.current.choice).toBe("coding")
    act(() => current("second", "temp-chat-second"))
    rerender({ owner: "alice", chat: "first" })
    expect(result.current.choice).toBeNull()
    rerender({ owner: "alice", chat: "second" })
    expect(result.current.choice).toBe("coding")
    rerender({ owner: "bob", chat: "temp-chat-first" })
    act(() => result.current.selectMode("coding"))
    act(() => old("first", "temp-chat-first"))
    rerender({ owner: "bob", chat: "first" })
    expect(result.current.choice).toBeNull()
  })

  it("drops the previous owner's choices, including callbacks that finish after sign-out", () => {
    const { result, rerender } = run("a")
    act(() => result.current.selectMode("coding"))
    const delayed = result.current.selectMode
    rerender({ owner: "alice", chat: null })
    act(() => result.current.selectMode("chat"))
    const confirm = result.current.bindChat
    rerender({ owner: "", chat: null })
    rerender({ owner: "bob", chat: "a" })
    act(() => { delayed("coding"); confirm("a") })
    expect(result.current.choice).toBeNull()
    rerender({ owner: "alice", chat: "a" })
    expect(result.current.choice).toBeNull()
  })

  it("limits retained preferences in a long session", () => {
    const { result, rerender } = run()
    for (let i = 0; i < 65; i++) {
      rerender({ owner: "alice", chat: String(i) })
      act(() => result.current.selectMode("coding"))
    }
    rerender({ owner: "alice", chat: "0" })
    expect(result.current.choice).toBeNull()
    rerender({ owner: "alice", chat: "64" })
    expect(result.current.choice).toBe("coding")
  })
})
