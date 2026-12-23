import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { listedThreads, readSummary, type WorkThread } from "@/lib/chat/work-summary"
import ChatWorkSummary from "@/components/chat/chat-work-summary"
import { render } from "./coding-i18n"

const lookup = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ apiClient: { getChatWorkSummary: lookup } }))
const now = Date.UTC(2026, 10, 10, 14)
const row = (n: number) => ({ id: "chat-" + n, userId: "owner", title: "Informe " + n })
const signal = (n: number, phase = "executing") => ({ chatId: "chat-" + n, phase, updatedAt: now, kind: "agent" })
const close = vi.fn(), open = vi.fn()
const panel = (threads: WorkThread[] = [row(1), row(2), row(3)], owner = "owner") =>
  <ChatWorkSummary threads={threads} owner={owner} openChat={open} close={close} restoreFocus={() => {}} />
beforeEach(() => { lookup.mockReset(); open.mockClear(); close.mockClear() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

const searchField = () => screen.getByLabelText("Buscar por título en los chats cargados")
function typeTitle(text: string) {
  fireEvent.change(searchField(), { target: { value: text } })
}
const applyTitle = () => fireEvent.click(screen.getByLabelText("Buscar tareas"))
const clearTitle = () => fireEvent.click(screen.getByLabelText("Quitar búsqueda"))

it("checks matching loaded titles across 101 chats on submit and restores the same page and phase", async () => {
  const threads: WorkThread[] = Array.from({ length: 101 }, (_, i) => row(i + 1))
  threads[1].title = "Análisis de costos"
  threads[100].title = "Costos • Ana\u0301lisis final"
  const concealed = [ { userId: "other" }, { isArchived: true }, { deletedAt: "2025" }, { projectId: "p" } ]
  for (const [i, extra] of concealed.entries()) threads.push({ ...row(200 + i), title: "Análisis costos", ...extra })
  lookup.mockImplementation(async (ids: string[]) => ({ now, items: ids.slice(-2).map(id => signal(Number(id.slice(5)), "queued")) }))
  render(panel(threads))
  await screen.findByText("Informe 40")
  fireEvent.click(screen.getByTestId("work-filter-waiting"))
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }))
  await screen.findByText("Informe 80")
  typeTitle("   analisis    COSTOS ")
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(open).not.toHaveBeenCalled()
  applyTitle()
  await screen.findByText("Análisis de costos")
  expect(lookup.mock.calls[2][0]).toEqual(["chat-2", "chat-101"])
  expect(screen.getByText("Costos • Ana\u0301lisis final")).toBeVisible()
  expect(screen.getByTestId("work-filter-waiting")).toHaveAttribute("aria-pressed", "true")
  expect(screen.queryByRole("button", { name: "Siguiente" })).toBeNull()
  typeTitle("Informe 80")
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(screen.queryByText("Informe 80")).toBeNull()
  clearTitle()
  await screen.findByText("Informe 80")
  expect(lookup.mock.calls[3][0]).toEqual(lookup.mock.calls[1][0])
  expect(searchField()).toHaveValue("")
  expect(screen.getByTestId("work-filter-waiting")).toHaveAttribute("aria-pressed", "true")
  expect(open).not.toHaveBeenCalled()
})

it("aborts the old results on a new search and a missing title never loads or opens another chat", async () => {
  const stale = Promise.withResolvers<unknown>()
  lookup.mockReturnValueOnce(stale.promise).mockResolvedValue({ now, items: [signal(3)] })
  render(panel())
  typeTitle("Informe 3")
  applyTitle()
  await screen.findByText("Informe 3")
  expect(lookup.mock.calls[0][1].aborted).toBe(true)
  await act(async () => { stale.resolve({ now, items: [signal(1)] }) })
  expect(screen.queryByText("Informe 1")).toBeNull()
  typeTitle("chat-3")
  applyTitle()
  expect(await screen.findByText("Ningún título coincide en los chats cargados.")).toBeVisible()
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(screen.queryByText("Informe 3")).toBeNull()
  expect(open).not.toHaveBeenCalled()
  typeTitle("Informe 3")
  applyTitle()
  fireEvent.click(await screen.findByText("Informe 3"))
  expect(open).toHaveBeenCalledWith("chat-3")
  expect(open).toHaveBeenCalledTimes(1)
})

it("only requests a new matching page when the user loads older chats, and retires the query on account change", async () => {
  const load = vi.fn().mockResolvedValue("loaded")
  const app = (n: number, owner = "owner") => <ChatWorkSummary owner={owner} threads={Array.from({ length: n }, (_, i) => row(i + 1))}
    openChat={open} close={close} restoreFocus={() => {}} more={{ busy: false, load }} />
  lookup.mockResolvedValueOnce({ now, items: [] }).mockResolvedValue({ now, items: [signal(9)] })
  const { rerender } = render(app(8))
  await screen.findByText("Sin actividad reciente")
  typeTitle("Informe 9")
  applyTitle()
  expect(screen.queryByText("Sin actividad reciente")).toBeNull()
  expect(lookup).toHaveBeenCalledOnce()
  expect(load).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByTestId("work-older")) })
  rerender(app(10))
  await screen.findByText("Informe 9")
  expect(load).toHaveBeenCalledOnce()
  expect(lookup.mock.calls[1][0]).toEqual(["chat-9"])
  rerender(app(10, "peer"))
  expect(screen.queryByRole("searchbox")).toBeNull()
  expect(close).toHaveBeenCalledOnce()
  expect(lookup.mock.calls[1][1].aborted).toBe(true)
})

it("loads previous chats even from an empty view and lets the user retry a failed page", async () => {
  const pending = Promise.withResolvers<"failed">()
  const load = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce("loaded")
  const make = (threads: WorkThread[], more = true) =>
    <ChatWorkSummary threads={threads} owner="owner" openChat={open} close={close} restoreFocus={() => {}}
      more={more ? { busy: false, load } : undefined} />
  const view = render(make([]))
  const older = screen.getByTestId("work-older")
  fireEvent.click(older)
  fireEvent.click(older)
  expect(load).toHaveBeenCalledTimes(1)
  expect(older).toBeDisabled()
  expect(lookup).not.toHaveBeenCalled()
  await act(async () => { pending.resolve("failed") })
  expect(screen.getByRole("alert")).toHaveTextContent("No se pudieron cargar")
  expect(older).toBeEnabled()
  await act(async () => { fireEvent.click(older) })
  expect(screen.queryByRole("alert")).toBeNull()
  lookup.mockResolvedValueOnce({ now, items: [signal(7)] })
  view.rerender(make([{ ...row(5), userId: "other" }, row(7)], false))
  expect(await screen.findByText("Informe 7")).toBeVisible()
  expect(lookup).toHaveBeenCalledWith(["chat-7"], expect.any(AbortSignal))
  expect(screen.queryByTestId("work-older")).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it("preserves the selected phase across list growth and internal pages, without mixing stale rows", async () => {
  const load = vi.fn().mockResolvedValue("loaded")
  const make = (count: number, busy = false) =>
    <ChatWorkSummary owner="owner" threads={Array.from({ length: count }, (_, i) => row(i + 1))}
      openChat={open} close={close} restoreFocus={() => {}} more={{ busy, load }} />
  lookup.mockImplementation(async (ids: string[]) => ({ now,
    items: ids.map(id => signal(Number(id.slice(5)), id.endsWith("1") ? "queued" : "executing")) }))
  const view = render(make(20))
  fireEvent.click(await screen.findByTestId("work-filter-waiting"))
  expect(screen.getByText("Informe 11")).toBeVisible()
  expect(screen.queryByText("Informe 2")).toBeNull()
  view.rerender(make(20, true))
  expect(screen.getByTestId("work-older")).toBeDisabled()
  view.rerender(make(60))
  expect(await screen.findByText("Informe 31")).toBeVisible()
  expect(screen.queryByText("Informe 32")).toBeNull()
  expect(screen.queryByTestId("work-older")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }))
  expect(await screen.findByText("Informe 51")).toBeVisible()
  expect(screen.queryByText("Informe 31")).toBeNull()
  expect(screen.queryByText("Informe 52")).toBeNull()
  expect(screen.getByTestId("work-filter-waiting")).toHaveAttribute("aria-pressed", "true")
  expect(screen.getByTestId("work-older")).toBeEnabled()
  expect(lookup.mock.calls.map(([ids]) => ids.length)).toEqual([20, 40, 20])
  expect(load).not.toHaveBeenCalled()
})

it("discards an older-list failure after the account observer is retired", async () => {
  const done = Promise.withResolvers<"failed">()
  const load = vi.fn(() => done.promise)
  render(<ChatWorkSummary owner="owner" threads={[]} openChat={open} close={close}
    restoreFocus={() => {}} more={{ busy: false, load }} />)
  fireEvent.click(screen.getByTestId("work-older"))
  act(() => { invalidateAuthSession() })
  expect(close).toHaveBeenCalledOnce()
  await act(async () => { done.resolve("failed") })
  expect(screen.queryByRole("alert")).toBeNull()
  expect(lookup).not.toHaveBeenCalled()
})

it("only looks up owned sidebar threads, drops invalid identifiers and never accepts a server-supplied title", () => {
  expect([...listedThreads("owner", [
    row(1), row(1), { ...row(2), isArchived: true }, { ...row(3), userId: "other" },
    { ...row(4), projectId: "p" }, { ...row(5), deletedAt: 1 }, { ...row(6), id: "a,b" }, { id: "no-owner" },
  ]).keys()]).toEqual(["chat-1"])
  expect(readSummary({ now, items: [{ ...signal(1), title: "Server", click: "ignored" }] }, [row(1).id]))
    .toEqual({ now, items: [signal(1)] })
})
it.each([
  { now, items: [signal(2)] },
  { now, items: [signal(1), signal(1)] },
  { now, items: [signal(1, "completed")] },
  { now, items: [{ ...signal(1), kind: "unknown" }] },
  { now, items: [{ ...signal(1), updatedAt: now + 1 }] },
  { now: -1, items: [] },
  { now, items: [null] },
])("declines incomplete or ambiguous responses %#", data => {
  expect(readSummary(data, ["chat-1"])).toBeNull()
})

it("filters a single read by phase, opens only on request and excludes a project chat", async () => {
  lookup.mockResolvedValue({ now, items: [signal(1), signal(2, "queued"), signal(3, "stale")] })
  render(panel([row(1), row(2), row(3), { ...row(4), projectId: "p" }]))
  await screen.findByText("Informe 1")
  expect(lookup).toHaveBeenCalledWith(["chat-1", "chat-2", "chat-3"], expect.any(AbortSignal))
  fireEvent.click(screen.getByTestId("work-filter-waiting"))
  expect(screen.queryByText("Informe 1")).toBeNull()
  expect(screen.queryByText("Informe 3")).toBeNull()
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText("Informe 2"))
  expect(open).toHaveBeenCalledWith("chat-2")
  expect(lookup).toHaveBeenCalledTimes(1)
})

it("continues with a distinct list of at most 40 and aborts the previous in-flight read", async () => {
  const late = Promise.withResolvers<unknown>()
  lookup.mockReturnValueOnce(late.promise).mockResolvedValue({ now, items: [signal(41)] })
  render(panel(Array.from({ length: 41 }, (_, i) => row(i + 1))))
  expect(lookup.mock.calls[0][0]).toHaveLength(40)
  fireEvent.click(screen.getByRole("button", { name: "Siguiente" }))
  await screen.findByText("Informe 41")
  expect(lookup.mock.calls[0][1].aborted).toBe(true)
  expect(lookup.mock.calls[1][0]).toEqual(["chat-41"])
  await act(async () => { late.resolve({ now, items: [signal(1)] }) })
  expect(screen.queryByText("Informe 1")).toBeNull()
})

it("discards the result on account rotation, including A to B to A in one session", async () => {
  const late = Promise.withResolvers<unknown>()
  lookup.mockReturnValue(late.promise)
  render(panel())
  act(() => { invalidateAuthSession(); invalidateAuthSession() })
  expect(close).toHaveBeenCalled()
  expect(lookup.mock.calls[0][1].aborted).toBe(true)
  await act(async () => { late.resolve({ now, items: [signal(1)] }) })
  expect(screen.queryByText("Informe 1")).toBeNull()
})

it("stops polling when hidden, never overlaps calls and does not leave active rows on a failed refresh", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false)
  const late = Promise.withResolvers<unknown>()
  lookup.mockResolvedValueOnce({ now, items: [signal(2)] }).mockReturnValueOnce(late.promise)
  await act(async () => { render(panel()) })
  expect(screen.getByText("Informe 2")).toBeVisible()
  hidden.mockReturnValue(true)
  fireEvent(document, new Event("visibilitychange"))
  act(() => { vi.advanceTimersByTime(45_000) })
  expect(lookup).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event("visibilitychange"))
  act(() => { vi.advanceTimersByTime(45_000) })
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(screen.getByTestId("work-refresh")).toBeDisabled()
  await act(async () => { late.reject(new Error("private fixture")) })
  expect(screen.getByRole("alert")).not.toHaveTextContent("private fixture")
  expect(screen.queryByText("Informe 2")).toBeNull()
})

it("shows only a confirmed empty state after a successful manual retry", async () => {
  lookup.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ now, items: [] })
  render(panel())
  await screen.findByRole("alert")
  fireEvent.click(screen.getByTestId("work-refresh"))
  await waitFor(() => expect(screen.getByText("Sin actividad reciente")).toBeVisible())
  expect(screen.queryByRole("alert")).toBeNull()
})
