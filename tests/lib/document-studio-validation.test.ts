import { describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import { nativeChartWorkbook } from "../fixtures/linked-excel-chart"
import { editOffice } from "@/lib/documents/office"
import { editReview, freshReview, hasReviewChanges, revision } from "@/lib/documents/history"
import { indexSheets, pasteSheet, selectAddress } from "@/lib/documents/sheet"
import { locateRange, planRange } from "@/lib/documents/sheet-range"
import { replaceMatches, replaceOccurrence } from "@/lib/documents/replacements"
import { all, first, XL } from "@/lib/documents/xml-package"
import { planCondition } from "@/lib/documents/workbook-condition"
import { listDocument, listFormula, planList } from "@/lib/documents/workbook-list"

const name = "Valle Sur"
const path = "xl/worksheets/sheet1.xml"
const labels = ["Pendiente", "En revisión", "Hecho", "I+D & QA"]
const text = labels.join("\n")

async function fixture(prepare?: (ws: ExcelJS.Worksheet, book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet(name)
  sheet.addRow(["Etapa", "Zona", "Neto"])
  labels.forEach((v, i) => sheet.addRow([v, "Sur", 10 * (i + 1)]))
  sheet.getCell("A2").font = { bold: true }
  prepare?.(sheet, book)
  return new Uint8Array(await book.xlsx.writeBuffer()).buffer
}

async function open(source: ArrayBuffer) {
  const doc = await editOffice("xlsx", source)
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get(name)!
  const box = (start = "A2", end = "A5") => locateRange(sheet, doc.blocks, start, end)
  const index = (at: string) => selectAddress(sheet, at)!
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

async function xml(zip: JSZip) {
  return new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
}

describe("native Excel drop-down lists", () => {
  it("adds only the list to an existing validation group and keeps previous rules, formulas, caches and cell styles", async () => {
    const input = await fixture((ws, book) => {
      ws.getCell("C2").dataValidation = { type: "whole", operator: "greaterThanOrEqual", formulae: [0] }
      ws.getCell("D2").value = { formula: "C2*2", result: 20 }
      book.addWorksheet("Otra").getCell("A1").value = { formula: "'Valle Sur'!C2", result: 10 }
    })
    const original = input.slice(0)
    const { doc, sheet, box } = await open(input)
    const condition = planCondition(doc, sheet, freshReview(), box("C2", "C5"),
      { op: "greaterThan", color: "blue", low: "15", high: "" })
    const withColor = await bytes(await doc.save(condition.review.value, condition.review.design))
    const before = await open(withColor)
    const { review } = planList(before.doc, before.sheet, freshReview(), before.box("A5", "A2"), text + "\n")
    expect(hasReviewChanges(review)).toBe(true)
    const undo = revision(review, "undo")
    expect(hasReviewChanges(undo)).toBe(false)
    expect(revision(undo, "redo").design.lists).toEqual(review.design.lists)
    const saved = await bytes(await before.doc.save(review.value, review.design))
    const old = await JSZip.loadAsync(withColor), next = await JSZip.loadAsync(saved, { checkCRC32: true })
    for (const key of Object.keys(old.files)) {
      if (key !== path && !old.files[key].dir) expect(await next.file(key)!.async("base64")).toBe(await old.file(key)!.async("base64"))
    }
    const source = await xml(old), result = await xml(next)
    const rules = all(result, XL, "dataValidation")
    expect(rules).toHaveLength(2)
    expect(rules[0].isEqualNode(first(source, XL, "dataValidation"))).toBe(true)
    expect(rules[1].getAttribute("sqref")).toBe("A2:A5")
    expect(rules[1].getAttribute("errorStyle")).toBe("stop")
    expect(rules[1].getAttribute("showErrorMessage")).toBe("1")
    expect(rules[1].getAttribute("showDropDown")).toBe("0")
    expect(rules[1].getAttribute("allowBlank")).toBe("0")
    expect(first(rules[1], XL, "formula1")!.textContent).toBe('"Pendiente,En revisión,Hecho,I+D & QA"')
    for (const tag of ["sheetData", "conditionalFormatting"]) {
      expect(first(source, XL, tag)!.isEqualNode(first(result, XL, tag))).toBe(true)
    }
    const copy = await open(saved)
    expect(copy.doc.conditions?.get(name)?.existing).toEqual([condition.rule])
    expect(copy.doc.blocks[copy.index("A2")].choice?.labels).toEqual(labels)
    expect(copy.doc.blocks[copy.index("C2")].inputRule?.min).toBe(0)
    expect(input).toEqual(original)
  })

  it("rejects unlisted edits in the editor, paste, range, search and final save, before and after reopening", async () => {
    const source = await open(await fixture())
    const { review } = planList(source.doc, source.sheet, freshReview(), source.box(), text)
    const staged = listDocument(source.doc, review.design.lists)
    const output = await bytes(await source.doc.save(review.value, review.design))
    const reopened = await open(output)
    const i = source.index("A2")
    for (const [doc, state] of [[staged, review], [reopened.doc, freshReview()]] as const) {
      const sheets = indexSheets(doc.blocks), sheet = sheets.get(name)!
      const invalid = new Map([[i, "Ajeno"]])
      expect(() => editReview(state, doc.blocks, invalid)).toThrow("invalidValue")
      expect(() => pasteSheet(doc, sheet, i, state, "Hecho\nAjeno")).toThrow("invalidValue")
      expect(() => planRange(doc, sheets, state, name, "A2", "A5", { mode: "fill", value: "Ajeno" })).toThrow("rangeRule")
      expect(() => replaceOccurrence(doc.blocks[i], i, "Pendiente", 0, "Pendiente", "Ajeno")).toThrow("protected")
      expect(replaceMatches(doc.blocks, state.value, "Pendiente", "Ajeno").size).toBe(0)
      await expect(doc.save(invalid, state.design)).rejects.toThrow()
      await expect(doc.save(new Map([[i, ""]]), state.design)).rejects.toThrow()
      expect(state.value.size).toBe(0)
      const valid = pasteSheet(doc, sheet, i, state, "Hecho\nPendiente")!.review
      const copy = await open(await bytes(await doc.save(valid.value, valid.design)))
      expect(copy.doc.blocks[i].text).toBe("Hecho")
      expect(copy.doc.blocks[copy.index("A3")].text).toBe("Pendiente")
      expect(copy.doc.blocks[i].choice?.labels).toEqual(labels)
      expect(() => planList(copy.doc, copy.sheet, freshReview(), copy.box(), text)).toThrow("overlap")
    }
  })

  it("blocks uncovered values, schema conflicts, formulas, hidden rows, number cells and overlapping or oversized lists", async () => {
    const { doc, sheet, box, index } = await open(await fixture())
    const plan = (s: string, start?: string, end?: string) => planList(doc, sheet, freshReview(), box(start, end), s)
    expect(() => plan("Pendiente\nHecho")).toThrow("value")
    expect(() => plan(text, "C2", "C5")).toThrow("cell")
    expect(() => plan(text, "A2", "B2")).toThrow("column")
    const changed = editReview(freshReview(), doc.blocks, new Map([[index("A2"), "Ajeno"]]))
    expect(() => planList(doc, sheet, changed, box(), text)).toThrow("value")
    expect(() => planList(doc, sheet, changed, box(), "Ajeno\n" + labels.slice(1).join("\n"))).toThrow("value")
    for (const extra of ["=1+1", "=Hoja!A1", 'a"b', "a,b", "A;B", "A\tB", "123", "hecho", "abc_x000D_", "A".repeat(61)]) {
      expect(() => plan(text + "\n" + extra)).toThrow("labels")
    }
    expect(() => listFormula(Array.from({ length: 21 }, (_, i) => "Item" + i))).toThrow("labels")
    expect(() => listFormula(Array.from({ length: 10 }, (_, i) => "Item".repeat(7) + i))).toThrow("labels")
    const valid = plan(text)
    for (const changes of [
      { end: 2000 }, { start: 0 }, { col: 3 }, { sheet: "Otra" }, { allowBlank: true }, { labels: ["=1", "Hecho"] },
    ]) {
      await expect(doc.save(new Map(), { ...valid.review.design, lists: [{ ...valid.list, ...changes }] })).rejects.toThrow("protected")
    }
    await expect(doc.save(new Map(), { ...valid.review.design, lists: [valid.list, valid.list] })).rejects.toThrow("protected")
    for (const source of [
      await fixture(ws => { ws.getRow(3).hidden = true }),
      await fixture(ws => { ws.getCell("A3").value = { formula: "C2", result: 10 } }),
      await fixture(ws => { ws.getCell("A3").value = { richText: [{ text: "En " }, { text: "revisión", font: { bold: true } }] } }),
    ]) {
      const other = await open(source)
      expect(() => planList(other.doc, other.sheet, freshReview(), other.box(), text)).toThrow("cell")
    }
  })

  it("preserves read-only boundaries of dynamic lists while allowing changes outside the affected cells", async () => {
    const input = await fixture(ws => {
      ws.getCell("A2").dataValidation = { type: "list", formulae: ["$B$2:$B$5"], showErrorMessage: true }
    })
    const { doc, sheet, index, box } = await open(input)
    const i = index("A2")
    expect(doc.blocks[i].protectedText).toBe(true)
    expect(() => editReview(freshReview(), doc.blocks, new Map([[i, "Ajeno"]]))).toThrow("protected")
    expect(() => planList(doc, sheet, freshReview(), box("B2", "B5"), "Sur\nNorte")).toThrow("blocked")
    await expect(doc.save(new Map([[i, "Ajeno"]]))).rejects.toThrow("protected")
    const unrelated = await bytes(await doc.save(new Map([[index("C2"), "13"]])))
    const output = await xml(await JSZip.loadAsync(unrelated))
    expect(first(output, XL, "dataValidation")!.isEqualNode(first(await xml(await JSZip.loadAsync(input)), XL, "dataValidation"))).toBe(true)
  })

  it("recognizes Calc and Excel-style inline lists and never broadens an ambiguous native rule", async () => {
    const formula = '"Pendiente,En revisión,Hecho,I+D &amp; QA"'
    const list = '<dataValidation type="list" showErrorMessage="1" sqref="A2:A5"><formula1>' + formula + '</formula1></dataValidation>'
    async function profile(node: string, count = 1) {
      const zip = await JSZip.loadAsync(await fixture())
      const sheet = await zip.file(path)!.async("string")
      const validation = '<dataValidations count="' + count + '">' + node + '</dataValidations>'
      zip.file(path, sheet.replace("</sheetData>", "</sheetData>" + validation))
      return open(await zip.generateAsync({ type: "arraybuffer" }))
    }
    const calc = list.replace('showErrorMessage="1"', 'showErrorMessage="true" showDropDown="false" errorStyle="stop" operator="between"')
      .replace('</dataValidation>', '<formula2>0</formula2></dataValidation>')
    for (const native of [list, calc]) {
      const { doc, sheet, box, index } = await profile(native)
      expect(doc.blocks[index("A2")].choice?.labels).toEqual(labels)
      expect(() => planList(doc, sheet, freshReview(), box("A3", "A4"), text)).toThrow("overlap")
      const { review } = planList(doc, sheet, freshReview(), box("B2", "B5"), "Sur\nNorte")
      const out = await open(await bytes(await doc.save(review.value, review.design)))
      expect(out.doc.blocks[out.index("A3")].choice?.labels).toEqual(labels)
      expect(out.doc.blocks[out.index("B3")].choice?.labels).toEqual(["Sur", "Norte"])
    }
    for (const [native, count] of [
      [list.replace('showErrorMessage="1"', 'errorStyle="warning"'), 1],
      [list.replace("A2:A5", "A2:A3 A4:A5"), 1],
      [list.replace("A2:A5", "A2:B900000"), 1],
      [list.replace("Pendiente", "Distinto"), 1],
      [list + list, 2],
      [list, 9],
    ] as const) {
      const { doc, index } = await profile(native, count)
      const i = index("A2")
      expect(doc.blocks[i].protectedText).toBe(true)
      expect(doc.blocks[i].text).toBe("Pendiente")
      await expect(doc.save(new Map([[i, "Ajeno"]]))).rejects.toThrow("protected")
      expect(doc.blocks[index("C2")].protectedText).not.toBe(true)
    }
  })

  it("refuses forged choices and mutations made to the exposed document instead of the immutable source", async () => {
    const source = await open(await fixture())
    const { review } = planList(source.doc, source.sheet, freshReview(), source.box(), text)
    const copy = await open(await bytes(await source.doc.save(review.value, review.design)))
    const id = copy.index("A2")
    const block = copy.doc.blocks[id]
    block.choice = undefined
    block.inputRule = undefined
    await expect(copy.doc.save(new Map([[id, "Ajeno"]]))).rejects.toThrow("invalidValue")
  })

  it("updates all native chart categories linked to a valid choice and leaves other points and series intact", async () => {
    const input = Uint8Array.from(await nativeChartWorkbook()).buffer
    const doc = await editOffice("xlsx", input)
    const sheet = indexSheets(doc.blocks).get("D'Angelo & Sur")!
    const range = locateRange(sheet, doc.blocks, "B3", "B5")
    const { review } = planList(doc, sheet, freshReview(), range, "Enero\nFebrero\nMarzo\nAbril")
    const selected = listDocument(doc, review.design.lists)
    const edits = editReview(review, selected.blocks, new Map([[selectAddress(sheet, "B4")!, "Abril"]]))
    const updated = await bytes(await doc.save(edits.value, edits.design))
    const before = await JSZip.loadAsync(input), after = await JSZip.loadAsync(updated)
    for (const file of ["xl/charts/chart1.xml", "xl/charts/chart2.xml"]) {
      const previous = await before.file(file)!.async("string")
      expect(previous).toContain(">Febrero<")
      expect(await after.file(file)!.async("string")).toBe(previous.replaceAll(">Febrero<", ">Abril<"))
    }
  })

  it("keeps a validated range fixed when adding unvalidated rows in the same copy", async () => {
    const source = await open(await fixture())
    const { review } = planList(source.doc, source.sheet, freshReview(), source.box(), text)
    const copy = await bytes(await source.doc.save(new Map(), { ...review.design, sheetRows: [
      { sheet: name, values: ["Otra", "Sur", "56"], literal: false },
    ] }))
    const after = await open(copy)
    expect(after.doc.sheetAreas?.get(name)?.height).toBe(6)
    expect(after.doc.blocks[after.index("A5")].choice?.labels).toEqual(labels)
    expect(after.doc.blocks[after.index("A6")].choice).toBeUndefined()
  })
})
