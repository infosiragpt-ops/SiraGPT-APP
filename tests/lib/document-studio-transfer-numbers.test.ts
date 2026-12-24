import ExcelJS from "exceljs"
import { expect, it } from "vitest"
import { codebook, codeTree } from "@/lib/documents/codebook"
import { freshReview } from "@/lib/documents/history"
import type { TextBlock } from "@/lib/documents/model"
import { editOffice } from "@/lib/documents/office"
import { indexSheets } from "@/lib/documents/sheet"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"
import { statistics } from "@/lib/documents/statistics"
import { openDocumentBytes } from "@/lib/documents/studio"
import { delimitedTable, jiraTable, tablePage } from "@/lib/documents/table-transfer"
import { transferInput } from "@/lib/documents/transfer-numbers"
import { NUMBER_CODES, type NumberSheet } from "@/lib/documents/workbook-numbers"

const header = ["Resumen", "Descripción", "Etiquetas"]
const bytes = (value: string) => new TextEncoder().encode(value).buffer as ArrayBuffer

it.each([[1900, 45292], [1904, 43830]])("uses the %i calendar across Jira, HTML and SAV without changing the source", async (calendar, serial) => {
  const book = new ExcelJS.Workbook()
  book.properties.date1904 = calendar === 1904
  const tab = book.addWorksheet("Tareas")
  tab.addRows([header, ["Norte", serial, 0.125], ["Sur", serial + 1, 0]])
  for (const row of [2, 3]) {
    tab.getCell("B" + row).numFmt = "yyyy-mm-dd"
    tab.getCell("C" + row).numFmt = "0.0%"
  }
  const input = new Uint8Array(await book.xlsx.writeBuffer()).slice()
  const before = input.slice()
  const doc = await editOffice("xlsx", input.buffer)
  const sheet = indexSheets(doc.blocks).get(tab.name)!
  const source = { mode: "sheet" as const, blocks: doc.blocks, sheet, review: freshReview(),
    workbook: { numbers: doc.numberSheets?.get(tab.name) } }
  const { rows, formats } = transferInput(source, "A1:C3")
  expect(formats).toMatchObject({ calendar, dates: 2, canShow: true, canIso: true })
  const text = formats!.convert("shown")
  expect(text).toEqual([header, ["Norte", "2024-01-01", "12.5%"], ["Sur", "2024-01-02", "0.0%"]])
  const csv = delimitedTable(jiraTable(text), ",")
  const jira = await openDocumentBytes("Tareas.csv", bytes(csv))
  expect(jira.blocks.map(b => b.text)).toEqual(jiraTable(text).flat())
  const html = tablePage(text, "Tareas", true)
  const page = await openDocumentBytes("Tareas.html", bytes(html))
  const parsed = new DOMParser().parseFromString(page.blocks[0].text, "text/html")
  expect(Array.from(parsed.querySelectorAll("td"), e => e.textContent)).toEqual(text.slice(1).flat())
  const dictionary = codebook(codeTree([["Código", "Descripción"], ...text.slice(1).map(r => r.slice(0, 2))]))
  const qdc = await openDocumentBytes("Regiones.qdc", bytes(dictionary))
  expect(qdc.blocks[0].text).toContain("<Description>2024-01-02</Description>")

  const iso = formats!.convert("iso")
  expect(iso).toEqual([header, ["Norte", "2024-01-01", "0.125"], ["Sur", "2024-01-02", "0"]])
  const dates = formats!.dateColumns
  expect([...dates]).toEqual([1])
  const native = await openStudioSav(new File([statisticalSav(iso, undefined, dates)], "Dias.sav"))
  expect(native.sav?.[1]).toMatchObject({ isDate: true, measure: "scale", labels: [] })
  expect(native.savStudy!(new Map()).cases.map(row => row[1])).toEqual(["13923446400", "13923532800"])
  expect(native.blocks.map(b => b.text)).toEqual(iso.flat())
  const sav = await openStudioSav(new File([statisticalSav(iso)], "Resultados.sav"))
  expect(sav.sav?.[1]).toMatchObject({ measure: "nominal", labels: ["2024-01-01", "2024-01-02"] })
  expect(sav.sav?.[2]).toMatchObject({ measure: "scale", decimals: 3 })
  expect(sav.savStudy!(new Map()).cases).toEqual([["1", "1", "0.125"], ["2", "2", "0"]])
  expect(statistics(iso).text).toContain("1 '2024-01-01'")
  expect(statistics(rows).text).toContain("1 " + serial + " 0.125")
  expect(rows).toEqual([header, ["Norte", String(serial), "0.125"], ["Sur", String(serial + 1), "0"]])
  expect(input).toEqual(before)
})

function data(raw: string, format: string, extras: Partial<NumberSheet> = {}) {
  const blocks: TextBlock[] = ["Fecha", raw, ""].map((text, i) => ({
    kind: i ? "number" : "cell", location: "A", text, cell: { sheet: "A", row: i + 1, col: 1 },
  }))
  const numbers: NumberSheet = { writable: true, date1904: false, cells: new Map([["A2", format]]), ...extras }
  return { mode: "sheet" as const, blocks, sheet: indexSheets(blocks).get("A")!, review: freshReview(), workbook: { numbers } }
}

it("uses edited values and formats, recognizes day zero in 1904 and leaves missing cases empty", () => {
  const source = data("2", "General", { date1904: true })
  source.review.value = new Map([[1, "0"]])
  source.review.design.numberFormats = new Map([[1, "date"]])
  const { rows, formats } = transferInput(source, "A1:A3")
  expect(rows[1]).toEqual(["0"])
  const converted = formats!.convert("iso")
  expect(converted).toEqual([["Fecha"], ["1904-01-01"], [""]])
  expect(statistics(converted).cases).toEqual([["1"], ["."]])
  expect(source.blocks[1].text).toBe("2")
  source.review.design.formulaCells = new Set([1])
  expect(() => transferInput(source, "A1:A3")).toThrow("transferFormula")
})

it.each([
  ["60", NUMBER_CODES.date], ["45292.5", NUMBER_CODES.date], ["0", NUMBER_CODES.date],
  ["12", "00000"], ["0", "0.0%", { hideZeros: true }], ["7", NUMBER_CODES.usd, { concealed: new Set(["A2"]) }],
  ["-0", "0.0%"], ["45000", NUMBER_CODES.date, { writable: false }],
] as [string, string, Partial<NumberSheet>?][])("preserves stored %s when the appearance of %s cannot be established", (value, code, options) => {
  const { rows, formats } = transferInput(data(value, code, options), "A1:A3")
  expect(formats).toMatchObject({ unknown: true, canShow: false, canIso: false })
  expect(() => formats!.convert("shown")).toThrow("transferRange")
  expect(() => formats!.convert("iso")).toThrow("transferRange")
  expect(rows[1]).toEqual([value])
})

it("rejects mixed date/number columns for SPSS and never guesses from a numeric string", () => {
  const source = data("45292", NUMBER_CODES.date)
  source.blocks[2].kind = "cell"
  source.blocks[2].text = "001"
  const { formats } = transferInput(source, "A1:A3")
  expect(formats!.canIso).toBe(false)
  expect(() => formats!.convert("iso")).toThrow("transferRange")
  expect(formats!.convert("shown")).toEqual([["Fecha"], ["2024-01-01"], ["001"]])
})

it("distinguishes trailing zeros from rounding and keeps the CSV formula guard", () => {
  const read = (n: string, fmt: string) => transferInput(data(n, fmt), "A1:A3").formats!
  const rounded = read("0.1259", "0.0%")
  expect(rounded).toMatchObject({ rounded: true, canShow: false })
  expect(() => rounded.convert("shown")).toThrow("transferRange")
  expect(read("0.1250", "0.0%").convert("shown")[1]).toEqual(["12.5%"])
  expect(read("1500.30", NUMBER_CODES.pen).convert("shown")[1]).toEqual(["S/ 1,500.30"])
  expect(read("1.001", NUMBER_CODES.usd).canShow).toBe(false)
  expect(() => delimitedTable(read("-10", NUMBER_CODES.usd).convert("shown"), ",")).toThrow("formula")
})
