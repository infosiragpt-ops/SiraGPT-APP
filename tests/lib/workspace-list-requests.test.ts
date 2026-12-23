import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"

const requests = vi.fn(async (_input: RequestInfo | URL, _options?: RequestInit) =>
  Response.json({ items: [], chats: [] }))

beforeEach(() => {
  requests.mockClear()
  vi.stubGlobal("fetch", requests)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("omits absent media types on All and preserves a selected category", async () => {
  await apiClient.getMediaLibrary({ page: 1, limit: 20, type: undefined })
  await apiClient.getMediaLibrary({ page: 2, limit: 20, type: "webapp" })
  expect(requests.mock.calls.map(([url]) => new URL(String(url), "https://example.test").search))
    .toEqual(["?page=1&limit=20", "?page=2&limit=20&type=webapp"])
})

it("keeps false, Unicode, punctuation and spaces without introducing undefined chat filters", async () => {
  const search = "óptica + aula & #3"
  await apiClient.getChats({ page: 3, limit: 20, projectId: undefined, includeArchived: false, search })
  const url = new URL(String(requests.mock.calls[0][0]), "https://example.test")
  expect(Object.fromEntries(url.searchParams)).toEqual({ page: "3", limit: "20", includeArchived: "false", search })
})
