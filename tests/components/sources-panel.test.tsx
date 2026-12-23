import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { SourcesPanel } from "@/components/sources-panel"
import { SourcesChip } from "@/components/SourcesChip"
import { createWordClipboardPayloadFromSelection } from "@/lib/rich-clipboard"
import { NextIntlClientProvider } from "next-intl"
import es from "@/messages/es.json"
import { useSourcesPanel } from "@/components/chat/use-sources-panel"
import { mergeChatPreservingUserMessages } from "@/lib/message-preservation"
import { authenticatedFetch, invalidateAuthSession } from "@/lib/authenticated-fetch"
import type { Message } from "@/lib/chat-context-integrated"

const transport = vi.fn<typeof fetch>()
beforeEach(() => {
  transport.mockReset()
  vi.stubGlobal("fetch", transport)
  vi.spyOn(authenticatedFetch.csrfManager, "getToken").mockResolvedValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function answer(chatId: string, name: string, id = "msg", turn = "turn"): Message {
  return {
    id, role: "ASSISTANT", chatId, content: "Respuesta", timestamp: "2026-01-01T00:00:00.000Z",
    metadata: JSON.stringify({
      idempotencyKey: turn,
      webSources: [{ title: "Fuente " + name, url: "https://example.org/" + name }],
      webSearchMeta: { query: "Consulta " + name },
      memory: [{ id: "same-id", fact: "Recuerdo " + name }],
    }),
  }
}
function conversation(id: string, messages = [answer(id, id)], userId = "test") {
  return { id, messages, userId }
}

function mount(initial = conversation("A")) {
  let controller!: ReturnType<typeof useSourcesPanel>
  const edit = vi.fn()
  function Harness({ owner, chat }: { owner: string; chat: ReturnType<typeof conversation> }) {
    controller = useSourcesPanel(owner, chat)
    const panel = controller.data
    if (!panel) return null
    return <NextIntlClientProvider locale="es" messages={es}>
      <SourcesPanel key={panel.key} sources={panel.sources} activity={panel.activity} memory={panel.memory}
        onResumeSearch={controller.readSearch ? () => {
          const query = controller.readSearch?.()
          if (query) edit(query)
        } : undefined}
        memoryMeta={panel.memoryMeta} onClose={controller.dismiss} browsing={Boolean(panel.visit)} onBrowse={controller.visit} />
    </NextIntlClientProvider>
  }
  const view = render(<Harness owner="test" chat={initial} />)
  return {
    edit, unmount: view.unmount,
    latest: () => controller,
    open(id = "msg") {
      let opened = false
      act(() => { opened = controller.open(id) })
      return opened
    },
    change(chat: ReturnType<typeof conversation>, owner = "test") {
      view.rerender(<Harness owner={owner} chat={chat} />)
    },
  }
}

function visible(name: string) {
  expect(screen.getByText("Fuente " + name)).toBeVisible()
  expect(screen.getByText("Recuerdo " + name)).toBeVisible()
  expect(screen.getByText("Consulta " + name, { exact: false })).toBeVisible()
}
const forget = () => screen.getByRole("button", { name: "Olvidar este dato" })

function publicSearch(query = "Busca en la web el clima de hoy en Trujillo site:datos.example.org") {
  const metadata = {
    idempotencyKey: "turn-123",
    webSources: [{ title: "Datos", url: "https://datos.example.org/hoy", contextIncluded: true }],
    webSearchMeta: { query, provider: "free:aggregate:1" },
    memory: [{ id: "note", fact: "Mi nota privada" }],
  }
  const reply: Message = { ...answer("A", "A"), metadata: JSON.stringify(metadata) }
  const request: Message = { ...reply, role: "USER", id: "question", content: query, metadata }
  return { query, request, reply, metadata }
}

const resumeButton = () => screen.queryByRole("button", { name: "Retomar búsqueda" })

it("offers only the original public query of a persisted pair, locally and without its memory", () => {
  const { request, reply, query } = publicSearch()
  const view = mount(conversation("A", [request, reply]))
  expect(view.open()).toBe(true)
  expect(screen.getByText("Mi nota privada")).toBeVisible()
  expect(resumeButton()).toBeVisible()
  fireEvent.click(resumeButton()!)
  expect(view.edit.mock.calls).toEqual([[query]])
  expect(transport).not.toHaveBeenCalled()
})

it("returns from a citation to the selected search, never another question in the same chat", () => {
  const { query, request, reply } = publicSearch()
  const other = publicSearch("¿Y mañana en Cusco?")
  const second = { ...other.metadata, idempotencyKey: "different" }
  const view = mount(conversation("A", [request, reply, { ...other.request, id: "q2", metadata: second },
    { ...other.reply, id: "a2", metadata: second }]))
  view.open()
  const first = view.latest()
  const open = screen.getByTestId("browse-citation")
  fireEvent.click(open)
  expect(view.latest().readSearch).toBeUndefined()
  expect(resumeButton()).toBeNull()
  act(() => view.latest().returnToSources())
  expect(first.readSearch?.()).toBeUndefined()
  expect(open).toHaveFocus()
  fireEvent.click(resumeButton()!)
  view.open("a2")
  fireEvent.click(resumeButton()!)
  expect(view.edit.mock.calls).toEqual([[query], [other.query]])
  expect(transport).not.toHaveBeenCalled()
})

it("displays references without offering to move text out of special or unbound conversations", () => {
  const { request, reply } = publicSearch()
  const chat = conversation("A", [request, reply])
  const view = mount(chat)
  for (const fields of [{ userId: "" }, { projectId: "project" }, { customGptId: "gpt" }, { isShared: true },
    { originalShareId: "import" }, { coworkWorkspaceId: "team" }, { isWordConnectorChat: true }, { isExcelConnectorChat: true }]) {
    view.change({ ...chat, ...fields })
    expect(view.open()).toBe(true)
    expect(screen.getByRole("link", { name: /Datos/ })).toBeVisible()
    expect(resumeButton()).toBeNull()
  }
  const id = "temp-chat-B"
  view.change(conversation(id, chat.messages.map(row => ({ ...row, chatId: id }))))
  expect(view.open()).toBe(true)
  expect(screen.getByText("Datos")).toBeVisible()
  expect(resumeButton()).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})

it.each(["account", "chat", "session", "message", "closed", "unmount", "browsing", "revision"])(
  "rejects a detached resume callback after %s", reason => {
    const { request, reply } = publicSearch()
    const chat = conversation("A", [request, reply, answer("A", "B", "other", "next")])
    const view = mount(chat)
    view.open()
    const read = view.latest().readSearch!
    expect(read()).toBe(request.content)
    if (reason === "account") view.change({ ...chat, userId: "second" }, "second")
    if (reason === "chat") view.change(conversation("B"))
    if (reason === "session") act(() => { invalidateAuthSession() })
    if (reason === "message") view.open("other")
    if (reason === "closed") act(() => view.latest().dismiss())
    if (reason === "unmount") view.unmount()
    if (reason === "browsing") fireEvent.click(screen.getByTestId("browse-citation"))
    if (reason === "revision") {
      const next = publicSearch("Busca en la web el clima de mañana en Cusco")
      view.change(conversation("A", [next.request, next.reply]))
      expect(view.latest().readSearch?.()).toBe(next.query)
    }
    expect(read()).toBeUndefined()
    expect(transport).not.toHaveBeenCalled()
  })

it("keeps sources readable without reusing drafts from incomplete, special, or unconfirmed turns", () => {
  const { request, reply, metadata } = publicSearch()
  const { webSearchMeta, webSources } = metadata
  const meta = (fields: Record<string, unknown>): Message => ({ ...reply, metadata: { ...metadata, ...fields } })
  const pairs: Message[][] = [
    [reply], [{ ...request, id: "msg-user-A-1" }, reply], [{ ...request, chatId: "B" }, reply],
    [{ ...request, files: [{ id: "file" }] }, reply], [{ ...request, content: "Mi otro texto" }, reply],
    [{ ...request, metadata: { idempotencyKey: "other" } }, reply],
    [request, meta({ idempotencyKey: null })], [request, meta({ stoppedByUser: true })],
    [request, meta({ source: "agentic-search" })], [request, meta({ source: "agent-task" })],
    [request, meta({ webSearchMeta: { ...webSearchMeta, provider: "web_fetch" } })],
    [request, meta({ webSearchMeta: { ...webSearchMeta, provider: "web_search" } })],
    [request, meta({ webSearchMeta: { ...webSearchMeta, provider: "unknown" } })],
    [request, meta({ webSources: [{ ...webSources[0], contextIncluded: false }] })],
    [request, meta({ webSources: [{ ...webSources[0], urlWithheld: true }] })],
    [request, meta({ webSources: [{ ...webSources[0], readerIndex: 1 }] })],
    [request, meta({ webSources: [{ ...webSources[0], url: "https://datos.example.org/login" }] })],
    [request, { ...reply, sources: [{ ...webSources[0], url: "https://datos.example.org/otra" }] }],
    [request, { ...reply, sources: [{ ...webSources[0], snippet: "Resumen cambiado" }] }],
    [request, { ...reply, searchActivity: { ...webSearchMeta, query: "Nueva" } }],
  ]
  for (const query of ["a".repeat(200), "/buscar clima", "@equipo clima", "solo con lo anterior",
    "Busca cifras en esta página", "Busca https://datos.example.org", "Busca mi cuenta en localhost",
    "Crea una imagen de la lluvia", "Genera un video de la lluvia", "Abre el navegador y busca el clima"]) {
    const pair = publicSearch(query)
    pairs.push([pair.request, pair.reply])
  }
  const view = mount()
  for (const messages of pairs) {
    view.change(conversation("A", messages))
    expect(view.open()).toBe(true)
    expect(screen.getByText("Datos")).toBeVisible()
    expect(resumeButton()).toBeNull()
    expect(view.latest().readSearch).toBeUndefined()
  }
  expect(transport).not.toHaveBeenCalled()
})

it("browses a live citation once and restores focus and content on return", () => {
  const view = mount()
  expect(view.open()).toBe(true)
  const before = view.latest()
  const button = screen.getByRole("button", { name: "Abrir fuente 1 en el navegador" })
  const link = screen.getByRole("link", { name: /Fuente A/ })
  expect(link).toHaveAttribute("href", "https://example.org/A")
  expect(link).toHaveAttribute("target", "_blank")
  expect(before.visit(0, "https://example.org/wrong")).toBe(false)
  expect(before.visit(2, "https://example.org/A")).toBe(false)
  fireEvent.click(button)
  expect(view.latest().citationSession).toBe(before.citationSession)
  expect(view.latest().data?.visit).toEqual({ index: 0, url: "https://example.org/A" })
  expect(before.visit(0, "https://example.org/A")).toBe(false)
  expect(button).not.toBeVisible()
  fireEvent.keyDown(document.body, { key: "Escape" })
  expect(view.latest().data?.visit).toBeDefined()
  act(() => view.latest().returnToSources())
  expect(view.latest().citationSession).toBe(before.citationSession)
  visible("A")
  expect(button).toHaveFocus()
  expect(transport).not.toHaveBeenCalled()
})

it.each(["account", "chat", "turn", "url", "logout"])("invalidates an active citation on %s change", change => {
  const view = mount()
  view.open()
  const stale = view.latest()
  fireEvent.click(screen.getByTestId("browse-citation"))
  expect(view.latest().data?.visit).toBeDefined()
  if (change === "account") view.change(conversation("A", undefined, "other"), "other")
  if (change === "chat") view.change(conversation("B"))
  if (change === "turn") view.change(conversation("A", [answer("A", "A", "msg", "next")]))
  if (change === "url") view.change(conversation("A", [answer("A", "revised")]))
  if (change === "logout") act(() => { invalidateAuthSession() })
  expect(view.latest().data).toBeNull()
  expect(stale.visit(0, "https://example.org/A")).toBe(false)
  expect(view.latest().citationSession).not.toBe(stale.citationSession)
  view.change(conversation("A"))
  expect(view.latest().data).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})

it("offers the browser only for an unambiguous public URL while preserving external links", () => {
  const sources = [
    { title: "A", url: "https://example.org/a", readerIndex: 1 }, { title: "B", url: "https://example.org/a", readerIndex: 2 },
    { title: "C", url: "", urlWithheld: true }, { title: "D", url: "https://example.org/login" },
    { title: "E", url: "https://example.org/public", readerIndex: 8 },
  ]
  const select = vi.fn()
  render(<NextIntlClientProvider locale="es" messages={es}>
    <SourcesPanel sources={sources} activity={null} onBrowse={select} onClose={() => {}} />
  </NextIntlClientProvider>)
  expect(Array.from(screen.getByText("A").closest("ul")!.querySelectorAll("a"), a => a.href)).toEqual([sources[3].url, sources[4].url])
  expect(screen.getAllByTestId("browse-citation")).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "Abrir fuente 8 en el navegador" }))
  expect(select).toHaveBeenCalledWith(4, sources[4].url)
})

it.each(["panel", "chip"])("keeps labels but withholds trimmed/ambiguous links in the %s and its clipboard HTML", (kind) => {
  const host = "https://atlas.example.org"
  const sources = [
    { readerIndex: 1, title: "Informe A", url: host + "/serie" },
    { readerIndex: 3, title: "Informe B", url: host + "/serie", truncated: true },
    { readerIndex: 4, title: "Informe C", url: "", urlWithheld: true },
    { readerIndex: 5, title: "Informe D", url: host + "/original" },
  ]
  render(<NextIntlClientProvider locale="es" messages={es}>
    {kind === "panel" ? <SourcesPanel sources={sources} activity={null} onClose={() => {}} />
      : <SourcesChip sources={sources} activity={null} />}
  </NextIntlClientProvider>)
  if (kind === "chip") fireEvent.click(screen.getByText("Fuentes 4"))
  const list = screen.getByText("Informe A").closest("ul")!
  expect(list.querySelectorAll("a")).toHaveLength(1)
  expect(list.querySelector("a")?.href).toBe(host + "/original")
  expect(screen.getAllByText("Enlace no disponible")).toHaveLength(3)
  expect(list).toHaveTextContent("Fuente 3 · Lectura parcial")
  const selection = window.getSelection()!
  selection.selectAllChildren(list)
  const copied = createWordClipboardPayloadFromSelection(list)
  selection.removeAllRanges()
  expect(copied?.text).toContain("Informe A")
  expect(copied?.text).toContain("Informe B")
  expect(copied?.html).toContain("Enlace no disponible")
  expect(JSON.stringify(copied)).not.toContain("/serie")
})

it.each(["panel", "chip"])("distinguishes results prepared for the context from other matches in the %s", kind => {
  const sources = ["Región A", "Región B", "Región C"].map((title, i) => ({
    title, url: "https://atlas.example.org/serie/" + i, contextIncluded: i < 2,
  }))
  render(<NextIntlClientProvider locale="es" messages={es}>
    {kind === "panel" ? <SourcesPanel sources={sources} activity={null} onClose={() => {}} />
      : <SourcesChip sources={sources} activity={null} />}
  </NextIntlClientProvider>)
  if (kind === "chip") fireEvent.click(screen.getByText("Fuentes 3"))
  expect(screen.getByText("Se prepararon 2 de 3 resultados para el contexto de la respuesta.")).toBeVisible()
  expect(screen.queryByText(/Analizando 3/)).toBeNull()
  expect(screen.getByText("Región B").closest("li")).toHaveTextContent("Fuente 2 · En el contexto")
  expect(screen.getByText("Región C").closest("li")).toHaveTextContent("Fuente 3 · Solo en resultados")
  expect(screen.getByText("Región C").closest("a")?.href).toBe(sources[2].url)
})

it("drops the entire sources view on chat and owner changes, even with identical row ids", () => {
  const view = mount()
  expect(view.open()).toBe(true)
  visible("A")
  const stale = view.latest()
  view.change(conversation("B"))
  expect(document.body).not.toHaveTextContent("Fuente A")
  expect(document.body).not.toHaveTextContent("Recuerdo A")
  expect(document.body).not.toHaveTextContent("Consulta A")
  expect(screen.queryByRole("button", { name: "Olvidar este dato" })).toBeNull()
  expect(stale.open("msg")).toBe(false)
  expect(view.open()).toBe(true)
  visible("B")
  act(() => stale.dismiss())
  visible("B")
  view.change(conversation("B"), "other")
  expect(view.latest().data).toBeNull()
  expect(view.open()).toBe(false)
  view.change(conversation("B", [answer("B", "C")], "other"), "other")
  expect(view.latest().data).toBeNull()
  expect(view.open()).toBe(true)
  visible("C")
  view.change(conversation("A", [answer("B", "C")]))
  expect(view.open()).toBe(false)
  view.change(conversation("A"))
  expect(stale.open("msg")).toBe(false)
  expect(view.latest().data).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})

it("reads updated sources from the visible message and closes on deletion or turn replacement", () => {
  const view = mount()
  view.open()
  visible("A")
  view.change(conversation("A", [answer("A", "updated")]))
  visible("updated")
  expect(document.body).not.toHaveTextContent("Recuerdo A")
  view.change(conversation("A", [answer("A", "other", "msg", "other-turn")]))
  expect(view.latest().data).toBeNull()
  expect(view.open()).toBe(true)
  view.change(conversation("A", []))
  view.change(conversation("A"))
  expect(view.latest().data).toBeNull()
})

it("moves an open panel only on confirmed chat creation and matching assistant turn", () => {
  const temporary = "temp-chat-1"
  const draft = conversation(temporary, [answer(temporary, "draft")])
  const real = conversation("real", [answer("real", "persisted", "server-id")])
  const view = mount(draft)
  view.open()
  visible("draft")
  act(() => view.latest().bindChat("real", temporary))
  view.change(conversation("real", []))
  expect(document.body).not.toHaveTextContent("draft")
  view.change(real)
  visible("persisted")
  view.change(draft)
  expect(view.latest().data).toBeNull()
  view.open()
  view.change(real)
  expect(view.latest().data).toBeNull()
  view.change(draft)
  view.open()
  act(() => view.latest().bindChat("real", temporary))
  view.change(conversation("real", [answer("real", "mismatch", "msg", "other-turn")]))
  expect(view.latest().data).toBeNull()
})

it("keeps an open panel when sync replaces the local assistant id on the same turn exactly once", () => {
  const local = answer("A", "A", "msg-ai-A-123")
  const optimistic = conversation("A", [local])
  const view = mount(optimistic)
  expect(view.open(local.id)).toBe(true)
  const before = view.latest()
  visible("A")
  const saved = answer("A", "A", "server-id")
  const synced = mergeChatPreservingUserMessages({ ...optimistic, messages: [{ ...saved }] },
    { ...optimistic, messages: [{ ...local }] })
  expect(synced.messages.map(row => row.id)).toEqual([saved.id])
  view.change(synced)
  visible("A")
  expect(view.latest().citationSession).toBe(before.citationSession)
  expect(before.visit(0, "https://example.org/A")).toBe(false)
  view.change(conversation("A", [answer("A", "A", "another-id")]))
  expect(view.latest().data).toBeNull()
  view.change(synced)
  expect(view.latest().data).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})

it("does not reopen the browser or change the visited URL during an id confirmation", () => {
  const view = mount(conversation("A", [answer("A", "A", "msg-ai-A-123")]))
  view.open("msg-ai-A-123")
  fireEvent.click(screen.getByTestId("browse-citation"))
  const before = view.latest()
  view.change(conversation("A", [answer("A", "A", "server-id")]))
  expect(view.latest().citationSession).toBe(before.citationSession)
  expect(view.latest().data?.visit).toEqual({ index: 0, url: "https://example.org/A" })
  act(() => view.latest().returnToSources())
  visible("A")
  expect(transport).not.toHaveBeenCalled()
})

it.each(["complete", "pending", "stopped", "error", "other text", "other trailing", "artifacts", "malformed"])(
  "compares a streamed task card with the persisted text on id confirmation (%s)", mode => {
    const saved = answer("A", "A", "server-id")
    const local = answer("A", "A", "msg-ai-A-456")
    const meta = JSON.parse(String(local.metadata))
    local.sources = meta.webSources
    local.searchActivity = meta.webSearchMeta
    local.memory = meta.memory
    local.metadata = JSON.stringify({ idempotencyKey: meta.idempotencyKey })
    const card = {
      done: mode !== "pending", finalText: mode === "other text" ? "Respuesta anterior" : saved.content,
      artifacts: mode === "artifacts" ? [{ name: "atlas" }] : [],
      stoppedReason: mode === "stopped" ? "cancelled" : undefined, error: mode === "error" ? "failed" : undefined,
    }
    const header = mode === "malformed" ? "{" : JSON.stringify(card)
    local.content = "```agent-task-state\n" + header + "\n```\n\n" + (mode === "other trailing" ? "Otra" : saved.content)
    const view = mount(conversation("A", [local]))
    expect(view.open(local.id)).toBe(true)
    view.change(conversation("A", [saved]))
    if (mode === "complete") visible("A")
    else expect(view.latest().data).toBeNull()
    expect(transport).not.toHaveBeenCalled()
  },
)

it.each(["closed", "different chat", "owner", "turn", "source", "memory", "duplicate", "placeholder", "no key", "stale text"])(
  "ignores a late id confirmation after %s", change => {
    const draft = answer("A", "A", "msg-ai-A-123", change === "no key" ? "" : "turn")
    const view = mount(conversation("A", [draft]))
    expect(view.open(draft.id)).toBe(true)
    const confirmed = answer("A", "A", "server-id", change === "no key" ? "" : "turn")
    if (change === "closed") act(() => view.latest().dismiss())
    if (change === "turn") confirmed.metadata = answer("A", "A", "server-id", "older").metadata
    if (change === "stale text") confirmed.content = "Respuesta antigua"
    if (change === "source") confirmed.metadata = String(confirmed.metadata).replace("example.org/A", "example.org/B")
    if (change === "memory") confirmed.metadata = String(confirmed.metadata).replace("Recuerdo A", "Recuerdo B")
    if (change === "placeholder") confirmed.id = "msg-ai-A-456"
    const rows = change === "duplicate" ? [confirmed, answer("A", "A", "second-id")] : [confirmed]
    const owner = change === "owner" ? "other" : "test"
    view.change(conversation(change === "different chat" ? "B" : "A", rows, owner), owner)
    expect(view.latest().data).toBeNull()
    view.change(conversation("A", [answer("A", "A", "server-id")]))
    expect(view.latest().data).toBeNull()
    expect(transport).not.toHaveBeenCalled()
  },
)

it("issues one DELETE, aborts it on message change and ignores a late receipt for the previous message", async () => {
  const reply = Promise.withResolvers<Response>()
  transport.mockReturnValue(reply.promise)
  const view = mount(conversation("A", [answer("A", "first"), answer("A", "second", "next")]))
  view.open()
  fireEvent.click(forget())
  fireEvent.click(forget())
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
  const [url, options] = transport.mock.calls[0]
  expect(String(url)).toMatch(/\/cowork\/memory\/same-id$/)
  expect(options?.method).toBe("DELETE")
  expect(options?.signal?.aborted).toBe(false)
  view.open("next")
  expect(options?.signal?.aborted).toBe(true)
  visible("second")
  await act(async () => { reply.resolve(Response.json({ ok: true })) })
  expect(forget()).toBeEnabled()
  visible("second")
  expect(transport).toHaveBeenCalledTimes(1)
})

it("immediately hides an open panel and cancels a pending deletion when the session is invalidated", async () => {
  const reply = Promise.withResolvers<Response>()
  transport.mockReturnValue(reply.promise)
  const view = mount()
  view.open()
  const stale = view.latest()
  fireEvent.click(forget())
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1))
  act(() => invalidateAuthSession())
  expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(screen.queryByText("Actividad")).toBeNull()
  expect(stale.open("msg")).toBe(false)
  await act(async () => { reply.resolve(Response.json({ ok: true })) })
  view.change(conversation("A"))
  expect(document.body).not.toHaveTextContent("Recuerdo A")
  expect(view.latest().data).toBeNull()
  expect(transport).toHaveBeenCalledTimes(1)
})

it("does not repeat a failed DELETE or report a successful omission", async () => {
  transport.mockResolvedValue(Response.json({ error: "unavailable" }, { status: 503 }))
  const view = mount()
  view.open()
  fireEvent.click(forget())
  await waitFor(() => expect(forget()).toBeEnabled())
  visible("A")
  expect(transport).toHaveBeenCalledTimes(1)
})
