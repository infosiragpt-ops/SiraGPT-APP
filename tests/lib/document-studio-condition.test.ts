import { describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { editOffice } from "@/lib/documents/office"
import { editReview, freshReview, hasReviewChanges, revision } from "@/lib/documents/history"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { locateRange, planRange } from "@/lib/documents/sheet-range"
import { planFormula } from "@/lib/documents/formula-range"
import { all, first, snapshotElements, XL } from "@/lib/documents/xml-package"
import { conditionEffect, planCondition, type ConditionDraft } from "@/lib/documents/workbook-condition"

const sheetName = "D'Angelo & Sur"
const stylePath = "xl/styles.xml"
const path = "xl/worksheets/sheet1.xml"
const draft: ConditionDraft = { op: "greaterThan", color: "green", low: "50", high: "" }

async function sheetFile(prepare?: (sheet: ExcelJS.Worksheet, book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet(sheetName)
  sheet.addRow(["Zona", "Coste", "Precio", "Cantidad", "Ventas"])
  for (const [i, n] of [-50, 0, 50, 100, 150].entries()) sheet.addRow(["Sede " + i, n, n, n, n])
  sheet.getCell("C3").numFmt = "0.00"
  sheet.getCell("C3").font = { bold: true }
  prepare?.(sheet, book)
  return new Uint8Array(await book.xlsx.writeBuffer()).buffer
}

async function open(input: ArrayBuffer, name = sheetName) {
  const doc = await editOffice("xlsx", input)
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get(name)!
  const box = (a: string, b = a) => locateRange(sheet, doc.blocks, a, b)
  const index = (cell: string) => selectAddress(sheet, cell)!
  return { doc, sheet, sheets, box, index }
}

function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function xml(zip: JSZip, file: string) {
  return new DOMParser().parseFromString(await zip.file(file)!.async("string"), "application/xml")
}

describe("native Excel numeric formatting", () => {
  it("previews all boundaries, appends fills and a numeric scale, preserves every cell and reopens the actual rules", async () => {
    const original = await sheetFile((sheet, book) => {
      sheet.getCell("F2").value = { formula: "B2+C2", result: -100 }
      book.addWorksheet("Otro").getCell("B2").value = { formula: "'D''Angelo & Sur'!F2", result: -100 }
    })
    const snapshot = original.slice(0)
    const { doc, sheet, box } = await open(original)
    const a = planCondition(doc, sheet, freshReview(), box("B6", "B2"), draft)
    expect(a.changes.map(c => c.fill)).toEqual(["", "", "", "#A3E8C4", "#A3E8C4"])
    expect(hasReviewChanges(a.review)).toBe(true)
    const undo = revision(a.review, "undo")
    expect(hasReviewChanges(undo)).toBe(false)
    expect(revision(undo, "redo").design.conditions).toEqual([a.rule])
    const b = planCondition(doc, sheet, a.review, box("C2", "C6"), { ...draft, op: "lessThan", color: "coral" })
    expect(b.changes.map(c => c.fill)).toEqual(["#FFB7A7", "#FFB7A7", "", "", ""])
    const c = planCondition(doc, sheet, b.review, box("D2", "D6"), { op: "between", low: "0", high: "100", color: "gold" })
    expect(c.changes.map(cell => !!cell.fill)).toEqual([false, true, true, true, false])
    const d = planCondition(doc, sheet, c.review, box("E2", "E6"), { op: "colorScale", low: "-50", high: "150", color: "blue" })
    expect(d.changes.map(cell => cell.fill)).toEqual(["#FFFFFF", "#E6EFFF", "#CDDFFF", "#B4CFFF", "#9BBEFE"])
    expect(conditionEffect(d.rule, "-100").level).toBe(0)
    expect(conditionEffect(d.rule, "999").level).toBe(100)
    expect(d.review.value.size).toBe(0)

    const output = await bytes(await doc.save(d.review.value, d.review.design))
    const before = await JSZip.loadAsync(snapshot), after = await JSZip.loadAsync(output, { checkCRC32: true })
    const changed = []
    for (const part of Object.keys(before.files)) {
      if (!before.files[part].dir && await before.file(part)!.async("base64") !== await after.file(part)!.async("base64")) changed.push(part)
    }
    expect(changed.sort()).toEqual([stylePath, path])
    const worksheet = await xml(after, path)
    const groups = all(worksheet, XL, "conditionalFormatting")
    expect(groups.map(el => el.getAttribute("sqref"))).toEqual(["B2:B6", "C2:C6", "D2:D6", "E2:E6"])
    expect(all(worksheet, XL, "cfRule").map(n => n.getAttribute("priority"))).toEqual(["1", "2", "3", "4"])
    expect(all(worksheet, XL, "formula").map(n => n.textContent)).toEqual(["50", "50", "0", "100"])
    expect(all(worksheet, XL, "cfvo").map(n => n.getAttribute("val"))).toEqual(["-50", "150"])
    expect(first(worksheet, XL, "sheetData")!.isEqualNode(first(await xml(before, path), XL, "sheetData"))).toBe(true)
    const styles = await xml(after, stylePath)
    expect(first(styles, XL, "dxfs")!.getAttribute("count")).toBe("3")
    for (const name of ["cellXfs", "fonts", "fills"]) {
      expect(first(styles, XL, name)!.isEqualNode(first(await xml(before, stylePath), XL, name))).toBe(true)
    }
    const reopened = await open(output)
    expect(reopened.doc.conditions?.get(sheetName)?.existing).toEqual([a.rule, b.rule, c.rule, d.rule])
    expect(reopened.doc.blocks.map(block => block.text)).toEqual(doc.blocks.map(block => block.text))
    expect(original).toEqual(snapshot)
  })

  it("follows current and subsequent edits, prevents pending formula conversion, allows adding rows and keeps prior rules", async () => {
    const { doc, sheets, sheet, box, index } = await open(await sheetFile())
    const edited = editReview(freshReview(), doc.blocks, new Map([[index("B2"), "51.25"]]))
    const plan = planCondition(doc, sheet, edited, box("B2", "B6"), { ...draft, low: "50,5" })
    expect(plan.rule.low).toBe("50.5")
    expect(plan.changes[0]).toMatchObject({ text: "51.25", fill: "#A3E8C4" })
    expect(() => planFormula(doc.blocks, sheets, plan.review, index("B2"), "=C2+1", "B2")).toThrow("formulaRange")
    const state = editReview(plan.review, doc.blocks, new Map([[index("B2"), "45"]]))
    expect(conditionEffect(plan.rule, state.value.get(index("B2"))!).fill).toBe("")
    const output = await bytes(await doc.save(state.value, { ...state.design, sheetRows: [
      { sheet: sheetName, literal: false, values: ["Sede 5", "800", "9", "15", "200"] },
    ] }))
    const next = await open(output)
    expect(next.doc.sheetAreas?.get(sheetName)?.height).toBe(7)
    expect(next.doc.blocks[next.index("B2")].text).toBe("45")
    expect(next.doc.conditions?.get(sheetName)?.existing).toEqual([plan.rule])
    expect(() => planCondition(next.doc, next.sheet, freshReview(), next.box("B6", "B7"), draft)).toThrow("overlap")
    const added = planCondition(next.doc, next.sheet, freshReview(), next.box("B7"), draft)
    const final = await JSZip.loadAsync(await bytes(await next.doc.save(added.review.value, added.review.design)))
    expect(all(await xml(final, path), XL, "cfRule").map(r => r.getAttribute("dxfId"))).toEqual(["0", "0"])
    expect(first(await xml(final, stylePath), XL, "dxfs")!.children).toHaveLength(1)
  })

  it("rejects non-numeric, formula, hidden and colored cells, overlaps and forged designs before export", async () => {
    const input = await sheetFile(ws => {
      ws.getCell("D3").value = { formula: "B2", result: -50 }
      ws.getCell("C3").numFmt = "mm-dd-yy"
      ws.getCell("D5").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF000000" } }
      ws.getRow(4).hidden = true
    })
    const untouched = input.slice(0)
    const { doc, sheet, box } = await open(input)
    const plan = (start: string, end?: string, value = draft) => planCondition(doc, sheet, freshReview(), box(start, end), value)
    const a = plan("B2", "B3")
    for (const cell of ["A2", "D3", "C3", "D5"]) expect(() => plan(cell)).toThrow("cell")
    expect(() => plan("B2", "B6")).toThrow("cell")
    expect(() => planCondition(doc, sheet, a.review, box("B3"), draft)).toThrow("overlap")
    for (const changes of [
      { op: "between" as const, low: "8", high: "8" },
      { op: "colorScale" as const, low: "9", high: "4" },
      { low: "1000000000000000" }, { low: "=5" }, { low: "3+1" },
    ]) expect(() => plan("B2", "B3", { ...draft, ...changes })).toThrow("bounds")
    for (const invalid of [
      { left: 1 }, { bottom: 1002 }, { color: "navy" }, { color: ["blue"] }, { sheet: "missing" },
      { low: "1+1" }, { left: 4, right: 4 },
    ]) {
      const forged = { ...a.rule, ...invalid } as typeof a.rule
      await expect(doc.save(new Map(), { ...a.review.design, conditions: [forged] })).rejects.toMatchObject({ code: "protected" })
    }
    await expect(doc.save(new Map(), { ...a.review.design, conditions: [a.rule, a.rule] })).rejects.toMatchObject({ code: "protected" })
    expect(input).toEqual(untouched)
  })

  it("keeps unfamiliar rules and differential styles on another sheet intact and keeps their range protected", async () => {
    const source = await sheetFile((ws, book) => {
      ws.addConditionalFormatting({ ref: "B2:B6", rules: [
        { type: "expression", formulae: ["B2>0"], priority: 1, style: { font: { bold: true } } },
      ] })
      book.addWorksheet("Otro").getCell("A1").value = 3
    })
    const firstSheet = await open(source)
    expect(firstSheet.doc.conditions?.has(sheetName)).toBe(false)
    expect(firstSheet.doc.sheetAreas?.has(sheetName)).toBe(false)
    expect(() => planCondition(firstSheet.doc, firstSheet.sheet, freshReview(), firstSheet.box("D2"), draft)).toThrow("blocked")
    const { doc, sheet, box } = await open(source, "Otro")
    const { review } = planCondition(doc, sheet, freshReview(), box("A1"), draft)
    const before = await JSZip.loadAsync(source), after = await JSZip.loadAsync(await bytes(await doc.save(review.value, review.design)))
    expect(await after.file(path)!.async("base64")).toBe(await before.file(path)!.async("base64"))
    expect(first(await xml(after, stylePath), XL, "dxf")!.isEqualNode(first(await xml(before, stylePath), XL, "dxf"))).toBe(true)
    expect(first(await xml(after, stylePath), XL, "dxfs")!.children).toHaveLength(2)
  })

  it("keeps linked chart data and positioning byte-identical and skips the styles part for scales", async () => {
    const { doc } = await open(await sheetFile())
    const chart = { sheet: sheetName, kind: "column", title: "Costes", range: "A1:C6" } as const
    const input = await bytes(await doc.save(new Map(), { marks: new Map(), chart }))
    const source = await open(input)
    const { review } = planCondition(source.doc, source.sheet, freshReview(), source.box("B2", "C6"),
      { op: "colorScale", low: "-50", high: "150", color: "blue" })
    const saved = await bytes(await source.doc.save(review.value, review.design))
    const before = await JSZip.loadAsync(input), after = await JSZip.loadAsync(saved, { checkCRC32: true })
    for (const part of ["xl/workbook.xml", "xl/charts/chart1.xml", "xl/drawings/drawing1.xml", "xl/worksheets/sheet2.xml", stylePath]) {
      expect(await after.file(part)!.async("base64")).toBe(await before.file(part)!.async("base64"))
    }
    const sheet = await xml(after, path)
    const names = Array.from(sheet.documentElement.children).map(el => el.localName)
    expect(names.indexOf("conditionalFormatting")).toBeGreaterThan(names.indexOf("sheetData"))
    expect(names.indexOf("pageMargins")).toBeGreaterThan(names.indexOf("conditionalFormatting"))
    expect((await open(saved)).doc.conditions?.get(sheetName)?.existing).toEqual(review.design.conditions)
  })

  it("allows sorting a verified constant comparison after reopen and keeps the rule fixed on the range", async () => {
    const base = await open(await sheetFile(ws => { ws.getCell("C3").style = {} }))
    const plan = planCondition(base.doc, base.sheet, freshReview(), base.box("B2", "B6"), draft)
    const { doc, sheets } = await open(await bytes(await base.doc.save(plan.review.value, plan.review.design)))
    const { review } = planRange(doc, sheets, freshReview(), sheetName, "A1", "E6", {
      mode: "sort", primary: 2, direction: "desc", secondary: 1, tieDirection: "desc", header: true, locale: "es",
    })
    const final = await open(await bytes(await doc.save(review.value, review.design)))
    expect(final.doc.conditions?.get(sheetName)?.existing).toEqual([plan.rule])
    expect(final.doc.blocks[final.index("A2")].text).toBe("Sede 4")
    expect(final.doc.blocks[final.index("B2")].text).toBe("150")
    expect(final.doc.blocks[final.index("B6")].text).toBe("-50")
  })

  it("keeps tables, hidden columns, merged cells and private tabs outside the tool", async () => {
    const inputs = [
      sheetFile(ws => { ws.mergeCells("B2:C2") }),
      sheetFile(ws => { ws.getColumn(4).hidden = true }),
      sheetFile((ws, book) => {
        const table = book.addWorksheet("Tabla")
        table.addTable({ name: "Ventas", ref: "A1", columns: [{ name: "Total" }], rows: [[3], [4]] })
      }),
    ]
    for (const input of inputs) {
      const { doc, sheet, box } = await open(await input)
      expect(() => planCondition(doc, sheet, freshReview(), box("B5"), draft)).toThrow("blocked")
    }
    const { doc } = await open(await sheetFile((ws, book) => {
      book.addWorksheet("Privada", { state: "veryHidden" }).getCell("B2").value = 4
    }))
    expect(doc.conditions?.has(sheetName)).toBe(true)
    expect(doc.conditions?.has("Privada")).toBe(false)
  })

  it("never resolves a dangling style reference on a hidden sheet by appending a fill", async () => {
    const input = await sheetFile((_ws, book) => {
      const hidden = book.addWorksheet("Interna", { state: "hidden" })
      hidden.getCell("B2").value = 7
      hidden.addConditionalFormatting({ ref: "B2", rules: [
        { type: "expression", formulae: ["B2>0"], priority: 1, style: { font: { bold: true } } },
      ] })
    })
    const { doc: valid, sheet: original, box: pick } = await open(input)
    const { rule } = planCondition(valid, original, freshReview(), pick("C2"), draft)
    const data = await JSZip.loadAsync(input)
    const location = "xl/worksheets/sheet2.xml"
    const text = await data.file(location)!.async("string")
    expect(text).toContain('dxfId="0"')
    data.file(location, text.replace('dxfId="0"', 'dxfId="1"'))
    const broken = await data.generateAsync({ type: "arraybuffer" })
    const { doc, sheet, box } = await open(broken)
    expect(doc.conditions?.size).toBe(0)
    expect(() => planCondition(doc, sheet, freshReview(), box("C2"), draft)).toThrow("blocked")
    await expect(doc.save(new Map(), { marks: new Map(), conditions: [rule] })).rejects.toMatchObject({ code: "protected" })
  })

  it("takes independent XML snapshots in DOM order before worksheet rows change", () => {
    const doc = new DOMParser().parseFromString(
      '<sheetData xmlns="' + XL + '"><row r="1"/><!-- gap --><row r="2"/><row r="3"/></sheetData>', "application/xml")
    const root = doc.documentElement
    const original = Array.from(root.children)
    const rows = snapshotElements(root.children)
    const matches = all(doc, XL, "row")
    root.prepend(original[2])
    original[1].remove()
    for (const snapshot of [rows, matches]) {
      expect(snapshot).toHaveLength(3)
      for (const [i, node] of original.entries()) expect(snapshot[i]).toBe(node)
    }
    expect(all(doc, XL, "row").map(node => node.getAttribute("r"))).toEqual(["3", "1"])
  })

  it("accepts the last permitted cell and rule and rejects the first exceeding either limit", async () => {
    const { doc, sheet, box } = await open(await sheetFile(ws => {
      for (let i = 7; i <= 1002; i++) ws.getCell("B" + i).value = i
    }))
    const firstRule = planCondition(doc, sheet, freshReview(), box("B2", "B1001"), draft)
    expect(firstRule.changes).toHaveLength(1000)
    expect(() => planCondition(doc, sheet, freshReview(), box("B2", "B1002"), draft)).toThrow("limit")
    let state = firstRule.review
    for (const cell of ["B1002", "C2", "C3", "C4", "C5", "C6", "D2"]) {
      state = planCondition(doc, sheet, state, box(cell), draft).review
    }
    expect(state.design.conditions).toHaveLength(8)
    expect(() => planCondition(doc, sheet, state, box("D3"), draft)).toThrow("limit")
    const saved = await open(await bytes(await doc.save(state.value, state.design)))
    expect(saved.doc.conditions?.get(sheetName)?.existing).toHaveLength(8)
    expect(() => planCondition(saved.doc, saved.sheet, freshReview(), saved.box("D3"), draft)).toThrow("limit")
  })
})
