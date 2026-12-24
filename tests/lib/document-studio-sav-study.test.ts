import { describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"
import { study } from "@/lib/documents/statistical-study"
import { studySheets, studyWorkbook } from "@/lib/documents/statistical-report"

const rows = [
  ["Sede", "Importe", "Clave", "Reserva", "Doble"],
  ["Lima", "4.12", "001", "", "8.24"],
  ["Sur", "8.24", "1", "", "16.48"],
  ["Sur", "", "001", "", ""],
  ["", "2.10", "=1+1", "", "4.20"],
]
const file = () => new File([statisticalSav(rows)], "tabla.sav")

describe("analysis of a reopened Studio SAV", () => {
  it("preserves the original dictionary across swaps and category loss while including pending case edits", async () => {
    const input = file()
    const original = await input.arrayBuffer()
    const copy = await openStudioSav(input)
    const data = copy.savStudy!
    const saved = data(new Map())
    expect(saved.cases[0]).toEqual(["1", "4.12", "1", ".", "8.24"])
    const swap = data(new Map([[5, "Sur"], [10, "Lima"]]))
    expect(swap.cases.map(row => row[0])).toEqual(["2", "1", "2", "."])
    const changes = new Map([[5, "Sur"], [6, "6.00"]])
    const review = data(changes)
    expect(review.cases.map(row => row[0])).toEqual(["2", "2", "2", "."])
    expect(review.variables[0].categories).toEqual(["Lima", "Sur"])
    expect(review.variables[1]).toMatchObject({ name: "v2", measure: "scale", decimals: 2 })
    expect(review.variables[2].categories).toEqual(["001", "1", "=1+1"])
    expect(Object.isFrozen(review.variables[0].categories)).toBe(true)
    const result = study(review, { first: 0, second: 1 })
    expect(result).toMatchObject({
      mode: "groups", valid: 2, omitted: 2, groups: [{ category: "Sur", count: 2, mean: 7.12 }],
    })
    const report = studySheets(review, result, true)
    expect(report.at(-1)!.rows.slice(1)).toEqual([
      ["v1", "Sede", "Nominal", 1, "Lima"], ["v1", "Sede", "Nominal", 2, "Sur"],
      ["v2", "Importe", "Escala", null, null],
    ])
    const edited = await copy.save(changes)
    const reopened = await openStudioSav(new File([edited], "revisada.sav"))
    expect(reopened.savStudy!(new Map())).toEqual(review)
    expect(data(new Map())).toEqual(saved)
    expect(Buffer.from(await input.arrayBuffer())).toEqual(Buffer.from(original))
  })

  it("writes only selected variables, keeping formula-like nominal labels and numeric-looking identifiers literal", async () => {
    const copy = await openStudioSav(file())
    const data = copy.savStudy!(new Map())
    const result = study(data, { first: 2 })
    expect(result).toMatchObject({ mode: "frequencies", valid: 4, omitted: 0 })
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(await (await studyWorkbook(data, result, false)).arrayBuffer())
    expect(book.worksheets.map(item => item.name)).toEqual(["Summary", "Results", "Cases", "Dictionary"])
    expect(book.getWorksheet("Cases")!.getCell("C2").value).toBe("001")
    expect(book.getWorksheet("Cases")!.getCell("C5").value).toBe("=1+1")
    expect(book.getWorksheet("Dictionary")!.getCell("E4").value).toBe("=1+1")
    expect(book.getWorksheet("Dictionary")!.rowCount).toBe(4)
    expect(JSON.stringify(book.worksheets.map(sheet => sheet.getSheetValues()))).not.toContain("Lima")
  }, 15_000)

  it("keeps missing cases out of calculations and labels undefined and oversized analyses", async () => {
    const copy = await openStudioSav(file())
    const data = copy.savStudy!(new Map())
    expect(study(data, { first: 3 })).toMatchObject({ mode: "empty", valid: 0, omitted: 4 })
    expect(study(data, { first: 1, second: 4 })).toMatchObject({ mode: "linear", valid: 3, slope: 2, r: 1 })
    const constant = copy.savStudy!(new Map([[6, "1"], [11, "1"], [21, "1"]]))
    expect(study(constant, { first: 1, second: 4 })).toMatchObject({ mode: "linear", r: null, slope: null })
    const many = [["X", "Y"], ...Array.from({ length: 32 }, (_, i) => ["x" + i, "y" + i])]
    const wide = await openStudioSav(new File([statisticalSav(many)], "cross.sav"))
    expect(() => study(wide.savStudy!(new Map()), { first: 0, second: 1 })).toThrow("studySize")
  })

  it("rejects invalid reviews for analysis under the same rules as saving the copy", async () => {
    const copy = await openStudioSav(file())
    for (const [index, value, reason] of [
      [0, "Título", "protected"], [5, "Otra", "savValue"], [6, "1.001", "savValue"],
      [6, "=1+1", "savValue"], [8, "A", "protected"], [42, "2", "invalid"],
    ] as const) {
      const changes = new Map([[index, value]])
      expect(() => copy.savStudy!(changes)).toThrow(reason)
      await expect(copy.save(changes)).rejects.toThrow(reason)
    }
  })
})
