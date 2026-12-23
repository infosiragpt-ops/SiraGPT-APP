import React from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient } from "@/lib/api"
import { authenticatedFetch, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { SettingsProvider, useSettings } from "@/lib/settings-context"
import { MemorySettingsCard } from "@/components/settings/MemorySettingsCard"
import { _resetMemoryStatusForTests } from "@/lib/chat/use-memory-status"

const auth = vi.hoisted(() => ({ owner: "Prueba Ñ" }))
vi.mock("@/lib/auth-context-integrated", () => ({
  useAuth: () => ({ user: { id: auth.owner }, sessionStatus: "authenticated" }),
}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "es" }))

function Controls({ withEntries = true }: { withEntries?: boolean }) {
  const { settings, update, automaticMemory, loaded, saveStatus } = useSettings()
  return <>
    <button onClick={() => update({ capabilities: { ...settings.capabilities, memories: !settings.capabilities.memories } })}>
      toggle
    </button>
    <button onClick={() => update({ reducedMotion: true })}>display</button>
    <output>{loaded ? saveStatus : "loading"}</output>
    {withEntries ? <MemorySettingsCard /> : <output>{automaticMemory ? "using memory" : "paused"}</output>}
  </>
}

const view = () => <SettingsProvider><Controls /></SettingsProvider>
const active = () => screen.queryByTestId("memory-active-pill")
const toggle = () => fireEvent.click(screen.getByText("toggle"))
const memory = (enabled: boolean) => ({ settings: { capabilities: { memories: enabled } } })
const saved = (enabled: boolean) => Response.json(memory(enabled))
const calls: Array<{ path: string; owner: string | null; method?: string; body?: Record<string, unknown> }> = []
const turns = () => calls.filter(call => call.path.endsWith("/ai/generate"))
const puts = () => calls.filter(call => call.method === "PUT")
const read = vi.fn()
const save = vi.fn()

async function generate() {
  const chunks: string[] = []
  const close = vi.fn()
  const error = vi.fn()
  await apiClient.generateAIStream({
    model: "test-model", provider: "test-provider", prompt: "Resume el texto ficticio", streamId: "demo-" + turns().length,
  }, text => chunks.push(text), close, error)
  expect(error).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
  expect(chunks.join("")).toBe("Listo")
  return turns().at(-1)?.body
}

beforeEach(() => {
  auth.owner = "Prueba Ñ"
  localStorage.clear()
  calls.length = 0
  read.mockReset().mockImplementation(async () => Response.json({ settings: {} }))
  save.mockReset().mockImplementation(async (patch: object) => Response.json({ settings: patch }))
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "http://localhost").pathname
    const owner = new Headers(init.headers).get("X-Memory-Account")
    const body = init.body && JSON.parse(String(init.body))
    calls.push({ path, method: init.method, body, owner })
    if (path.endsWith("/users/settings")) return init.method === "PUT" ? save(body) : read()
    if (path.endsWith("/memory/consolidation")) return Response.json({ enabled: false, reports: [] })
    if (path.endsWith("/memory")) return Response.json({
      entries: [{ id: "entry", text: "Nota de " + decodeURIComponent(owner ?? ""), category: "work" }],
      stats: { total: 1 },
    })
    if (path.endsWith("/ai/generate")) return new Response('data: {"content":"Listo"}\n\ndata: [DONE]\n\n', {
      headers: { "Content-Type": "text/event-stream" },
    })
    throw new Error("Unexpected fixture path " + path)
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  invalidateAuthSession()
  _resetMemoryStatusForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("opts out immediately, preserves manual review and resumes only after the settings receipt", async () => {
  render(view())
  await screen.findByTestId("memory-active-pill")
  expect(await generate()).not.toHaveProperty("disableMemory")
  toggle()
  expect(active()).toBeNull()
  expect(screen.getByText("Nota de Prueba Ñ")).toBeVisible()
  expect(await generate()).toHaveProperty("disableMemory", true)
  await screen.findByText("saved")
  expect(puts()).toEqual([expect.objectContaining({
    owner: encodeURIComponent("Prueba Ñ"), body: expect.objectContaining({ capabilities: expect.objectContaining({ memories: false }) }),
  })])
  toggle()
  expect(active()).toBeNull()
  expect(await generate()).toHaveProperty("disableMemory", true)
  await screen.findByTestId("memory-active-pill")
  expect(await generate()).not.toHaveProperty("disableMemory")
  expect(puts()).toHaveLength(2)
})

it("keeps the server opt-out on a failed enable and discards it when switching accounts", async () => {
  read.mockImplementationOnce(async () => saved(false))
  save.mockImplementationOnce(async () => saved(false))
  const app = render(view())
  await screen.findByText("Nota de Prueba Ñ")
  await screen.findByText("idle")
  expect(active()).toBeNull()
  toggle()
  await screen.findByText("error")
  expect(active()).toBeNull()
  expect(await generate()).toHaveProperty("disableMemory", true)
  invalidateAuthSession()
  auth.owner = "Segunda"
  app.rerender(view())
  expect(screen.queryByText("Nota de Prueba Ñ")).toBeNull()
  await screen.findByText("Nota de Segunda")
  await screen.findByTestId("memory-active-pill")
  expect(await generate()).not.toHaveProperty("disableMemory")
  expect(puts()).toHaveLength(1)
})

it("does not enable memory after a settings outage or a stale unrelated save", async () => {
  read.mockImplementation(async () => new Response(null, { status: 503 }))
  save.mockImplementationOnce(async () => saved(false))
  render(view())
  await screen.findByText("idle")
  await screen.findByText("Nota de Prueba Ñ")
  expect(active()).toBeNull()
  expect(await generate()).toHaveProperty("disableMemory", true)
  fireEvent.click(screen.getByText("display"))
  await waitFor(() => expect(puts()).toHaveLength(1))
  expect(puts()[0].body).not.toHaveProperty("capabilities.memories")
  await screen.findByText("saved")
  expect(await generate()).toHaveProperty("disableMemory", true)
})

it("reports conflicting settings and never sends the failed enable with another unrelated edit", async () => {
  read.mockImplementation(async () => saved(false))
  save.mockImplementationOnce(async () => Response.json({ error: "settings_changed" }, { status: 409 }))
    .mockImplementationOnce(async () => saved(false))
  const app = render(view())
  await screen.findByText("idle")
  vi.useFakeTimers()
  toggle()
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(screen.getByText("conflict")).toBeVisible()
  expect(active()).toBeNull()
  expect(puts()).toHaveLength(1)
  fireEvent.click(screen.getByText("display"))
  await act(() => vi.advanceTimersByTimeAsync(600))
  expect(puts()).toHaveLength(2)
  expect(puts()[1].body).not.toHaveProperty("capabilities.memories")
  expect(active()).toBeNull()
  app.unmount()
  vi.useRealTimers()
  render(view())
  await screen.findByText("idle")
  expect(await generate()).toHaveProperty("disableMemory", true)
  expect(puts()).toHaveLength(2)
})

it("ignores a late enable receipt after a newer opt-out was confirmed", async () => {
  read.mockImplementationOnce(async () => saved(false))
  let finish!: (value: Response) => void
  save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  render(view())
  await screen.findByText("idle")
  vi.useFakeTimers()
  toggle()
  await act(() => vi.advanceTimersByTimeAsync(600))
  toggle()
  await act(() => vi.advanceTimersByTimeAsync(600))
  expect(puts()).toHaveLength(2)
  expect(puts()[1].body).toHaveProperty("capabilities.memories", false)
  await act(async () => { finish(saved(true)) })
  expect(screen.getByText("saved")).toBeVisible()
  expect(active()).toBeNull()
  vi.useRealTimers()
  expect(await generate()).toHaveProperty("disableMemory", true)
})

const vetoKey = (owner: string) => "siraGPT-settings:account:" + encodeURIComponent(owner) + ":memory-off"
const vetoReceipt = (key: string) => key + ":confirmed:" + localStorage.getItem(key)
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const policy = () => <SettingsProvider><Controls withEntries={false} /></SettingsProvider>
async function startPolicy() {
  vi.useFakeTimers()
  const app = render(policy())
  await advance(0)
  expect(screen.getByText("using memory")).toBeDefined()
  expect(screen.getByText("idle")).toBeDefined()
  return app
}
async function changeAccount(app: ReturnType<typeof render>, owner: string) {
  invalidateAuthSession()
  auth.owner = owner
  app.rerender(policy())
  await advance(0)
  expect(screen.queryByText("loading")).toBeNull()
}

it.each(["before debounce", "failed save", "conflict", "missing preference"])(
  "keeps an unconfirmed opt-out local to its owner across A→B→A (%s)", async path => {
    const owner = auth.owner
    read.mockImplementation(async () => saved(true))
    const app = await startPolicy()
    const attempted = path === "failed save" || path === "conflict"
    if (attempted) save.mockImplementationOnce(async () => new Response(null, { status: path === "conflict" ? 409 : 503 }))
    toggle()
    await advance(attempted ? 750 : 150)
    expect(screen.getByText("paused")).toBeDefined()
    expect(puts()).toHaveLength(attempted ? 1 : 0)
    await changeAccount(app, "Segunda")
    expect(screen.getByText("using memory")).toBeDefined()
    expect(localStorage.getItem(vetoKey(auth.owner))).toBeNull()
    if (path === "missing preference") read.mockImplementationOnce(async () => Response.json({ settings: {} }))
    await changeAccount(app, owner)
    await advance(1000)
    expect(screen.getByText("paused")).toBeDefined()
    expect(localStorage.getItem(vetoKey(owner))).not.toBeNull()
    expect(puts()).toHaveLength(attempted ? 1 : 0)
    vi.useRealTimers()
    expect(await generate()).toHaveProperty("disableMemory", true)
  },
)

it("retires a pending veto on a fresh confirmed false without submitting any settings", async () => {
  read.mockImplementationOnce(async () => saved(true))
  const app = await startPolicy()
  toggle()
  const key = vetoKey(auth.owner)
  expect(localStorage.getItem(key)).not.toBeNull()
  app.unmount()
  read.mockImplementationOnce(async () => saved(false))
  render(policy())
  await advance(1000)
  expect(localStorage.getItem(vetoReceipt(key))).toBe("1")
  expect(screen.getByText("idle")).toBeVisible()
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(0)
  vi.useRealTimers()
  expect(await generate()).toHaveProperty("disableMemory", true)
})

it("never replays the opt-out on an unrelated edit and waits for a confirmed explicit reversal", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementation(async () => saved(true))
  const app = await startPolicy()
  toggle()
  app.unmount()
  const key = vetoKey(auth.owner)
  render(policy())
  await advance(1000)
  expect(puts()).toHaveLength(0)
  fireEvent.click(screen.getByText("display"))
  await advance(600)
  expect(puts()).toHaveLength(1)
  expect(puts()[0].body).not.toHaveProperty("capabilities.memories")
  expect(screen.getByText("paused")).toBeDefined()
  toggle()
  await advance(250)
  expect(screen.getByText("paused")).toBeDefined()
  expect(localStorage.getItem(key)).not.toBeNull()
  await advance(1000)
  expect(puts()).toHaveLength(2)
  expect(puts()[1].body).toHaveProperty("capabilities.memories", true)
  expect(screen.getByText("using memory")).toBeDefined()
  expect(localStorage.getItem(vetoReceipt(key))).toBe("1")
})

it("does not clear a veto on an absent acknowledgement or a failed enable", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementationOnce(async () => Response.json({ settings: {} }))
    .mockImplementationOnce(async () => new Response(null, { status: 503 }))
  const app = await startPolicy()
  toggle()
  await advance(600)
  const key = vetoKey(auth.owner)
  expect(screen.getByText("error")).toBeVisible()
  expect(localStorage.getItem(key)).not.toBeNull()
  toggle()
  await advance(600)
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(2)
  app.unmount()
  render(policy())
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(localStorage.getItem(key)).not.toBeNull()
  expect(puts()).toHaveLength(2)
})

it("keeps a newer opt-out if an explicit enable is confirmed for an older revision", async () => {
  let finish!: (response: Response) => void
  read.mockImplementation(async () => saved(true))
  save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const app = await startPolicy()
  toggle()
  app.unmount()
  render(policy())
  await advance(0)
  toggle()
  await advance(600)
  const key = vetoKey(auth.owner)
  localStorage.setItem(key, "newer-choice")
  await act(async () => finish(saved(true)))
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(screen.getByText("conflict")).toBeDefined()
  expect(localStorage.getItem(key)).toBe("newer-choice")
  expect(puts()).toHaveLength(1)
})

it("keeps a local veto on this mount when storage is blocked, without extra saves", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementationOnce(async () => new Response(null, { status: 503 }))
  await startPolicy()
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("storage blocked") })
  toggle()
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(screen.getByText("error")).toBeDefined()
  expect(puts()).toHaveLength(1)
  vi.useRealTimers()
  expect(await generate()).toHaveProperty("disableMemory", true)
})

function vetoFromPeer(owner: string, revision: string) {
  const key = vetoKey(owner)
  localStorage.setItem(key, revision)
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key, newValue: revision, storageArea: localStorage })) })
}

it("pauses only the matching profile on a cross-tab opt-out without issuing a PUT", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementation(async () => saved(true))
  await startPolicy()
  vetoFromPeer("Segunda", "foreign")
  expect(screen.getByText("using memory")).toBeDefined()
  vetoFromPeer(auth.owner, "another-tab")
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(0)
  toggle()
  expect(screen.getByText("paused")).toBeDefined()
  await advance(1000)
  expect(puts()).toHaveLength(1)
  expect(puts()[0].body).toHaveProperty("capabilities.memories", true)
  expect(screen.getByText("using memory")).toBeDefined()
  expect(localStorage.getItem(vetoKey("Segunda"))).toBe("foreign")
})

it("does not repeat a display save or clear a newer veto on an older response", async () => {
  let finish!: (response: Response) => void
  read.mockImplementation(async () => saved(true))
  save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const app = await startPolicy()
  fireEvent.click(screen.getByText("display"))
  await advance(600)
  vetoFromPeer(auth.owner, "veto-2")
  await act(async () => finish(saved(false)))
  await advance(750)
  expect(puts()).toHaveLength(1)
  expect(puts()[0].body).not.toHaveProperty("capabilities.memories")
  expect(screen.getByText("paused")).toBeDefined()
  app.unmount()
  render(policy())
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(1)
})

it("records only the confirmed revision if another tab opts out between check and receipt", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementation(async () => saved(true))
  const app = await startPolicy()
  toggle()
  const key = vetoKey(auth.owner)
  const receipt = vetoReceipt(key)
  const set = Storage.prototype.setItem
  let intervened = false
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
    if (name === receipt && !intervened) {
      intervened = true
      set.call(this, key, "newer")
    }
    set.call(this, name, value)
  })
  toggle()
  await advance(1000)
  expect(intervened).toBe(true)
  expect(localStorage.getItem(receipt)).toBeNull()
  expect(localStorage.getItem(key)).toBe("newer")
  expect(screen.getByText("paused")).toBeDefined()
  app.unmount()
  render(policy())
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(1)
})

it("retires old receipts across repeated choices and honors confirmed consent on reload", async () => {
  read.mockImplementation(async () => saved(true))
  const app = await startPolicy()
  const key = vetoKey(auth.owner)
  for (let i = 0; i < 3; i++) {
    toggle()
    await advance(600)
    expect(screen.getByText("paused")).toBeDefined()
    toggle()
    await advance(600)
    expect(screen.getByText("using memory")).toBeDefined()
    expect(Object.keys(localStorage).filter(name => name.startsWith(key + ":"))).toEqual([vetoReceipt(key)])
  }
  app.unmount()
  render(policy())
  await advance(1000)
  expect(screen.getByText("using memory")).toBeDefined()
  expect(puts()).toHaveLength(6)
})

it("does not confirm a failed explicit reversal through the old value in a display save", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementationOnce(async () => new Response(null, { status: 503 }))
    .mockImplementationOnce(async () => saved(true))
  const app = await startPolicy()
  toggle()
  app.unmount()
  render(policy())
  await advance(0)
  toggle()
  await advance(600)
  expect(screen.getByText("paused")).toBeDefined()
  fireEvent.click(screen.getByText("display"))
  await advance(600)
  expect(puts()).toHaveLength(2)
  expect(puts()[1].body).not.toHaveProperty("capabilities.memories")
  expect(screen.getByText("paused")).toBeDefined()
  expect(localStorage.getItem(vetoReceipt(vetoKey(auth.owner)))).toBeNull()
})

it("keeps a newer choice during the debounce without replacing another tab's revision", async () => {
  read.mockImplementation(async () => saved(true))
  save.mockImplementation(async () => saved(true))
  const app = await startPolicy()
  fireEvent.click(screen.getByText("display"))
  await advance(120)
  vetoFromPeer(auth.owner, "peer-pending")
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(1)
  expect(puts()[0].body).toHaveProperty("reducedMotion", true)
  expect(puts()[0].body).not.toHaveProperty("capabilities.memories")
  expect(localStorage.getItem(vetoKey(auth.owner))).toBe("peer-pending")
  app.unmount()
  render(policy())
  await advance(1000)
  expect(screen.getByText("paused")).toBeDefined()
  expect(puts()).toHaveLength(1)
})
