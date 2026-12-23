import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import { afterEach, it, expect, vi } from "vitest"
import { IntegratedBrowserBar, type IntegratedBrowserControls } from "@/components/chat/integrated-browser-bar"
import { ReaderSaved } from "@/components/chat/reader-saved"
import { useBrowserSource } from "@/lib/chat/use-browser-source"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"

const { read, write, check, notices } = vi.hoisted(() => ({
  read: vi.fn(), write: vi.fn(), check: vi.fn(), notices: vi.fn(),
}))
vi.mock("@/lib/api", () => ({ apiClient: { getMemoryLinks: read, addMemoryEntry: write,
  getMemoryStatus: vi.fn(async () => ({ stats: { total: 1 } })) } }))
vi.mock("@/lib/computer-navigate-client", () => ({ confirmBrowserSource: check }))
vi.mock("sonner", () => ({ toast: { success: notices, error: notices } }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
afterEach(() => {
  cleanup()
  for (const mock of [read, write, check, notices]) mock.mockReset()
  vi.restoreAllMocks()
})
function controls(): IntegratedBrowserControls {
  return { state: {
    tabs: [{ id: "one", title: "Noticias", url: "https://example.org/noticias" }],
    viewport: null, activeTabId: "one", canGoBack: false, canGoForward: false, presentation: "embedded",
  }, busy: false, error: null, onAction: vi.fn(), onNavigate: vi.fn(),
  bookmarks: { scope: "alice-chat-1", owner: "alice", label: "Enlaces guardados" } }
}
async function open() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Más opciones del navegador" }), { key: "Enter" })
  fireEvent.click(await screen.findByRole("menuitem", { name: "Enlaces guardados" }))
  return screen.findByRole("searchbox")
}
const valid = "https://notas.example.org/Informe"
const saved = { account: "alice", links: [valid], truncated: false }

function liveBrowser() {
  const props = controls()
  const tab = props.state!.tabs[0]
  const onUse = vi.fn()
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true)
  const receipt = { entry: { text: tab.url, category: "work" } }
  write.mockResolvedValue(receipt)
  check.mockResolvedValue(true)
  function Browser({ owner, chat, session }: { owner: string; chat: string; session: string }) {
    const source = useBrowserSource({ workspace: { owner, onUse }, tab, ready: true,
      conversationId: chat, sessionId: session })
    const bookmarks = { ...props.bookmarks!, owner, scope: JSON.stringify([owner, chat, session, tab.id, tab.url]) }
    return <IntegratedBrowserBar browserControls={{ ...props, source, bookmarks }} />
  }
  const panel = (owner = "alice", chat = "chat-1", session = "browser-1") =>
    <Browser owner={owner} chat={chat} session={session} />
  const view = render(panel())
  return { confirm, receipt, onUse, url: tab.url, props,
    change: (owner?: string, chat?: string, session?: string) => view.rerender(panel(owner, chat, session)) }
}

async function saveItem() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Más opciones del navegador" }), { key: "Enter" })
  return screen.findByRole("menuitem", { name: /^(remember|saved)$/ })
}

async function closeList() {
  fireEvent.click(screen.getByRole("button", { name: "closeBookmarks" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
}

function interactiveVisit() {
  const tab = controls().state!.tabs[0]
  const other = { ...tab, id: "two", url: valid }
  const initialProps = { owner: "alice", chat: "chat-1", session: "browser-1", tab, ready: true }
  const onUse = vi.fn()
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true)
  const receipt = (url = tab.url) => ({ entry: { text: url, category: "work" } })
  check.mockResolvedValue(true)
  write.mockImplementation(async (url: string) => receipt(url))
  const view = renderHook(({ owner, chat, session, tab, ready }) =>
    useBrowserSource({ workspace: { owner, onUse }, tab, ready, conversationId: chat, sessionId: session })!,
    { initialProps })
  const change = (patch: Partial<typeof initialProps> = {}) => view.rerender({ ...initialProps, ...patch })
  const save = () => view.result.current.apply("save", () => true)
  async function start(delayed: typeof write) {
    const reply = Promise.withResolvers<unknown>()
    delayed.mockReturnValueOnce(reply.promise)
    let done!: ReturnType<typeof save>
    await act(async () => { done = save() })
    return {
      resolve: (value: unknown) => act(async () => { reply.resolve(value); await done }),
      fail: () => act(async () => { reply.reject(new Error("offline")); await done }),
    }
  }
  return { ...view, change, start, save, tab, other, confirm, receipt }
}

it.each(["tab", "browserBusy", "another page"])("keeps a posted save pending through %s and return", async reason => {
  const { start, tab, other, change, result, save, confirm, receipt } = interactiveVisit()
  const held = await start(write)
  expect(write).toHaveBeenCalledExactlyOnceWith(tab.url, "work", "alice")
  change(reason === "browserBusy" ? { ready: false } : { tab: reason === "tab" ? other : { ...tab, url: other.url } })
  expect(result.current.stored).toBe(false)
  if (reason !== "browserBusy") expect(result.current.canSave).toBe(true)
  change()
  await act(async () => { await save() })
  expect(write).toHaveBeenCalledOnce()
  expect(confirm).toHaveBeenCalledOnce()
  expect(result.current.pending).toBe(true)
  expect(result.current.canSave).toBe(false)
  await held.resolve(receipt())
  expect(result.current.pending).toBe(false)
  expect(result.current.stored).toBe(true)
  expect(result.current.canSave).toBe(false)
  expect(result.current.bookmarkVersion).toBe(1)
  expect(read).not.toHaveBeenCalled()
})

it("keeps the receipt if the POST settles during browserBusy and does not confirm it on a different tab", async () => {
  const { start, tab, other, change, result, save, receipt } = interactiveVisit()
  const held = await start(write)
  change({ tab: { ...other, url: tab.url } })
  await act(async () => { await save() })
  expect(write).toHaveBeenCalledOnce()
  change({ ready: false })
  await held.resolve(receipt())
  expect(notices).not.toHaveBeenCalled()
  change({ tab: { ...other, url: tab.url } })
  expect(result.current.stored).toBe(false)
  expect(result.current.canSave).toBe(true)
  change()
  expect(result.current.stored).toBe(true)
})

it("retains independent receipts when B saves before A and never announces A over another reading", async () => {
  const { start, tab, other, change, result, save, receipt } = interactiveVisit()
  const first = await start(write)
  change({ tab: other })
  await act(async () => { await save() })
  expect(result.current.stored).toBe(true)
  const before = result.current.reconcileBookmarks
  change({ tab: { ...other, url: tab.url } })
  await first.resolve(receipt())
  expect(result.current.stored).toBe(false)
  expect(notices.mock.calls).toEqual([["saved"]])
  expect(write.mock.calls).toEqual([[tab.url, "work", "alice"], [other.url, "work", "alice"]])
  act(() => before("alice", []))
  change()
  expect(result.current.stored).toBe(true)
  change({ tab: other })
  expect(result.current.stored).toBe(true)
  act(() => result.current.reconcileBookmarks("alice", [{ title: "B", domain: "notas.example.org", url: other.url }]))
  expect(result.current.stored).toBe(true)
  change()
  expect(result.current.canSave).toBe(true)
})

it("allows a deliberate retry after a late failure without disturbing the other page", async () => {
  const { start, other, change, result, save, confirm } = interactiveVisit()
  const first = await start(write)
  change({ tab: other })
  await first.fail()
  expect(notices).not.toHaveBeenCalled()
  expect(result.current.bookmarkVersion).toBe(0)
  change()
  expect(result.current.canSave).toBe(true)
  await act(async () => { await save() })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(2)
  expect(result.current.stored).toBe(true)
})

it.each(["owner", "chat", "session", "logout"])("ignores late receipts across %s and return to identical IDs", async reason => {
  const { start, change, result, receipt } = interactiveVisit()
  const first = await start(write)
  if (reason === "logout") act(() => invalidateAuthSession())
  else change({ [reason]: "different" })
  change()
  expect(result.current.canSave).toBe(true)
  const second = await start(write)
  await first.resolve(receipt())
  expect(result.current.pending).toBe(true)
  expect(result.current.stored).toBe(false)
  expect(result.current.bookmarkVersion).toBe(0)
  expect(notices).not.toHaveBeenCalled()
  await second.resolve(receipt())
  expect(result.current.stored).toBe(true)
  expect(notices).toHaveBeenCalledExactlyOnceWith("saved")
})

it("still aborts preflight before writing even when the same page returns", async () => {
  const { start, change, other, result } = interactiveVisit()
  const checking = await start(check)
  change({ tab: other })
  change()
  expect(check.mock.calls[0][1].aborted).toBe(true)
  await checking.resolve(true)
  expect(write).not.toHaveBeenCalled()
  expect(result.current.canSave).toBe(true)
  expect(notices).not.toHaveBeenCalled()
})

it("bounds confirmed receipts without evicting an older in-flight write", async () => {
  const { start, tab, change, result, save, receipt } = interactiveVisit()
  const first = await start(write)
  const at = (index: number) => change({ tab: { ...tab, url: valid + index } })
  for (let index = 0; index <= 100; index++) {
    at(index)
    await act(async () => { await save() })
  }
  at(0)
  expect(result.current.canSave).toBe(true)
  at(100)
  expect(result.current.stored).toBe(true)
  change()
  expect(result.current.pending).toBe(true)
  await first.resolve(receipt())
  expect(result.current.stored).toBe(true)
  at(100)
  expect(result.current.stored).toBe(true)
  expect(write).toHaveBeenCalledTimes(102)
})

it("allows a deliberate re-save after the same account's complete list confirms removal", async () => {
  const { url, props, confirm, onUse } = liveBrowser()
  read.mockResolvedValueOnce({ ...saved, links: [url] }).mockResolvedValueOnce({ ...saved, links: [] })
  fireEvent.click(await saveItem())
  await waitFor(() => expect(notices).toHaveBeenCalledExactlyOnceWith("saved"))
  expect(read).not.toHaveBeenCalled()
  await open()
  expect(await screen.findByTestId("live-bookmark")).toHaveTextContent(url)
  fireEvent.click(screen.getByRole("button", { name: "reloadLinks" }))
  await screen.findByText("noPublicBookmarks")
  await closeList()
  const item = await saveItem()
  expect(item).toHaveTextContent("remember")
  expect(item).not.toHaveAttribute("aria-disabled", "true")
  expect(write).toHaveBeenCalledExactlyOnceWith(url, "work", "alice")
  fireEvent.click(item)
  await waitFor(() => expect(notices.mock.calls).toEqual([["saved"], ["saved"]]))
  expect(write.mock.calls).toEqual(Array(2).fill([url, "work", "alice"]))
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(check).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(2)
  expect(props.onNavigate).not.toHaveBeenCalled()
  expect(onUse).not.toHaveBeenCalled()
})

it.each(["different account", "partial", "network error"])("keeps a confirmed bookmark after a %s list", async kind => {
  liveBrowser()
  if (kind === "network error") read.mockRejectedValueOnce(new Error("offline"))
  else read.mockResolvedValueOnce({ links: [], account: kind === "partial" ? "alice" : "bob", truncated: kind === "partial" })
  fireEvent.click(await saveItem())
  await waitFor(() => expect(notices).toHaveBeenCalledWith("saved"))
  await open()
  await screen.findByText(kind === "partial" ? "recentLinks" : "linksError")
  await closeList()
  const item = await saveItem()
  expect(item).toHaveTextContent("saved")
  expect(item).toHaveAttribute("aria-disabled", "true")
  expect(write).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
})

it("retires the pre-save list, ignoring both a late empty result and a local filter", async () => {
  const { url, receipt } = liveBrowser()
  const posting = Promise.withResolvers<typeof receipt>()
  const stale = Promise.withResolvers<typeof saved>()
  write.mockReturnValueOnce(posting.promise)
  read.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ ...saved, links: [url] })
  fireEvent.click(await saveItem())
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  const filter = await open()
  fireEvent.change(filter, { target: { value: "otra página" } })
  expect(read).toHaveBeenCalledOnce()
  await act(async () => { posting.resolve(receipt) })
  expect(read.mock.calls[0][0].aborted).toBe(true)
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { stale.resolve({ ...saved, links: [] }) })
  expect(filter).toHaveValue("otra página")
  expect(screen.getByText("noMatch")).toBeVisible()
  fireEvent.change(filter, { target: { value: "" } })
  expect(screen.getByTestId("live-bookmark")).toHaveTextContent(url)
  await closeList()
  expect(await saveItem()).toHaveAttribute("aria-disabled", "true")
  expect(write).toHaveBeenCalledOnce()
})

it("permits retry after an unconfirmed write only with a second explicit confirmation", async () => {
  const { confirm } = liveBrowser()
  write.mockResolvedValueOnce({ entry: { text: valid, category: "work" } })
  fireEvent.click(await saveItem())
  await waitFor(() => expect(notices).toHaveBeenCalledExactlyOnceWith("saveFailed"))
  const item = await saveItem()
  expect(write).toHaveBeenCalledOnce()
  expect(item).toHaveTextContent("remember")
  fireEvent.click(item)
  await waitFor(() => expect(notices.mock.calls).toEqual([["saveFailed"], ["saved"]]))
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenCalledTimes(2)
  expect(read).not.toHaveBeenCalled()
})

it.each(["owner", "chat", "session"])("retires the old receipt on %s change even after switching back", async kind => {
  const { change } = liveBrowser()
  fireEvent.click(await saveItem())
  await waitFor(() => expect(notices).toHaveBeenCalledWith("saved"))
  if (kind === "owner") change("bob")
  else if (kind === "chat") change("alice", "chat-2")
  else change("alice", "chat-1", "browser-2")
  change()
  expect(await saveItem()).toHaveTextContent("remember")
  expect(write).toHaveBeenCalledOnce()
  expect(read).not.toHaveBeenCalled()
})

it.each(["other", undefined])("keeps unverified links out of the reader and draft when account=%s", async account => {
  const stale = "https://anterior.example.org/nota"
  const onOpen = vi.fn()
  const onUse = vi.fn()
  const retry = vi.fn()
  const renderReader = (version: number) => <ReaderSaved key={version} owner="alice" filter="" onOpen={onOpen}
    onRetry={retry} actions={source => <button onClick={() => onUse(source.url)}>add</button>} />
  read.mockResolvedValueOnce({ ...saved, links: [stale], account }).mockResolvedValueOnce(saved)
  const view = render(renderReader(0))
  await act(async () => {})
  expect(screen.queryByTestId("reader-saved-open")).toBeNull()
  expect(document.body.textContent).not.toContain("anterior.example.org")
  expect(screen.getByRole("alert")).toHaveTextContent("linksError")
  expect(read).toHaveBeenCalledWith(expect.any(AbortSignal), true, "alice")
  expect(read).toHaveBeenCalledOnce()
  expect(onOpen).not.toHaveBeenCalled()
  expect(onUse).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "retry" }))
  expect(retry).toHaveBeenCalledOnce()
  view.rerender(renderReader(1))
  fireEvent.click(await screen.findByTestId("reader-saved-open"))
  fireEvent.click(screen.getByRole("button", { name: "add" }))
  expect(onOpen.mock.calls).toEqual([[valid]])
  expect(onUse.mock.calls).toEqual([[valid]])
  expect(read).toHaveBeenCalledTimes(2)
})

it("retires a late confirmed reader list when switching between accounts in a new conversation", async () => {
  let finish!: (result: typeof saved) => void
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ links: [], truncated: false, account: "bob" })
  const renderReader = (owner: string) => <ReaderSaved owner={owner} filter="" onOpen={vi.fn()} onRetry={vi.fn()} actions={() => null} />
  const view = render(renderReader("alice"))
  const firstSignal = read.mock.calls[0][0] as AbortSignal
  view.rerender(renderReader("bob"))
  expect(firstSignal.aborted).toBe(true)
  await act(async () => finish(saved))
  expect(screen.queryByTestId("reader-saved-open")).toBeNull()
  expect(screen.getByRole("status")).toHaveTextContent("noLinks")
  expect(read).toHaveBeenLastCalledWith(expect.any(AbortSignal), true, "bob")
})

it.each(["account", "tab", "chat", "handoff"])("closes immediately and discards late %s replies", async change => {
  let finish!: (result: typeof saved) => void
  read.mockReturnValue(new Promise(resolve => { finish = resolve }))
  const props = controls()
  const view = render(<IntegratedBrowserBar browserControls={props} />)
  expect(read).not.toHaveBeenCalled()
  await open()
  expect(read).toHaveBeenCalledWith(expect.any(AbortSignal), true, "alice")
  const signal = read.mock.calls[0][0] as AbortSignal
  const bookmarks = change === "handoff" ? undefined :
    { ...props.bookmarks!, scope: change, owner: change === "account" ? "bob" : "alice" }
  view.rerender(<IntegratedBrowserBar browserControls={{ ...props, bookmarks }} />)
  expect(signal.aborted).toBe(true)
  await act(async () => { finish(saved) })
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByText(valid)).toBeNull()
  expect(props.onNavigate).not.toHaveBeenCalled()
})

it("filters locally, offers only eligible public addresses and requires an explicit navigation", async () => {
  const props = controls()
  read.mockResolvedValue({ ...saved, links: [valid, valid, "https://example.org/signin", "https://example.org/auth/recover",
    "http://127.0.0.1/", "not a link", "https://example.org/a?redirect=here", "https://example.org/foo#hidden"] })
  render(<IntegratedBrowserBar browserControls={props} />)
  const input = await open()
  const link = await screen.findByTestId("live-bookmark")
  expect(link).toHaveTextContent(valid)
  expect(screen.getAllByTestId("live-bookmark")).toHaveLength(1)
  fireEvent.change(input, { target: { value: "otro" } })
  expect(screen.queryByTestId("live-bookmark")).toBeNull()
  fireEvent.change(input, { target: { value: "informe" } })
  fireEvent.click(screen.getByTestId("live-bookmark"))
  const address = screen.getByTestId("integrated-browser-url")
  await waitFor(() => expect(address).toHaveFocus())
  expect(address).toHaveValue(valid)
  expect(read).toHaveBeenCalledOnce()
  expect(props.onNavigate).not.toHaveBeenCalled()
  expect(props.onAction).not.toHaveBeenCalled()
  fireEvent.keyDown(address, { key: "Escape" })
  expect(address).toHaveValue(props.state!.tabs[0].url)
})

it.each(["bob", undefined])("refuses an unexpected or missing account echo %s until explicit retry", async account => {
  read.mockResolvedValueOnce({ ...saved, account }).mockResolvedValueOnce(saved)
  render(<IntegratedBrowserBar browserControls={controls()} />)
  await open()
  expect(await screen.findByRole("alert")).toHaveTextContent("linksError")
  expect(screen.queryByText(valid)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "retry" }))
  expect(await screen.findByTestId("live-bookmark")).toHaveTextContent(valid)
  expect(read).toHaveBeenCalledTimes(2)
})

it("preserves an address typed before the user opened the options", async () => {
  render(<IntegratedBrowserBar browserControls={controls()} />)
  const draft = screen.getByTestId("integrated-browser-url")
  fireEvent.change(draft, { target: { value: "borrador" } })
  fireEvent.keyDown(screen.getByRole("button", { name: "Más opciones del navegador" }), { key: "Enter" })
  const item = await screen.findByRole("menuitem", { name: "Enlaces guardados" })
  expect(item).toHaveAttribute("aria-disabled", "true")
  fireEvent.click(item)
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(draft).toHaveValue("borrador")
})

it("a staged bookmark cannot follow another account or browser when the address bar stays mounted", async () => {
  const props = controls()
  read.mockResolvedValue(saved)
  const view = render(<IntegratedBrowserBar browserControls={props} />)
  await open()
  fireEvent.click(await screen.findByTestId("live-bookmark"))
  const address = screen.getByTestId("integrated-browser-url")
  await waitFor(() => expect(address).toHaveValue(valid))
  view.rerender(<IntegratedBrowserBar browserControls={{ ...props, bookmarks: {
    scope: "bob-chat-1", owner: "bob", label: "Enlaces guardados",
  } }} />)
  expect(address).toHaveValue(props.state!.tabs[0].url)
  expect(props.onNavigate).not.toHaveBeenCalled()
})
