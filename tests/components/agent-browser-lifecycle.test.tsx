import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ComputerBrowserState } from "@/lib/computer-navigate-client"
const { action, read, navigate, notify, focus } = vi.hoisted(() => ({ action: vi.fn(), read: vi.fn(), navigate: vi.fn(), notify: vi.fn(), focus: vi.fn() }))
vi.mock("@/lib/computer-navigate-client", () => ({ actComputerBrowser: action, readComputerBrowser: read, postComputerNavigate: navigate }))
vi.mock("sonner", () => ({ toast: { error: notify } }))
const auth = vi.hoisted(() => ({ controller: new AbortController() }))
vi.mock("@/lib/authenticated-fetch", () => ({ authenticatedFetch: focus, authSessionSignal: () => auth.controller.signal }))
vi.mock("next-intl", async () => {
  const { reader } = (await import("@/messages/es.json")).default
  const t = (key: string) => key === "checkBrowser" || key === "checkAction" || key === "checkFailed" ||
    key === "interactiveNewTab" || key === "interactiveTabLimit" ||
    key === "readerTabFailed" || key === "returnToSources" || key === "sourceTabFailed" ? reader[key] : key
  return { useTranslations: () => t }
})
vi.mock("@/lib/code-workspace-context", () => ({ CODE_PREVIEW_STATE_EVENT: "preview-test", CODE_ACTIVE_DEPARTMENT_SELECTION_EVENT: "department-test", getActiveDepartmentSelection: () => null }))
import { AgentComputerShell } from "@/components/code/agent-computer-shell"
const browser: ComputerBrowserState = { tabs: [{ id: "a", title: "A", url: "https://example.com/a" }, { id: "b", title: "B", url: "https://example.com/b" }], activeTabId: "a", canGoBack: false, canGoForward: false, presentation: "embedded", viewport: { width: 800, height: 600 } }
const props = { cleanBrowser: true, browserSessionId: "owned", conversationId: "qa", variant: "overlay" as const }
const flush = async () => { await act(async () => { for (let n = 0; n < 8; n++) await Promise.resolve() }) }
class TestPointerEvent extends MouseEvent {
  pointerId: number
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1 }
}
async function openBrowserMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Más opciones del navegador" }), { key: "Enter" })
  await flush()
}
async function openDesktopApp(name: "Archivos" | "Terminal" | "Escritorio") {
  await openBrowserMenu()
  fireEvent.click(screen.getByRole("menuitem", { name }))
  await flush()
}
function annotationSurface() {
  const surface = screen.getByTestId("browser-annotations")
  vi.spyOn(surface, "getBoundingClientRect").mockReturnValue({ width: 800, height: 600, x: 100, y: 50, left: 100, top: 50, right: 900, bottom: 650, toJSON() {} })
  const captured = new Set<number>()
  Object.defineProperties(surface, {
    setPointerCapture: { value: vi.fn((id: number) => captured.add(id)), configurable: true },
    hasPointerCapture: { value: (id: number) => captured.has(id), configurable: true },
    releasePointerCapture: { value: vi.fn((id: number) => captured.delete(id)), configurable: true },
  })
  return surface
}
function drawStroke(surface: HTMLElement) {
  fireEvent.pointerDown(surface, { clientX: 180, clientY: 110, button: 0, pointerId: 1 })
  fireEvent.pointerMove(surface, { clientX: 500, clientY: 350, pointerId: 1 })
  fireEvent.pointerUp(surface, { clientX: 500, clientY: 350, pointerId: 1 })
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done }); return { promise, resolve } }
beforeEach(() => { vi.stubGlobal("PointerEvent", TestPointerEvent); vi.useFakeTimers(); action.mockReset().mockResolvedValue(browser); read.mockReset().mockResolvedValue(browser); navigate.mockReset().mockResolvedValue("https://example.com/final"); notify.mockReset(); focus.mockReset().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }) })
afterEach(async () => { cleanup(); await flush(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
describe("browser session lifecycle", () => {
  const citation = { ...props, sourceVisit: true, allowFind: true, navigateUrl: "https://example.com/final" }
  const freshTab = { id: "new", title: "", url: "about:blank" }
  const created = { ...browser, activeTabId: freshTab.id, tabs: [...browser.tabs, freshTab] }
  const fromReader = { ...props, allowFind: true, readerVisit: true, views: { view: "interactive" as const, onSelect: () => {} } }
  const checkButton = () => screen.getByRole("button", { name: "Comprobar estado" })
  it.each<[string, string, ComputerBrowserState]>([
    ["Nueva pestaña", "browser_tab_create", created],
    ["Cerrar pestaña B", "browser_tab_close", { ...browser, tabs: browser.tabs.slice(0, 1) }],
    ["B", "browser_tab_select", { ...browser, activeTabId: "b" }],
    ["Atrás", "browser_back", { ...browser, tabs: [{ ...browser.tabs[0], url: "https://example.com/previous" }] }],
    ["Adelante", "browser_forward", { ...browser, tabs: [{ ...browser.tabs[0], url: "https://example.com/next" }] }],
    ["Recargar página", "browser_reload", browser],
  ])("reads the current inventory after losing the receipt for %s, even after a poll", async (button, type, result) => {
    let state: ComputerBrowserState = { ...browser, canGoBack: true, canGoForward: true }
    let effects = 0
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type !== type) return state
      effects++
      state = result
      throw Error("lost receipt")
    })
    read.mockImplementation(async () => state)
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    fireEvent.click(screen.getByRole(type === "browser_tab_select" ? "tab" : "button", { name: button }))
    await flush()
    expect(effects).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.getAllByRole("tab")).toHaveLength(result.tabs.length)
    const tab = result.tabs.find(item => item.id === result.activeTabId)!
    expect(screen.getByRole("textbox")).toHaveValue(tab.url === "about:blank" ? "" : tab.url)
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    fireEvent.click(checkButton())
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls.every(([chat, session]) => chat === "qa" && session === "owned")).toBe(true)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(effects).toBe(1)
    expect(action.mock.calls.map(call => call[2].type)).toEqual(["browser_present", type])
    expect(navigate).not.toHaveBeenCalled()
  })
  it("ignores an inventory check that finishes after a new explicit tab selection", async () => {
    const pending = deferred<ComputerBrowserState>()
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    action.mockRejectedValueOnce(Error("lost"))
    fireEvent.click(screen.getByRole("button", { name: "Nueva pestaña" }))
    await flush()
    read.mockReturnValueOnce(pending.promise)
    fireEvent.click(checkButton())
    await flush()
    const signal = read.mock.calls[0][2] as AbortSignal
    action.mockResolvedValueOnce({ ...browser, activeTabId: "b" })
    fireEvent.click(screen.getByRole("tab", { name: "B" }))
    await flush()
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve(created))
    expect(screen.getByRole("textbox")).toHaveValue(browser.tabs[1].url)
    expect(screen.getAllByRole("tab")).toHaveLength(2)
    expect(screen.queryByRole("alert")).toBeNull()
    expect(action.mock.calls.map(call => call[2].type)).toEqual(["browser_present", "browser_tab_create", "browser_tab_select"])
  })
  it("keeps a rejected tab action separate from failed checks and a new explicit request", async () => {
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    const create = screen.getByRole("button", { name: "Nueva pestaña" })
    action.mockRejectedValueOnce(Object.assign(Error("rejected"), { status: 400 }))
    fireEvent.click(create)
    await flush()
    read.mockRejectedValueOnce(Error("private detail"))
    fireEvent.click(checkButton())
    await flush()
    expect(screen.getByRole("alert")).toHaveTextContent("No pude consultar las pestañas")
    expect(document.body.textContent).not.toContain("private detail")
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    fireEvent.click(checkButton())
    await flush()
    expect(action).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getAllByRole("tab")).toHaveLength(2)
    expect(screen.queryByRole("alert")).toBeNull()
    action.mockResolvedValueOnce(created)
    fireEvent.click(create)
    await flush()
    expect(action).toHaveBeenCalledTimes(3)
    expect(screen.getAllByRole("tab")).toHaveLength(3)
  })
  it.each(["chat", "session", "logout", "close"])("abandons the original check on %s without sending another action", async transition => {
    const pending = deferred<ComputerBrowserState>()
    const view = render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    action.mockRejectedValueOnce(Error("lost"))
    fireEvent.click(screen.getByRole("button", { name: "Nueva pestaña" }))
    await flush()
    read.mockReturnValueOnce(pending.promise)
    const check = checkButton()
    fireEvent.click(check)
    fireEvent.click(check)
    await flush()
    expect(check).toBeDisabled()
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    expect(read).toHaveBeenCalledTimes(1)
    const signal = read.mock.calls[0][2] as AbortSignal
    if (transition === "close") view.unmount()
    if (transition === "logout") act(() => {
      auth.controller.abort()
      auth.controller = new AbortController()
    })
    if (transition === "chat") view.rerender(<AgentComputerShell {...props} conversationId="other"><div /></AgentComputerShell>)
    if (transition === "session") view.rerender(<AgentComputerShell {...props} browserSessionId="other"><div /></AgentComputerShell>)
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve(created))
    await flush()
    if (transition === "logout" || transition === "close") await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    expect(screen.queryAllByRole("tab")).toHaveLength(transition === "close" ? 0 : 2)
    expect(read).toHaveBeenCalledTimes(1)
    expect(action.mock.calls.filter(call => call[2].type === "browser_tab_create")).toHaveLength(1)
    expect(navigate).not.toHaveBeenCalled()
  })
  it.each(["", browser.tabs[0].url, browser.tabs[1].url])("preserves all tabs without a navigation POST on reader handoff to %s", async navigateUrl => {
    const close = vi.fn(), show = vi.fn()
    action.mockResolvedValueOnce({ ...browser, canCreateTab: false }).mockResolvedValueOnce({ ...browser, activeTabId: "b" })
    render(<AgentComputerShell {...fromReader} onClose={close} views={{ view: "interactive", project: true, onSelect: show }} navigateUrl={navigateUrl}><div /></AgentComputerShell>)
    await flush()
    const select = navigateUrl === browser.tabs[1].url
    expect(action.mock.calls.map(call => call[2].type)).toEqual(select ? ["browser_present", "browser_tab_select"] : ["browser_present"])
    if (select) expect(action).toHaveBeenLastCalledWith("qa", "owned", { type: "browser_tab_select", tabId: "b" })
    expect(screen.getByTestId("integrated-browser-url")).toHaveValue(browser.tabs[select ? 1 : 0].url)
    expect(screen.getByRole("button", { name: "Cerrar navegador" })).toBeVisible()
    const views = within(screen.getByRole("group", { name: "views" }))
    expect(views.getByRole("button", { name: "interactive" })).toHaveAttribute("aria-pressed", "true")
    fireEvent.click(views.getByRole("button", { name: "reader" }))
    fireEvent.click(views.getByRole("button", { name: "project" }))
    expect(show.mock.calls).toEqual([["reader"], ["project"]])
    expect(close).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })
  it.each(["global", "source", "handoff"])("keeps the live page in sight in the %s browser", async mode => {
    const visit = mode === "source" ? { ...citation, navigateUrl: "" } :
      mode === "handoff" ? { ...fromReader, allowFind: false, autoNavigate: false } : { ...props, allowFind: true }
    render(<AgentComputerShell {...visit} onClose={vi.fn()}><div /></AgentComputerShell>)
    await flush()
    if (mode === "handoff") expect(screen.getByRole("button", { name: "reader" })).toBeDisabled()
    else expect(screen.queryByRole("group", { name: "views" })).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })
  it.each(["source", "reader"])("confirms the final redirect in the %s tab, including its query and fragment", async kind => {
    const final = "https://example.com/report?part=1#method"
    action.mockResolvedValueOnce(browser).mockResolvedValueOnce(created)
    navigate.mockResolvedValueOnce(final)
    read.mockResolvedValue({ ...created, tabs: [...browser.tabs, { ...freshTab, url: final }] })
    const visit = kind === "source" ? citation : { ...fromReader, navigateUrl: citation.navigateUrl }
    render(<AgentComputerShell {...visit}><div /></AgentComputerShell>)
    await flush()
    expect(navigate).toHaveBeenCalledExactlyOnceWith("qa", citation.navigateUrl, "new", "owned")
    expect(read).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("integrated-browser-url")).toHaveValue(final)
    expect(screen.queryByTestId("browser-error")).toBeNull()
  })
  it.each(["address", "tab", "query", "fragment"])("shows the real inventory and checks a changed %s without replaying the visit", async change => {
    const final = "https://example.com/report?part=1#method"
    const observed = change === "address" ? browser.tabs[1].url : change === "query"
      ? final.replace("part=1", "part=2") : change === "fragment" ? final.replace("method", "results") : final
    const inventory = { ...created, activeTabId: change === "tab" ? "b" : "new",
      tabs: [...browser.tabs, { ...freshTab, url: observed }] }
    const fromSource = change === "tab" || change === "address"
    const visit = fromSource ? citation : { ...fromReader, navigateUrl: citation.navigateUrl }
    action.mockResolvedValueOnce(browser).mockResolvedValueOnce(created)
    navigate.mockResolvedValueOnce(final)
    read.mockResolvedValue(inventory)
    render(<AgentComputerShell {...visit}><div /></AgentComputerShell>)
    await flush()
    expect(screen.getByTestId("integrated-browser-url")).toHaveValue(change === "tab" ? browser.tabs[1].url : observed)
    expect(screen.getByRole("alert")).toHaveTextContent(fromSource ? "pestaña de la fuente" : "pestaña del lector")
    expect(screen.getByRole("alert").textContent).not.toContain("example.com")
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(checkButton()).toBeEnabled()
    fireEvent.click(checkButton())
    await flush()
    expect(read).toHaveBeenCalledTimes(3)
    expect(screen.queryByTestId("browser-error")).toBeNull()
    expect(action.mock.calls.map(c => c[2].type)).toEqual(["browser_present", "browser_tab_create"])
    expect(navigate).toHaveBeenCalledExactlyOnceWith("qa", citation.navigateUrl, "new", "owned")
  })
  it.each(["confirmed", "changed", "failed", "cancelled", "untouched"])("keeps newer input separate from a delayed %s address check", async kind => {
    const pending = deferred<ComputerBrowserState>()
    const actual = citation.navigateUrl
    const observed = kind === "changed" || kind === "untouched" ? "https://example.com/different" : actual
    read.mockImplementationOnce(async () => {
      const inventory = await pending.promise
      if (kind === "failed") throw Error("private detail")
      return inventory
    })
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    const field = screen.getByTestId("integrated-browser-url")
    const form = screen.getByTestId("integrated-browser-bar")
    fireEvent.change(field, { target: { value: "https://example.com/start" } })
    fireEvent.submit(form)
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    expect(field).not.toHaveAttribute("readonly")
    const next = "https://example.com/next?q=solar"
    if (kind !== "untouched") fireEvent.change(field, { target: { value: next } })
    fireEvent.submit(form)
    if (kind === "cancelled") fireEvent.keyDown(field, { key: "Escape" })
    const inventory = { ...browser, tabs: [{ ...browser.tabs[0], url: observed }, browser.tabs[1]] }
    await act(async () => pending.resolve(inventory))
    await flush()
    const unchanged = kind === "cancelled" || kind === "untouched"
    expect(field).toHaveValue(unchanged ? observed : next)
    if (kind === "changed" || kind === "untouched") {
      expect(screen.getByRole("alert")).toHaveTextContent("No pude confirmar")
      read.mockResolvedValueOnce(inventory)
      fireEvent.click(checkButton())
      await flush()
      expect(screen.queryByRole("alert")).toBeNull()
      expect(field).toHaveValue(unchanged ? observed : next)
      expect(read).toHaveBeenCalledTimes(2)
    } else if (kind === "failed") {
      expect(screen.getByRole("alert")).toHaveTextContent("No se pudo abrir")
      expect(document.body.textContent).not.toContain("private detail")
    } else expect(screen.queryByRole("alert")).toBeNull()
    expect(navigate).toHaveBeenCalledExactlyOnceWith("qa", "https://example.com/start", "a", "owned")
  })
  it.each(["conversation", "session", "close"])("ignores the late result of a visit after %s replacement", async change => {
    const pending = deferred<ComputerBrowserState>()
    const visit = { ...props, navigateUrl: citation.navigateUrl }
    read.mockReturnValueOnce(pending.promise)
    const view = render(<AgentComputerShell {...visit}><div /></AgentComputerShell>)
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    if (change === "close") view.unmount()
    else view.rerender(<AgentComputerShell {...props}
      conversationId={change === "conversation" ? "another" : props.conversationId}
      browserSessionId={change === "session" ? "new-session" : props.browserSessionId}><div /></AgentComputerShell>)
    await flush()
    await act(async () => pending.resolve({ ...browser, tabs: [{ ...browser.tabs[0], url: "https://example.org/stale" }] }))
    await flush()
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("alert")).toBeNull()
    if (change !== "close") expect(screen.getByTestId("integrated-browser-url")).toHaveValue(browser.tabs[0].url)
  })
  it("opens a new reader target in a confirmed fresh tab once, even on parent updates", async () => {
    const url = "https://www.google.com/search?q=mapas%20solares"
    action.mockResolvedValueOnce(browser).mockResolvedValueOnce(created)
    navigate.mockResolvedValueOnce(url)
    read.mockResolvedValue({ ...created, tabs: [...browser.tabs, { ...freshTab, url }] })
    const view = render(<AgentComputerShell {...fromReader} navigateUrl={url}><div /></AgentComputerShell>)
    await flush()
    view.rerender(<AgentComputerShell {...fromReader} navigateUrl={url} views={{ view: "interactive", onSelect: vi.fn() }}><div /></AgentComputerShell>)
    await flush()
    expect(action.mock.calls.map(call => call[2].type)).toEqual(["browser_present", "browser_tab_create"])
    expect(navigate).toHaveBeenCalledExactlyOnceWith("qa", url, "new", "owned")
    expect(screen.getByTestId("integrated-browser-url")).toHaveValue(url)
    expect(screen.queryByTestId("browser-error")).toBeNull()
  })
  it.each(["full", "old", "late"])("never overwrites the active tab on %s reader tab confirmation", async kind => {
    const pending = deferred<ComputerBrowserState>()
    action.mockResolvedValueOnce({ ...browser, canCreateTab: kind !== "full" }).mockReturnValueOnce(pending.promise)
    const view = render(<AgentComputerShell {...fromReader} navigateUrl={citation.navigateUrl}><div /></AgentComputerShell>)
    await flush()
    if (kind === "late") view.unmount()
    await act(async () => pending.resolve(kind === "late" ? created : browser))
    await flush()
    const commands = ["browser_present"]
    if (kind !== "full") commands.push("browser_tab_create")
    if (kind === "late") commands.push("browser_restore")
    expect(action.mock.calls.map(call => call[2].type)).toEqual(commands)
    expect(navigate).not.toHaveBeenCalled()
    if (kind !== "late") expect(screen.getByRole("alert")).toHaveTextContent(kind === "full" ? /límite de pestañas/ : /confirmar la pestaña del lector/)
  })
  it.each(["capacity", "lost"])("retains the %s citation warning through background sizing until explicit input", async kind => {
    vi.stubGlobal("ResizeObserver", class { constructor(_callback: () => void) {} observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 600, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 600, toJSON() {} })
    const initial = { ...browser, canCreateTab: kind !== "capacity" }
    const sized = { ...initial, viewport: { width: 390, height: 600 } }
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type === "browser_tab_create") throw new Error("fixture")
      return command.type === "browser_present" ? initial : sized
    })
    read.mockResolvedValue(sized)
    render(<AgentComputerShell {...citation}><div /></AgentComputerShell>)
    await flush()
    const warning = screen.getByRole("alert").textContent
    expect(warning).toMatch(kind === "capacity" ? /límite de pestañas/ : /confirmar la pestaña/)
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(action.mock.calls.at(-1)?.[2]).toEqual({ type: "browser_resize", width: 390, height: 600 })
    expect(screen.queryByRole("alert")?.textContent).toBe(warning)
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.queryByRole("alert")?.textContent).toBe(warning)
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Recargar página" }))
    await flush()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(action.mock.calls.filter(call => call[2].type === "browser_tab_create")).toHaveLength(kind === "capacity" ? 0 : 1)
    expect(navigate).not.toHaveBeenCalled()
  })
  it("opens a citation in one confirmed new tab and gives keyboard focus to return", async () => {
    action.mockResolvedValueOnce(browser).mockResolvedValueOnce(created)
    read.mockResolvedValue({ ...created, tabs: [...browser.tabs, { ...freshTab, url: citation.navigateUrl }] })
    const close = vi.fn()
    const view = render(<AgentComputerShell {...citation} onClose={close}><div /></AgentComputerShell>)
    await flush()
    view.rerender(<AgentComputerShell {...citation} onClose={close}><div /></AgentComputerShell>)
    await flush()
    expect(action.mock.calls.map(call => call[2].type)).toEqual(["browser_present", "browser_tab_create"])
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith("qa", citation.navigateUrl, "new", "owned")
    const back = screen.getByRole("button", { name: "Volver a Fuentes" })
    expect(back).toHaveFocus()
    fireEvent.keyDown(back, { key: "Escape" })
    expect(close).toHaveBeenCalledTimes(1)
  })
  it.each([0, 1])("reuses a matching tab %i without replaying navigation even at capacity", async index => {
    const chosen = browser.tabs[index]
    action.mockResolvedValueOnce({ ...browser, canCreateTab: false }).mockResolvedValueOnce({ ...browser, activeTabId: chosen.id })
    render(<AgentComputerShell {...citation} navigateUrl={chosen.url}><div /></AgentComputerShell>)
    await flush()
    expect(action).toHaveBeenCalledTimes(index + 1)
    if (index) expect(action).toHaveBeenLastCalledWith("qa", "owned", { type: "browser_tab_select", tabId: chosen.id })
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.queryByRole("alert")).toBeNull()
  })
  it.each(["capacity", "lost", "old", "occupied"])("does not navigate an unconfirmed citation tab or retry on %s", async kind => {
    action.mockResolvedValueOnce({ ...browser, canCreateTab: kind !== "capacity" })
    if (kind === "lost") action.mockRejectedValueOnce(new Error("fixture"))
    if (kind === "occupied") action.mockResolvedValueOnce({ ...created, tabs: [...browser.tabs, { ...freshTab, url: browser.tabs[1].url }] })
    const view = render(<AgentComputerShell {...citation}><div /></AgentComputerShell>)
    await flush()
    view.rerender(<AgentComputerShell {...citation}><div /></AgentComputerShell>)
    await flush()
    expect(action).toHaveBeenCalledTimes(kind === "capacity" ? 1 : 2)
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.getByRole("alert")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
  })
  it.each(["close", "session", "handoff"])("ignores the late tab response on %s before navigating", async reason => {
    const pending = deferred<ComputerBrowserState>()
    action.mockResolvedValueOnce(browser).mockReturnValueOnce(pending.promise)
    const view = render(<AgentComputerShell {...citation}><div /></AgentComputerShell>)
    await flush()
    expect(action.mock.calls.at(-1)?.[2].type).toBe("browser_tab_create")
    if (reason === "close") view.unmount()
    if (reason === "session") view.rerender(<AgentComputerShell {...citation} browserSessionId="replacement"><div /></AgentComputerShell>)
    if (reason === "handoff") {
      view.rerender(<AgentComputerShell {...citation} allowFind={false}><div /></AgentComputerShell>)
      view.rerender(<AgentComputerShell {...citation}><div /></AgentComputerShell>)
    }
    await act(async () => pending.resolve(created))
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(action.mock.calls.filter(call => call[2].type === "browser_tab_create")).toHaveLength(1)
  })
  it("retires a state check when the next poll announces a full browser", async () => {
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    action.mockRejectedValueOnce(new Error("capacity changed"))
    fireEvent.click(screen.getByRole("button", { name: "Nueva pestaña" }))
    await flush()
    expect(screen.getByRole("button", { name: "Comprobar estado" })).toBeEnabled()
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    read.mockResolvedValue({ ...browser, canCreateTab: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.queryByRole("button", { name: "Comprobar estado" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    const button = screen.getByRole("button", { name: "Nueva pestaña" })
    expect(button).toBeDisabled()
    fireEvent.click(button)
    await flush()
    expect(action.mock.calls.map(call => call[2].type)).toEqual(["browser_present", "browser_tab_create"])
    read.mockResolvedValue({ ...browser, canCreateTab: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(button).toBeEnabled()
  })
  it.each(["idle", "disconnect"])("recovers a %s viewport explicitly and reapplies the same panel size", async (failure) => {
    vi.stubGlobal("ResizeObserver", class { constructor(_callback: () => void) {} observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 600, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 600, toJSON() {} })
    const sized = { ...browser, viewport: { width: 390, height: 600 } }
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_resize" ? sized : browser)
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(action.mock.calls.map(call => call[2].type)).toEqual(["browser_present", "browser_resize"])
    if (failure === "idle") read.mockResolvedValue({ ...browser, presentation: "desktop" })
    else read.mockRejectedValue(Error("Bearer SECRET"))
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.getByRole("alert")).toBeVisible()
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeEnabled()
    expect(action).toHaveBeenCalledTimes(2)
    read.mockResolvedValue(sized)
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(action.mock.calls.slice(2).map(call => call[2].type)).toEqual(["browser_restore", "browser_present", "browser_resize"])
    expect(action.mock.calls.at(-1)?.[2]).toEqual({ type: "browser_resize", width: 390, height: 600 })
    expect(screen.queryByRole("alert")).toBeNull()
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it.each([["Archivos", "files"], ["Terminal", "terminal"], ["Escritorio", "desktop"]] as const)("opens %s from the toolbar only after restoring the same desktop", async (label, app) => {
    const restored = deferred<ComputerBrowserState>()
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_restore" ? restored.promise : browser)
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    expect(screen.queryByRole("navigation")).toBeNull()
    expect(screen.getByTestId("agent-computer-shell")).toHaveClass("sira-browser-window")
    await openDesktopApp(label)
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_restore"])
    expect(focus).not.toHaveBeenCalled()
    expect(screen.getByRole("button", { name: "dock." + app })).toHaveAttribute("aria-pressed", "true")
    await act(async () => restored.resolve({ ...browser, presentation: "desktop" }))
    await flush()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(JSON.parse(focus.mock.calls[0][1].body)).toEqual({ focus: app, conversationId: "qa" })
    expect(action.mock.calls.filter((call) => call[2].type === "browser_restore")).toHaveLength(1)
  })
  it("keeps rapid desktop app changes behind the pending browser restoration and focuses only the last choice", async () => {
    const restored = deferred<ComputerBrowserState>()
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_restore" ? restored.promise : browser)
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await openDesktopApp("Archivos")
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_restore"])
    fireEvent.click(screen.getByRole("button", { name: "dock.terminal" }))
    await flush()
    expect(focus).not.toHaveBeenCalled()
    await act(async () => restored.resolve({ ...browser, presentation: "desktop" }))
    await flush()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(JSON.parse(focus.mock.calls[0][1].body)).toEqual({ focus: "terminal", conversationId: "qa" })
    expect(action.mock.calls.filter((call) => call[2].type === "browser_restore")).toHaveLength(1)
  })
  it.each(["close", "conversation", "session"])("cancels desktop focus on %s while restoration is pending", async (change) => {
    const restored = deferred<ComputerBrowserState>()
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_restore" ? restored.promise : browser)
    const view = render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await openDesktopApp("Archivos")
    if (change === "close") view.unmount()
    else view.rerender(<AgentComputerShell {...props} conversationId={change === "conversation" ? "other" : "qa"} browserSessionId={change === "session" ? "other" : "owned"}><div /></AgentComputerShell>)
    await act(async () => restored.resolve({ ...browser, presentation: "desktop" }))
    await flush()
    expect(focus).not.toHaveBeenCalled()
  })
  it("keeps a failed desktop restoration visible and does not focus another app", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    action.mockImplementation(async (_chat, _session, command) => { if (command.type === "browser_restore") throw Error("Bearer SECRET"); return browser })
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await openDesktopApp("Archivos")
    expect(focus).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain("dock.unavailable")
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it("draws bounded normalized strokes locally, returns pointer input to the live page and clears from the toolbar", async () => {
    const pointer = vi.fn()
    const escapedParent = vi.fn()
    window.addEventListener("keydown", escapedParent)
    render(<AgentComputerShell {...props} liveStatus="live"><button onPointerDown={pointer}>Página remota</button></AgentComputerShell>)
    await flush()
    const surface = annotationSurface()
    expect(surface).toHaveClass("pointer-events-none")
    fireEvent.pointerDown(screen.getByRole("button", { name: "Página remota" }), { button: 0 })
    expect(pointer).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole("button", { name: "Anotar página" }))
    expect(surface).not.toHaveClass("pointer-events-none")
    expect(surface).toHaveFocus()
    drawStroke(surface)
    expect(surface.querySelector("polyline")).toHaveAttribute("points", "10,10 50,50")
    expect((surface as unknown as SVGSVGElement).releasePointerCapture).toHaveBeenCalledWith(1)
    fireEvent.keyDown(surface, { key: "Escape" })
    expect(surface).toHaveClass("pointer-events-none")
    expect(screen.getByRole("button", { name: "Interactuar con la página" })).toHaveAttribute("aria-pressed", "true")
    expect(escapedParent).not.toHaveBeenCalled()
    window.removeEventListener("keydown", escapedParent)
    fireEvent.pointerDown(screen.getByRole("button", { name: "Página remota" }), { button: 0 })
    expect(pointer).toHaveBeenCalledTimes(2)
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present"])
    expect(navigate).not.toHaveBeenCalled()
    await openBrowserMenu()
    fireEvent.click(screen.getByRole("menuitem", { name: "Borrar anotaciones" }))
    expect(surface.querySelectorAll("polyline")).toHaveLength(0)
  })
  it("caps stroke count and points while clipping them to the actual viewport", async () => {
    render(<AgentComputerShell {...props} liveStatus="live"><div /></AgentComputerShell>)
    await flush()
    const surface = annotationSurface()
    fireEvent.click(screen.getByRole("button", { name: "Anotar página" }))
    fireEvent.pointerDown(surface, { clientX: -10, clientY: 0, button: 0, pointerId: 1 })
    for (let n = 0; n < 300; n++) fireEvent.pointerMove(surface, { clientX: 1000, clientY: 800, pointerId: 1 })
    fireEvent.pointerUp(surface, { pointerId: 1 })
    const points = surface.querySelector("polyline")!.getAttribute("points")!.split(" ")
    expect(points).toHaveLength(256)
    expect(points[0]).toBe("0,0")
    expect(points.at(-1)).toBe("100,100")
    for (let n = 0; n < 70; n++) drawStroke(surface)
    expect(surface.querySelectorAll("polyline")).toHaveLength(64)
    expect(action).toHaveBeenCalledOnce()
  })
  it.each(["navigate", "tab", "reload", "remote", "session", "conversation", "desktop", "close"])("discards page annotations on %s without persisting or exporting them", async (change) => {
    const view = render(<AgentComputerShell {...props} liveStatus="live" onClose={() => view.unmount()}><div /></AgentComputerShell>)
    await flush()
    const surface = annotationSurface()
    fireEvent.click(screen.getByRole("button", { name: "Anotar página" }))
    drawStroke(surface)
    expect(surface.querySelectorAll("polyline")).toHaveLength(1)
    if (change === "navigate") {
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.com/next" } })
      fireEvent.submit(screen.getByTestId("integrated-browser-bar"))
    } else if (change === "tab") fireEvent.click(screen.getByRole("tab", { name: "B" }))
    else if (change === "reload") fireEvent.click(screen.getByRole("button", { name: "Recargar página" }))
    else if (change === "remote") {
      read.mockResolvedValue({ ...browser, tabs: [{ ...browser.tabs[0], url: "https://example.com/remote" }] })
      await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    } else if (change === "session" || change === "conversation") view.rerender(<AgentComputerShell {...props} liveStatus="live" browserSessionId={change === "session" ? "other" : "owned"} conversationId={change === "conversation" ? "other" : "qa"}><div /></AgentComputerShell>)
    else if (change === "desktop") await openDesktopApp("Archivos")
    else fireEvent.click(screen.getByRole("button", { name: "Cerrar navegador" }))
    await flush()
    expect(document.querySelectorAll('[data-testid="browser-annotations"] polyline')).toHaveLength(0)
    if (screen.queryByRole("button", { name: "Interactuar con la página" })) expect(screen.getByRole("button", { name: "Interactuar con la página" })).toHaveAttribute("aria-pressed", "true")
  })
  it("offers annotations only for a ready nonempty browser page", async () => {
    action.mockResolvedValue({ ...browser, tabs: [{ ...browser.tabs[0], url: "about:blank" }] })
    const view = render(<AgentComputerShell {...props} liveStatus="live"><div /></AgentComputerShell>)
    await flush()
    expect(screen.getByRole("button", { name: "Anotar página" })).toBeDisabled()
    expect(screen.queryByTestId("browser-annotations")).toBeNull()
    action.mockResolvedValue(browser)
    view.rerender(<AgentComputerShell {...props} browserSessionId="next" liveStatus="starting"><div /></AgentComputerShell>)
    await flush()
    expect(screen.getByRole("button", { name: "Anotar página" })).toBeDisabled()
    view.rerender(<AgentComputerShell {...props} browserSessionId="next" liveStatus="live"><div /></AgentComputerShell>)
    await flush()
    expect(screen.getByRole("button", { name: "Anotar página" })).toBeEnabled()
  })
  it("does not reconnect when parent callbacks change and does not poll a hidden document", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    const view = render(<AgentComputerShell {...props} onClose={() => {}}><div /></AgentComputerShell>)
    await flush()
    view.rerender(<AgentComputerShell {...props} onClose={() => {}}><div /></AgentComputerShell>)
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(action).toHaveBeenCalledTimes(1)
    expect(action.mock.calls[0][2]).toEqual({ type: "browser_present" })
    expect(read).not.toHaveBeenCalled()
  })
  it("ignores and aborts stale inventory when a confirmed tab action starts", async () => {
    const pending = deferred<ComputerBrowserState>()
    read.mockReturnValueOnce(pending.promise)
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_tab_select" ? { ...browser, activeTabId: "b" } : browser)
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    const signal = read.mock.calls[0][2] as AbortSignal
    fireEvent.click(screen.getByRole("tab", { name: "B" }))
    await flush()
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve(browser))
    expect(screen.getByRole("textbox")).toHaveValue("https://example.com/b")
  })
  it("clears only the recovered polling error", async () => {
    read.mockRejectedValueOnce(Error("Bearer SECRET"))
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo actualizar")
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.queryByRole("alert")).toBeNull()
    action.mockRejectedValueOnce(Error("Bearer SECRET"))
    fireEvent.click(screen.getByRole("button", { name: "Recargar página" }))
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(screen.getByRole("alert")).toHaveTextContent("No pude confirmar la acción")
    expect(checkButton()).toBeEnabled()
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it("restores after a pending presentation and reports restoration failure safely", async () => {
    const pending = deferred<ComputerBrowserState>()
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    action.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(Error("Bearer SECRET"))
    const view = render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    view.unmount()
    expect(action).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve(browser))
    await flush()
    expect(action.mock.calls[1][2]).toEqual({ type: "browser_restore" })
    expect(notify).toHaveBeenCalledWith("No se pudo restaurar el escritorio. Abre el navegador e inténtalo de nuevo.")
    expect(warning).toHaveBeenCalledWith("[AgentComputerShell] browser_restore_failed")
  })
  it("repairs a failed cleanup only on explicit retry and keeps restore then present serialized", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const restored = deferred<ComputerBrowserState>()
    const presented = deferred<ComputerBrowserState>()
    let pendingViewport = false
    let restoreCount = 0
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type === "browser_restore") {
        if (++restoreCount === 1) { pendingViewport = true; throw Error("Bearer SECRET") }
        const state = await restored.promise
        pendingViewport = false
        return state
      }
      if (pendingViewport) throw Error("viewport pending")
      return restoreCount > 1 ? presented.promise : browser
    })
    const first = render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    first.unmount()
    await flush()
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo conectar")
    const beforeRetry = action.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(action).toHaveBeenCalledTimes(beforeRetry)
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    expect(action.mock.calls.at(-1)?.[2]).toEqual({ type: "browser_restore" })
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull()
    expect(screen.getByRole("button", { name: "Nueva pestaña" })).toBeDisabled()
    await act(async () => restored.resolve({ ...browser, presentation: "desktop" }))
    await flush()
    expect(action.mock.calls.slice(beforeRetry).map((call) => call[2].type)).toEqual(["browser_restore", "browser_present"])
    expect(screen.getByRole("button", { name: "Nueva pestaña" })).toBeDisabled()
    await act(async () => presented.resolve(browser))
    await flush()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("button", { name: "Nueva pestaña" })).toBeEnabled()
    expect(navigate).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it("keeps a failed explicit presentation recovery visible without presenting or retrying again", async () => {
    action.mockRejectedValue(Error("Bearer SECRET"))
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_restore"])
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo completar")
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeEnabled()
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(action).toHaveBeenCalledTimes(2)
    expect(navigate).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it.each(["close", "files"])("does not present after %s cancels an explicit recovery while restore is pending", async (leave) => {
    const restored = deferred<ComputerBrowserState>()
    let restoreCount = 0
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type === "browser_restore" && ++restoreCount === 1) return restored.promise
      return { ...browser, presentation: "desktop" }
    }).mockRejectedValueOnce(Error("viewport pending"))
    const view = render(<AgentComputerShell {...props} onClose={() => view.unmount()}><div /></AgentComputerShell>)
    await flush()
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_restore"])
    if (leave === "close") fireEvent.click(screen.getByRole("button", { name: "Cerrar navegador" }))
    else {
      await openDesktopApp("Archivos")
      expect(focus).not.toHaveBeenCalled()
      expect(screen.getByRole("button", { name: "dock.files" })).toHaveAttribute("aria-pressed", "true")
    }
    await act(async () => restored.resolve({ ...browser, presentation: "desktop" }))
    await flush()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_restore", "browser_restore"])
    expect(navigate).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    expect(screen.queryByRole("alert")).toBeNull()
  })
  it("presents home without inventing a chat and navigates only its acquired session", async () => {
    render(<AgentComputerShell {...props} conversationId="" navigateUrl="https://example.com/final"><div /></AgentComputerShell>)
    await flush()
    expect(action.mock.calls[0].slice(0, 3)).toEqual(["", "owned", { type: "browser_present" }])
    expect(navigate).toHaveBeenCalledWith("", "https://example.com/final", "a", "owned")
    expect(navigate).toHaveBeenCalledTimes(1)
  })
  it("waits for presentation before requested navigation and never replays an agent-owned URL", async () => {
    const pending = deferred<ComputerBrowserState>()
    action.mockReturnValueOnce(pending.promise)
    const attempted = vi.fn()
    const view = render(<AgentComputerShell {...props} navigateUrl="https://example.com/final" onAutoNavigationAttempt={attempted}><div /></AgentComputerShell>)
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    await act(async () => pending.resolve(browser))
    await flush()
    expect(attempted).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledTimes(1)
    view.rerender(<AgentComputerShell {...props} navigateUrl="https://example.com/agent" autoNavigate={false}><div /></AgentComputerShell>)
    await flush()
    expect(navigate).toHaveBeenCalledTimes(1)
  })
  it.each(["success", "failure"])("queues an entered URL behind resize and preserves the draft through navigation %s", async (outcome) => {
    vi.stubGlobal("ResizeObserver", class { constructor(_callback: () => void) {} observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 600, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 600, toJSON() {} })
    const resized = deferred<ComputerBrowserState>()
    const navigated = deferred<string>()
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_resize" ? resized.promise : browser)
    navigate.mockImplementation(async () => {
      const result = await navigated.promise
      if (outcome === "failure") throw Error("Bearer SECRET")
      return result
    })
    read.mockResolvedValue({ ...browser, tabs: [{ ...browser.tabs[0], url: "https://example.com/next" }], viewport: { width: 390, height: 600 } })
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.com/next" } })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(action.mock.calls.at(-1)?.[2]).toEqual({ type: "browser_resize", width: 390, height: 600 })
    fireEvent.submit(screen.getByTestId("integrated-browser-bar"))
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.getByRole("textbox")).toHaveValue("https://example.com/next")
    await act(async () => resized.resolve({ ...browser, viewport: { width: 390, height: 600 } }))
    await flush()
    expect(navigate).toHaveBeenCalledExactlyOnceWith("qa", "https://example.com/next", "a", "owned")
    expect(screen.getByRole("textbox")).toHaveValue("https://example.com/next")
    expect(screen.getByRole("button", { name: "Nueva pestaña" })).toBeDisabled()
    await act(async () => navigated.resolve("https://example.com/next"))
    await flush()
    expect(screen.getByRole("textbox")).toHaveValue("https://example.com/next")
    expect(screen.getByRole("button", { name: "Nueva pestaña" })).toBeEnabled()
    expect(action.mock.calls.filter((call) => call[2].type === "browser_resize")).toHaveLength(1)
    if (outcome === "failure") expect(screen.getByRole("alert")).toHaveTextContent("No se pudo abrir")
    else expect(screen.queryByRole("alert")).toBeNull()
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it("preserves the resize remedy when a queued tab action is refused after an unconfirmed resize", async () => {
    vi.stubGlobal("ResizeObserver", class { constructor(_callback: () => void) {} observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 600, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 600, toJSON() {} })
    const resized = deferred<ComputerBrowserState>()
    let sizes = 0
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type === "browser_resize") return ++sizes === 1 ? resized.promise : { ...browser, viewport: { width: 390, height: 600 } }
      if (command.type === "browser_tab_select") throw Error("viewport pending")
      return browser
    })
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    fireEvent.click(screen.getByRole("tab", { name: "B" }))
    await flush()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_resize"])
    await act(async () => resized.resolve(browser))
    await flush()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_resize", "browser_tab_select"])
    expect(screen.getByRole("alert")).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    expect(action.mock.calls.at(-1)?.[2]).toEqual({ type: "browser_resize", width: 390, height: 600 })
    expect(action.mock.calls.filter((call) => call[2].type === "browser_tab_select")).toHaveLength(1)
    expect(screen.queryByRole("alert")).toBeNull()
  })
  it.each(["close", "files"])("cancels a queued URL on %s while resize is pending and restores in order", async (leave) => {
    vi.stubGlobal("ResizeObserver", class { constructor(_callback: () => void) {} observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 600, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 600, toJSON() {} })
    const resized = deferred<ComputerBrowserState>()
    action.mockImplementation(async (_chat, _session, command) => command.type === "browser_resize" ? resized.promise : browser)
    const view = render(<AgentComputerShell {...props} onClose={() => view.unmount()}><div /></AgentComputerShell>)
    await flush()
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.com/next" } })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(screen.getByRole("textbox")).not.toHaveAttribute("readonly")
    fireEvent.submit(screen.getByTestId("integrated-browser-bar"))
    await flush()
    expect(screen.getByRole("button", { name: "Nueva pestaña" })).toBeDisabled()
    if (leave === "close") fireEvent.click(screen.getByRole("button", { name: "Cerrar navegador" }))
    else await openDesktopApp("Archivos")
    await flush()
    expect(navigate).not.toHaveBeenCalled()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_resize"])
    await act(async () => resized.resolve({ ...browser, viewport: { width: 390, height: 600 } }))
    await flush()
    expect(action.mock.calls.map((call) => call[2].type)).toEqual(["browser_present", "browser_resize", "browser_restore"])
    expect(navigate).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    if (leave === "files") expect(JSON.parse(focus.mock.calls[0][1].body)).toMatchObject({ focus: "files", conversationId: "qa" })
  })

  it("requires an explicit retry after resize failure and coalesces new dimensions", async () => {
    let resize!: () => void
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resize = callback } observe() {} disconnect() {} })
    let width = 390
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width, height: 600, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 600, toJSON() {} }))
    let failed = false
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type === "browser_resize") {
        if (!failed) { failed = true; throw Error("503 internal") }
        return { ...browser, viewport: { width: command.width, height: command.height } }
      }
      return browser
    })
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(screen.getByRole("alert")).toBeVisible()
    await act(async () => { await vi.advanceTimersByTimeAsync(12000) })
    expect(action.mock.calls.filter((call) => call[2].type === "browser_resize")).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    expect(screen.queryByRole("alert")).toBeNull()
    width = 450; act(() => resize()); width = 500; act(() => resize())
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(action.mock.calls.filter((call) => call[2].type === "browser_resize").map((call) => call[2].width)).toEqual([390, 390, 500])
  })

  it.each(["reload", "navigate"])("retains pending resize repair after %s fails until explicit retry succeeds", async (attempt) => {
    vi.stubGlobal("ResizeObserver", class { constructor(_callback: () => void) {} observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 600, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 600, toJSON() {} })
    let resizeCalls = 0
    let pendingViewport = false
    action.mockImplementation(async (_chat, _session, command) => {
      if (command.type === "browser_resize") {
        if (++resizeCalls === 1) { pendingViewport = true; throw Error("viewport pending") }
        pendingViewport = false
        return { ...browser, viewport: { width: command.width, height: command.height } }
      }
      if (pendingViewport && command.type !== "browser_restore") throw Error("viewport pending")
      return browser
    })
    navigate.mockRejectedValue(Error("viewport pending"))
    render(<AgentComputerShell {...props}><div /></AgentComputerShell>)
    await flush()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(screen.getByRole("alert")).toBeVisible()
    if (attempt === "reload") fireEvent.click(screen.getByRole("button", { name: "Recargar página" }))
    else {
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.com/next" } })
      fireEvent.submit(screen.getByTestId("integrated-browser-bar"))
    }
    await flush()
    expect(resizeCalls).toBe(1)
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    await flush()
    expect(action.mock.calls.at(-1)?.[2]).toEqual({ type: "browser_resize", width: 390, height: 600 })
    expect(resizeCalls).toBe(2)
    expect(screen.queryByRole("alert")).toBeNull()
  })
})
