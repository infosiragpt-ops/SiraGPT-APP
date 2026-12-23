import { NextIntlClientProvider } from "next-intl"
import { createRef, useState, type Ref } from "react"
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react"
import { beforeAll, beforeEach, expect, it, vi } from "vitest"
import WorkspaceBrowser, { type FindInReader } from "@/components/chat/workspace-browser"
import { useReaderTabs } from "@/components/chat/use-reader-tabs"
import { useReviewedReadings } from "@/hooks/use-reviewed-readings"
import { ReaderSessionCopy } from "@/components/chat/reader-session-copy"
import { apiClient } from "@/lib/api"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import type { ReaderResponse } from "@/lib/chat/browser-reader"
import { parseReadingQuestion } from "@/lib/chat/reader-excerpts"
import { addQuote, captureReading, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { decodeReaderCopy, encodeReaderCopy } from "@/lib/chat/reader-snapshot"
import * as readerStore from "@/lib/chat/reader-store"
import { newReaderSession, resumeReading } from "@/lib/chat/reader-tabs"
import es from "@/messages/es.json"

vi.mock("@/lib/api", () => ({ apiClient: { readWeb: vi.fn(), getMemoryLinks: vi.fn(), addMemoryEntry: vi.fn(), getMemoryStatus: vi.fn() } }))

const read = vi.mocked(apiClient.readWeb)
const site = "atlas.example.org"
const query = "mapas solares"
const article = {
  kind: "page" as const, title: "Atlas público", url: "https://" + site + "/mapa",
  domain: site, text: "Informe de prueba", truncated: false,
}
const search = { kind: "search" as const, value: query, site, freshness: "week" as const }
const results = { kind: "search" as const, query, site, freshness: "week" as const, results: [] }
const button = (name: string) => screen.getByRole("button", { name })
const address = () => screen.getByRole("textbox", { name: es.reader.address })
const change = (value: string) => fireEvent.change(address(), { target: { value } })
function submit(value: string) {
  change(value)
  fireEvent.submit(address().closest("form")!)
}
function filteredSearch() {
  fireEvent.click(screen.getByTestId("reader-filters"))
  fireEvent.change(screen.getByLabelText(es.reader.siteLabel), { target: { value: site } })
  fireEvent.change(screen.getByLabelText(es.reader.recentLabel), { target: { value: "week" } })
  submit(query)
  expect(read).toHaveBeenLastCalledWith(search, expect.anything())
}
function mount(findRef?: Ref<FindInReader>) {
  const onInteractive = vi.fn()
  const onUse = vi.fn()
  const onAsk = vi.fn()
  const panel = (owner: string, chatId: string) => <NextIntlClientProvider locale="es" timeZone="UTC" messages={es}>
    <WorkspaceBrowser key={JSON.stringify([owner, chatId])} owner={owner} chatId={chatId} findRef={findRef}
      onClose={vi.fn()} onUse={onUse} onAsk={onAsk} onInteractive={onInteractive} />
  </NextIntlClientProvider>
  const view = render(panel("owner", "chat"))
  return { changeScope: (owner: string, chatId: string) => view.rerender(panel(owner, chatId)), onInteractive, onUse, onAsk }
}

beforeAll(() => {
  if ("scrollIntoView" in HTMLElement.prototype) return
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() })
  return () => { Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView") }
})

beforeEach(() => { read.mockReset() })

it("lets chat find text only in the visible article without fetching, switching tabs or consuming drafts", async () => {
  const findRef = createRef<FindInReader>()
  const { onUse, onAsk, onInteractive } = mount(findRef)
  const first = { ...article, text: "Precio de hoy. Precio de hoy." }
  const next = Promise.withResolvers<ReaderResponse>()
  read.mockResolvedValueOnce(first).mockReturnValueOnce(next.promise)
  expect(findRef.current!("owner", "chat", "precio")).toBe(false)
  submit(first.url)
  await screen.findByText(first.text)
  change("Borrador del lector")
  const locate = (term: string) => act(() => { expect(findRef.current!("owner", "chat", term)).toBe(true) })
  // jsdom supplies text ranges, but has no layout engine.
  const rect = !("getBoundingClientRect" in Range.prototype)
  if (rect) Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() })
  try {
    locate("precio")
    const box = screen.getByRole("textbox", { name: es.reader.find })
    expect(box).toHaveFocus()
    expect(box).toHaveValue("precio")
    expect(within(screen.getByTestId("reader-find")).getByRole("status")).toHaveTextContent("1 de 2")
    expect(window.getSelection()?.toString()).toBe("Precio")
    locate("hoy")
    expect(box).toHaveValue("hoy")
    locate("")
    expect(box).toHaveValue("hoy")
    expect(address()).toHaveValue("Borrador del lector")
    const stale = findRef.current!
    fireEvent.click(screen.getByTestId("reader-new-tab"))
    submit("https://atlas.example.org/segunda")
    expect(stale("owner", "chat", "precio")).toBe(false)
    expect(findRef.current!("owner", "chat", "precio")).toBe(false)
    await act(async () => { next.resolve({ ...article, url: "https://atlas.example.org/segunda" }) })
    expect(screen.queryByTestId("reader-find")).toBeNull()
    locate("precio")
    expect(screen.getByTestId("reader-find")).toHaveTextContent(es.reader.noMatch)
    expect(screen.getByText(article.text)).toBeVisible()
    expect(read).toHaveBeenCalledTimes(2)
    expect(onAsk).not.toHaveBeenCalled()
    expect(onUse).not.toHaveBeenCalled()
    expect(onInteractive).not.toHaveBeenCalled()
  } finally {
    if (rect) Reflect.deleteProperty(Range.prototype, "getBoundingClientRect")
  }
})

it("refuses a find from a different account, chat or session and ignores a detached reader", async () => {
  const findRef = createRef<FindInReader>()
  const { changeScope } = mount(findRef)
  read.mockResolvedValue(article)
  submit(article.url)
  await screen.findByText(article.text)
  const old = findRef.current!
  expect(old("other", "chat", "texto")).toBe(false)
  expect(old("owner", "other", "texto")).toBe(false)
  expect(old("owner", null, "texto")).toBe(false)
  expect(screen.queryByTestId("reader-find")).toBeNull()
  changeScope("owner", "next")
  expect(old("owner", "chat", "texto")).toBe(false)
  submit(article.url)
  await screen.findByText(article.text)
  act(() => invalidateAuthSession())
  expect(findRef.current!("owner", "next", "texto")).toBe(false)
  expect(screen.queryByTestId("reader-find")).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

it("keeps the cross-tab search dialog and its query intact during a find from chat", async () => {
  const findRef = createRef<FindInReader>()
  mount(findRef)
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  read.mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.text)
  const stale = findRef.current!
  fireEvent.click(screen.getByTestId("reader-find-tabs"))
  const dialog = await screen.findByRole("dialog")
  const input = within(dialog).getByRole("textbox")
  input.focus()
  fireEvent.change(input, { target: { value: "mi búsqueda en las pestañas" } })
  expect(findRef.current!("owner", "chat", "texto")).toBe(false)
  expect(stale("owner", "chat", "texto")).toBe(false)
  expect(input).toHaveValue("mi búsqueda en las pestañas")
  expect(input).toHaveFocus()
  expect(screen.queryByTestId("reader-find")).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

it("keeps a single request for repeated submit in one tab, but accepts an edited query and a later reload", async () => {
  mount()
  const old = Promise.withResolvers<ReaderResponse>()
  const next = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
  filteredSearch()
  submit(query)
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][1].aborted).toBe(false)
  const edited = query + " en junio"
  submit(edited)
  expect(read.mock.calls[0][1].aborted).toBe(true)
  expect(read).toHaveBeenLastCalledWith({ ...search, value: edited }, expect.anything())
  await act(async () => { old.resolve(results); next.resolve({ ...results, query: edited }) })
  expect(screen.getByRole("heading", { name: edited })).toBeVisible()
  read.mockResolvedValueOnce({ ...results, query: edited })
  fireEvent.click(button(es.reader.reload))
  await screen.findByRole("heading", { name: edited })
  expect(read).toHaveBeenCalledTimes(3)
  expect(read.mock.calls.map(call => call[2])).toEqual([undefined, undefined, true])
  expect(read.mock.calls[2][0]).toEqual({ ...search, value: edited })
})

it("keeps an explicit refresh on retry only, drops it on Stop and never sends it in the query body", async () => {
  mount()
  read.mockResolvedValueOnce(results).mockRejectedValueOnce(new Error("offline"))
  filteredSearch()
  await screen.findByRole("heading", { name: query })
  fireEvent.click(button(es.reader.reload))
  const pending = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(pending.promise)
  fireEvent.click(await screen.findByRole("button", { name: es.reader.retry }))
  fireEvent.click(button(es.reader.stop))
  expect(read.mock.calls[2][1].aborted).toBe(true)
  await act(async () => { pending.resolve({ ...results, results: [hit] }) })
  expect(screen.queryByTestId("reader-pin")).toBeNull()
  read.mockResolvedValueOnce(results)
  submit(query)
  await screen.findByRole("heading", { name: query })
  expect(read.mock.calls.map(call => call[2])).toEqual([undefined, true, true, undefined])
  for (const [body] of read.mock.calls) expect(body).toEqual(search)
})

const hit = { url: article.url, title: article.title, domain: site, snippet: "Solo resultado de búsqueda" }
async function pinHit() {
  read.mockResolvedValueOnce({ ...results, results: [hit] })
  filteredSearch()
  fireEvent.click(await screen.findByTestId("reader-pin"))
}
// Keep role, visibility and accessible-name checks within the toolbar or
// selection being used. An open dialog also leaves the article mounted.
function readerButton(area: "workspace-reader" | "reader-comparison" | "reader-selection", name: string) {
  const panel = screen.getByTestId(area)
  const controls = area === "reader-selection" ? panel : panel.querySelector("header") ?? panel
  return within(controls).getByRole("button", { name })
}
function compare() {
  fireEvent.click(readerButton("reader-selection", es.reader.review))
  fireEvent.click(screen.getByTestId("reader-compare"))
}
function leaveComparison() {
  fireEvent.click(readerButton("reader-comparison", es.reader.closeComparison))
  fireEvent.click(readerButton("reader-selection", es.reader.return))
}

function switchableReader() {
  const navigate = vi.fn()
  const insert = vi.fn()
  function Panel({ owner, chat }: { owner: string; chat: string }) {
    const held = useReviewedReadings(owner, chat)
    const [show, setShow] = useState(true)
    const pause = () => { held.pause(); setShow(false) }
    return <NextIntlClientProvider locale="es" timeZone="UTC" messages={es}>
      {show ? <WorkspaceBrowser key={JSON.stringify([owner, chat])} owner={owner} chatId={chat}
        pauseRef={held.pauseRef} reviewed={held.readings} onReviewedOpen={held.consume}
        onInteractive={url => { navigate(url); pause() }}
        onUse={links => { insert(links); pause(); return undefined }}
        onClose={() => setShow(false)} /> :
        <button onClick={() => setShow(true)}>Reabrir</button>}
    </NextIntlClientProvider>
  }
  const view = render(<Panel owner="demo" chat="sample" />)
  return {
    navigate, insert,
    switchTo: (owner: string, chat: string) => view.rerender(<Panel owner={owner} chat={chat} />),
    reopen: () => fireEvent.click(button("Reabrir")),
  }
}

it.each(["interactive", "mobile draft"])("keeps tabs and a quoted note for a single %s handoff", async mode => {
  const panel = switchableReader()
  read.mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  fireEvent.click(screen.getAllByRole("tab")[0])
  compare()
  const rows = await screen.findByTestId("passages")
  fireEvent.click(within(rows).getByRole("button"))
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  fireEvent.change(within(screen.getByTestId("reader-quote")).getByRole("textbox"), { target: { value: "Nota provisional" } })
  leaveComparison()
  if (mode === "interactive") {
    fireEvent.click(readerButton("workspace-reader", es.reader.interactive))
    expect(panel.navigate).toHaveBeenCalledExactlyOnceWith(article.url)
    expect(panel.insert).not.toHaveBeenCalled()
  } else {
    fireEvent.click(screen.getByTestId("reader-use-list"))
    expect(panel.insert).toHaveBeenCalledExactlyOnceWith([article.url])
    expect(panel.navigate).not.toHaveBeenCalled()
  }
  expect(screen.queryByTestId("workspace-reader")).not.toBeInTheDocument()
  panel.reopen()
  expect(screen.getAllByRole("tab")).toHaveLength(2)
  expect(address()).toHaveValue(article.url)
  expect(screen.getByText(article.text)).toBeVisible()
  compare()
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  expect(within(screen.getByTestId("reader-quote")).getByRole("textbox")).toHaveValue("Nota provisional")
  leaveComparison()
  fireEvent.click(readerButton("workspace-reader", es.reader.close))
  panel.reopen()
  expect(address()).toHaveValue("")
  expect(screen.queryByTestId("reader-selection")).not.toBeInTheDocument()
  expect(read).toHaveBeenCalledTimes(1)
})

it("abandons a pending tab and edited address without replacing its last confirmed page or replaying a POST", async () => {
  const panel = switchableReader()
  const late = Promise.withResolvers<ReaderResponse>()
  read.mockResolvedValueOnce(article).mockReturnValueOnce(late.promise)
  submit(article.url)
  await screen.findByText(article.text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  submit(query)
  change("borrador no enviado")
  fireEvent.click(screen.getByTestId("reader-use-list"))
  expect(read.mock.calls[1][1].aborted).toBe(true)
  panel.reopen()
  await act(async () => { late.resolve({ kind: "search", query, results: [] }) })
  expect(address()).toHaveValue(article.url)
  expect(screen.getByText(article.text)).toBeVisible()
  expect(read).toHaveBeenCalledTimes(2)
})

it("restores an interrupted comparison as stopped until the user explicitly retries", async () => {
  const panel = switchableReader()
  await pinHit()
  const late = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(late.promise).mockResolvedValueOnce(article)
  compare()
  leaveComparison()
  expect(read.mock.calls[1][1].aborted).toBe(true)
  fireEvent.click(screen.getByTestId("reader-use-list"))
  panel.reopen()
  compare()
  await act(async () => { late.resolve({ ...article, text: "Lectura cancelada" }) })
  expect(screen.getByTestId("comparison-page")).toHaveTextContent(es.reader.stopped)
  expect(screen.queryByText("Lectura cancelada")).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
  fireEvent.click(button(es.reader.retry))
  await screen.findByText(article.text)
  expect(read).toHaveBeenCalledTimes(3)
})

it("passes only the selected notebook to a new chat created for a question", () => {
  const { result, rerender } = renderHook(({ chat }: { chat: string | null }) => useReviewedReadings("demo", chat), {
    initialProps: { chat: null as string | null },
  })
  const selected = [hit]
  const book = freshNotebook()
  const view = { session: newReaderSession(), review: true, comparisonStates: {}, scroll: new WeakMap() }
  const readings = { selected, book, view }
  act(() => {
    result.current.hold(readings, "created")
    rerender({ chat: "created" })
  })
  expect(result.current.readings).toEqual({ selected, book })
  act(() => result.current.consume())
  expect(result.current.readings).toBeUndefined()
})

function firstReaderTurn() {
  const home = { owner: "demo", chat: null as string | null }
  const { result, rerender } = renderHook(({ owner, chat }) => useReviewedReadings(owner, chat), { initialProps: home })
  const selected = [hit, { ...hit, url: article.url + "/norte" }]
  const links = selected.map(row => row.url)
  const reading = captureReading(article.url, article, Date.now())
  const book = addQuote(storeReading(freshNotebook(), reading),
    { reading, index: 0, from: 0, to: 7, note: "Nota privada" })
  const view = { session: newReaderSession(), review: false, comparisonStates: {}, scroll: new WeakMap() }
  const first = result.current
  first.pauseRef.current = () => ({ selected, book, view })
  const move = (chat: string | null, owner = home.owner) => rerender({ owner, chat })
  return { first, result, move, selected, book, links }
}

it.each(["desktop", "mobile"])("keeps only the explicitly included notebook after the first %s link turn", mode => {
  const { first, result, move, selected, book, links } = firstReaderTurn()
  act(() => {
    first.include(links)
    if (mode === "mobile") first.pause()
  })
  if (mode === "mobile") first.pauseRef.current = null
  act(() => {
    result.current.startTemporary("temp-chat-1", links)
    move("temp-chat-1")
  })
  expect(result.current.readings).toBeUndefined()
  act(() => {
    // The acknowledgement calls the callback captured by the original send.
    first.confirmTemporary("temp-chat-1", "confirmed")
    move("confirmed")
  })
  expect(result.current.readings).toEqual({ selected, book })
  expect(result.current.readings?.book.quotes[0].note).toBe("Nota privada")
  act(() => result.current.consume())
  expect(result.current.readings).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
})

it.each(["typed links", "partial inclusion", "edited links", "removed link", "reordered links",
  "replaced pins", "closed reader", "another account", "another chat", "another session",
  "session lost in flight", "background", "another temporary chat", "unconfirmed target"])(
  "does not transfer reader notes on the first send with %s", change => {
    const { first, result, move, selected, book, links } = firstReaderTurn()
    const temp = "temp-chat-first"
    if (change !== "typed links") first.include(change === "partial inclusion" ? links.slice(0, 1) : links)
    if (change === "another session") act(() => invalidateAuthSession())
    if (change === "replaced pins") first.pauseRef.current = () => ({ selected: [...selected], book })
    if (change === "closed reader") first.pauseRef.current = null
    const sending = change === "edited links" ? [links[0], article.url + "/sur"] :
      change === "removed link" ? links.slice(0, 1) : change === "reordered links" ? [...links].reverse() : links
    act(() => {
      result.current.startTemporary(temp, sending)
      move(temp)
    })
    if (change === "session lost in flight") act(() => invalidateAuthSession())
    if (change === "another account" || change === "another chat") {
      move(change === "another chat" ? "elsewhere" : temp, change === "another account" ? "other" : "demo")
      expect(result.current.readings).toBeUndefined()
      move(temp)
    }
    act(() => {
      const id = change === "unconfirmed target" ? "temp-chat-unconfirmed" : "confirmed"
      if (change !== "background") first.confirmTemporary(change === "another temporary chat" ? "temp-chat-2" : temp, id)
      move(id)
    })
    expect(result.current.readings).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })

it.each(["chat", "owner", "session", "expired before switch"])("forgets a paused notebook after a change of %s, even on return", async scope => {
  const panel = switchableReader()
  read.mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  if (scope === "expired before switch") act(() => invalidateAuthSession())
  fireEvent.click(button(es.reader.interactive))
  if (scope === "session") act(() => invalidateAuthSession())
  if (scope === "owner" || scope === "chat") {
    panel.switchTo(scope === "owner" ? "other" : "demo", scope === "chat" ? "different" : "sample")
    panel.switchTo("demo", "sample")
  }
  panel.reopen()
  expect(address()).toHaveValue("")
  expect(screen.queryByText(article.text)).not.toBeInTheDocument()
  expect(screen.queryByTestId("reader-selection")).not.toBeInTheDocument()
  expect(read).toHaveBeenCalledTimes(1)
})

it("compares a changed capture locally and reports ambiguous quotes without moving their anchors", async () => {
  const { onAsk, onUse } = mount()
  const first = { ...article, text: "Balance 2024\nLima\nTasa 12%\nFin" }
  const next = { ...article, text: "Balance 2025\nLima\nTasa 15%\nFin\nLima", truncated: true }
  read.mockResolvedValueOnce(first).mockResolvedValueOnce(next)
  submit(article.url)
  await screen.findByText(/Balance 2024/)
  fireEvent.click(screen.getByTestId("reader-pin"))
  expect(screen.queryByTestId("reader-changes")).toBeNull()
  compare()
  const rows = await screen.findByTestId("passages")
  fireEvent.click(within(rows).getByRole("button", { name: "Citar pasaje 2" }))
  fireEvent.click(within(rows).getByRole("button", { name: "Citar pasaje 3" }))
  leaveComparison()
  fireEvent.click(button(es.reader.reload))
  const changes = await screen.findByTestId("reader-changes")
  fireEvent.click(within(changes).getByText(es.reader.compareTab))
  await within(changes).findByText("Diferencia 1 de 3")
  expect(changes).toHaveTextContent(es.reader.comparePartial)
  expect(changes).toHaveTextContent("Aparece 2 veces, la primera en el pasaje 2.")
  expect(changes).toHaveTextContent(es.reader.quotationNotFound)
  expect(button(es.reader.previousDifference)).toBeDisabled()
  fireEvent.click(button(es.reader.nextDifference))
  expect(changes.querySelector("[data-side=before]")).toHaveTextContent("Tasa 12%")
  expect(changes.querySelector("[data-side=after]")).toHaveTextContent("Tasa 15%")
  expect(Array.from(changes.querySelectorAll("mark"), mark => mark.textContent)).toEqual(["2", "5"])
  fireEvent.click(button(es.reader.nextDifference))
  expect(button(es.reader.nextDifference)).toBeDisabled()
  expect(changes).toHaveTextContent(es.reader.noPairedPassage)
  fireEvent.click(button(es.reader.previousDifference))
  expect(changes).toHaveTextContent("Diferencia 2 de 3")
  compare()
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  const notes = Array.from(screen.getByTestId("reader-comparison").querySelectorAll("blockquote"), row => row.textContent)
  expect(notes).toContain("Lima")
  expect(notes).toContain("Tasa 12%")
  expect(read).toHaveBeenCalledTimes(2)
  expect(onAsk).not.toHaveBeenCalled()
  expect(onUse).not.toHaveBeenCalled()
})

it.each(["reload", "closed", "other tab"])("cites the pinned page after navigation on the same URL (%s)", async mode => {
  const { onAsk, onUse } = mount()
  const first = { ...article, title: "Balance de junio", text: "La cifra publicada es 42", truncated: true }
  const later = { ...article, title: "Balance posterior", text: "La cifra posterior es 999" }
  read.mockResolvedValueOnce(first).mockResolvedValue(later)
  submit(article.url)
  await screen.findByText(first.text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  if (mode === "reload") {
    fireEvent.click(button(es.reader.reload))
    await screen.findByText(later.text)
    expect(screen.getByTestId("reader-held-version")).toHaveTextContent(first.title)
  } else {
    fireEvent.click(screen.getByTestId("reader-new-tab"))
    if (mode === "closed") fireEvent.keyDown(screen.getAllByRole("tab")[0], { key: "Delete" })
    else {
      submit(article.url)
      await screen.findByText(later.text)
      fireEvent.click(screen.getAllByRole("tab")[0])
      await screen.findByText(first.text)
    }
  }
  fireEvent.click(screen.getByTestId("reader-use-list"))
  expect(onUse).toHaveBeenCalledExactlyOnceWith([article.url])
  const count = read.mock.calls.length
  compare()
  const rows = await screen.findByTestId("passages")
  expect(rows).toHaveTextContent(first.text)
  expect(rows).not.toHaveTextContent(later.text)
  expect(read).toHaveBeenCalledTimes(count)
  fireEvent.click(within(rows).getByRole("button"))
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  fireEvent.click(screen.getByTestId("ask-about-excerpts"))
  const inquiry = within(screen.getByTestId("reader-inquiry"))
  fireEvent.click(inquiry.getByRole("checkbox"))
  fireEvent.change(inquiry.getByRole("textbox"), { target: { value: "Resume la cifra elegida" } })
  fireEvent.click(inquiry.getByTestId("inquiry-send"))
  expect(onAsk).toHaveBeenCalledTimes(1)
  const [{ prompt }, reviewed] = onAsk.mock.calls[0]
  expect(parseReadingQuestion(prompt)?.excerpts).toEqual([
    { id: "C1", domain: site, passage: 1, text: first.text, partial: true },
  ])
  expect(reviewed.book.readings[0]).toMatchObject({ title: first.title, requested: article.url, partial: true })
})

it("can choose a newer capture explicitly and does not retain it in another chat or account", async () => {
  const { changeScope } = mount()
  const updated = { ...article, text: "Nuevo balance" }
  read.mockResolvedValueOnce(article).mockResolvedValueOnce(updated)
  submit(article.url)
  await screen.findByText(article.text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  expect(screen.getByTestId("reader-held-version")).toHaveTextContent(article.title)
  fireEvent.click(button(es.reader.reload))
  await screen.findByText(updated.text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  expect(screen.queryByTestId("reader-held-version")).toBeNull()
  fireEvent.click(screen.getByTestId("reader-pin"))
  compare()
  expect(await screen.findByTestId("passages")).toHaveTextContent(updated.text)
  expect(read).toHaveBeenCalledTimes(2)
  for (const [owner, chat] of [["owner", "other"], ["another", "chat"], ["owner", "chat"]]) {
    changeScope(owner, chat)
    expect(screen.queryByTestId("passages")).toBeNull()
    expect(screen.queryByTestId("reader-use-list")).toBeNull()
    expect(screen.queryByText(updated.text)).toBeNull()
  }
})

it("refuses an invalid page snapshot and does not promote a snippet to a captured reading", async () => {
  mount()
  read.mockResolvedValueOnce({ ...article, text: "Incompleta\u202E" })
  submit(article.url)
  fireEvent.click(await screen.findByTestId("reader-pin"))
  expect(screen.getByRole("alert")).toHaveTextContent(es.reader.pinUnavailable)
  expect(screen.queryByTestId("reader-use-list")).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  await pinHit()
  fireEvent.click(button(es.reader.review))
  expect(screen.getByText(es.reader.pendingReading)).toBeVisible()
  expect(screen.queryByTestId("reader-held-version")).toBeNull()
  expect(read).toHaveBeenCalledTimes(2)
})

function savedReaderTab() {
  const session = resumeReading(newReaderSession(), [{
    request: { kind: "page", value: article.url }, data: article, readAt: Date.now(),
  }], 0)
  const { copy } = encodeReaderCopy(session, [], freshNotebook(), new WeakMap())
  return { copy, revision: "revision-1" }
}

it.each(["cancel", "accept", "logout"])("checks a memory link pinned during local restoration before replacing it (%s)", async choice => {
  const { onUse } = mount()
  const stored = savedReaderTab()
  const waiting = Promise.withResolvers<readerStore.LocalCopy>()
  const other = "https://norte.example.org/nueva"
  vi.mocked(apiClient.getMemoryLinks).mockResolvedValueOnce({ account: "owner", links: [other], truncated: false })
  const storage = vi.spyOn(readerStore, "localReaderCopy").mockResolvedValueOnce(stored).mockReturnValueOnce(waiting.promise)
  const confirm = vi.spyOn(window, "confirm").mockImplementation(() => {
    if (choice === "logout") invalidateAuthSession()
    return choice !== "cancel"
  })
  try {
    await act(async () => { fireEvent.click(screen.getByTestId("reader-saved")) })
    fireEvent.click(button(es.readerCopy.restore))
    expect(confirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("reader-pin"))
    expect(screen.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
    await act(async () => waiting.resolve(stored))
    expect(confirm).toHaveBeenCalledExactlyOnceWith(es.readerCopy.replaceTabs)
    if (choice === "cancel") {
      fireEvent.click(screen.getByTestId("reader-use-list"))
      expect(onUse).toHaveBeenCalledExactlyOnceWith([other])
      expect(screen.queryByText(article.text)).not.toBeInTheDocument()
    } else if (choice === "logout") {
      expect(screen.getByText(es.readerCopy.session)).toBeVisible()
      expect(screen.queryByText(article.text)).not.toBeInTheDocument()
      expect(onUse).not.toHaveBeenCalled()
    } else {
      expect(address()).toHaveValue(article.url)
      expect(screen.queryByTestId("reader-use-list")).toBeNull()
      expect(onUse).not.toHaveBeenCalled()
    }
    expect(storage.mock.calls.map(call => call[1].method)).toEqual(["read", "read"])
    expect(read).not.toHaveBeenCalled()
  } finally {
    confirm.mockRestore()
    storage.mockRestore()
  }
})

it("renews consent when a filtered search finishes in another tab during local restoration", async () => {
  const { onInteractive } = mount()
  const stored = savedReaderTab()
  const waiting = Promise.withResolvers<readerStore.LocalCopy>()
  const pending = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(pending.promise)
  vi.mocked(apiClient.getMemoryLinks).mockResolvedValueOnce({ account: "owner", links: [], truncated: false })
  const storage = vi.spyOn(readerStore, "localReaderCopy").mockResolvedValueOnce(stored).mockReturnValueOnce(waiting.promise)
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(true).mockReturnValue(false)
  try {
    filteredSearch()
    fireEvent.click(screen.getByTestId("reader-new-tab"))
    await act(async () => { fireEvent.click(screen.getByTestId("reader-saved")) })
    fireEvent.click(button(es.readerCopy.restore))
    expect(confirm).toHaveBeenCalledExactlyOnceWith(es.readerCopy.replaceTabs)
    await act(async () => {
      // The reader session can advance before React paints the result.
      pending.resolve(results)
      await pending.promise
      await Promise.resolve()
      waiting.resolve(stored)
    })
    expect(confirm.mock.calls).toEqual([[es.readerCopy.replaceTabs], [es.readerCopy.replaceTabs]])
    expect(screen.getAllByRole("tab")).toHaveLength(2)
    fireEvent.click(screen.getAllByRole("tab")[0])
    expect(screen.getByRole("heading", { name: query })).toBeVisible()
    expect(address()).toHaveValue(query)
    expect(read).toHaveBeenCalledExactlyOnceWith(search, expect.anything())
    expect(onInteractive).not.toHaveBeenCalled()
    expect(storage.mock.calls.map(call => call[1].method)).toEqual(["read", "read"])
  } finally {
    confirm.mockRestore()
    storage.mockRestore()
  }
})

it.each([[es.reader.siteLabel, site], [es.reader.recentLabel, "week"]])("protects unsent %s before local restoration with an empty address", async (label, value) => {
  mount()
  const stored = savedReaderTab()
  vi.mocked(apiClient.getMemoryLinks).mockResolvedValueOnce({ account: "owner", links: [], truncated: false })
  const storage = vi.spyOn(readerStore, "localReaderCopy").mockResolvedValue(stored)
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false)
  try {
    fireEvent.click(screen.getByTestId("reader-filters"))
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
    await act(async () => { fireEvent.click(screen.getByTestId("reader-saved")) })
    await act(async () => { fireEvent.click(button(es.readerCopy.restore)) })
    expect(confirm).toHaveBeenCalledExactlyOnceWith(es.readerCopy.replaceTabs)
    fireEvent.click(screen.getByTestId("reader-saved"))
    expect(address()).toHaveValue("")
    fireEvent.click(screen.getByTestId("reader-filters"))
    expect(screen.getByLabelText(label)).toHaveValue(value)
    expect(read).not.toHaveBeenCalled()
  } finally {
    confirm.mockRestore()
    storage.mockRestore()
  }
})

it("confirms exactly the saved links and redirected destinations once, without excerpts or personal notes", async () => {
  const selected = [article, { ...article, url: "https://norte.example.org/nueva" }]
  const target = "https://datos.example.org/informe"
  const captured = selected.map(source => captureReading(source.url, { ...article, url: target }, Date.now() - 10))
  const notebook = addQuote(captured.reduce(storeReading, freshNotebook()),
    { reading: captured[0], index: 0, from: 0, to: 7, note: "Nota personal" })
  const { data, copy } = encodeReaderCopy(newReaderSession(), selected, notebook, new WeakMap())
  const saved = vi.spyOn(readerStore, "localReaderCopy").mockResolvedValueOnce(null)
    .mockResolvedValue({ copy, revision: "version" })
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true)
  try {
    // Only the serialized payload transfers. Earlier UI state can refer
    // to tabs or selections which are no longer present.
    const prepare = () => ({ data, copy: { ...copy, selected: [{ ...article, url: "https://old.example.org/" }] } })
    await act(async () => {
      render(<NextIntlClientProvider locale="es" timeZone="UTC" messages={es}>
        <ReaderSessionCopy owner="owner" chatId="chat" canSave hasWork prepare={prepare} onResume={vi.fn()} />
      </NextIntlClientProvider>)
    })
    fireEvent.click(button(es.readerCopy.save))
    const consent = confirm.mock.calls[0][0]!
    expect(consent).not.toMatch(/Nota personal|Informe de prueba|Atlas público|old\.example/)
    const urls = consent.split("\n").filter(line => line.startsWith("https://"))
    expect(urls.sort()).toEqual([selected[0].url, selected[1].url, target].sort())
    expect(saved).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(button(es.readerCopy.save)) })
    expect(confirm.mock.calls[1][0]).toBe(consent)
    expect(saved).toHaveBeenCalledTimes(2)
    expect(saved.mock.calls[1].slice(0, 2)).toEqual([
      { owner: "owner", chatId: "chat" }, { method: "write", expected: null, payload: data },
    ])
  } finally {
    confirm.mockRestore()
    saved.mockRestore()
  }
})

it.each(["stop", "failure"])("does not reissue comparison requests after %s when leaving the list and returning", async reason => {
  const { onUse } = mount()
  await pinHit()
  const page = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(page.promise).mockResolvedValue(article)
  compare()
  if (reason === "stop") {
    fireEvent.click(button(es.reader.stop))
    expect(read.mock.calls[1][1].aborted).toBe(true)
  } else {
    await act(async () => { page.reject(new Error("offline")) })
  }
  expect(button(es.reader.retry)).toBeVisible()
  leaveComparison()
  compare()
  await act(async () => { page.resolve({ ...article, text: "respuesta tardía" }) })
  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.queryByText("respuesta tardía")).toBeNull()
  expect(screen.queryByText(article.text)).toBeNull()
  fireEvent.click(button(es.reader.retry))
  await screen.findByText(article.text)
  expect(read).toHaveBeenCalledTimes(3)
  leaveComparison()
  fireEvent.click(screen.getByTestId("reader-use-list"))
  expect(onUse).toHaveBeenCalledExactlyOnceWith([article.url])
})

it("shares a pending page with comparison while Stop abandons only the comparison", async () => {
  mount()
  await pinHit()
  const page = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValue(page.promise)
  fireEvent.click(screen.getByTestId("reader-open-tab"))
  fireEvent.click(screen.getAllByRole("tab")[0])
  compare()
  expect(read).toHaveBeenCalledTimes(2)
  fireEvent.click(button(es.reader.stop))
  expect(read.mock.calls[1][1].aborted).toBe(false)
  await act(async () => { page.resolve(article) })
  expect(screen.getByTestId("comparison-page")).toHaveTextContent(es.reader.stopped)
  leaveComparison()
  fireEvent.click(screen.getAllByRole("tab")[1])
  expect(await screen.findByText(article.text)).toBeVisible()
  expect(read).toHaveBeenCalledTimes(2)
})

it("keeps distinct query strings and selection order, then sends only the chosen passage after out-of-order reads", async () => {
  const { onUse, onAsk } = mount()
  const north = article.url + "?zona=norte"
  const south = article.url + "?zona=sur"
  const excluded = article.url + "?zona=centro"
  read.mockResolvedValueOnce({ ...results, results: [north, excluded, south].map(url => ({ ...hit, url })) })
  filteredSearch()
  const pins = await screen.findAllByTestId("reader-pin")
  fireEvent.click(pins[2])
  fireEvent.click(pins[0])
  fireEvent.click(screen.getByTestId("reader-use-list"))
  expect(onUse).toHaveBeenCalledExactlyOnceWith([south, north])
  const a = Promise.withResolvers<ReaderResponse>()
  const b = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
  compare()
  expect(read.mock.calls.slice(1).map(([request]) => request.value)).toEqual([south, north])
  const chosen = "Medición del área norte"
  await act(async () => { b.resolve({ ...article, url: north, text: chosen + "\n" + chosen, truncated: true }) })
  await act(async () => { a.resolve({ ...article, url: south, text: "Sin seleccionar" }) })
  const [first, second] = screen.getAllByTestId("comparison-page")
  fireEvent.click(within(first).getByRole("button", { name: "Citar pasaje 1" }))
  fireEvent.click(within(second).getByRole("button", { name: "Citar pasaje 2" }))
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  fireEvent.click(screen.getByTestId("ask-about-excerpts"))
  const inquiry = within(screen.getByTestId("reader-inquiry"))
  fireEvent.click(inquiry.getAllByRole("checkbox")[1])
  const question = "¿Qué indica el texto?"
  fireEvent.change(inquiry.getByRole("textbox"), { target: { value: question } })
  fireEvent.click(inquiry.getByTestId("inquiry-send"))
  expect(onAsk).toHaveBeenCalledTimes(1)
  const [{ prompt }] = onAsk.mock.calls[0]
  expect(parseReadingQuestion(prompt)).toEqual({ question, excerpts: [
    { id: "C1", domain: site, partial: true, passage: 2, text: chosen },
  ] })
  expect(read).toHaveBeenCalledTimes(3)
})

it("stops a shared page only when its last tab leaves and cannot revive it on a fresh request", async () => {
  const old = Promise.withResolvers<ReaderResponse>()
  const fresh = Promise.withResolvers<ReaderResponse>()
  const target = { kind: "page" as const, value: article.url }
  read.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
  const { result } = renderHook(useReaderTabs)
  act(() => { void result.current.open(target); result.current.add(target) })
  expect(read).toHaveBeenCalledTimes(1)
  act(() => { result.current.remove(1) })
  expect(read.mock.calls[0][1].aborted).toBe(false)
  act(() => { result.current.stop(); void result.current.open(target) })
  expect(read.mock.calls[0][1].aborted).toBe(true)
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { old.resolve(article) })
  expect(result.current.tab.history.entries).toHaveLength(0)
  act(() => { result.current.add(target) })
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { fresh.resolve({ ...article, text: "actual" }) })
  for (const tab of result.current.session.tabs) {
    expect(tab.history.entries).toMatchObject([{ data: { text: "actual" } }])
  }
  read.mockResolvedValueOnce(article)
  await act(async () => { await result.current.open(target) })
  expect(read).toHaveBeenCalledTimes(3)
})

it("aborts searches and pages on session invalidation even before the reader remounts", async () => {
  const lookup = Promise.withResolvers<ReaderResponse>()
  const page = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(lookup.promise).mockReturnValueOnce(page.promise)
  const { result } = renderHook(useReaderTabs)
  act(() => {
    void result.current.open(search)
    result.current.add({ kind: "page", value: article.url })
  })
  await act(async () => {
    invalidateAuthSession()
    lookup.resolve(results)
    page.resolve(article)
  })
  expect(read.mock.calls.map(([, signal]) => signal.aborted)).toEqual([true, true])
  expect(result.current.session.tabs.every(tab => !tab.pending && !tab.history.entries.length)).toBe(true)
})

it("keeps an edited unfiltered search unfiltered after Stop over an older scoped result", async () => {
  mount()
  read.mockResolvedValueOnce(results)
  filteredSearch()
  await screen.findByRole("heading", { name: query })
  fireEvent.click(screen.getByTestId("reader-filters"))
  fireEvent.click(button(es.reader.clearFilters))
  const stopped = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(stopped.promise)
  submit("mapas de todo el mundo")
  change("mapas de Europa")
  fireEvent.click(button(es.reader.stop))
  expect(address()).toHaveValue("mapas de Europa")
  read.mockResolvedValueOnce({ kind: "search", query: "mapas de Europa", results: [] })
  fireEvent.submit(address().closest("form")!)
  expect(read.mock.calls[2][0]).toEqual({ kind: "search", value: "mapas de Europa" })
  await act(async () => { stopped.resolve(results) })
  await screen.findByRole("heading", { name: "mapas de Europa" })
})

it.each([["owner", "other-chat"], ["other-owner", "chat"]])("abandons shared pages and selected links on switching to %s/%s", async (owner, chatId) => {
  const { changeScope, onUse } = mount()
  await pinHit()
  const old = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(old.promise)
  fireEvent.click(screen.getByTestId("reader-open-tab"))
  fireEvent.click(screen.getAllByRole("tab")[0])
  compare()
  changeScope(owner, chatId)
  expect(read.mock.calls[1][1].aborted).toBe(true)
  expect(screen.queryByTestId("reader-selection")).toBeNull()
  expect(screen.queryByTestId("reader-comparison")).toBeNull()
  read.mockResolvedValueOnce({ ...article, text: "contenido nuevo" })
  submit(article.url)
  await screen.findByText("contenido nuevo")
  await act(async () => { old.resolve(article) })
  expect(screen.queryByText(article.text)).toBeNull()
  expect(read).toHaveBeenCalledTimes(3)
  expect(onUse).not.toHaveBeenCalled()
})

it.each(["button", "Escape"])("restores the confirmed redirect after canceling a scoped search with %s", async method => {
  const { onInteractive } = mount()
  const pending = Promise.withResolvers<ReaderResponse>()
  read.mockResolvedValueOnce(article).mockReturnValueOnce(pending.promise)
  submit("https://example.org/mapa")
  await screen.findByText(article.title)
  fireEvent.click(button(es.reader.siteAction))
  submit(query)
  const [request, signal] = read.mock.calls[1]
  expect(request).toEqual({ kind: "search", value: query, site })
  expect(button(es.reader.interactive)).toHaveAttribute("title", es.reader.filteredInteractive)
  if (method === "button") fireEvent.click(button(es.reader.stop))
  else fireEvent.keyDown(address(), { key: "Escape" })
  expect(signal.aborted).toBe(true)
  await act(async () => { pending.resolve({ kind: "search", query, site, results: [] }) })
  expect(address()).toHaveValue(article.url)
  expect(screen.getByText(article.title)).toBeVisible()
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith(article.url)
  expect(read).toHaveBeenCalledTimes(2)
})

it.each(["O'Brien/atlas", "O%27Brien/atlas", "mapa/", "Artículo"])("passes the complete validated %s page to Interactive", async path => {
  const { onInteractive } = mount()
  const input = "https://" + site + "/" + path
  const url = new URL(input).href
  read.mockResolvedValueOnce({ ...article, url })
  submit(input)
  await screen.findByText(article.title)
  expect(read).toHaveBeenCalledExactlyOnceWith({ kind: "page", value: url }, expect.anything())
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith(url)
})

it("does not extract a partial address when the complete page is not public", () => {
  const { onInteractive } = mount()
  change("https://atlas.example.org/O'Brien/atlas?token=fixture")
  fireEvent.click(button(es.reader.interactive))
  expect(screen.getByRole("alert")).toHaveTextContent(es.reader.invalid)
  expect(onInteractive).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it.each(["bookmarks", "compare", "find", "shortcut", "toggle", "escape"])("keeps a local scope when hiding filters via %s", async via => {
  const { onInteractive } = mount()
  const term = "usuarios atendidos"
  const host = "lecturas.example.org"
  read.mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.title)
  fireEvent.click(screen.getByTestId("reader-pin"))
  change(term)
  const toggle = screen.getByTestId("reader-filters")
  fireEvent.click(toggle)
  fireEvent.change(screen.getByLabelText(es.reader.siteLabel), { target: { value: host } })
  fireEvent.change(screen.getByLabelText(es.reader.recentLabel), { target: { value: "month" } })
  const escape = () => fireEvent.keyDown(screen.getByTestId("workspace-reader"), { key: "Escape" })
  if (via === "bookmarks") {
    vi.mocked(apiClient.getMemoryLinks).mockResolvedValueOnce({ account: "owner", links: [], truncated: false })
    const storage = vi.spyOn(readerStore, "localReaderCopy").mockResolvedValue(null)
    try {
      fireEvent.click(screen.getByTestId("reader-saved"))
      await screen.findByText(es.reader.linksInfo)
      expect(screen.queryByTestId("reader-scope-notice")).toBeNull()
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "solo guardados" } })
      escape()
    } finally { storage.mockRestore() }
  } else if (via === "compare") {
    compare()
    await screen.findByTestId("passages")
    leaveComparison()
  } else if (via === "toggle") {
    fireEvent.click(toggle)
  } else {
    if (via === "shortcut") fireEvent.keyDown(address(), { ctrlKey: true, key: "f" })
    if (via === "find") fireEvent.click(button(es.reader.find))
    escape()
  }
  expect(address()).toHaveValue(term)
  expect(screen.queryByLabelText(es.reader.siteLabel)).toBeNull()
  expect(screen.getByTestId("reader-filters")).toHaveAttribute("aria-expanded", "false")
  expect(screen.getByTestId("reader-scope-notice")).toHaveTextContent(es.reader.filtersActive)
  expect(button(es.reader.interactive)).toHaveAccessibleDescription(es.reader.filtersActive)
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  expect(read).toHaveBeenCalledTimes(1)
  read.mockResolvedValueOnce({ ...results, query: term, site: host, freshness: "month" })
  fireEvent.click(button(es.reader.go))
  await screen.findByRole("heading", { name: term })
  expect(read.mock.calls[1][0]).toEqual({ kind: "search", value: term, site: host, freshness: "month" })
})

it("prevents a hidden invalid site from silently broadening a search", async () => {
  const { onInteractive } = mount()
  change(query)
  const toggle = screen.getByTestId("reader-filters")
  fireEvent.click(toggle)
  fireEvent.change(screen.getByLabelText(es.reader.siteLabel), { target: { value: "not/a/domain" } })
  fireEvent.click(toggle)
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  fireEvent.click(button(es.reader.go))
  expect(toggle).toHaveAttribute("aria-expanded", "true")
  expect(screen.getByRole("alert")).toHaveTextContent(es.reader.siteInvalid)
  expect(read).not.toHaveBeenCalled()
})

it("keeps a deliberate clear separate from the filters on the displayed result until Go", async () => {
  const { onInteractive } = mount()
  read.mockResolvedValueOnce(results).mockResolvedValueOnce({ kind: "search", query, results: [] })
  filteredSearch()
  await screen.findByRole("heading", { name: query })
  fireEvent.click(screen.getByTestId("reader-filters"))
  fireEvent.click(button(es.reader.clearFilters))
  fireEvent.keyDown(screen.getByLabelText(es.reader.siteLabel), { key: "Escape" })
  expect(address()).toHaveAccessibleDescription(es.reader.filtersCleared)
  expect(screen.getByTestId("reader-applied")).toHaveTextContent(site)
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  expect(read).toHaveBeenCalledTimes(1)
  fireEvent.click(button(es.reader.go))
  await screen.findByRole("heading", { name: query })
  expect(read.mock.calls[1][0]).toEqual({ kind: "search", value: query })
  expect(screen.queryByTestId("reader-applied")).toBeNull()
  expect(screen.queryByTestId("reader-scope-notice")).toBeNull()
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenLastCalledWith("https://www.google.com/search?q=mapas%20solares")
})

it.each(["return", "tab", "chat", "account", "login"])("copies the exact duplicate quotation and checks the destination on %s", async target => {
  const { changeScope } = mount()
  const repeated = "Dato repetido"
  const text = repeated + " / " + repeated
  const offset = text.lastIndexOf(repeated)
  read.mockResolvedValueOnce({ ...article, text })
  submit(article.url)
  await screen.findByText(text)
  fireEvent.click(screen.getByTestId("reader-pin"))
  compare()
  const paragraph = await screen.findByText(text)
  const range = document.createRange()
  range.setStart(paragraph.firstChild!, offset)
  range.setEnd(paragraph.firstChild!, offset + repeated.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent.pointerUp(paragraph)
  fireEvent.click(screen.getByRole("button", { name: /Citar selección/ }))
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  const note = () => within(screen.getByTestId("reader-quote")).getByRole("textbox")
  fireEvent.change(note(), { target: { value: "segunda mención" } })
  leaveComparison()
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  change("borrador dos")
  fireEvent.click(screen.getAllByRole("tab")[0])
  change("borrador uno")
  fireEvent.click(screen.getByTestId("reader-filters"))
  fireEvent.change(screen.getByLabelText(es.reader.siteLabel), { target: { value: "lecturas.example.org" } })
  const pending = Promise.withResolvers<readerStore.LocalCopy>()
  let payload = ""
  const storage = vi.spyOn(readerStore, "localReaderCopy").mockImplementation(async (_scope, request) => {
    if (request.method === "write") {
      payload = request.payload
      return { copy: decodeReaderCopy(payload), revision: "V1" }
    }
    return payload ? pending.promise : null
  })
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true)
  vi.mocked(apiClient.getMemoryLinks).mockResolvedValueOnce({ account: "owner", links: [], truncated: false })
  try {
    await act(async () => { fireEvent.click(screen.getByTestId("reader-saved")) })
    fireEvent.click(button(es.readerCopy.save))
    await screen.findByText(es.readerCopy.saved)
    expect(payload).not.toMatch(/borrador|lecturas\.example\.org/)
    const copy = decodeReaderCopy(payload)
    expect(copy.tabs).toHaveLength(1)
    expect(copy.tabs[0].entry.request).toEqual({ kind: "page", value: article.url })
    expect(copy.book.quotes[0]).toMatchObject({
      reading: { requested: article.url }, index: 0, from: offset, to: offset + repeated.length, note: "segunda mención",
    })
    fireEvent.click(button(es.readerCopy.restore))
    expect(confirm).toHaveBeenLastCalledWith(es.readerCopy.replaceTabs)
    if (target === "tab") fireEvent.click(screen.getAllByRole("tab")[1])
    if (target === "chat") changeScope("owner", "other")
    if (target === "account") changeScope("other", "chat")
    if (target === "login") act(() => invalidateAuthSession())
    await act(async () => pending.resolve({ copy, revision: "V1" }))
    expect(confirm.mock.calls.filter(([message]) => message === es.readerCopy.replaceTabs)).toHaveLength(1)
    if (target === "return") {
      expect(address()).toHaveValue(article.url)
      compare()
      fireEvent.click(screen.getByTestId("open-reading-notes"))
      expect(note()).toHaveValue("segunda mención")
    } else if (target === "tab") {
      expect(address()).toHaveValue("borrador dos")
      expect(screen.getAllByRole("tab")).toHaveLength(2)
    } else if (target === "login") {
      expect(screen.getByText(es.readerCopy.session)).toBeVisible()
    } else {
      expect(address()).toHaveValue("")
      expect(screen.queryByTestId("reader-selection")).toBeNull()
      expect(screen.queryByText(text)).toBeNull()
    }
    expect(read).toHaveBeenCalledTimes(1)
  } finally {
    storage.mockRestore()
    confirm.mockRestore()
    selection.removeAllRanges()
  }
})

it("keeps the browser destination empty for a blank reader and the private saved-links filter", async () => {
  const { onInteractive } = mount()
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  change(article.url)
  vi.mocked(apiClient.getMemoryLinks).mockResolvedValueOnce({ account: "owner", links: [article.url], truncated: false })
  fireEvent.click(screen.getByTestId("reader-saved"))
  await screen.findByText(article.url)
  fireEvent.change(screen.getByRole("searchbox", { name: es.reader.filterLinks }), { target: { value: "example.org" } })
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive.mock.calls).toEqual([[""], [""]])
  expect(read).not.toHaveBeenCalled()
})

it("restores a filtered search and earlier tabs without forwarding or replaying it", async () => {
  const { navigate, reopen } = switchableReader()
  read.mockResolvedValueOnce(article).mockResolvedValueOnce(results)
  submit(article.url)
  await screen.findByText(article.title)
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  filteredSearch()
  await screen.findByRole("heading", { name: query })
  fireEvent.click(button(es.reader.interactive))
  expect(navigate).toHaveBeenCalledExactlyOnceWith("")
  reopen()
  expect(address()).toHaveValue(query)
  expect(address()).toHaveFocus()
  expect(screen.getAllByRole("tab")).toHaveLength(2)
  expect(button(es.reader.interactive)).toHaveAttribute("title", es.reader.filteredInteractive)
  fireEvent.click(screen.getAllByRole("tab")[0])
  expect(address()).toHaveValue(article.url)
  expect(screen.getByText(article.title)).toBeVisible()
  expect(read).toHaveBeenCalledTimes(2)
})

it("does not hand a canceled first query to the interactive browser", async () => {
  const { onInteractive } = mount()
  const pending = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(pending.promise)
  filteredSearch()
  fireEvent.click(button(es.reader.stop))
  await act(async () => { pending.reject(new Error("late failure")) })
  expect(address()).toHaveValue("")
  expect(screen.queryByRole("alert")).toBeNull()
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  expect(read).toHaveBeenCalledTimes(1)
})

it("keeps later input and its scope on Stop, and discards the draft on Escape", async () => {
  const { onInteractive } = mount()
  const pending = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(pending.promise)
  filteredSearch()
  change("mapas solares de junio")
  fireEvent.click(button(es.reader.stop))
  await act(async () => { pending.resolve(results) })
  expect(address()).toHaveValue("mapas solares de junio")
  expect(screen.getByLabelText(es.reader.siteLabel)).toHaveValue(site)
  expect(screen.getByLabelText(es.reader.recentLabel)).toHaveValue("week")
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  const second = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(second.promise)
  submit("mapas solares de junio")
  expect(read.mock.calls[1][0]).toEqual({ ...search, value: "mapas solares de junio" })
  change("descartar")
  fireEvent.keyDown(address(), { key: "Escape" })
  expect(address()).toHaveValue("")
  expect(read.mock.calls[1][1].aborted).toBe(true)
  await act(async () => { second.reject(new Error("late failure")) })
})

it.each(["pending", "timeout", "refresh"])("keeps the edited search local during %s recovery until an explicit submit", async phase => {
  mount()
  const next = "lluvia en junio"
  const host = "lluvia.example.org"
  const waiting = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(waiting.promise)
  filteredSearch()
  if (phase === "pending") change(next)
  if (phase === "refresh") {
    await act(async () => waiting.resolve(results))
    await screen.findByRole("heading", { name: query })
  } else {
    await act(async () => waiting.reject(Object.assign(new Error("timeout"), { status: 504 })))
    await screen.findByText(es.reader.timeout)
  }
  if (phase !== "pending") {
    change(next)
    fireEvent.click(screen.getByTestId("reader-filters"))
    fireEvent.change(screen.getByLabelText(es.reader.siteLabel), { target: { value: host } })
    fireEvent.change(screen.getByLabelText(es.reader.recentLabel), { target: { value: "month" } })
  }
  expect(read).toHaveBeenCalledTimes(1)
  if (phase !== "refresh") expect(button(es.reader.retry)).toHaveAccessibleDescription(es.reader.retryPrevious)
  read.mockResolvedValueOnce(results)
  fireEvent.click(button(phase === "refresh" ? es.reader.reload : es.reader.retry))
  expect(await screen.findByText(es.reader.editsKept)).toHaveAttribute("role", "status")
  expect(address()).toHaveValue(next)
  expect(screen.getByRole("heading", { name: query })).toBeVisible()
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[1][0]).toEqual(search)
  expect(Boolean(read.mock.calls[1][2])).toBe(phase === "refresh")
  if (phase !== "pending") {
    expect(screen.getByLabelText(es.reader.siteLabel)).toHaveValue(host)
    expect(screen.getByLabelText(es.reader.recentLabel)).toHaveValue("month")
  }
  const updated = phase === "pending" ? { site, freshness: "week" as const } : { site: host, freshness: "month" as const }
  read.mockResolvedValueOnce({ ...results, ...updated, query: next })
  fireEvent.click(button(es.reader.go))
  await screen.findByRole("heading", { name: next })
  expect(read.mock.calls[2][0]).toEqual({ kind: "search", value: next, ...updated })
  expect(read.mock.calls[2][2]).toBeFalsy()
  expect(screen.queryByText(es.reader.editsKept)).toBeNull()
})

it("keeps a draft in the original tab across two failures and discards it on an interactive handoff", async () => {
  const { navigate, reopen } = switchableReader()
  const late = Promise.withResolvers<ReaderResponse>()
  const timeout = Object.assign(new Error("timeout"), { status: 504 })
  read.mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout).mockReturnValueOnce(late.promise)
  filteredSearch()
  await screen.findByText(es.reader.timeout)
  expect(button(es.reader.retry)).not.toHaveAttribute("aria-describedby")
  change("revisión local")
  fireEvent.click(button(es.reader.retry))
  await screen.findByText(es.reader.timeout)
  expect(address()).toHaveValue("revisión local")
  fireEvent.click(button(es.reader.retry))
  change("última revisión local")
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  change("otra pestaña")
  await act(async () => late.resolve(results))
  expect(address()).toHaveValue("otra pestaña")
  expect(screen.queryByText(es.reader.editsKept)).toBeNull()
  fireEvent.click(screen.getAllByRole("tab")[0])
  expect(address()).toHaveValue("última revisión local")
  expect(screen.getByText(es.reader.editsKept)).toBeVisible()
  fireEvent.click(button(es.reader.interactive))
  expect(navigate).toHaveBeenCalledExactlyOnceWith("")
  reopen()
  expect(address()).toHaveValue(query)
  expect(screen.queryByText(es.reader.editsKept)).toBeNull()
  expect(read.mock.calls.map(row => row[0])).toEqual([search, search, search])
})

it("retains the failed search scope while refreshing the confirmed page underneath it", async () => {
  const { onInteractive } = mount()
  read.mockResolvedValueOnce(article).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.title)
  filteredSearch()
  await screen.findByRole("alert")
  change("borrador alternativo")
  fireEvent.click(button(es.reader.reload))
  await screen.findByText(article.title)
  expect(address()).toHaveValue("borrador alternativo")
  expect(screen.getByLabelText(es.reader.siteLabel)).toHaveValue(site)
  expect(screen.getByLabelText(es.reader.recentLabel)).toHaveValue("week")
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  expect(read.mock.calls.map(row => row[0])).toEqual([{ kind: "page", value: article.url }, search, { kind: "page", value: article.url }])
  expect(read.mock.calls[2][2]).toBeFalsy()
})

it("keeps an edited filter on Stop without committing or automatically retrying it", async () => {
  mount()
  const late = Promise.withResolvers<ReaderResponse>()
  read.mockRejectedValueOnce(new Error("offline")).mockReturnValueOnce(late.promise)
  filteredSearch()
  await screen.findByRole("alert")
  fireEvent.click(screen.getByTestId("reader-filters"))
  fireEvent.change(screen.getByLabelText(es.reader.siteLabel), { target: { value: "agua.example.org" } })
  fireEvent.click(button(es.reader.retry))
  fireEvent.click(button(es.reader.stop))
  expect(read.mock.calls[1][1].aborted).toBe(true)
  await act(async () => late.resolve(results))
  expect(address()).toHaveValue(query)
  expect(screen.getByLabelText(es.reader.siteLabel)).toHaveValue("agua.example.org")
  expect(screen.queryByRole("heading", { name: query })).toBeNull()
  expect(read.mock.calls.map(row => row[0])).toEqual([search, search])
})

it("keeps timed-out queries scoped after editing filters until a new unfiltered search is submitted", async () => {
  const { onInteractive } = mount()
  read.mockRejectedValueOnce(Object.assign(new Error("timeout"), { status: 504 }))
  filteredSearch()
  await screen.findByText(es.reader.timeout)
  fireEvent.click(screen.getByTestId("reader-filters"))
  fireEvent.click(button(es.reader.clearFilters))
  expect(button(es.reader.interactive)).toHaveAttribute("title", es.reader.filteredInteractive)
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenCalledExactlyOnceWith("")
  read.mockResolvedValueOnce(results)
  fireEvent.click(button(es.reader.retry))
  await screen.findByRole("heading", { name: query })
  expect(read.mock.calls[1][0]).toEqual(search)
  expect(screen.getByLabelText(es.reader.siteLabel)).toHaveValue("")
  expect(screen.getByLabelText(es.reader.recentLabel)).toHaveValue("")
  expect(button(es.reader.clearFilters)).toBeDisabled()
  expect(button(es.reader.interactive)).toHaveAttribute("title", es.reader.filteredInteractive)
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive.mock.calls).toEqual([[""], [""]])
  read.mockResolvedValueOnce({ kind: "search", query, results: [] })
  submit(query)
  await screen.findByRole("heading", { name: query })
  expect(read.mock.calls[2][0]).toEqual({ kind: "search", value: query })
  fireEvent.click(button(es.reader.interactive))
  expect(onInteractive).toHaveBeenLastCalledWith("https://www.google.com/search?q=mapas%20solares")
})

it.each([["owner", "other-chat"], ["other-owner", "chat"]])("isolates pending searches after switching to %s/%s", async (owner, chatId) => {
  const { changeScope, onInteractive } = mount()
  const old = Promise.withResolvers<ReaderResponse>()
  const next = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
  filteredSearch()
  changeScope(owner, chatId)
  expect(read.mock.calls[0][1].aborted).toBe(true)
  expect(address()).toHaveValue("")
  submit("otra búsqueda")
  await act(async () => { old.resolve(results) })
  expect(screen.queryByRole("heading", { name: query })).toBeNull()
  expect(address()).toHaveValue("otra búsqueda")
  expect(read.mock.calls[1][0]).toEqual({ kind: "search", value: "otra búsqueda" })
  await act(async () => { next.resolve({ kind: "search", query: "otra búsqueda", results: [] }) })
  expect(screen.getByRole("heading", { name: "otra búsqueda" })).toBeVisible()
  expect(onInteractive).not.toHaveBeenCalled()
})

it("restores saved entries passively and ignores late responses from the replaced tabs", async () => {
  const old = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(old.promise)
  const { result } = renderHook(useReaderTabs)
  act(() => { void result.current.open(search) })
  const previous = result.current.tab.id
  const saved = { request: { kind: "page" as const, value: article.url }, data: article, savedAt: Date.now() }
  act(() => { expect(result.current.restore([saved], 0)).toBe(true) })
  await act(async () => { old.resolve(results) })
  expect(result.current.tab.id).not.toBe(previous)
  expect(result.current.tab.address).toBe(article.url)
  expect(result.current.tab.history.entries).toEqual([saved])
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][1].aborted).toBe(true)
})

it("retains a result's redirect during concurrent searches, history navigation, quoting and account changes", async () => {
  const { onAsk, onUse, changeScope } = mount()
  const searches = ["mareas", "bosques", "lluvia"]
  const pending = searches.map(() => Promise.withResolvers<ReaderResponse>())
  for (const [i, name] of searches.entries()) {
    if (i) fireEvent.click(screen.getByTestId("reader-new-tab"))
    read.mockReturnValueOnce(pending[i].promise)
    submit(name)
  }
  expect(read.mock.calls.map(([item]) => item.value)).toEqual(searches)
  const found = (i: number) => ({ kind: "search" as const, query: searches[i], results: [{ ...hit, title: "Datos de " + searches[i] }] })
  await act(async () => { pending[1].resolve(found(1)); pending[0].resolve(found(0)) })
  fireEvent.click(screen.getAllByRole("tab")[0])
  fireEvent.click(screen.getByTestId("reader-pin"))
  const page = { ...article, domain: "datos.example.org", url: "https://datos.example.org/enero", text: "Edición de enero" }
  read.mockResolvedValueOnce(page)
  fireEvent.click(button("Datos de mareas"))
  await screen.findByText(page.text)
  fireEvent.click(button(es.reader.back))
  expect(address()).toHaveValue(searches[0])
  fireEvent.click(button(es.reader.forward))
  await act(async () => { pending[2].resolve(found(2)) })
  expect(address()).toHaveValue(page.url)
  expect(screen.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
  fireEvent.click(screen.getByTestId("reader-use-list"))
  expect(onUse).toHaveBeenCalledExactlyOnceWith([hit.url])
  // A mutable redirect would return a different edition if requested again.
  read.mockResolvedValueOnce({ ...page, url: "https://datos.example.org/febrero", text: "Edición de febrero" })
  compare()
  const column = await screen.findByTestId("comparison-page")
  expect(column).toHaveTextContent(hit.url)
  expect(column).toHaveTextContent(page.url)
  expect(column).toHaveTextContent(page.text)
  fireEvent.click(within(column).getByRole("button", { name: "Citar pasaje 1" }))
  fireEvent.click(screen.getByTestId("open-reading-notes"))
  fireEvent.click(screen.getByTestId("ask-about-excerpts"))
  const inquiry = within(screen.getByTestId("reader-inquiry"))
  fireEvent.click(inquiry.getByRole("checkbox"))
  fireEvent.change(inquiry.getByRole("textbox"), { target: { value: "Resume la edición elegida" } })
  fireEvent.click(inquiry.getByTestId("inquiry-send"))
  expect(onAsk).toHaveBeenCalledOnce()
  const [{ prompt }, reviewed] = onAsk.mock.calls[0]
  expect(parseReadingQuestion(prompt)?.excerpts).toEqual([
    { id: "C1", domain: page.domain, passage: 1, text: page.text, partial: false },
  ])
  expect(reviewed.book.readings[0]).toMatchObject({ requested: hit.url, url: page.url })
  expect(read).toHaveBeenCalledTimes(4)
  changeScope("owner", "other")
  expect(screen.queryByTestId("reader-selection")).toBeNull()
  expect(screen.queryAllByRole("tab")).toHaveLength(0)
  expect(address()).toHaveValue("")
})

it.each([false, true])("compares two offline tabs at the same destination by selected origin (direct link %s)", async direct => {
  const origins = ["?mes=1", "?mes=2"].map(suffix => ({ ...hit, url: hit.url + suffix }))
  const url = "https://atlas.example.org/final"
  const selected = direct ? [...origins, { ...hit, url }] : origins
  const texts = ["Informe de enero", "Informe de febrero"]
  const session = resumeReading(newReaderSession(), origins.map(({ url: redirectedFrom }, i) => ({
    request: { kind: "page", value: url }, data: { ...article, url, text: texts[i] },
    readAt: Date.now() - 2 + i, redirectedFrom,
  })), 1)
  const { data } = encodeReaderCopy(session, selected, freshNotebook(), new WeakMap())
  const storage = vi.spyOn(readerStore, "localReaderCopy").mockImplementation(async () =>
    ({ revision: "saved", copy: decodeReaderCopy(data) }))
  const links = vi.mocked(apiClient.getMemoryLinks).mockRejectedValueOnce(new Error("offline"))
  read.mockRejectedValue(new Error("offline"))
  try {
    const { onAsk, onUse } = mount()
    await act(async () => { fireEvent.click(screen.getByTestId("reader-saved")) })
    await act(async () => { fireEvent.click(button(es.readerCopy.restore)) })
    expect(address()).toHaveValue(url)
    expect(screen.getByText(texts[1])).toBeVisible()
    expect(screen.getByTestId("reader-pin")).toHaveAttribute("aria-pressed", "true")
    expect(read).not.toHaveBeenCalled()
    compare()
    await act(async () => {})
    const pages = screen.getAllByTestId("comparison-page")
    expect(read.mock.calls.map(([request]) => request.value)).toEqual(direct ? [url] : [])
    for (const [i, source] of origins.entries()) {
      expect(pages[i]).toHaveTextContent(source.url)
      expect(pages[i]).toHaveTextContent(texts[i])
      expect(pages[i]).not.toHaveTextContent(texts[1 - i])
    }
    if (direct) expect(pages[2]).not.toHaveTextContent(/Informe de enero|Informe de febrero/)
    expect(onAsk).not.toHaveBeenCalled()
    expect(onUse).not.toHaveBeenCalled()
  } finally {
    links.mockReset()
    storage.mockRestore()
  }
})

it("keeps the latest exact request for each of two redirects to one destination", async () => {
  mount()
  const origins = ["?mes=1", "?mes=2"].map(suffix => ({ ...hit, url: hit.url + suffix }))
  read.mockResolvedValueOnce({ ...results, results: origins })
  filteredSearch()
  for (const pin of await screen.findAllByTestId("reader-pin")) fireEvent.click(pin)
  const final = { ...article, url: "https://archivo.example.org/informe", domain: "archivo.example.org" }
  for (const [i, text] of [[0, "Enero inicial"], [1, "Febrero definitivo"], [0, "Enero revisado"]] as const) {
    read.mockResolvedValueOnce({ ...final, text })
    submit(origins[i].url)
    await screen.findByText(text)
    expect(address()).toHaveValue(final.url)
  }
  fireEvent.click(button(es.reader.back))
  expect(screen.getByText("Febrero definitivo")).toBeVisible()
  fireEvent.click(button(es.reader.forward))
  expect(screen.getByText("Enero revisado")).toBeVisible()
  compare()
  const [january, february] = screen.getAllByTestId("comparison-page")
  expect(january).toHaveTextContent(origins[0].url)
  expect(january).toHaveTextContent("Enero revisado")
  expect(february).toHaveTextContent(origins[1].url)
  expect(february).toHaveTextContent("Febrero definitivo")
  expect(read).toHaveBeenCalledTimes(4)
})

async function pauseSavingLink() {
  const panel = switchableReader()
  read.mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.text)
  const receipt = { entry: { text: article.url, category: "work" } }
  const pending = Promise.withResolvers<typeof receipt>()
  const save = vi.mocked(apiClient.addMemoryEntry).mockReset().mockReturnValueOnce(pending.promise)
  const status = vi.mocked(apiClient.getMemoryStatus).mockReset().mockResolvedValue({ stats: { total: 1 } })
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  try { fireEvent.click(button(es.reader.remember)) } finally { consent.mockRestore() }
  expect(save).toHaveBeenCalledExactlyOnceWith(article.url, "work", "demo")
  expect(button(es.reader.remember)).toHaveAttribute("aria-disabled", "true")
  fireEvent.click(button(es.reader.interactive))
  expect(panel.navigate).toHaveBeenCalledExactlyOnceWith(article.url)
  expect(screen.queryByTestId("workspace-reader")).toBeNull()
  return { panel, save, status, receipt, pending }
}

it.each(["before", "after"])("keeps a single save when its receipt arrives %s returning from Interactive", async when => {
  const { panel, save, status, receipt, pending } = await pauseSavingLink()
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  try {
    if (when === "before") await act(async () => { pending.resolve(receipt) })
    panel.reopen()
    expect(screen.getByText(article.text)).toBeVisible()
    if (when === "after") {
      const saving = button(es.reader.remember)
      expect(saving).toHaveAttribute("aria-disabled", "true")
      fireEvent.click(saving)
      expect(status).not.toHaveBeenCalled()
      await act(async () => { pending.resolve(receipt) })
    }
    const saved = button(es.reader.saved)
    expect(saved).toHaveAttribute("aria-disabled", "true")
    fireEvent.click(saved)
    expect(consent).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledOnce()
    expect(status).toHaveBeenCalledExactlyOnceWith("demo")
    expect(read).toHaveBeenCalledOnce()
    expect(panel.insert).not.toHaveBeenCalled()
  } finally { consent.mockRestore() }
})

it("reports a failed save on return and retries only after a new confirmation", async () => {
  const { panel, save, status, receipt, pending } = await pauseSavingLink()
  await act(async () => { pending.reject(new Error("offline")) })
  panel.reopen()
  expect(screen.getByRole("alert")).toHaveTextContent(es.reader.saveFailed)
  expect(save).toHaveBeenCalledOnce()
  expect(status).not.toHaveBeenCalled()
  save.mockResolvedValueOnce(receipt)
  const consent = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true)
  try {
    fireEvent.click(button(es.reader.remember))
    expect(save).toHaveBeenCalledOnce()
    fireEvent.click(button(es.reader.remember))
    await screen.findByRole("button", { name: es.reader.saved })
    expect(save.mock.calls).toEqual(Array(2).fill([article.url, "work", "demo"]))
    expect(consent).toHaveBeenCalledTimes(2)
    expect(status).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
  } finally { consent.mockRestore() }
})

it("supersedes the GET started on return only after a successful save from before the handoff", async () => {
  const { panel, receipt, pending, save } = await pauseSavingLink()
  const stale = Promise.withResolvers<{ account: string; links: string[]; truncated: boolean }>()
  const links = vi.mocked(apiClient.getMemoryLinks).mockReset().mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce({ account: "demo", links: [article.url], truncated: false })
  panel.reopen()
  fireEvent.click(screen.getByTestId("reader-saved"))
  const filter = screen.getByRole("searchbox")
  fireEvent.change(filter, { target: { value: "atlas" } })
  expect(links).toHaveBeenCalledOnce()
  await act(async () => { pending.resolve(receipt) })
  expect(links.mock.calls[0][0].aborted).toBe(true)
  await act(async () => { stale.resolve({ account: "demo", links: [], truncated: false }) })
  expect(filter).toHaveValue("atlas")
  expect(screen.getByTestId("reader-saved-open")).toHaveTextContent(article.url)
  expect(links).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByTestId("reader-saved"))
  expect(button(es.reader.saved)).toHaveAttribute("aria-disabled", "true")
  expect(save).toHaveBeenCalledOnce()
})

it.each(["owner", "chat", "session", "close"])("drops a late save after %s change on the same page", async kind => {
  const { panel, save, pending, receipt, status } = await pauseSavingLink()
  if (kind === "session") act(() => invalidateAuthSession())
  else if (kind === "close") {
    panel.reopen()
    fireEvent.click(button(es.reader.close))
  } else {
    panel.switchTo(kind === "owner" ? "other" : "demo", kind === "chat" ? "next" : "sample")
    panel.switchTo("demo", "sample")
  }
  panel.reopen()
  expect(address()).toHaveValue("")
  read.mockResolvedValueOnce(article)
  submit(article.url)
  await screen.findByText(article.text)
  await act(async () => { pending.resolve(receipt) })
  expect(button(es.reader.remember)).toHaveAttribute("aria-disabled", "false")
  expect(screen.queryByRole("button", { name: es.reader.saved })).toBeNull()
  expect(save).toHaveBeenCalledOnce()
  if (kind === "session") expect(status).not.toHaveBeenCalled()
  expect(read).toHaveBeenCalledTimes(2)
})

it("keeps one save across navigation, verifies the effective URL and retries only after a failed confirmation", async () => {
  mount()
  await pinHit()
  const final = { ...article, url: "https://campo.example.org/informe?mes=6", domain: "campo.example.org" }
  read.mockResolvedValueOnce(final)
  fireEvent.click(button(hit.title))
  await screen.findByText(final.text)
  const pending = Promise.withResolvers<{ entry: { text: string; category: string } }>()
  const save = vi.mocked(apiClient.addMemoryEntry).mockReset().mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ entry: { text: final.url, category: "work" } })
  const status = vi.mocked(apiClient.getMemoryStatus).mockReset().mockResolvedValue({ stats: { total: 1 } })
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  try {
    fireEvent.click(button(es.reader.remember))
    fireEvent.click(screen.getByTestId("reader-new-tab"))
    fireEvent.click(screen.getAllByRole("tab")[0])
    fireEvent.click(button(es.reader.back))
    fireEvent.click(button(es.reader.forward))
    const saving = button(es.reader.remember)
    expect(saving).toHaveAttribute("aria-disabled", "true")
    fireEvent.click(saving)
    expect(consent).toHaveBeenCalledExactlyOnceWith(es.reader.memoryPrompt + "\n\n" + final.url)
    expect(save).toHaveBeenCalledExactlyOnceWith(final.url, "work", "owner")
    await act(async () => { pending.resolve({ entry: { text: hit.url, category: "work" } }) })
    expect(screen.getByRole("alert")).toHaveTextContent(es.reader.saveFailed)
    expect(status).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledOnce()
    fireEvent.click(button(es.reader.remember))
    expect(await screen.findByRole("button", { name: es.reader.saved })).toHaveAttribute("aria-disabled", "true")
    expect(save.mock.calls).toEqual(Array(2).fill([final.url, "work", "owner"]))
    expect(status).toHaveBeenCalledExactlyOnceWith("owner")
  } finally { consent.mockRestore() }
})

it("supersedes a stale saved-links request after a confirmed write without discarding the filter", async () => {
  mount()
  await pinHit()
  const previous = Promise.withResolvers<{ links: string[]; account: string; truncated: boolean }>()
  const links = vi.mocked(apiClient.getMemoryLinks).mockReset().mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({ links: [hit.url], account: "owner", truncated: false })
  const pending = Promise.withResolvers<{ entry: { text: string; category: string } }>()
  const save = vi.mocked(apiClient.addMemoryEntry).mockReset().mockReturnValueOnce(pending.promise)
  vi.mocked(apiClient.getMemoryStatus).mockResolvedValue({ stats: { total: 1 } })
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  try { fireEvent.click(button(es.reader.remember)) } finally { consent.mockRestore() }
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  fireEvent.click(screen.getByTestId("reader-saved"))
  const filter = screen.getByRole("searchbox")
  fireEvent.change(filter, { target: { value: "atlas" } })
  expect(links).toHaveBeenCalledOnce()
  await act(async () => { pending.resolve({ entry: { text: hit.url, category: "work" } }) })
  expect(links.mock.calls[0][0].aborted).toBe(true)
  await act(async () => { previous.resolve({ links: [], account: "owner", truncated: false }) })
  expect(links.mock.calls.map(([, confirm, owner]) => [confirm, owner])).toEqual([[true, "owner"], [true, "owner"]])
  expect(screen.getByRole("searchbox")).toHaveValue("atlas")
  expect(screen.getByTestId("reader-saved-open")).toHaveTextContent(hit.url)
  expect(save).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
})

it("leaves a new account and chat untouched when searches, pages, links and an old memory write finish", async () => {
  const { changeScope, onUse, onAsk } = mount()
  await pinHit()
  const pending = Promise.withResolvers<{ entry: { text: string; category: string } }>()
  const save = vi.mocked(apiClient.addMemoryEntry).mockReset().mockReturnValueOnce(pending.promise)
  const status = vi.mocked(apiClient.getMemoryStatus).mockReset()
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  try { fireEvent.click(button(es.reader.remember)) } finally { consent.mockRestore() }
  const page = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(page.promise)
  fireEvent.click(button(hit.title))
  fireEvent.click(screen.getByTestId("reader-new-tab"))
  const previous = Promise.withResolvers<{ links: string[]; account: string; truncated: boolean }>()
  const other = "https://otra.example.org/ciencia"
  const links = vi.mocked(apiClient.getMemoryLinks).mockReset().mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({ links: [other], account: "new", truncated: false })
  fireEvent.click(screen.getByTestId("reader-saved"))
  changeScope("owner", "other-chat")
  expect(read.mock.calls[1][1].aborted).toBe(true)
  expect(links.mock.calls[0][0].aborted).toBe(true)
  const lookup = Promise.withResolvers<ReaderResponse>()
  read.mockReturnValueOnce(lookup.promise)
  filteredSearch()
  act(() => invalidateAuthSession())
  changeScope("new", "other-chat")
  expect(read.mock.calls[2][1].aborted).toBe(true)
  fireEvent.click(screen.getByTestId("reader-saved"))
  await screen.findByTestId("reader-saved-open")
  await act(async () => {
    page.resolve(article)
    lookup.resolve(results)
    previous.resolve({ links: [hit.url], account: "owner", truncated: false })
    pending.resolve({ entry: { text: hit.url, category: "work" } })
  })
  expect(screen.getByTestId("reader-saved-open")).toHaveTextContent(other)
  expect(document.body.textContent).not.toContain(site)
  expect(links.mock.calls.map(([, , owner]) => owner)).toEqual(["owner", "new"])
  expect(screen.queryByTestId("reader-selection")).toBeNull()
  expect(read).toHaveBeenCalledTimes(3)
  expect(save).toHaveBeenCalledExactlyOnceWith(hit.url, "work", "owner")
  expect(status).not.toHaveBeenCalled()
  expect(onUse).not.toHaveBeenCalled()
  expect(onAsk).not.toHaveBeenCalled()
})

it("shows the chosen redirect capture above a newer visit until the user selects the new page", async () => {
  const { onUse } = mount()
  await pinHit()
  const final = { ...article, url: "https://archivo.example.org/mapa", domain: "archivo.example.org", title: "Enero" }
  read.mockResolvedValueOnce(final).mockResolvedValueOnce({ ...final, title: "Febrero", text: "Mapa corregido" })
  fireEvent.click(button(hit.title))
  await screen.findByText(final.text)
  compare()
  expect(await screen.findByTestId("passages")).toHaveTextContent(final.text)
  leaveComparison()
  submit(hit.url)
  await screen.findByText("Mapa corregido")
  expect(screen.getByTestId("reader-held-version")).toHaveTextContent("Enero")
  const changes = screen.getByTestId("reader-changes")
  fireEvent.click(within(changes).getByText(es.reader.compareTab))
  await within(changes).findByText("Diferencia 1 de 1")
  expect(changes.querySelector("[data-side=before]")).toHaveTextContent(final.text)
  expect(changes.querySelector("[data-side=after]")).toHaveTextContent("Mapa corregido")
  fireEvent.click(screen.getByTestId("reader-pin"))
  expect(screen.queryByTestId("reader-selection")).toBeNull()
  fireEvent.click(screen.getByTestId("reader-pin"))
  fireEvent.click(screen.getByTestId("reader-use-list"))
  expect(onUse).toHaveBeenCalledExactlyOnceWith([final.url])
  compare()
  expect(await screen.findByTestId("passages")).toHaveTextContent("Mapa corregido")
  expect(read).toHaveBeenCalledTimes(3)
})

it("allows re-saving a forgotten link only after a full same-account view confirms its absence", async () => {
  mount()
  await pinHit()
  const save = vi.mocked(apiClient.addMemoryEntry).mockReset().mockResolvedValue({ entry: { text: hit.url, category: "work" } })
  vi.mocked(apiClient.getMemoryStatus).mockResolvedValue({ stats: { total: 1 } })
  const links = vi.mocked(apiClient.getMemoryLinks).mockReset()
  const consent = vi.spyOn(window, "confirm").mockReturnValue(true)
  try {
    fireEvent.click(button(es.reader.remember))
    await screen.findByRole("button", { name: es.reader.saved })
    for (const [account, truncated] of [["other", false], ["owner", true], ["owner", false]] as const) {
      links.mockResolvedValueOnce({ links: [], account, truncated })
      fireEvent.click(screen.getByTestId("reader-saved"))
      await act(async () => {})
      fireEvent.click(screen.getByTestId("reader-saved"))
      if (account !== "owner" || truncated) expect(button(es.reader.saved)).toHaveAttribute("aria-disabled", "true")
    }
    expect(save).toHaveBeenCalledOnce()
    expect(button(es.reader.remember)).toHaveAttribute("aria-disabled", "false")
    fireEvent.click(button(es.reader.remember))
    await screen.findByRole("button", { name: es.reader.saved })
    expect(consent).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenCalledTimes(2)
    expect(links).toHaveBeenCalledTimes(3)
  } finally { consent.mockRestore() }
})

it("refreshes only the visible destination, preserving the redirect without adding a history step", async () => {
  mount()
  await pinHit()
  const final = { ...article, url: "https://archivo.example.org/equipo?zona=1", domain: "archivo.example.org" }
  read.mockResolvedValueOnce(final).mockResolvedValueOnce({ ...final, text: "Medición actualizada" })
  fireEvent.click(button(hit.title))
  await screen.findByText(final.text)
  fireEvent.click(button(es.reader.reload))
  await screen.findByText("Medición actualizada")
  expect(read.mock.calls.slice(1).map(([input, , refresh]) => [input.value, refresh])).toEqual([
    [hit.url, undefined], [final.url, undefined],
  ])
  fireEvent.click(button(es.reader.back))
  expect(address()).toHaveValue(query)
  fireEvent.click(button(es.reader.forward))
  compare()
  expect(await screen.findByTestId("passages")).toHaveTextContent("Medición actualizada")
  expect(screen.getByTestId("comparison-page")).toHaveTextContent(hit.url)
  expect(read).toHaveBeenCalledTimes(3)
})
