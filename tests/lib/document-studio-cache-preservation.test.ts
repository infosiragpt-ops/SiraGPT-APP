import { expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { openDocumentBytes, resultFile } from "@/lib/documents/studio"
import { readXlsxPreview, xlsxCalculationPending } from "@/lib/xlsx-client"

const data = "O'Brien Perú"
const sheet = (n: number) => "xl/worksheets/sheet" + n + ".xml"
const main = "xl/workbook.xml"
async function bytes(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function fixture(mode: "auto" | "manual", locked = false) {
  const book = new ExcelJS.Workbook()
  const source = book.addWorksheet(data)
  source.addRows([["Código", "Cantidad", "Importe", "Total", "Saldo"],
    ["00456", 100, 200, { formula: "SUM($B2:C$2)", result: 300 }, { formula: "B2-B2", result: 0 }]])
  source.getCell("D2").numFmt = "#,##0.00"
  const dependent = book.addWorksheet("Detalle")
  dependent.getCell("A1").value = { formula: "'O''Brien Perú'!$D$2", result: 300 }
  dependent.getCell("B1").value = { formula: "A1*2" }
  dependent.getCell("C1").value = { formula: "B1+1", result: 601 }
  dependent.getCell("D1").value = { formula: "SUM('O''Brien Perú'!C2:D2)", result: 500 }
  dependent.getCell("E1").value = { formula: "'O''Brien Perú'!C2+5", result: 205 }
  const other = book.addWorksheet("Ajena")
  other.getCell("A1").value = 2
  other.getCell("B1").value = { formula: "A1+2", result: 4 }
  if (locked) {
    const secret = book.addWorksheet("Reservada", { state: "veryHidden" })
    secret.getCell("A1").value = { formula: "Detalle!C1", result: 601 }
    const report = book.addWorksheet("Resultado")
    report.getCell("A1").value = { formula: "Reservada!A1", result: 601 }
  }
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer())
  zip.file(main, (await zip.file(main)!.async("string")).replace("<calcPr ", '<calcPr calcMode="' + mode + '" '))
  return zip.generateAsync({ type: "arraybuffer" })
}

async function edit(input: ArrayBuffer, entries: [string, string][]) {
  const snapshot = input.slice(0)
  const doc = await openDocumentBytes("Base.xlsx", input)
  const changes = new Map(entries.map(([ref, value]) =>
    [doc.blocks.findIndex(b => b.location === data + " · " + ref), value]))
  const copy = resultFile(await doc.save(changes), "Base", "xlsx", true)
  const buffer = await bytes(copy)
  expect(input).toEqual(snapshot)
  const reopened = await openDocumentBytes(copy.name, buffer)
  for (const [i, value] of changes) expect(reopened.blocks[i].text).toBe(value)
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true })
  const xml = (name: string) => zip.file(name)!.async("string")
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(buffer)
  return { buffer, xml, book }
}

it.each(["manual", "auto"] as const)("keeps zero and unrelated formula results across two %s saves", async mode => {
  const input = await fixture(mode)
  const before = await JSZip.loadAsync(input)
  const original = (n: number) => before.file(sheet(n))!.async("string")
  const first = await edit(input, [["A2", "00123"]])
  expect(first.book.worksheets[0].getCell("A2").value).toBe("00123")
  expect(first.book.worksheets[0].getCell("D2").result).toBe(300)
  expect(first.book.worksheets[0].getCell("E2").result).toBe(0)
  for (const n of [2, 3]) expect(await first.xml(sheet(n))).toBe(await original(n))
  expect(await xlsxCalculationPending(first.buffer)).toBe(false)

  const next = await edit(first.buffer, [["B2", "850"]])
  expect(await next.xml(main)).toContain('calcMode="' + mode + '"')
  expect(await next.xml(main)).toContain('fullCalcOnLoad="1"')
  expect(await next.xml(sheet(3))).toBe(await original(3))
  const [sales, report, other] = next.book.worksheets
  expect(sales.getCell("D2").formula).toBe("SUM($B2:C$2)")
  expect(sales.getCell("D2").numFmt).toBe("#,##0.00")
  for (const cell of [sales.getCell("D2"), sales.getCell("E2"), ...["A1", "B1", "C1", "D1"].map(a => report.getCell(a))]) {
    expect(cell.formula).toBeTruthy()
    expect(cell.result).toBeUndefined()
  }
  expect(report.getCell("E1").result).toBe(205)
  expect(other.getCell("B1").result).toBe(4)
  await expect(edit(input, [["B2", "00123"]])).rejects.toThrow("invalidValue")
}, 20_000)

it("propagates a later mutation through an immutable sheet, without rewriting that sheet", async () => {
  const input = await fixture("manual", true)
  const before = await JSZip.loadAsync(input)
  const first = await edit(input, [["A2", "00001"]])
  expect(await xlsxCalculationPending(first.buffer)).toBe(false)
  const next = await edit(input, [["A2", "00001"], ["C2", "11"]])
  expect(await xlsxCalculationPending(next.buffer)).toBe(true)
  expect(await next.xml(sheet(4))).toBe(await before.file(sheet(4))!.async("string"))
  expect(next.book.worksheets[0].getCell("E2").result).toBe(0)
  expect(next.book.worksheets[1].getCell("E1").result).toBeUndefined()
  expect(next.book.worksheets[3].getCell("A1").result).toBe(601)
  expect(next.book.worksheets[4].getCell("A1").result).toBeUndefined()
  const preview = await readXlsxPreview(next.buffer)
  expect(preview.pending).toBe(true)
  expect((preview.workbook as unknown as ExcelJS.Workbook).worksheets[3].getCell("A1").result).toBeUndefined()
})

it("invalidates unprovable inputs and their consumers without expanding whole-sheet ranges", async () => {
  const book = new ExcelJS.Workbook()
  const tab = book.addWorksheet(data)
  tab.getCell("A1").value = 3
  tab.getCell("B1").value = { formula: "SUM(A1:A1048576)", result: 3 }
  tab.getCell("C1").value = { formula: 'INDIRECT("A1")', result: 3 }
  tab.getCell("D1").value = { formula: "C1+1", result: 4 }
  tab.getCell("E1").value = { formula: "2+4", result: 6 }
  const copy = await edit(new Uint8Array(await book.xlsx.writeBuffer()).slice().buffer, [["A1", "10"]])
  const sheet = copy.book.worksheets[0]
  for (const ref of ["B1", "C1", "D1"]) expect(sheet.getCell(ref).result).toBeUndefined()
  expect(sheet.getCell("E1").result).toBe(6)
})
