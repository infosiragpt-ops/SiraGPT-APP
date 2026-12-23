import * as React from "react"
import { createHash, webcrypto } from "node:crypto"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { render } from "./coding-i18n"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { CodingIdeShell } from "@/components/agentes/coding-ide-shell"
import ChatCodingPanel from "@/components/chat/chat-coding-panel"
import { useEditorDraftBuffer } from "@/hooks/use-editor-draft-buffer"
import { useChatCodingWorkspace } from "@/hooks/use-chat-coding-workspace"
import { draftKey, storeDraft } from "@/lib/agentes-coding/editor-files"
import { coreCodexApi } from "@/lib/codex/api/core"

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "chat1" }),
}))

vi.mock("@/lib/codex/api/projects", async () => {
  const actual = await vi.importActual<typeof import("@/lib/codex/api/projects")>(
    "@/lib/codex/api/projects",
  )
  return {
    ...actual,
    projectsCodexApi: {
      ...actual.projectsCodexApi,
      listProjects: vi.fn(),
      getProject: vi.fn(),
      getProjectByChat: vi.fn(),
      ensureProjectForChat: vi.fn(),
      listFilePage: vi.fn(),
      execInProject: vi.fn(),
      readFileContent: vi.fn(),
      readEditorFile: vi.fn(),
      saveWorkspaceFile: vi.fn(),
      importFiles: vi.fn(),
      startPreview: vi.fn(),
      previewStatus: vi.fn(),
      stopPreview: vi.fn(),
    },
  }
})

vi.mock("@/lib/agentes-coding/api", () => ({
  AgentesCodingApiError: class extends Error {},
  agentesCodingApi: {
    createSession: vi.fn(),
    listFiles: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    repoMap: vi.fn(),
    exec: vi.fn(),
    destroy: vi.fn(),
  },
}))

vi.mock("@/components/code/monaco-code-area", () => ({
  default: function MonacoStub({ value, onChange, readOnly, path }: { value: string; onChange?: (v: string) => void; readOnly?: boolean; path: string }) {
    // Monaco reports model changes via a native event, outside a React
    // discrete input callback. Expose both paths for the lifecycle tests.
    React.useEffect(() => {
      const change = (event: Event) => onChange?.((event as CustomEvent<string>).detail)
      window.addEventListener("test-monaco-change", change)
      return () => window.removeEventListener("test-monaco-change", change)
    }, [onChange])
    return (
      <textarea
        data-testid="monaco-stub"
        data-model-path={path}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange?.(e.target.value)}
      />
    )
  },
}))

vi.mock("@/components/agentes/coding-monaco-diff", () => ({
  default: () => <div data-testid="diff-stub" />,
}))

vi.mock("@/lib/codex/use-codex-health", async () => {
  const actual = await vi.importActual<typeof import("@/lib/codex/use-codex-health")>(
    "@/lib/codex/use-codex-health",
  )
  return { ...actual, ensureCodexPreviewOrigin: vi.fn() }
})

vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<unknown>) => {
    function DynamicStub(props: Record<string, unknown>) {
      const [Comp, setComp] = React.useState<React.ComponentType<Record<string, unknown>> | null>(null)
      React.useEffect(() => {
        let alive = true
        void loader().then((m) => {
          if (!alive) return
          const mod = m as { default?: React.ComponentType<Record<string, unknown>> }
          setComp(() => mod.default ?? (() => null))
        })
        return () => {
          alive = false
        }
      }, [])
      if (!Comp) return <div data-testid="dynamic-loading" />
      return <Comp {...props} />
    }
    return DynamicStub
  },
}))

import { projectsCodexApi } from "@/lib/codex/api/projects"
import { ensureCodexPreviewOrigin } from "@/lib/codex/use-codex-health"

const PROJECT = { id: "p1", name: "App" } as never
const REVISION = "a".repeat(64)
const NEXT_REVISION = "b".repeat(64)
const editorFile = (content: string, revision = REVISION, extra = {}) => ({
  ok: true, path: "src/a.ts", content, revision,
  sizeBytes: new TextEncoder().encode(content).byteLength, truncated: false, readOnly: false, ...extra,
})

async function renderWithProject(files: string[] = ["src/a.ts"], userId?: string) {
  vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
  vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
  vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files, truncated: false })
  vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
  const view = render(<CodingIdeShell userId={userId} />)
  await screen.findByText("a.ts")
  return view
}

const save = () => screen.getByTestId("agentes-coding-save")
const editor = () => screen.getByTestId("monaco-stub")
const storedDraft = () => JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!) ?? "null")
const lateEdit = (detail: string) => {
  act(() => { window.dispatchEvent(new CustomEvent("test-monaco-change", { detail })) })
}
async function editProject(value = "local", files?: string[]) {
  const view = await renderWithProject(files, "usuario-a")
  fireEvent.click(screen.getByText("a.ts"))
  fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value } })
  return view
}

// Espera a que el efecto del poll programe su intervalo (el montaje del
// proyecto es asíncrono; bajo carga el efecto puede ir detrás del primer
// paint) y ejecuta un tick.
async function nextPollTick(getCbs: () => Array<() => void>) {
  await waitFor(() => expect(getCbs().length).toBeGreaterThan(0))
  await act(async () => { await getCbs()[0]() })
}

describe("CodingIdeShell auto-refresh", () => {
  let intervalCbs: Array<() => void> = []
  const realSetInterval = window.setInterval.bind(window)

  beforeEach(() => {
    intervalCbs = []
    sessionStorage.clear()
    vi.mocked(projectsCodexApi.getProjectByChat).mockReset()
    vi.mocked(projectsCodexApi.listProjects).mockReset()
    vi.mocked(projectsCodexApi.listFilePage).mockReset()
    vi.mocked(projectsCodexApi.readEditorFile).mockReset()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReset()
    vi.mocked(projectsCodexApi.startPreview).mockReset()
    vi.mocked(projectsCodexApi.previewStatus).mockReset().mockResolvedValue({ running: true } as never)
    vi.mocked(projectsCodexApi.stopPreview).mockReset().mockResolvedValue({ ok: true } as never)
    vi.mocked(ensureCodexPreviewOrigin).mockReset().mockResolvedValue(null)
    // Solo capturamos nuestro poll (15s); el polling interno de
    // testing-library y otros temporizadores siguen con el reloj real.
    vi.spyOn(window, "setInterval").mockImplementation(((cb: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 15_000) {
        intervalCbs.push(cb)
        // Keep real clearInterval active for Testing Library's waitFor.
        // Negative handles cannot cancel any of the browser's timers.
        return -intervalCbs.length
      }
      return (realSetInterval as (...a: unknown[]) => number)(cb, ms, ...rest)
    }) as unknown as typeof window.setInterval)
  })

  it("cierra la búsqueda sin dejar el editor bloqueado al ofrecer recuperación de borradores", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValueOnce({
      id: "p1", name: "App", chatId: "chat1", status: "ready",
    } as never)
    await editProject("cambio sin guardar")
    fireEvent.click(screen.getByRole("button", { name: "Abrir archivo por nombre" }))
    fireEvent.click(await screen.findByTestId("coding-search-trigger"))
    const search = await screen.findByTestId("coding-search")
    fireEvent.keyDown(search, { key: "Escape", code: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("coding-search")).toBeNull())
    expect(document.body.style.pointerEvents).not.toBe("none")
    expect(editor()).toHaveValue("cambio sin guardar")
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("avisa de un listado parcial sin presentar como vacío un proyecto", async () => {
    await renderWithProject()
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: [], truncated: true })
    await nextPollTick(() => intervalCbs)
    expect(await screen.findByText(/Lista parcial/)).toBeVisible()
    expect(screen.queryByText(/Sin archivos/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Abrir archivo por nombre" }))
    expect(await screen.findByText(/solo los archivos recibidos/)).toBeVisible()
    expect(screen.queryByText(/Ningún archivo coincide/)).toBeNull()
  })

  it("programa el poll cada 15s al abrir un proyecto", async () => {
    await renderWithProject()
    // El filtro del mock solo captura el intervalo de 15s, así que basta
    // con esperar a que aparezca (el delay queda garantizado por el filtro).
    await waitFor(() => expect(intervalCbs).toHaveLength(1))
  })

  it("botón Actualizar recarga el árbol y muestra archivos nuevos", async () => {
    await renderWithProject()
    const before = vi.mocked(projectsCodexApi.listFilePage).mock.calls.length
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts", "src/b.ts"], truncated: false })
    fireEvent.click(screen.getByTestId("agentes-coding-refresh-files"))
    await screen.findByText("b.ts")
    expect(vi.mocked(projectsCodexApi.listFilePage).mock.calls.length).toBeGreaterThan(before)
  })

  it("el poll trae archivos nuevos sin tocar el error", async () => {
    await renderWithProject()
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts", "src/b.ts"], truncated: false })
    await nextPollTick(() => intervalCbs)
    await screen.findByText("b.ts")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("recuperar el foco recarga el árbol", async () => {
    await renderWithProject()
    const before = vi.mocked(projectsCodexApi.listFilePage).mock.calls.length
    window.dispatchEvent(new Event("focus"))
    await waitFor(() => {
      expect(vi.mocked(projectsCodexApi.listFilePage).mock.calls.length).toBeGreaterThan(before)
    })
  })

  it("sin dirty, el poll recarga el contenido del archivo abierto", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    const editor = (await screen.findByTestId("monaco-stub")) as HTMLTextAreaElement
    expect(editor.value).toBe("v1")
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v2-del-agente", NEXT_REVISION))
    await nextPollTick(() => intervalCbs)
    await waitFor(() => {
      expect((screen.getByTestId("monaco-stub") as HTMLTextAreaElement).value).toBe("v2-del-agente")
    })
  })

  it("con dirty, el poll NO pisa el borrador del usuario", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    const editor = (await screen.findByTestId("monaco-stub")) as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: "v1+mis-cambios" } })
    expect((screen.getByTestId("monaco-stub") as HTMLTextAreaElement).value).toBe("v1+mis-cambios")
    const readsBefore = vi.mocked(projectsCodexApi.readEditorFile).mock.calls.length
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v2-del-agente", NEXT_REVISION))
    await nextPollTick(() => intervalCbs)
    // Da un ciclo para que un re-read indebido se hiciera visible.
    await Promise.resolve()
    expect((screen.getByTestId("monaco-stub") as HTMLTextAreaElement).value).toBe("v1+mis-cambios")
    expect(vi.mocked(projectsCodexApi.readEditorFile).mock.calls.length).toBe(readsBefore)
  })

  it("el preview hace hot-restart cuando el poll detecta archivos nuevos (sin reiniciar el server)", async () => {
    vi.mocked(projectsCodexApi.startPreview).mockResolvedValue({
      devUrl: "/api/codex/projects/p1/preview/tok/app/",
      previewUrl: "/api/codex/projects/p1/preview/tok/app/",
      basePath: "/api/codex/projects/p1/preview/tok/app/",
      previewStatus: { project: "p1", ready: true, running: true },
    } as never)
    await renderWithProject()
    fireEvent.click(screen.getByTestId("agentes-coding-pane-preview"))
    fireEvent.click(screen.getByTestId("agentes-preview-start"))
    const first = await screen.findByTestId("agentes-preview-iframe")
    expect(first).toHaveAttribute("src", "/api/codex/projects/p1/preview/tok/app/")
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts", "src/b.ts"], truncated: false })
    await nextPollTick(() => intervalCbs)
    await screen.findByText("b.ts")
    await waitFor(() => {
      expect(screen.getByTestId("agentes-preview-iframe")).not.toBe(first)
    })
    expect(screen.getByTestId("agentes-preview-iframe")).toHaveAttribute("src", "/api/codex/projects/p1/preview/tok/app/")
    expect(vi.mocked(projectsCodexApi.startPreview)).toHaveBeenCalledTimes(1)
  })
  it("edición iniciada durante una lectura de polling no pierde el borrador", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    const editor = await screen.findByTestId("monaco-stub")
    let finish!: (value: any) => void
    vi.mocked(projectsCodexApi.readEditorFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await nextPollTick(() => intervalCbs)
    await waitFor(() => expect(finish).toBeDefined())
    fireEvent.change(editor, { target: { value: "borrador mientras esperaba" } })
    finish(editorFile("cambio remoto", NEXT_REVISION))
    await Promise.resolve()
    expect(editor).toHaveValue("borrador mientras esperaba")
  })

  it("un sondeo tardío no revierte la versión del agente ya recibida al recuperar el foco", async () => {
    await renderWithProject(["src/a.ts"], "usuario-a")
    fireEvent.click(screen.getByText("a.ts"))
    await screen.findByDisplayValue("v1")
    const old = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(editorFile("cambio del chat", NEXT_REVISION))
    await nextPollTick(() => intervalCbs)
    await waitFor(() => expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(2))
    fireEvent(window, new Event("focus"))
    await screen.findByDisplayValue("cambio del chat")
    expect(vi.mocked(projectsCodexApi.readEditorFile).mock.calls[1][2]?.aborted).toBe(true)
    await act(async () => { old.resolve(editorFile("v1")); await old.promise })
    expect(editor()).toHaveValue("cambio del chat")
    fireEvent.change(editor(), { target: { value: "mi nueva edición" } })
    expect(storedDraft()).toMatchObject({ original: "cambio del chat", revision: NEXT_REVISION })
  })

  it("el temporizador deja terminar una lectura lenta y vuelve a sondear al finalizar", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    await screen.findByDisplayValue("v1")
    const slow = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(editorFile("cambio siguiente", "c".repeat(64)))
    await nextPollTick(() => intervalCbs)
    await waitFor(() => expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(2))
    await nextPollTick(() => intervalCbs)
    expect(projectsCodexApi.listFilePage).toHaveBeenCalledTimes(2)
    expect(vi.mocked(projectsCodexApi.readEditorFile).mock.calls[1][2]?.aborted).toBe(false)
    await act(async () => { slow.resolve(editorFile("cambio lento", NEXT_REVISION)); await slow.promise })
    expect(editor()).toHaveValue("cambio lento")
    await nextPollTick(() => intervalCbs)
    await screen.findByDisplayValue("cambio siguiente")
  })

  it("un listado tardío tampoco retira archivos recién creados en el chat", async () => {
    await renderWithProject()
    const old = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.listFilePage>>>()
    vi.mocked(projectsCodexApi.listFilePage).mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ files: ["src/a.ts", "src/nuevo.ts"], truncated: false })
    await nextPollTick(() => intervalCbs)
    await waitFor(() => expect(projectsCodexApi.listFilePage).toHaveBeenCalledTimes(2))
    fireEvent(window, new Event("focus"))
    await screen.findByText("nuevo.ts")
    await act(async () => { old.resolve({ files: ["src/a.ts"], truncated: false }); await old.promise })
    expect(screen.getByText("nuevo.ts")).toBeVisible()
  })

  it("rechaza guardar cuando el agente modificó la versión original", async () => {
    await renderWithProject()
    vi.mocked(projectsCodexApi.importFiles).mockClear()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "mi borrador" } })
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValue(Object.assign(new Error("file_conflict"), {
      status: 409, body: { error: "file_conflict" },
    }))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await screen.findByText(/El archivo cambió en el proyecto/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledWith("p1", {
      path: "src/a.ts", content: "mi borrador", expectedRevision: REVISION,
    })
    expect(projectsCodexApi.importFiles).not.toHaveBeenCalled()
    expect(screen.getByTestId("monaco-stub")).toHaveValue("mi borrador")
  })

  it("prepara una versión manual, conserva la revisión leída y nunca escribe al comparar", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "local" } })
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(Object.assign(new Error(), {
      status: 409, body: { error: "file_conflict" },
    }))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v2", NEXT_REVISION))
    fireEvent.click(await screen.findByText("Comparar versiones"))
    await screen.findByText("Seguir con mi borrador")
    expect(screen.getByTestId("agentes-coding-save")).toBeDisabled()
    fireEvent.keyDown(screen.getByTestId("coding-file-review"), { key: "s", ctrlKey: true })
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText("Seguir con mi borrador"))
    await screen.findByText(/Borrador preparado/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("local", "c".repeat(64)))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await screen.findByText(/Guardado y comprobado/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenLastCalledWith("p1", {
      path: "src/a.ts", expectedRevision: NEXT_REVISION, content: "local",
    })
  })

  it("no repite una escritura si se perdió la confirmación y el texto ya está en el proyecto", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "local" } })
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValueOnce(new Error("Sin red"))
      .mockResolvedValue(editorFile("local", NEXT_REVISION))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    fireEvent.click(await screen.findByText("Comparar versiones"))
    await screen.findByText(/ya contiene tu borrador/)
    expect(screen.getByTestId("agentes-coding-save")).toBeDisabled()
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("si el PUT perdió el acuse, Guardar y los atajos solo releen y reconocen los bytes confirmados", async () => {
    await editProject()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(new TypeError("sin red"))
    fireEvent.click(save())
    await screen.findByText(/No pude confirmar/)
    expect(storedDraft()).toMatchObject({ draft: "local", reviewRequired: true })
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(1)
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValueOnce(new Error("sin conexión"))
    fireEvent.click(save())
    await screen.findByText("sin conexión")
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
    const read = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(read.promise)
    act(() => {
      fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
      fireEvent.keyDown(editor(), { key: "s", metaKey: true })
    })
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(3)
    read.resolve(editorFile("local", NEXT_REVISION))
    await screen.findByText(/ya contiene tu borrador/)
    expect(sessionStorage.length).toBe(0)
    expect(save()).toBeDisabled()
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("una verificación incompleta no habilita el PUT y una base intacta requiere otro gesto para escribir", async () => {
    await editProject()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(Object.assign(new Error(), { status: 502 }))
    fireEvent.click(save())
    await screen.findByText(/No pude confirmar/)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("local", NEXT_REVISION, { truncated: true }))
    fireEvent.keyDown(editor(), { key: "s", metaKey: true })
    await screen.findByText(/está incompleta/)
    expect(storedDraft()).toMatchObject({ draft: "local", revision: REVISION, reviewRequired: true })
    fireEvent.click(save())
    await screen.findByText(/sigue basado en la versión actual/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(storedDraft()).not.toHaveProperty("reviewRequired")
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("local", NEXT_REVISION))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(2)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenLastCalledWith("p1", {
      path: "src/a.ts", expectedRevision: REVISION, content: "local",
    })
  })

  it.each([401, 403, 404, 422, 429])("un rechazo HTTP %i del PUT no provoca lectura ni reintento", async status => {
    await editProject()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(Object.assign(new Error("rechazado"), { status }))
    fireEvent.click(save())
    await screen.findByText("rechazado")
    expect(screen.queryByText("Comparar versiones")).toBeNull()
    expect(storedDraft()).toMatchObject({ draft: "local", revision: REVISION })
    expect(storedDraft()).not.toHaveProperty("reviewRequired")
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(1)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("Monaco sigue editable durante el PUT y la verificación, y recupera el borrador nuevo tras cambiar de archivo", async () => {
    const files = ["src/a.ts", "src/b.ts"]
    const first = await editProject("enviado", files)
    fireEvent.click(screen.getByTestId("coding-pin-current"))
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    const check = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(check.promise)
    fireEvent.click(save())
    expect(editor()).not.toHaveAttribute("readonly")
    expect(save()).toBeDisabled()
    fireEvent.change(editor(), { target: { value: "durante PUT" } })
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
    fireEvent.click(screen.getByText("b.ts"))
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(1)
    expect(storedDraft()).toMatchObject({ original: "v1", draft: "durante PUT", reviewRequired: true })
    put.resolve({ ok: true, path: "src/a.ts", sizeBytes: 7, written: 1, revision: NEXT_REVISION, truncated: false, readOnly: false })
    await waitFor(() => expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(2))
    expect(editor()).not.toHaveAttribute("readonly")
    fireEvent.change(editor(), { target: { value: "última edición" } })
    fireEvent.keyDown(editor(), { key: "s", metaKey: true })
    check.resolve(editorFile("enviado", NEXT_REVISION))
    await screen.findByText(/Hay cambios más recientes sin guardar/)
    expect(editor()).toHaveValue("última edición")
    expect(storedDraft()).toMatchObject({ original: "enviado", revision: NEXT_REVISION, draft: "última edición" })
    expect(storedDraft()).not.toHaveProperty("reviewRequired")
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("B", REVISION, { path: "src/b.ts" }))
    fireEvent.click(screen.getByText("b.ts"))
    await screen.findByDisplayValue("B")
    first.unmount()
    await renderWithProject(files, "usuario-a")
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("enviado", NEXT_REVISION))
    fireEvent.click(screen.getByText("a.ts"))
    await screen.findByDisplayValue("última edición")
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledWith("p1", {
      path: "src/a.ts", content: "enviado", expectedRevision: REVISION,
    })
  })

  it.each(["v1", "edición tardía"])("tras la confirmación positiva conserva %s escrito durante el guardado", async latest => {
    await editProject()
    const check = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(check.promise)
    fireEvent.click(save())
    await waitFor(() => expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(2))
    lateEdit(latest)
    expect(storedDraft()).toMatchObject({ original: "v1", draft: latest, reviewRequired: true })
    check.resolve(editorFile("local", NEXT_REVISION))
    await screen.findByText(/Hay cambios más recientes sin guardar/)
    expect(editor()).toHaveValue(latest)
    expect(storedDraft()).toMatchObject({ original: "local", draft: latest, revision: NEXT_REVISION })
    expect(storedDraft()).not.toHaveProperty("reviewRequired")
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile(latest, "c".repeat(64)))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenLastCalledWith("p1", {
      path: "src/a.ts", content: latest, expectedRevision: NEXT_REVISION,
    })
    expect(sessionStorage.length).toBe(0)
  })

  it("si el PUT es incierto, conserva la vuelta al original al sondear, cambiar de pestaña y recargar", async () => {
    const first = await editProject("local", ["src/a.ts", "src/b.ts"])
    fireEvent.click(screen.getByTestId("coding-pin-current"))
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    fireEvent.click(save())
    lateEdit("v1")
    const exit = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(exit)
    expect(exit.defaultPrevented).toBe(true)
    put.reject(new TypeError("sin red"))
    await screen.findByText(/No pude confirmar/)
    expect(storedDraft()).toMatchObject({ original: "v1", draft: "v1", revision: REVISION, reviewRequired: true })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("local", NEXT_REVISION))
    await nextPollTick(() => intervalCbs)
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(1)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("B", REVISION, { path: "src/b.ts" }))
    fireEvent.click(screen.getByText("b.ts"))
    await screen.findByDisplayValue("B")
    expect(screen.getByTestId("pinned-file")).toHaveAttribute("data-dirty", "true")
    expect(screen.queryByText("Comparar versiones")).toBeNull()
    fireEvent.change(editor(), { target: { value: "B2" } })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("B2", NEXT_REVISION, { path: "src/b.ts" }))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenLastCalledWith("p1", {
      path: "src/b.ts", content: "B2", expectedRevision: REVISION,
    })
    fireEvent.click(screen.getByTestId("pinned-file").querySelector("button")!)
    await screen.findByDisplayValue("v1")
    expect(storedDraft()).toMatchObject({ draft: "v1", reviewRequired: true })
    first.unmount()
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    await screen.findByDisplayValue("v1")
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
    fireEvent.click(await screen.findByText("Seguir con mi borrador"))
    await screen.findByText(/Borrador preparado/)
    expect(storedDraft()).toMatchObject({ original: "local", draft: "v1", revision: NEXT_REVISION })
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(2)
  })

  it.each(["deshacer", "mantener", "otro texto", "sin acuse"])(
    "A→B→A no retira la copia ni reenvía al pulsar Guardar antes de terminar el PUT (%s)", async mode => {
      const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
      const first = await editProject("enviado")
      const writes = vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
      const reads = vi.mocked(projectsCodexApi.readEditorFile)
      fireEvent.click(save())
      if (mode === "deshacer") lateEdit("v1")
      const returned = mode === "deshacer" ? "v1" : "enviado"
      expect(storedDraft()).toMatchObject({ draft: returned, reviewRequired: true })
      first.unmount()
      const other = render(<CodingIdeShell conversationId="chat2" userId="usuario-a" />)
      fireEvent.click(await screen.findByText("a.ts"))
      expect(await screen.findByTestId("monaco-stub")).toHaveValue("v1")
      expect(screen.queryByTestId("coding-save-pending")).toBeNull()
      other.unmount()

      intervalCbs = []
      render(<CodingIdeShell conversationId="chat1" userId="usuario-a" />)
      fireEvent.click(await screen.findByText("a.ts"))
      expect(await screen.findByTestId("monaco-stub")).toHaveValue(returned)
      const value = mode === "otro texto" ? "todavía más reciente" : returned
      if (mode === "otro texto") lateEdit(value)
      const before = reads.mock.calls.length
      await act(async () => { fireEvent.keyDown(editor(), { ctrlKey: true, key: "s" }) })
      await act(async () => { fireEvent.keyDown(editor(), { metaKey: true, key: "s" }) })
      expect(storedDraft()).toMatchObject({ draft: value, reviewRequired: true })
      expect(writes).toHaveBeenCalledTimes(1)
      expect(reads).toHaveBeenCalledTimes(before)
      expect(save()).toBeDisabled()
      fireEvent.click(save())
      expect(screen.getByTestId("coding-save-pending")).toHaveAttribute("role", "status")
      expect(screen.queryByText(/No pude confirmar/)).toBeNull()
      expect(screen.queryByText("Comparar versiones")).toBeNull()

      if (mode === "sin acuse") {
        await act(async () => put.reject(new TypeError("sin red")))
      } else {
        reads.mockResolvedValue(editorFile("enviado", NEXT_REVISION))
        await act(async () => put.resolve({} as never))
      }
      await nextPollTick(() => intervalCbs)
      expect(editor()).toHaveValue(value)
      expect(storedDraft()).toMatchObject({ draft: value, reviewRequired: true })
      expect(screen.queryByTestId("coding-save-pending")).toBeNull()
      expect(screen.getByText(/No pude confirmar/)).toBeVisible()
      expect(save()).toBeEnabled()
      fireEvent.click(save())
      if (mode === "mantener") {
        await screen.findByText(/ya contiene tu borrador/)
        expect(sessionStorage.length).toBe(0)
      } else if (mode === "sin acuse") {
        await screen.findByText(/sigue basado en la versión actual/)
        expect(storedDraft()).toMatchObject({ original: "v1", draft: value })
      } else {
        fireEvent.click(await screen.findByText("Seguir con mi borrador"))
        await screen.findByText(/Borrador preparado/)
        expect(storedDraft()).toMatchObject({ original: "enviado", draft: value, revision: NEXT_REVISION })
      }
      expect(writes).toHaveBeenCalledTimes(1)
      expect(reads).toHaveBeenCalledTimes(before + 1)
    },
  )

  it("un PUT pendiente no bloquea la misma ruta en otra cuenta ni borra su texto al finalizar", async () => {
    const first = await editProject("texto A")
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    const writes = vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
      .mockResolvedValueOnce({} as never)
    fireEvent.click(save())
    first.unmount()
    render(<CodingIdeShell userId="usuario-b" />)
    fireEvent.click(await screen.findByText("a.ts"))
    expect(await screen.findByTestId("monaco-stub")).toHaveValue("v1")
    expect(screen.queryByTestId("coding-save-pending")).toBeNull()
    lateEdit("texto B")
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("texto B", NEXT_REVISION))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    await act(async () => put.reject(new Error("sin acuse de A")))
    expect(editor()).toHaveValue("texto B")
    expect(writes.mock.calls.map(([, payload]) => payload.content)).toEqual(["texto A", "texto B"])
    expect(storedDraft()).toMatchObject({ draft: "texto A", reviewRequired: true })
  })

  it("el sondeo tras una lectura parcial espera a que termine la escritura de la vista anterior", async () => {
    const first = await editProject()
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    fireEvent.click(save())
    first.unmount()
    intervalCbs = []
    const reads = vi.mocked(projectsCodexApi.readEditorFile)
      .mockResolvedValueOnce(editorFile("loc", NEXT_REVISION, { truncated: true }))
      .mockResolvedValue(editorFile("local", NEXT_REVISION))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    expect(await screen.findByTestId("monaco-stub")).toHaveAttribute("readonly")
    const before = reads.mock.calls.length
    await nextPollTick(() => intervalCbs)
    expect(storedDraft()).toMatchObject({ draft: "local", reviewRequired: true })
    expect(reads).toHaveBeenCalledTimes(before)
    expect(editor()).toHaveAttribute("readonly")
    expect(screen.getByTestId("coding-save-pending")).toBeVisible()
    await act(async () => put.resolve({} as never))
    await nextPollTick(() => intervalCbs)
    await screen.findByText(/ya contiene tu borrador/)
    expect(sessionStorage.length).toBe(0)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("una lectura iniciada durante el guardado no retira el borrador aunque llegue después del acuse", async () => {
    const first = await editProject()
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    fireEvent.click(save())
    first.unmount()
    const read = Promise.withResolvers<ReturnType<typeof editorFile>>()
    const reads = vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(read.promise)
      .mockResolvedValue(editorFile("local", NEXT_REVISION))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    expect(reads).toHaveBeenCalledTimes(2)
    await act(async () => put.resolve({} as never))
    await act(async () => read.resolve(editorFile("local", NEXT_REVISION)))
    expect(await screen.findByTestId("monaco-stub")).toHaveValue("local")
    expect(storedDraft()).toMatchObject({ draft: "local", reviewRequired: true })
    fireEvent.click(save())
    await screen.findByText(/ya contiene tu borrador/)
    expect(reads).toHaveBeenCalledTimes(3)
    expect(sessionStorage.length).toBe(0)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("al recargar tras un PUT sin respuesta, acepta el mismo borrador solo si la lectura está completa", async () => {
    const first = await editProject()
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    fireEvent.click(save())
    expect(storedDraft()).toMatchObject({ draft: "local", reviewRequired: true })
    first.unmount()
    intervalCbs = []
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("local", NEXT_REVISION, { truncated: true }))
      .mockResolvedValue(editorFile("local", NEXT_REVISION))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    expect(await screen.findByTestId("monaco-stub")).toHaveAttribute("readonly")
    put.reject(new TypeError("respuesta tardía"))
    expect(storedDraft()).toMatchObject({ draft: "local", reviewRequired: true })
    await nextPollTick(() => intervalCbs)
    await screen.findByText(/ya contiene tu borrador/)
    expect(save()).toBeDisabled()
    expect(sessionStorage.length).toBe(0)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("protege la última edición al reintentar tras conflicto, aunque se escriba mientras llega la comparación", async () => {
    await editProject("local anterior")
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(Object.assign(new Error(), {
      status: 409, body: { error: "file_conflict" },
    }))
    fireEvent.click(save())
    await screen.findByText(/El archivo cambió en el proyecto/)
    const read = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(read.promise)
    fireEvent.keyDown(editor(), { key: "s", metaKey: true })
    lateEdit("local nueva")
    read.resolve(editorFile("local anterior", NEXT_REVISION))
    fireEvent.click(await screen.findByText("Seguir con mi borrador"))
    await screen.findByText(/Borrador preparado/)
    expect(storedDraft()).toMatchObject({ original: "local anterior", draft: "local nueva", revision: NEXT_REVISION })
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("un borrador incierto solo se recupera y se vuelve a enviar explícitamente bajo su cuenta", async () => {
    const view = await editProject("borrador A")
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(new TypeError("sin red"))
    fireEvent.click(save())
    await screen.findByText(/No pude confirmar/)
    view.rerender(<CodingIdeShell userId="usuario-b" />)
    fireEvent.click(await screen.findByText("a.ts"))
    const second = await screen.findByTestId("monaco-stub")
    expect(second).toHaveValue("v1")
    fireEvent.keyDown(second, { key: "s", ctrlKey: true })
    expect(screen.queryByText("Comparar versiones")).toBeNull()
    fireEvent.change(second, { target: { value: "borrador B" } })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("borrador B", NEXT_REVISION))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    expect(storedDraft()).toMatchObject({ draft: "borrador A", reviewRequired: true })
    view.rerender(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    await screen.findByDisplayValue("borrador A")
    fireEvent.click(save())
    await screen.findByText(/sigue basado en la versión actual/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(2)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("borrador A", "c".repeat(64)))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    expect(vi.mocked(projectsCodexApi.saveWorkspaceFile).mock.calls.map(([, body]) => body.content))
      .toEqual(["borrador A", "borrador B", "borrador A"])
  })

  it("no trunca un archivo existente al pulsar Crear", async () => {
    await renderWithProject()
    vi.mocked(projectsCodexApi.importFiles).mockClear()
    fireEvent.change(screen.getByRole("textbox", { name: "Ruta del archivo" }), { target: { value: "src/a.ts" } })
    fireEvent.click(screen.getByRole("button", { name: "Crear" }))
    await screen.findByText(/Ese archivo ya existe/)
    expect(projectsCodexApi.importFiles).not.toHaveBeenCalled()
  })

  it("modo chat usa conversationId real, solo proyecto y terminal durable", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue({ id: "p1", name: "Mi app" } as never)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.execInProject).mockResolvedValue({ ok: false, exitCode: 7, stderr: "prueba fallida" })
    const ready = vi.fn()
    render(<CodingIdeShell conversationId="query-chat-id" embedded onProjectReady={ready} />)
    await screen.findByText("a.ts")
    expect(projectsCodexApi.getProjectByChat).toHaveBeenCalledWith("query-chat-id")
    expect(screen.queryByTestId("agentes-coding-new-session")).toBeNull()
    expect(screen.queryByTestId("agentes-coding-project-select")).toBeNull()
    fireEvent.click(screen.getByTestId("agentes-coding-pane-terminal"))
    fireEvent.change(screen.getByTestId("agentes-coding-terminal-input"), { target: { value: "npm test" } })
    fireEvent.click(screen.getByRole("button", { name: "Ejecutar" }))
    await screen.findByText(/Código de salida: 7/)
    expect(projectsCodexApi.execInProject).toHaveBeenCalledWith("p1", "npm test")
    expect(ready).toHaveBeenCalledWith(true, "p1")
  })

  it("guarda por revisión, confirma los bytes y permite el siguiente guardado", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "mi cambio" } })
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockResolvedValue({
      ok: true, path: "src/a.ts", revision: NEXT_REVISION, sizeBytes: 9,
      written: 1, truncated: false, readOnly: false,
    })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("mi cambio", NEXT_REVISION))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await waitFor(() => expect(screen.getByTestId("agentes-coding-save")).toBeDisabled())
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenLastCalledWith("p1", {
      path: "src/a.ts", content: "mi cambio", expectedRevision: REVISION,
    })
    fireEvent.change(screen.getByTestId("monaco-stub"), { target: { value: "otro cambio" } })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("otro cambio", "c".repeat(64)))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await waitFor(() => expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(2))
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenLastCalledWith("p1", {
      path: "src/a.ts", content: "otro cambio", expectedRevision: NEXT_REVISION,
    })
  })

  it("no declara guardado si la relectura devuelve otro contenido", async () => {
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "mi cambio" } })
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockResolvedValue({ ok: true } as never)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("otra escritura", NEXT_REVISION))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await screen.findByText(/No pude confirmar el contenido guardado/)
    expect(screen.getByTestId("monaco-stub")).toHaveValue("mi cambio")
    expect(screen.getByTestId("agentes-coding-save")).toBeEnabled()
  })

  it("un archivo truncado se abre en solo lectura y nunca se guarda", async () => {
    await renderWithProject()
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("", REVISION, {
      revision: null, sizeBytes: 600000, truncated: true, readOnly: true,
    }))
    fireEvent.click(screen.getByText("a.ts"))
    await screen.findByText(/solo lectura/)
    expect(await screen.findByTestId("monaco-stub")).toHaveAttribute("readonly")
    expect(screen.getByTestId("agentes-coding-save")).toBeDisabled()
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("un archivo binario no se convierte en texto editable", async () => {
    await renderWithProject()
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValue(Object.assign(new Error("binary_file"), {
      status: 415, body: { error: "binary_file" },
    }))
    fireEvent.click(screen.getByText("a.ts"))
    await screen.findByText(/archivo es binario/)
    expect(screen.queryByTestId("monaco-stub")).toBeNull()
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("no crea un archivo sobre una ruta que conserva el borrador anterior en esta pestaña", async () => {
    const state = { original: "v1", draft: "no aplicar al nuevo", revision: REVISION, savedAt: Date.now() }
    const key = draftKey("usuario-a", "p1", "src/nuevo.ts", "chat1")!
    storeDraft(key, state)
    await renderWithProject(undefined, "usuario-a")
    fireEvent.change(screen.getByRole("textbox", { name: "Ruta del archivo" }), { target: { value: "src/nuevo.ts" } })
    fireEvent.click(screen.getByRole("button", { name: "Crear" }))
    await screen.findByText(/Esa ruta tiene un borrador pendiente/)
    expect(sessionStorage.getItem(key)).toBe(JSON.stringify(state))
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
    expect(projectsCodexApi.readEditorFile).not.toHaveBeenCalled()
    expect(screen.queryByTestId("monaco-stub")).toBeNull()
  })

  it.each([true, false])("el refresco protege la copia inaccesible y recupera la lectura (borrador previo %s)", async pending => {
    await renderWithProject(undefined, "usuario-a")
    fireEvent.click(screen.getByText("a.ts"))
    await screen.findByTestId("monaco-stub")
    const key = draftKey("usuario-a", "p1", "src/a.ts", "chat1")!
    const state = { original: "v1", draft: "texto por recuperar", revision: REVISION, savedAt: Date.now() }
    if (pending) storeDraft(key, state)
    const get = Storage.prototype.getItem
    const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, candidate) {
      if (candidate === key) throw new DOMException("unavailable", "SecurityError")
      return get.call(this, candidate)
    })
    if (pending) vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v2", NEXT_REVISION))
    try {
      await nextPollTick(() => intervalCbs)
      await screen.findByText(/No se pudo leer el almacenamiento/)
      expect(editor()).toHaveAttribute("readonly")
    } finally { blocked.mockRestore() }
    expect(sessionStorage.getItem(key)).toEqual(pending ? JSON.stringify(state) : null)
    await nextPollTick(() => intervalCbs)
    await waitFor(() => expect(editor()).toHaveValue(pending ? state.draft : "v1"))
    expect(editor()).not.toHaveAttribute("readonly")
    expect(screen.queryByText(/No se pudo leer el almacenamiento/)).toBeNull()
    if (pending) expect(storedDraft()).toMatchObject({ reviewRequired: true, revision: REVISION })
    else expect(sessionStorage.getItem(key)).toBeNull()
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("crear usa expectedRevision null para no sobrescribir un archivo concurrente", async () => {
    await renderWithProject()
    fireEvent.change(screen.getByRole("textbox", { name: "Ruta del archivo" }), { target: { value: "src/nuevo.ts" } })
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValue(Object.assign(new Error("file_conflict"), {
      status: 409, body: { error: "file_conflict" },
    }))
    fireEvent.click(screen.getByRole("button", { name: "Crear" }))
    await screen.findByText(/El archivo cambió en el proyecto/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledWith("p1", {
      path: "src/nuevo.ts", content: "", expectedRevision: null,
    })
    expect(projectsCodexApi.importFiles).not.toHaveBeenCalled()
  })

  it("guardar refresca el preview aunque el árbol no cambie", async () => {
    vi.mocked(projectsCodexApi.startPreview).mockResolvedValue({ previewUrl: "/api/codex/projects/p1/preview/tok/app/", devUrl: "/api/codex/projects/p1/preview/tok/app/", basePath: "/api/codex/projects/p1/preview/tok/app/", previewStatus: { project: "p1", ready: true, running: true } })
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "mi cambio" } })
    fireEvent.click(screen.getByTestId("agentes-coding-pane-preview"))
    fireEvent.click(screen.getByTestId("agentes-preview-start"))
    const first = await screen.findByTestId("agentes-preview-iframe")
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockResolvedValue({ ok: true } as never)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("mi cambio", NEXT_REVISION))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await waitFor(() => expect(screen.getByTestId("agentes-preview-iframe")).not.toBe(first))
    expect(projectsCodexApi.startPreview).toHaveBeenCalledTimes(1)
  })

  it("el guardado real refresca el preview aunque falle la relectura", async () => {
    vi.mocked(projectsCodexApi.startPreview).mockResolvedValue({ previewUrl: "/api/codex/projects/p1/preview/tok/app/", devUrl: "/api/codex/projects/p1/preview/tok/app/", basePath: "/api/codex/projects/p1/preview/tok/app/", previewStatus: { project: "p1", ready: true, running: true } })
    await renderWithProject()
    fireEvent.click(screen.getByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "mi cambio" } })
    fireEvent.click(screen.getByTestId("agentes-coding-pane-preview"))
    fireEvent.click(screen.getByTestId("agentes-preview-start"))
    const first = await screen.findByTestId("agentes-preview-iframe")
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockResolvedValue({ ok: true } as never)
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValue(new Error("No pude releer el archivo"))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await screen.findByText("No pude releer el archivo")
    await waitFor(() => expect(screen.getByTestId("agentes-preview-iframe")).not.toBe(first))
    fireEvent.click(screen.getByTestId("agentes-coding-pane-editor"))
    expect(await screen.findByTestId("monaco-stub")).toHaveValue("mi cambio")
    expect(screen.getByTestId("agentes-coding-save")).toBeEnabled()
    expect(projectsCodexApi.startPreview).toHaveBeenCalledTimes(1)
  })

  it("un poll sin cambios no recarga el preview", async () => {
    vi.mocked(projectsCodexApi.startPreview).mockResolvedValue({ previewUrl: "/api/codex/projects/p1/preview/tok/app/", devUrl: "/api/codex/projects/p1/preview/tok/app/", basePath: "/api/codex/projects/p1/preview/tok/app/", previewStatus: { project: "p1", ready: true, running: true } })
    await renderWithProject()
    fireEvent.click(screen.getByTestId("agentes-coding-pane-preview"))
    fireEvent.click(screen.getByTestId("agentes-preview-start"))
    const first = await screen.findByTestId("agentes-preview-iframe")
    await nextPollTick(() => intervalCbs)
    await Promise.resolve()
    expect(screen.getByTestId("agentes-preview-iframe")).toBe(first)
  })

  it("al salir en el mismo turno de una edición conserva el último valor y al deshacer lo descarta", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    const editor = await screen.findByTestId("monaco-stub")
    fireEvent.change(editor, { target: { value: "primera edición" } })
    const key = sessionStorage.key(0)!
    const editAndLeave = (value: string, eventName: string) => {
      let atExit: string | null = null
      const event = new Event(eventName, { cancelable: true })
      act(() => {
        window.dispatchEvent(new CustomEvent("test-monaco-change", { detail: value }))
        window.dispatchEvent(event)
        atExit = sessionStorage.getItem(key)
      })
      return { blocked: event.defaultPrevented, saved: JSON.parse(atExit ?? "null") }
    }
    expect(editAndLeave("última edición", "beforeunload")).toMatchObject({
      blocked: true, saved: { draft: "última edición", original: "v1", revision: REVISION },
    })
    expect(editAndLeave("nueva edición", "pagehide")).toMatchObject({
      blocked: false, saved: { draft: "nueva edición", original: "v1", revision: REVISION },
    })
    expect(editAndLeave("v1", "beforeunload")).toEqual({ blocked: false, saved: null })
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("conserva la revisión original al recuperar un borrador y exige comparar si ya cambió el proyecto", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    const first = render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "borrador pendiente" } })
    first.unmount()
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("nuevo remoto", NEXT_REVISION))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    await screen.findByText(/Recuperé tu borrador. El archivo cambió/)
    expect(screen.getByTestId("monaco-stub")).toHaveValue("borrador pendiente")
    expect(storedDraft()).toMatchObject({ original: "v1", draft: "borrador pendiente", revision: REVISION })
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    await screen.findByText("Seguir con mi borrador")
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
    expect(storedDraft()).toMatchObject({ original: "v1", draft: "borrador pendiente", revision: REVISION })
  })

  it("una lectura truncada al volver no destruye un borrador y el siguiente sondeo completo lo recupera", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    const first = render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "pendiente" } })
    const key = sessionStorage.key(0)!
    const pending = sessionStorage.getItem(key)
    expect(pending).toContain("pendiente")
    first.unmount()
    intervalCbs = []
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("parte", NEXT_REVISION, { truncated: true }))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    expect(await screen.findByTestId("monaco-stub")).toHaveAttribute("readonly")
    expect(sessionStorage.getItem(key)).toBe(pending)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("externo", NEXT_REVISION))
    await nextPollTick(() => intervalCbs)
    await screen.findByText(/Recuperé tu borrador. El archivo cambió/)
    expect(screen.getByTestId("monaco-stub")).toHaveValue("pendiente")
    expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject({ draft: "pendiente", original: "v1", revision: REVISION })
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("no muestra el borrador de otra cuenta", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    const first = render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "borrador privado" } })
    first.unmount()
    render(<CodingIdeShell userId="usuario-b" />)
    fireEvent.click(await screen.findByText("a.ts"))
    expect(await screen.findByTestId("monaco-stub")).toHaveValue("v1")
  })

  it("conserva la recuperación si falla abrir otro archivo o crearlo", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts", "src/b.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "borrador" } })
    const key = sessionStorage.key(0)!
    const pending = sessionStorage.getItem(key)
    expect(pending).toContain("borrador")
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValueOnce(new Error("Error de lectura"))
    fireEvent.click(screen.getByText("b.ts"))
    await screen.findByText("Error de lectura")
    expect(sessionStorage.getItem(key)).toBe(pending)
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(new Error("Error de escritura"))
    fireEvent.click(screen.getByRole("button", { name: "Crear" }))
    await screen.findByText("Error de escritura")
    expect(sessionStorage.getItem(key)).toBe(pending)
    expect(screen.getByTestId("monaco-stub")).toHaveValue("borrador")
  })

  it("ignora una comparación atrasada al cambiar la cuenta del editor", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    const ui = render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "usuario a" } })
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(Object.assign(new Error(), {
      status: 409, body: { error: "file_conflict" },
    }))
    fireEvent.click(screen.getByTestId("agentes-coding-save"))
    const response = Promise.withResolvers<ReturnType<typeof editorFile>>()
    vi.mocked(projectsCodexApi.readEditorFile).mockReturnValueOnce(response.promise)
    fireEvent.click(await screen.findByText("Comparar versiones"))
    ui.rerender(<CodingIdeShell userId="usuario-b" />)
    await waitFor(() => expect(projectsCodexApi.getProjectByChat).toHaveBeenCalledTimes(2))
    response.resolve(editorFile("proyecto a", NEXT_REVISION))
    fireEvent.click(await screen.findByText("a.ts"))
    expect(await screen.findByTestId("monaco-stub")).toHaveValue("v1")
    expect(screen.queryByTestId("coding-file-review")).toBeNull()
    expect(screen.queryByText("Comparar versiones")).toBeNull()
  })

  it("elimina el borrador al descartarlo explícitamente", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true)
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    const first = render(<CodingIdeShell userId="usuario-a" onClose={vi.fn()} />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "borrador pendiente" } })
    expect(sessionStorage.length).toBe(1)
    fireEvent.click(screen.getByTestId("agentes-coding-ide-collapse"))
    expect(sessionStorage.length).toBe(0)
    first.unmount()
  })

  it("avisa al recargar con cambios y no persiste contenido sensible", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "Authorization: Bearer example_test_only" } })
    expect(sessionStorage.length).toBe(0)
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it("deshacer hasta el original elimina el borrador anterior", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    const editor = await screen.findByTestId("monaco-stub")
    fireEvent.change(editor, { target: { value: "cambio deshecho" } })
    expect(sessionStorage.length).toBe(1)
    fireEvent.change(editor, { target: { value: "v1" } })
    expect(sessionStorage.length).toBe(0)
  })

  it("cambiar de cuenta en el mismo montaje no copia el borrador anterior", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/a.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("v1"))
    const view = render(<CodingIdeShell userId="usuario-a" />)
    fireEvent.click(await screen.findByText("a.ts"))
    fireEvent.change(await screen.findByTestId("monaco-stub"), { target: { value: "borrador de A" } })
    const previousModel = screen.getByTestId("monaco-stub").getAttribute("data-model-path")
    expect(previousModel).toBeTruthy()
    view.rerender(<CodingIdeShell userId="usuario-b" />)
    fireEvent.click(await screen.findByText("a.ts"))
    const nextEditor = await screen.findByTestId("monaco-stub")
    expect(nextEditor).toHaveValue("v1")
    expect(nextEditor).not.toHaveAttribute("data-model-path", previousModel)
    expect(sessionStorage.length).toBe(1)
  })

  it("crear un archivo confirma su nueva versión y actualiza el árbol", async () => {
    await renderWithProject()
    const paths = ["src/a.ts"]
    vi.mocked(projectsCodexApi.listFilePage).mockImplementation(async () => ({ files: [...paths], truncated: false }))
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockImplementation(async () => {
      paths.push("src/nuevo.ts")
      return { ok: true, path: "src/nuevo.ts", revision: NEXT_REVISION, sizeBytes: 0, written: 1, truncated: false, readOnly: false }
    })
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("", NEXT_REVISION, { path: "src/nuevo.ts" }))
    fireEvent.change(screen.getByRole("textbox", { name: "Ruta del archivo" }), { target: { value: "src/nuevo.ts" } })
    fireEvent.click(screen.getByRole("button", { name: "Crear" }))
    await screen.findByRole("button", { name: "nuevo.ts" })
    expect(await screen.findByTestId("monaco-stub")).toHaveValue("")
    expect(screen.getByTestId("monaco-stub")).not.toHaveAttribute("readonly")
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledWith("p1", {
      path: "src/nuevo.ts", content: "", expectedRevision: null,
    })
  })

})

// The chat header removes the side panel without the editor's own discard
// button. Exercise the panel and editor with synthetic permission responses.
function CodingView({ hidden = false, user = "usuario-a", chat = "chat1", project = "p1" } = {}) {
  const draftBuffer = useEditorDraftBuffer(user, chat, project)
  const [open, setOpen] = React.useState(true)
  const onProjectReady = React.useCallback(() => {}, [])
  return hidden || !open ? null : <ChatCodingPanel key={draftBuffer?.scope} chatId={chat}
    userId={user} draftBuffer={draftBuffer} onClose={() => setOpen(false)} onProjectReady={onProjectReady} />
}

// Include the parent lookup and the editor's onProjectReady revalidation.
// Removing the binding unmounts the panel and clears its volatile drafts.
function LinkedCodingView({ hidden = false, user = "usuario-a" } = {}) {
  const { workspace, onProjectReady, projectCheck } = useChatCodingWorkspace(user, "chat1")
  const draftBuffer = useEditorDraftBuffer(user, "chat1", workspace?.projectId)
  return hidden || !workspace ? null : <ChatCodingPanel key={draftBuffer?.scope} chatId="chat1"
    userId={user} draftBuffer={draftBuffer} onClose={() => {}} onProjectReady={onProjectReady} projectCheck={projectCheck} />
}

describe("Borradores al alternar entre Chat y Coding", () => {
  const access = { ok: true, enabled: true, canRun: true, allowlistConfigured: true }
  const synthetic = "Authorization: Bearer example_test_only"
  const warnOnExit = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  const select = async (path = "a.ts") => {
    fireEvent.click(await screen.findByText(path))
    return screen.findByTestId("monaco-stub")
  }
  const change = (value: string) => fireEvent.change(editor(), { target: { value } })
  const full = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError")
  })

  beforeEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
    vi.spyOn(coreCodexApi, "access").mockResolvedValue(access)
    vi.mocked(projectsCodexApi.getProjectByChat).mockReset().mockResolvedValue(PROJECT)
    vi.mocked(projectsCodexApi.listProjects).mockReset().mockResolvedValue([])
    vi.mocked(projectsCodexApi.listFilePage).mockReset().mockResolvedValue({ files: ["src/a.ts", "src/b.ts"], truncated: false })
    vi.mocked(projectsCodexApi.readEditorFile).mockReset().mockImplementation(async (_id, path) => editorFile("v1", REVISION, { path }))
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReset()
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it("abre y reanuda Coding sin esperar el catálogo de proyectos que no muestra el chat", async () => {
    const catalog = Promise.withResolvers<never[]>()
    const permission = Promise.withResolvers<typeof access>()
    vi.mocked(projectsCodexApi.listProjects).mockReturnValue(catalog.promise)
    vi.mocked(coreCodexApi.access).mockReturnValueOnce(permission.promise)
    const view = render(<CodingView />)
    try {
      expect(projectsCodexApi.getProjectByChat).not.toHaveBeenCalled()
      expect(projectsCodexApi.listFilePage).not.toHaveBeenCalled()
      await act(async () => { permission.resolve(access) })
      expect(projectsCodexApi.getProjectByChat).toHaveBeenCalledWith("chat1")
      expect(projectsCodexApi.listFilePage).toHaveBeenCalledWith("p1")
      expect(screen.getByText("a.ts")).toBeVisible()
      view.rerender(<CodingView hidden />)
      await act(async () => { view.rerender(<CodingView />) })
      expect(coreCodexApi.access).toHaveBeenCalledTimes(2)
      expect(projectsCodexApi.getProjectByChat).toHaveBeenCalledTimes(2)
      expect(projectsCodexApi.listFilePage).toHaveBeenCalledTimes(2)
      expect(screen.getByText("a.ts")).toBeVisible()
      expect(projectsCodexApi.listProjects).not.toHaveBeenCalled()
      expect(screen.queryByTestId("agentes-coding-project-select")).toBeNull()
    } finally {
      await act(async () => { catalog.resolve([]) })
    }
  })

  it("tras crear desde el chat abre el árbol vinculado sin descargar el catálogo", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockRejectedValueOnce({ status: 404 })
    const ensure = vi.mocked(projectsCodexApi.ensureProjectForChat).mockReset()
      .mockResolvedValue({ project: PROJECT, chatId: "chat1", reused: false })
    render(<CodingView />)
    const create = await screen.findByTestId("agentes-coding-new-project")
    await waitFor(() => expect(create).toBeEnabled())
    expect(ensure).not.toHaveBeenCalled()
    fireEvent.click(create)
    await screen.findByText("a.ts")
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(projectsCodexApi.listFilePage).toHaveBeenCalledWith("p1")
    expect(projectsCodexApi.listProjects).not.toHaveBeenCalled()
  })

  it("conserva el catálogo en el editor independiente que sí permite cambiar de proyecto", async () => {
    vi.mocked(projectsCodexApi.listProjects).mockResolvedValue([PROJECT])
    render(<CodingIdeShell userId="usuario-a" />)
    await screen.findByText("a.ts")
    expect(projectsCodexApi.listProjects).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("agentes-coding-project-select")).toHaveDisplayValue("App")
  })

  it("una comprobación tardía interrumpida no cierra los archivos y permite otro GET sin perder la última edición", async () => {
    const project = { id: "p1", chatId: "chat1", name: "App", status: "ready", workspacePath: null, previewUrl: null, error: null }
    const late = Promise.withResolvers<typeof project>(), retry = Promise.withResolvers<typeof project>()
    const lookup = vi.mocked(projectsCodexApi.getProjectByChat)
      .mockResolvedValueOnce(project).mockResolvedValueOnce(project)
      .mockReturnValueOnce(late.promise).mockReturnValueOnce(retry.promise).mockResolvedValue(project)
    const view = render(<LinkedCodingView />)
    await select()
    expect(lookup).toHaveBeenCalledTimes(3)
    full()
    change("local A")
    fireEvent.click(screen.getByTestId("coding-pin-current"))
    fireEvent.click(screen.getByText("b.ts"))
    await waitFor(() => expect(editor().getAttribute("data-model-path")).toContain("b.ts"))
    change("local B")
    await act(async () => { late.reject(Object.assign(new Error("ocupado"), { status: 503 })) })
    expect(screen.getByText(/No se pudo volver a comprobar/)).toHaveAttribute("role", "status")
    expect(editor()).toHaveValue("local B")
    expect(warnOnExit()).toBe(true)
    const again = screen.getByRole("button", { name: "Volver a comprobar el proyecto" })
    fireEvent.click(again)
    expect(again).toBeDisabled()
    fireEvent.click(again)
    expect(lookup).toHaveBeenCalledTimes(4)
    expect(lookup).toHaveBeenLastCalledWith("chat1")
    change("última edición")
    await act(async () => { retry.resolve(project) })
    expect(screen.queryByText(/Volver a comprobar el proyecto/)).toBeNull()
    expect(editor()).toHaveValue("última edición")
    expect(coreCodexApi.access).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledTimes(4)
    view.rerender(<LinkedCodingView hidden />)
    expect(warnOnExit()).toBe(true)
    view.rerender(<LinkedCodingView />)
    expect(await select("b.ts")).toHaveValue("última edición")
    view.rerender(<LinkedCodingView hidden />)
    view.rerender(<LinkedCodingView />)
    expect(await select()).toHaveValue("local A")
    view.rerender(<LinkedCodingView user="usuario-b" />)
    expect(await select()).toHaveValue("v1")
    expect(warnOnExit()).toBe(false)
    expect(sessionStorage.length).toBe(0)
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it.each(["normal", "lleno", "sensible"])("mantiene el texto con almacenamiento %s y avisa al salir si queda en memoria", async mode => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true)
    const view = render(<CodingView />)
    await select()
    const text = mode === "sensible" ? synthetic : "mi borrador"
    if (mode === "lleno") full()
    change(text)
    expect(sessionStorage.length).toBe(mode === "normal" ? 1 : 0)
    expect(Boolean(screen.queryByTestId("coding-temporary-drafts"))).toBe(mode !== "normal")
    view.rerender(<CodingView hidden />)
    expect(screen.queryByTestId("monaco-stub")).toBeNull()
    expect(warnOnExit()).toBe(mode !== "normal")
    view.rerender(<CodingView />)
    expect(await select()).toHaveValue(text)
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()

    expect(confirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("agentes-coding-ide-collapse"))
    expect(editor()).toHaveValue(text)
    fireEvent.click(screen.getByTestId("agentes-coding-ide-collapse"))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(warnOnExit()).toBe(false)
    expect(sessionStorage.length).toBe(0)
  })

  it("separa dos vistas simultáneas y revalida el permiso antes de mostrar el archivo", async () => {
    const first = render(<CodingView />)
    await select()
    change(synthetic)
    first.rerender(<CodingView hidden />)
    const other = render(<CodingView />)
    expect(await select()).toHaveValue("v1")
    expect(screen.queryByTestId("coding-temporary-drafts")).toBeNull()
    other.unmount()

    vi.mocked(coreCodexApi.access).mockResolvedValueOnce({ ...access, canRun: false })
    first.rerender(<CodingView />)
    expect(await screen.findByRole("alert")).toHaveTextContent(/no está habilitada/)
    expect(screen.queryByTestId("coding-temporary-drafts")).toBeNull()
    expect(screen.queryByTestId("monaco-stub")).toBeNull()
    expect(projectsCodexApi.readEditorFile).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    expect(await select()).toHaveValue(synthetic)
    expect(sessionStorage.length).toBe(0)
  })

  it.each([{ user: "usuario-b" }, { chat: "chat2" }, { project: "p2" }])("vacía los cambios privados al cambiar de ámbito %j, también al volver", async next => {
    const view = render(<CodingView />)
    await select()
    change(synthetic)
    view.rerender(<CodingView hidden />)
    expect(warnOnExit()).toBe(true)
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValueOnce({ id: next.project ?? "p1", name: "App" } as never)
    view.rerender(<CodingView {...next} />)
    expect(warnOnExit()).toBe(false)
    expect(await select()).toHaveValue("v1")
    expect(screen.queryByTestId("coding-temporary-drafts")).toBeNull()
    view.rerender(<CodingView />)
    expect(await select()).toHaveValue("v1")
    expect(warnOnExit()).toBe(false)
  })

  it("recuperación de pendientes: una vuelta al original sin acuse no bloquea el parche de otro archivo", async () => {
    vi.stubGlobal("crypto", webcrypto)
    const revision = createHash("sha256").update("v1").digest("hex")
    vi.mocked(projectsCodexApi.readEditorFile).mockImplementation(async (_id, path) => editorFile("v1", revision, { path }))
    render(<CodingView />)
    await select()
    fireEvent.click(screen.getByTestId("coding-pin-current"))
    change("enviado")
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    fireEvent.click(save())
    lateEdit("v1")
    await act(async () => { put.reject(new TypeError("Sin acuse")) })
    expect(storedDraft()).toMatchObject({ draft: "v1", reviewRequired: true })
    fireEvent.click(screen.getByText("b.ts"))
    await waitFor(() => expect(editor().getAttribute("data-model-path")).toContain("b.ts"))
    change("segundo cambio")
    fireEvent.click(screen.getByTestId("agentes-coding-pane-changes"))
    expect(await screen.findByTestId("draft-patch-file")).toHaveTextContent("src/b.ts")
    expect(screen.getByTestId("draft-blocked")).toHaveTextContent("src/a.ts")
    expect(screen.getByTestId("draft-download")).toBeEnabled()
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledTimes(1)
  })

  it("recuperación de pendientes: descubre el borrador aunque el archivo ya no aparezca en el proyecto", async () => {
    vi.mocked(projectsCodexApi.getProjectByChat).mockResolvedValue({ id: "p1", status: "ready", chatId: "chat1" } as never)
    const view = render(<CodingView />)
    await select()
    change("borrador anterior al cambio de nombre")
    view.rerender(<CodingView hidden />)
    vi.mocked(projectsCodexApi.listFilePage).mockResolvedValue({ files: ["src/b.ts"], truncated: false })
    view.rerender(<CodingView />)
    await screen.findByText("b.ts")
    expect(storedDraft().draft).toBe("borrador anterior al cambio de nombre")
    expect(await screen.findByTestId("coding-recovery-open")).toBeEnabled()
    await select("b.ts")
    change("edición nueva en otra ruta")
    vi.mocked(projectsCodexApi.readEditorFile).mockRejectedValueOnce({ status: 404, body: { error: "file_not_found" } })
    fireEvent.click(screen.getByTestId("coding-recovery-open"))
    fireEvent.click(await screen.findByText("src/a.ts"))
    const copy = await screen.findByTestId("coding-recovery-text")
    expect(copy).toHaveTextContent("borrador anterior al cambio de nombre")
    expect(fireEvent.keyDown(copy, { key: "s", ctrlKey: true })).toBe(false)
    expect(fireEvent.keyDown(screen.getByTestId("coding-recovery-download"), { key: "s", metaKey: true })).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }))
    expect(editor()).toHaveValue("edición nueva en otra ruta")
    expect(sessionStorage.length).toBe(2)
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockRejectedValueOnce(new Error("sin acuse de prueba"))
    await act(async () => { fireEvent.keyDown(editor(), { key: "s", ctrlKey: true }) })
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledExactlyOnceWith("p1", {
      path: "src/b.ts", content: "edición nueva en otra ruta", expectedRevision: REVISION,
    })
  })

  it("recuperación de pendientes: si falla la lectura de la copia no la elimina al abrir el archivo", async () => {
    const view = render(<CodingView />)
    await select()
    change("pendiente antes del fallo de lectura")
    view.rerender(<CodingView hidden />)
    const key = sessionStorage.key(0)!
    const original = sessionStorage.getItem(key)
    view.rerender(<CodingView />)
    await screen.findByText("a.ts")
    const read = Storage.prototype.getItem
    const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
      if (name === key) throw new DOMException("No disponible", "SecurityError")
      return read.call(this, name)
    })
    await act(async () => { fireEvent.click(screen.getByText("a.ts")) })
    blocked.mockRestore()
    expect(sessionStorage.getItem(key)).toBe(original)
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
  })

  it("ocultar el editor durante el PUT conserva una edición tardía aunque vuelva al original", async () => {
    const view = render(<CodingView />)
    await select()
    full()
    change("enviado")
    const put = Promise.withResolvers<Awaited<ReturnType<typeof projectsCodexApi.saveWorkspaceFile>>>()
    vi.mocked(projectsCodexApi.saveWorkspaceFile).mockReturnValueOnce(put.promise)
    fireEvent.click(save())
    lateEdit("v1")
    view.rerender(<CodingView hidden />)
    expect(warnOnExit()).toBe(true)
    put.reject(new TypeError("Sin acuse"))
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("enviado", NEXT_REVISION))
    view.rerender(<CodingView />)
    expect(await select()).toHaveValue("v1")
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
    await screen.findByTestId("coding-file-review")
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledExactlyOnceWith("p1", {
      path: "src/a.ts", content: "enviado", expectedRevision: REVISION,
    })
    expect(sessionStorage.length).toBe(0)
  })

  it("retira la copia temporal al poder guardar el último borrador en la pestaña", async () => {
    const view = render(<CodingView />)
    await select()
    change("viejo")
    const unavailable = full()
    change("pendiente")
    expect(sessionStorage.length).toBe(0)
    expect(screen.getByTestId("coding-temporary-drafts")).toBeVisible()
    unavailable.mockRestore()
    change("último")
    expect(storedDraft()?.draft).toBe("último")
    view.rerender(<CodingView hidden />)
    expect(warnOnExit()).toBe(false)
    view.rerender(<CodingView />)
    expect(await select()).toHaveValue("último")
    expect(screen.queryByTestId("coding-temporary-drafts")).toBeNull()
  })

  it("mantiene dos archivos, exige comparar si cambia la revisión y solo escribe por petición expresa", async () => {
    const view = render(<CodingView />)
    await select()
    full()
    change("cambio a")
    fireEvent.click(screen.getByTestId("coding-pin-current"))
    await select("b.ts")
    change("cambio b")
    view.rerender(<CodingView hidden />)
    view.rerender(<CodingView />)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValue(editorFile("remoto", NEXT_REVISION))
    expect(await select()).toHaveValue("cambio a")
    expect(await screen.findByText("Comparar versiones")).toBeVisible()
    fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
    await screen.findByTestId("coding-file-review")
    expect(projectsCodexApi.saveWorkspaceFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText("Seguir con mi borrador"))
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("cambio a", "c".repeat(64)))
    fireEvent.click(save())
    await screen.findByText(/Guardado y comprobado/)
    expect(projectsCodexApi.saveWorkspaceFile).toHaveBeenCalledExactlyOnceWith("p1", {
      path: "src/a.ts", content: "cambio a", expectedRevision: NEXT_REVISION,
    })
    view.rerender(<CodingView hidden />)
    expect(warnOnExit()).toBe(true)
    view.rerender(<CodingView />)
    vi.mocked(projectsCodexApi.readEditorFile).mockResolvedValueOnce(editorFile("v1", REVISION, { path: "src/b.ts" }))
    expect(await select("b.ts")).toHaveValue("cambio b")
    change("v1")
    expect(screen.queryByTestId("coding-temporary-drafts")).toBeNull()
    view.rerender(<CodingView hidden />)
    expect(warnOnExit()).toBe(false)
  })
})
