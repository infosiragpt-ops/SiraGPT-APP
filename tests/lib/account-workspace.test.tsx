import React from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SettingsProvider, useSettings } from "@/lib/settings-context"
import { BackgroundStreamsProvider, useBackgroundStreams } from "@/lib/background-streams-context"

const state = vi.hoisted(() => ({ owner: "first", fetch: vi.fn() }))
vi.mock("@/lib/auth-context-integrated", () => ({
  useAuth: () => ({
    sessionStatus: state.owner ? "authenticated" : "unauthenticated",
    user: state.owner ? { id: state.owner } : null,
  }),
}))
vi.mock("@/lib/authenticated-fetch", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/authenticated-fetch")>(),
  authenticatedFetch: state.fetch,
}))

function Probe({ controller }: { controller: AbortController }) {
  const { settings, update, loaded } = useSettings()
  const bg = useBackgroundStreams()
  return (
    <>
      <input aria-label="draft" />
      <output data-testid="status">{loaded ? "ready" : "waiting"}</output>
      <output data-testid="profile">{settings.customInstructions || "empty"}</output>
      <output data-testid="running">{bg.activeCount}</output>
      <button onClick={() => update({ customInstructions: "Solo para la primera cuenta" })}>Edit</button>
      <button onClick={() => bg.register("same", "Nota privada", controller)}>Start</button>
    </>
  )
}

function Workspace({ controller }: { controller: AbortController }) {
  return (
    <SettingsProvider>
      <BackgroundStreamsProvider><Probe controller={controller} /></BackgroundStreamsProvider>
    </SettingsProvider>
  )
}

const ok = (settings: object = {}) => new Response(JSON.stringify({ settings }), { status: 200 })
const puts = () => state.fetch.mock.calls.filter(([, init]) => init?.method === "PUT")

describe("account workspace", () => {
  beforeEach(() => {
    state.owner = "first"
    localStorage.clear()
    state.fetch.mockReset().mockImplementation(async () => ok())
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it("retains a live draft on refresh and clears it, streams and pending saves on account change", async () => {
    const controller = new AbortController()
    const view = render(<Workspace controller={controller} />)
    await screen.findByText("ready")
    const draft = () => screen.getByLabelText("draft")
    vi.useFakeTimers()
    fireEvent.change(draft(), { target: { value: "unpublished" } })
    fireEvent.click(screen.getByText("Start"))
    fireEvent.click(screen.getByText("Edit"))
    view.rerender(<Workspace controller={controller} />)
    expect(controller.signal.aborted).toBe(false)
    expect(screen.getByTestId("running")).toHaveTextContent("1")
    expect(draft()).toHaveValue("unpublished")
    expect(screen.getByTestId("profile")).toHaveTextContent("primera")
    state.owner = "second"
    view.rerender(<Workspace controller={controller} />)
    expect(draft()).toHaveValue("")
    expect(screen.getByTestId("profile")).toHaveTextContent("empty")
    expect(screen.getByTestId("running")).toHaveTextContent("0")
    expect(controller.signal.aborted).toBe(true)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(puts()).toEqual([])
    state.owner = "first"
    view.rerender(<Workspace controller={controller} />)
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByTestId("profile")).toHaveTextContent("primera")
    expect(puts()).toEqual([])
  })

  it("uses legacy display preferences without importing private settings or saving them to a new account", async () => {
    localStorage.setItem("siraGPT-settings", JSON.stringify({
      customInstructions: "perfil anterior", fontSize: "large", reducedMotion: true,
      profile: { nickname: "privado" },
    }))
    render(<Workspace controller={new AbortController()} />)
    await screen.findByText("ready")
    expect(document.documentElement.style.fontSize).toBe("18px")
    expect(document.documentElement).toHaveClass("reduce-motion")
    expect(screen.getByTestId("profile")).toHaveTextContent("empty")
    fireEvent.click(screen.getByText("Edit"))
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0][1].body).not.toMatch(/perfil anterior|privado/)
  })

  it("ignores a stale profile response and never saves anonymous settings to the API", async () => {
    let finish!: (response: Response) => void
    state.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const controller = new AbortController()
    const view = render(<Workspace controller={controller} />)
    state.owner = ""
    view.rerender(<Workspace controller={controller} />)
    await act(async () => finish(ok({ customInstructions: "perfil anterior" })))
    expect(screen.getByTestId("profile")).toHaveTextContent("empty")
    vi.useFakeTimers()
    fireEvent.click(screen.getByText("Edit"))
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(puts()).toEqual([])
    expect(localStorage.getItem("siraGPT-settings") || "").not.toContain("primera")
  })
})
