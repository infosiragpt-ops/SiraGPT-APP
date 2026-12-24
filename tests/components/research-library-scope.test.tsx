import React from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import ResearchLibrary from "@/components/Library/ResearchLibrary"

const api = vi.hoisted(() => ({
  listMyOrganizations: vi.fn(), getResearchLibrary: vi.fn(), getResearchCollectionComments: vi.fn(),
  listOrganizationMembers: vi.fn(), createResearchCollectionComment: vi.fn(), updateResearchReference: vi.fn(),
}))
const auth = vi.hoisted(() => ({ user: { id: "reader" }, sessionStatus: "authenticated" }))
const route = vi.hoisted(() => ({ params: new URLSearchParams() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("@/lib/auth-context-integrated", () => ({ useAuth: () => auth }))
vi.mock("next/navigation", () => ({ useSearchParams: () => route.params }))
vi.mock("@/lib/api", () => ({ default: api }))
vi.mock("sonner", () => ({ toast }))

function library(org = "", value = org || "personal") {
  const scope = org ? "organization" : "personal"
  const target = { scope, organizationId: org || null }
  return {
    ...target,
    collections: [org, org + "2"].map(id => ({ ...target, id: "c-" + id, name: "Colección " + id })),
    references: [{ id: "r-" + value, title: "Título " + value, authors: [], tags: [] }], total: 1,
  }
}
function team(org: string, collection = org) {
  return { canComment: true, items: [{ id: "note-" + org, organizationId: org, collectionId: "c-" + collection,
    body: "Comentario " + collection, createdAt: "2025-05-01T00:00:00Z" }] }
}
function later<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { resolve, promise }
}
const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(300) }) }
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const area = () => screen.getByPlaceholderText(/Añade una decisión/)
const submit = () => screen.getByText("Publicar comentario").closest("button")!
const mention = () => screen.getByLabelText("Mencionar a un miembro")
const search = () => screen.getByPlaceholderText("Buscar título, revista o nota")
async function openLibrary() {
  const app = render(<ResearchLibrary />)
  await flush()
  return app
}
async function select(org: string, collection?: string) {
  change(screen.getByLabelText("Espacio de biblioteca"), org)
  await flush()
  if (collection) await choose(collection)
}
async function choose(id: string) {
  fireEvent.click(screen.getByText("Colección " + id))
  await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  auth.user = { id: "reader" }
  auth.sessionStatus = "authenticated"
  route.params = new URLSearchParams()
  api.listMyOrganizations.mockResolvedValue({ items: [{ id: "A", name: "Alga" }, { id: "B", name: "Bosque" }] })
  api.getResearchLibrary.mockImplementation(async ({ organizationId, search }) => library(organizationId, search))
  api.getResearchCollectionComments.mockImplementation(async (id, org) => team(org, id.slice(2)))
  api.listOrganizationMembers.mockImplementation(async org => ({ items: [{ user: { id: "member-" + org, name: "Persona " + org } }] }))
  api.createResearchCollectionComment.mockResolvedValue({ id: "new" })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })

it("keeps the selected organization when a private search finishes last", async () => {
  const old = later<ReturnType<typeof library>>()
  api.getResearchLibrary.mockImplementationOnce(() => old.promise)
  await openLibrary()
  await select("B")
  expect(screen.getByText("Título B")).toBeVisible()
  await act(async () => old.resolve(library()))
  expect(screen.getByText("Biblioteca de Bosque")).toBeVisible()
  expect(screen.queryByText("Título personal")).toBeNull()
  expect(screen.getByText("Título B")).toBeVisible()
})

it("discards the previous search even during the debounce of the next one", async () => {
  await openLibrary()
  const old = later<ReturnType<typeof library>>()
  api.getResearchLibrary.mockImplementationOnce(() => old.promise)
  change(search(), "antigua")
  await flush()
  change(search(), "nueva")
  await act(async () => old.resolve(library("", "antigua")))
  expect(screen.queryByText("Título antigua")).toBeNull()
  await flush()
  expect(screen.getByText("Título nueva")).toBeVisible()
})

it("isolates organization comments and collection drafts until access has been confirmed", async () => {
  await openLibrary()
  await select("A", "A")
  change(area(), "Borrador de Alga")
  change(mention(), "member-A")
  await choose("A2")
  expect(area()).toHaveValue("")
  change(area(), "Otro borrador")
  await select("B", "B")
  expect(area()).toHaveValue("")
  expect(mention()).toHaveValue("")
  expect(submit()).toBeDisabled()
  const wait = later<ReturnType<typeof team>>()
  api.getResearchCollectionComments.mockImplementationOnce(() => wait.promise)
  await select("A", "A")
  expect(screen.queryByPlaceholderText(/Añade una decisión/)).toBeNull()
  await act(async () => wait.resolve(team("A")))
  expect(area()).toHaveValue("Borrador de Alga")
  expect(mention()).toHaveValue("member-A")
  await choose("A2")
  expect(area()).toHaveValue("Otro borrador")
  expect(api.createResearchCollectionComment).not.toHaveBeenCalled()
})

it("ignores a previous collection response after switching organizations", async () => {
  const old = later<ReturnType<typeof team>>()
  api.getResearchCollectionComments.mockImplementationOnce(() => old.promise)
  await openLibrary()
  await select("A", "A")
  await select("B", "B")
  expect(screen.getByText("Comentario B")).toBeVisible()
  await act(async () => old.resolve(team("A")))
  expect(screen.getByText("Comentario B")).toBeVisible()
  expect(screen.queryByText("Comentario A")).toBeNull()
})

it("preserves an active draft across a same-session profile refresh but never across accounts or logout", async () => {
  const app = await openLibrary()
  await select("A", "A")
  change(area(), "Solo de la primera sesión")
  // Same-tab renewal updates the profile without ending the identity's
  // generation. A late GET and the in-memory draft must remain usable.
  const renewal = later<ReturnType<typeof library>>()
  api.getResearchLibrary.mockImplementationOnce(() => renewal.promise)
  change(search(), "renovación")
  await flush()
  auth.user = { id: "reader" }
  app.rerender(<ResearchLibrary />)
  await act(async () => renewal.resolve(library("A", "renovación")))
  expect(screen.getByText("Título renovación")).toBeVisible()
  expect(area()).toHaveValue("Solo de la primera sesión")
  auth.user = { id: "other" }
  app.rerender(<ResearchLibrary />)
  await flush()
  await select("A", "A")
  expect(area()).toHaveValue("")
  change(area(), "De la segunda cuenta")
  act(() => invalidateAuthSession())
  expect(screen.queryByText("Comentario A")).toBeNull()
  auth.sessionStatus = "unauthenticated"
  app.rerender(<ResearchLibrary />)
  auth.sessionStatus = "authenticated"
  app.rerender(<ResearchLibrary />)
  await flush()
  await select("A", "A")
  expect(area()).toHaveValue("")
})

it("does not fetch for an unconfirmed identity", async () => {
  auth.sessionStatus = "loading"
  await openLibrary()
  expect(api.listMyOrganizations).not.toHaveBeenCalled()
  expect(api.getResearchLibrary).not.toHaveBeenCalled()
})

it.each(["denied", "read-only", "wrong-scope"])("does not expose a draft on %s access", async kind => {
  await openLibrary()
  await select("A", "A")
  change(area(), "Decisión provisional")
  await choose("A2")
  if (kind === "denied") api.getResearchCollectionComments.mockRejectedValueOnce({ status: 403 })
  if (kind === "read-only") api.getResearchCollectionComments.mockResolvedValueOnce({ ...team("A"), canComment: false })
  if (kind === "wrong-scope") api.getResearchLibrary.mockResolvedValueOnce(library("B"))
  await choose("A")
  expect(screen.queryByPlaceholderText(/Añade una decisión/)).toBeNull()
  expect(screen.queryByText("Comentario A2")).toBeNull()
  expect(screen.queryByText("Título B")).toBeNull()
  expect(api.createResearchCollectionComment).not.toHaveBeenCalled()
})

it("does not send a mention removed from the list of members", async () => {
  await openLibrary()
  await select("A", "A")
  change(area(), "Propuesta")
  change(mention(), "member-A")
  await choose("A2")
  api.listOrganizationMembers.mockResolvedValueOnce({ items: [] })
  await choose("A")
  expect(mention()).toHaveValue("")
  fireEvent.click(submit())
  await flush()
  expect(api.createResearchCollectionComment).toHaveBeenCalledExactlyOnceWith("c-A",
    { organizationId: "A", body: "Propuesta", mentionedUserIds: [] })
})

it("settles a pending comment in its own collection without posting twice or clearing the next draft", async () => {
  const old = later<{ id: string }>()
  api.createResearchCollectionComment.mockImplementationOnce(() => old.promise)
  await openLibrary()
  await select("A", "A")
  change(area(), "Primera decisión")
  fireEvent.click(submit())
  await select("B", "B")
  change(area(), "Comentario nuevo")
  await select("A", "A")
  expect(submit()).toBeDisabled()
  await select("B", "B")
  await act(async () => old.resolve({ id: "sent" }))
  await flush()
  expect(area()).toHaveValue("Comentario nuevo")
  expect(screen.getByText("Comentario B")).toBeVisible()
  expect(toast.success).not.toHaveBeenCalled()
  await select("A", "A")
  expect(area()).toHaveValue("")
  expect(api.createResearchCollectionComment).toHaveBeenCalledExactlyOnceWith("c-A",
    { organizationId: "A", body: "Primera decisión", mentionedUserIds: [] })
})

it("keeps a newer edit typed during the same publication", async () => {
  const old = later<{ id: string }>()
  api.createResearchCollectionComment.mockImplementationOnce(() => old.promise)
  await openLibrary()
  await select("A", "A")
  change(area(), "Primera decisión")
  fireEvent.click(submit())
  change(area(), "Siguiente")
  await act(async () => old.resolve({ id: "sent" }))
  await flush()
  expect(area()).toHaveValue("Siguiente")
  expect(api.createResearchCollectionComment).toHaveBeenCalledOnce()
})

it("ignores a stale private note response after switching libraries", async () => {
  const old = later<object>()
  api.updateResearchReference.mockImplementationOnce(() => old.promise)
  await openLibrary()
  fireEvent.click(screen.getByText("Título personal"))
  fireEvent.click(screen.getByText("Guardar cambios"))
  await select("B")
  await act(async () => old.resolve(library().references[0]))
  await flush()
  expect(screen.getByText("Título B")).toBeVisible()
  expect(screen.queryByText("Título personal")).toBeNull()
  expect(toast.success).not.toHaveBeenCalled()
})

it("keeps a search within the same library and drops it when opening a link in another space", async () => {
  const app = await openLibrary()
  await select("A")
  change(search(), "informe")
  await flush()
  await choose("A2")
  expect(search()).toHaveValue("informe")
  expect(screen.getByText("Título informe")).toBeVisible()
  route.params = new URLSearchParams({ organizationId: "B", collectionId: "c-B" })
  app.rerender(<ResearchLibrary />)
  expect(screen.queryByText("Título informe")).toBeNull()
  await flush()
  expect(search()).toHaveValue("")
  expect(screen.getByText("Comentario B")).toBeVisible()
  expect(api.getResearchLibrary).toHaveBeenLastCalledWith(expect.objectContaining({
    organizationId: "B", collectionId: "c-B", search: undefined,
  }))
})

it("retires collaboration controls on a denied publication without posting again", async () => {
  api.createResearchCollectionComment.mockRejectedValueOnce({ status: 403 })
  await openLibrary()
  await select("A", "A")
  change(area(), "Borrador anterior")
  fireEvent.click(submit())
  await flush()
  expect(screen.queryByPlaceholderText(/Añade una decisión/)).toBeNull()
  expect(screen.queryByText("Comentario A")).toBeNull()
  expect(api.createResearchCollectionComment).toHaveBeenCalledOnce()
  expect(toast.error).toHaveBeenCalledOnce()
})

it("does not clear the next session on a late receipt for an identical draft", async () => {
  const old = later<{ id: string }>()
  api.createResearchCollectionComment.mockImplementationOnce(() => old.promise)
  const app = await openLibrary()
  await select("A", "A")
  change(area(), "Texto idéntico")
  fireEvent.click(submit())
  act(() => invalidateAuthSession())
  auth.user = { id: "other" }
  app.rerender(<ResearchLibrary />)
  await flush()
  await select("A", "A")
  change(area(), "Texto idéntico")
  const calls = api.getResearchCollectionComments.mock.calls.length
  await act(async () => old.resolve({ id: "done" }))
  await flush()
  expect(area()).toHaveValue("Texto idéntico")
  expect(submit()).toBeEnabled()
  expect(api.getResearchCollectionComments).toHaveBeenCalledTimes(calls)
  expect(toast.success).not.toHaveBeenCalled()
  expect(api.createResearchCollectionComment).toHaveBeenCalledOnce()
})
