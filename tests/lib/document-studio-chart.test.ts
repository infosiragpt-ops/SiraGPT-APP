import { expect, it } from "vitest"
import JSZip from "jszip"
import { createXlsxBlob } from "@/lib/xlsx-client"
import { editOffice } from "@/lib/documents/office"
import { all, first, XL } from "@/lib/documents/xml-package"
import { chartData, suggestedRange } from "@/lib/documents/chart"
import { designReview, freshReview, revision } from "@/lib/documents/history"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import type { SheetChart } from "@/lib/documents/model"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const c = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const sheet = "D'Angelo & Sur"
const options: SheetChart = { sheet, kind: "column", title: "Evolución <2026> & Q1", range: "A1:C4" }
const userData = [["Mes", "Ventas", "Costes"], ["Ene", 120, 85], ["Feb", 170, 100], ["Mar", -20, 10]]
async function fixture() {
  const original = await buffer(await createXlsxBlob(userData, sheet, { filterHeader: true }))
  const document = await editOffice("xlsx", original)
  const current = indexSheets(document.blocks).get(sheet)!
  return { original, document, current }
}

async function read(zip: JSZip, path: string) {
  return new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
}

it("appends a native chart linked to escaped absolute references without changing the source sheet", async () => {
  const { original, document } = await fixture()
  const before = original.slice(0)
  const result = await buffer(await document.save(new Map(), { marks: new Map(), chart: options }))
  const input = await JSZip.loadAsync(before), output = await JSZip.loadAsync(result)
  for (const part of Object.keys(input.files).filter(p => p !== "docProps/app.xml" && !input.files[p].dir &&
    !["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "[Content_Types].xml"].includes(p))) {
    expect(await output.file(part)!.async("uint8array")).toEqual(await input.file(part)!.async("uint8array"))
  }
  const names = all(await read(output, "xl/workbook.xml"), XL, "sheet").map(s => s.getAttribute("name"))
  expect(names).toEqual([sheet, "Gráfico"])
  const chart = await read(output, "xl/charts/chart1.xml")
  expect(first(chart, c, "barDir")?.getAttribute("val")).toBe("col")
  expect(all(chart, c, "invertIfNegative").map(n => n.getAttribute("val"))).toEqual(["0", "0"])
  expect(all(chart, c, "f").map(n => n.textContent)).toEqual([
    "'D''Angelo & Sur'!$B$1", "'D''Angelo & Sur'!$A$2:$A$4", "'D''Angelo & Sur'!$B$2:$B$4",
    "'D''Angelo & Sur'!$C$1", "'D''Angelo & Sur'!$A$2:$A$4", "'D''Angelo & Sur'!$C$2:$C$4",
  ])
  expect(all(chart, c, "numCache").map(n => all(n, c, "v").map(v => v.textContent))).toEqual([["120", "170", "-20"], ["85", "100", "10"]])
  expect(first(chart, c, "title")?.textContent).toBe(options.title)
  expect(new Uint8Array(original)).toEqual(new Uint8Array(before))
  const opened = await editOffice("xlsx", result)
  expect(opened.blocks).toEqual(document.blocks)
})

it("previews the final overlay, supports undo and updates linked series when values change after selection", async () => {
  const { document, current } = await fixture()
  expect(suggestedRange(current)).toBe("A1:C4")
  const review = freshReview()
  const chart = { ...options, kind: "line", range: " a1:b4 " } as const
  const next = designReview(review, { ...review.design, chart })
  expect(revision(next, "undo").design.chart).toBeUndefined()
  expect(revision(revision(next, "undo"), "redo").design.chart).toEqual(chart)
  const changes = new Map([["A2", "Ene & feb"], ["B1", "Cobros"], ["B2", "-45.5"]]
    .map(([cell, value]) => [selectAddress(current, cell)!, value]))
  const model = chartData(document.blocks, changes, undefined, chart)
  expect(model.series).toHaveLength(1)
  expect(model.series[0].values).toEqual([-45.5, 170, -20])
  const result = await buffer(await document.save(changes, next.design))
  const target = await read(await JSZip.loadAsync(result), "xl/charts/chart1.xml")
  expect(all(target, c, "lineChart")).toHaveLength(1)
  expect(all(target, c, "invertIfNegative")).toHaveLength(0)
  expect(all(target, c, "v").map(v => v.textContent)).toEqual(["Cobros", "Ene & feb", "Feb", "Mar", "-45.5", "170", "-20"])
  const copy = await editOffice("xlsx", result)
  for (const [i, value] of changes) expect(copy.blocks[i].text).toBe(value)
})

it("preserves a previous chart and allocates a new sheet, relationships and drawing", async () => {
  const { document } = await fixture()
  const firstCopy = await buffer(await document.save(new Map(), { marks: new Map(), chart: options }))
  const saved = await editOffice("xlsx", firstCopy)
  const secondCopy = await buffer(await saved.save(new Map(), { marks: new Map(), chart: { ...options, kind: "line" } }))
  const one = await JSZip.loadAsync(firstCopy), two = await JSZip.loadAsync(secondCopy)
  for (const file of ["xl/charts/chart1.xml", "xl/worksheets/sheet2.xml", "xl/drawings/drawing1.xml"]) {
    expect(await one.file(file)!.async("string")).toEqual(await two.file(file)!.async("string"))
  }
  expect(all(await read(two, "xl/workbook.xml"), XL, "sheet").map(n => n.getAttribute("name")))
    .toEqual([sheet, "Gráfico", "Gráfico 2"])
  expect(await two.file("xl/charts/chart2.xml")!.async("string")).toContain("<c:lineChart>")
  expect(await two.file("xl/drawings/_rels/drawing2.xml.rels")!.async("string")).toContain("../charts/chart2.xml")
})

it("rejects unknown, reversed, overflowing, missing, protected and invalid ranges", async () => {
  const { document, current } = await fixture()
  const { blocks } = document
  const i = selectAddress(current, "B2")!
  const sample = (data = blocks, config = options) => chartData(data, new Map(), undefined, config)
  for (const range of ["A1:B1", "A1:B2", "A1:A3", "C1:B4", "A1:XFD1048576", "A1:D4", "[Other]A1:B4", "A1:B4,C1:D4", "A1:B4!"]) {
    expect(() => sample(blocks, { ...options, range })).toThrow("chartRange")
  }
  expect(() => sample(blocks, { ...options, sheet: "Absent" })).toThrow("chartRange")
  expect(() => sample([...blocks.slice(0, i), ...blocks.slice(i + 1)])).toThrow("chartRange")
  expect(() => sample(blocks.map((b, n) => n === i ? { ...b, protectedText: true } : b))).toThrow("chartValues")
  expect(() => sample(blocks.map((b, n) => n === i ? { ...b, kind: "formula", text: "=A1" } : b))).toThrow("chartValues")
  for (const title of [" ", "a\nb", "a".repeat(101)]) {
    expect(() => sample(blocks, { ...options, title })).toThrow("chartTitle")
  }
  expect(() => chartData(blocks, new Map(), new Set([i]), options)).toThrow("chartValues")
  for (const bad of ["", "=B3", "NaN", "1E999", "0.123456789123456789"]) {
    expect(() => chartData(blocks, new Map([[i, bad]]), undefined, options)).toThrow("chartValues")
  }
  const design = { marks: new Map(), chart: options }
  await expect(document.save(new Map([[selectAddress(current, "B1")!, " cOsTeS "]]), design)).rejects.toThrow("chartHeader")
  await expect(document.save(new Map([[i, "=C3"]]), { ...design, formulaCells: new Set([i]) })).rejects.toThrow("chartValues")
})

it("never plots a hidden row in a workbook even if its cached values would complete the range", async () => {
  const { original } = await fixture()
  const zip = await JSZip.loadAsync(original)
  const path = "xl/worksheets/sheet1.xml"
  zip.file(path, (await zip.file(path)!.async("string")).replace('<row r="3"', '<row hidden="1" r="3"'))
  const doc = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(doc.blocks.some(b => b.cell?.row === 3)).toBe(false)
  await expect(doc.save(new Map(), { marks: new Map(), chart: options })).rejects.toThrow("chartRange")
})

it("refreshes caches after reopening our exact linked charts and leaves unrelated drawings alone", async () => {
  const { document, current } = await fixture()
  const bars = await buffer(await document.save(new Map(), { marks: new Map(), chart: options }))
  const withLine = await buffer(await (await editOffice("xlsx", bars)).save(new Map(), {
    marks: new Map(), chart: { ...options, kind: "line", range: "A1:B4" },
  }))
  const zip = await JSZip.loadAsync(withLine)
  const path = "xl/charts/chart1.xml"
  const foreign = (await zip.file(path)!.async("string")).replace('val="185bd8"', 'val="ee3300"')
  zip.file("xl/charts/chart76.xml", foreign)
  const source = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
  const next = new Map([["A3", "Mar & abr"], ["B1", "Saldo"], ["B4", "-123"]]
    .map(([ref, text]) => [selectAddress(current, ref)!, text]))
  const result = await JSZip.loadAsync(await buffer(await source.save(next)))
  for (const file of [path, "xl/charts/chart2.xml"]) {
    const edited = await read(result, file)
    const ser = first(edited, c, "ser")!
    expect(all(ser, c, "v").map(v => v.textContent)).toEqual(["Saldo", "Ene", "Mar & abr", "Mar", "120", "170", "-123"])
  }
  expect(await result.file("xl/charts/chart76.xml")!.async("string")).toEqual(foreign)
  const i = selectAddress(current, "B2")!
  const formulas = await JSZip.loadAsync(await buffer(await source.save(new Map([[i, "=C3"]]),
    { marks: new Map(), formulaCells: new Set([i]) })))
  const changed = await read(formulas, path)
  expect(all(changed, c, "f")).toHaveLength(6)
  expect(all(changed, c, "numCache")).toHaveLength(0)
  expect(all(changed, c, "strCache")).toHaveLength(0)
})

it("excludes the covered value of a merged pair without blocking independent series", async () => {
  const { original } = await fixture()
  const zip = await JSZip.loadAsync(original)
  const path = "xl/worksheets/sheet1.xml"
  zip.file(path, (await zip.file(path)!.async("string"))
    .replace("<pageMargins ", '<mergeCells count="1"><mergeCell ref="B3:C3"/></mergeCells><pageMargins '))
  const doc = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(doc.blocks.some(b => b.cell?.row === 3 && b.cell.col === 3)).toBe(false)
  await expect(doc.save(new Map(), { marks: new Map(), chart: options })).rejects.toThrow("chartRange")
  await expect(doc.save(new Map(), { marks: new Map(), chart: { ...options, range: "A1:B4" } })).resolves.toBeInstanceOf(Blob)
})

it("omits zero-size columns and default-hidden rows and preserves explicit exceptions", async () => {
  const { original } = await fixture()
  const zip = await JSZip.loadAsync(original)
  const path = "xl/worksheets/sheet1.xml"
  const xml = await zip.file(path)!.async("string")
  zip.file(path, xml.replace(/<cols>.*?<\/cols>/, '<cols><col min="3" max="3" width="0.00"/></cols>')
    .replace("<sheetFormatPr ", '<sheetFormatPr zeroHeight="1" ')
    .replace(/<row r="([124])"/g, '<row r="$1" hidden="0"'))
  const doc = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
  expect(doc.blocks.map(item => item.text)).toEqual(["Mes", "Ventas", "Ene", "120", "Mar", "-20"])
  await expect(doc.save(new Map(), { marks: new Map(), chart: { ...options, range: "A1:B4" } })).rejects.toThrow("chartRange")
  const copy = await JSZip.loadAsync(await buffer(await doc.save(new Map([[3, "123"]]))))
  expect(await copy.file(path)!.async("string")).toContain("<v>170</v>")
})
