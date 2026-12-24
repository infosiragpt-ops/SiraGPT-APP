import { beforeEach, describe, expect, it, vi } from "vitest"

const { transport } = vi.hoisted(() => ({ transport: vi.fn() }))
vi.mock("@/lib/authenticated-fetch", () => ({ authenticatedFetch: transport }))
import { confirmBrowserSource, postComputerNavigate } from "@/lib/computer-navigate-client"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
beforeEach(() => { transport.mockReset() })

describe("confirmed computer navigation", () => {
  it("uses the loaded URL and never focuses a different browser window afterwards", async () => {
    transport.mockResolvedValueOnce(json({ sessionId: "bound-desktop" }))
      .mockResolvedValueOnce(json({ ok: true, url: "https://example.com/redirected" }))
      .mockResolvedValue(json({ ok: true }))
    expect(await postComputerNavigate("qa-chat", "https://example.com/")).toBe("https://example.com/redirected")
    expect(transport).toHaveBeenCalledTimes(2)
    expect(transport.mock.calls[1][0]).toMatch(/agent-computer\/navigate$/)
    expect(JSON.parse(transport.mock.calls[1][1].body)).toEqual({ url: "https://example.com/", conversationId: "qa-chat" })
  })

  it.each([
    [200, { ok: false, message: "No se pudo abrir la página." }],
    [502, { error: "navigate_failed", message: "No se pudo abrir la página." }],
    [200, {}],
    [200, null],
    [200, { ok: true }],
    [200, { ok: true, url: "javascript:alert(1)" }],
  ])("rejects status %s without a confirmed safe loaded URL", async (status, body) => {
    transport.mockResolvedValueOnce(json({ sessionId: "bound-desktop" }))
      .mockResolvedValueOnce(json(body, status)).mockResolvedValue(json({ ok: true }))
    await expect(postComputerNavigate("qa-chat", "https://example.com/")).rejects.toThrow()
    expect(transport).toHaveBeenCalledTimes(2)
  })
})

describe("checking a link in the active remote tab", () => {
  const expected = { userId: "member-fixture", conversationId: "qa-chat", sessionId: "desk", tabId: "tab", url: "https://atlas.example.org/Docs?a=1" }
  it.each(["userId", "conversationId", "sessionId", "tabId", "url"] as const)("requires a matching %s", async field => {
    transport.mockResolvedValueOnce(json({ ...expected, ok: true, [field]: "other" }))
    expect(await confirmBrowserSource(expected, new AbortController().signal)).toBe(false)
    expect(transport).toHaveBeenCalledOnce()
  })

  it("verifies a member's home browser without sending the address, identity or a made-up conversation", async () => {
    transport.mockResolvedValueOnce(json({ ...expected, ok: true, conversationId: null }))
    expect(await confirmBrowserSource({ ...expected, conversationId: null }, new AbortController().signal)).toBe(true)
    expect(transport).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/agent-computer\/browser-source\?sessionId=desk&tabId=tab$/),
      expect.objectContaining({ credentials: "include", cache: "no-store" }))
    expect(transport.mock.calls[0][1].body).toBeUndefined()
  })

  it.each([400, 403, 404, 409, 503])("refuses an unconfirmed HTTP %s address", async status => {
    transport.mockResolvedValueOnce(json({ ...expected, ok: true }, status))
    expect(await confirmBrowserSource(expected, new AbortController().signal)).toBe(false)
    expect(transport).toHaveBeenCalledOnce()
  })

  it("discards a result for a cancelled panel even if the transport ignores cancellation", async () => {
    const controller = new AbortController()
    transport.mockImplementation(() => {
      controller.abort()
      return Promise.resolve(json({ ...expected, ok: true }))
    })
    expect(await confirmBrowserSource(expected, controller.signal)).toBe(false)
    expect(await confirmBrowserSource(expected, controller.signal)).toBe(false)
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each(["", "javascript:void(0)", "about:blank", "http://localhost:3000", "http://10.0.0.1",
    "https://demo.example.org/?access_TOKEN=private", "https://demo.example.org/invite/join",
    "https://demo.example.org/%76erify?id=private", "https://demo.example.org/?sid=private",
    "https://demo.example.org/?destination=token%3Dprivate", "https://demo.example.org/?q=correo%40example.org",
    "https://demo.example.org/#draft", "https://demo.example.org/?q=clave%3DPRIVADO",
  ])("never checks a private, noncanonical or unsupported URL %s", async url => {
    expect(await confirmBrowserSource({ ...expected, url }, new AbortController().signal)).toBe(false)
    expect(transport).not.toHaveBeenCalled()
  })
})
