import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ComposerDocumentRow } from "@/components/chat/ComposerInlineDisplays"

afterEach(cleanup)

const ready = {
  name: "COMUNICACIONES.xlsx",
  uploading: false,
  progress: { label: undefined, busy: false, failed: false },
  canPreview: true,
  onOpen: vi.fn(),
  onRemove: vi.fn(),
}

describe("compact composer documents", () => {
  it("shows verification in place and restores the ordinary metadata once ready", () => {
    const progress = { busy: true, failed: false, label: "Verificando la copia anterior…" }
    const props = { ...ready, details: "XLSX · 15 MB" }
    const { rerender } = render(<ComposerDocumentRow {...props} uploading progress={progress} />)
    expect(screen.getByTestId("composer-document-meta")).toHaveTextContent(progress.label)
    expect(screen.getByRole("button", { name: "Abrir COMUNICACIONES.xlsx" })).toHaveAccessibleDescription(progress.label)
    rerender(<ComposerDocumentRow {...props} />)
    expect(screen.getByTestId("composer-document-meta")).toHaveTextContent("XLSX · 15 MB")
    expect(screen.queryByText(progress.label)).not.toBeInTheDocument()
  })
  it("opens the named document and removes it through a separate accessible control", () => {
    const onOpen = vi.fn()
    const onRemove = vi.fn()
    render(<ComposerDocumentRow {...ready} onOpen={onOpen} onRemove={onRemove} />)

    fireEvent.click(screen.getByRole("button", { name: "Abrir COMUNICACIONES.xlsx" }))
    expect(onOpen).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole("button", { name: "Quitar COMUNICACIONES.xlsx" }))
    expect(onRemove).toHaveBeenCalledOnce()
    expect(onOpen).toHaveBeenCalledOnce()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("keeps an uploading document cancellable without opening partial bytes", () => {
    const onOpen = vi.fn()
    const onRemove = vi.fn()
    render(<ComposerDocumentRow {...ready}
      uploading
      canPreview={false}
      progress={{ label: "Subiendo · 42%", busy: true, failed: false }}
      onOpen={onOpen}
      onRemove={onRemove}
    />)

    const open = screen.getByRole("button", { name: "Abrir COMUNICACIONES.xlsx" })
    expect(open).toHaveAttribute("aria-disabled", "true")
    fireEvent.click(open)
    expect(onOpen).not.toHaveBeenCalled()
    expect(screen.getByRole("status", { name: "Subiendo · 42%" })).toBeVisible()
    expect(open).toHaveAccessibleDescription("Subiendo · 42%")
    expect(screen.getByTestId("composer-document-meta")).toHaveTextContent("Subiendo · 42%")
    fireEvent.click(screen.getByRole("button", { name: "Cancelar subida de COMUNICACIONES.xlsx" }))
    expect(onRemove).toHaveBeenCalledOnce()
  })

  it("shows the processing phase until ready without duplicating the file name", () => {
    const { rerender } = render(<ComposerDocumentRow {...ready}
      progress={{ label: "Subido · Extrayendo texto", busy: true, failed: false }}
    />)
    expect(screen.getByRole("status", { name: "Subido · Extrayendo texto" })).toBeVisible()
    expect(screen.getByRole("button", { name: `Abrir ${ready.name}` })).toHaveAccessibleDescription("Subido · Extrayendo texto")
    expect(screen.getAllByText(ready.name)).toHaveLength(1)
    rerender(<ComposerDocumentRow {...ready} />)
    expect(screen.queryByText("Subido · Extrayendo texto")).not.toBeInTheDocument()
  })

  it("retains a visible failure and retries only the chosen document", () => {
    const onRetry = vi.fn()
    const onOpen = vi.fn()
    render(<ComposerDocumentRow {...ready}
      canPreview={false}
      progress={{ label: "No se pudo procesar el documento", busy: false, failed: true }}
      onRetry={onRetry}
      onOpen={onOpen}
    />)
    expect(screen.getByText("No se pudo procesar el documento")).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: "Reintentar COMUNICACIONES.xlsx" }))
    expect(onRetry).toHaveBeenCalledOnce()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it("keeps the complete long name available to keyboard and screen-reader users", () => {
    const name = "SALUD Temas de investigación 1 con nombres extensos.xlsx"
    const onKeyDown = vi.fn()
    render(<ComposerDocumentRow {...ready} name={name} onKeyDown={onKeyDown} />)
    const open = screen.getByRole("button", { name: `Abrir ${name}` })
    expect(open).toHaveAttribute("title", name)
    expect(screen.getByTestId("composer-document-name")).toHaveTextContent(name)
    expect(screen.getByTestId("composer-document-name").lastElementChild).toHaveTextContent("xtensos.xlsx")
    fireEvent.keyDown(open, { key: "ArrowDown", altKey: true })
    expect(onKeyDown).toHaveBeenCalledOnce()
  })
  it.each(["Dockerfile", ".gitignore", "Informe 📊 final.xlsx"])("retains the exact short name %s", (name) => {
    render(<ComposerDocumentRow {...ready} name={name} />)
    expect(screen.getByTestId("composer-document-name")).toHaveTextContent(name)
    expect(screen.getByRole("button", { name: `Abrir ${name}` })).toHaveAttribute("title", name)
  })

  it("renders a wider professional Word document card with format and size metadata", () => {
    const name = "trabajo_investigacion_IA_v3.docx"
    render(
      <ComposerDocumentRow
        {...ready}
        name={name}
        mimeType="application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        details="Documento · 139 KB"
      />,
    )
    const row = screen.getByTestId("composer-document-row")
    expect(row.className).toContain("max-w-[23.5rem]")
    expect(row.className).toContain("rounded-xl")
    expect(screen.getByTestId("composer-document-name")).toHaveTextContent(name)
    expect(screen.getByTestId("composer-document-meta")).toHaveTextContent("DOCX · 139 KB")
    expect(screen.getAllByText(name)).toHaveLength(1)
  })
})
