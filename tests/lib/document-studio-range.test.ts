import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createXlsxSheets } from "@/lib/xlsx-client"
import { editOffice } from "@/lib/documents/office"
import { designReview, editReview, freshReview, revision, type Review } from "@/lib/documents/history"
import { containsCell, locateRange, planRange, RangeProblem, selectionStats, type RangeCommand } from "@/lib/documents/sheet-range"
import { adjustNumber, decimalTotal, sequenceNumber } from "@/lib/documents/sheet-decimal"
import { indexSheets, selectAddress } from "@/lib/documents/sheet"
import { parseSheetRows, rowsDocument } from "@/lib/documents/sheet-rows"
import type { TextBlock } from "@/lib/documents/model"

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
  ["Zona", "Cantidad", "Precio", "Total", "Activo"],
  ["Norte", 1, 0.1, 0, true],
  ["Norte", 2, 0.2, 0, false],
  ["Sur", 3, 0.3, 0, true],
]
async function example() {
  const original = await bytes(await createXlsxSheets([{ name: "Plan", rows }, { name: "Plan 2", rows }], { filterHeader: true }))
  const doc = await editOffice("xlsx", original)
  const sheets = indexSheets(doc.blocks)
  const sheet = sheets.get("Plan")!
  const at = (address: string) => selectAddress(sheet, address)!
  const plan = (start: string, end: string, cmd: RangeCommand, state: Review = freshReview()) =>
    planRange(doc, sheets, state, sheet.name, start, end, cmd)
  return { original, doc, sheets, sheet, at, plan }
}

const fill = (value: string) => ({ mode: "fill" as const, value })
const raise = { mode: "math", action: "percent", operand: "12.5" } as const

describe("native Excel range commands", () => {
  it("calculates the selected amounts only, skipping text codes and formulas and refusing gaps", async () => {
    const { sheet, doc, at, plan } = await example()
    const box = locateRange(sheet, doc.blocks, "A2", "C4")
    const text = plan("A2", "A4", fill("500"))
    expect(selectionStats(doc.blocks, sheet, box, text.review)).toMatchObject({ count: 6, sum: 6.6 })
    const formulas = plan("C2", "C4", { mode: "formula", input: "=B2+1" }, text.review)
    expect(selectionStats(doc.blocks, sheet, box, formulas.review)).toMatchObject({ count: 3, sum: 6, average: 2 })
    const hidden = doc.blocks.map((b, i) => i === at("B3") ? { ...b, protectedText: true } : b)
    expect(selectionStats(hidden, sheet, box, text.review)).toBeNull()
  })

  it("keeps small balances when displayed amounts of opposite sign cancel", async () => {
    const { sheet, doc, plan } = await example()
    const box = locateRange(sheet, doc.blocks, "C2", "C4")
    const edits = plan("C2", "C4", { mode: "paste", input: "100000000000000\n0.001\n-100000000000000" })
    expect(selectionStats(doc.blocks, sheet, box, edits.review)).toEqual({ count: 3, sum: 0.001, average: 0.001 / 3 })
  })

  it("normalizes reverse corners and computes by row or column without using displayed offsets", async () => {
    const { sheet, doc, at, plan } = await example()
    const box = locateRange(sheet, doc.blocks, "c4", " B2 ")
    expect(box).toMatchObject({ count: 6, from: "B2", to: "C4", label: "B2:C4" })
    expect(containsCell(box, doc.blocks[at("C3")].cell!)).toBe(true)
    expect(containsCell(box, { ...box.first, sheet: "Plan 2" })).toBe(false)
    const series = { mode: "series", first: "10.2", step: "-0.1", order: "rows" } as const
    const across = plan("C2", "B4", series)
    expect(across.changes.map(c => c.address)).toEqual(["B2", "C2", "B3", "C3", "B4", "C4"])
    expect(across.changes.map(c => c.after)).toEqual(["10.2", "10.1", "10", "9.9", "9.8", "9.7"])
    const down = plan("C4", "B2", { ...series, order: "cols" })
    expect(down.changes.map(c => c.after)).toEqual(["10.2", "9.9", "10.1", "9.8", "10", "9.7"])
    expect(revision(down.review, "undo").value.size).toBe(0)
    expect(down.review.undo).toHaveLength(1)
  })

  it("builds a checked copy with literal text, exact amounts, mixed references and an untouched second tab", async () => {
    const { doc, original, at, plan } = await example()
    const before = original.slice(0)
    const pending = editReview(freshReview(), doc.blocks, new Map([[at("A2"), "Mantener"]]))
    const text = plan("A3", "A4", { mode: "paste", input: "=1+2\n0012" }, pending)
    const prices = plan("C2", "C4", raise, text.review)
    expect(prices.changes.map(c => c.after)).toEqual(["0.1125", "0.225", "0.3375"])
    const flags = plan("E2", "E4", fill("false"), prices.review)
    expect(flags.changes.map(c => c.address)).toEqual(["E2", "E4"])
    const totals = plan("D4", "D2", { mode: "formula", input: "=ROUND($B2*C$2,2)" }, flags.review)
    expect(totals.changes.at(-1)).toMatchObject({ address: "D4", after: "=ROUND($B4*C$2,2)", kind: "formula" })
    const undo = revision(totals.review, "undo")
    expect(undo.value).toEqual(flags.review.value)
    expect(undo.design).toEqual(flags.review.design)
    const redo = revision(undo, "redo")
    const result = await bytes(await doc.save(redo.value, redo.design))
    const opened = await editOffice("xlsx", result)
    for (const [address, kind, value] of [["A2", "cell", "Mantener"], ["A3", "cell", "=1+2"], ["A4", "cell", "0012"],
      ["C3", "number", "0.225"], ["D3", "formula", "=ROUND($B3*C$2,2)"], ["E2", "boolean", "FALSE"]]) {
      expect(opened.blocks[at(address)]).toMatchObject({ text: value, kind })
    }
    const zip = await JSZip.loadAsync(result, { checkCRC32: true })
    const untouched = "xl/worksheets/sheet2.xml"
    expect(await zip.file(untouched)!.async("string")).toBe(await (await JSZip.loadAsync(original)).file(untouched)!.async("string"))
    expect(original).toEqual(before)
  })

  it("works with appended rows and restores the pre-range edits in one undo", async () => {
    const { doc, at } = await example()
    const prior = editReview(freshReview(), doc.blocks, new Map([[at("C4"), "5.2"]]))
    const more = parseSheetRows("Plan", "Este\t5\t10\t0\tSí", 5, false)
    const review = designReview(prior, { ...prior.design, sheetRows: more })
    const withRows = rowsDocument(doc, more)
    const command = planRange(withRows, indexSheets(withRows.blocks), review, "Plan", "C4", "C5", raise)
    expect(command.changes.map(c => [c.before, c.after])).toEqual([["5.2", "5.85"], ["10", "11.25"]])
    const undone = revision(command.review, "undo")
    expect(undone.value).toEqual(review.value)
    expect(undone.design).toEqual(review.design)
    const opened = await editOffice("xlsx", await bytes(await doc.save(command.review.value, command.review.design)))
    const at5 = selectAddress(indexSheets(opened.blocks).get("Plan")!, "C5")!
    expect(opened.blocks[at5]).toMatchObject({ text: "11.25", kind: "number" })
  })

})

describe("decimal edits respect the native number contract", () => {
  it("does not export binary rounding artifacts or invalid negative zero", () => {
    expect(adjustNumber("0.1", "add", "0.2")).toBe("0.3")
    expect(adjustNumber("-0.01", "multiply", "-0.1")).toBe("0.001")
    expect(adjustNumber("12", "percent", "-100")).toBe("0")
    expect(adjustNumber("120", "percent", "-12.5")).toBe("105")
    expect(sequenceNumber("-0.1", "0.1", 1)).toBe("0")
    expect(sequenceNumber("0", "0.1", 999)).toBe("99.9")
  })

  it("keeps decimal residuals independent of row order up to the full cell limit", () => {
    const entries = Array(4000).fill(["-999999999999999", "0.00000000000001", "999999999999999"]).flat()
    expect(decimalTotal(entries)).toBe(0.00000000004)
    expect(decimalTotal(entries.reverse())).toBe(0.00000000004)
    expect(decimalTotal(["100.05", "-0.05", "-100.000"])).toBe(0)
  })

  it("rejects locale ambiguity, formulas, large magnitudes and excess precision", () => {
    for (const bad of ["001", "0,1", "0.1e10", "1234567890123456", "=4+3", "NaN", "@X", "", " 12"]) {
      expect(() => adjustNumber("0.2", "add", bad)).toThrow()
    }
    expect(() => adjustNumber("999999999999999", "add", "1")).toThrow("analysisPrecision")
    expect(() => adjustNumber("0.00000000000001", "multiply", "0.1")).toThrow("analysisPrecision")
  })
})

describe("range validation is all-or-nothing", () => {
  it("identifies hidden, protected, invalid, or out-of-order cells before applying changes", async () => {
    const { doc, at, sheet } = await example()
    const original = editReview(freshReview(), doc.blocks, new Map([[at("B2"), "15"]]))
    const expectError = (blocks: readonly TextBlock[], issue: string, cell: string) => {
      const copy = { ...doc, blocks }
      const apply = () => planRange(copy, indexSheets(blocks), original, sheet.name, "B2", "C4", raise)
      try {
        apply()
        throw new Error("not rejected")
      } catch (error) {
        expect(error).toBeInstanceOf(RangeProblem)
        expect(error).toMatchObject({ key: issue, cell })
      }
      expect([...original.value]).toEqual([[at("B2"), "15"]])
      expect(original.undo).toHaveLength(1)
    }
    const modified = (change: Partial<TextBlock>) =>
      doc.blocks.map((b, i) => i === at("C3") ? { ...b, ...change } : b)
    expectError(modified({ cell: undefined }), "rangeGap", "C3")
    expectError(modified({ protectedText: true }), "rangeGap", "C3")
    expectError(modified({ kind: "cell" }), "rangeKind", "C3")
    expectError(modified({ kind: "formula", text: "=B3" }), "rangeExistingFormula", "C3")
    expectError(modified({ inputRule: { type: "number", allowBlank: false, max: 0.2 } }), "rangeRule", "C3")
    expectError(modified({ text: "999999999999999" }), "rangePrecision", "C3")
    const swapped = [...doc.blocks]
    const stale = indexSheets(swapped)
    swapped[at("C3")] = doc.blocks[at("B4")]
    expect(() => planRange({ ...doc, blocks: swapped }, stale, original, "Plan", "B2", "C4", raise)).toThrow("rangeGap")
  })

  it("rejects a ragged paste, implicit formula changes, self references and unknown addresses", async () => {
    const { plan } = await example()
    const invalid = ["", "a0", "C5", "A2:A3", "Plan!A3", "$A$3", "A02", "XFE1"]
    for (const to of invalid) expect(() => plan("A2", to, fill("n"))).toThrow("rangeInvalid")
    expect(() => plan("A2", "B3", { mode: "paste", input: "Lista\t1\nok" })).toThrow("rangeShape")
    expect(() => plan("B2", "B4", fill("=1+2"))).toThrow("rangeNumber")
    expect(() => plan("B2", "B3", { mode: "formula", input: "=B2+2" })).toThrow("formulaCycle")
    const formulas = plan("D2", "D3", { mode: "formula", input: "=B2*C2" })
    expect(() => plan("C2", "D3", raise, formulas.review)).toThrow("rangeExistingFormula")
    expect(() => plan("C2", "D3", fill("0"), formulas.review)).toThrow("rangeExistingFormula")
    expect(() => plan("D3", "D4", { mode: "paste", input: "=B2\n1" }, formulas.review)).toThrow("rangeExistingFormula")
    expect(() => plan("A2", "A3", fill("_x000d_"))).toThrow("rangeTextSize")
    expect(() => plan("A2", "A3", fill("Norte"))).toThrow("rangeNoEdit")
  })

  it("transforms selected text literally without affecting unselected duplicates or producing executable formulas", async () => {
    const { plan, at } = await example()
    const text = { mode: "text", value: "o", replacement: "$&", action: "replace" } as const
    const result = plan("A3", "A4", text)
    expect(result.changes).toMatchObject([{ address: "A3", before: "Norte", after: "N$&rte" }])
    expect(result.review.value.has(at("A2"))).toBe(false)
    const prefix = plan("A2", "A3", { ...text, action: "prefix", value: "=" })
    expect(prefix.changes[0].after).toBe("=Norte")
    expect(prefix.review.design.formulaCells?.size || 0).toBe(0)
    const spaces = plan("A2", "A3", fill("  ÁRBOL  "))
    const trimmed = plan("A2", "A3", { ...text, action: "trim" }, spaces.review)
    const lower = plan("A2", "A3", { ...text, action: "lower" }, trimmed.review)
    expect(lower.changes.map(c => c.after)).toEqual(["árbol", "árbol"])
    expect(() => plan("A2", "A2", { ...text, replacement: "x".repeat(32767) })).toThrow("rangeTextSize")
  })

  it("limits work before expanding a sparse rectangle, and accepts 1000 cells as a single revision", () => {
    const cell = (row: number): TextBlock => ({
      kind: "number", cell: { col: 1, row, sheet: "Números" }, text: "0", location: "A" + row,
    })
    const doc = { format: "xlsx", blocks: Array.from({ length: 1000 }, (_, i) => cell(1 + i)).concat(cell(1048576)) } as const
    const plan = (end: string) => planRange(doc, indexSheets(doc.blocks), freshReview(), "Números", "A1", end, fill("3"))
    expect(() => plan("A1048576")).toThrow("rangeLarge")
    const thousand = plan("A1000")
    expect(thousand.changes).toHaveLength(1000)
    expect(thousand.review.undo).toHaveLength(1)
    expect(revision(thousand.review, "undo").value.size).toBe(0)
  })
})
