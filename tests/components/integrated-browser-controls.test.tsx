import { act, cleanup, fireEvent, render as mount, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import es from "@/messages/es.json"
import en from "@/messages/en.json"
import { afterEach, describe, expect, it, vi } from "vitest"
import { IntegratedBrowserBar, type IntegratedBrowserControls } from "@/components/chat/integrated-browser-bar"
import type { ComputerBrowserState } from "@/lib/computer-navigate-client"
const state: ComputerBrowserState = { tabs: [{ id: "a", title: "A", url: "https://example.com/a" }, { id: "b", title: "B", url: "https://example.com/b" }], activeTabId: "a", canGoBack: false, canGoForward: false, presentation: "embedded", viewport: { width: 800, height: 600 } }
const props = (): IntegratedBrowserControls => ({ state, busy: false, error: null, onAction: vi.fn(async () => {}), onNavigate: vi.fn(async () => "https://example.com/final") })
const render = (element: React.ReactElement, locale = "es") => mount(element, {
  wrapper: ({ children }) => <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : es} timeZone="UTC">
    {children}
  </NextIntlClientProvider>,
})
afterEach(cleanup)
describe("confirmed browser chrome", () => {
  it.each(["es", "en"])("offers a read-only check instead of a second command in %s", locale => {
    const text = (locale === "en" ? en : es).reader
    const control = props()
    const check = vi.fn()
    const view = (checking: boolean) => <IntegratedBrowserBar browserControls={{
      ...control, error: text.checkAction, onCheck: check, checking,
    }} />
    const panel = render(view(false), locale)
    const button = screen.getByRole("button", { name: text.checkBrowser })
    expect(screen.getByRole("alert")).toHaveTextContent(text.checkAction)
    fireEvent.click(button)
    panel.rerender(view(true))
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(check).toHaveBeenCalledTimes(1)
    expect(control.onAction).not.toHaveBeenCalled()
    expect(control.onNavigate).not.toHaveBeenCalled()
  })
  it.each(["es", "en"])("announces a full browser in %s and restores creation only after confirmation", locale => {
    const control = props()
    const text = (locale === "en" ? en : es).reader
    const toolbar = (canCreateTab: boolean) => (
      <IntegratedBrowserBar browserControls={{ ...control, state: { ...state, canCreateTab } }} />
    )
    const view = render(toolbar(false), locale)
    const button = screen.getByRole("button", { name: text.interactiveNewTab })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(text.interactiveTabLimit)
    expect(button).toHaveAttribute("title", text.interactiveTabLimit)
    fireEvent.keyDown(button, { key: "Enter" })
    fireEvent.click(button)
    expect(control.onAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Cerrar pestaña B" }))
    expect(control.onAction).toHaveBeenLastCalledWith({ type: "browser_tab_close", tabId: "b" })
    expect(button).toBeDisabled()
    view.rerender(toolbar(true))
    expect(button).toBeEnabled()
    expect(button).not.toHaveAttribute("aria-describedby")
    fireEvent.click(button)
    expect(control.onAction).toHaveBeenLastCalledWith({ type: "browser_tab_create" })
  })
  it("keeps a draft during state polling and follows confirmed history after submitting", async () => {
    const control = props()
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    const input = screen.getByRole("textbox", { name: "Dirección del navegador" })
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: "https://example.com/draft" } })
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state } }} />)
    expect(input).toHaveValue("https://example.com/draft")
    fireEvent.submit(screen.getByTestId("integrated-browser-bar"))
    await waitFor(() => expect(input).toHaveValue("https://example.com/final"))
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, tabs: [{ ...state.tabs[0], url: "https://example.com/previous" }] } }} />)
    expect(input).toHaveValue("https://example.com/previous")
  })
  it.each(["close other", "select current", "declined switch", "declined new"])(
    "preserves the active tab's unsent address on %s", async action => {
      const control = props()
      control.onAction = vi.fn(async () => action.startsWith("declined") ? null : state)
      const panel = (busy: boolean, current = state) =>
        <IntegratedBrowserBar browserControls={{ ...control, busy, state: current }} />
      const view = render(panel(false))
      const field = screen.getByTestId("integrated-browser-url")
      const draft = "https://example.org/work-in-progress"
      fireEvent.change(field, { target: { value: draft } })
      const button = action === "close other" ? screen.getByRole("button", { name: "Cerrar pestaña B" })
        : action === "select current" ? screen.getByRole("tab", { name: "A" })
        : action === "declined switch" ? screen.getByRole("tab", { name: "B" })
        : screen.getByRole("button", { name: es.reader.interactiveNewTab })
      await act(async () => { fireEvent.click(button) })
      view.rerender(panel(true))
      expect(field).toHaveValue(draft)
      view.rerender(panel(false, action === "close other" ? { ...state, tabs: [state.tabs[0]] } : state))
      expect(field).toHaveValue(draft)
      expect(control.onAction).toHaveBeenCalledOnce()
      expect(control.onNavigate).not.toHaveBeenCalled()
      fireEvent.keyDown(field, { key: "Escape" })
      expect(field).toHaveValue(state.tabs[0].url)
    })

  it("discards an unsent address when a different tab is confirmed, even on return", () => {
    const control = props()
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    const field = screen.getByTestId("integrated-browser-url")
    fireEvent.change(field, { target: { value: "https://example.org/private" } })
    fireEvent.click(screen.getByRole("tab", { name: "B" }))
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b" } }} />)
    expect(field).toHaveValue(state.tabs[1].url)
    view.rerender(<IntegratedBrowserBar browserControls={control} />)
    expect(field).toHaveValue(state.tabs[0].url)
    expect(control.onNavigate).not.toHaveBeenCalled()
  })

  it("moves keyboard focus only after the selected tab is confirmed", async () => {
    const control = props()
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    screen.getByRole("tab", { name: "A" }).focus()
    fireEvent.keyDown(screen.getByRole("tab", { name: "A" }), { key: "ArrowRight" })
    expect(control.onAction).toHaveBeenCalledWith({ type: "browser_tab_select", tabId: "b" })
    expect(screen.getByRole("tab", { name: "B" })).not.toHaveFocus()
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b" }, busy: true }} />)
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b" }, busy: false }} />)
    expect(screen.getByRole("tab", { name: "B" })).toHaveFocus()
  })
  it.each(["blank", "keyboard"])("keeps the chat selection when a %s tab confirms late", async kind => {
    const control = props()
    const next = kind === "blank"
      ? { ...state, activeTabId: "new", tabs: [...state.tabs, { id: "new", title: "Nueva", url: "about:blank" }] }
      : { ...state, activeTabId: "b" }
    const panel = (snapshot: ComputerBrowserState, busy = false) => <>
      <textarea aria-label="Chat" defaultValue="Segundo borrador" />
      <IntegratedBrowserBar browserControls={{ ...control, state: snapshot, busy }} />
    </>
    const view = render(panel(state))
    if (kind === "blank") fireEvent.click(screen.getByRole("button", { name: "Nueva pestaña" }))
    else fireEvent.keyDown(screen.getByRole("tab", { name: "A" }), { key: "ArrowRight" })
    expect(control.onAction).toHaveBeenCalledTimes(1)
    view.rerender(panel(state, true))
    const composer = screen.getByRole("textbox", { name: "Chat" }) as HTMLTextAreaElement
    composer.focus()
    composer.setSelectionRange(0, 7, "backward")
    view.rerender(panel(next, true))
    view.rerender(panel(next))
    expect(composer).toHaveFocus()
    expect([composer.selectionStart, composer.selectionEnd, composer.selectionDirection]).toEqual([0, 7, "backward"])
    composer.blur()
    view.rerender(panel({ ...next }))
    expect(document.body).toHaveFocus()
  })
  it.each(["null", "rejection"])("clears keyboard focus after an unconfirmed action returns %s", async outcome => {
    const control = props()
    control.onAction = vi.fn(async () => {
      if (outcome === "rejection") throw new Error("synthetic")
      return null
    })
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    const button = screen.getByRole("tab", { name: "A" })
    button.focus()
    await act(async () => { fireEvent.keyDown(button, { key: "End" }) })
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b" } }} />)
    expect(button).toHaveFocus()
  })
  it("Escape cancels the address edit only after composition ends", () => {
    const control = props()
    render(<IntegratedBrowserBar browserControls={control} />)
    const input = screen.getByRole("textbox")
    act(() => input.focus())
    fireEvent.change(input, { target: { value: "prueba local" } })
    fireEvent.keyDown(input, { key: "Escape", isComposing: true })
    expect(input).toHaveValue("prueba local")
    expect(input).toHaveFocus()
    fireEvent.keyDown(input, { key: "Escape" })
    expect(input).toHaveValue(state.tabs[0].url)
    expect(control.onNavigate).not.toHaveBeenCalled()
  })
  it("uses real tab and history operations and focuses a confirmed blank tab", () => {
    const control = props()
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    expect(screen.getByRole("button", { name: "Atrás" })).toBeDisabled()
    fireEvent.click(screen.getByRole("button", { name: "Nueva pestaña" }))
    expect(control.onAction).toHaveBeenCalledWith({ type: "browser_tab_create" })
    fireEvent.click(screen.getByRole("button", { name: "Cerrar pestaña B" }))
    expect(control.onAction).toHaveBeenCalledWith({ type: "browser_tab_close", tabId: "b" })
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "blank", tabs: [{ id: "blank", title: "Nueva pestaña", url: "about:blank" }] } }} />)
    expect(screen.getByRole("textbox")).toHaveValue("")
    expect(screen.getByRole("textbox")).toHaveFocus()
  })
  it.each(["edit", "escape", "tab"])("discards a late address acknowledgement after %s", async action => {
    let finish!: (url: string) => void
    const control = props()
    control.onNavigate = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    const field = screen.getByRole("textbox")
    const form = screen.getByTestId("integrated-browser-bar")
    fireEvent.change(field, { target: { value: "https://example.com/start" } })
    fireEvent.submit(form)
    fireEvent.submit(form)
    if (action === "tab") view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b" } }} />)
    else if (action === "escape") fireEvent.keyDown(field, { key: "Escape" })
    else fireEvent.change(field, { target: { value: "next draft" } })
    await act(async () => finish("https://example.com/old"))
    expect(field).toHaveValue(action === "tab" ? state.tabs[1].url : action === "escape" ? state.tabs[0].url : "next draft")
    expect(control.onNavigate).toHaveBeenCalledExactlyOnceWith("https://example.com/start")
    expect(control.onAction).not.toHaveBeenCalled()
  })
  it("reports a failed navigation without claiming the requested URL loaded", async () => {
    const control = props()
    control.onNavigate = vi.fn(async () => { throw Error("Bearer SECRET") })
    render(<IntegratedBrowserBar browserControls={control} />)
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.com/fail" } })
    fireEvent.submit(screen.getByTestId("integrated-browser-bar"))
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo abrir")
    expect(screen.getByRole("tab", { name: "A" })).toHaveAttribute("aria-selected", "true")
    expect(document.body.textContent).not.toContain("SECRET")
  })
  it("offers an explicit retry for presentation failures", async () => {
    const control = { ...props(), state: null, error: "No se pudo conectar" }
    render(<IntegratedBrowserBar browserControls={control} />)
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    expect(control.onAction).toHaveBeenCalledWith({ type: "browser_present" })
    await act(async () => {})
  })
  it("opens only the confirmed page externally and never sends the draft or website icons to a third party", async () => {
    const control = props()
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    expect(screen.getByRole("link", { name: "Abrir en otra pestaña" })).toHaveAttribute("href", "https://example.com/a")
    expect(screen.getByRole("link")).toHaveAttribute("rel", "noopener noreferrer")
    fireEvent.focus(screen.getByRole("textbox"))
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://another.example/draft" } })
    expect(screen.queryByRole("link", { name: "Abrir en otra pestaña" })).toBeNull()
    expect(control.onNavigate).not.toHaveBeenCalled()
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b", tabs: [{ ...state.tabs[1], url: "https://www.google.com/search?q=test" }] } }} />)
    expect(document.querySelector("img")).toHaveAttribute("src", "/conexiones-logos/google.svg")
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, state: { ...state, activeTabId: "b", tabs: [{ ...state.tabs[1], url: "https://www.google.com.attacker.example/" }] } }} />)
    expect(document.querySelector("img")).toBeNull()
    await act(async () => {})
  })
  it("keeps desktop tools reachable by keyboard in the menu and dispatches real actions", async () => {
    const control = { ...props(), onOpenDesktopApp: vi.fn(), hasAnnotations: true, onClearAnnotations: vi.fn() }
    render(<IntegratedBrowserBar browserControls={control} />)
    const open = async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: "Más opciones del navegador" }), { key: "Enter" })
      await screen.findByRole("menu")
    }
    await open()
    fireEvent.click(screen.getByRole("menuitem", { name: "Archivos" }))
    expect(control.onOpenDesktopApp).toHaveBeenCalledWith("files")
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    await open()
    fireEvent.click(screen.getByRole("menuitem", { name: "Borrar anotaciones" }))
    expect(control.onClearAnnotations).toHaveBeenCalledOnce()
  })
  it("hands focus to find after the menu closes instead of restoring the trigger", async () => {
    const input = document.createElement("input")
    document.body.append(input)
    try {
      const find = { label: "Buscar en esta página", open: vi.fn(() => input.focus()) }
      render(<IntegratedBrowserBar browserControls={{ ...props(), find }} />)
      fireEvent.keyDown(screen.getByRole("button", { name: "Más opciones del navegador" }), { key: "Enter" })
      fireEvent.click(await screen.findByRole("menuitem", { name: find.label }))
      await waitFor(() => expect(input).toHaveFocus())
      expect(screen.queryByRole("menu")).toBeNull()
      expect(find.open).toHaveBeenCalledOnce()
    } finally { input.remove() }
  })
  it("gives pencil and cursor explicit modes, and blocks drawing before the screen is available", () => {
    const control = { ...props(), annotationAvailable: false, onAnnotationModeChange: vi.fn() }
    const view = render(<IntegratedBrowserBar browserControls={control} />)
    expect(screen.getByRole("button", { name: "Anotar página" })).toBeDisabled()
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, annotationAvailable: true }} />)
    fireEvent.click(screen.getByRole("button", { name: "Anotar página" }))
    expect(control.onAnnotationModeChange).toHaveBeenCalledWith("draw")
    view.rerender(<IntegratedBrowserBar browserControls={{ ...control, annotationAvailable: true, annotationMode: "draw" }} />)
    expect(screen.getByRole("button", { name: "Anotar página" })).toHaveAttribute("aria-pressed", "true")
    fireEvent.click(screen.getByRole("button", { name: "Interactuar con la página" }))
    expect(control.onAnnotationModeChange).toHaveBeenLastCalledWith("interact")
  })
})
