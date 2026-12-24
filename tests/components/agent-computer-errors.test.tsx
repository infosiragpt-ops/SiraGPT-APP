import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { transport, auth, viewed, viewer } = vi.hoisted(() => ({
  transport: vi.fn(), auth: { current: new AbortController() }, viewed: vi.fn(),
  viewer: { disconnect: () => {}, connect: () => {} },
}))
vi.mock("@/lib/authenticated-fetch", () => ({ authenticatedFetch: transport, authSessionSignal: () => auth.current.signal }))
vi.mock("next-intl", () => {
  const translate = (key: string) => key
  return { useTranslations: () => translate }
})
vi.mock("next/dynamic", () => ({ default: () => ({ sessionId, onConnectionError, onConnected }: {
  sessionId: string; onConnectionError: () => void; onConnected: () => void
}) => {
  viewer.disconnect = onConnectionError
  viewer.connect = onConnected
  viewed(sessionId)
  return <div data-testid="live-desktop-viewer" data-session={sessionId} />
} }))
vi.mock("@/components/code/ComputerViewer", () => ({ ComputerViewer: () => <div data-testid="iframe-viewer" /> }))
vi.mock("@/components/chat/integrated-browser-bar", () => ({
  IntegratedBrowserBar: ({ onNavigated }: { onNavigated?: (url: string) => void }) => (
    <button onClick={() => onNavigated?.("https://example.com/redirected")}>Confirm navigation</button>
  ),
}))
vi.mock("@/lib/code-workspace-context", () => ({
  CODE_PREVIEW_STATE_EVENT: "preview-test",
  CODE_ACTIVE_DEPARTMENT_SELECTION_EVENT: "department-test",
  getActiveDepartmentSelection: () => null,
}))

import { AgentComputerShell } from "@/components/code/agent-computer-shell"
import { DepartmentComputerPane, type CitationSession } from "@/components/code/department-computer-pane"
import { useReaderBrowserSession } from "@/hooks/use-reviewed-readings"
import { getSameOriginApiBaseUrl } from "@/lib/api-base-url"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" },
})
const serverDetail = "orchestrator failed; Bearer private-test-value; model_id=deepseek-v4-pro"

beforeEach(() => {
  auth.current = new AbortController()
  transport.mockReset()
  viewed.mockReset()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe("computer dock reports confirmed actions", () => {
  it("keeps the page brought forward by confirmed navigation instead of focusing the first browser window", async () => {
    transport.mockResolvedValue(json({ ok: true }))
    render(<AgentComputerShell initialDock="desktop" variant="overlay" conversationId="qa-chat"><div /></AgentComputerShell>)
    fireEvent.click(screen.getByRole("button", { name: "Confirm navigation" }))
    await waitFor(() => expect(screen.getByTestId("agent-computer-focus-note")).toHaveTextContent("dock.focusedBrowser"))
    expect(transport).not.toHaveBeenCalled()
  })

  it("does not race automatic navigation with initial window focus", () => {
    transport.mockResolvedValue(json({ ok: true }))
    render(<AgentComputerShell initialDock="browser" variant="overlay" conversationId="qa-chat"
      navigateUrl="https://example.com/" autoNavigate><div /></AgentComputerShell>)
    expect(transport).not.toHaveBeenCalled()
  })

  it("still focuses the browser when automatic navigation is disabled", async () => {
    transport.mockResolvedValue(json({ ok: true }))
    render(<AgentComputerShell initialDock="browser" variant="overlay" conversationId="qa-chat"
      navigateUrl="https://example.com/" autoNavigate={false}><div /></AgentComputerShell>)
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ focus: "browser", conversationId: "qa-chat" })
  })

  it.each([
    [503, { ok: false, message: serverDetail }],
    [200, { ok: false, message: serverDetail }],
    [200, {}],
  ])("never claims focus for status %s without a successful result", async (status, body) => {
    transport.mockResolvedValue(json(body, status))
    render(<AgentComputerShell initialDock="desktop" variant="overlay" conversationId="focus-error">
      <div />
    </AgentComputerShell>)
    fireEvent.click(screen.getByRole("button", { name: "dock.files" }))
    await waitFor(() => expect(screen.getByTestId("agent-computer-focus-note")).toHaveTextContent("dock.unavailable"))
    expect(transport).toHaveBeenCalledTimes(1)
    expect(transport.mock.calls[0][0]).toMatch(/\/agent-computer\/action$/)
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ focus: "files", conversationId: "focus-error" })
    expect(document.body.textContent).not.toContain(serverDetail)
  })

  it("confirms a successful focus response", async () => {
    transport.mockResolvedValue(json({ ok: true, focus: "terminal" }))
    render(<AgentComputerShell initialDock="desktop" variant="overlay"><div /></AgentComputerShell>)
    fireEvent.click(screen.getByRole("button", { name: "dock.terminal" }))
    await waitFor(() => expect(screen.getByTestId("agent-computer-focus-note")).toHaveTextContent("dock.focusedOther"))
  })
})

describe("preferred agent computer acquisition failures", () => {
  it.each([
    [true, 0],
    [false, 2],
  ])("shows a safe terminal error despite legacy pool enabled=%s warm=%s", async (enabled, poolWarm) => {
    const onStatusChange = vi.fn()
    transport.mockImplementation(async (url: string) => {
      if (url.endsWith("/desktop/status")) return json({ enabled, poolWarm })
      return json({ error: "forbidden", message: serverDetail }, 403)
    })
    render(<DepartmentComputerPane departmentName="Prueba" departmentId="qa" computerRunId="qa"
      conversationId={`failed-${enabled}-${poolWarm}`} embedded preferAgentComputer
      onClose={() => {}} onStatusChange={onStatusChange} />)
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    expect(screen.queryByTestId("desktop-preparing-label")).toBeNull()
    expect(screen.getByTestId("desktop-error-message")).toHaveTextContent("No se pudo abrir la computadora")
    expect(document.body.textContent).not.toMatch(/Bearer|private-test-value|deepseek|model_id|Preparando escritorio/)
    expect(onStatusChange).toHaveBeenLastCalledWith("error")
    expect(transport.mock.calls.filter(([url]) => String(url).includes("/agent-computer/sessions"))).toHaveLength(1)
    expect(transport.mock.calls.some(([url]) => String(url).includes("/desktop/sessions"))).toBe(false)
  })

  it("stops after bounded transient failures and recovers only after the existing retry button", async () => {
    vi.useFakeTimers()
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    let recovered = false
    let acquisitions = 0
    const onStatusChange = vi.fn()
    transport.mockImplementation(async (url: string) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: true, poolWarm: 2 })
      if (url.includes("/agent-computer/sessions")) {
        if (!url.includes("/sessions/")) acquisitions++
        return recovered
          ? json(session("qa", "retry-after-terminal"))
          : json({ error: "runner_unreachable", message: serverDetail }, 503)
      }
      return json({ ok: true })
    })
    render(<DepartmentComputerPane departmentName="Prueba" departmentId="qa" computerRunId="qa"
      conversationId="retry-after-terminal" embedded preferAgentComputer
      onClose={() => {}} onStatusChange={onStatusChange} />)
    const preparing = (attempt: number) => {
      expect(acquisitions).toBe(attempt)
      expect(onStatusChange).toHaveBeenLastCalledWith("starting")
      expect(screen.getByTestId("desktop-preparing-label")).toBeVisible()
      expect(screen.queryByTestId("desktop-error-card")).toBeNull()
      expect(viewed).not.toHaveBeenCalled()
    }
    await advance(0)
    preparing(1)
    await advance(999)
    preparing(1)
    await advance(1)
    preparing(2)
    await advance(2499)
    preparing(2)
    await advance(1)
    expect(screen.getByTestId("desktop-error-card")).toBeVisible()
    expect(acquisitions).toBe(3)
    expect(screen.getByTestId("desktop-error-message")).not.toHaveTextContent("Preparando")
    expect(onStatusChange).toHaveBeenLastCalledWith("error")
    recovered = true
    // A healthy server cannot restart an exhausted pane on its own.
    await advance(60_000)
    expect(acquisitions).toBe(3)
    expect(screen.getByTestId("desktop-retry")).toBeEnabled()
    expect(viewed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("desktop-retry"))
    expect(onStatusChange).toHaveBeenLastCalledWith("starting")
    await advance(0)
    expect(screen.getByTestId("live-desktop-viewer")).toBeVisible()
    expect(screen.queryByTestId("desktop-error-card")).toBeNull()
    expect(acquisitions).toBe(4)
    expect(transport.mock.calls.filter(([url]) => String(url).includes("/agent-computer/sessions"))
      .map(([, init]) => init.method)).toEqual(["POST", "POST", "POST", "POST", "GET"])
    expect(onStatusChange).toHaveBeenLastCalledWith("live")
    expect(screen.getByTestId("department-computer-pane")).toHaveAttribute("data-conversation-bound", "1")
  })
})

function session(owner: string, conversationId: string | null) {
  const userId = conversationId ? owner + "_c_" + conversationId : owner
  return { sessionId: "ac_" + userId, conversationBound: Boolean(conversationId), conversationId, userId, sessionKey: userId }
}

describe("interactive session ownership before display", () => {
  const api = getSameOriginApiBaseUrl()
  const pane = (conversationId: string | null, ready: () => void) =>
    <DepartmentComputerPane departmentName="Prueba" departmentId="qa" computerRunId="qa" conversationId={conversationId}
      embedded browserMode preferAgentComputer onClose={() => {}} onSessionReady={ready} />
  const acquisitions = () => transport.mock.calls.filter(([, init]) => init.method === "POST")

  const sourcePane = (citationSession: CitationSession, chatId = "alpha") =>
    <DepartmentComputerPane departmentName="Prueba" departmentId="qa" computerRunId="qa" conversationId={chatId}
      embedded browserMode preferAgentComputer onClose={() => {}} citationSession={citationSession} />

  function Reading({ mode, owner = "sample", chatId = "alpha" }: {
    mode: "closed" | "reader" | "interactive"; owner?: string; chatId?: string
  }) {
    const visit = useReaderBrowserSession(owner, chatId || null, mode !== "closed")
    return mode === "interactive" && visit ? sourcePane(visit, chatId) : null
  }

  it.each(["", "alpha"])("rechecks the exact desktop on a reader return and forgets it on close in %s", async chatId => {
    const row = session("sample", chatId || null)
    transport.mockImplementation(async (url: string) => url.endsWith("/desktop/status") ? json({ enabled: false }) : json(row))
    const view = render(<Reading mode="interactive" chatId={chatId} />)
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
    view.rerender(<Reading mode="reader" chatId={chatId} />)
    transport.mockClear()
    view.rerender(<Reading mode="interactive" chatId={chatId} />)
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    const path = api + "/agent-computer/sessions/" + row.sessionId + (chatId ? "?conversationId=" + chatId : "")
    expect(transport.mock.calls.map(([url, init]) => [url, init.method, init.cache])).toEqual([[path, "GET", "no-store"]])
    view.rerender(<Reading mode="closed" chatId={chatId} />)
    view.rerender(<Reading mode="reader" chatId={chatId} />)
    view.rerender(<Reading mode="interactive" chatId={chatId} />)
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
  })

  it.each(["owner", "chat"])("does not keep a reader desktop after switching %s and back", async change => {
    const row = session("sample", "alpha")
    transport.mockImplementation(async (url: string) => url.endsWith("/desktop/status") ? json({ enabled: false }) : json(row))
    const view = render(<Reading mode="interactive" />)
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    view.rerender(<Reading mode="reader" />)
    view.rerender(<Reading mode="reader" owner={change === "owner" ? "other" : "sample"} chatId={change === "chat" ? "beta" : "alpha"} />)
    view.rerender(<Reading mode="reader" />)
    view.rerender(<Reading mode="interactive" />)
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    expect(acquisitions()).toHaveLength(2)
  })

  it("cannot turn an old reader intent into a desktop after a new login", async () => {
    const view = render(<Reading mode="reader" />)
    auth.current.abort()
    auth.current = new AbortController()
    view.rerender(<Reading mode="interactive" />)
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    expect(transport).not.toHaveBeenCalled()
    expect(viewed).not.toHaveBeenCalled()
  })

  it("does not replay an unconfirmed desktop POST when switching back to the reader before acknowledgement", async () => {
    const row = session("sample", "alpha")
    const pending = Promise.withResolvers<Response>()
    transport.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: false })
      if (init.method === "POST" && acquisitions().length === 1) return pending.promise
      return json(row)
    })
    const view = render(<Reading mode="interactive" />)
    await waitFor(() => expect(acquisitions()).toHaveLength(1))
    view.rerender(<Reading mode="reader" />)
    await act(async () => pending.resolve(json(row)))
    view.rerender(<Reading mode="interactive" />)
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
    expect(viewed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("desktop-retry"))
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    expect(acquisitions()).toHaveLength(2)
  })

  it("revalidates the exact citation session by GET before remounting, without retaining desktop URLs", async () => {
    const visit: CitationSession = { current: null }
    const row = { ...session("sample", "alpha"), embedUrl: "/fixture/display" }
    transport.mockImplementation(async (url: string) => url.endsWith("/desktop/status") ? json({ enabled: false }) : json(row))
    const first = render(sourcePane(visit))
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
    first.unmount()
    expect(visit.current).toEqual({ auth: auth.current.signal, chatId: "alpha",
      identity: { sessionId: row.sessionId, userId: row.userId, sessionKey: row.sessionKey } })
    let confirm!: (value: Response) => void
    transport.mockClear().mockImplementation(() => new Promise<Response>(resolve => { confirm = resolve }))
    viewed.mockClear()
    render(sourcePane(visit))
    expect(transport.mock.calls.map(([url, init]) => [url, init.method, init.cache])).toEqual([
      [api + "/agent-computer/sessions/ac_sample_c_alpha?conversationId=alpha", "GET", "no-store"],
    ])
    expect(viewed).not.toHaveBeenCalled()
    await act(async () => confirm(json(row)))
    expect(screen.getByTestId("live-desktop-viewer")).toHaveAttribute("data-session", row.sessionId)
    expect(acquisitions()).toHaveLength(0)
  })

  it.each(["account", "chat", "userId", "sessionId", "sessionKey", "conversationId", "expired"])(
    "does not mount, acquire or replay a citation on %s mismatch", async failure => {
      const row = session("sample", "alpha")
      const visit: CitationSession = { current: { auth: auth.current.signal, chatId: "alpha", identity: row } }
      if (failure === "account") {
        auth.current.abort()
        auth.current = new AbortController()
      }
      transport.mockImplementation(async () => failure === "expired" ? json({}, 404) : json({ ...row, [failure]: "different" }))
      render(sourcePane(visit, failure === "chat" ? "beta" : "alpha"))
      expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
      expect(transport).toHaveBeenCalledTimes(["account", "chat"].includes(failure) ? 0 : 1)
      expect(acquisitions()).toHaveLength(0)
      expect(viewed).not.toHaveBeenCalled()
    })

  it("never replays an unconfirmed source acquisition on remount and allows an explicit retry", async () => {
    const visit: CitationSession = { current: null }
    let fail = true
    transport.mockImplementation(async (url: string) => url.endsWith("/desktop/status") ? json({ enabled: false }) :
      fail ? json({}, 503) : json(session("sample", "alpha")))
    const first = render(sourcePane(visit))
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    first.unmount()
    fail = false
    render(sourcePane(visit))
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
    expect(viewed).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("desktop-retry"))
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    expect(acquisitions()).toHaveLength(2)
  })

  it("reconnects once by GET, ignores the unmounted viewer and allows a deliberate manual retry", async () => {
    const ready = vi.fn()
    transport.mockImplementation(async (url: string) =>
      url.endsWith("/desktop/status") ? json({ enabled: false }) : json(session("sample", "alpha")))
    render(pane("alpha", ready))
    const first = await screen.findByTestId("live-desktop-viewer")
    const staleDrop = viewer.disconnect
    await act(async () => { staleDrop(); staleDrop() })
    expect(screen.getByTestId("live-desktop-viewer")).not.toBe(first)
    expect(acquisitions()).toHaveLength(1)
    expect(transport.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "GET", "GET"])
    await act(async () => staleDrop())
    expect(screen.getByTestId("live-desktop-viewer")).toBeVisible()
    const secondDrop = viewer.disconnect
    await act(async () => { viewer.connect(); secondDrop() })
    expect(screen.queryByTestId("live-desktop-viewer")).toBeNull()
    expect(screen.getByTestId("desktop-retry")).toBeVisible()
    expect(transport).toHaveBeenCalledTimes(4)
    fireEvent.click(screen.getByTestId("desktop-retry"))
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    await act(async () => secondDrop())
    expect(acquisitions()).toHaveLength(2)
    expect(transport).toHaveBeenCalledTimes(7)
    await act(async () => viewer.disconnect())
    expect(screen.getByTestId("live-desktop-viewer")).toBeVisible()
    expect(transport).toHaveBeenCalledTimes(8)
    expect(acquisitions()).toHaveLength(2)
  })

  it("allows a new recovery after a healthy live heartbeat or a change of chat", async () => {
    vi.useFakeTimers()
    const ready = vi.fn()
    transport.mockImplementation(async (url: string) => url.endsWith("/desktop/status")
      ? json({ enabled: false })
      : json(session("sample", url.endsWith("=beta") ? "beta" : "alpha")))
    const view = render(pane("alpha", ready))
    await act(async () => {})
    await act(async () => viewer.disconnect())
    await act(async () => { viewer.connect(); await vi.advanceTimersByTimeAsync(60_000) })
    await act(async () => viewer.disconnect())
    expect(acquisitions()).toHaveLength(1)
    expect(transport).toHaveBeenCalledTimes(6)
    const staleDrop = viewer.disconnect
    view.rerender(pane("beta", ready))
    await act(async () => {})
    await act(async () => staleDrop())
    expect(transport).toHaveBeenCalledTimes(9)
    await act(async () => viewer.disconnect())
    expect(screen.getByTestId("live-desktop-viewer")).toHaveAttribute("data-session", "ac_sample_c_beta")
    expect(acquisitions()).toHaveLength(2)
    expect(transport).toHaveBeenCalledTimes(10)
    expect(ready).toHaveBeenLastCalledWith("ac_sample_c_beta", "beta")
  })

  it.each([403, 404, 503])("never reopens a session when recovery validation fails with %s", async status => {
    const ready = vi.fn()
    let rejected = false
    transport.mockImplementation(async (url: string) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: false })
      return rejected ? json({}, status) : json(session("sample", "alpha"))
    })
    render(pane("alpha", ready))
    await screen.findByTestId("live-desktop-viewer")
    rejected = true
    await act(async () => viewer.disconnect())
    expect(screen.getByTestId("desktop-retry")).toBeVisible()
    expect(screen.queryByTestId("live-desktop-viewer")).toBeNull()
    expect(ready).toHaveBeenCalledTimes(1)
    expect(acquisitions()).toHaveLength(1)
    expect(transport).toHaveBeenCalledTimes(4)
  })

  it.each(["agent", "lease"])("limits %s heartbeat recovery to the issued session without a second POST", async kind => {
    vi.useFakeTimers()
    const agent = kind === "agent"
    const row = agent ? session("sample", "alpha") : {
      sessionId: "lease-id", chatId: "alpha", userId: "sample", status: "ready", inputMode: "agent",
    }
    let missing = false
    transport.mockImplementation(async (url: string) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: true, poolWarm: 1 })
      return missing ? json({}, 503) : json(row)
    })
    render(agent ? pane("alpha", vi.fn()) :
      <DepartmentComputerPane departmentName="Prueba" departmentId="qa" computerRunId="qa" conversationId="alpha"
        embedded onClose={() => {}} />)
    await act(async () => {})
    expect(screen.getByTestId("live-desktop-viewer")).toBeVisible()
    transport.mockClear()
    missing = true
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.getByTestId("live-desktop-viewer")).toBeVisible()
    // Flush React's unmount and interval cleanup after the second missed
    // heartbeat, then verify that another two intervals stay quiet.
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.queryByTestId("live-desktop-viewer")).toBeNull()
    expect(screen.getByTestId("desktop-retry")).toBeVisible()
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    const path = agent ? "/agent-computer/sessions/ac_sample_c_alpha?conversationId=alpha" : "/desktop/sessions/lease-id"
    expect(transport).toHaveBeenCalledTimes(3)
    for (const [url, init] of transport.mock.calls) {
      expect(url).toBe(api + path)
      expect(init).toMatchObject({ method: "GET", cache: "no-store" })
    }
  })

  it("never renders the previous home desktop, even while the next account is being validated", async () => {
    const ready = vi.fn()
    let row = session("first", null)
    let confirm!: (response: Response) => void
    const held = new Promise<Response>(resolve => { confirm = resolve })
    transport.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: false })
      if (init.method === "POST") return json(row)
      return row.userId === "second" ? held : json(row)
    })
    const first = render(pane(null, ready))
    expect(await screen.findByTestId("live-desktop-viewer")).toHaveAttribute("data-session", "ac_first")
    first.unmount()
    auth.current.abort()
    auth.current = new AbortController()
    row = session("second", null)
    transport.mockClear()
    ready.mockClear()
    viewed.mockClear()
    render(pane(null, ready))
    await act(async () => {})
    expect(transport.mock.calls.map(([url]) => url)).toEqual([
      api + "/desktop/status", api + "/agent-computer/sessions", api + "/agent-computer/sessions/ac_second",
    ])
    expect(viewed).not.toHaveBeenCalled()
    expect(ready).not.toHaveBeenCalled()
    await act(async () => confirm(json(row)))
    expect(ready.mock.calls).toEqual([["ac_second", null]])
    expect(screen.getByTestId("live-desktop-viewer")).toHaveAttribute("data-session", "ac_second")
    expect(viewed).not.toHaveBeenCalledWith("ac_first")
  })

  it.each([
    ["session", { sessionId: "another" }],
    ["owner", { userId: "another" }],
    ["key", { sessionKey: "another" }],
    ["chat", { conversationId: "another" }],
    ["binding", { conversationBound: false }],
    ["missing field", { sessionKey: undefined }],
  ] as const)("rejects a mismatched GET %s without a second acquisition", async (_, patch) => {
    const row = session("sample", "alpha")
    const ready = vi.fn()
    transport.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: false })
      return json(init.method === "POST" ? row : { ...row, ...patch })
    })
    render(pane("alpha", ready))
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
    expect(transport).toHaveBeenCalledTimes(3)
    expect(viewed).not.toHaveBeenCalled()
    expect(ready).not.toHaveBeenCalled()
  })

  it.each([null, "alpha"])("stops at an actionable error on a 409 for %s without retransmission", async chat => {
    transport.mockImplementation(async (url: string) =>
      url.endsWith("/desktop/status") ? json({ enabled: false }) : json({ error: "isolation_required" }, 409))
    render(pane(chat, vi.fn()))
    expect(await screen.findByTestId("desktop-error-card")).toBeVisible()
    expect(acquisitions()).toHaveLength(1)
    expect(viewed).not.toHaveBeenCalled()
  })

  it("keeps the original session and retries only the verification GET on a transient error", async () => {
    vi.useFakeTimers()
    const ready = vi.fn()
    const row = session("sample", "alpha")
    let reads = 0
    transport.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: false })
      if (init.method === "POST") return json(row)
      return ++reads === 1 ? json({}, 503) : json(row)
    })
    render(pane("alpha", ready))
    await act(async () => {})
    expect(viewed).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(ready.mock.calls).toEqual([[row.sessionId, "alpha"]])
    expect(acquisitions()).toHaveLength(1)
    expect(reads).toBe(2)
    const checks = transport.mock.calls.slice(2)
    for (const [url, init] of checks) {
      expect(url).toBe(api + "/agent-computer/sessions/" + row.sessionId + "?conversationId=alpha")
      expect(init).toMatchObject({ method: "GET", cache: "no-store" })
    }
  })

  it("aborts verification on chat change and excludes late replies from the new viewer", async () => {
    const ready = vi.fn()
    let confirm!: (response: Response) => void
    const held = new Promise<Response>(resolve => { confirm = resolve })
    const first = session("sample", "alpha")
    const second = session("sample", "beta")
    transport.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: false })
      if (url.endsWith("=alpha")) return init.method === "POST" ? json(first) : held
      return json(second)
    })
    const view = render(pane("alpha", ready))
    await act(async () => {})
    const signal = transport.mock.calls[2][1].signal
    view.rerender(pane("beta", ready))
    expect(signal.aborted).toBe(true)
    await act(async () => confirm(json(first)))
    expect(viewed).not.toHaveBeenCalledWith(first.sessionId)
    expect(ready.mock.calls).toEqual([[second.sessionId, "beta"]])
    expect(screen.getByTestId("live-desktop-viewer")).toHaveAttribute("data-session", second.sessionId)
    expect(acquisitions()).toHaveLength(2)
  })

  it("drops a revoked live viewer without opening the previous chat in the next account", async () => {
    const ready = vi.fn()
    transport.mockImplementation(async (url: string) =>
      url.endsWith("/desktop/status") ? json({ enabled: false }) : json(session("sample", "alpha")))
    render(pane("alpha", ready))
    expect(await screen.findByTestId("live-desktop-viewer")).toBeVisible()
    const previous = auth.current
    auth.current = new AbortController()
    await act(async () => previous.abort())
    expect(screen.queryByTestId("live-desktop-viewer")).toBeNull()
    expect(acquisitions()).toHaveLength(1)
    expect(ready).toHaveBeenCalledTimes(1)
  })

  it.each(["agent", "lease"])("reads only the %s heartbeat endpoint and retires a rejected identity immediately", async kind => {
    vi.useFakeTimers()
    const agent = kind === "agent"
    const row = agent ? session("sample", "alpha") : {
      sessionId: "lease-id", chatId: "alpha", userId: "sample", status: "ready", inputMode: "agent",
    }
    let differentOwner = false
    transport.mockImplementation(async (url: string) => {
      if (url.endsWith("/desktop/status")) return json({ enabled: true, poolWarm: 1 })
      return json(differentOwner ? { ...row, userId: "other" } : row)
    })
    render(agent ? pane("alpha", vi.fn()) :
      <DepartmentComputerPane departmentName="Prueba" departmentId="qa" computerRunId="qa" conversationId="alpha"
        embedded onClose={() => {}} />)
    await act(async () => {})
    expect(screen.getByTestId("live-desktop-viewer")).toHaveAttribute("data-session", row.sessionId)
    transport.mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    const path = agent ? "/agent-computer/sessions/ac_sample_c_alpha?conversationId=alpha" : "/desktop/sessions/lease-id"
    expect(transport).toHaveBeenCalledTimes(1)
    expect(transport).toHaveBeenCalledWith(api + path, expect.objectContaining({ method: "GET", cache: "no-store" }))
    expect(screen.getByTestId("live-desktop-viewer")).toBeVisible()
    differentOwner = true
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(screen.queryByTestId("live-desktop-viewer")).toBeNull()
    expect(screen.getByTestId("desktop-error-card")).toBeVisible()
    expect(acquisitions()).toHaveLength(0)
  })
})
