import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import ExcelJS from "exceljs"
import { numberSheetName as name, numbersFixture } from "../fixtures/worksheet-numbers"
import { editOffice } from "@/lib/documents/office"
import { editReview, freshReview, hasReviewChanges, resetBlock, revision } from "@/lib/documents/history"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { locateRange } from "@/lib/documents/sheet-range"
import {
  displayNumber, numberInfo, numericKind, planNumbers, snapshotNumbers, type NumberChoice,
} from "@/lib/documents/workbook-numbers"
import { planCondition } from "@/lib/documents/workbook-condition"
import { planFormula } from "@/lib/documents/formula-range"
import { all, XL } from "@/lib/documents/xml-package"

const ws = "xl/worksheets/sheet1.xml", styles = "xl/styles.xml"
const xml = async (zip: JSZip, part: string) =>
  new DOMParser().parseFromString(await zip.file(part)!.async("string"), "application/xml")
const cell = (doc: XMLDocument, ref: string) => all(doc, XL, "c").find(el => el.getAttribute("r") === ref)!
function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
async function open(input: ArrayBuffer) {
  const doc = await editOffice("xlsx", input)
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get(name)!
  const box = (start: string, last = start) => locateRange(sheet, doc.blocks, start, last)
  const index = (id: string) => selectAddress(sheet, id)!
  const info = doc.numberSheets?.get(name)
  const preview = (id: string) => numberInfo(info, id, doc.blocks[index(id)].text)
  return { doc, sheets, sheet, index, box, preview, info }
}

describe("numeric displays without changing stored data", () => {
  it.each([
    ["1", false, "1900-01-01"], ["59", false, "1900-02-28"], ["61", false, "1900-03-01"],
    ["45658", false, "2025-01-01"], ["2958465", false, "9999-12-31"],
    ["0", true, "1904-01-01"], ["59", true, "1904-02-29"], ["60", true, "1904-03-01"],
    ["44196", true, "2025-01-01"], ["2957003", true, "9999-12-31"],
  ] as const)("previews day %s under the 1904 system set to %s", (day, system, expected) => {
    for (const code of ["yyyy-mm-dd", "dd/mm/yyyy", "mm-dd-yyyy", "m/d/yy"]) {
      expect(displayNumber(day, code, system)).toBe(expected)
    }
  })

  it("does not invent a day for time-only, negative, ambiguous or fictitious dates", () => {
    for (const day of ["60", "60.00", "0", "-1", "0.5", "120.00001", "2958466", "99999999999999", "1e1"]) {
      expect(displayNumber(day, "yyyy-mm-dd", false)).toBeUndefined()
    }
    expect(displayNumber("2957004", "yyyy-mm-dd", true)).toBeUndefined()
    for (const code of ["mm", "yyyy", "00/00", "m/d", "[h]:mm", "yyyy-mm-dd hh:mm", "dd-mm-yy",
      "0%;[Red]-0%", "0.0%;", "0.00%%", ";;;","[>100]0", "[$USD-409]#,##0.00", "0.00E+00"]) {
      expect(numericKind(code)).toBe("unknown")
      expect(displayNumber("42", code, false)).toBeUndefined()
    }
  })

  it("rounds decimal digits directly and distinguishes the currency label from the value", () => {
    expect(displayNumber("0.15125", "0.00%", false)).toBe("15.13%")
    expect(displayNumber("-0.12555", "0.0%", false)).toBe("-12.6%")
    expect(displayNumber("0.15", "0%", false)).toBe("15%")
    expect(displayNumber("15", "0.00%", false)).toBe("1500.00%")
    expect(displayNumber("0.000000000001", "0.00%", false)).toBe("0.00%")
    expect(displayNumber("100000000000005", "0.00%", false)).toBe("10000000000000500.00%")
    expect(displayNumber("1.005", '"US$" #,##0.00', false)).toBe("US$ 1.01")
    expect(displayNumber("999.999", '"S/" #,##0.00', false)).toBe("S/ 1,000.00")
    expect(displayNumber("-1234.50", '"PEN" #,##0.00', false)).toBe("-PEN 1,234.50")
    expect(displayNumber("-2.5", "#,##0", false)).toBe("-3")
  })

  it("reopens all changed styles and preserves raw constants, formulas, caches, panes and untouched sheets", async () => {
    const input = await numbersFixture(), snapshot = input.slice(0)
    const { doc, sheet, index, box, preview } = await open(input)
    expect(preview("B4")?.text).toBe("1900-03-01")
    expect(preview("C4")?.text).toBe("-12.6%")
    expect(preview("E2")).toBeUndefined()
    const first = planNumbers(doc, sheet, freshReview(), box("C3", "C2"), "percent")
    expect(first.changes.map(c => [c.address, c.raw, c.after])).toEqual([["C2", "0.15", "15.00%"], ["C3", "0.245", "24.50%"]])
    expect(first.review.value.size).toBe(0)
    const changed = editReview(first.review, doc.blocks, new Map([[index("C2"), "0.70"]]))
    const reset = resetBlock(changed, index("C2"))
    expect(reset.value.size).toBe(0)
    expect([...reset.design.numberFormats!.keys()]).toEqual([index("C3")])
    expect(revision(reset, "undo").design).toEqual(changed.design)
    expect(revision(reset, "undo").value).toEqual(changed.value)
    expect(hasReviewChanges(resetBlock(reset, index("C3")))).toBe(false)
    expect(hasReviewChanges(revision(first.review, "undo"))).toBe(false)
    expect(hasReviewChanges(revision(revision(first.review, "undo"), "redo"))).toBe(true)
    expect(hasReviewChanges(planNumbers(doc, sheet, first.review, box("C2", "C3"), "general").review)).toBe(false)
    expect(() => planNumbers(doc, sheet, first.review, box("C2", "C3"), "percent")).toThrow("same")
    const second = planNumbers(doc, sheet, first.review, box("D2", "D3"), "pen")
    const final = planNumbers(doc, sheet, second.review, box("B2"), "date").review
    const output = await bytes(await doc.save(final.value, final.design))
    const before = await JSZip.loadAsync(input), after = await JSZip.loadAsync(output, { checkCRC32: true })
    for (const file of Object.keys(before.files)) {
      if (before.files[file].dir || [ws, styles].includes(file)) continue
      expect(await after.file(file)!.async("base64")).toBe(await before.file(file)!.async("base64"))
    }
    const source = await xml(before, ws), copy = await xml(after, ws)
    for (const id of ["B2", "C2", "C3", "D2", "D3"]) {
      const prior = cell(source, id), current = cell(copy, id)
      expect(prior.getAttribute("s")).not.toBe(current.getAttribute("s"))
      prior.removeAttribute("s")
      current.removeAttribute("s")
    }
    expect(source.isEqualNode(copy)).toBe(true)
    const [originalXfs] = all(await xml(before, styles), XL, "cellXfs")
    const [resultXfs] = all(await xml(after, styles), XL, "cellXfs")
    expect(resultXfs.children.length).toBe(originalXfs.children.length + 3)
    Array.from(originalXfs.children).forEach((style, i) => expect(style.isEqualNode(resultXfs.children[i])).toBe(true))
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(output)
    const tab = book.getWorksheet(name)!
    expect(tab.autoFilter).toBe("A1:E4")
    expect(tab.views[0]).toMatchObject({ state: "frozen", ySplit: 1 })
    expect(tab.getCell("E2").value).toEqual({ formula: "C2*D2", result: 185.175 })
    expect(tab.getCell("C2").numFmt).toBe("0.00%")
    expect(tab.getCell("D2").numFmt).toBe('"S/" #,##0.00')
    expect(tab.getCell("D3").value).toBe(1.005)
    expect(tab.getCell("D4").numFmt ?? "General").toBe("General")
    for (const part of ["fill", "font", "border", "alignment"] as const) {
      expect(tab.getCell("D2")[part]).toEqual(tab.getCell("D4")[part])
      expect(tab.getCell("D2")[part]).toEqual(book.getWorksheet("Control")!.getCell("A2")[part])
    }
    const reopened = await open(output)
    expect(reopened.preview("B2")?.text).toBe("2025-01-01")
    expect(reopened.preview("C2")?.text).toBe("15.00%")
    expect(reopened.preview("D3")?.text).toBe("S/ 1.01")
    expect(reopened.doc.blocks[index("D3")].text).toBe("1.005")
    expect(new Uint8Array(input)).toEqual(new Uint8Array(snapshot))
  })

  it("distinguishes day 60 of the two calendar systems on import, preview and export", async () => {
    const a = await open(await numbersFixture())
    expect(() => planNumbers(a.doc, a.sheet, freshReview(), a.box("B2", "B3"), "date")).toThrow("dateInvalid")
    const b = await open(await numbersFixture(true))
    const pending = planNumbers(b.doc, b.sheet, freshReview(), b.box("B3"), "date")
    expect(pending.changes[0].after).toBe("1904-03-01")
    const result = await open(await bytes(await b.doc.save(pending.review.value, pending.review.design)))
    expect(result.preview("B3")).toMatchObject({ text: "1904-03-01", date1904: true })
    const changed = editReview(pending.review, b.doc.blocks, new Map([[b.index("B3"), "60.75"]]))
    await expect(b.doc.save(changed.value, changed.design)).rejects.toThrow("protected")
  })

  it("refuses formulas, text, large batches, stale choices and overlap with pending or existing color rules", async () => {
    const { doc, sheet, sheets, box, index } = await open(await numbersFixture())
    const base = freshReview()
    for (const id of ["A2", "C1", "E2"]) {
      expect(() => planNumbers(doc, sheet, base, box(id), "percent")).toThrow("cell")
      await expect(doc.save(base.value, { ...base.design, numberFormats: new Map([[index(id), "percent"]]) })).rejects.toThrow("protected")
    }
    const change = planNumbers(doc, sheet, base, box("C2"), "percent").review
    const rule = { op: "greaterThan" as const, low: "0", high: "", color: "blue" as const }
    expect(() => planCondition(doc, sheet, change, box("C2"), rule)).toThrow("blocked")
    expect(() => planFormula(doc.blocks, sheets, change, index("C2"), "=C3*2", "C2")).toThrow("formulaRange")
    const converted = planFormula(doc.blocks, sheets, base, index("C2"), "=C3*2", "C2").review
    expect(() => planNumbers(doc, sheet, converted, box("C2"), "decimal")).toThrow("cell")
    const color = planCondition(doc, sheet, base, box("C2"), rule).review
    expect(() => planNumbers(doc, sheet, color, box("C2"), "decimal")).toThrow("conflict")
    const ok = planNumbers(doc, sheet, color, box("C3"), "decimal").review
    const reopened = await open(await bytes(await doc.save(ok.value, ok.design)))
    expect(reopened.doc.conditions?.get(name)?.existing).toHaveLength(1)
    expect(() => planNumbers(reopened.doc, reopened.sheet, base, reopened.box("C2"), "percent")).toThrow("conflict")
    for (const state of [color, converted]) {
      await expect(doc.save(state.value, { ...state.design, numberFormats: change.design.numberFormats })).rejects.toThrow("protected")
    }
    for (const choice of ["bogus", "__proto__", "0.0000", "constructor"]) {
      const numberFormats = new Map([[index("C2"), choice as NumberChoice]])
      await expect(doc.save(base.value, { ...base.design, numberFormats })).rejects.toThrow("protected")
    }
    expect(() => snapshotNumbers("xlsx", new Map(Array.from({ length: 1001 }, (_, i) => [i, "usd"])))).toThrow("protected")
    const numberFormats = new Map<number, NumberChoice>([[index("C2"), "usd"]])
    const saving = doc.save(base.value, { ...base.design, numberFormats })
    numberFormats.set(index("E2"), "date")
    numberFormats.clear()
    const saved = await open(await bytes(await saving))
    expect(saved.preview("C2")?.text).toBe("US$ 0.15")
  })

  it.each(["hiddenFormat", "clock", "parent", "applyFalse", "badCount", "foreign", "dangling", "ambiguousDate", "unknown"])
  ("preserves %s and revalidates even if the UI projection was replaced", async issue => {
    const input = await numbersFixture(false, tab => { tab.getCell("D2").numFmt = issue === "clock" ? "hh:mm" : ";;;" })
    const pkg = await JSZip.loadAsync(input)
    const target = ["dangling"].includes(issue) ? "xl/worksheets/sheet2.xml" :
      issue === "ambiguousDate" ? "xl/workbook.xml" : styles
    const tree = await xml(pkg, target)
    const xfs = all(tree, XL, "cellXfs")[0]
    const xf = xfs?.children[0]
    if (issue === "parent") xf.setAttribute("xfId", "1")
    if (issue === "applyFalse") xf.setAttribute("applyNumberFormat", "0")
    if (issue === "badCount") xfs.setAttribute("count", "999")
    if (issue === "foreign") all(tree, XL, "extLst")[0].append(tree.createElementNS(XL, "ext"))
    if (issue === "dangling") cell(tree, "A2").setAttribute("s", "88")
    if (issue === "ambiguousDate") all(tree, XL, "workbookPr")[0].setAttribute("date1904", "2")
    if (issue === "unknown") xf.setAttribute("numFmtId", "987")
    pkg.file(target, new XMLSerializer().serializeToString(tree))
    const file = await pkg.generateAsync({ type: "arraybuffer" }), original = file.slice(0)
    const { doc, sheet, info, box, index } = await open(file)
    const id = ["hiddenFormat", "clock"].includes(issue) ? "D2" : "C2"
    expect(() => planNumbers(doc, sheet, freshReview(), box(id), "pen")).toThrow(/unknown|blocked/)
    ;(info?.cells as Map<string, string>)?.set(id, "General")
    await expect(doc.save(new Map(), { marks: new Map(), numberFormats: new Map([[index(id), "pen"]]) })).rejects.toThrow("protected")
    expect(file).toEqual(original)
  })

  it("reads explicit date separators and currency labels emitted by LibreOffice", async () => {
    const model = await open(await numbersFixture(false, tab => {
      tab.getCell("B2").numFmt = "yyyy\\-mm\\-dd"
      tab.getCell("C2").numFmt = '"S/ "#,##0.00'
      tab.getCell("C3").numFmt = '"US$ "#,##0.00'
    }))
    expect(model.preview("B2")?.text).toBe("2025-01-01")
    expect(model.preview("C2")?.text).toBe("S/ 0.15")
    expect(model.preview("C3")?.text).toBe("US$ 0.25")
  })

  it("refuses invalid direct date inputs without forcing an untouched unusual date to change", async () => {
    const original = await numbersFixture(false, sheet => { sheet.getCell("B3").numFmt = "yyyy-mm-dd" })
    const { doc, preview, index } = await open(original)
    expect(preview("B3")).toMatchObject({ kind: "date", text: undefined })
    for (const invalid of ["60", "-1", "60.25", "2958466", "0"]) {
      await expect(doc.save(new Map([[index("B4"), invalid]]))).rejects.toThrow("invalidValue")
    }
    const output = await bytes(await doc.save(new Map([[index("C3"), "0.50"]])))
    const saved = await open(output)
    expect(saved.doc.blocks[saved.index("B3")].text).toBe("60")
    expect(saved.preview("B4")?.text).toBe("1900-03-01")
    const mac = await open(await numbersFixture(true))
    const changed = await open(await bytes(await mac.doc.save(new Map([[mac.index("B4"), "60"]]))))
    expect(changed.preview("B4")?.text).toBe("1904-03-01")
  })

  it("never adds formats to locked and hidden originals or when styling is inherited", async () => {
    const input = await numbersFixture(false, (sheet, book) => {
      sheet.getColumn("C").numFmt = "0.0%"
      const hidden = book.addWorksheet("Other")
      hidden.addRows([["Name", "Value"], ["Other", 15]])
      hidden.state = "hidden"
    })
    const model = await open(input)
    expect(model.doc.numberSheets?.has("Other")).toBe(false)
    expect(() => planNumbers(model.doc, model.sheet, freshReview(), model.box("C2"), "percent")).toThrow("blocked")
    const zip = await JSZip.loadAsync(input)
    const part = await xml(zip, ws)
    part.documentElement.append(part.createElementNS(XL, "sheetProtection"))
    zip.file(ws, new XMLSerializer().serializeToString(part))
    const locked = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(locked.numberSheets?.has(name)).toBe(false)
  })
})
