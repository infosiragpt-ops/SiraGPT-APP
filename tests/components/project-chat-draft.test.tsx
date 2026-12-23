import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { toast } from "sonner"
import ProjectsPage from "@/app/projects/page"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import ProjectDetailPage from "@/app/projects/[id]/page"
import { MAX_DRAFT_CHARS, recoverLegacyProjectDraft, saveProjectDraft } from "@/hooks/use-chat-draft"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import es from "@/messages/es.json"

const state = vi.hoisted(() => ({ owner: "qa", id: "project", push: vi.fn(), post: vi.fn() }))
vi.mock("@/components/ui/sidebar", () => ({ SidebarTrigger: () => null }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))
vi.mock("next/navigation", () => ({ useParams: () => ({ id: state.id }), useRouter: () => ({ push: state.push }) }))
vi.mock("@/lib/auth-context-integrated", () => ({ useAuth: () => ({ user: { id: state.owner }, isLoading: false }) }))
vi.mock("@/lib/authenticated-fetch", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/authenticated-fetch")>(),
  authenticatedFetch: async (url: string, init?: RequestInit, options?: unknown) => {
    if (init?.method === "POST") return state.post(url, init, options)
    if (url.includes("/projects?")) return Response.json({ projects: [] })
    if (url.endsWith("/memory")) return Response.json({ memories: [] })
    if (url.includes("/chats?")) return Response.json({ chats: [] })
    return Response.json({ project: { id: state.id, name: "Atlas", userId: state.owner, files: [], chats: [] } })
  },
}))

const chat = { id: "thread", userId: "qa", projectId: "project", project: { id: "project" }, messages: [] }
const localKey = "sira:chat-draft:qa:thread"
const textKey = "project-prefill:thread"
const hintKey = "project-prefill-context:thread"
const page = () => <NextIntlClientProvider locale="es" messages={es}><ProjectDetailPage /></NextIntlClientProvider>
const launch = () => fireEvent.click(screen.getByTestId("project-open-chat"))
const success = () => Response.json({ chat }, { status: 201 })
const fill = async (value: string) => {
  const editor = await screen.findByTestId("project-chat-draft")
  fireEvent.change(editor, { target: { value } })
  return editor
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  state.owner = "qa"
  state.id = "project"
  state.push.mockReset()
  for (const notify of [toast.error, toast.success, toast.warning]) vi.mocked(notify).mockClear()
  state.post.mockReset().mockImplementation(success)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear() })

const file = (name: string) => new File(["example"], name, { type: "text/plain" })
const projectFiles = (container: HTMLElement) => container.querySelector<HTMLInputElement>("input[type=file]")!
const gallery = () => <NextIntlClientProvider locale="es" messages={es}><ProjectsPage /></NextIntlClientProvider>

it.each(["project", "owner", "closed", "session"])("a project upload stops before binding any file when the %s changes", async mode => {
  const pending = Promise.withResolvers<Response>()
  state.post.mockReturnValueOnce(pending.promise)
  const view = render(page())
  await fill("texto local")
  fireEvent.change(projectFiles(view.container), { target: { files: [file("uno.txt")] } })
  expect(state.post).toHaveBeenCalledOnce()
  const signal = state.post.mock.calls[0][1].signal as AbortSignal
  if (mode === "session") act(invalidateAuthSession)
  else if (mode === "closed") view.unmount()
  else {
    if (mode === "owner") state.owner = "other"
    if (mode === "project") state.id = "other"
    view.rerender(page())
  }
  await act(async () => { pending.resolve(Response.json({ files: [{ id: "old-file" }] })) })
  expect(signal?.aborted).toBe(true)
  expect(state.post).toHaveBeenCalledOnce()
  expect(toast.success).not.toHaveBeenCalled()
  expect(toast.error).not.toHaveBeenCalled()
})

it("a project upload names only the confirmed count on partial failure and preserves the chat draft", async () => {
  state.post.mockResolvedValueOnce(Response.json({ files: [{ id: "good" }, { id: "rejected", success: false }] }))
    .mockResolvedValueOnce(Response.json({ attached: true }))
  const view = render(page())
  await fill("conservar esta pregunta")
  fireEvent.change(projectFiles(view.container), { target: { files: [file("uno.txt"), file("dos.txt")] } })
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("1 de 2")))
  expect(await screen.findByTestId("project-chat-draft")).toHaveValue("conservar esta pregunta")
  expect(state.post).toHaveBeenCalledTimes(2)
  expect(state.post.mock.calls[1][0]).toMatch(/\/projects\/project\/files\/good$/)
  expect(toast.success).not.toHaveBeenCalled()
})

it("an unconfirmed project text upload keeps the source editable for the author", async () => {
  state.post.mockRejectedValueOnce(new Error("lost"))
  render(page())
  const rail = await screen.findByTestId("project-knowledge-rail")
  const button = within(rail).getByRole("button", { name: es.projects.attachFile })
  fireEvent.keyDown(button, { key: "Enter" })
  fireEvent.click(await screen.findByRole("menuitem", { name: es.projects.addTextContent }))
  const input = await screen.findByPlaceholderText(es.projects.addTextPlaceholder)
  fireEvent.change(input, { target: { value: "Texto revisado\n  final" } })
  fireEvent.click(screen.getByRole("button", { name: es.projects.save }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
  expect(input).toBeInTheDocument()
  expect(input).toHaveValue("Texto revisado\n  final")
  expect(input).toBeEnabled()
  expect(state.post).toHaveBeenCalledOnce()
})

it.each(["valid", "owner", "closed", "dismissed", "foreign", "late attachment"])("a project folder remains bound to its creator (%s)", async mode => {
  const response = Promise.withResolvers<Response>()
  const current = { id: "created", userId: mode === "foreign" ? "other" : state.owner, name: "Ejemplo" }
  const created = () => Response.json({ project: current })
  const uploaded = () => Response.json({ files: [{ id: "first" }, { id: "second" }] })
  state.post.mockReturnValueOnce(response.promise).mockImplementationOnce(uploaded)
    .mockImplementation(async () => Response.json({ attached: true }))
  const view = render(gallery())
  fireEvent.click(await screen.findByTestId("projects-new-button"))
  const root = await screen.findByRole("dialog")
  fireEvent.change(root.querySelector("#project-name")!, { target: { value: current.name } })
  fireEvent.change(projectFiles(root), { target: { files: [file("uno.txt"), file("dos.txt")] } })
  fireEvent.click(within(root).getByRole("button", { name: es.projects.create }))
  expect(state.post).toHaveBeenCalledOnce()
  if (mode === "late attachment") {
    const attaching = Promise.withResolvers<Response>()
    state.post.mockImplementation(() => attaching.promise)
    await act(async () => { response.resolve(created()) })
    expect(state.post).toHaveBeenCalledTimes(3)
    state.owner = "other"
    view.rerender(gallery())
    await act(async () => { attaching.resolve(Response.json({ attached: true })) })
    expect(state.post).toHaveBeenCalledTimes(3)
    expect(state.push).not.toHaveBeenCalled()
    return
  }
  if (mode === "owner") { state.owner = "other"; view.rerender(gallery()) }
  if (mode === "closed") view.unmount()
  if (mode === "dismissed") fireEvent.keyDown(root, { key: "Escape" })
  await act(async () => { response.resolve(created()) })
  if (mode === "valid") {
    expect(state.post.mock.calls.slice(2).map(([url]) => url.split("/projects/created/files/").at(-1))).toEqual(["first", "second"])
    expect(state.push).toHaveBeenCalledExactlyOnceWith("/projects/created")
    expect(toast.success).toHaveBeenCalledOnce()
  } else {
    expect(state.post).toHaveBeenCalledOnce()
    expect(state.push).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  }
})

it("transfers exactly the edited draft into the confirmed account and chat without auto-sending", async () => {
  render(page())
  const editor = await fill("  Informe ficticio\nAño 2026")
  fireEvent.keyDown(editor, { key: "Enter", isComposing: true })
  expect(state.post).not.toHaveBeenCalled()
  fireEvent.keyDown(editor, { key: "Enter" })
  await waitFor(() => expect(state.push).toHaveBeenCalledWith("/agentes?id=thread"))
  expect(localStorage.getItem(localKey)).toBe("  Informe ficticio\nAño 2026")
  expect(sessionStorage.length).toBe(0)
  expect(state.post).toHaveBeenCalledTimes(1)
  expect(state.post.mock.calls[0][2]).toMatchObject({ singleDispatch: true })
  expect(JSON.parse(state.post.mock.calls[0][1].body)).toEqual({ title: "Informe ficticio" })
})

it("leaves text editable on storage failure and reuses the acknowledged chat for retry", async () => {
  const original = Storage.prototype.setItem
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === localKey) throw new DOMException("fixture", "QuotaExceededError")
    return original.call(this, key, value)
  })
  render(page())
  const editor = await fill("Informe A")
  launch()
  expect(await screen.findByRole("alert")).toHaveTextContent(es.projects.draftUnavailable)
  expect(state.push).not.toHaveBeenCalled()
  expect(editor).toHaveValue("Informe A")
  expect(editor).toBeEnabled()
  blocked.mockRestore()
  await fill("Informe corregido")
  launch()
  await waitFor(() => expect(state.push).toHaveBeenCalledWith("/agentes?id=thread"))
  expect(state.post).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(localKey)).toBe("Informe corregido")
})

it.each(["account", "chat", "logout", "unmount"])("ignores a late creation after %s changes", async reason => {
  let release!: (reply: Response) => void
  state.post.mockImplementation(() => new Promise(resolve => { release = resolve }))
  const view = render(page())
  await fill("Borrador de la primera cuenta")
  launch()
  launch()
  expect(state.post).toHaveBeenCalledTimes(1)
  if (reason === "account") state.owner = "second"
  if (reason === "chat") state.id = "another-project"
  if (reason === "logout") act(() => invalidateAuthSession())
  if (reason === "unmount") view.unmount()
  else view.rerender(page())
  await act(async () => { release(success()) })
  expect(state.post.mock.calls[0][1].signal.aborted).toBe(true)
  expect(state.push).not.toHaveBeenCalled()
  expect(localStorage.getItem(localKey)).toBeNull()
  if (reason === "account" || reason === "chat") {
    expect(await screen.findByTestId("project-chat-draft")).toHaveValue("")
  }
})

it.each(["lost response", "wrong account", "wrong project", "reserved id", "occupied"])(
  "never overwrites or redirects on %s", async kind => {
    if (kind === "lost response") state.post.mockRejectedValueOnce(new Error("lost"))
    if (kind === "wrong account") state.post.mockResolvedValueOnce(Response.json({ chat: { ...chat, userId: "other" } }))
    if (kind === "wrong project") state.post.mockResolvedValueOnce(Response.json({ chat: { ...chat, projectId: "other" } }))
    if (kind === "reserved id") state.post.mockResolvedValueOnce(Response.json({ chat: { ...chat, id: "__new__" } }))
    if (kind === "occupied") localStorage.setItem(localKey, "Ya editado")
    render(page())
    const editor = await fill("Texto distinto")
    launch()
    expect(await screen.findByRole("alert")).toHaveTextContent(kind === "occupied" ? es.projects.draftConflict : es.projects.launchUnconfirmed)
    expect(editor).toHaveValue("Texto distinto")
    expect(state.post).toHaveBeenCalledTimes(1)
    expect(state.push).not.toHaveBeenCalled()
    expect(localStorage.getItem(localKey)).toBe(kind === "occupied" ? "Ya editado" : null)
    expect(localStorage.getItem("sira:chat-draft:qa:__new__")).toBeNull()
  })

it("will not silently truncate an oversized project draft", () => {
  expect(saveProjectDraft("qa", "project", chat, "a".repeat(MAX_DRAFT_CHARS + 1))).toBe("unavailable")
  expect(localStorage.getItem(localKey)).toBeNull()
})

it("migrates a matching historical handoff once, dropping file details", () => {
  sessionStorage.setItem(hintKey, JSON.stringify({ projectId: "project", files: [{ name: "ficticio.docx" }] }))
  sessionStorage.setItem(textKey, "Borrador antiguo")
  expect(recoverLegacyProjectDraft("qa", chat, false)).toEqual({ text: "Borrador antiguo", saved: true })
  expect(recoverLegacyProjectDraft("qa", chat, false)).toBeNull()
  expect(localStorage.getItem(localKey)).toBe("Borrador antiguo")
  expect(sessionStorage.length).toBe(0)
})

it.each(["account", "project", "missing", "chat", "edited", "completed"])(
  "does not even read historical text after %s mismatch", reason => {
    if (reason !== "missing") sessionStorage.setItem(hintKey, JSON.stringify({ projectId: reason === "project" ? "other" : "project" }))
    sessionStorage.setItem(textKey, "Borrador antiguo")
    const get = vi.spyOn(Storage.prototype, "getItem")
    const current = { ...chat, id: reason === "chat" ? "other" : chat.id, messages: reason === "completed" ? [{}] : [] }
    expect(recoverLegacyProjectDraft(reason === "account" ? "other" : "qa", current, reason === "edited")).toBeNull()
    expect(get).not.toHaveBeenCalledWith(textKey)
    expect(localStorage.length).toBe(0)
  })
