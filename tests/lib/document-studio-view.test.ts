import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { viewSheet, worksheetFixture } from "../fixtures/worksheet-view"
import { editOffice } from "@/lib/documents/office"
import { designReview, editReview, freshReview, hasReviewChanges, revision } from "@/lib/documents/history"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { parseSheetRows } from "@/lib/documents/sheet-rows"
import { locateRange, sheetReviewCells } from "@/lib/documents/sheet-range"
import { currentView, planView, viewSuggestion, type ViewEdit } from "@/lib/documents/workbook-view"
import { planCondition } from "@/lib/documents/workbook-condition"
import { planList } from "@/lib/documents/workbook-list"
import { all, XL } from "@/lib/documents/xml-package"

const ws = "xl/worksheets/sheet1.xml"
const book = "xl/workbook.xml"
const both = { filter: true, rows: "1", columns: "1" }
const release = { filter: false, rows: "0", columns: "0" }
const edit: ViewEdit = { sheet: viewSheet, range: "A1:D4", filter: true, rows: 1, columns: 1 }
const xml = async (zip: JSZip, part: string) =>
  new DOMParser().parseFromString(await zip.file(part)!.async("string"), "application/xml")

async function open(input: ArrayBuffer, name = viewSheet) {
  const doc = await editOffice("xlsx", input)
  const sheet = indexSheets(doc.blocks).get(name)!
  const box = (from = "A1", to = "D4") => locateRange(sheet, doc.blocks, from, to)
  const index = (cell: string) => selectAddress(sheet, cell)!
  return { doc, sheet, box, index }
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

async function patch(part: string, fn: (doc: XMLDocument) => void, input?: ArrayBuffer) {
  const zip = await JSZip.loadAsync(input ?? await worksheetFixture())
  const doc = await xml(zip, part)
  fn(doc)
  zip.file(part, new XMLSerializer().serializeToString(doc))
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("native worksheet view", () => {
  it("applies in a single review, keeps cell XML, formulas, cached values and related sheets, then removes the view", async () => {
    const input = await worksheetFixture(), snapshot = input.slice(0)
    const { doc, sheet, box } = await open(input)
    const initial = freshReview()
    expect(viewSuggestion(sheet, doc, initial)).toBe("A1:D4")
    const { review, changes } = planView(doc, sheet, initial, box("D4", "A1"), both)
    expect(changes.map(c => c.text)).toEqual(["Grupo", "Zona", "Unidades", "Importe"])
    expect(review.value.size).toBe(0)
    expect(review.design.viewEdits).toEqual([edit])
    expect([...sheetReviewCells(doc, review.design)]).toEqual([0, 1, 2, 3])
    expect(review.undo).toHaveLength(1)
    const undo = revision(review, "undo")
    expect(hasReviewChanges(undo)).toBe(false)
    expect(hasReviewChanges(revision(undo, "redo"))).toBe(true)
    expect(hasReviewChanges(planView(doc, sheet, review, box(), release).review)).toBe(false)
    expect(() => planView(doc, sheet, review, box(), both)).toThrow("same")
    const output = await bytes(await doc.save(review.value, review.design))
    const before = await JSZip.loadAsync(input), after = await JSZip.loadAsync(output, { checkCRC32: true })
    for (const name of Object.keys(before.files)) {
      if (before.files[name].dir || [ws, book].includes(name)) continue
      expect(await after.file(name)!.async("base64")).toBe(await before.file(name)!.async("base64"))
    }
    const source = await xml(before, ws), copy = await xml(after, ws)
    for (const tag of ["sheetData", "dataValidations", "sheetFormatPr", "dimension"]) {
      expect(all(copy, XL, tag)[0].isEqualNode(all(source, XL, tag)[0])).toBe(true)
    }
    const [filter] = all(copy, XL, "autoFilter")
    expect(filter.getAttribute("ref")).toBe("A1:D4")
    expect(filter.children.length).toBe(0)
    const [pane] = all(copy, XL, "pane")
    expect(pane.getAttribute("state")).toBe("frozen")
    expect(pane.getAttribute("topLeftCell")).toBe("B2")
    expect(pane.getAttribute("activePane")).toBe("bottomRight")
    const [defined] = all(await xml(after, book), XL, "definedName")
    expect(defined.textContent).toBe("'D''Angelo & Sur'!$A$1:$D$4")
    expect(defined.getAttribute("localSheetId")).toBe("0")
    expect(defined.getAttribute("hidden")).toBe("1")
    const next = await open(output)
    expect(currentView(next.doc, viewSheet, freshReview())).toEqual({ filter: "A1:D4", rows: 1, columns: 1 })
    expect(sheetReviewCells(next.doc, freshReview().design).size).toBe(0)
    const unfreeze = planView(next.doc, next.sheet, freshReview(), next.box(), { ...release, filter: true })
    expect([...sheetReviewCells(next.doc, unfreeze.review.design)]).toEqual([next.index("A1")])
    const off = planView(next.doc, next.sheet, freshReview(), next.box(), release).review
    const cleared = await JSZip.loadAsync(await bytes(await next.doc.save(off.value, off.design)))
    expect(all(await xml(cleared, ws), XL, "pane")).toHaveLength(0)
    expect(all(await xml(cleared, ws), XL, "autoFilter")).toHaveLength(0)
    expect(all(await xml(cleared, book), XL, "definedName")).toHaveLength(0)
    expect(new Uint8Array(input)).toEqual(new Uint8Array(snapshot))
  })

  it.each([["1", "0", "A2", "bottomLeft"], ["0", "2", "C1", "topRight"], ["2", "2", "C3", "bottomRight"]])(
    "supports %s rows and %s columns without filtering", async (rows, columns, cell, active) => {
      const { doc, sheet, box } = await open(await worksheetFixture())
      const { review } = planView(doc, sheet, freshReview(), box(), { filter: false, rows, columns })
      const output = await bytes(await doc.save(review.value, review.design))
      const pkg = await JSZip.loadAsync(output)
      const [pane] = all(await xml(pkg, ws), XL, "pane")
      expect(pane.getAttribute("topLeftCell")).toBe(cell)
      expect(pane.getAttribute("activePane")).toBe(active)
      expect(all(await xml(pkg, book), XL, "definedName")).toHaveLength(0)
      const reopened = await open(output)
      expect(reopened.doc.sheetViews!.get(viewSheet)).toEqual({ filter: "", rows: Number(rows), columns: Number(columns) })
    })

  it("expands a saved filter on append, but requires a separate review before a new view on the same sheet", async () => {
    const first = "QA 'a' sur", second = "QA b"
    const input = await worksheetFixture((_, book) => {
      for (const name of [first, second]) book.addWorksheet(name).addRows([["Item", "Qty"], ["1", 7], ["2", 42]])
    })
    const a = await open(input, first)
    const { review } = planView(a.doc, a.sheet, freshReview(), a.box("A1", "B3"), both)
    const sheetRows = parseSheetRows(first, "3\t80", 2, false)
    await expect(a.doc.save(review.value, { ...review.design, sheetRows })).rejects.toThrow("protected")

    const saved = await open(await bytes(await a.doc.save(review.value, review.design)), first)
    const appended = designReview(freshReview(), { ...freshReview().design, sheetRows })
    expect(currentView(saved.doc, first, appended)).toEqual({ filter: "A1:B4", rows: 1, columns: 1 })
    expect(() => planView(saved.doc, saved.sheet, appended, saved.box("A1", "B3"), release)).toThrow("rowsFirst")
    const other = indexSheets(saved.doc.blocks).get(second)!
    const box = locateRange(other, saved.doc.blocks, "A1", "B3")
    const next = planView(saved.doc, other, appended, box, both).review
    const output = await bytes(await saved.doc.save(next.value, next.design))
    const reopened = await open(output, first)
    expect(reopened.doc.sheetViews?.get(first)?.filter).toBe("A1:B4")
    expect(reopened.doc.sheetViews?.get(second)?.filter).toBe("A1:B3")
    expect(reopened.doc.blocks[reopened.index("B4")].text).toBe("80")
    const names = all(await xml(await JSZip.loadAsync(output), book), XL, "definedName")
    expect(names.map(n => [n.getAttribute("localSheetId"), n.textContent])).toEqual([
      ["2", "'QA ''a'' sur'!$A$1:$B$4"], ["3", "'QA b'!$A$1:$B$3"],
    ])
  })

  it("supports offset ranges and keeps other worksheet names and filters at their original ordinal", async () => {
    const input = await worksheetFixture((_, book) => {
      const extra = book.addWorksheet("Fase B")
      extra.getCell("B2").value = "Producto"
      extra.getCell("C2").value = "Importe"
      extra.getCell("B3").value = "QA"
      extra.getCell("C3").value = 81
    })
    const a = await open(input), b = await open(input, "Fase B")
    const initial = planView(a.doc, a.sheet, freshReview(), a.box(), both).review
    const state = planView(a.doc, b.sheet, initial, b.box("B2", "C3"), { ...both, rows: "2", columns: "2" }).review
    expect(state.design.viewEdits).toHaveLength(2)
    const output = await bytes(await a.doc.save(state.value, state.design))
    const file = await JSZip.loadAsync(output)
    const names = all(await xml(file, book), XL, "definedName")
    expect(names.map(n => n.getAttribute("localSheetId"))).toEqual(["0", "2"])
    expect(names[1].textContent).toBe("'Fase B'!$B$2:$C$3")
    const reopened = await open(output)
    expect(reopened.doc.sheetViews?.get("Fase B")).toEqual({ filter: "B2:C3", rows: 2, columns: 2 })
    const removed = planView(reopened.doc, reopened.sheet, freshReview(), reopened.box(), release).review
    const file2 = await JSZip.loadAsync(await bytes(await reopened.doc.save(removed.value, removed.design)))
    expect(all(await xml(file2, book), XL, "definedName").map(n => n.textContent)).toEqual(["'Fase B'!$B$2:$C$3"])
  })

  it("rejects incomplete widths, non-text and duplicate headers, invalid panes and stale choices at save time", async () => {
    const { doc, sheet, box, index } = await open(await worksheetFixture())
    const start = freshReview()
    expect(() => planView(doc, sheet, start, box("B1", "D4"), both)).toThrow("partial")
    expect(() => planView(doc, sheet, start, box("A1", "D1"), both)).toThrow("range")
    expect(() => planView(doc, sheet, start, box("A2", "D4"), both)).toThrow("header")
    for (const [rows, columns] of [["-1", "0"], ["1.5", "0"], ["4", "0"], ["0", "4"], ["1", ""]]) {
      expect(() => planView(doc, sheet, start, box(), { filter: true, rows, columns })).toThrow("panes")
    }
    for (const value of ["", " ", "Zona ", "A".repeat(256), "zOnA", "Ｚｏｎａ"]) {
      const duplicate = editReview(start, doc.blocks, new Map([[index("A1"), value]]))
      expect(() => planView(doc, sheet, duplicate, box(), both)).toThrow(/header|duplicate/)
    }
    const planned = planView(doc, sheet, start, box(), both).review
    const changed = editReview(planned, doc.blocks, new Map([[index("B1"), "grupo"]]))
    await expect(doc.save(changed.value, changed.design)).rejects.toThrow("protected")
    for (const bad of [{ sheet: "other" }, { range: "A1:D4:E7" }, { range: "A1:XFD1048576" }, { range: "A2:D4" },
      { filter: "yes" }, { columns: NaN }, { rows: 100 }, { columns: 2.1 }]) {
      const viewEdits = [{ ...edit, ...bad } as ViewEdit]
      await expect(doc.save(new Map(), { ...start.design, viewEdits })).rejects.toThrow("protected")
    }
    await expect(doc.save(new Map(), { ...start.design, viewEdits: [edit, edit] })).rejects.toThrow("protected")
    const original = { ...edit }
    const saving = doc.save(new Map(), { ...start.design, viewEdits: [original] })
    original.sheet = "other"
    original.rows = 30
    const reopened = await open(await bytes(await saving))
    expect(reopened.doc.sheetViews?.get(viewSheet)?.rows).toBe(1)
    expect(() => planView(reopened.doc, reopened.sheet, start, reopened.box("A1", "D3"), release)).toThrow("existing")
  })

  it.each(["filter", "sort", "criteria", "hiddenRow", "hiddenColumn", "activeCell", "split", "selection",
    "lock", "table", "draw", "merge", "unknown", "wrongName", "customViews", "names"])(
    "preserves existing data and rejects outside view ownership (%s)", async feature => {
      const source = await worksheetFixture((sheet, container) => {
        sheet.autoFilter = "A1:D4"
        sheet.views = [{ state: "frozen", ySplit: 1, xSplit: 1 }]
        container.getWorksheet("Resumen")!.getCell("B1").value = "Control"
        if (feature === "hiddenColumn") sheet.getColumn(1).hidden = true
        if (feature === "hiddenRow") sheet.getRow(2).hidden = true
      })
      const part = ["wrongName", "customViews", "names"].includes(feature) ? book : ws
      const file = await patch(part, doc => {
        const root = doc.documentElement
        const child = (key: string) => all(doc, XL, key)[0]
        const add = (key: string) => doc.createElementNS(XL, key)
        if (feature === "filter") child("autoFilter").append(add("filterColumn"))
        if (feature === "sort") child("autoFilter").append(add("sortState"))
        if (feature === "criteria") {
          const props = add("sheetPr")
          props.setAttribute("filterMode", "1")
          root.prepend(props)
        }
        if (feature === "activeCell") {
          child("selection").setAttribute("activeCell", "D3")
          child("selection").setAttribute("sqref", "D3")
        }
        if (feature === "selection") child("sheetView").append(child("selection").cloneNode(true))
        if (feature === "split") child("pane").setAttribute("state", "split")
        if (feature === "lock") root.append(add("sheetProtection"))
        if (feature === "merge") root.append(add("mergeCells"))
        if (feature === "draw") root.append(add("drawing"))
        if (feature === "unknown") root.append(add("extLst"))
        if (feature === "table") root.append(add("tableParts"))
        if (feature === "customViews") root.append(add("customWorkbookViews"))
        if (feature === "wrongName" || feature === "names") {
          const entry = add("definedName")
          entry.setAttribute("localSheetId", "0")
          entry.setAttribute("name", feature === "wrongName" ? "_xlnm._FilterDatabase" : "Elegida")
          entry.setAttribute("hidden", "1")
          entry.textContent = "'D''Angelo & Sur'!$A$1:$D$3"
          root.appendChild(add("definedNames")).append(entry)
        }
      }, source)
      const original = file.slice(0)
      const { doc } = await open(file)
      expect(doc.sheetViews?.has(viewSheet)).toBe(false)
      // Changing the exposed projection cannot bypass a fresh inspection.
      ;(doc.sheetViews as Map<string, unknown>).set(viewSheet, { filter: "A1:D4", rows: 1, columns: 1 })
      await expect(doc.save(new Map(), { ...freshReview().design, viewEdits: [{ ...edit, filter: false }] }))
        .rejects.toThrow("protected")
      expect(file).toEqual(original)
      const target = doc.blocks.findIndex(b => b.text === "Control")
      expect(target).toBeGreaterThanOrEqual(0)
      const unrelated = await bytes(await doc.save(new Map([[target, "Otro"]])))
      const prior = await JSZip.loadAsync(file), after = await JSZip.loadAsync(unrelated)
      const tag = feature === "lock" ? "sheetProtection" : "autoFilter"
      expect(all(await xml(after, ws), XL, tag)[0].isEqualNode(all(await xml(prior, ws), XL, tag)[0])).toBe(true)
    })

  it("combines unrelated cell edits, a list, a numeric rule and an unchanged formula in one copy", async () => {
    const { doc, sheet, box, index } = await open(await worksheetFixture())
    const renamed = editReview(freshReview(), doc.blocks, new Map([[index("A1"), "Lote"]]))
    const { review, changes } = planView(doc, sheet, renamed, box(), both)
    expect(changes[0].text).toBe("Lote")
    const list = planList(doc, sheet, review, box("B2", "B4"), "Sur\nNorte\nCentro")
    const color = planCondition(doc, sheet, list.review, box("C2", "C4"), { op: "greaterThan", low: "20", color: "blue", high: "" })
    const ids = sheetReviewCells(doc, color.review.design)
    expect([...ids].map(i => doc.blocks[i].location.split(" · ")[1])).toEqual([
      "A1", "B1", "C1", "D1", "B2", "C2", "B3", "C3", "B4", "C4",
    ])
    expect(new Set([...ids, ...color.review.value.keys()]).size).toBe(10)
    const output = await bytes(await doc.save(color.review.value, color.review.design))
    const saved = await open(output)
    expect(saved.doc.blocks[saved.index("A1")].text).toBe("Lote")
    expect(saved.doc.blocks[saved.index("D3")].text).toBe("=C3*2")
    expect(saved.doc.listSheets?.get(viewSheet)?.existing).toHaveLength(1)
    expect(saved.doc.conditions?.get(viewSheet)?.existing).toHaveLength(1)
    expect(saved.doc.sheetViews?.get(viewSheet)?.filter).toBe("A1:D4")
  })
})
