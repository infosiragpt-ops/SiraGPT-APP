import ExcelJS from "exceljs"
import JSZip from "jszip"
import { expect, it, vi } from "vitest"
import { addQuote, captureReading, citationTable, freshNotebook, storeReading } from "@/lib/chat/reader-notebook"
import { MAX_BLOCKS, MAX_SOURCE_BYTES } from "@/lib/documents/model"
import { editOffice } from "@/lib/documents/office"
import { readingSheets } from "@/lib/documents/reader-report"
import { openReadingSheet } from "@/lib/documents/reader-sheet"
import { appendLiteralWorksheet } from "@/lib/documents/workbook-append"

const sources = ["uno", "dos", "tres"].map(domain => ({
  url: "https://" + domain + ".example.org/seleccion", title: domain, domain: domain + ".example.org",
}))
const final = "https://ejemplo.example.org/edicion?ano=2026&mes=7"
const lines = ["00042", "=SUM(A1:A2)", "Río <br/> & Sol\t🌱", "_x000A_", "No copiar"]
const notes = "Comentario personal"
function notebook() {
  const pages = sources.map(({ url }, i) => captureReading(url, {
    kind: "page", title: i === 0 ? "+Índice" : i === 1 ? "@Cuenca" : "Otro título", url: final,
    text: lines.join("\r\n"), domain: "ejemplo.example.org", truncated: i === 1,
  }, Date.UTC(2026, 6, 1, 10 + i)))
  let book = pages.reduce(storeReading, freshNotebook())
  for (const [page, index] of [[0, 0], [1, 0], [0, 1], [1, 2], [2, 3], [2, 4]]) {
    book = addQuote(book, { reading: pages[page], index, from: 0, to: lines[index].length, note: notes })
  }
  return { ...book, summary: "Síntesis privada", topic: "Tema privado" }
}

async function input() {
  const workbook = new ExcelJS.Workbook()
  const data = workbook.addWorksheet("Datos")
  data.addRows([["Precio", "Doble"], [2, { formula: "A2*2", result: 4 }]])
  data.getCell("A2").numFmt = "0.000"
  data.getCell("A1").note = "Moneda"
  workbook.addWorksheet("cItAS", { state: "hidden" }).getCell("A1").value = "Interna"
  workbook.addWorksheet("Ｃitas 2", { state: "veryHidden" }).getCell("A1").value = "Conservar"
  return new File([await workbook.xlsx.writeBuffer()], "Reporte.XLSX")
}

it("reopens a new literal tab in notebook order, preserving the source and every existing sheet", async () => {
  const original = await input()
  const bytes = await original.arrayBuffer()
  const book = notebook()
  const sheet = await openReadingSheet(original, book, sources, true)
  expect(sheet.skipped).toBe(1)
  expect(sheet.rows.map(row => row.number)).toEqual([1, 2, 3, 4, 6])
  expect(sheet.rows[1].requested).toBe(sources[1].url)
  const chosen = sheet.rows.slice(0, 4)
  const preview = await sheet.preview(chosen.slice().reverse())
  expect(preview.rows).toEqual(chosen)
  expect(preview.name).toBe("Citas 3")
  const { document, sheet: result } = preview.draft
  expect(document.workbookBytes!()).toEqual(bytes)
  expect((await editOffice("xlsx", bytes)).blocks).toEqual(document.blocks)
  expect(result!.document.blocks[result!.index].cell).toEqual(expect.objectContaining({ row: 1, col: 1, sheet: preview.name }))
  const output = await result!.file.arrayBuffer()
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(output)
  expect(workbook.worksheets.map(s => [s.name, s.state])).toEqual([
    ["Datos", "visible"], ["cItAS", "hidden"], ["Ｃitas 2", "veryHidden"], ["Citas 3", "visible"],
  ])
  const tab = workbook.getWorksheet("Citas 3")!
  expect(tab.rowCount).toBe(5)
  expect(tab.columnCount).toBe(10)
  const values = [sheet.headers, ...chosen.map(row => row.fields)]
  tab.eachRow((row, n) => row.eachCell((cell, i) => {
    expect(cell.value).toBe(values[n - 1][i - 1])
    expect(cell.type).toBe(ExcelJS.ValueType.String)
    expect(cell.hyperlink).toBeUndefined()
  }))
  expect(chosen[0].fields).toEqual(["1", "00042", "+Índice", "1", "1", "Texto recuperado", final, "2026-07-01T10:00:00.000Z", "0", "5"])
  expect(chosen[1].fields).toEqual(["2", "00042", "@Cuenca", "2", "1", "Lectura parcial", final, "2026-07-01T11:00:00.000Z", "0", "5"])
  expect(tab.getCell("B4").value).toBe(lines[1])
  expect(tab.getCell("B5").value).toBe(lines[2])
  const source = await JSZip.loadAsync(bytes), copy = await JSZip.loadAsync(output)
  const tabXml = await copy.file("xl/worksheets/sheet4.xml")!.async("string")
  expect(tabXml).not.toMatch(/<(?:f|hyperlinks?)\b|Comentario personal|Síntesis privada|Tema privado|Otro título|No copiar|seleccion/)
  expect(copy.file("xl/worksheets/_rels/sheet4.xml.rels")).toBeNull()
  for (const [name, part] of Object.entries(source.files)) {
    if (!part.dir && !["[Content_Types].xml", "docProps/app.xml", "xl/_rels/workbook.xml.rels", "xl/workbook.xml"].includes(name)) {
      expect(await copy.file(name)!.async("base64")).toBe(await part.async("base64"))
    }
  }
  expect(await original.arrayBuffer()).toEqual(bytes)
  // The standalone report remains an explicit full export.
  expect(readingSheets(citationTable(book, sources), true)[0].rows[1][2]).toBe(notes)
})

it("rejects empty, duplicated or foreign rows, skips both ambiguous keys and never takes the next quotation instead", async () => {
  const original = await input(), book = notebook()
  const stale = { ...book.quotes[1], reading: notebook().quotes[1].reading }
  const sheet = await openReadingSheet(original, { ...book, quotes: [book.quotes[0], stale, book.quotes[2], book.quotes[0]] }, sources, false)
  expect(sheet.skipped).toBe(3)
  expect(sheet.label).toBe("Quotations")
  expect(sheet.rows.map(row => row.number)).toEqual([3])
  const [row] = sheet.rows
  expect(Object.isFrozen(row.fields)).toBe(true)
  await expect(sheet.preview([])).rejects.toThrow("invalidValue")
  await expect(sheet.preview([row, row])).rejects.toThrow("invalidValue")
  await expect(sheet.preview([{ ...row }])).rejects.toThrow("invalidValue")
  await expect(openReadingSheet(original, { ...book, quotes: [stale] }, sources, true)).rejects.toThrow("noContent")
})

it("blocks unsafe workbooks, oversized inputs and uninterpretable cell text before offering the result", async () => {
  const original = await input(), book = notebook()
  const zip = await JSZip.loadAsync(await original.arrayBuffer())
  zip.file("xl/calcChain.xml", "<calcChain/>")
  const chain = new File([await zip.generateAsync({ type: "arraybuffer" })], "Nueva.xlsx")
  await expect(openReadingSheet(chain, book, sources, true)).rejects.toThrow("protected")
  const read = vi.fn()
  const oversized = { size: MAX_SOURCE_BYTES + 1, name: "Mayor.xlsx", arrayBuffer: read } as unknown as File
  await expect(openReadingSheet(oversized, book, sources, true)).rejects.toThrow("limit")
  expect(read).not.toHaveBeenCalled()
  const bytes = await original.arrayBuffer()
  await expect(appendLiteralWorksheet(bytes, "Citas", [Array(MAX_BLOCKS + 1).fill("x")])).rejects.toThrow("limit")
  await expect(appendLiteralWorksheet(bytes, "Citas", [["A"], ["B", "C"]])).rejects.toThrow("invalidTable")
  await expect(appendLiteralWorksheet(bytes, "Citas", [["_x000D_"]])).rejects.toThrow("encoding")
  await expect(appendLiteralWorksheet(bytes, "Citas", [[{ formula: "A1" } as unknown as string]])).rejects.toThrow("invalidValue")
})
