import { beforeEach, describe, expect, it, vi } from "vitest"
const { transport } = vi.hoisted(() => ({ transport: vi.fn() }))
vi.mock("@/lib/authenticated-fetch", () => ({ authenticatedFetch: transport }))
import { webcrypto, createHash } from "node:crypto"
import { actComputerBrowser, findComputerText, readComputerBrowser, postComputerNavigate } from "@/lib/computer-navigate-client"
const browser = { tabs: [{ id: "tab-a", title: "Example", url: "https://example.com/" }], activeTabId: "tab-a", canGoBack: false, canGoForward: false, presentation: "embedded", viewport: { width: 800, height: 600 } }
const envelope = (chat = "qa") => ({ ok: true, sessionId: "owned-session", conversationId: chat || null, conversationBound: Boolean(chat), browser })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
beforeEach(() => transport.mockReset())
describe("browser controls use confirmed existing sessions", () => {
  it.each(["qa", ""])("reads %s without creating a session and preserves abort plus deadline", async (chat) => {
    const controller = new AbortController()
    transport.mockResolvedValue(json(envelope(chat)))
    expect(await readComputerBrowser(chat, "owned-session", controller.signal)).toEqual(browser)
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, init] = transport.mock.calls[0]
    const query = new URL(url, "https://siragpt.com").searchParams
    expect(query.get("sessionId")).toBe("owned-session")
    expect(query.get("conversationId")).toBe(chat || null)
    expect(init.signal).not.toBe(controller.signal)
    controller.abort()
    expect(init.signal.aborted).toBe(true)
  })
  it.each([
    { sessionId: "other-session" }, { conversationId: "other-chat" }, { conversationId: null, conversationBound: false },
    { ok: false }, { browser: { ...browser, activeTabId: "missing" } }, { browser: { ...browser, tabs: [browser.tabs[0], browser.tabs[0]] } },
    { browser: { ...browser, viewport: { width: "800", height: 600 } } },
    { browser: { ...browser, canCreateTab: "false" } }, { browser: { ...browser, canCreateTab: null } },
  ])("rejects incorrect ownership or malformed state %j", async (patch) => {
    transport.mockResolvedValue(json({ ...envelope(), ...patch }))
    await expect(readComputerBrowser("qa", "owned-session")).rejects.toThrow("No se pudo confirmar")
  })
  it("uses explicit capacity or a conservative legacy limit without hiding excess tabs", async () => {
    const tabs = Array.from({ length: 129 }, (_, i) => ({ ...browser.tabs[0], id: String(i) }))
    const read = (count: number, canCreateTab?: boolean) => {
      transport.mockResolvedValueOnce(json({ ...envelope(), browser: {
        ...browser, tabs: tabs.slice(0, count), activeTabId: "0", canCreateTab,
      } }))
      return readComputerBrowser("qa", "owned-session")
    }
    expect((await read(2, false)).canCreateTab).toBe(false)
    expect((await read(127)).canCreateTab).toBeUndefined()
    expect((await read(128)).canCreateTab).toBe(false)
    expect((await read(128, true)).canCreateTab).toBe(true)
    expect((await read(129)).tabs).toHaveLength(129)
  })
  it("home never accepts a conversation-bound response", async () => {
    transport.mockResolvedValue(json(envelope("other-chat")))
    await expect(readComputerBrowser("", "owned-session")).rejects.toThrow("No se pudo confirmar")
  })
  it("sends the exact selected tab and size to the owned session", async () => {
    transport.mockResolvedValue(json(envelope()))
    const action = { type: "browser_resize" as const, width: 390, height: 600 }
    await actComputerBrowser("qa", "owned-session", action)
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ sessionId: "owned-session", conversationId: "qa", action })
  })
  it.each([502, 200])("keeps raw provider details out of errors for HTTP%s", async (status) => {
    transport.mockResolvedValue(json({ ok: false, message: "Bearer SECRET https://private/?token=SECRET" }, status))
    await expect(actComputerBrowser("qa", "owned-session", { type: "browser_back" })).rejects.toThrow(/^No se pudo/)
    try { await readComputerBrowser("qa", "owned-session") } catch (error) { expect(String(error)).not.toMatch(/SECRET|Bearer|private/) }
  })
  it.each(["qa", ""])("navigates an existing %s session without reacquisition", async (chat) => {
    transport.mockResolvedValue(json({ ...envelope(chat), url: "https://example.com/final" }))
    expect(await postComputerNavigate(chat, "https://example.com", "tab-a", "owned-session")).toBe("https://example.com/final")
    expect(transport).toHaveBeenCalledTimes(1)
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ url: "https://example.com/", tabId: "tab-a", sessionId: "owned-session", ...(chat ? { conversationId: chat } : {}) })
  })
  it("does not acknowledge navigation in a different session", async () => {
    transport.mockResolvedValue(json({ ...envelope(), sessionId: "other", url: "https://example.com/" }))
    await expect(postComputerNavigate("qa", "https://example.com", "tab-a", "owned-session")).rejects.toThrow("esta computadora")
  })
})

describe("find on the active browser surface", () => {
  const source = { userId: "local-reader", sessionId: "owned-session", tabId: "tab-a", conversationId: "qa", url: "https://example.com/" }
  const rect = { x: 0, y: 70, width: 22, height: 16 }
  const result = { index: 0, count: 1, truncated: false, viewport: browser.viewport, boxes: [rect] }
  const { url, ...scope } = source
  const response = { ok: true, ...scope, result }
  const find = () => findComputerText(source, "párrafo", 0, new AbortController().signal)
  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto)
    return () => { vi.unstubAllGlobals() }
  })

  it("sends only the search and browser scope to the same origin and checks the return surface", async () => {
    transport.mockResolvedValueOnce(json(response))
    expect(await find()).toEqual(result)
    const [endpoint, init] = transport.mock.calls[0]
    expect(endpoint).toMatch(/\/agent-computer\/browser-find$/)
    expect(init).toMatchObject({ method: "POST", cache: "no-store" })
    expect(JSON.parse(init.body)).toEqual({ sessionId: scope.sessionId, tabId: scope.tabId,
      conversationId: "qa", query: "párrafo", index: 0, addressHash: createHash("sha256").update(url).digest("hex") })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it.each([
    { ok: false }, { userId: "bob" }, { sessionId: "other" }, { tabId: "other" }, { conversationId: null },
    { result: null }, { result: { ...result, count: 501 } }, { result: { ...result, index: 1 } },
    { result: { ...result, viewport: null } }, { result: { ...result, boxes: Array(25).fill(rect) } },
    ...[{ x: -1 }, { y: 600 }, { height: 0 }, { width: 801 }, { x: "0" }].map(change =>
      ({ result: { ...result, boxes: [{ ...rect, ...change }] } })),
  ])("denies stale, invalid or offscreen marker %j", async wrong => {
    transport.mockResolvedValueOnce(json({ ...response, ...wrong }))
    await expect(find()).rejects.toThrow("browser_find_unavailable")
  })

  it("leaves login pages, invalid terms and stopped requests alone", async () => {
    for (const invalid of ["https://example.com/login", "file:///a", "http://127.0.0.1/"]) {
      await expect(findComputerText({ ...source, url: invalid }, "x", 0, new AbortController().signal)).rejects.toThrow()
    }
    await expect(findComputerText(source, "", 0, new AbortController().signal)).rejects.toThrow()
    await expect(findComputerText(source, "x", 0, AbortSignal.abort())).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
  })
})
