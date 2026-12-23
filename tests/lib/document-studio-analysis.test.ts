import { describe, expect, it } from "vitest"
import {
  analyzeTable, emptyTablePlan, isPlanned, type Summary, type TablePlan, type TableFilter,
} from "@/lib/documents/table-analysis"
import { delimitedTable, workbookTable } from "@/lib/documents/table-transfer"
import { openDocumentBytes } from "@/lib/documents/studio"

const input = [
  ["Región", "Mes", "Monto", "Tienda"],
  ["Sur", "Ene", "21", "A"],
  ["Norte", "Ene", "-1.2", "001"],
  ["Norte", "Feb", "1.5", "002"],
  ["Sur", "Feb", "3", "A"],
  ["Sur", "Feb", "3", "A"],
  ["Norte", "Mar", "", "003"],
  ["Este", "Mar", "0", "A"],
]
const labels = { measure: "Monto", total: "Total", empty: "Sin dato" }
const run = (changes: Partial<TablePlan>, rows = input) =>
  analyzeTable(rows, { ...emptyTablePlan(), ...changes }, "es", labels)
const summary = (changes: Partial<Summary> = {}): Summary => ({
  operation: "sum", group: 0, across: null, value: 2, totals: false, order: "source", ...changes,
})
const filter = (test: TableFilter["test"], query: string, column = 0) => ({ test, query, column })

describe("local table operations", () => {
  it("leaves the source intact and never aliases output rows", () => {
    const source = input.map(r => [...r])
    expect(isPlanned(emptyTablePlan())).toBe(false)
    const plan = { ...emptyTablePlan(), sort: [{ column: 2, descending: true }] }
    expect(isPlanned(plan)).toBe(true)
    const result = run(plan, source)
    result.rows[0][0] = "Otro"
    result.rows[1][0] = "Cambio"
    expect(source).toEqual(input)
    expect(result.rows.slice(1).map(row => row[2])).toEqual(["21", "3", "3", "1.5", "0", "-1.2", ""])
    expect(run({ sort: [{ column: 2, descending: false }] }).rows.at(-1)?.[2]).toBe("")
  })

  it("uses up to three stable sort keys, keeping complete records together", () => {
    const rows = run({ sort: [
      { column: 0, descending: false }, { column: 2, descending: true }, { column: 3, descending: false },
    ] }).rows
    expect(rows).toEqual([0, 7, 3, 2, 6, 1, 4, 5].map(i => input[i]))
    const sample = [["Id", "Serie"], ["2", "A"], ["001", "B"], ["10", "X"], ["2", "C"]]
    expect(run({ sort: [{ column: 0, descending: false }] }, sample).rows.slice(1).map(r => r[1]))
      .toEqual(["B", "X", "A", "C"])
  })

  it("matches any or all filters, reports duplicates and includes numeric zero", () => {
    const filters = [filter("equals", "sur"), filter("atMost", "3", 2)]
    expect(run({ filters, deduplicate: true })).toMatchObject({
      input: 7, kept: 1, duplicates: 1, rows: [input[0], input[4]],
    })
    expect(run({ filters, matchAny: true }).rows).toEqual([0, 1, 2, 3, 4, 5, 7].map(i => input[i]))
    expect(run({ filters: [filter("blank", "", 2)] }).rows).toEqual([input[0], input[6]])
    expect(run({ filters: [filter("filled", "", 2)] }).kept).toBe(6)
    expect(run({ filters: [filter("above", "3", 2)] }).kept).toBe(1)
    expect(run({ filters: [filter("atLeast", "3", 2)] }).kept).toBe(3)
    expect(run({ filters: [filter("below", "0", 2)] }).kept).toBe(1)
  })

  it("folds case and Unicode composition for text search, keeps accents and exact deduplication", () => {
    const names = [["Nombre"], ["María"], ["MARI\u0301A"], ["Maria"], ["María"]]
    expect(run({ filters: [filter("starts", "marí")], deduplicate: true }, names).kept).toBe(2)
    expect(run({ filters: [filter("contains", "ría")] }, names).kept).toBe(3)
    expect(run({ filters: [filter("different", "maría")] }, names).rows).toEqual([names[0], names[3]])
  })

  it("disables impossible or incomplete queries instead of reusing the previous result", () => {
    expect(() => run({ filters: [filter("equals", "")] })).toThrow("analysisFilter")
    expect(() => run({ filters: [filter("equals", "Oeste")] })).toThrow("analysisEmpty")
    expect(() => run({ filters: [filter("filled", "", 9)] })).toThrow("analysisColumn")
    expect(() => run({ filters: [filter("above", "4,3", 2)] })).toThrow("analysisNumber")
    expect(() => run({ filters: [filter("equals", "ZZ"), filter("below", "2", 3)] })).toThrow("analysisNumber")
    expect(() => run({ sort: [0, 0].map(column => ({ column, descending: false })) })).toThrow("analysisColumn")
    expect(() => run({ filters: Array(4).fill(filter("filled", "", 2)) })).toThrow("analysisFilter")
    expect(() => run({ summary: summary({ group: 1, across: 1 }) })).toThrow("analysisColumn")
    expect(() => run({ summary: summary({ value: 3 }) })).toThrow("analysisNumber")
    expect(() => run({}, [["A", "B"], ["1"]])).toThrow("invalidTable")
  })
})

describe("grouped measures", () => {
  it.each([
    ["count", "3", "3", "1", "7"],
    ["unique", "2", "2", "1", "5"],
    ["sum", "27", "0.3", "0", "27.3"],
    ["average", "9", "0.15", "0", "4.55"],
    ["median", "3", "0.15", "0", "2.25"],
    ["min", "3", "-1.2", "0", "-1.2"],
    ["max", "21", "1.5", "0", "21"],
  ] as const)("computes %s over the contributing records", (operation, sur, norte, este, total) => {
    const output = run({ summary: summary({ operation, totals: true }) })
    expect(output.ignored).toBe(operation === "count" ? 0 : 1)
    expect(output.rows).toEqual([
      ["Región", "Monto"], ["Sur", sur], ["Norte", norte], ["Este", este], ["Total", total],
    ])
  })

  it("builds sparse cross-tabs, orders by the full group aggregate and recomputes totals from source", () => {
    const report = run({ deduplicate: true,
      summary: summary({ across: 1, operation: "average", totals: true, order: "highest" }) })
    expect(report).toMatchObject({ duplicates: 1, kept: 6, ignored: 1 })
    expect(report.rows).toEqual([
      ["Región", "Ene", "Feb", "Mar", "Total"], ["Sur", "21", "3", "", "12"],
      ["Norte", "-1.2", "1.5", "", "0.15"], ["Este", "", "", "0", "0"],
      ["Total", "9.9", "2.25", "0", "4.86"],
    ])
    const noTotals = run({ summary: summary({ across: 1, order: "lowest" }) })
    expect(noTotals.rows.map(row => row[0])).toEqual(["Región", "Este", "Norte", "Sur"])
    expect(noTotals.rows.every(row => row.length === 4)).toBe(true)
    const unique = run({ summary: summary({ operation: "unique", value: 3, totals: true }) })
    expect(unique.rows.at(-1)).toEqual(["Total", "4"])
  })

  it("keeps missing categories separate from literal labels, blanks and spreadsheet zero", () => {
    const data = [["Área", "Tipo", "Número"], ["", "", ""], ["Sin dato", "Sin dato", "0"], ["Total", "Total", "1"]]
    expect(run({ summary: summary({ across: 1, totals: true }) }, data).rows).toEqual([
      ["Área", "Sin dato (2)", "Sin dato", "Total", "Total (2)"],
      ["Sin dato (2)", "", "", "", ""], ["Sin dato", "", "0", "", "0"],
      ["Total", "", "", "1", "1"], ["Total (2)", "", "0", "1", "1"],
    ])
  })

  it("bounds sparse expansion before materialization", () => {
    const data = Array.from({ length: 160 }, (_, i) => ["fila" + i, "tipo" + i, "1"])
    expect(() => run({ summary: summary({ across: 1 }) }, [input[0].slice(0, 3), ...data])).toThrow("analysisSize")
  })

  it("retains decimal sums and rejects an exact total too large for Excel", () => {
    function calculate(...data: string[]) {
      return run({ summary: summary() }, [["Grupo", "Id", "Número"], ...data.map(value => ["A", "", value])]).rows[1][1]
    }
    expect(calculate("0.1", "0.2")).toBe("0.3")
    expect(calculate("-0.1", "0.1")).toBe("0")
    expect(() => calculate("999999999999999", "1")).toThrow("analysisPrecision")
  })
})

it("reopens a new workbook with distinct text labels, literal input and native group amounts", async () => {
  const data = [["Categoría", "Mes", "Valor"], ["1", "A", "2.5"], ["1.0", "A", "-1.5"],
    ["001", "B", "0"], ["=1+1", "A", "0.4"]]
  const report = run({ summary: summary() }, data)
  expect(() => delimitedTable(report.rows, ",")).toThrow("formula")
  const file = await workbookTable(report.rows, { category: true })
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.readAsArrayBuffer(file)
  })
  const reopened = await openDocumentBytes("Resumen.xlsx", bytes)
  expect(reopened.blocks.map(b => [b.kind, b.text])).toEqual([
    ["cell", "Categoría"], ["cell", "Monto"], ["cell", "1"], ["number", "2.5"],
    ["cell", "1.0"], ["number", "-1.5"], ["cell", "001"], ["number", "0"], ["cell", "=1+1"], ["number", "0.4"],
  ])
})

it("rounds repeating and signed measurements only after combining all source data", () => {
  const table = [["G", "Id", "Cantidad"], ["A", "1", "-1"], ["A", "2", "0"], ["A", "3", "0"]]
  expect(run({ summary: summary({ operation: "average" }) }, table).rows[1][1]).toEqual("-0.33333333333333")
  const small = [["G", "Id", "Cantidad"], ["A", "1", "-0.00000000000001"], ["A", "2", "0"]]
  expect(run({ summary: summary({ operation: "median" }) }, small).rows[1][1]).toBe("-0.00000000000001")
})
