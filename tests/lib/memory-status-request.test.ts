import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"

const fetchStatus = vi.fn(async (_input: RequestInfo | URL, _options?: RequestInit) =>
  Response.json({ stats: { total: 1 } }))

beforeEach(() => {
  fetchStatus.mockClear()
  vi.stubGlobal("fetch", fetchStatus)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("binds each memory count request to its expected account even when the URL is identical", async () => {
  const owners = ["cuenta ficticia A", "cuenta ficticia Ñ"]
  await Promise.all(owners.map(owner => apiClient.getMemoryStatus(owner)))
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  expect(fetchStatus.mock.calls.map(([input, options]) => {
    expect(String(input)).toMatch(/\/memory\/status$/)
    expect(options?.cache).toBe("no-store")
    return new Headers(options?.headers).get("X-Memory-Account")
  }).sort()).toEqual(owners.map(encodeURIComponent).sort())
})

it("rejects missing or invalid owners before making a request", async () => {
  for (const owner of [undefined, null, "", "   ", "a".repeat(257)]) {
    await expect(apiClient.getMemoryStatus(owner as string)).rejects.toThrow("invalid_memory_owner")
  }
  expect(fetchStatus).not.toHaveBeenCalled()
})
