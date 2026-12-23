import React from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { expect, it, vi } from "vitest"
import { SpreadsheetPreview } from "@/components/viewers/spreadsheet-preview"
import { renderDocumentFirstPage } from "@/lib/document-first-page"
import { openDocumentBytes, resultFile } from "@/lib/documents/studio"
import * as xlsx from "@/lib/xlsx-client"

vi.mock("@/lib/authenticated-fetch", () => ({
  authSessionSignal: () => new AbortController().signal,
  captureAuthSession: () => "local",
  isAuthSessionCurrent: () => true,
  createAuthenticatedFetch: () => () => { throw new Error("Unexpected request") },
  isTrustedSiraApiUrl: () => false,
}))

async function fixture(options: { pending?: boolean; hidden?: boolean; allHidden?: boolean } = {}) {
  const book = new ExcelJS.Workbook()
  if (options.hidden) book.addWorksheet("Privada", { state: "veryHidden" }).getCell("A1").value = "No mostrar"
  const sheet = book.addWorksheet("Revisión", { state: options.allHidden ? "hidden" : "visible" })
  sheet.getCell("A1").value = { formula: "B2-B2", result: 0 }
  sheet.getCell("A1").numFmt = "0.00"
  sheet.getCell("B1").value = { formula: "B2<>B2", result: false }
  sheet.getCell("C1").value = { formula: "0", result: 0 }
  sheet.getCell("D1").value = { formula: "B2+1" }
  sheet.getCell("E1").value = { formula: "B2=B2", result: true }
  sheet.getCell("A2").value = false
  sheet.getCell("B2").value = 5
  const raw = new Uint8Array(await book.xlsx.writeBuffer()).slice().buffer
  if (!options.pending) return raw
  const zip = await JSZip.loadAsync(raw)
  const xml = await zip.file("xl/workbook.xml")!.async("string")
  zip.file("xl/workbook.xml", xml.replace("<calcPr ", '<calcPr calcCompleted="0" '))
  return zip.generateAsync({ type: "arraybuffer" })
}

async function thumb(buffer: ArrayBuffer) {
  const file = new File([buffer], "Resumen.xlsx")
  if (!file.arrayBuffer) Object.defineProperty(file, "arrayBuffer", { value: async () => buffer.slice(0) })
  const page = await renderDocumentFirstPage({ name: file.name, file })
  expect(page?.kind).toBe("xlsx")
  return page?.rows
}

async function preview(buffer: ArrayBuffer) {
  const load = vi.spyOn(xlsx, "readXlsxPreview")
  try {
    render(<NextIntlClientProvider locale="es" timeZone="UTC" messages={{ studio: { calculationPreview: "Recalcular" } }}>
      <SpreadsheetPreview buffer={buffer} />
    </NextIntlClientProvider>)
    await act(async () => { await load.mock.results[0].value })
  } finally { load.mockRestore() }
}

it("keeps zero and false in the grid, text selection and thumbnail without losing the formula", async () => {
  const input = await fixture()
  const snapshot = input.slice(0)
  await preview(input)
  for (const [address, shown, expression] of [
    ["A1", "0.00", "=B2-B2"], ["B1", "false", "=B2<>B2"], ["C1", "0", "=0"],
    ["D1", "=B2+1", "=B2+1"], ["E1", "true", "=B2=B2"],
  ]) {
    const cell = screen.getByLabelText(address + ": " + shown, { selector: "td" })
    expect(cell.textContent).toBe(shown)
    fireEvent.click(cell)
    expect(screen.getByLabelText("Contenido de la celda")).toHaveTextContent(expression)
    const selection = window.getSelection()!
    selection.selectAllChildren(cell)
    expect(selection.toString()).toBe(shown)
    expect(fireEvent.copy(cell)).toBe(true)
    selection.removeAllRanges()
  }
  expect(await thumb(input)).toEqual([["0", "false", "0", "=B2+1", "true"], ["false", "5"]])
  expect(input).toEqual(snapshot)
})

it("never restores pending zero or false results in the visible grid or thumbnail", async () => {
  const input = await fixture({ pending: true })
  const snapshot = input.slice(0)
  await preview(input)
  expect(screen.getByRole("status")).toHaveTextContent("Recalcular")
  expect(screen.getByLabelText("A1: =B2-B2", { selector: "td" })).toHaveTextContent("=B2-B2")
  expect(screen.getByLabelText("B1: =B2<>B2", { selector: "td" })).toHaveTextContent("=B2<>B2")
  expect(await thumb(input)).toEqual([["=B2-B2", "=B2<>B2", "=0", "=B2+1", "=B2=B2"], ["false", "5"]])
  expect(input).toEqual(snapshot)
})

it.each([false, true])("preserves typed caches on export but respects an existing pending=%s flag", async pending => {
  const source = await fixture({ pending })
  const original = source.slice(0)
  const doc = await openDocumentBytes("Base.xlsx", source)
  const index = doc.blocks.findIndex(block => block.location === "Revisión · A2")
  const file = resultFile(await doc.save(new Map([[index, "TRUE"]])), "Base", "xlsx", true)
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
  expect(await xlsx.xlsxCalculationPending(bytes)).toBe(pending)
  const actual = new ExcelJS.Workbook()
  await actual.xlsx.load(bytes)
  const saved = actual.worksheets[0]
  expect(saved.getCell("A2").value).toBe(true)
  expect(saved.getCell("A1").result).toBe(0)
  expect(saved.getCell("B1").result).toBe(false)
  await preview(bytes)
  expect(screen.getByLabelText(pending ? "A1: =B2-B2" : "A1: 0.00", { selector: "td" })).toBeInTheDocument()
  expect(screen.getByLabelText(pending ? "B1: =B2<>B2" : "B1: false", { selector: "td" })).toBeInTheDocument()
  expect((await thumb(bytes))?.[0].slice(0, 2)).toEqual(pending ? ["=B2-B2", "=B2<>B2"] : ["0", "false"])
  expect(source).toEqual(original)
})

it.each([false, true])("never falls back to a hidden first worksheet when allHidden is %s", async allHidden => {
  const input = await fixture({ hidden: true, allHidden })
  await preview(input)
  expect(screen.queryByText("No mostrar")).not.toBeInTheDocument()
  if (allHidden) expect(screen.queryByRole("table")).not.toBeInTheDocument()
  else expect(screen.getByRole("table", { name: "Hoja Revisión" })).toBeInTheDocument()
  expect(await thumb(input)).toEqual(allHidden ? [] : [["0", "false", "0", "=B2+1", "true"], ["false", "5"]])
})
