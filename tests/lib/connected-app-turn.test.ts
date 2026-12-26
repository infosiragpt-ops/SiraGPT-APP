import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/client-logs", () => ({ reportClientLog: vi.fn() }))

import { apiClient } from "@/lib/api"
import { authenticatedFetch } from "@/lib/authenticated-fetch"

// «Crea la reunión de mañana a las 5» asked twice is two meetings: a slow answer or a cut never sends it again.
describe("a message with an app turned on", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  const turn = { prompt: "crea la reunión", chatId: "c1", model: "deepseek-v4-flash", provider: "DeepSeek" }
  const sent = {
    "/ai/generate-gmail": () => apiClient.generateGmailResponse({ ...turn, type: "gmail" }),
    "/ai/generate-google-services": () => apiClient.generateGoogleServicesResponse(turn),
    "/spotify/command": () => apiClient.processSpotifyCommand(turn),
  }
  for (const [path, send] of Object.entries(sent)) {
    it(`${path} is sent once, with the picked model, and waits`, async () => {
      const fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new DOMException("aborted", "AbortError")))
      }))
      globalThis.fetch = fetch as typeof globalThis.fetch
      let ended = false
      const answer = send().catch(() => undefined).finally(() => { ended = true })
      await vi.advanceTimersByTimeAsync(95_000)
      expect(ended).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
      await answer
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(String(fetch.mock.calls[0][0])).toContain(path)
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ prompt: "crea la reunión", model: "deepseek-v4-flash", provider: "DeepSeek" })
    })
  }
})
