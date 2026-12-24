import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { editReview, freshReview, revision } from "@/lib/documents/history"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"
import { study } from "@/lib/documents/statistical-study"

// Synthetic fixture from pyreadstat 1.3.6 write_sav(row_compress=True).
// Nine cases and three variables, with a nominal dictionary and two F32 scales.
const fixture = readFileSync("tests/fixtures/studio-sav-compressed.sav")
const data = 601
const file = (bytes: Uint8Array = fixture) => new File([Uint8Array.from(bytes)], "prueba.sav")
const reopen = (blob: Blob) => openStudioSav(new File([blob], "copia.sav"))

describe("numeric row-compressed SAV", () => {
  it("edits cases across instruction types, protects the header and preserves every dictionary byte", async () => {
    const original = file()
    const copy = await openStudioSav(original)
    expect(copy.sav?.map(field => [field.compressed?.name, field.compressed?.width, field.decimals])).toEqual([
      ["ingreso", 32, 3], ["zona", 8, 0], ["peso_extra", 32, 2],
    ])
    expect(copy.blocks.slice(0, 9).map(c => c.text)).toEqual([
      "Ingreso neto", "Zona", "Peso □", "0", "Árbol", "1.25", "", "Ñandú", "1.25",
    ])
    expect(copy.blocks.slice(0, 3).every(c => c.protectedText)).toBe(true)
    expect(copy.blocks[4].choice?.labels).toEqual(["Árbol", "Ñandú"])
    const edits = new Map([[3, "152.25"], [4, "Ñandú"], [5, ""], [6, "-0"], [7, ""], [8, "151"], [27, "0"]])
    const reviewed = editReview(freshReview(), copy.blocks, edits)
    const undo = revision(reviewed, "undo")
    expect(undo.value.size).toBe(0)
    expect(revision(undo, "redo").value).toEqual(edits)
    const saved = await copy.save(reviewed.value)
    const bytes = Buffer.from(await saved.arrayBuffer())
    expect(bytes.subarray(0, data)).toEqual(fixture.subarray(0, data))
    expect([...bytes.subarray(data, data + 8)]).toEqual([253, 102, 255, 0, 0, 0, 0, 0])
    expect(bytes.readDoubleLE(data + 8)).toBe(152.25)
    expect([...bytes.subarray(data + 16, data + 19)]).toEqual([253, 255, 251])
    expect(bytes.readDoubleLE(data + 24)).toBe(-0)
    const imported = await reopen(saved)
    expect(imported.sav).toEqual(copy.sav)
    expect(imported.blocks.map(c => c.text)).toEqual(copy.blocks.map((c, i) => edits.get(i) ?? c.text))
    expect(imported.savStudy!(new Map())).toEqual(copy.savStudy!(edits))
    const reverted = await imported.save(new Map([...edits.keys()].map(i => [i, copy.blocks[i].text])))
    expect(Buffer.from(await reverted.arrayBuffer())).toEqual(fixture)
    expect(Buffer.from(await original.arrayBuffer())).toEqual(fixture)
  })

  it("keeps unused categories, numeric codes, missing values and original variable names in analyses", async () => {
    const copy = await openStudioSav(file())
    const edits = new Map([[4, "Ñandú"], [13, ""], [16, ""], [19, ""], [28, "Ñandú"]])
    const data = copy.savStudy!(edits)
    expect(data.variables.map(v => v.name)).toEqual(["ingreso", "zona", "peso_extra"])
    expect(data.variables[1].categories).toEqual(["Árbol", "Ñandú"])
    expect(data.cases.map(row => row[1])).toEqual(["2", "2", "2", ".", ".", ".", ".", "2", "2"])
    expect(study(data, { first: 1 })).toMatchObject({ mode: "frequencies", valid: 5, omitted: 4 })
    const saved = await reopen(await copy.save(edits))
    expect(saved.savStudy!(new Map())).toEqual(data)
    expect(saved.blocks[4].choice?.labels).toEqual(["Árbol", "Ñandú"])
    expect(copy.blocks[4].text).toBe("Árbol")
  })

  it("retains full eight-code groups and rejects nonzero padding even across case boundaries", async () => {
    const row = Array.from({ length: 8 }, (_, i) => String(i + 1))
    const raw = await statisticalSav([row.map(n => "Col" + n), row, row]).arrayBuffer()
    const header = Buffer.from(raw.slice(0, -128))
    header.writeInt32LE(1, 72)
    const codes = Buffer.from([101, 102, 103, 104, 105, 106, 107, 108])
    const end = Buffer.from([252, 0, 0, 0, 0, 0, 0, 0])
    const bytes = Buffer.concat([header, codes, Buffer.alloc(8), codes, end])
    const copy = await openStudioSav(file(bytes))
    const saved = await reopen(await copy.save(new Map([[15, "-100"], [16, "152"]])))
    expect(saved.blocks.slice(14, 18).map(c => c.text)).toEqual(["7", "-100", "152", "2"])
    bytes[header.length + 8] = 255
    await expect(openStudioSav(file(bytes))).rejects.toThrow("savUnsupported")
  })

  it("makes invalid reviews fail identically for analysis and export and rejects semantic no-ops", async () => {
    const bytes = Buffer.from(fixture)
    for (const offset of [192, 196]) bytes.writeInt32LE(0x050703, offset) // -100.000 cannot fit in F7.3
    await expect(openStudioSav(file(bytes))).rejects.toThrow("savUnsupported")
    for (const offset of [192, 196]) bytes.writeInt32LE(0x050803, offset) // F8.3
    const copy = await openStudioSav(file(bytes))
    for (const [position, value] of [[3, "12.1234"], [3, "10000"], [3, "-1000"], [4, "2"], [5, "1e5"]] as const) {
      const edits = new Map([[27, "50"], [position, value]])
      await expect(copy.save(edits)).rejects.toThrow("savValue")
      expect(() => copy.savStudy!(edits)).toThrow("savValue")
    }
    await expect(copy.save(new Map([[0, "Title"]]))).rejects.toThrow("protected")
    await expect(copy.save(new Map([[3, "0.000"]]))).rejects.toThrow("noContent")
    expect(copy.blocks[27].text).toBe("77.09")
  })

  it("rejects unrepresentable dictionaries, formats, codebooks and malformed input before enabling edits", async () => {
    const reject = (bytes: Buffer) => expect(openStudioSav(file(bytes))).rejects.toThrow("savUnsupported")
    // Magic, layout, width, compression, weight, case limits, strings, custom missing values,
    // divergent formats, ambiguous binding, incompatible encoding, levels, extension and count.
    for (const [offset, n] of [[64, 3], [68, 65], [72, 2], [76, 2], [80, 4000], [180, 8], [188, 1],
      [192, 0x140803], [352, 2], [356, 3], [404, 1252], [464, 0], [476, 2], [504, 15], [585, 10]]) {
      const bytes = Buffer.from(fixture)
      bytes.writeInt32LE(n, offset)
      await reject(bytes)
    }
    // Bias, non-contiguous value labels, missing sentinel, loss of precision or malformed raw value.
    for (const [offset, n] of [[84, 0], [316, 0], [332, 3], [424, 0], [609, 1.234], [609, -Number.MAX_VALUE],
      [609, NaN], [609, Infinity]]) {
      const bytes = Buffer.from(fixture)
      bytes.writeDoubleLE(n, offset)
      await reject(bytes)
    }
    // Bad UTF-8, inconsistent aliases, reserved instructions, unknown category, early or absent EOF.
    for (const [offset, code] of [[3, 51], [325, 255], [516, 90], [601, 254], [601, 0], [602, 100], [602, 103],
      [604, 252], [732, 0], [733, 1]]) {
      const bytes = Buffer.from(fixture)
      bytes[offset] = code
      await reject(bytes)
    }
    await reject(fixture.subarray(0, -1))
    await reject(Buffer.concat([fixture, Buffer.alloc(8)]))
  })
})
