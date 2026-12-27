import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { authenticatedFetch, authSessionSignal, clearAuthRefreshBlock, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { restrictAutomaticMemory } from "@/lib/chat/automatic-memory"

const transport = vi.fn<typeof fetch>()
const documentRequest = { prompt: "Crea un informe solar", chatId: "alpha", idempotencyKey: "example-solar" }
const filters = { q: "energía solar", category: "research" }

beforeEach(() => {
  vi.stubGlobal("fetch", transport)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  clearAuthRefreshBlock()
  transport.mockReset()
  transport.mockImplementation(async (_url, init) => {
    if (init?.method === "POST") {
      return new Response('data: {"type":"final","content":"ok"}\n\n', {
        headers: { "content-type": "text/event-stream" },
      })
    }
    return Response.json({ ok: true, items: [], memoryUsed: false })
  })
})

afterEach(() => {
  invalidateAuthSession()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function checkRequests(restricted: boolean) {
  transport.mockClear()
  await apiClient.generateDocStream(documentRequest, vi.fn())
  await apiClient.discoverSkills(filters)
  expect(transport).toHaveBeenCalledTimes(2)
  const [[docUrl, doc], [catalogUrl, catalog]] = transport.mock.calls
  expect(String(docUrl)).toMatch(/\/doc\/generate$/)
  expect(doc?.method).toBe("POST")
  expect(new Headers(doc?.headers).get("Idempotency-Key")).toBe(documentRequest.idempotencyKey)
  expect(JSON.parse(String(doc?.body))).toEqual(restricted
    ? { ...documentRequest, disableMemory: true }
    : documentRequest)
  const url = new URL(String(catalogUrl), "https://local.invalid")
  expect(url.pathname).toMatch(/\/skills\/discover$/)
  expect(catalog?.cache).toBe("no-store")
  expect(Object.fromEntries(url.searchParams)).toEqual(restricted
    ? { ...filters, disableMemory: "1" }
    : filters)
}

describe("automatic memory for documents and skill discovery", () => {
  it("can only veto automatic use, preserving the query and the document receipt", async () => {
    const release = restrictAutomaticMemory(authSessionSignal())
    await checkRequests(true)
    release()
    await checkRequests(false)
  })

  it("goes with every kind of work that teaches how the person likes it", async () => {
    const asked = { prompt: "siempre con fondo blanco", chatId: "alpha", model: "gpt-6-luna", provider: "OpenAI" }
    const make = [
      () => apiClient.generateImage({ ...asked } as Parameters<typeof apiClient.generateImage>[0]),
      () => apiClient.generateVideo({ ...asked } as Parameters<typeof apiClient.generateVideo>[0]),
      () => apiClient.generateMusicMessage({ text: asked.prompt, chatId: asked.chatId, background: true }),
      () => apiClient.makePiece("viz", asked),
      () => apiClient.generateWebPage(asked),
    ]
    transport.mockImplementation(async () => Response.json({ ok: true }))
    const said = async () => {
      transport.mockClear()
      for (const ask of make) await ask()
      return transport.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).disableMemory)
    }
    const release = restrictAutomaticMemory(authSessionSignal())
    expect(await said()).toEqual([true, true, true, true, true])
    release()
    expect(await said()).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it("keeps the standalone request unchanged while automatic memory is restricted", async () => {
    restrictAutomaticMemory(authSessionSignal())
    const request = { ...documentRequest, inputScope: "standalone" } as const
    await apiClient.generateDocStream(request, vi.fn())
    expect(transport).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toEqual(request)
  })

  it("isolates restrictions and late releases by authenticated session", async () => {
    const releasePrevious = restrictAutomaticMemory(authSessionSignal())
    invalidateAuthSession()
    await checkRequests(false)
    restrictAutomaticMemory(authSessionSignal())
    releasePrevious()
    await checkRequests(true)
  })
})
