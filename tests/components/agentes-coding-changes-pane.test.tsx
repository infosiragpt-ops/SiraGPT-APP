import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { CodingChangesPane, splitUnifiedDiff } from "@/components/agentes/coding-changes-pane"
import { projectsCodexApi } from "@/lib/codex/api/projects"

vi.mock("@/lib/codex/api/projects", () => ({
  projectsCodexApi: {
    getWorkspaceChanges: vi.fn(),
    publishWorkspace: vi.fn(),
  },
}))

const sourceControl = {
  repository: "https://github.com/acme/app.git",
  webUrl: "https://github.com/acme/app",
  fullName: "acme/app",
  private: true,
  defaultBranch: "production-main",
  sourceBranch: "production-main",
}

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1,2 @@",
  "-old",
  "+new",
  "+more",
  "diff --git a/notes.md b/notes.md",
  "--- /dev/null",
  "+++ b/notes.md",
  "@@ -0,0 +1 @@",
  "+hola",
  "Binary files /dev/null and b/bin/blob.dat differ",
].join("\n")

const changes = {
  ok: true,
  revision: "a".repeat(64),
  base: { branch: "production-main", sha: "basesha1" },
  head: { branch: "production-main", sha: "headsha2", ahead: 0 },
  files: [
    { path: "src/a.ts", status: "modified" as const, additions: 2, deletions: 1, binary: false, uncommitted: true },
    { path: "notes.md", status: "untracked" as const, additions: 1, deletions: 0, binary: false, uncommitted: true },
    { path: "bin/blob.dat", status: "untracked" as const, additions: 0, deletions: 0, binary: true, uncommitted: true },
  ],
  filesChanged: 3,
  additions: 3,
  deletions: 1,
  diff: DIFF,
  truncated: false,
  dirty: true,
  repository: { url: "https://github.com/acme/app", fullName: "acme/app" },
}

function http428(plan: Record<string, unknown>) {
  return Object.assign(new Error("codex http 428"), { status: 428, body: { error: "confirmation_required", plan } })
}

describe("splitUnifiedDiff", () => {
  it("separa por archivo usando la ruta destino y agrupa binarios sueltos", () => {
    const sections = splitUnifiedDiff(DIFF)
    expect(sections.map((s) => s.path)).toEqual(["src/a.ts", "notes.md", "bin/blob.dat"])
    expect(sections[0].text).toContain("+more")
    expect(sections[0].text).not.toContain("+hola")
    expect(splitUnifiedDiff("")).toEqual([])
  })
})

describe("CodingChangesPane", () => {
  const ready = {
    revision: changes.revision, approval: "recibo-de-prueba",
    status: "ready_to_publish", base: changes.base.branch, branch: "run/ficticio", repository: changes.repository.url,
    files: changes.filesChanged, additions: changes.additions, deletions: changes.deletions, hasGithubToken: true,
  }
  const newer = { ...changes, files: [changes.files[1]], filesChanged: 1, additions: 1, deletions: 0, diff: DIFF.slice(DIFF.indexOf("diff --git a/notes.md")) }
  const panel = (version = 0, source = sourceControl) => <CodingChangesPane projectId="p1" sourceControl={source} fileVersion={version} />
  const confirm = () => screen.queryByTestId("agentes-coding-changes-pr-confirm")
  const requestPlan = () => fireEvent.click(screen.getByTestId("agentes-coding-changes-pr-create"))

  beforeEach(() => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockReset()
    vi.mocked(projectsCodexApi.publishWorkspace).mockReset()
  })

  it("sin repo vinculado muestra la pista y no consulta el backend", () => {
    render(<CodingChangesPane projectId="p1" sourceControl={null} fileVersion={0} />)
    expect(screen.getByTestId("agentes-coding-changes-unlinked")).toBeInTheDocument()
    expect(projectsCodexApi.getWorkspaceChanges).not.toHaveBeenCalled()
  })

  it.each([
    { repository: { ...changes.repository, url: "https://github.com/acme/otra" } },
    { repository: { ...changes.repository, fullName: "otro/app" } },
    { base: { ...changes.base, branch: "otra" } },
    { ok: false },
  ])("descarta diferencias de un destino incompatible antes de mostrar el código (%j)", async incorrect => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue({ ...changes, ...incorrect })
    render(panel())
    expect(await screen.findByRole("alert")).toHaveTextContent("repositorio y la rama")
    expect(screen.queryByText("+more")).toBeNull()
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeDisabled()
    requestPlan()
    expect(projectsCodexApi.publishWorkspace).not.toHaveBeenCalled()
  })

  it("la propuesta muestra el repositorio, avisa del alcance y se puede descartar sin una confirmación", async () => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue(changes)
    const plans = vi.mocked(projectsCodexApi.publishWorkspace).mockRejectedValueOnce(http428(ready))
    render(panel())
    fireEvent.click((await screen.findAllByTestId("agentes-coding-changes-file"))[1])
    fireEvent.change(screen.getByLabelText("Título del PR"), { target: { value: "Mi propuesta" } })
    requestPlan()
    const proposal = await screen.findByTestId("agentes-coding-changes-plan")
    expect(proposal).toHaveTextContent("acme/app")
    expect(proposal).toHaveTextContent("Todos los archivos")
    expect(confirm()).toHaveAttribute("aria-describedby", proposal.id)
    expect(proposal).toHaveFocus()
    fireEvent.click(confirm()!, { detail: 2 })
    expect(plans).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Cancelar revisión" }))
    expect(confirm()).toBeNull()
    expect(screen.getByLabelText("Título del PR")).toHaveValue("Mi propuesta")
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toHaveFocus()
    expect(plans.mock.calls.map(([, input]) => input.confirm)).toEqual([false])
  })

  it("un GET anterior no puede restaurar un diff reemplazado por otro más reciente", async () => {
    const late = Promise.withResolvers<typeof changes>()
    const reads = vi.mocked(projectsCodexApi.getWorkspaceChanges)
      .mockReturnValueOnce(late.promise).mockResolvedValueOnce(newer)
    const view = render(panel())
    view.rerender(panel(1))
    expect(reads.mock.calls[0][1]?.aborted).toBe(true)
    expect(await screen.findByTestId("agentes-coding-changes-summary")).toHaveTextContent("1 archivo")
    await act(async () => { late.resolve(changes) })
    expect(screen.getByTestId("agentes-coding-changes-summary")).toHaveTextContent("1 archivo")
    expect(projectsCodexApi.publishWorkspace).not.toHaveBeenCalled()
  })

  it.each(["actualizar", "título", "rama"])("retira la confirmación al cambiar la revisión (%s)", async mode => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValueOnce(changes)
      .mockResolvedValueOnce(mode === "rama" ? { ...newer, base: { ...newer.base, branch: "otra" } } : newer)
    const plans = vi.mocked(projectsCodexApi.publishWorkspace).mockRejectedValueOnce(http428(ready))
    const view = render(panel())
    await screen.findByTestId("agentes-coding-changes-summary")
    requestPlan()
    expect(await screen.findByTestId("agentes-coding-changes-pr-confirm")).toBeEnabled()
    if (mode === "título") {
      fireEvent.change(screen.getByLabelText("Título del PR"), { target: { value: "Otro título" } })
    } else {
      if (mode === "rama") view.rerender(panel(0, { ...sourceControl, sourceBranch: "otra" }))
      else fireEvent.click(screen.getByTestId("agentes-coding-changes-refresh"))
      await waitFor(() => expect(screen.getByTestId("agentes-coding-changes-summary")).toHaveTextContent("1 archivo"))
    }
    expect(confirm()).toBeNull()
    expect(screen.queryByTestId("agentes-coding-changes-plan")).toBeNull()
    expect(plans.mock.calls.map(([, input]) => input.confirm)).toEqual([false])
  })

  it("descarta el 428 tardío de una versión anterior, aunque haya el mismo número de archivos", async () => {
    const late = Promise.withResolvers<never>()
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValueOnce(changes)
      .mockResolvedValueOnce({ ...changes, diff: DIFF.replace("+new", "+revision") })
    vi.mocked(projectsCodexApi.publishWorkspace).mockReturnValueOnce(late.promise)
    const view = render(panel())
    await screen.findByTestId("agentes-coding-changes-summary")
    requestPlan()
    view.rerender(panel(1))
    await screen.findByText("+revision")
    await act(async () => { late.reject(http428(ready)) })
    expect(confirm()).toBeNull()
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeEnabled()
    expect(projectsCodexApi.publishWorkspace).toHaveBeenCalledTimes(1)
  })

  it.each([{ revision: "b".repeat(64) }, { revision: undefined }, { approval: undefined }, { files: 4 }, { base: "otra" }, { repository: "otro" }, { repository: undefined }, { additions: 6 }, { deletions: 2 }])(
    "un plan incompatible con el diff no habilita confirmar (%j)", async mismatch => {
      vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue(changes)
      vi.mocked(projectsCodexApi.publishWorkspace).mockRejectedValueOnce(http428({ ...ready, ...mismatch }))
      render(panel())
      await screen.findByTestId("agentes-coding-changes-summary")
      requestPlan()
      expect(await screen.findByRole("alert")).toHaveTextContent(/ya no coincide/)
      expect(confirm()).toBeNull()
    },
  )

  it.each([{ revision: undefined }, { truncated: true }, { repository: undefined }])("muestra la revisión de solo lectura y pide actualizar si falta la versión (%j)", async mismatch => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValueOnce({ ...changes, ...mismatch })
    render(panel())
    expect(await screen.findByTestId("agentes-coding-changes-summary")).toHaveTextContent("3 archivos")
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeDisabled()
    expect(screen.getByRole("status")).toHaveTextContent("revisión completa")
    expect(projectsCodexApi.publishWorkspace).not.toHaveBeenCalled()
  })

  it("si el servidor rechaza por revisión obsoleta retira el plan y requiere una nueva consulta", async () => {
    const loads = vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValueOnce(changes)
      .mockResolvedValueOnce({ ...newer, revision: "c".repeat(64) })
    const plans = vi.mocked(projectsCodexApi.publishWorkspace).mockRejectedValueOnce(http428(ready))
      .mockRejectedValueOnce({ status: 409, body: { error: "workspace_revision_changed" } })
    render(panel())
    await screen.findByTestId("agentes-coding-changes-summary")
    requestPlan()
    fireEvent.click(await screen.findByTestId("agentes-coding-changes-pr-confirm"))
    expect(await screen.findByRole("alert")).toHaveTextContent("Actualiza los cambios")
    expect(confirm()).toBeNull()
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeDisabled()
    requestPlan()
    expect(plans.mock.calls.map(([, input]) => input.confirm)).toEqual([false, true])
    fireEvent.click(screen.getByTestId("agentes-coding-changes-refresh"))
    await waitFor(() => expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeEnabled())
    expect(loads).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId("agentes-coding-changes-summary")).toHaveTextContent("1 archivo")
  })

  it("consume la aprobación una sola vez aunque cambie la vista y se pierda el acuse", async () => {
    const pending = Promise.withResolvers<never>()
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValueOnce(changes).mockResolvedValueOnce(newer)
    const plans = vi.mocked(projectsCodexApi.publishWorkspace)
      .mockRejectedValueOnce(http428(ready)).mockReturnValueOnce(pending.promise)
    const view = render(panel())
    await screen.findByTestId("agentes-coding-changes-summary")
    requestPlan()
    const button = await screen.findByTestId("agentes-coding-changes-pr-confirm")
    act(() => { button.click(); button.click() })
    view.rerender(panel(1))
    await screen.findByTestId("agentes-coding-changes-summary")
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeDisabled()
    await act(async () => { pending.reject(new TypeError("Sin acuse")) })
    expect(screen.getByRole("alert")).toHaveTextContent("Comprueba si el PR ya existe")
    expect(confirm()).toBeNull()
    expect(plans.mock.calls.map(([, input]) => input.confirm)).toEqual([false, true])
  })

  it("lista archivos con estado, resumen y diff; seleccionar un archivo filtra su sección", async () => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue(changes as never)
    const onOpenFile = vi.fn()
    render(<CodingChangesPane projectId="p1" sourceControl={sourceControl} fileVersion={0} onOpenFile={onOpenFile} />)

    await waitFor(() => expect(projectsCodexApi.getWorkspaceChanges).toHaveBeenCalledWith("p1", expect.any(AbortSignal)))
    expect(await screen.findByTestId("agentes-coding-changes-summary")).toHaveTextContent("3 archivos")
    const files = screen.getAllByTestId("agentes-coding-changes-file")
    expect(files).toHaveLength(3)
    expect(files[0]).toHaveTextContent("src/a.ts")
    expect(files[0]).toHaveTextContent("+2 −1")
    expect(files[2]).toHaveTextContent("bin")
    expect(screen.getAllByTestId("agentes-coding-changes-section")).toHaveLength(3)

    fireEvent.click(files[1])
    const only = screen.getAllByTestId("agentes-coding-changes-section")
    expect(only).toHaveLength(1)
    expect(only[0]).toHaveAttribute("data-path", "notes.md")
    expect(only[0]).toHaveTextContent("+hola")

    fireEvent.doubleClick(files[0])
    expect(onOpenFile).toHaveBeenCalledWith("src/a.ts")

    fireEvent.click(files[1])
    expect(screen.getAllByTestId("agentes-coding-changes-section")).toHaveLength(3)
  })

  it("Crear PR: primero el plan (428, sin confirmar), luego Confirmar abre el PR y recarga", async () => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue(changes as never)
    vi.mocked(projectsCodexApi.publishWorkspace)
      .mockRejectedValueOnce(http428({ ...ready, base: "production-main", branch: "run/agentes-p1-202609120607", files: 3, hasGithubToken: true }))
      .mockResolvedValueOnce({
        plan: { status: "ready_to_publish", base: "production-main", branch: "run/agentes-p1-202609120607", title: "feat: x" },
        pullRequest: { number: 12, url: "https://github.com/acme/app/pull/12", state: "open" },
        branch: "run/agentes-p1-202609120607",
        commitSha: "def5678",
      })
    render(<CodingChangesPane projectId="p1" sourceControl={sourceControl} fileVersion={0} />)
    await screen.findByTestId("agentes-coding-changes-summary")

    fireEvent.change(screen.getByTestId("agentes-coding-changes-pr-title"), { target: { value: "feat: x" } })
    fireEvent.click(screen.getByTestId("agentes-coding-changes-pr-create"))
    expect(await screen.findByTestId("agentes-coding-changes-plan")).toHaveTextContent("3 archivos → run/agentes-p1-202609120607 contra production-main")
    expect(projectsCodexApi.publishWorkspace).toHaveBeenNthCalledWith(1, "p1", { title: "feat: x", revision: changes.revision, confirm: false })

    fireEvent.click(screen.getByTestId("agentes-coding-changes-pr-confirm"))
    const link = await screen.findByTestId("agentes-coding-changes-pr-link")
    expect(link).toHaveAttribute("href", "https://github.com/acme/app/pull/12")
    expect(link).toHaveTextContent("PR #12")
    expect(projectsCodexApi.publishWorkspace).toHaveBeenNthCalledWith(2, "p1", { title: "feat: x", revision: changes.revision, approval: ready.approval, confirm: true })
    await waitFor(() => expect(projectsCodexApi.getWorkspaceChanges).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId("agentes-coding-changes-pr-confirm")).toBeNull()
  })

  it("plan github_auth_required: pide conectar GitHub y no ofrece confirmar", async () => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue(changes as never)
    vi.mocked(projectsCodexApi.publishWorkspace).mockRejectedValueOnce(
      http428({ status: "github_auth_required", base: "production-main", files: 3, hasGithubToken: false }),
    )
    render(<CodingChangesPane projectId="p1" sourceControl={sourceControl} fileVersion={0} />)
    await screen.findByTestId("agentes-coding-changes-summary")
    fireEvent.click(screen.getByTestId("agentes-coding-changes-pr-create"))
    expect(await screen.findByTestId("agentes-coding-changes-plan")).toHaveTextContent("Conecta GitHub")
    expect(screen.queryByTestId("agentes-coding-changes-pr-confirm")).toBeNull()
  })

  it("errores del backend se traducen (base divergente) y el botón queda deshabilitado sin cambios", async () => {
    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue(changes as never)
    vi.mocked(projectsCodexApi.publishWorkspace).mockRejectedValueOnce(
      Object.assign(new Error("codex http 409"), { status: 409, body: { error: "base_branch_diverged" } }),
    )
    render(<CodingChangesPane projectId="p1" sourceControl={sourceControl} fileVersion={0} />)
    await screen.findByTestId("agentes-coding-changes-summary")
    fireEvent.click(screen.getByTestId("agentes-coding-changes-pr-create"))
    expect(await screen.findByTestId("agentes-coding-changes-pr-error")).toHaveTextContent("La rama base avanzó")

    vi.mocked(projectsCodexApi.getWorkspaceChanges).mockResolvedValue({ ...changes, files: [], filesChanged: 0, additions: 0, deletions: 0, diff: "", dirty: false } as never)
    fireEvent.click(screen.getByTestId("agentes-coding-changes-refresh"))
    expect(await screen.findByTestId("agentes-coding-changes-empty")).toHaveTextContent("Sin cambios")
    expect(screen.getByTestId("agentes-coding-changes-pr-create")).toBeDisabled()
  })
})
