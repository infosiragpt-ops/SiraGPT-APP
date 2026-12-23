import { expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { editReview, freshReview } from "@/lib/documents/history"
import { indexSheets, pasteSheet } from "@/lib/documents/sheet"
import { replaceMatches, replaceOccurrence } from "@/lib/documents/replacements"
import { openDocument, openDocumentBytes } from "@/lib/documents/studio"
import { appendWorksheet } from "@/lib/documents/workbook-append"
import { createWorkbook, singleDraft } from "@/lib/documents/workbook-draft"
import { appendPivotTable, inspectPivotSource, PIVOT_LIMITS, PIVOT_OPERATIONS, type PivotSpec } from "@/lib/documents/workbook-pivot"
import { all, first, RID, XL } from "@/lib/documents/xml-package"

const source = "Gastos d'Oeste & Sur"
const spec: PivotSpec = {
  sheet: source, range: "B3:D7", name: "Informe", group: 0, value: 2, operation: "sum",
  caption: "Suma de Importe", totalLabel: "Total general",
}
const part = {
  table: "xl/pivotTables/pivotTable1.xml", cache: "xl/pivotCache/pivotCacheDefinition1.xml",
  records: "xl/pivotCache/pivotCacheRecords1.xml", output: "xl/worksheets/sheet4.xml",
  link: "xl/worksheets/_rels/sheet4.xml.rels", input: "xl/worksheets/sheet1.xml",
}
const reopen = (file: Blob) => openDocument(new File([file], "Resultado.xlsx", { type: file.type }))
const pack = (zip: JSZip) => zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
const text = (zip: JSZip, file: string) => zip.file(file)!.async("string")
const xml = async (zip: JSZip, file: string) => new DOMParser().parseFromString(await text(zip, file), "application/xml")
const locate = (book: Awaited<ReturnType<typeof openDocument>>, sheet: string, ref: string) =>
  book.blocks.findIndex(block => block.location === sheet + " · " + ref)

async function fixture(change?: (tab: ExcelJS.Worksheet) => void) {
  const book = new ExcelJS.Workbook()
  const tab = book.addWorksheet(source)
  const data = [["Equipo", "Sector", "Importe"], ["Sur", "A", 10.25], ["Norte", "B", 20], ["Sur", "B", 30], ["Norte", "A", -2.5]]
  data.forEach((values, y) => values.forEach((value, x) => { tab.getCell(y + 3, x + 2).value = value }))
  tab.getCell("A1").value = "Fuera del rango"
  tab.autoFilter = spec.range
  const extra = book.addWorksheet("Notas")
  extra.getCell("A1").value = "Conservar"
  extra.getCell("A2").value = { formula: "'Gastos d''Oeste & Sur'!D4", result: 10.25 }
  book.addWorksheet("Reserva", { state: "veryHidden" }).getCell("A1").value = "Dato reservado"
  change?.(tab)
  return Uint8Array.from(await book.xlsx.writeBuffer()).buffer
}

it("links a native table, definition and records to the original rectangle, preserving every previous worksheet", async () => {
  const input = await fixture()
  const original = input.slice(0)
  const doc = await openDocumentBytes("Fuente.xlsx", input)
  expect(doc.canAddPivot).toBe(true)
  const data = await inspectPivotSource(doc.workbookBytes!(), spec)
  expect(data.columns.map(c => [c.name, c.kind, c.distinct])).toEqual([
    ["Equipo", "text", 2], ["Sector", "text", 2], ["Importe", "number", 4],
  ])
  expect(data.rows).toBe(4)
  const file = await appendPivotTable(input, spec)
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const old = await JSZip.loadAsync(original)
  const changed: string[] = []
  for (const [name, file] of Object.entries(old.files)) {
    if (!file.dir && await file.async("base64") !== await zip.file(name)!.async("base64")) changed.push(name)
  }
  expect(changed.sort()).toEqual(["[Content_Types].xml", "docProps/app.xml", "xl/_rels/workbook.xml.rels", "xl/workbook.xml"])
  expect(new Uint8Array(input)).toEqual(new Uint8Array(original))
  const workbook = await xml(zip, "xl/workbook.xml")
  const cache = first(workbook, XL, "pivotCache")!
  expect(cache.getAttributeNS(RID, "id")).toBeTruthy()
  expect(all(workbook, XL, "sheet").map(s => s.getAttribute("state"))[2]).toBe("veryHidden")
  expect(await text(zip, "xl/_rels/workbook.xml.rels")).toContain('Target="pivotCache/pivotCacheDefinition1.xml"')
  expect(await text(zip, part.link)).toContain('Target="../pivotTables/pivotTable1.xml"')
  expect(await text(zip, "xl/pivotTables/_rels/pivotTable1.xml.rels")).toContain('Target="../pivotCache/pivotCacheDefinition1.xml"')
  expect(await text(zip, "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels")).toContain('Target="pivotCacheRecords1.xml"')
  const table = await xml(zip, part.table)
  expect(table.documentElement.getAttribute("cacheId")).toBe(cache.getAttribute("cacheId"))
  expect(first(table, XL, "location")?.getAttribute("ref")).toBe("A1:B4")
  const definition = await xml(zip, part.cache)
  expect(first(definition, XL, "worksheetSource")?.getAttribute("ref")).toEqual(spec.range)
  expect(first(definition, XL, "worksheetSource")?.getAttribute("sheet")).toEqual(source)
  for (const flag of ["saveData", "refreshOnLoad", "enableRefresh"]) expect(definition.documentElement.getAttribute(flag)).toBe("1")
  const records = await xml(zip, part.records)
  expect(all(records, XL, "r")).toHaveLength(4)
  expect(all(records, XL, "n").map(n => n.getAttribute("v"))).toEqual(["10.25", "20", "30", "-2.5"])
  for (const file of Object.values(zip.files).filter(entry => entry.name.startsWith("xl/pivot"))) {
    expect(await file.async("string")).not.toMatch(/Dato reservado|Fuera del rango/)
  }
})

it.each(PIVOT_OPERATIONS)("the %s preview, native definition, typed cells and total agree", async operation => {
  const input = await fixture()
  const options = { ...spec, operation, caption: "Valor & " + operation }
  const data = await inspectPivotSource(input, options)
  const preview = data.preview(options)
  expect(preview.at(-1)).toEqual(["Total general", { sum: 57.75, count: 4, min: -2.5, max: 30, average: 14.4375 }[operation]])
  const file = await appendPivotTable(input, options)
  const definition = await xml(await JSZip.loadAsync(await file.arrayBuffer()), part.table)
  expect(first(definition, XL, "dataField")?.getAttribute("subtotal")).toBe(operation)
  const doc = await reopen(file)
  expect(doc.canAddPivot).toBe(false)
  expect(doc.workbookBytes).toBeDefined()
  const report = doc.blocks.filter(b => b.cell?.sheet === spec.name)
  expect(report.every(b => b.protectedText)).toBe(true)
  expect(report.map(b => b.kind === "number" ? Number(b.text) : b.text)).toEqual(preview.flat())
})

it("refreshes every record and the protected report after reopening, including growing and shrinking before an appended sheet", async () => {
  const book = await reopen(await appendPivotTable(await fixture(), spec))
  const sourceCell = locate(book, source, "D4")
  expect(book.blocks[sourceCell].protectedText).toBeFalsy()
  expect(book.blocks[sourceCell].formulaTarget).toBe(false)
  const changed = await book.save(new Map([[sourceCell, "100.25"]]))
  const updated = await reopen(changed)
  const total = updated.blocks[locate(updated, "Informe", "B4")]
  expect(total).toMatchObject({ text: "147.75", kind: "number", protectedText: true })
  const records = await text(await JSZip.loadAsync(await changed.arrayBuffer()), part.records)
  expect(records).toContain('<n v="100.25"/>')
  expect(records).not.toContain('<n v="10.25"/>')
  const appended = await appendWorksheet(updated.workbookBytes!(), singleDraft("Registro\tCantidad\nEnero\t44", "Anexo"))
  const five = await reopen(appended)
  expect(five.worksheetCount).toBe(5)
  const edits = new Map([[locate(five, source, "B4"), "Este"], [locate(five, "Anexo", "B2"), "77"]])
  const grown = await reopen(await five.save(edits))
  expect(grown.blocks[locate(grown, "Informe", "B5")]).toMatchObject({ text: "147.75", protectedText: true })
  expect(grown.blocks[locate(grown, "Anexo", "B2")].text).toBe("77")
  const shrunk = await reopen(await grown.save(new Map([
    [locate(grown, source, "B4"), "Sur"], [locate(grown, "Anexo", "A2"), "Marzo"],
  ])))
  expect(shrunk.blocks[locate(shrunk, "Anexo", "A2")].text).toBe("Marzo")
  expect(locate(shrunk, "Informe", "B5")).toBe(-1)
  expect(shrunk.blocks[locate(shrunk, "Informe", "B4")].text).toBe("147.75")
  await expect(appendPivotTable(shrunk.workbookBytes!(), { ...spec, name: "Otra" })).rejects.toThrow("protected")
})

it("protects headings, categories and totals on typed input, paste, replacement, formula conversion and export", async () => {
  const doc = await reopen(await appendPivotTable(await fixture(), spec))
  expect(doc.pivot).toEqual({ sheet: source, range: spec.range, name: spec.name })
  const sheets = indexSheets(doc.blocks)
  const target = locate(doc, "Informe", "A2")
  const state = freshReview()
  expect(() => pasteSheet(doc, sheets.get("Informe")!, target, state, "Norte\t850")).toThrow("protected")
  expect(() => editReview(state, doc.blocks, new Map([[target, "Norte"]]))).toThrow("protected")
  expect(() => replaceOccurrence(doc.blocks[target], target, "Sur", 0, "Sur", "Este")).toThrow("protected")
  const edits = replaceMatches(doc.blocks, state.value, "Sur", "Este")
  expect(edits.has(target)).toBe(false)
  expect([...edits.keys()].map(i => doc.blocks[i].location)).toEqual([source + " · B4", source + " · B6"])
  for (const [sheet, ref] of [[source, "B3"], ["Informe", "A1"], ["Informe", "B1"], ["Informe", "B2"], ["Informe", "B4"]]) {
    await expect(doc.save(new Map([[locate(doc, sheet, ref), "777"]]))).rejects.toThrow("protected")
  }
  const field = locate(doc, source, "D4")
  await expect(doc.save(new Map([[field, "=D5+1"]]), { formulaCells: new Set([field]) })).rejects.toThrow("formulaRange")
  await expect(doc.save(new Map([[locate(doc, source, "B4"), ""]]))).rejects.toThrow("chartHeader")
  expect(state.value.size).toBe(0)
})

it.each([
  ["hidden row", (sheet: ExcelJS.Worksheet) => { sheet.getRow(5).hidden = true }],
  ["hidden column", (sheet: ExcelJS.Worksheet) => { sheet.getColumn(3).hidden = true }],
  ["hidden worksheet", (sheet: ExcelJS.Worksheet) => { sheet.state = "hidden" }],
  ["hidden number format", (sheet: ExcelJS.Worksheet) => { sheet.getCell("D4").numFmt = ";;;" }],
  ["matching text and background colors", (sheet: ExcelJS.Worksheet) => { sheet.getCell("C5").font = { color: { theme: 0 } } }],
  ["a formula with a stale result", (sheet: ExcelJS.Worksheet) => { sheet.getCell("D5").value = { formula: "2+2", result: 123 } }],
  ["merge", (sheet: ExcelJS.Worksheet) => { sheet.mergeCells("B4:B5") }],
  ["blank", (sheet: ExcelJS.Worksheet) => { sheet.getCell("C4").value = null }],
  ["mixed primitive types", (sheet: ExcelJS.Worksheet) => { sheet.getCell("C5").value = 12 }],
  ["case-equivalent labels", (sheet: ExcelJS.Worksheet) => { sheet.getCell("B5").value = "sur" }],
  ["repeated headers", (sheet: ExcelJS.Worksheet) => { sheet.getCell("C3").value = "EQUIPO" }],
])("rejects %s in the source without touching it", async (_case, alter) => {
  const input = await fixture(alter)
  const before = input.slice(0)
  await expect(appendPivotTable(input, spec)).rejects.toThrow()
  expect(new Uint8Array(input)).toEqual(new Uint8Array(before))
})

it("checks name, selected fields and rectangle limits before materializing a cache", async () => {
  const input = await fixture()
  const data = await inspectPivotSource(input, spec)
  expect(() => data.preview({ ...spec, value: 0 })).toThrow("analysisColumn")
  expect(() => data.preview({ ...spec, totalLabel: "Sur" })).toThrow("chartHeader")
  await expect(appendPivotTable(input, { ...spec, name: "reserva" })).rejects.toThrow("sheetDuplicate")
  await expect(appendPivotTable(input, { ...spec, name: "mal/nombre" })).rejects.toThrow("sheetTitle")
  await expect(appendPivotTable(input, { ...spec, range: "B3:XFD1048576" })).rejects.toThrow("chartRange")
  const many = await createWorkbook([singleDraft("Tema\tUnidades\n" +
    Array.from({ length: PIVOT_LIMITS.groups + 1 }, (_, i) => "Grupo " + i + "\t1").join("\n"), source)])
  await expect(appendPivotTable(await many.arrayBuffer(), {
    ...spec, range: "A1:B" + (PIVOT_LIMITS.groups + 2), value: 1,
  })).rejects.toThrow("analysisSize")
})

it("does not lock ordinary edits when a producer left an empty pivotCaches container", async () => {
  const zip = await JSZip.loadAsync(await fixture())
  const path = "xl/workbook.xml"
  zip.file(path, (await text(zip, path)).replace("</workbook>", "<pivotCaches/></workbook>"))
  const doc = await openDocumentBytes("Vacio.xlsx", await pack(zip))
  const i = locate(doc, source, "D4")
  expect(doc.pivot).toBeUndefined()
  expect(doc.blocks[i].protectedText).toBeFalsy()
  const copy = await reopen(await doc.save(new Map([[i, "12.25"]])))
  expect(copy.blocks[i].text).toBe("12.25")
})

it.each([
  [part.records, 'v="10.25"', 'v="777"'],
  [part.cache, 'refreshOnLoad="1"', 'refreshOnLoad="0"'],
  [part.table, 'subtotal="sum"', 'subtotal="min"'],
  [part.table, 'cacheId="1"', 'cacheId="2"'],
  [part.link, "pivotTable1.xml", "other.xml"],
  [part.output, "<v>57.75</v>", "<v>0</v>"],
])("treats modified native parts as unsupported, without locking unrelated sheets: %s %s", async (path, pattern, bad) => {
  const zip = await JSZip.loadAsync(await (await appendPivotTable(await fixture(), spec)).arrayBuffer())
  const changed = (await text(zip, path)).replace(pattern, bad)
  expect(changed).toContain(bad)
  zip.file(path, changed)
  const input = await pack(zip)
  const doc = await openDocumentBytes("Externo.xlsx", input)
  expect(doc.pivot).toBeUndefined()
  expect(doc.workbookBytes).toBeUndefined()
  expect(doc.blocks[locate(doc, source, "D4")].protectedText).toBe(true)
  expect(doc.blocks[locate(doc, "Informe", "B4")].protectedText).toBe(true)
  const copy = await doc.save(new Map([[locate(doc, "Notas", "A1"), "Se conserva"]]))
  expect(await text(await JSZip.loadAsync(await copy.arrayBuffer()), path)).toBe(changed)
  await expect(appendWorksheet(input, singleDraft("Uno", "Extra"))).rejects.toThrow("protected")
})
