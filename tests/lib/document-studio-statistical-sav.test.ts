import { describe, expect, it } from "vitest"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { statistics } from "@/lib/documents/statistics"

const missing = -Number.MAX_VALUE
function numbers(bytes: Buffer, count: number) {
  return Array.from({ length: count }, (_, index) => bytes.readDoubleLE(bytes.length - (count - index) * 8))
}
async function exportTable(rows: string[][], nominal: number[] = []) {
  const blob = statisticalSav(rows, new Map(nominal.map(i => [i, "nominal"] as const)))
  expect(blob.type).toBe("application/x-spss-sav")
  return Buffer.from(await blob.arrayBuffer())
}

describe("Studio SPSS system file", () => {
  it("writes uncompressed doubles in row order and the same first-use codebook as the reviewed syntax", async () => {
    const rows = [
      ["Árbol", "Nº", "Lugar"],
      ["-0.000", "1", "D'Ávila"],
      ["-0.125", "1.00", "東京"],
      ["", "", "D'Ávila"],
      ["0", "1", ""],
    ]
    const before = JSON.stringify(rows)
    const bytes = await exportTable(rows, [1])
    expect(JSON.stringify(rows)).toBe(before)
    expect(bytes.subarray(0, 4).toString()).toBe("$FL2")
    expect([64, 68, 72, 76, 80].map(offset => bytes.readInt32LE(offset))).toEqual([2, 3, 0, 0, 4])
    expect(bytes.readDoubleLE(84)).toBe(100)
    // First record is numeric, F32.3, with the six UTF-8 bytes of the label.
    expect([176, 180, 184, 188, 192, 196].map(offset => bytes.readInt32LE(offset)))
      .toEqual([2, 0, 1, 0, 0x052003, 0x052003])
    expect(bytes.subarray(200, 208).toString()).toBe("V1      ")
    expect(bytes.readInt32LE(208)).toBe(6)
    expect(bytes.subarray(212, 218).toString()).toBe("Árbol")
    expect(bytes.readInt32LE(220)).toBe(2)
    expect(bytes.readInt32LE(236)).toBe(0x050800)
    for (const text of ["Nº", "D'Ávila", "東京", "V1=v1\tV2=v2\tV3=v3"]) expect(bytes.includes(text)).toBe(true)
    expect(bytes.includes("BEGIN DATA")).toBe(false)
    expect(bytes.readInt32LE(bytes.length - 104)).toBe(999)
    const values = numbers(bytes, 12)
    expect(values).toEqual([-0, 1, 1, -.125, 2, 2, missing, missing, 1, 0, 1, missing])
    const model = statistics(rows, new Map([[1, "nominal"]]))
    expect(values).toEqual(model.cases.flat().map(token => token === "." ? missing : Number(token)))
    expect(numbers(await exportTable(rows), 12)).toEqual([-0, 1, 1, -.125, 1, 2, missing, missing, 1, 0, 1, missing])
  })

  it("keeps literal dots, leading zeros, punctuation and decomposed accents distinct from missing", async () => {
    const levels = [".", "001", "1", "=1+1", "A\u0301", "Á", "👩🏽‍🔬"]
    const rows = [["Nombre", "Vacía"], ...levels.map(value => [value, ""]), ["", ""], [".", ""]]
    const bytes = await exportTable(rows)
    for (const level of levels) expect(bytes.includes(level)).toBe(true)
    expect(numbers(bytes, 18)).toEqual([1, 2, 3, 4, 5, 6, 7, missing, 1].flatMap(code => [code, missing]))
  })

  it("accepts 500 different 120-byte labels and the full 15-digit numeric range", async () => {
    const categories = Array.from({ length: 500 }, (_, i) => "🗺".repeat(29) + String(i).padStart(4, "0"))
    const codes = await exportTable([["ú".repeat(60)], ...categories.map(item => [item])])
    expect(numbers(codes, 500)).toEqual(categories.map((_, i) => i + 1))
    for (const item of [categories[0], categories[499]]) expect(codes.includes(item)).toBe(true)
    const data = await exportTable([["X"], ["999999999999999"], ["0.00000000000001"], ["-99999999999999.9"]])
    expect(numbers(data, 3)).toEqual([999999999999999, 1e-14, -99999999999999.9])
  })

  it("rejects invalid, lossy or over-budget input before offering any file", () => {
    expect(() => statisticalSav([["X", "Y"], ["a"]])).toThrow("invalidTable")
    expect(() => statisticalSav([["A\u0301", "Á"], ["1", "2"]])).toThrow("transferLabels")
    expect(() => statisticalSav([["X"], [" nominal "]])).toThrow("transferLabels")
    expect(() => statisticalSav([["X"], ["\u0000"]])).toThrow("encoding")
    expect(() => statisticalSav([["X"], ["\ud800"]])).toThrow("encoding")
    expect(() => statisticalSav([["X"], ["ú".repeat(61)]])).toThrow("transferLabels")
    expect(() => statisticalSav([["X"], ["0001"]], new Map([[0, "scale"]]))).toThrow("invalidValue")
    expect(() => statisticalSav([["X"], ...Array.from({ length: 501 }, (_, i) => ["n" + i])])).toThrow("transferCodes")
    expect(() => statisticalSav(Array.from({ length: 12_001 }, () => ["X"]))).toThrow("limit")
    expect(() => statisticalSav([Array(65).fill("X"), Array(65).fill("1")])).toThrow("limit")
  })
})
