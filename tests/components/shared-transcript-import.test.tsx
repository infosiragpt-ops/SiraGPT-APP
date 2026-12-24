import { StrictMode } from "react"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { NextIntlClientProvider } from "next-intl"
import es from "@/messages/es.json"
import { authenticatedFetch, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { SettingsProvider } from "@/lib/settings-context"
import { SharedTranscriptVisitProvider } from "@/components/chat/shared-transcript-visit"
import ChatPage from "@/app/share/[shareId]/page"
import MessagePage from "@/app/share/message/[shareId]/page"

const view = vi.hoisted(() => ({
  owner: "first", loading: false, shareId: "demo", pathname: "/share/demo", replace: vi.fn(), success: vi.fn(),
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: view.replace }),
  useParams: () => ({ shareId: view.shareId }),
  usePathname: () => view.pathname,
}))
vi.mock("sonner", () => ({ toast: { success: view.success } }))
vi.mock("@/lib/auth-context-integrated", () => ({
  useAuth: () => ({
    user: view.owner ? { id: view.owner } : null, isLoading: view.loading,
    sessionStatus: view.loading ? "loading" : view.owner ? "authenticated" : "unauthenticated",
  }),
}))

const transport = vi.fn<typeof fetch>()
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const saved = () => json({ success: true, chatId: "copy-1", reused: false })

beforeEach(() => {
  Object.assign(view, { owner: "first", loading: false, shareId: "demo" })
  view.replace.mockReset()
  view.success.mockReset()
  transport.mockReset()
  localStorage.setItem("currentChatId", "previous")
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) =>
    String(url).endsWith("/users/settings") ? Promise.resolve(json({ settings: {} })) : transport(url, init))
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  invalidateAuthSession()
  localStorage.removeItem("currentChatId")
})

for (const type of ["message", "complete"] as const) {
  const Page = type === "message" ? MessagePage : ChatPage
  const path = type === "message" ? "/share/message/demo" : "/share/demo"
  const page = (route = path) => {
    view.pathname = route
    // SettingsProvider keys its subtree by the active owner. A session
    // switch discards all page-local refs, even before /auth/me completes.
    return <StrictMode><NextIntlClientProvider locale="es" messages={es}>
      <SharedTranscriptVisitProvider>
        <SettingsProvider>{route.startsWith("/share/") && <Page />}</SettingsProvider>
      </SharedTranscriptVisitProvider>
    </NextIntlClientProvider></StrictMode>
  }
  const sample = (id = "demo") => ({ type, copyIntentId: "attempt",
    ...(type === "message" ? { shareId: id, userMessage: { content: "Pregunta" }, assistantMessage: { content: "Respuesta" } }
      : { chat: { originalShareId: id, messages: [] } }),
  })
  it(type + " waits for authentication, sends one intended copy in StrictMode and selects its canonical path", async () => {
    view.loading = true
    view.owner = ""
    transport.mockResolvedValueOnce(json(sample())).mockResolvedValueOnce(saved())
    const root = render(page())
    expect(transport).not.toHaveBeenCalled()
    view.loading = false
    view.owner = "first"
    root.rerender(page())
    await waitFor(() => expect(view.replace).toHaveBeenCalledWith("/agentes/copy-1"))
    expect(view.replace).toHaveBeenCalledTimes(1)
    expect(view.success).toHaveBeenCalledTimes(1)
    expect(transport).toHaveBeenCalledTimes(2)
    const [[address, read], [url, save]] = transport.mock.calls
    expect(String(address)).toContain("/public/share/" + (type === "message" ? "message/" : "") + "demo")
    expect(read).toMatchObject({ method: "GET", cache: "no-store", redirect: "error" })
    expect(String(url)).toContain("/chats/save-shared")
    expect(save).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" })
    const body = JSON.parse(String(save?.body))
    expect(body).toEqual({ shareType: type, shareData: sample(), recipientId: "first" })
    expect(localStorage.getItem("currentChatId")).toBe("previous")
  })

  for (const stage of ["read", "write"]) {
    it(type + " cancels a late " + stage + " across a session boundary without replay or navigation", async () => {
      const pending = Promise.withResolvers<Response>()
      if (stage === "write") transport.mockResolvedValueOnce(json(sample()))
      transport.mockReturnValueOnce(pending.promise)
      const root = render(page())
      const count = stage === "write" ? 2 : 1
      await waitFor(() => expect(transport).toHaveBeenCalledTimes(count))
      const signal = transport.mock.calls[count - 1][1]?.signal
      expect(signal?.aborted).toBe(false)
      if (stage === "read") act(() => invalidateAuthSession())
      view.owner = "other"
      root.rerender(page())
      expect(signal?.aborted).toBe(true)
      await act(async () => { pending.resolve(stage === "read" ? json(sample()) : saved()) })
      expect(screen.getByRole("alert")).toHaveTextContent(es.sharedImport.session)
      expect(transport).toHaveBeenCalledTimes(count)
      expect(view.success).not.toHaveBeenCalled()
      expect(view.replace).not.toHaveBeenCalled()
      expect(localStorage.getItem("currentChatId")).toBe("previous")
    })
  }

  it(type + " ignores an unmounted page and stale responses even when storage changes without an event", async () => {
    const pending = Promise.withResolvers<Response>()
    transport.mockReturnValueOnce(pending.promise)
    const root = render(page())
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    localStorage.setItem("siragpt:cookie-session-change", "logout:synthetic")
    try {
      await act(async () => { pending.resolve(json(sample())) })
      expect(screen.getByRole("alert")).toHaveTextContent(es.sharedImport.session)
    } finally { localStorage.removeItem("siragpt:cookie-session-change") }
    root.unmount()
    const second = Promise.withResolvers<Response>()
    transport.mockReturnValueOnce(second.promise)
    const next = render(page())
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2))
    next.unmount()
    expect(transport.mock.calls[1][1]?.signal?.aborted).toBe(true)
    await act(async () => { second.resolve(json(sample())) })
    expect(transport).toHaveBeenCalledTimes(2)
    expect(view.replace).not.toHaveBeenCalled()
  })

  it(type + " never forwards an unrecognized grant or data from a legacy server", async () => {
    for (const data of [{ ...sample(), copyIntentId: null }, sample("elsewhere")]) {
      transport.mockResolvedValueOnce(json(data))
      const root = render(page())
      expect(await screen.findByRole("alert")).toHaveTextContent(es.sharedImport.unavailable)
      root.unmount()
    }
    expect(transport.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET"])
    expect(view.replace).not.toHaveBeenCalled()
  })

  it(type + " opening a link while signed out cannot silently import it on a later login", async () => {
    view.owner = ""
    transport.mockResolvedValueOnce(json(sample())).mockResolvedValueOnce(saved())
    const root = render(page())
    expect(screen.getByRole("alert")).toHaveTextContent(es.sharedImport.signIn)
    view.owner = "someone-else"
    await act(async () => root.rerender(page()))
    expect(transport).not.toHaveBeenCalled()
    expect(view.replace).not.toHaveBeenCalled()
    expect(screen.getByRole("alert")).toHaveTextContent(es.sharedImport.session)
  })

  it(type + " binds the visit before a different account can start its first request", async () => {
    transport.mockResolvedValueOnce(json(sample())).mockResolvedValueOnce(saved())
    const root = render(page())
    view.owner = "someone-else"
    root.rerender(page())
    await act(async () => {})
    expect(transport).not.toHaveBeenCalled()
    expect(view.replace).not.toHaveBeenCalled()
    expect(screen.getByRole("alert")).toHaveTextContent(es.sharedImport.session)
  })

  it(type + " keeps a cancelled visit closed on account A → B → A until leaving the link", async () => {
    const pending = Promise.withResolvers<Response>()
    transport.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(json(sample())).mockResolvedValueOnce(saved())
    const root = render(page())
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    for (const owner of ["", "second", "", "first"]) {
      view.owner = owner
      view.loading = !owner
      await act(async () => { invalidateAuthSession(); root.rerender(page()) })
    }
    await act(async () => { pending.resolve(json(sample())) })
    expect(screen.getByRole("alert")).toHaveTextContent(es.sharedImport.session)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(view.replace).not.toHaveBeenCalled()
    root.rerender(page("/agentes"))
    root.rerender(page())
    await waitFor(() => expect(view.replace).toHaveBeenCalledWith("/agentes/copy-1"))
    expect(transport.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET", "POST"])
    expect(view.success).toHaveBeenCalledTimes(1)
  })

  it(type + " never retries a conflict or echoes private server errors", async () => {
    transport.mockResolvedValueOnce(json(sample())).mockResolvedValueOnce(json({ error: "HIDDEN" }, 409))
    render(page())
    expect(await screen.findByRole("alert")).toHaveTextContent(es.sharedImport.changed)
    expect(screen.queryByText(/HIDDEN/)).toBeNull()
    expect(transport).toHaveBeenCalledTimes(2)
    expect(view.replace).not.toHaveBeenCalled()
    expect(view.success).not.toHaveBeenCalled()
  })

  it(type + " retries a transient save with one grant, one recipient and one idempotency key", async () => {
    transport.mockResolvedValueOnce(json(sample()))
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(json({ success: true, chatId: "copy-1", reused: true }))
    render(page())
    await waitFor(() => expect(view.replace).toHaveBeenCalledWith("/agentes/copy-1"))
    const calls = transport.mock.calls.map(([, options]) => options)
    expect(calls.map(call => call?.method)).toEqual(["GET", "POST", "POST"])
    const key = new Headers(calls[1]?.headers).get("Idempotency-Key")
    expect(key).toBeTruthy()
    expect(new Headers(calls[2]?.headers).get("Idempotency-Key")).toBe(key)
    expect(calls[2]?.body).toBe(calls[1]?.body)
    expect(JSON.parse(String(calls[2]?.body))).toEqual({ shareType: type, shareData: sample(), recipientId: "first" })
    expect(view.success).toHaveBeenCalledWith(es.sharedImport.reused)
  })
}
