import { describe, expect, it } from "vitest"
import { editReview, freshReview, revision } from "@/lib/documents/history"
import { OPEN_EXTENSIONS, WRITE_FORMATS } from "@/lib/documents/model"
import { openDocument } from "@/lib/documents/studio"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"

const rows = [
  ["Lugar", "Clase", "Peso", "Vacío"],
  ["Árbol", "1.00", "0.75", ""],
  ["Ñandú", "1", "-0", ""],
  ["=1+1", "1.00", "", ""],
]
const original = () => new File([statisticalSav(rows, new Map([[1, "nominal"]]))], "Tabla.SAV")
const reopen = (blob: Blob) => openStudioSav(new File([blob], "copia.sav"))

describe("bounded local SAV copies", () => {
  it("keeps local SAV separate from freeform creation and attachment imports", async () => {
    expect(WRITE_FORMATS).toHaveLength(48)
    expect(OPEN_EXTENSIONS).not.toContain(".sav")
    await expect(openDocument(original())).rejects.toThrow("unsupported")
    const copy = await openStudioSav(original())
    expect(copy.format).toBe("sav")
    expect(copy.blocks.map(cell => cell.text)).toEqual(rows.flat())
    expect(copy.blocks[0]).toMatchObject({ location: "A1", protectedText: true })
    expect(copy.blocks[7]).toMatchObject({ location: "D2", protectedText: true })
    expect(copy.blocks[4].choice?.labels).toEqual(["Árbol", "Ñandú", "=1+1"])
    expect(copy.blocks[5].choice?.labels).toEqual(["1.00", "1"])
    expect(copy.sav?.map(field => [field.measure, field.decimals])).toEqual(
      [["nominal", 0], ["nominal", 0], ["scale", 2], ["nominal", 0]])
  })

  it("edits the first row without reassigning now unused codes and saves from the original each time", async () => {
    const file = original()
    const source = Buffer.from(await file.arrayBuffer())
    const copy = await openStudioSav(file)
    const changes = new Map([[4, "Ñandú"], [5, "1"], [6, ""]])
    const reviewed = editReview(freshReview(), copy.blocks, changes)
    const previous = revision(reviewed, "undo")
    expect(previous.value.size).toBe(0)
    expect(revision(previous, "redo").value).toEqual(changes)
    await expect(copy.save(new Map([...changes, [14, "9.999"]]))).rejects.toThrow("savValue")
    const blob = await copy.save(reviewed.value)
    const result = Buffer.from(await blob.arrayBuffer())
    const start = result.length - 12 * 8
    expect(result.subarray(0, start)).toEqual(source.subarray(0, start))
    expect(result.subarray(start + 24)).toEqual(source.subarray(start + 24))
    expect([0, 8, 16].map(n => result.readDoubleLE(start + n))).toEqual([2, 2, -Number.MAX_VALUE])
    const imported = await reopen(blob)
    expect(imported.sav).toEqual(copy.sav)
    expect(imported.blocks.slice(4, 8).map(cell => cell.text)).toEqual(["Ñandú", "1", "", ""])
    const back = await imported.save(new Map([[4, "Árbol"], [5, "1.00"], [6, "0.75"]]))
    expect(Buffer.from(await back.arrayBuffer())).toEqual(source)
    const independent = await reopen(await copy.save(new Map([[14, "3.5"]])))
    expect(independent.blocks[4].text).toBe("Árbol")
    expect(independent.blocks[14].text).toBe("3.5")
    expect(Buffer.from(await file.arrayBuffer())).toEqual(source)
  })

  it("preserves negative zero, large integers and the original precision even after clearing all cases", async () => {
    const values = [["Datos", "Zona"], ["999999999999999", "03"], ["-99999999999999.9", "05"],
      ["-0.00000000000001", "03"], ["-0", "05"]]
    const blob = statisticalSav(values)
    const copy = await reopen(blob)
    expect(copy.blocks.map(cell => cell.text)).toEqual(values.flat())
    const empty = await reopen(await copy.save(new Map(copy.blocks.slice(2).map((_, i) => [i + 2, ""]))))
    expect(empty.sav).toEqual(copy.sav)
    expect(empty.blocks.slice(2).every(cell => !cell.text)).toBe(true)
    const restored = await empty.save(new Map(copy.blocks.slice(2).map((cell, i) => [i + 2, cell.text])))
    expect(Buffer.from(await restored.arrayBuffer())).toEqual(Buffer.from(await blob.arrayBuffer()))
  })

  it("rejects new categories, changed headers, unrepresentable numbers and changes with no binary effect", async () => {
    const copy = await openStudioSav(original())
    for (const [index, text] of [[4, "Otro"], [5, "1.0"], [6, "1e2"], [6, "0.123"], [6, "+4"],
      [6, "9999999999999999"]] as const) {
      await expect(copy.save(new Map([[index, text]]))).rejects.toThrow("savValue")
    }
    await expect(copy.save(new Map([[0, "Nuevo"]]))).rejects.toThrow("protected")
    await expect(copy.save(new Map([[7, "Otra"]]))).rejects.toThrow("protected")
    await expect(copy.save(new Map([[10, "-0.00"]]))).rejects.toThrow("noContent")
    expect(() => editReview(freshReview(), copy.blocks, new Map([[4, "Otro"]]))).toThrow("invalidValue")
  })

  it("checks the whole profile including UTF-8, record layout, dictionary codes, exact length and every case", async () => {
    const source = Buffer.from(await original().arrayBuffer())
    for (const name of ["x.por", "x.zsav", "x.sav.txt"]) {
      await expect(openStudioSav(new File([source], name))).rejects.toThrow("savUnsupported")
    }
    for (const bytes of [source.subarray(0, -1), Buffer.concat([source, Buffer.alloc(1)]), Buffer.alloc(2_000_001)]) {
      await expect(reopen(new Blob([bytes]))).rejects.toThrow("savUnsupported")
    }
    const start = source.length - 12 * 8
    const code = source.indexOf("Árbol") - 9
    expect(code).toBeGreaterThan(176)
    for (const offset of [0, 25, 68, 72, 76, 80, 92, 176, 192, 208, 212, code, code + 8, start - 8]) {
      const bytes = Buffer.from(source)
      bytes[offset] = 255
      await expect(reopen(new Blob([bytes]))).rejects.toThrow("savUnsupported")
    }
    for (const [offset, number] of [[0, 0], [0, 4], [0, 1.5], [8, -1], [16, 0.123], [16, Infinity],
      [16, NaN], [24, 1]]) {
      const bytes = Buffer.from(source)
      bytes.writeDoubleLE(number, start + offset)
      await expect(reopen(new Blob([bytes]))).rejects.toThrow("savUnsupported")
    }
  })
})
