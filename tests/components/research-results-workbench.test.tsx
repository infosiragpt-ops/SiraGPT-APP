import * as React from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import ResearchResultsWorkbench from "@/components/research/ResearchResultsWorkbench"
import { RESEARCH_FOLLOW_UP_EVENT, type ResearchResultSource } from "@/lib/research-results"
import { ResearchActions } from "@/lib/chat/research-actions"
import { RESEARCH_ARTIFACT_EVENT } from "@/lib/research-artifacts"

const sources: ResearchResultSource[] = [
  { title: "Systematic review", abstract: "The review included n=420 participants. Results showed lower blood pressure.", doi: "10.1000/review", year: 2019, citations: 120, openAccess: true, source: "pubmed", studyType: "systematic_review", peerReviewStatus: "confirmed", integrityStatus: "clear" },
  { title: "Recent trial", abstract: "Randomized trial abstract.", doi: "10.1000/trial", year: 2025, citations: 12, openAccess: false, source: "openalex", studyType: "rct", peerReviewStatus: "confirmed", integrityStatus: "clear" },
  { title: "Retracted cohort", abstract: "Unsafe evidence.", year: 2026, citations: 500, openAccess: true, source: "crossref", studyType: "cohort", peerReviewStatus: "confirmed", integrityStatus: "retracted" },
]

describe("ResearchResultsWorkbench", () => {
  it("filters, sorts, expands and compares scientific sources", () => {
    render(<ResearchResultsWorkbench query="hypertension" sources={sources} />)
    expect(screen.getByText("3 de 3 estudios")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Filtros" }))
    fireEvent.change(screen.getByLabelText("Filtrar por acceso"), { target: { value: "yes" } })
    expect(screen.getByText("2 de 3 estudios")).toBeTruthy()

    fireEvent.change(screen.getByLabelText("Ordenar resultados"), { target: { value: "date" } })
    expect(screen.getAllByRole("heading", { level: 3 })[0].textContent).toBe("Retracted cohort")

    fireEvent.click(screen.getAllByRole("button", { name: "Ver resumen" })[0])
    expect(screen.getByText("Unsafe evidence.")).toBeTruthy()

    fireEvent.click(screen.getByLabelText("Seleccionar Retracted cohort para comparar"))
    fireEvent.click(screen.getByLabelText("Seleccionar Systematic review para comparar"))
    const compare = screen.getByRole("button", { name: "Comparar (2)" })
    expect((compare as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(compare)
    expect(screen.getByRole("heading", { name: "Comparar estudios" })).toBeTruthy()
    expect(screen.getByRole("cell", { name: "Systematic review" })).toBeTruthy()
    expect(screen.getByRole("cell", { name: "n=420" })).toBeTruthy()
    expect(screen.getByRole("cell", { name: "Results showed lower blood pressure." })).toBeTruthy()
  })

  it("dispatches selected context and saves the selected subset", async () => {
    const onSave = vi.fn(async () => {})
    const listener = vi.fn()
    document.addEventListener(RESEARCH_FOLLOW_UP_EVENT, listener)
    render(<ResearchResultsWorkbench query="hypertension" sources={sources} onSave={onSave} />)

    fireEvent.click(screen.getByLabelText("Seleccionar Recent trial para comparar"))
    fireEvent.click(screen.getByRole("button", { name: "Preguntar" }))
    expect(listener).toHaveBeenCalledTimes(1)

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Guardar 1" })) })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("button", { name: "Guardar 1" }).hasAttribute("disabled")).toBe(false)
    expect(onSave.mock.calls[0][0].map((source) => source.title)).toEqual(["Recent trial"])
    document.removeEventListener(RESEARCH_FOLLOW_UP_EVENT, listener)
  })

  it("opens an editable artifact outline and dispatches an exact PowerPoint request", () => {
    const listener = vi.fn()
    document.addEventListener(RESEARCH_ARTIFACT_EVENT, listener)
    render(<ResearchResultsWorkbench query="hypertension" sources={sources} />)

    fireEvent.click(screen.getByRole("button", { name: "Crear archivo" }))
    fireEvent.click(screen.getByRole("button", { name: "PowerPoint" }))
    fireEvent.change(screen.getByLabelText("Diapositivas totales"), { target: { value: "8" } })
    expect(screen.getAllByLabelText(/Sección \d+/)).toHaveLength(5)
    fireEvent.change(screen.getByLabelText("Sección 1"), { target: { value: "Pregunta clínica" } })
    fireEvent.click(screen.getByRole("button", { name: "Crear PowerPoint" }))

    expect(listener).toHaveBeenCalledTimes(1)
    const detail = (listener.mock.calls[0][0] as CustomEvent).detail
    expect(detail.format).toBe("pptx")
    expect(detail.slideCount).toBe(8)
    expect(detail.outline[0]).toBe("Pregunta clínica")
    expect(detail.sources).toHaveLength(3)
    document.removeEventListener(RESEARCH_ARTIFACT_EVENT, listener)
  })
})

describe("scoped exports", () => {
  it("keeps edited headings on resize and format changes, blocks duplicates and freezes the selection", () => {
    const actions = { scope: "chat-a", create: vi.fn(() => true), followUp: vi.fn(() => true) }
    const workbench = (items: ResearchResultSource[]) => (
      <ResearchActions.Provider value={actions}>
        <ResearchResultsWorkbench query="bosque" sources={items} />
      </ResearchActions.Provider>
    )
    const { rerender } = render(workbench(sources))
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
    const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
    const get = (name: string) => (screen.getByLabelText(name) as HTMLInputElement).value
    fireEvent.click(screen.getByLabelText("Seleccionar Recent trial para comparar"))
    click("Preguntar")
    expect(actions.followUp).toHaveBeenCalledWith(expect.stringContaining("Recent trial"))
    click("Crear archivo")
    rerender(workbench([{ title: "Do not include" }]))
    change("Sección 1", "Incidencia")
    click("PowerPoint")
    change("Sección 5", "Balance final")
    change("Diapositivas totales", "2")
    expect(screen.getAllByLabelText(/Sección \d+/)).toHaveLength(1)
    change("Diapositivas totales", "8")
    expect(get("Sección 5")).toBe("Balance final")
    click("Word")
    expect(get("Sección 1")).toBe("Incidencia")
    click("PowerPoint")
    change("Sección 1", "balance FINAL")
    expect(screen.getByRole("alert").textContent).toMatch(/repetidas/)
    click("Crear PowerPoint")
    expect(actions.create).not.toHaveBeenCalled()
    change("Sección 1", "Antecedentes")
    click("Crear PowerPoint")
    expect(actions.create).toHaveBeenCalledWith(expect.objectContaining({
      sources: [sources[1]], outline: ["Antecedentes", expect.any(String), expect.any(String), expect.any(String), "Balance final"],
    }))
  })

  it("does not close on busy, send global events or carry an open export into another chat", () => {
    const create = vi.fn(() => false)
    const listener = vi.fn()
    document.addEventListener(RESEARCH_ARTIFACT_EVENT, listener)
    const workbench = (scope: string) => (
      <ResearchActions.Provider value={{ scope, followUp: () => true, create }}>
        <ResearchResultsWorkbench query="bosque" sources={sources} />
      </ResearchActions.Provider>
    )
    try {
      const { rerender } = render(workbench("chat-a"))
      fireEvent.click(screen.getByRole("button", { name: "Crear archivo" }))
      fireEvent.click(screen.getByRole("button", { name: "Crear Word" }))
      expect(create).toHaveBeenCalledOnce()
      expect(screen.queryByRole("dialog")).toBeTruthy()
      rerender(workbench("chat-b"))
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(listener).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener(RESEARCH_ARTIFACT_EVENT, listener)
    }
  })
})
