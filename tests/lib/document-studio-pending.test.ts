import { expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { resultFile } from "@/lib/documents/studio"
import { appendWorksheet } from "@/lib/documents/workbook-append"
import { singleDraft } from "@/lib/documents/workbook-draft"
import { readXlsxPreview, readXlsxWorkbook, xlsxCalculationPending, xlsxCellToText } from "@/lib/xlsx-client"
import { spreadsheetCellText } from "@/lib/spreadsheet-preview-model"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const main = "xl/workbook.xml"
async function makeBook(mode: "auto" | "manual", independent = false) {
  const book = new ExcelJS.Workbook()
  const sales = book.addWorksheet("Ventas")
  sales.addRows([["Precio", "Unidades", "Importe"], [9, 4, { formula: "A2*B2", result: 36 }]])
  for (const sheet of [book.addWorksheet("Interna", { state: "veryHidden" }), book.addWorksheet("Informe")]) {
    sheet.getCell("A1").value = { formula: independent ? "SUM(B1:C1)" : "Ventas!C2", result: 36 }
    sheet.getCell("B1").value = 30
    sheet.getCell("C1").value = 6
    sheet.getCell("A1").numFmt = "0.00"
  }
  await book.getWorksheet("Informe")!.protect("", {})
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer())
  const xml = await zip.file(main)!.async("string")
  zip.file(main, xml.replace("<calcPr ", '<calcPr calcMode="' + mode + '" '))
  return zip.generateAsync({ type: "arraybuffer" })
}

it.each(["auto", "manual"] as const)("retains restricted bytes on delivery but hides stale %s results in the preview", async mode => {
  const input = await makeBook(mode)
  const pristine = input.slice(0)
  const source = await JSZip.loadAsync(input)
  const doc = await editOffice("xlsx", input)
  expect(doc.blocks.every(row => row.cell?.sheet === "Ventas")).toBe(true)
  const index = doc.blocks.findIndex(row => row.location === "Ventas · A2")
  const copy = await bytes(resultFile(await doc.save(new Map([[index, "12"]])), "ventas.xlsx", "xlsx", true))
  const snapshot = copy.slice(0)
  expect(await xlsxCalculationPending(copy)).toBe(true)
  const zip = await JSZip.loadAsync(copy)
  const xml = await zip.file(main)!.async("string")
  expect(xml).toContain('calcMode="' + mode + '"')
  expect(xml).toContain('calcCompleted="0"')
  for (const part of ["xl/worksheets/sheet2.xml", "xl/worksheets/sheet3.xml"]) {
    const before = await source.file(part)!.async("string")
    expect(before).toContain("<v>36</v>")
    expect(await zip.file(part)!.async("string")).toBe(before)
  }
  const reopened = await editOffice("xlsx", copy)
  expect(reopened.blocks[index].text).toBe("12")
  const preview = await readXlsxPreview(copy)
  expect(preview.pending).toBe(true)
  const workbook = preview.workbook as unknown as ExcelJS.Workbook
  for (const name of ["Interna", "Informe"]) {
    const c = workbook.getWorksheet(name)!.getCell("A1")
    expect(c.formula).toBe("Ventas!C2")
    expect(c.result).toBeUndefined()
    expect(spreadsheetCellText(c)).toBe("=Ventas!C2")
  }
  const thumb = await readXlsxWorkbook(copy)
  expect(xlsxCellToText(thumb.getWorksheet("Informe")!.getCell("A1").value)).toBe("=Ventas!C2")
  expect(copy).toEqual(snapshot)
  expect(input).toEqual(pristine)
})

it("does not flag independent protected formulas on a different sheet or after adding a tab", async () => {
  const doc = await editOffice("xlsx", await makeBook("manual", true))
  const index = doc.blocks.findIndex(row => row.location === "Ventas · A2")
  const copy = await bytes(resultFile(await doc.save(new Map([[index, "12"]])), "ventas.xlsx", "xlsx", true))
  expect(await xlsxCalculationPending(copy)).toBe(false)
  const { workbook, pending } = await readXlsxPreview(copy)
  expect(pending).toBe(false)
  expect(xlsxCellToText(workbook.getWorksheet("Informe")!.getCell("A1").value)).toBe("36")
  const expanded = await bytes(await appendWorksheet(copy, singleDraft("Dato\n18", "Otra")))
  expect(await xlsxCalculationPending(expanded)).toBe(false)
})

it("distinguishes a quoted, indirect sheet reference from an unrelated third sheet", async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet("Archivo").getCell("A1").value = "Antiguo"
  book.addWorksheet("O'Brien Perú").getCell("A1").value = 9
  book.addWorksheet("Paso").getCell("B2").value = { formula: "'O''Brien Perú'!$A$1", result: 9 }
  const locked = book.addWorksheet("Resumen")
  locked.getCell("C2").value = { formula: "Paso!B2", result: 9 }
  await locked.protect("", {})
  const source = new Uint8Array(await book.xlsx.writeBuffer()).slice().buffer
  const doc = await editOffice("xlsx", source)
  const update = async (i: number, value: string) =>
    xlsxCalculationPending(await bytes(await doc.save(new Map([[i, value]]))))
  expect(await update(0, "Revisado")).toBe(false)
  expect(await update(1, "22")).toBe(true)
  expect(await xlsxCalculationPending(await bytes(await appendWorksheet(source, singleDraft("Fila", "Anexo"))))).toBe(false)
})

it("marks a later edit on a dependent sheet even when the first edit was independent", async () => {
  const book = new ExcelJS.Workbook()
  book.addWorksheet("Otra").getCell("A1").value = "Grupo"
  const data = book.addWorksheet("Ventas")
  data.getCell("A1").value = 10
  data.getCell("A2").value = { formula: "A1*2", result: 20 }
  data.getRow(2).hidden = true
  const doc = await editOffice("xlsx", new Uint8Array(await book.xlsx.writeBuffer()).slice().buffer)
  expect(await xlsxCalculationPending(await bytes(await doc.save(new Map([[0, "Norte"]]))))).toBe(false)
  const edits = new Map([[0, "Norte"], [1, "18"]])
  expect(await xlsxCalculationPending(await bytes(await doc.save(edits)))).toBe(true)
})

it("hides pending array and shared results, including followers without a formula element", async () => {
  const book = new ExcelJS.Workbook()
  const ws = book.addWorksheet("Plan")
  ws.addRows([[4, 8, 44], [9, 18, 99]])
  ws.fillFormula("C1:C2", "A1*11", [44, 99])
  const anchor = { shareType: "array", ref: "B1:B2", formula: "A1:A2*2", result: 8 }
  ws.getCell("B1").value = anchor
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer())
  zip.file(main, (await zip.file(main)!.async("string")).replace("<calcPr ", '<calcPr calcCompleted="false" '))
  const source = await zip.generateAsync({ type: "arraybuffer" })
  const { workbook, pending } = await readXlsxPreview(source)
  expect(pending).toBe(true)
  const cell = (ref: string) => xlsxCellToText(workbook.worksheets[0].getCell(ref).value)
  expect(["A1", "A2", "B1", "B2", "C1", "C2"].map(cell)).toEqual(["4", "9", "=A1:A2*2", "—", "=A1*11", "—"])
})

it("retains an existing pending state and flags SHEETS() when inserting another sheet", async () => {
  const book = new ExcelJS.Workbook()
  const ws = book.addWorksheet("Ventas")
  ws.getCell("A1").value = "Fila"
  ws.getCell("B1").value = { formula: "SHEETS()", result: 1 }
  const source = new Uint8Array(await book.xlsx.writeBuffer()).slice().buffer
  const saved = await bytes(await appendWorksheet(source, singleDraft("Dato\n18", "Otra")))
  expect(await xlsxCalculationPending(saved)).toBe(true)
  const copy = await editOffice("xlsx", saved)
  expect(await xlsxCalculationPending(await bytes(await copy.save(new Map([[0, "Nueva"]]))))).toBe(true)
})
