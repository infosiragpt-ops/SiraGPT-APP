// @vitest-environment node
import { createRequire } from "node:module"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { createDocument, openDocument, resultFile } from "@/lib/documents/studio"

const server = createRequire(join(process.cwd(), "package.json"))("./backend/src/services/sira/generators/rtf.js")
const open = (input: string | Blob | Uint8Array<ArrayBuffer>) => openDocument(new File([input], "Notas.RTF"))
const values = async (input: Parameters<typeof open>[0]) => (await open(input)).blocks.map(b => b.text)
const header = "{\\rtf1\\ansi\\ansicpg1252\\uc1"
const font = "{\\fonttbl{\\f0\\froman Times New Roman;}}"

describe("bounded RTF text editing", () => {
  it("creates native paragraphs, braces, quotes, literal control text and surrogate pairs", async () => {
    const input = "Prueba {\\b literal} y Ñ\t💡\r\n\r\n中文 € — cierre\n"
    const blob = await createDocument("rtf", input)
    expect(blob.type).toBe("application/rtf")
    expect(await blob.text()).toMatch(/^\{\\rtf1\\ansi/)
    expect(Array.from(new Uint8Array(await blob.arrayBuffer())).every(b => b < 128)).toBe(true)
    expect(await values(blob)).toEqual(input.replace(/\r\n/g, "\n").split("\n"))
    expect(resultFile(blob, "Ensayo.RTF", "rtf", true).name).toBe("Ensayo-v2.rtf")
  })
  it("reads the server writer's actual bold headings and edits only one occurrence", async () => {
    const { buffer } = server.generateRtf({ title: "Informe", sections: [
      { heading: "Primera", body: "Repetido €" }, { heading: "Segunda", body: "Repetido €" },
    ] })
    const original = Buffer.from(buffer)
    const doc = await open(buffer)
    const matches = doc.blocks.flatMap((b, i) => b.text === "Repetido €" ? [i] : [])
    expect(matches).toHaveLength(2)
    expect(doc.blocks[matches[0]].location).not.toBe(doc.blocks[matches[1]].location)
    const copy = await doc.save(new Map([[matches[1], "Segundo 💡"]]))
    const reopened = await values(copy)
    expect(reopened[matches[0]]).toBe("Repetido €")
    expect(reopened[matches[1]]).toBe("Segundo 💡")
    expect(await copy.text()).toContain("{\\b\\fs28 Segunda}")
    expect(buffer).toEqual(original)
  })
  it("preserves the metadata, style groups, empty paragraphs and untouched bytes on every export", async () => {
    const prefix = header + font + "{\\info{\\title Privado}{\\author Otro}}{\\*\\generator Test;}\\pard "
    const source = prefix + "Zona {\\i Norte} y {\\b Norte}\\par\\par " +
      "{\\cf2\\b \\u193\\'c1rbol}\\tab \\u8364\\'80\\line \\ldblquote 12\\rdblquote\\par}"
    const doc = await open(source)
    expect(doc.blocks.map(b => b.text)).toEqual(["Zona Norte y Norte", "", "Árbol\t€\n“12”"])
    const first = await doc.save(new Map([[0, "Zona Norte y Sur"], [1, "Vacío"], [2, "Año\t€\n“12”"]]))
    const raw = await first.text()
    expect(raw.startsWith(prefix + "Zona {\\i Norte} y {\\b ")).toBe(true)
    expect(raw).toContain("{\\cf2\\b ")
    expect(await values(first)).toEqual(["Zona Norte y Sur", "Vacío", "Año\t€\n“12”"])
    const second = await doc.save(new Map([[1, "Dos"]]))
    expect(await values(second)).toEqual(["Zona Norte y Norte", "Dos", "Árbol\t€\n“12”"])
    await expect(doc.save(new Map([[4, "Otro"]]))).rejects.toMatchObject({ code: "invalid" })
    await expect(doc.save(new Map([[1, ""]]))).rejects.toMatchObject({ code: "noContent" })
  })
  it("understands scoped fallback widths and keeps each Windows-1252 byte outside the changed run", async () => {
    const source = header + "Caf" + String.fromCharCode(233) + " \\'80\\par{\\uc0\\u233}{\\uc2\\u209XY}\\u8212?\\par 3}"
    const bytes = Uint8Array.from(source, c => c.charCodeAt(0))
    const doc = await open(bytes)
    expect(doc.blocks.map(b => b.text)).toEqual(["Café €", "éÑ—", "3"])
    const copy = await doc.save(new Map([[2, "4"]]))
    const at = source.indexOf("Caf") + 3
    expect(new Uint8Array(await copy.arrayBuffer())[at]).toBe(233)
    expect(await values(copy)).toEqual(["Café €", "éÑ—", "4"])
  })
  it("escapes inserted controls and keeps multiline changes in their original paragraph", async () => {
    const doc = await open(header + "Uno\\par Dos\\par Tres}")
    const value = "}{\\field{\\*\\fldinst LINK}}\\par\nLínea\tcon llave {"
    const copy = await doc.save(new Map([[1, value], [2, ""]]))
    expect(await values(copy)).toEqual(["Uno", value, ""])
  })
  it.each([
    "texto plano", "{\\rtf1\\mac abc}", header + "a", header + "a}trailing", header + "a}{\\rtf1\\ansi Dos}",
    header + "\\ansicpg932 Texto}",
    header + "{\\fonttbl{\\f4\\fcharset128 Asian;}}\\f4 \\'82\\'6c}",
    header + "\\deff1{\\fonttbl{\\f1\\cpg1251 Cyrillic;}}\\plain \\'E0}", header + "\\uc9 Texto}", header + "\\u123}", header + "\\'zz}",
    header + "A{\\field{\\*\\fldinst LINK}{\\fldrslt título}}}", header + "{\\*\\unknown test}A}",
    header + "{\\pict 00}A}", header + "\\bin4 test}", header + "{\\*\\object test}A}",
    header + "\\v privado\\v0 visible}", header + "{\\info{\\object test}}A}", header + "\\deleted old}",
    header + "\\intbl A\\cell\\row}", header + "\\u-100000?}", header + "\\u-10179?}", header + "A\0B}",
    header + "{".repeat(129) + "a" + "}".repeat(130), header + "A\\par ".repeat(12001) + "}",
  ])("refuses malformed, active or unsupported content %#", async source => {
    await expect(open(source)).rejects.toMatchObject({ name: "DocumentProblem" })
  })
})
