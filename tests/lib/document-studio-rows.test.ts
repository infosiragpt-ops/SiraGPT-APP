import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { createWorkbook, singleDraft } from "@/lib/documents/workbook-draft"
import { designReview, editReview, freshReview, hasReviewChanges, revision } from "@/lib/documents/history"
import { indexSheets, pasteSheet, selectAddress } from "@/lib/documents/sheet"
import { editOffice } from "@/lib/documents/office"
import { planFormula } from "@/lib/documents/formula-range"
import { parseSheetRows, planSheetRows, rowsDocument } from "@/lib/documents/sheet-rows"
import { MAX_BLOCKS, type TextBlock, type SheetRow } from "@/lib/documents/model"

async function bytes(blob: Blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

const title = "Sur · Ñ's"
const tab = "xl/worksheets/sheet1.xml"
const main = "xl/workbook.xml"
const input = (sheet = title, text = "Sierra\t10\t0", literal = false) => parseSheetRows(sheet, text, 3, literal)
async function fixture() {
  return bytes(await createWorkbook([
    singleDraft("Lugar,Coste,Total\nCosta,8,=B2*2", title, true),
    singleDraft("Región,Coste,Total\nCosta,8,16", "Norte"),
  ]))
}

async function patch(source: ArrayBuffer, path: string, change: (xml: string) => string) {
  const zip = await JSZip.loadAsync(source)
  const original = await zip.file(path)!.async("string")
  const next = change(original)
  expect(next).not.toBe(original)
  zip.file(path, next)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("appending literal data at the bottom of a visible XLSX rectangle", () => {
  it("reconciles interleaved tabs and edits, propagates explicit formulas and keeps the original immutable", async () => {
    const source = await fixture()
    const old = source.slice(0)
    const doc = await editOffice("xlsx", source)
    expect(doc.sheetAreas?.get(title)).toMatchObject({ width: 3, height: 2, filter: true })
    const additions = [...input(), ...input("Norte", "Sierra,11,22"), ...input(title, "Costa,12,0")]
    const review = freshReview()
    const appended = designReview(review, { ...review.design, sheetRows: additions })
    expect(hasReviewChanges(appended)).toBe(true)
    expect(hasReviewChanges(revision(appended, "undo"))).toBe(false)
    expect(revision(revision(appended, "undo"), "redo").design).toEqual(appended.design)
    const view = rowsDocument(doc, additions)
    const sheets = indexSheets(view.blocks)
    const at = (sheet: string, address: string) => selectAddress(sheets.get(sheet)!, address)!
    expect([at("Norte", "B2"), at(title, "B3"), at("Norte", "B3"), at(title, "B4")]).toEqual([10, 13, 16, 19])
    const updated = editReview(appended, view.blocks, new Map([[10, "9"], [19, "17"], [16, "15"]]))
    const { review: state } = planFormula(view.blocks, sheets, updated, at(title, "C3"), "=B3*2", "C4")
    const result = await bytes(await doc.save(state.value, state.design))
    const checked = await editOffice("xlsx", result)
    const found = Object.fromEntries(checked.blocks.map(b => [b.location, b.text]))
    expect(found).toMatchObject({
      [title + " · C2"]: "=B2*2", [title + " · C3"]: "=B3*2", [title + " · C4"]: "=B4*2", [title + " · B4"]: "17",
      "Norte · B2": "9", "Norte · B3": "15", "Norte · C3": "22",
    })
    const zip = await JSZip.loadAsync(result)
    const sheet = await zip.file(tab)!.async("string")
    expect(sheet).toContain('autoFilter ref="A1:C4"')
    expect(sheet).toContain('dimension ref="A1:C4"')
    expect(await zip.file(main)!.async("string")).toContain('forceFullCalc="1"')
    expect(await zip.file("xl/styles.xml")!.async("string")).toBe(await (await JSZip.loadAsync(source)).file("xl/styles.xml")!.async("string"))
    expect(new Uint8Array(source)).toEqual(new Uint8Array(old))
    expect(doc.blocks).toHaveLength(12)
    await expect(doc.save(new Map())).rejects.toThrow("noContent")
  })

  it("preserves quoted, empty and executable-looking values as literal text, plus opt-in text columns", async () => {
    const doc = await editOffice("xlsx", await fixture())
    const sheetRows = [
      ...input(title, '"a"\t\t=1+2\r\n+1\t-3.40\t00142\n"Text\t& <b>\r\nx"\t@SUM(B2)\t1234567890123456'),
      ...input("Norte", "18,19,0", true),
    ]
    const copy = await editOffice("xlsx", await bytes(await doc.save(new Map(), { marks: new Map(), sheetRows })))
    const after = (sheet: string) => copy.blocks.filter(b => b.cell!.sheet === sheet && b.cell!.row > 2)
    expect(after(title).map(b => b.text)).toEqual(["a", "", "=1+2", "+1", "-3.40", "00142", "Text\t& <b>\nx", "@SUM(B2)", "1234567890123456"])
    expect(after(title).filter(b => b.kind !== "cell").map(b => b.text)).toEqual(["-3.40"])
    expect(after("Norte").map(b => b.kind)).toEqual(["cell", "cell", "cell"])
  })
})

describe("row extension boundaries", () => {
  it.each([
    ["worksheet protection", tab, "</sheetData>", "</sheetData><sheetProtection/>"],
    ["hidden sheet", main, 'state="visible"', 'state="veryHidden"'],
    ["hidden column", tab, '<col min="1"', '<col hidden="1" min="1"'],
    ["hidden row", tab, '<row r="2"', '<row r="2" hidden="true"'],
    ["zero height", tab, '<row r="2"', '<row r="2" ht="0"'],
    ["default hidden", tab, '<sheetFormatPr ', '<sheetFormatPr zeroHeight="1" '],
    ["merged cells", tab, "</sheetData>", '</sheetData><mergeCells><mergeCell ref="A2:B2"/></mergeCells>'],
    ["data validation", tab, "</sheetData>", '</sheetData><dataValidations><dataValidation sqref="D4"/></dataValidations>'],
    ["table", tab, "</sheetData>", "</sheetData><tableParts/>"],
    ["out-of-range dimension", tab, 'dimension ref="A1:C2"', 'dimension ref="A1:C3"'],
    ["external structure", tab, "</sheetData>", "</sheetData><extLst/>"],
    ["filter criteria", tab, '<autoFilter ref="A1:C2"/>', '<autoFilter ref="A1:C2"><filterColumn colId="1"/></autoFilter>'],
    ["hidden result", tab, '<c r="B2"', '<c r="B2" vm="1"'],
    ["named range", main, "</sheets>", '</sheets><definedNames><definedName name="Costs">Norte!$B$2</definedName></definedNames>'],
    ["sparse sheet", tab, 'r="B2"', 'r="D2"'],
  ])("disables append for %s and refuses a manually injected change", async (_, path, match, replacement) => {
    const doc = await editOffice("xlsx", await patch(await fixture(), path, xml => xml.replace(match, replacement)))
    expect(doc.sheetAreas?.get(title)).toBeUndefined()
    await expect(doc.save(new Map(), { marks: new Map(), sheetRows: input() })).rejects.toThrow("protected")
  })

  it("updates the exact hidden local database used by Excel filters and rejects ambiguous names", async () => {
    const ref = "'Sur · Ñ''s'!$A$1:$C$2"
    const source = await patch(await fixture(), main, xml => xml.replace("</sheets>",
      '</sheets><definedNames><definedName name="_xlnm._FilterDatabase" hidden="1" localSheetId="0">' + ref + '</definedName></definedNames>'))
    const doc = await editOffice("xlsx", source)
    expect(doc.sheetAreas?.get(title)?.database).toBe(true)
    const output = await bytes(await doc.save(new Map(), { marks: new Map(), sheetRows: input() }))
    const xml = await (await JSZip.loadAsync(output)).file(main)!.async("string")
    expect(xml).toContain("'Sur · Ñ''s'!$A$1:$C$3")
    const mismatch = await editOffice("xlsx", await patch(source, main, xml => xml.replace(ref, "Norte!$A$1:$C$2")))
    expect(mismatch.sheetAreas?.has(title)).toBe(false)
  })

  it("makes an added series available to native charts while retaining pre-existing ranges", async () => {
    const doc = await editOffice("xlsx", await fixture())
    const result = await bytes(await doc.save(new Map([[13, "41"]]), {
      marks: new Map(), sheetRows: input(), chart: { sheet: title, title: "Costes", kind: "column", range: "A1:B3" },
    }))
    const zip = await JSZip.loadAsync(result)
    const chart = await zip.file("xl/charts/chart1.xml")!.async("string")
    expect(chart).toContain("$B$2:$B$3")
    expect(chart).toContain(">41<")
    const next = await editOffice("xlsx", result)
    const after = await bytes(await next.save(new Map(), { marks: new Map(), sheetRows: input() }))
    expect(await (await JSZip.loadAsync(after)).file("xl/charts/chart1.xml")!.async("string")).toEqual(chart)
  })

  it("rejects ragged inputs, formula cycles, unsupported escapes and stale coordinates without touching the source", async () => {
    const doc = await editOffice("xlsx", await fixture())
    const marks = new Map()
    expect(() => input(title, "a,b,c\nx,y")).toThrow("invalidTable")
    expect(() => input(title, "1,2,3\n".repeat(501))).toThrow("limit")
    expect(() => input(title, '1\t"open\t3')).toThrow("invalidTable")
    const sheet = indexSheets(doc.blocks).get(title)!
    expect(() => pasteSheet(doc, sheet, 3, freshReview(), "a\nb")).toThrow("missingCell")
    const design = (sheetRows: SheetRow[]) => ({ sheetRows, marks })
    await expect(doc.save(new Map(), design(input("Does not exist")))).rejects.toThrow("protected")
    await expect(doc.save(new Map(), design([{ sheet: title, literal: true, values: ["only"] }]))).rejects.toThrow("invalidTable")
    await expect(doc.save(new Map(), design(input(title, "_x0009_\t0\t1")))).rejects.toThrow("encoding")
    await expect(doc.save(new Map([[12, "_x0041_"]]), design(input()))).rejects.toThrow("encoding")
    await expect(doc.save(new Map([[14, "=C3"]]), { ...design(input()), formulaCells: new Set([14]) })).rejects.toThrow("formulaCycle")
    await expect(doc.save(new Map([[14, "=B3"]]), design(input()))).rejects.toThrow("invalidValue")
    await expect(doc.save(new Map([[16, "0"]]), design(input()))).rejects.toThrow()
    const limit = new Array<TextBlock>(MAX_BLOCKS).fill(doc.blocks[0])
    expect(() => planSheetRows(limit, doc.sheetAreas, input())).toThrow("limit")
    expect((await editOffice("xlsx", await bytes(await doc.save(new Map(), design(input()))))).blocks).toHaveLength(15)
  })
})
