import * as React from "react"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CodingDraftRecovery } from "@/components/agentes/coding-draft-recovery"
import { draftKey, storeDraft, DRAFT_MAX_AGE_MS, type EditorDraft } from "@/lib/agentes-coding/editor-files"
import { pinScope } from "@/lib/agentes-coding/editor-pins"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { coreCodexApi } from "@/lib/codex/api/core"
import { projectsCodexApi } from "@/lib/codex/api/projects"
import * as files from "@/lib/utils"
import { render } from "./coding-i18n"

const owner = { userId: "test:user", chatId: "test:chat", projectId: "p1" }
const project = { id: owner.projectId, name: "Fixture", chatId: owner.chatId, status: "ready",
  workspacePath: null, error: null, previewUrl: null }
const rights = { ok: true, enabled: true, canRun: true, allowlistConfigured: true }
const path = "src/nota.ts"
const revision = "a".repeat(64)
const draft = "const mensaje = 'Mañana 🌙'\r\n"
const remote = { ok: true, path, revision, sizeBytes: 3, content: "abc", readOnly: false, truncated: false }
const missing = { status: 404, body: { error: "file_not_found" } }
function snapshot(extra: Partial<EditorDraft> = {}): EditorDraft {
  return { original: "abc", draft, revision, savedAt: Date.now(), ...extra }
}
function key(scope = owner, name = path) {
  return draftKey(scope.userId, scope.projectId, name, scope.chatId)!
}
function view(scope = owner, visible = "") {
  const { userId, chatId, projectId } = scope
  const workspace = { scope: pinScope(userId, chatId, projectId) || "", tabs: visible ? [{ path: visible, held: snapshot() }] : [] }
  return <CodingDraftRecovery {...scope} workspace={workspace} busy={false} />
}
async function open() {
  fireEvent.click(await screen.findByTestId("coding-recovery-open"))
}
async function choose() {
  await open()
  fireEvent.click(await screen.findByText(path))
}
const text = () => screen.queryByTestId("coding-recovery-text")
const download = () => screen.getByTestId("coding-recovery-download")

describe("copias de Coding en esta pestaña", () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.spyOn(coreCodexApi, "access").mockResolvedValue(rights)
    vi.spyOn(projectsCodexApi, "getProjectByChat").mockResolvedValue(project)
    vi.spyOn(projectsCodexApi, "readEditorFile").mockResolvedValue(remote)
    vi.spyOn(projectsCodexApi, "saveWorkspaceFile").mockRejectedValue(Error("unexpected write"))
    vi.spyOn(files, "downloadBlob").mockImplementation(() => {})
    storeDraft(key(), snapshot())
  })
  afterEach(() => {
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it("lee una copia movida y descarga el texto exacto solo tras otro control de acceso", async () => {
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValue(missing)
    const before = sessionStorage.getItem(key())
    render(view())
    expect(coreCodexApi.access).not.toHaveBeenCalled()
    expect(projectsCodexApi.readEditorFile).not.toHaveBeenCalled()
    expect(screen.queryByText(path)).toBeNull()
    await choose()
    expect(await screen.findByText(/ruta ya no existe/)).toBeVisible()
    expect(text()?.textContent).toBe(draft)
    expect(files.downloadBlob).not.toHaveBeenCalled()
    const access = Promise.withResolvers<typeof rights>()
    vi.mocked(coreCodexApi.access).mockReturnValueOnce(access.promise)
    fireEvent.click(download())
    await waitFor(() => expect(coreCodexApi.access).toHaveBeenCalledTimes(3))
    expect(files.downloadBlob).not.toHaveBeenCalled()
    await act(async () => { access.resolve(rights) })
    expect(files.downloadBlob).toHaveBeenCalledTimes(1)
    const [blob, name] = vi.mocked(files.downloadBlob).mock.calls[0]
    expect(name).toBe("nota.ts.draft.txt")
    expect(blob.type).toBe("text/plain;charset=utf-8")
    const result = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = reject
      reader.readAsArrayBuffer(blob)
    })
    expect(Array.from(new Uint8Array(result))).toEqual(Array.from(new TextEncoder().encode(draft)))
    expect(sessionStorage.getItem(key())).toBe(before)
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(2)
    for (const args of vi.mocked(projectsCodexApi.readEditorFile).mock.calls) {
      expect(args).toEqual([owner.projectId, path, expect.any(AbortSignal)])
    }
    expect(projectsCodexApi.getProjectByChat).toHaveBeenCalledWith(owner.chatId)
  })

  it.each([["sin cambios", revision, /versión de partida/], ["otra revisión", "b".repeat(64), /archivo del proyecto cambió/]] as const)(
    "muestra la vuelta al original sin acuse y sin guardar, %s", async (_name, current, expected) => {
      storeDraft(key(), snapshot({ draft: "abc", reviewRequired: true }))
      vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue({ ...remote, revision: current })
      render(view())
      await choose()
      expect(await screen.findByText(expected)).toBeVisible()
      expect(screen.getByText("Guardado sin confirmar")).toBeVisible()
      expect(text()?.textContent).toBe("abc")
      expect(files.downloadBlob).not.toHaveBeenCalled()
    })

  it.each(["userId", "chatId", "projectId"] as const)("mantiene las copias aisladas por %s incluso sin identidad", async field => {
    const opened = render(view({ ...owner, [field]: "other" }))
    expect(screen.queryByTestId("coding-recovery-open")).toBeNull()
    opened.unmount()
    render(view({ ...owner, [field]: "" }))
    expect(screen.queryByTestId("coding-recovery-open")).toBeNull()
    expect(coreCodexApi.access).not.toHaveBeenCalled()
  })

  it("no duplica las pestañas activas ni lee otras cuentas o rutas protegidas", async () => {
    const other = key({ ...owner, userId: "other" }, "other.txt")
    storeDraft(other, snapshot())
    storeDraft(key(owner, ".hidden/ignore.txt"), snapshot())
    const get = vi.spyOn(Storage.prototype, "getItem")
    const opened = render(view(owner, path))
    expect(screen.queryByTestId("coding-recovery-open")).toBeNull()
    opened.rerender(view())
    await open()
    expect(await screen.findByText(path)).toBeVisible()
    expect(screen.queryByText("other.txt")).toBeNull()
    expect(get).not.toHaveBeenCalledWith(other)
    expect(get).not.toHaveBeenCalledWith(key(owner, ".hidden/ignore.txt"))
  })

  it("no carga texto ni muestra rutas al revocarse el permiso al abrir", async () => {
    vi.mocked(coreCodexApi.access).mockResolvedValue({ ...rights, canRun: false })
    const get = vi.spyOn(Storage.prototype, "getItem")
    render(view())
    await open()
    expect(await screen.findByRole("alert")).toHaveTextContent("acceso")
    expect(get).not.toHaveBeenCalledWith(key())
    expect(screen.queryByText(path)).toBeNull()
    expect(projectsCodexApi.readEditorFile).not.toHaveBeenCalled()
  })

  it.each([{ status: 401 }, { status: 403 }, { status: 404 }, { status: 404, body: { error: "project_not_found" } },
    { status: 415 }, { status: 503 }])("no confunde %j con un archivo movido", async error => {
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValue(error)
    render(view())
    await choose()
    expect(await screen.findByRole("alert")).toHaveTextContent("acceso")
    expect(text()).toBeNull()
    expect(files.downloadBlob).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(key())).toContain("Mañana")
  })

  it.each([{ path: "other" }, { truncated: true }, { sizeBytes: 1 }])("rechaza respuesta incompleta %j", async update => {
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue({ ...remote, ...update })
    render(view())
    await choose()
    expect(await screen.findByRole("alert")).toHaveTextContent("acceso")
    expect(text()).toBeNull()
  })

  it.each([{ id: "p2" }, { chatId: "other" }, { status: "deleted" }])("revalida el vínculo tras una lectura lenta %j", async change => {
    const read = Promise.withResolvers<typeof remote>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValue(read.promise)
    render(view())
    await choose()
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue({ ...project, ...change })
    await act(async () => { read.resolve(remote) })
    expect(await screen.findByRole("alert")).toHaveTextContent("acceso")
    expect(text()).toBeNull()
    expect(files.downloadBlob).not.toHaveBeenCalled()
  })

  it.each(["cuenta", "chat", "permiso", "cerrar", "cambio", "caducidad"])("bloquea la descarga tardía por %s", async cause => {
    const opened = render(view())
    await choose()
    await screen.findByTestId("coding-recovery-text")
    const access = Promise.withResolvers<typeof rights>()
    vi.mocked(coreCodexApi.access).mockReturnValueOnce(access.promise)
    fireEvent.click(download())
    await waitFor(() => expect(coreCodexApi.access).toHaveBeenCalledTimes(3))
    if (cause === "cuenta") act(() => {
      invalidateAuthSession()
      expect(vi.mocked(projectsCodexApi.readEditorFile).mock.calls.at(-1)?.[2]?.aborted).toBe(true)
    })
    if (cause === "chat") opened.rerender(view({ ...owner, chatId: "otro" }))
    if (cause === "cerrar") fireEvent.click(screen.getByRole("button", { name: "Cerrar" }))
    if (cause === "cambio") storeDraft(key(), snapshot({ draft: "otra edición", savedAt: JSON.parse(sessionStorage.getItem(key())!).savedAt }))
    if (cause === "caducidad") vi.spyOn(Date, "now").mockReturnValue(Date.now() + DRAFT_MAX_AGE_MS + 10)
    await act(async () => { access.resolve({ ...rights, canRun: cause !== "permiso" }) })
    expect(text()).toBeNull()
    expect(files.downloadBlob).not.toHaveBeenCalled()
    if (cause !== "caducidad") expect(sessionStorage.getItem(key())).not.toBeNull()
  })

  it("ignora texto no exportable y registros inválidos o vencidos sin saltar una copia válida", async () => {
    sessionStorage.setItem(key(), "bad")
    storeDraft(key(owner, "old.txt"), snapshot({ savedAt: Date.now() - DRAFT_MAX_AGE_MS - 10 }))
    storeDraft(key(owner, "incompatible.txt"), snapshot({ draft: "copia\ud8ff" }))
    storeDraft(key(owner, "ok.txt"), snapshot())
    render(view())
    await open()
    expect(await screen.findByText("ok.txt")).toBeVisible()
    for (const label of ["old.txt", "incompatible.txt", path]) expect(screen.queryByText(label)).toBeNull()
  })

  it("la vista cerrada al cambiar de cuenta solo se puede volver a abrir con el propietario original", async () => {
    const opened = render(view())
    await choose()
    await screen.findByTestId("coding-recovery-text")
    act(() => invalidateAuthSession())
    expect(text()).toBeNull()
    expect(screen.queryByTestId("coding-recovery-open")).toBeNull()
    opened.unmount()
    const switched = render(view({ ...owner, userId: "other" }))
    expect(screen.queryByTestId("coding-recovery-open")).toBeNull()
    switched.unmount()
    render(view())
    expect(text()).toBeNull()
    await choose()
    expect((await screen.findByTestId("coding-recovery-text")).textContent).toBe(draft)
    expect(files.downloadBlob).not.toHaveBeenCalled()
  })

  function many() {
    sessionStorage.clear()
    for (let i = 0; i < 66; i++) storeDraft(key(owner, "src/file-" + String(i).padStart(2, "0") + ".ts"), snapshot({ draft: "local-" + i }))
    storeDraft(key(owner, "zzz/Árbol.ts"), snapshot({ draft: "texto elegido" }))
  }

  it("acota la lectura a una página y un adelanto, busca por ruta y no vuelve a escanear al escribir", async () => {
    many()
    const get = vi.spyOn(Storage.prototype, "getItem")
    const scan = vi.spyOn(Storage.prototype, "key")
    const parentSubmit = vi.fn()
    render(<div onSubmit={parentSubmit}>{view()}</div>)
    expect(scan).toHaveBeenCalledTimes(1)
    expect(get).not.toHaveBeenCalled()
    await open()
    expect(await screen.findByText("src/file-31.ts")).toBeVisible()
    expect(screen.queryByText("src/file-32.ts")).toBeNull()
    expect(get).toHaveBeenCalledTimes(33)
    expect(scan).toHaveBeenCalledTimes(68)
    fireEvent.click(screen.getByLabelText("Página siguiente"))
    expect(await screen.findByText("src/file-32.ts")).toBeVisible()
    expect(screen.queryByText("src/file-31.ts")).toBeNull()
    fireEvent.click(screen.getByLabelText("Página siguiente"))
    expect(await screen.findByText("src/file-64.ts")).toBeVisible()
    expect(screen.getByLabelText("Página siguiente")).toBeDisabled()
    fireEvent.click(screen.getByLabelText("Página anterior"))
    expect(await screen.findByText("src/file-32.ts")).toBeVisible()
    const input = screen.getByRole("searchbox", { name: "Filtrar por ruta" })
    const count = get.mock.calls.length
    for (const value of ["A", "A\u0301R", "A\u0301RBOL"]) fireEvent.change(input, { target: { value } })
    expect(get).toHaveBeenCalledTimes(count)
    expect(coreCodexApi.access).toHaveBeenCalledTimes(4)
    fireEvent.click(screen.getByLabelText("Buscar borradores"))
    expect(await screen.findByText("zzz/Árbol.ts")).toBeVisible()
    expect(parentSubmit).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledTimes(count + 1)
    expect(scan).toHaveBeenCalledTimes(68)
    expect(screen.queryByText("src/file-32.ts")).toBeNull()
    expect(projectsCodexApi.readEditorFile).not.toHaveBeenCalled()
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValueOnce(missing)
    fireEvent.click(screen.getByText("zzz/Árbol.ts"))
    expect(await screen.findByTestId("coding-recovery-text")).toHaveTextContent("texto elegido")
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledExactlyOnceWith(owner.projectId, "zzz/Árbol.ts", expect.any(AbortSignal))
    fireEvent.change(input, { target: { value: "no-existe" } })
    fireEvent.click(screen.getByLabelText("Buscar borradores"))
    expect(await screen.findByText(/No hay copias disponibles/)).toBeVisible()
    expect(text()).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Ver todos" }))
    expect(await screen.findByText("src/file-00.ts")).toBeVisible()
  })

  it.each(["Página siguiente", "Buscar borradores"])("revalida el acceso antes de %s", async name => {
    many()
    const get = vi.spyOn(Storage.prototype, "getItem")
    render(view())
    await open()
    await screen.findByText("src/file-00.ts")
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValueOnce({ ...project, chatId: "otro" })
    if (name === "Buscar borradores") fireEvent.change(screen.getByRole("searchbox"), { target: { value: "file-34" } })
    fireEvent.click(screen.getByLabelText(name))
    expect(await screen.findByRole("alert")).toHaveTextContent("acceso")
    expect(get).not.toHaveBeenCalledWith(key(owner, "src/file-34.ts"))
    expect(screen.queryByText("src/file-00.ts")).toBeNull()
    expect(screen.queryByText("src/file-34.ts")).toBeNull()
    expect(projectsCodexApi.readEditorFile).not.toHaveBeenCalled()
  })

  it("vuelve a comprobar caducidad y contenido al avanzar desde la última ruta válida", async () => {
    many()
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    storeDraft(key(owner, "src/file-32.ts"), snapshot({ savedAt: now - DRAFT_MAX_AGE_MS + 10_000 }))
    render(view())
    await open()
    await screen.findByText("src/file-31.ts")
    clock.mockReturnValue(now + 20_000)
    sessionStorage.setItem(key(owner, "src/file-33.ts"), "bad")
    fireEvent.click(screen.getByLabelText("Página siguiente"))
    expect(await screen.findByText("src/file-34.ts")).toBeVisible()
    expect(screen.queryByText("src/file-32.ts")).toBeNull()
    expect(screen.queryByText("src/file-33.ts")).toBeNull()
    expect(screen.getByText("src/file-65.ts")).toBeVisible()
    fireEvent.click(screen.getByLabelText("Página siguiente"))
    expect(await screen.findByText("zzz/Árbol.ts")).toBeVisible()
  })
})
