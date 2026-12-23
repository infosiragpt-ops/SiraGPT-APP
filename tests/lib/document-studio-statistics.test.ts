import { describe, expect, it } from "vitest"
import { studySheets, studyView, studyWorkbook } from "@/lib/documents/statistical-report"
import { statistics } from "@/lib/documents/statistics"
import { study, scatter } from "@/lib/documents/statistical-study"

const rows = [
  ["Región", "Turno", "X", "Y"],
  ["Sur", "Día", "1", "7"],
  ["Norte", "Día", "3", "3"],
  ["Sur", "Noche", "4", "1"],
  ["Sur", "Día", "6", "-3"],
  ["Norte", "Noche", "", "500"],
  ["", "Noche", "100", ""],
  ["Centro", "", "", ""],
]
const data = statistics(rows)

describe("reproducible SPSS analysis", () => {
  it("counts actual selected cases, keeping numeric and categorical missingness separate", () => {
    const result = study(data, { first: 2 })
    expect(result).toMatchObject({ valid: 5, omitted: 2, mode: "scale", columns: [2] })
    if (result.mode !== "scale") throw new Error()
    expect(result.sample).toMatchObject({ count: 5, mean: 22.8, median: 4, min: 1, max: 100 })
    expect(result.sample.sd).toBeCloseTo(Math.sqrt((1 + 9 + 16 + 36 + 10000 - 114 ** 2 / 5) / 4), 12)
    expect(result.commands).toContain("FREQUENCIES VARIABLES=v3")
    expect(result.commands).toContain("MEDIAN")
    const freq = study(data, { first: 0 })
    expect(freq).toMatchObject({ mode: "frequencies", valid: 6, omitted: 1, frequencies: [
      { category: "Sur", count: 3, percent: 50 }, { category: "Norte", count: 2 }, { category: "Centro", count: 1 },
    ] })
    expect(freq.commands).toContain("FREQUENCIES VARIABLES=v1")
  })

  it("compares groups in codebook order, omitting incomplete observations from means", () => {
    for (const [first, second] of [[0, 2], [2, 0]]) {
      const report = study(data, { first, second })
      expect(report).toMatchObject({ mode: "groups", valid: 4, omitted: 3, groups: [
        { category: "Sur", count: 3, median: 4, min: 1, max: 6 },
        { category: "Norte", count: 1, mean: 3, sd: null },
      ] })
      expect(report.commands).toContain("MEANS TABLES=v3 BY v1")
    }
  })

  it("regresses Y on X only on complete pairs and preserves the chosen order", () => {
    const fit = study(data, { first: 2, second: 3 })
    expect(fit).toMatchObject({ mode: "linear", valid: 4, omitted: 3, r: -1, r2: 1, slope: -2, intercept: 9 })
    expect(fit.commands).toContain("CORRELATIONS")
    expect(fit.commands).toMatch(/DEPENDENT v4\s+\/METHOD=ENTER v3/)
    const reverse = study(data, { first: 3, second: 2 })
    expect(reverse).toMatchObject({ r: -1, r2: 1, slope: -.5, intercept: 4.5 })
    expect(reverse.commands).toMatch(/DEPENDENT v3\s+\/METHOD=ENTER v4/)
  })

  it("shows observed zeros, valid margins and sparse-cell warnings for cross-tabs", () => {
    const table = study(data, { first: 0, second: 1 })
    expect(table).toMatchObject({ mode: "cross", valid: 5, omitted: 2, df: 1, smallExpected: 4 })
    if (table.mode !== "cross") throw new Error()
    expect(table.cells).toHaveLength(4)
    expect(table.cells[0]).toMatchObject({ row: "Sur", column: "Día", count: 2, expected: 1.8 })
    expect(table.cells[0].rowPercent).toBeCloseTo(200 / 3)
    expect(table.chi2).toBeCloseTo(5 / 36, 12)
    expect(table.cramer).toBeCloseTo(1 / 6, 12)
    expect(table.commands).toContain("CROSSTABS")
    const paired = statistics([["A", "B"], ["a", "x"], ["a", "x"], ["b", "y"]])
    const withZero = study(paired, { first: 0, second: 1 })
    expect(withZero).toMatchObject({ cramer: 1, cells: [{ count: 2 }, { count: 0 }, { count: 0 }, { count: 1 }] })
  })

  it("preserves variation in large offsets, and returns no fabricated zero for an undefined coefficient", () => {
    const offset = statistics([["x", "y"], ["999999999999990", "1"], ["999999999999991", "2"], ["999999999999992", "3"]])
    expect(study(offset, { first: 0, second: 1 })).toMatchObject({ r: 1, slope: 1, intercept: -999999999999989 })
    const fixed = statistics([["x", "y"], ["3", "1"], ["3", "2"], ["3", "3"]])
    const flat = study(fixed, { first: 0, second: 1 })
    expect(flat).toMatchObject({ r: null, r2: null, slope: null, intercept: null })
    expect(flat.commands).not.toContain("REGRESSION")
    expect(study(fixed, { first: 1, second: 0 })).toMatchObject({ r: null, slope: 0, intercept: 3 })
    const empty = statistics([["a", "b"], ["1", ""], ["", "2"]])
    expect(study(empty, { first: 0, second: 1 })).toMatchObject({ mode: "empty", valid: 0, omitted: 2, commands: "" })
  })

  it("never interpolates raw labels in commands and bounds selected axes and table size", () => {
    const coded = statistics([["'; EXECUTE.", "b"], ["'quote'", "1"], ["RUN.", "-1"]])
    const result = study(coded, { first: 0, second: 1 })
    expect(result.commands).not.toMatch(/'|RUN|EXECUTE/)
    expect(result.commands).toContain("v2 BY v1")
    expect(() => study(coded, { first: 1, second: 1 })).toThrow("analysisColumn")
    expect(() => study(coded, { first: 0, second: -1 })).toThrow("analysisColumn")
    expect(() => study(coded, { first: NaN })).toThrow("analysisColumn")
    expect(() => study(coded, { first: 0, second: 2 })).toThrow("analysisColumn")
    const large = statistics([["a", "b"], ...Array.from({ length: 100 }, (_, i) => ["X" + i, "Y" + i])])
    expect(() => study(large, { first: 0, second: 1 })).toThrow("studySize")
    expect(study(large, { first: 0 })).toMatchObject({ valid: 100 })
  })
})

describe("statistical workbook snapshots", () => {
  it("retains only the chosen columns, flags omitted rows, and never promotes a category to a formula", async () => {
    const input = statistics([["Organización", "Total", "Solo para revisión"], ["=SUM(2,3)", "3", "otro dato"],
      ["001", "", "descartar"], ["001", "2", "descartar"], ["001", "6", "descartar"]])
    const grouped = study(input, { first: 0, second: 1 })
    const sheets = studySheets(input, grouped, true)
    expect(sheets.map(s => s.name)).toEqual(["Resumen", "Resultados", "Casos", "Diccionario"])
    expect(sheets[2].rows.slice(1, 3)).toEqual([[1, "Incluido", "=SUM(2,3)", 3], [2, "Excluido", "001", null]])
    expect(JSON.stringify(sheets)).not.toMatch(/revisión|descartar|otro dato/)
    const blob = await studyWorkbook(input, grouped, true)
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      reader.readAsArrayBuffer(blob)
    })
    const { default: ExcelJS } = await import("exceljs")
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(bytes)
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(sheets.map(s => s.name))
    for (const sheet of book.worksheets) {
      expect(sheet.autoFilter).toBeTruthy()
      sheet.eachRow(row => row.eachCell(cell => expect(cell.type).not.toBe(ExcelJS.ValueType.Formula)))
    }
    const cases = book.getWorksheet("Casos")!
    expect(cases.getCell("C2").value).toBe("=SUM(2,3)")
    expect(cases.getCell("C3").value).toBe("001")
    expect(cases.getCell("D3").value).toBeNull()
    expect(book.getWorksheet("Resultados")!.getCell("C3").value).toBe(4)
  })

  it("includes limitations next to results, in both languages", () => {
    const cross = study(data, { first: 0, second: 1 })
    expect(studyView(data, cross, true).notes.join(" ")).toContain("menores que 5")
    expect(studyView(data, cross, false).notes.join(" ")).toContain("below 5")
    expect(studySheets(data, cross, false)[1].rows).toHaveLength(5)
    const constant = statistics([["X", "Y"], ["2", "1"], ["2", "2"]])
    const fit = study(constant, { first: 0, second: 1 })
    expect(studyView(constant, fit, false).notes.join(" ")).toContain("Undefined")
    expect(fit.commands).toContain("DESCRIPTIVES")
    const two = statistics([["X", "Y"], ["1", "1"], ["2", "2"]])
    expect(studyView(two, study(two, { first: 0, second: 1 }), true).notes.join(" ")).toContain("dos pares")
  })
})

it("plots only complete cases, preserving original case numbers and coordinates within large offsets", () => {
  const sample = statistics([["x", "y"], ["-0.10", "999999999999999"], ["", "0"],
    ["0.00", "999999999999998"], ["0.10", "999999999999997"]])
  const fit = study(sample, { first: 0, second: 1 })
  if (fit.mode !== "linear") throw new Error()
  expect(scatter(sample, fit)).toMatchObject({ start: 1, end: 0, points: [
    { index: 1, x: 0, y: 1 }, { index: 3, x: .5, y: .5, first: "0.00" }, { index: 4, x: 1, y: 0 },
  ] })
})
