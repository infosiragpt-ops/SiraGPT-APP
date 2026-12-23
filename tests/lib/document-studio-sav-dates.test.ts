import { describe, expect, it } from "vitest"
import { statistics } from "@/lib/documents/statistics"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"
import { study } from "@/lib/documents/statistical-study"
import { studySheets } from "@/lib/documents/statistical-report"

const rows = [
  ["Inicio", "Fin", "Persona", "Valor"],
  ["2024-02-28", "2024-03-01", "A", "1.25"],
  ["2024-03-01", "2024-02-29", "A", ""],
  ["2024-01-01", "2024-01-01", "B", "-0"],
  ["", "2024-02-29", "B", "4"],
]
const columns = new Set([0, 1])
const original = () => statisticalSav(rows, new Map(), columns)
const reopen = (blob: Blob) => openStudioSav(new File([blob], "periodos.sav"))

describe("calendar columns in uncompressed numeric SAV", () => {
  it("writes whole days and a native SDATE10 display without recoding a date as a category", async () => {
    const data = statistics(rows, undefined, columns)
    expect(data.variables[0]).toMatchObject({ isDate: true, measure: "scale", missing: 1, categories: [] })
    expect(data.cases[2]).toEqual(["13923446400", "13923446400", "2", "-0"])
    expect(data.cases[3][0]).toBe(".")
    expect(data.text).toContain("FORMATS v1 (SDATE10).")
    expect(data.text).toContain("VARIABLE LEVEL v2 (SCALE).")
    expect(data.text).not.toContain("VALUE LABELS v1")
    expect(data.text).toContain("VALUE LABELS v3")
    const buf = new DataView(await original().arrayBuffer())
    expect(buf.getInt32(192, true)).toBe(0x270a00)
    expect(buf.getInt32(196, true)).toBe(0x270a00)
    expect(buf.getFloat64(buf.byteLength - 64, true)).toBe(13923446400)
    const asLabels = statistics(rows)
    expect(asLabels.variables[0].measure).toBe("nominal")
    expect(asLabels.text).not.toContain("SDATE10")
  })

  it("edits a date in-place, preserving all other case bytes, names, category labels and the original", async () => {
    const input = original()
    const a = new Uint8Array(await input.arrayBuffer())
    const editor = await reopen(input)
    expect(editor.blocks.map(cell => cell.text)).toEqual(rows.flat())
    expect(editor.sav?.[0]).toMatchObject({ measure: "scale", isDate: true, labels: [] })
    expect(editor.blocks[4].choice).toBeUndefined()
    expect(editor.blocks[4].protectedText).toBeFalsy()
    const edits = new Map([[4, "2024-02-29"], [5, ""], [16, "2000-02-29"]])
    const result = await editor.save(edits)
    const b = new Uint8Array(await result.arrayBuffer())
    const expected = rows.flat().map((text, i) => edits.get(i) ?? text)
    expect((await reopen(result)).blocks.map(cell => cell.text)).toEqual(expected)
    expect((await reopen(input)).blocks.map(cell => cell.text)).toEqual(rows.flat())
    expect(b.length).toBe(a.length)
    const start = a.length - 128
    const changed = new Set([...b.keys()].filter(i => a[i] !== b[i]).map(i => Math.floor((i - start) / 8)))
    expect([...changed]).toEqual([0, 1, 12])
    expect(editor.savStudy!(edits).cases[0][1]).toBe(".")
    expect(editor.savStudy!(edits).cases[3][0]).toBe("13171161600")
  })

  it.each(["2024-2-01", "2023-02-29", "1900-02-29", "2100-02-29", "2024-02-31", "2024-02-29 00:00",
    "2024-01-01Z", "1582-10-13", "2024-02-01\n", " 2024-02-01", "0", "13923446400", "-1", "12/31/24"])(
    "rejects %j at export, edit and analysis", async value => {
      expect(() => statisticalSav([["Día"], [value]], undefined, new Set([0]))).toThrow()
      const editor = await reopen(original())
      const edits = new Map([[4, value]])
      await expect(editor.save(edits)).rejects.toThrow()
      expect(() => editor.savStudy!(edits)).toThrow()
    },
  )

  it("refuses dictionary conflicts, unknown columns and dates containing a time of day", async () => {
    expect(() => statistics(rows, new Map([[0, "nominal"]]), columns)).toThrow()
    expect(() => statistics(rows, undefined, new Set([5]))).toThrow()
    for (const value of [0.125, 13923446401, 1e16, NaN]) {
      const buf = await original().arrayBuffer()
      new DataView(buf).setFloat64(buf.byteLength - 128, value, true)
      await expect(reopen(new Blob([buf]))).rejects.toThrow()
    }
  })

  it("uses complete pairs, counts leap days, keeps signed intervals and shows dates in the Excel report", async () => {
    const data = statistics(rows, undefined, columns)
    const window = study(data, { first: 0 })
    expect(window).toMatchObject({ mode: "calendar", valid: 3, omitted: 1, firstDay: "2024-01-01", lastDay: "2024-03-01", days: 60 })
    const interval = study(data, { first: 0, second: 1 })
    expect(interval).toMatchObject({ mode: "interval", valid: 3, omitted: 1, sample: { count: 3, min: -1, max: 2, median: 0, mean: 1 / 3 } })
    expect(interval.commands).toContain("(v2 - v1) / 86400")
    expect(study(data, { first: 1, second: 0 })).toMatchObject({ sample: { min: -2, max: 1 } })
    expect(studySheets(data, interval, true)[2].rows.slice(1).map(row => row.slice(2))).toEqual([
      ["2024-02-28", "2024-03-01", 2], ["2024-03-01", "2024-02-29", -1],
      ["2024-01-01", "2024-01-01", 0], [null, "2024-02-29", null],
    ])
    expect(() => study(data, { first: 0, second: 2 })).toThrow()
    expect(() => study(data, { first: 3, second: 0 })).toThrow()
    const copy = await reopen(original())
    expect(study(copy.savStudy!(new Map()), { first: 0, second: 1 })).toEqual(interval)
  })
})
