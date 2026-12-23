import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ getMemoryStatus: vi.fn() }))
vi.mock("@/lib/api", () => ({ apiClient: api }))

import { _resetMemoryStatusForTests, refreshMemoryStatus, setMemoryStatusCount, useMemoryStatus } from "@/lib/chat/use-memory-status"

beforeEach(() => {
  api.getMemoryStatus.mockReset()
  _resetMemoryStatusForTests()
})

describe("account-scoped memory status", () => {
  it("never requests or caches a count while the active account is unknown", async () => {
    api.getMemoryStatus.mockResolvedValue({ stats: { total: 42 } })
    const view = renderHook(({ owner }: { owner: string | null }) => useMemoryStatus(true, owner),
      { initialProps: { owner: null as string | null } })
    await act(async () => { await refreshMemoryStatus(null) })
    expect(api.getMemoryStatus).not.toHaveBeenCalled()
    expect(view.result.current).toEqual({ active: false, count: 0, loaded: false })
    view.rerender({ owner: "alice" })
    await waitFor(() => expect(view.result.current.count).toBe(42))
    view.rerender({ owner: null })
    expect(view.result.current).toEqual({ active: false, count: 0, loaded: false })
    expect(api.getMemoryStatus.mock.calls).toEqual([["alice"]])
  })

  it("cannot display another account's count, including a late response", async () => {
    let release!: (data: unknown) => void
    api.getMemoryStatus.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      .mockResolvedValueOnce({ stats: { total: 2 } })
    const view = renderHook((owner: string) => useMemoryStatus(true, owner), { initialProps: "alice" })
    view.rerender("bea")
    await waitFor(() => expect(view.result.current.count).toBe(2))
    expect(api.getMemoryStatus.mock.calls).toEqual([["alice"], ["bea"]])
    await act(async () => release({ stats: { total: 10 } }))
    expect(view.result.current.count).toBe(2)
    act(() => setMemoryStatusCount(42, "alice"))
    expect(view.result.current.count).toBe(2)
  })

  it("marks an outage, keeps only the previous count, and recovers without displaying a false empty state", async () => {
    setMemoryStatusCount(4, "alice")
    api.getMemoryStatus.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ stats: { total: 0 } })
    const view = renderHook(() => useMemoryStatus(true, "alice"))
    await act(async () => { await refreshMemoryStatus("alice") })
    expect(view.result.current).toEqual({ active: false, loaded: true, unavailable: true, count: 4 })
    await act(async () => { await refreshMemoryStatus("alice") })
    expect(view.result.current).toEqual({ active: false, loaded: true, count: 0 })
  })

  it("also bounds direct publications and older owners are forgotten", () => {
    for (let i = 0; i <= 8; i++) setMemoryStatusCount(i + 1, "owner-" + i)
    const view = renderHook((owner: string) => useMemoryStatus(false, owner), { initialProps: "owner-0" })
    expect(view.result.current.loaded).toBe(false)
    view.rerender("owner-8")
    expect(view.result.current.count).toBe(9)
    expect(api.getMemoryStatus).not.toHaveBeenCalled()
  })

  it("a saved change wins over an older read and a disabled subscriber never leaks it to another account", async () => {
    let release!: (data: unknown) => void
    api.getMemoryStatus.mockImplementation(() => new Promise(resolve => { release = resolve }))
    const view = renderHook(({ owner, enabled }) => useMemoryStatus(enabled, owner),
      { initialProps: { owner: "alice", enabled: true } })
    act(() => setMemoryStatusCount(3, "alice"))
    await act(async () => release({ stats: { total: 99 } }))
    expect(view.result.current.count).toBe(3)
    view.rerender({ owner: "bea", enabled: false })
    expect(view.result.current).toEqual({ loaded: false, active: false, count: 0 })
  })
})
