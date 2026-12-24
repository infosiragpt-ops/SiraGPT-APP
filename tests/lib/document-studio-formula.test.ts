import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createXlsxBlob } from "@/lib/xlsx-client"
import { editOffice } from "@/lib/documents/office"
import { cellValue } from "@/lib/documents/formula"
import { planFormula } from "@/lib/documents/formula-range"
import { indexSheets, pasteSheet, selectAddress } from "@/lib/documents/sheet"
import { editReview, freshReview, resetBlock, revision } from "@/lib/documents/history"

async function buffer(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function example() {
  const original = await buffer(await createXlsxBlob([
    ["Cajas", "Precio", "Total", "Otro"], [3, 10, 0, 0], [4, 12, 0, 0], [7, 15, 0, 0],
  ], "Plan", { filterHeader: true }))
  const doc = await editOffice("xlsx", original)
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get("Plan")!
  const pos = (cell: string) => selectAddress(sheet, cell)!
  const state = freshReview()
  return { original, doc, sheets, sheet, pos, state }
}

describe("authoring formulas is explicit and bounded", () => {
  it("fills a rectangle with absolute, relative and mixed references, preserving the source and unrelated package parts", async () => {
    const { original, doc, sheets, pos, state } = await example()
    const source = original.slice(0)
    const plan = planFormula(doc.blocks, sheets, state, pos("C2"), "=ROUND($A2*B$2,2)+$A$2", "d4")
    expect(plan).toMatchObject({ from: "C2", to: "D4", first: "=ROUND($A2*B$2,2)+$A$2", final: "=ROUND($A4*C$2,2)+$A$2", count: 6 })
    expect(state.value.size).toBe(0)
    expect(plan.review.design.formulaCells?.size).toBe(6)
    const output = await buffer(await doc.save(plan.review.value, plan.review.design))
    const reopened = await editOffice("xlsx", output)
    expect(reopened.blocks[pos("B3")]).toMatchObject({ kind: "number", text: "12" })
    expect(reopened.blocks[pos("C3")]).toMatchObject({ kind: "formula", text: "=ROUND($A3*B$2,2)+$A$2" })
    expect(reopened.blocks[pos("D4")]).toMatchObject({ kind: "formula", text: plan.final })
    const before = await JSZip.loadAsync(original)
    const after = await JSZip.loadAsync(output)
    const diff = []
    for (const [name, part] of Object.entries(before.files)) {
      if (!part.dir && await part.async("base64") !== await after.file(name)!.async("base64")) diff.push(name)
    }
    expect(diff.sort()).toEqual(["xl/workbook.xml", "xl/worksheets/sheet1.xml"])
    expect(new Uint8Array(original)).toEqual(new Uint8Array(source))
    const undo = revision(plan.review, "undo")
    expect(undo.value.size).toBe(0)
    expect(revision(undo, "redo").design).toEqual(plan.review.design)
    expect(resetBlock(plan.review, pos("D4")).design.formulaCells?.size).toBe(5)
  })

  it("does not turn typed or pasted numbers into formulas and validates an edited range again on export", async () => {
    const { doc, sheets, sheet, pos, state } = await example()
    const value = "=A2*B2"
    const index = pos("C2")
    await expect(doc.save(new Map([[index, value]]))).rejects.toThrow("invalidValue")
    expect(() => pasteSheet(doc, sheet, index, state, value)).toThrow("invalidValue")
    const { review } = planFormula(doc.blocks, sheets, state, index, value, "C4")
    const invalid = editReview(review, doc.blocks, new Map([[index, "=WEBSERVICE(A2)"]]))
    await expect(doc.save(invalid.value, invalid.design)).rejects.toThrow("formula")
    const recursive = editReview(review, doc.blocks, new Map([[index, "=C3"], [pos("C3"), "=C2"]]))
    await expect(doc.save(recursive.value, recursive.design)).rejects.toThrow("formulaCycle")
    const restored = editReview(review, doc.blocks, new Map([[index, "50"]]))
    expect(restored.design.formulaCells?.has(index)).toBe(false)
    const result = await editOffice("xlsx", await buffer(await doc.save(restored.value, restored.design)))
    expect(result.blocks[index]).toMatchObject({ kind: "number", text: "50" })
    expect(result.blocks[pos("C4")].text).toBe("=A4*B4")
  })

  it("rejects self references, expanding cycles, out-of-bounds ranges, hidden cells and active content", async () => {
    const { original, doc, sheets, pos, state } = await example()
    for (const [formula, end, code] of [
      ["=C2", "", "formulaCycle"], ["=SUM(B2:C4)", "C4", "formulaCycle"],
      ["=SUM(A2:XFD1048576)", "", "limit"], ["=A2*B2", "A1", "formulaRange"],
      ["=AVERAGE(D2:D7)", "", "missingCell"], ["=A2", "C100", "missingCell"],
      ["=HYPERLINK(A2)", "C2", "formula"], ["=DDE(A2)", "C2", "formula"],
      ["=SUM(Sheet2!A2)", "C2", "formula"], ["=A2+1\n", "C4", ""],
    ]) {
      const plan = () => planFormula(doc.blocks, sheets, state, pos("C2"), formula, end)
      if (code) expect(plan).toThrow(code)
      else expect(plan().final).toBe("=A4+1")
      expect(state.value.size).toBe(0)
    }
    const zip = await JSZip.loadAsync(original)
    const part = "xl/worksheets/sheet1.xml"
    const xml = await zip.file(part)!.async("string")
    zip.file(part, xml.replace('<row r="3"', '<row hidden="true" r="3"'))
    const masked = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(() => planFormula(masked.blocks, indexSheets(masked.blocks), state, pos("C2"), "=A2*B2", "C4")).toThrow("missingCell")
    zip.file(part, xml.replace("</sheetData>", '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>'))
    const merged = await editOffice("xlsx", await zip.generateAsync({ type: "arraybuffer" }))
    expect(() => planFormula(merged.blocks, indexSheets(merged.blocks), state, pos("C2"), "=A2*B2", "C4")).toThrow("formulaRange")
  })

  it("accepts at most thirty arguments and rejects dangling separators", () => {
    const sum = (size: number) => "=SUM(" + Array(size).fill("A1").join(",") + ")"
    expect(cellValue(sum(30), true)).toEqual({ formula: sum(30).slice(1) })
    expect(() => cellValue(sum(31), true)).toThrow("formula")
    expect(() => cellValue(sum(30).replace(")", ",)"), true)).toThrow("formula")
  })
})
