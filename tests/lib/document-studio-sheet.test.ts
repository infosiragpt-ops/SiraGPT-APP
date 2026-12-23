import { describe, expect, it } from "vitest"
import { columnStats, indexSheets, neighboringIndex, pasteSheet, reference, selectAddress } from "@/lib/documents/sheet"
import { freshReview, revision } from "@/lib/documents/history"
import { editText } from "@/lib/documents/structured-text"
import { type TextBlock } from "@/lib/documents/model"

const block = (row: number, col: number, text: string, kind: TextBlock["kind"] = "cell", sheet = "Hoja · ventas"): TextBlock =>
  ({ text, kind, location: "", cell: { sheet, row, col } })

const blocks = [block(1, 1, "Sede"), block(1, 2, "Unidades"), block(1, 3, "Importe"),
  block(2, 1, "Centro"), block(2, 2, "24", "number"), block(2, 3, "=B2*2", "formula"),
  block(3, 1, "Norte"), block(3, 2, "12", "number"), block(3, 3, "=B3*2", "formula"),
  block(5, 2, "0", "number"), block(6, 2, "TRUE", "boolean"),
  block(1048576, 16384, "Límite"), block(2, 2, "Otra", "cell", "Segunda")]
const sheet = indexSheets(blocks).get("Hoja · ventas")!
const doc = { format: "xlsx", blocks }

describe("sparse sheet view", () => {
  it("never materializes the bounding rectangle or infers positions from human labels", () => {
    expect(sheet.rows).toEqual([1, 2, 3, 5, 6, 1048576])
    expect(sheet.columns).toEqual([1, 2, 3, 16384])
    expect(sheet.byRow.size).toBe(6)
    expect(selectAddress(sheet, " xfd1048576 ")).toBe(11)
    expect(reference(blocks[11].cell!)).toBe("XFD1048576")
    expect(selectAddress(sheet, "B2")).toBe(4)
    expect(selectAddress(indexSheets(blocks).get("Segunda")!, "b2")).toBe(12)
    for (const address of ["XFE1", "B4", "b-2", "A0", "B2:Z5", "B2?"]) expect(selectAddress(sheet, address)).toBeUndefined()
    expect(() => indexSheets([...blocks, blocks[0]])).toThrow("invalid")
  })

  it("uses keyboard navigation across holes without selecting absent cells", () => {
    const address = blocks[7].cell!
    expect(neighboringIndex(sheet, address, "ArrowDown")).toBe(9)
    expect(neighboringIndex(sheet, address, "ArrowDown", true)).toBe(10)
    expect(neighboringIndex(sheet, address, "ArrowUp")).toBe(4)
    expect(neighboringIndex(sheet, address, "ArrowRight")).toBe(8)
    expect(neighboringIndex(sheet, address, "Home")).toBe(6)
    expect(neighboringIndex(sheet, address, "Home", true)).toBe(1)
    expect(neighboringIndex(sheet, blocks[0].cell!, "ArrowUp")).toBeUndefined()
  })

  it("validates an entire rectangle, reports literal totals and un/redo affects the whole paste", () => {
    const state = freshReview()
    const result = pasteSheet(doc, sheet, 3, state, "Sur\t10\t=B2*3\r\nCentro\t5\t=SUM(B2:B3)\r\n")!
    expect(result).toMatchObject({ range: "A2:C3", count: 6 })
    expect(result.review.value.get(4)).toBe("10")
    expect(result.review.value.get(8)).toBe("=SUM(B2:B3)")
    expect(columnStats(sheet, 2, blocks, state.value)).toEqual({ count: 3, sum: 36, average: 12 })
    expect(columnStats(sheet, 2, blocks, result.review.value)).toEqual({ count: 3, sum: 15, average: 5 })
    expect(columnStats(sheet, 3, blocks, state.value)).toBeNull()
    expect(state.value.size).toBe(0)
    const undo = revision(result.review, "undo")
    expect(undo.value.size).toBe(0)
    expect(revision(undo, "redo").value).toEqual(result.review.value)
    expect(pasteSheet(doc, sheet, 4, result.review, "10")).toBeNull()
  })

  it.each([
    [3, "Texto\tmal", "invalidValue"], [3, "Sur\t12\t=C2+WEBSERVICE(A2)", "formula"],
    [3, "Sur\t14\nA", "invalidTable"], [3, "Sur\t5\t22", "formula"], [10, "yes", "invalidValue"],
    [6, "Sur\t12\nCentro\t13", "missingCell"], [11, "Otra\tcelda", "missingCell"], [12, "Otra", "missingCell"],
  ] as const)("rejects an incompatible paste at %d (%s) with no partial edits", (index, text, code) => {
    const state = freshReview()
    expect(() => pasteSheet(doc, sheet, index, state, text)).toThrow(code)
    expect(state).toEqual(freshReview())
  })

  it("keeps ODS whitespace in a single paste without coercing numbers or partially applying it", () => {
    const ods = { ...doc, format: "ods" }
    const state = freshReview()
    const paste = '" Sede  Norte\t42\nPiso  3 "\t12\r\n"Sur  y  Este"\t34'
    const result = pasteSheet(ods, sheet, 3, state, paste)!
    expect(result).toMatchObject({ range: "A2:B3", count: 4 })
    expect([...result.review.value]).toEqual([
      [3, " Sede  Norte\t42\nPiso  3 "], [4, "12"], [6, "Sur  y  Este"], [7, "34"],
    ])
    expect(revision(result.review, "undo").value.size).toBe(0)
    for (const invalid of ['"12  4"', '"12\n4"', '"12\t4"', '" 34"']) {
      expect(() => pasteSheet(ods, sheet, 3, state, paste.replace("34", invalid))).toThrow("invalidValue")
      expect(state).toEqual(freshReview())
    }
  })

  it("never allows a new active CSV field and keeps a comma inside a TSV field", () => {
    const original = "Lugar,Nota\r\nSur,real\r\n"
    const copy = editText("csv", new TextEncoder().encode(original).buffer)
    const map = indexSheets(copy.blocks).get("")!
    const state = freshReview()
    const result = pasteSheet(copy, map, 2, state, 'Norte, Perú\t"nota\nsegunda línea"')!
    expect(result.review.value).toEqual(new Map([[2, "Norte, Perú"], [3, "nota\nsegunda línea"]]))
    expect(() => pasteSheet(copy, map, 2, state, "Sur\t =SUM(A1)")).toThrow("formula")
    expect(() => pasteSheet(copy, map, 2, state, "x".repeat(32768))).toThrow("limit")
  })
})
