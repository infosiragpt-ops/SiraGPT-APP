import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ getMemoryStatus: vi.fn() }))
vi.mock("@/lib/api", () => ({ apiClient: api }))

import { _resetMemoryStatusForTests, refreshMemoryStatus, setMemoryStatusCount, useMemoryStatus } from "@/lib/chat/use-memory-status"

beforeEach(() => {
  api.getMemoryStatus.mockReset()
  _resetMemoryStatusForTests()
})

describe("memory status (light-blue «Memoria activa» check)", () => {
  it("is active once the user's memory has entries, fetched once and shared", async () => {
    api.getMemoryStatus.mockResolvedValue({ entries: [{ id: "1" }, { id: "2" }], markdown: "", stats: { total: 2, byCategory: {} } })
    const a = renderHook(() => useMemoryStatus(true, "alice"))
    const b = renderHook(() => useMemoryStatus(true, "alice"))
    await waitFor(() => expect(a.result.current).toEqual({ active: true, count: 2, loaded: true }))
    expect(b.result.current).toEqual({ active: true, count: 2, loaded: true })
    expect(api.getMemoryStatus).toHaveBeenCalledTimes(1)
  })

  it("stays inactive with an empty memory and never throws when the API fails", async () => {
    api.getMemoryStatus.mockRejectedValue(new Error("offline"))
    const { result } = renderHook(() => useMemoryStatus(true, "alice"))
    await waitFor(() => expect(result.current.loaded).toBe(true))
    expect(result.current.active).toBe(false)
  })

  it("does nothing while disabled; Ajustes → Memoria can publish the count directly", async () => {
    api.getMemoryStatus.mockResolvedValue({ entries: [], markdown: "", stats: { total: 0, byCategory: {} } })
    const disabled = renderHook(() => useMemoryStatus(false, "alice"))
    expect(api.getMemoryStatus).not.toHaveBeenCalled()
    expect(disabled.result.current.loaded).toBe(false)
    act(() => setMemoryStatusCount(3, "alice"))
    const enabled = renderHook(() => useMemoryStatus(true, "alice"))
    expect(enabled.result.current).toEqual({ active: true, count: 3, loaded: true })
    // Already loaded: mounting another subscriber never re-fetches.
    expect(api.getMemoryStatus).not.toHaveBeenCalled()
    await act(async () => { await refreshMemoryStatus("alice") })
    await waitFor(() => expect(enabled.result.current).toEqual({ active: false, count: 0, loaded: true }))
  })
})
