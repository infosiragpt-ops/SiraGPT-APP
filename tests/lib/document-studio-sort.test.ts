import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createXlsxSheets } from "@/lib/xlsx-client"
import { editOffice } from "@/lib/documents/office"
import { designReview, editReview, freshReview, revision } from "@/lib/documents/history"
import { parseSheetRows, rowsDocument } from "@/lib/documents/sheet-rows"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { planRange, type SortCommand } from "@/lib/documents/sheet-range"
import type { EditableCopy } from "@/lib/documents/model"
import { all, first, XL } from "@/lib/documents/xml-package"

async function bytes(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const rows = [
  ["Ciudad", "Saldo", "Ref.", "Vigente"],
  ["Tacna", -4.25, "B", true],
  ["Lima", 2, "001", false],
  ["Lima", 10, "002", true],
  ["Arequipa", 3, "A", false],
  ["Lima", 10, "003", false],
]
const sheet = "Visitas"
const file = (data = rows) => createXlsxSheets([{ name: sheet, rows: data },
  { name: "Otra", rows }], { filterHeader: true }).then(bytes)
const sort: SortCommand = { mode: "sort", primary: 1, direction: "asc", secondary: 2, tieDirection: "desc", header: true, locale: "es" }
function planner(doc: EditableCopy) {
  const sheets = indexSheets(doc.blocks)
  return (spec = sort, start = "A1", end = "D6", state = freshReview()) =>
    planRange(doc, sheets, state, sheet, start, end, spec)
}

describe("Excel row sorting in local copies", () => {
  it("keeps rows together, resolves ties stably, preserves typed values and excludes the header", async () => {
    const input = await file()
    const before = input.slice(0)
    const doc = await editOffice("xlsx", input)
    const preview = planner(doc)(sort, "D6", "A1")
    expect(preview.changes.every(e => !e.address.endsWith("1"))).toBe(true)
    const state = preview.review
    const undone = revision(state, "undo")
    expect(undone.value.size).toBe(0)
    expect(revision(undone, "redo").value).toEqual(state.value)
    const copy = await bytes(await doc.save(state.value, state.design))
    const revised = await editOffice("xlsx", copy)
    const expected = [0, 4, 3, 5, 2, 1].flatMap(i => rows[i]).map(v => typeof v === "boolean" ? String(v).toUpperCase() : String(v))
    expect(revised.blocks.filter(b => b.cell?.sheet === sheet).map(b => b.text)).toEqual(expected)
    expect(revised.blocks.map(b => b.kind)).toEqual(doc.blocks.map(b => b.kind))
    expect(revised.sheetAreas?.get(sheet)).toMatchObject({ filter: true, height: 6 })
    const other = "xl/worksheets/sheet2.xml"
    expect(await (await JSZip.loadAsync(copy)).file(other)!.async("uint8array"))
      .toEqual(await (await JSZip.loadAsync(input)).file(other)!.async("uint8array"))
    expect(new Uint8Array(input)).toEqual(new Uint8Array(before))
    expect(() => planner(revised)()).toThrow("rangeNoEdit")
  })

  it("orders data added to the copy, with one undo step and reopens each value at its new address", async () => {
    const input = await file(rows.map(r => r.slice(0, 3)))
    const doc = await editOffice("xlsx", input)
    const sheetRows = parseSheetRows(sheet, "Abancay\t7.5\t007", 3, false)
    const more = rowsDocument(doc, sheetRows)
    const previous = designReview(freshReview(), { marks: new Map(), sheetRows })
    const at = selectAddress(indexSheets(more.blocks).get(sheet)!, "B2")!
    const state = editReview(previous, more.blocks, new Map([[at, "20"]]))
    const plan = planner(more)
    const result = plan(sort, "A1", "C7", state)
    const undone = revision(result.review, "undo")
    expect(undone.value).toEqual(state.value)
    expect(undone.design.sheetRows).toEqual(sheetRows)
    const saved = await editOffice("xlsx", await bytes(await doc.save(result.review.value, result.review.design)))
    const table = saved.blocks.filter(b => b.cell?.sheet === sheet)
    expect(table.slice(3, 6).map(b => b.text)).toEqual(["Abancay", "7.5", "007"])
    expect(table.slice(-3).map(b => b.text)).toEqual(["Tacna", "20", "B"])
    expect(table.slice(3, 6).map(b => b.kind)).toEqual(["cell", "number", "cell"])
  })

  it("accepts a full-width subrange and preserves adjacent records while sorting by numbers and booleans", async () => {
    const doc = await editOffice("xlsx", await file())
    const plan = planner(doc)
    const result = plan({ ...sort, primary: 4, direction: "desc", secondary: 2, tieDirection: "asc", header: false }, "A2", "D5")
    const saved = await editOffice("xlsx", await bytes(await doc.save(result.review.value, result.review.design)))
    expect(saved.blocks.filter(b => b.cell?.sheet === sheet && b.cell.col === 3).map(b => b.text))
      .toEqual(["Ref.", "B", "002", "001", "A", "003"])
  })

  it("orders labels naturally with a stable tie and keeps blank text last", async () => {
    const doc = await editOffice("xlsx", await file([["Código"], ["Caja 2"], ["Caja 11"], ["caja 2"], [" "], ["Caja 1"]]))
    const plan = planner(doc)
    for (const direction of ["asc", "desc"] as const) {
      const result = plan({ ...sort, direction, secondary: 0 }, "A1", "A6")
      const saved = await editOffice("xlsx", await bytes(await doc.save(result.review.value, result.review.design)))
      expect(saved.blocks.filter(b => b.cell?.sheet === sheet).map(b => b.text)).toEqual(direction === "asc"
        ? ["Código", "Caja 1", "Caja 2", "caja 2", "Caja 11", " "]
        : ["Código", "Caja 11", "Caja 2", "caja 2", "Caja 1", " "])
    }
  })

  it("refuses a single column, an unprotected filter header, mixed types, ambiguous keys or a pending formula", async () => {
    const doc = await editOffice("xlsx", await file())
    const plan = planner(doc)
    const state = freshReview()
    expect(() => plan(sort, "B1", "D6", state)).toThrow("rangeSortWidth")
    expect(() => plan({ ...sort, header: false })).toThrow("rangeSortHeader")
    expect(() => plan(sort, "A1", "D2")).toThrow("rangeSortRows")
    for (const bad of [{ primary: 0 }, { primary: 1.5 }, { secondary: 1 }, { secondary: 5 }, { secondary: -1 }]) {
      expect(() => plan({ ...sort, ...bad })).toThrow("rangeSortKey")
    }
    const mixed = await editOffice("xlsx", await file([...rows.slice(0, 5), ["Quito", "Pendiente", "004", true]]))
    expect(() => planner(mixed)()).toThrow("rangeSortMixed")
    const pending = planRange(doc, indexSheets(doc.blocks), state, "Otra", "B2", "B2", { mode: "formula", input: "=4+4" })
    expect(() => plan(sort, "A1", "D6", pending.review)).toThrow("rangeSortProtected")
    expect(state.value.size).toBe(0)
  })

  it("keeps source references aligned across a thousand cells and blocks larger previews", async () => {
    const records = Array.from({ length: 500 }, (_, i) => [500 - i, "Caso " + (500 - i)])
    const doc = await editOffice("xlsx", await file([["Número", "Registro"], ...records]))
    const plan = planner(doc)
    const command = { ...sort, secondary: 0, header: false }
    const proposal = plan(command, "A2", "B501")
    expect(proposal.changes).toHaveLength(1000)
    expect(proposal.changes[0]).toMatchObject({ source: "A501", address: "A2", after: "1" })
    expect(proposal.changes[1]).toMatchObject({ source: "B501", address: "B2", after: "Caso 1" })
    expect(proposal.changes.at(-1)).toMatchObject({ source: "B2", address: "B501", after: "Caso 500" })
    expect(revision(proposal.review, "undo").value.size).toBe(0)
    expect(() => plan(sort, "A1", "B501")).toThrow("rangeLarge")
  })

  it.each(["formula", "richText", "filter", "rowStyle", "style", "metadata"])("blocks unsupported %s", async kind => {
    const zip = await JSZip.loadAsync(await file())
    const path = kind === "richText" ? "xl/sharedStrings.xml" : "xl/worksheets/sheet" + (kind === "formula" ? 2 : 1) + ".xml"
    const xml = new DOMParser().parseFromString(await zip.file(path)!.async("string"), "application/xml")
    const c = all(xml, XL, "c").find(el => el.getAttribute("r") === "B4")
    if (kind === "formula") c!.prepend(Object.assign(xml.createElementNS(XL, "f"), { textContent: "'Visitas'!B2" }))
    if (kind === "richText") {
      const item = all(xml, XL, "si").find(el => el.textContent === "Lima")!
      const r = xml.createElementNS(XL, "r")
      r.appendChild(first(item, XL, "t")!)
      item.appendChild(r)
    }
    if (kind === "style") c!.setAttribute("s", "1")
    if (kind === "metadata") c!.setAttribute("vm", "3")
    if (kind === "rowStyle") c!.parentElement!.setAttribute("ht", "30")
    if (kind === "filter") first(xml, XL, "autoFilter")!.appendChild(xml.createElementNS(XL, "filterColumn"))
    zip.file(path, new XMLSerializer().serializeToString(xml))
    const doc = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
    const issue = kind === "metadata" ? "rangeGap"
      : kind === "style" || kind === "rowStyle" ? "rangeSortStyle" : "rangeSortProtected"
    expect(() => planner(doc)()).toThrow(issue)
  })
})
