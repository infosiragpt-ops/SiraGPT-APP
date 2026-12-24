import { expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { freshReview } from "@/lib/documents/history"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { planRange } from "@/lib/documents/sheet-range"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const matrix = "'Datos base'!B2:C3*2"
const shared = "'Datos base'!$B2*11"
const format = '"S/"#,##0.00;[Red]("S/"#,##0.00)'

async function workbook() {
  const book = new ExcelJS.Workbook()
  book.addWorksheet("Datos base").addRows([["Sede", "Coste", "Precio"], ["A", 4, 5], ["B", 9, 11]])
  const results = book.addWorksheet("Cálculo")
  results.addRows([["Sede", "Matriz 1", "Matriz 2", "Fijo", "Compartida"],
    ["A", 8, 10, 15, 44], ["B", 18, 22, 16, 99], ["C", 33, 34, 35, 36]])
  // Excel stores just one formula. B3, C2 and C3 are cached numbers
  // without their own <f>, indistinguishable from inputs in isolation.
  const anchor = { shareType: "array", ref: "B2:C3", formula: matrix, result: 8 }
  results.getCell("B2").value = anchor
  results.fillFormula("E2:E3", shared, [44, 99])
  for (const ref of ["B2", "C3", "D3", "E3"]) results.getCell(ref).numFmt = format
  return bytes(new Blob([await book.xlsx.writeBuffer()]))
}

it("blocks direct and partial range edits inside an array while keeping adjacent inputs editable", async () => {
  const doc = await editOffice("xlsx", await workbook())
  const sheets = indexSheets(doc.blocks)
  const results = sheets.get("Cálculo")!
  for (const ref of ["B2", "C2", "B3", "C3", "E2", "E3"]) expect(selectAddress(results, ref)).toBeUndefined()
  const fill = (start: string, end: string) =>
    planRange(doc, sheets, freshReview(), results.name, start, end, { mode: "fill", value: "999" })
  expect(() => fill("C3", "C3")).toThrow("rangeInvalid")
  expect(() => fill("A3", "D3")).toThrow("rangeGap")
  for (const ref of ["A2", "D2", "D3", "B4", "C4"]) expect(fill(ref, ref).changes[0].address).toBe(ref)
})

it("invalidates cross-sheet array and shared caches without changing the formulas, formats or original", async () => {
  const original = await workbook()
  const before = original.slice(0)
  const doc = await editOffice("xlsx", original)
  const { review } = planRange(doc, indexSheets(doc.blocks), freshReview(), "Datos base", "B2", "B3", { mode: "fill", value: "7" })
  const output = await bytes(await doc.save(review.value, review.design))
  expect(original).toEqual(before)
  const xml = async (data: ArrayBuffer) => {
    const zip = await JSZip.loadAsync(data, { checkCRC32: true })
    const part = await zip.file("xl/worksheets/sheet2.xml")!.async("string")
    const sheet = new DOMParser().parseFromString(part, "application/xml")
    return (address: string) => sheet.querySelector('c[r="' + address + '"]')!
  }
  const old = await xml(original), next = await xml(output)
  for (const ref of ["B2", "C2", "B3", "C3", "E2", "E3"]) {
    expect(old(ref).querySelector("v")).not.toBeNull()
    expect(next(ref).querySelector("v")).toBeNull()
    expect(next(ref).getAttribute("s")).toBe(old(ref).getAttribute("s"))
  }
  for (const ref of ["B2", "E2", "E3"]) {
    expect(old(ref).querySelector("f")!.isEqualNode(next(ref).querySelector("f"))).toBe(true)
  }
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(output)
  const [inputs, results] = reopened.worksheets
  expect([inputs.getCell("B2").value, inputs.getCell("B3").value]).toEqual([7, 7])
  expect(results.getCell("B2").formula).toBe(matrix)
  expect(results.getCell("E3").formula).toBe("'Datos base'!$B3*11")
  expect(results.getCell("D3").value).toBe(16)
  expect(results.getCell("D3").numFmt).toBe(format)
})

it("checks only stored cells even when a sparse array reaches Excel's last column and row", async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet("Dispersa")
  sheet.getCell("A2").value = 3
  const anchor = { shareType: "array", ref: "B2:XFD1048576", formula: "A2*2", result: 6 }
  sheet.getCell("B2").value = anchor
  sheet.getCell("XFD80").value = 6
  sheet.getCell("A80").value = 7
  const doc = await editOffice("xlsx", await bytes(new Blob([await book.xlsx.writeBuffer()])))
  expect(doc.blocks.map(item => item.location)).toEqual(["Dispersa · A2", "Dispersa · A80"])
})

it("rejects a misplaced array anchor before an unrelated input can be treated as a cached result", async () => {
  const zip = await JSZip.loadAsync(await workbook())
  const name = "xl/worksheets/sheet2.xml"
  const xml = await zip.file(name)!.async("string")
  const damaged = xml.replace('ref="B2:C3"', 'ref="D2:D3"')
  expect(damaged).not.toBe(xml)
  zip.file(name, damaged)
  await expect(editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))).rejects.toThrow("invalid")
})

it("keeps hidden and protected results private and intact, marking their cross-sheet calculation pending", async () => {
  const book = new ExcelJS.Workbook()
  const inputs = book.addWorksheet("Datos base")
  inputs.addRows([["Sede", "Coste"], ["A", 4], ["B", 9]])
  const hidden = book.addWorksheet("Interna", { state: "veryHidden" })
  const anchor = { shareType: "array", ref: "A2:A3", formula: "'Datos base'!B2:B3*2", result: 8 }
  hidden.getCell("A2").value = anchor
  hidden.getCell("A3").value = 18
  const locked = book.addWorksheet("Bloqueada")
  locked.fillFormula("A2:A3", shared, [44, 99])
  await locked.protect("")
  const source = await bytes(new Blob([await book.xlsx.writeBuffer()]))
  const doc = await editOffice("xlsx", source)
  expect([...indexSheets(doc.blocks).keys()]).toEqual(["Datos base"])
  const { review } = planRange(doc, indexSheets(doc.blocks), freshReview(), "Datos base", "B2", "B3", { mode: "fill", value: "7" })
  const output = await bytes(await doc.save(review.value, review.design))
  const reopened = await editOffice("xlsx", output)
  expect([...indexSheets(reopened.blocks).keys()]).toEqual(["Datos base"])
  const before = await JSZip.loadAsync(source), after = await JSZip.loadAsync(output)
  for (const name of ["xl/worksheets/sheet2.xml", "xl/worksheets/sheet3.xml"]) {
    expect(await after.file(name)!.async("string")).toBe(await before.file(name)!.async("string"))
  }
  const xml = await after.file("xl/workbook.xml")!.async("string")
  const calc = new DOMParser().parseFromString(xml, "application/xml").querySelector("calcPr")!
  expect(calc.getAttribute("calcCompleted")).toBe("0")
  expect(calc.getAttribute("forceFullCalc")).toBe("1")
  expect(calc.getAttribute("fullCalcOnLoad")).toBe("1")
})
