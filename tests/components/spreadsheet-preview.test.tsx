import React from "react"
import { openPreview } from "./open-spreadsheet-preview"
import { readFileSync } from "node:fs"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import * as xlsx from "@/lib/xlsx-client"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { SpreadsheetPreview, WorkbookGrid } from "@/components/viewers/spreadsheet-preview"

async function realWorkbookBytes() {
  const workbook = new ExcelJS.Workbook()
  const data = workbook.addWorksheet("Respuestas")
  data.addRow(["ID", ...Array.from({ length: 20 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`), "Proporción", "Total"])
  for (let id = 1; id <= 125; id++) {
    data.addRow(id === 11 ? [] : [id, ...Array(20).fill(3), 0.125, { formula: `SUM(B${id + 1}:U${id + 1})`, result: 60 }])
  }
  data.getCell("U1").font = { name: "Arial", bold: true, color: { argb: "FF17365D" }, size: 12 }
  data.getCell("U1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFCCE8FF" } }
  data.getCell("U1").alignment = { horizontal: "center", wrapText: true }
  data.getCell("U1").border = { bottom: { style: "medium", color: { argb: "FF336699" } } }
  data.getCell("V2").numFmt = "0.0%"
  data.getColumn(21).width = 18
  const summary = workbook.addWorksheet("Resumen")
  summary.mergeCells("A1:C2")
  summary.getCell("A1").value = "Resumen de participantes"
  summary.getCell("A3").value = "Completos"
  summary.getCell("B3").value = 124
  summary.getCell("A5").value = "Fin"
  workbook.addWorksheet("Oculta", { state: "hidden" }).getCell("A1").value = "No visible"
  const bytes = await workbook.xlsx.writeBuffer()
  return Uint8Array.from(bytes).buffer
}

const chartFile = () => Uint8Array.from(readFileSync("tests/fixtures/spreadsheet-two-native-charts.xlsx")).buffer

describe("native spreadsheet preview", () => {
  it("keeps the grid and mounts the faithful visual renderer for real native charts", async () => {
    const bytes = chartFile()
    const original = new Uint8Array(bytes).slice()
    const save = vi.spyOn(JSZip.prototype, "generateAsync")
    try {
      await openPreview(bytes, <div data-testid="faithful-workbook-render">Rendered native chart pages</div>)
      expect(save).toHaveBeenCalledTimes(1)
    } finally { save.mockRestore() }
    expect(screen.getByRole("table", { name: "Hoja Resumen" })).toBeInTheDocument()
    expect(screen.getByLabelText("A1: Mes", { selector: "td" })).toBeInTheDocument()
    expect(await screen.findByTestId("faithful-workbook-render")).toBeInTheDocument()
    expect(screen.getByText("8 filas · 4 columnas")).toBeInTheDocument()
    expect(new Uint8Array(bytes)).toEqual(original)
    const source = await JSZip.loadAsync(bytes)
    expect(Object.keys(source.files).filter(name => /^xl\/charts\/chart\d+\.xml$/.test(name))).toHaveLength(2)
  })

  it("retries a rejected table-free view with a fresh reader and the bounded complete archive", async () => {
    const original = new ExcelJS.Workbook()
    original.addWorksheet("Ventas").addTable({
      name: "Costes", ref: "A1", columns: [{ name: "Zona" }, { name: "Importe" }], rows: [["Este", 42]],
    })
    const source = Uint8Array.from(await original.xlsx.writeBuffer()).buffer
    const load = vi.spyOn(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), "load")
    load.mockRejectedValueOnce(new Error("synthetic stripped reader failure"))
    try {
      const { workbook, hasVisualObjects } = await xlsx.readXlsxPreview(source)
      expect(load).toHaveBeenCalledTimes(2)
      expect(load.mock.contexts[0]).not.toBe(load.mock.contexts[1])
      const [first, second] = load.mock.calls.map(args => args[0] as ArrayBuffer)
      expect(second).not.toBe(source)
      const count = async (bytes: ArrayBuffer) => (await JSZip.loadAsync(bytes)).file(/^xl\/tables\/table\d+\.xml$/).length
      expect(await count(first)).toBe(0)
      expect(await count(second)).toBe(1)
      expect(hasVisualObjects).toBe(false)
      expect(workbook.worksheets[0].name).toBe("Ventas")
      expect((workbook as unknown as ExcelJS.Workbook).worksheets[0].getCell("B2").value).toBe(42)
    } finally { load.mockRestore() }
  })

  it("never pairs a second attachment with stale charts or cell data even before passive effects run", async () => {
    const original = chartFile()
    const capture: string[] = []
    const parser = vi.spyOn(xlsx, "readXlsxPreview")
    function Parent({ data, id }: { data: ArrayBuffer; id: string }) {
      const ref = React.useRef<HTMLDivElement>(null)
      React.useLayoutEffect(() => { capture.push(ref.current?.textContent ?? "") }, [data])
      return <div ref={ref}><SpreadsheetPreview buffer={data} visualPreview={<span>{id}</span>} /></div>
    }
    try {
      const view = render(<Parent data={original} id="primer gráfico" />)
      await act(async () => { await parser.mock.results[0].value })
      expect(screen.getByText("primer gráfico")).toBeVisible()
      view.rerender(<Parent data={new ArrayBuffer(4)} id="gráfico ajeno" />)
      expect(capture.at(-1)).toContain("Leyendo hoja")
      expect(capture.at(-1)).not.toMatch(/Mes|gráfico/)
      expect(parser).toHaveBeenCalledTimes(2)
      await act(async () => { await expect(parser.mock.results[1].value).rejects.toThrow() })
      expect(screen.getByRole("alert")).toBeVisible()
      expect(screen.queryByRole("table")).toBeNull()
    } finally { parser.mockRestore() }
  })

  describe("workbook with 126 rows and two visible sheets", () => {
    let bytes: ArrayBuffer
    beforeAll(async () => { bytes = await realWorkbookBytes() })
    beforeEach(async () => {
      await openPreview(bytes.slice(0), <div data-testid="faithful-workbook-render" />)
    })

    it("does not mount a visual renderer or request conversion for a cells-only workbook", () => {
      screen.getByRole("table", { name: "Hoja Respuestas" })
      expect(screen.queryByTestId("faithful-workbook-render")).toBeNull()
    })

    it("reads actual XLSX bytes, shows all 23 columns, cached formulas and original cell formatting", () => {
      const table = screen.getByRole("table", { name: "Hoja Respuestas" })
      expect(within(table).getAllByRole("columnheader", { hidden: true })).toHaveLength(24)
      // Exact accessible labels avoid re-computing visibility/name for every
      // cell in the 2,300-cell page on each assertion (especially under CI).
      expect(within(table).getByLabelText("A1: ID", { selector: "td" })).toBeInTheDocument()
      const p20 = within(table).getByLabelText("U1: P20", { selector: "td" })
      expect(p20).toHaveStyle({ color: "rgb(23, 54, 93)", backgroundColor: "rgb(204, 232, 255)", fontWeight: "700", textAlign: "center", whiteSpace: "pre-wrap", borderBottom: "2px solid rgb(51, 102, 153)" })
      expect(within(table).getByLabelText("V2: 12.5%", { selector: "td" })).toBeInTheDocument()
      const total = within(table).getByLabelText("W2: 60", { selector: "td" })
      expect(total).toHaveTextContent("60")
      fireEvent.click(total)
      expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("W2")
      expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("=SUM(B2:U2)")
      expect(screen.getByText("126 filas · 23 columnas")).toBeInTheDocument()
      expect(within(table).getByLabelText(/^A12:\s*$/, { selector: "td" })).toBeEmptyDOMElement()
    })

    it("paginates beyond row 100 and switches visible worksheets while preserving merged and blank rows", () => {
      let table = screen.getByRole("table", { name: "Hoja Respuestas" })
      expect(within(table).getAllByRole("row", { hidden: true })).toHaveLength(101)
      expect(screen.getByRole("button", { name: "Filas anteriores" })).toBeDisabled()
      expect(within(table).queryByLabelText("A101: 100", { selector: "td" })).toBeNull()
      fireEvent.click(screen.getByRole("button", { name: "Filas siguientes" }))
      table = screen.getByRole("table", { name: "Hoja Respuestas" })
      expect(within(table).getByLabelText("A101: 100", { selector: "td" })).toBeInTheDocument()
      expect(within(table).getByLabelText("U126: 3", { selector: "td" })).toBeInTheDocument()
      expect(screen.getByText("101–126")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Filas siguientes" })).toBeDisabled()
      fireEvent.click(screen.getByRole("tab", { name: "Resumen" }))
      expect(screen.getByRole("tab", { name: "Resumen" })).toHaveAttribute("aria-selected", "true")
      table = screen.getByRole("table", { name: "Hoja Resumen" })
      const merged = within(table).getByRole("cell", { name: "A1: Resumen de participantes" })
      expect(merged).toHaveAttribute("rowspan", "2")
      expect(merged).toHaveAttribute("colspan", "3")
      expect(within(table).queryByRole("cell", { name: "B1: Resumen de participantes" })).toBeNull()
      expect(within(table).getByRole("cell", { name: /^A4:\s*$/ })).toBeEmptyDOMElement()
      expect(screen.queryByRole("tab", { name: "Oculta" })).toBeNull()
      fireEvent.click(screen.getByRole("tab", { name: "Respuestas" }))
      expect(screen.getByText("1–100")).toBeInTheDocument()
      expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("A1")
    })
  })

  it("keeps one keyboard stop across merged cells, pages and sheet tabs", () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("Ventas")
    sheet.getCell("A1").value = "Cabecera"
    sheet.mergeCells("A1:B2")
    sheet.getCell("C1").value = 11
    sheet.getCell("C2").value = 12
    sheet.getCell("A3").value = "Datos"
    sheet.mergeCells("B99:C102")
    sheet.getCell("B99").value = "Continúa"
    sheet.getCell("C103").value = { formula: "C1+C2", result: 23 }
    const other = workbook.addWorksheet("Resumen")
    other.getCell("A1").value = "Hoja 2"
    render(<WorkbookGrid workbook={workbook} />)
    const stop = () => {
      const cells = document.querySelectorAll<HTMLTableCellElement>('td[tabindex="0"]')
      expect(cells).toHaveLength(1)
      return cells[0]
    }
    const move = (key: string, address: string, ctrlKey = false) => {
      fireEvent.keyDown(stop(), { key, ctrlKey })
      expect(stop().getAttribute("aria-label")?.split(":")[0]).toBe(address)
      expect(stop()).toHaveFocus()
    }
    fireEvent.focus(stop())
    move("ArrowRight", "C1")
    move("ArrowDown", "C2")
    move("ArrowLeft", "A1")
    move("ArrowDown", "A3")
    move("End", "C3")
    move("PageDown", "C103")
    expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("=C1+C2")
    move("ArrowUp", "B101")
    move("Home", "A101")
    move("ArrowUp", "A100")
    move("ArrowRight", "B99")
    move("End", "C103", true)
    move("Home", "A1", true)
    fireEvent.click(screen.getByRole("button", { name: "Filas siguientes" }))
    expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("A101")
    expect(stop()).toHaveAttribute("aria-label", "A101: ")
    const second = screen.getByRole("tab", { name: "Resumen" })
    expect(second).toHaveAttribute("tabindex", "-1")
    fireEvent.keyDown(screen.getByRole("tab", { name: "Ventas" }), { key: "ArrowRight" })
    expect(second).toHaveFocus()
    expect(stop()).toHaveTextContent("Hoja 2")
    expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("A1")
  })

  it("does not rebuild merge metadata or other rows on each selection", () => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet("Enero")
    sheet.addRow(["Zona", "Coste"])
    sheet.addRow(["Sur", 500])
    const model = vi.spyOn(sheet, "model", "get")
    render(<WorkbookGrid workbook={workbook} />)
    const reads = model.mock.calls.length
    expect(reads).toBeGreaterThan(0)
    const untouched = vi.spyOn(sheet.getRow(2), "getCell")
    fireEvent.click(screen.getByRole("cell", { name: "B1: Coste" }))
    expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent("B1")
    expect(model).toHaveBeenCalledTimes(reads)
    expect(untouched).not.toHaveBeenCalled()
    model.mockRestore()
    untouched.mockRestore()
  })

  it("focuses cells for keyboard users and exposes the cached formula without executing it", () => {
    const workbook = new ExcelJS.Workbook()
    const data = workbook.addWorksheet("Fórmulas")
    data.getCell("A1").value = { formula: 'HYPERLINK("https://example.invalid", "No abrir")', result: "No abrir" }
    render(<WorkbookGrid workbook={workbook} />)
    const cell = screen.getByRole("cell", { name: "A1: No abrir" })
    fireEvent.focus(cell)
    expect(cell).toHaveAttribute("tabindex", "0")
    expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent('=HYPERLINK("https://example.invalid", "No abrir")')
    expect(screen.queryByRole("link")).toBeNull()
  })
})
