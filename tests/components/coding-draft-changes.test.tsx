import { act, fireEvent, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { render } from "./coding-i18n"
import { CodingDraftChanges } from "@/components/agentes/coding-draft-changes"
import type { ReplaceWorkspace } from "@/lib/agentes-coding/replace-buffers"

const download = vi.hoisted(() => vi.fn())
vi.mock("@/lib/utils", () => ({ downloadBlob: download }))

function workspace(path: string, text = "edit"): ReplaceWorkspace {
  return { scope: "private", tabs: [], active: { path, original: "base", text, revision: "00".repeat(32) } }
}
const project = vi.fn()
function Project() {
  project()
  return <p>Revisión del proyecto</p>
}

function view(data: ReplaceWorkspace) {
  return <CodingDraftChanges scope="private" workspace={data} count={1} busy={false} onOpen={vi.fn()}>
    <Project />
  </CodingDraftChanges>
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("local draft review", () => {
  it("ignores old digest results, clears previous choices and opens the project only when requested", async () => {
    const pending: Array<(bytes: ArrayBuffer) => void> = []
    const digest = vi.fn(() => new Promise<ArrayBuffer>(resolve => pending.push(resolve)))
    vi.stubGlobal("crypto", { subtle: { digest } })
    const { rerender } = render(view(workspace("prior.md")))
    expect(screen.getByRole("status")).toHaveTextContent("Verificando")
    rerender(view(workspace("next.md")))
    expect(pending).toHaveLength(2)
    await act(async () => { pending[1](new ArrayBuffer(32)) })
    expect(screen.getByRole("checkbox", { name: "Incluir next.md" })).toBeChecked()
    await act(async () => { pending[0](new ArrayBuffer(32)) })
    expect(screen.queryByText("prior.md")).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("checkbox"))
    expect(screen.getByTestId("draft-download")).toBeDisabled()
    rerender(view(workspace("fresh.md")))
    expect(screen.queryByTestId("draft-download")).toBeNull()
    expect(screen.queryByText("next.md")).toBeNull()
    await act(async () => { pending[2](new ArrayBuffer(32)) })
    expect(screen.getByRole("checkbox", { name: "Incluir fresh.md" })).toBeChecked()
    fireEvent.click(screen.getByRole("button", { name: /Borradores/ }))
    expect(project).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Proyecto" }))
    expect(project).toHaveBeenCalled()
    rerender(view({ ...workspace("mismatch.md"), scope: "another" }))
    fireEvent.click(screen.getByRole("button", { name: /Borradores/ }))
    expect(screen.queryByTestId("draft-download")).toBeNull()
    expect(screen.getByRole("alert")).toHaveTextContent("lista de borradores")
    expect(pending).toHaveLength(3)
  })

  it("paginates and visibly shortens previews without trimming the download", async () => {
    vi.stubGlobal("crypto", { subtle: { digest: async () => new ArrayBuffer(32) } })
    const data = "a".repeat(680) + "\n" + "é\n".repeat(123) + "last"
    render(view(workspace("review.md", data)))
    const next = await screen.findByRole("button", { name: "Página siguiente" })
    expect(screen.getByText(/abreviadas/)).toBeVisible()
    expect(screen.queryByText("+last")).toBeNull()
    fireEvent.click(next)
    expect(screen.getByText("+last")).toBeVisible()
    expect(next).toBeDisabled()
    download.mockImplementationOnce(() => { throw Error("offline") })
    fireEvent.click(screen.getByTestId("draft-download"))
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo descargar")
    expect(await download.mock.calls[0][0].text()).toContain("+" + data.replaceAll("\n", "\n+"))
    fireEvent.click(screen.getByTestId("draft-download"))
    expect(screen.queryByRole("alert")).toBeNull()
    expect(download).toHaveBeenCalledTimes(2)
  })
})
