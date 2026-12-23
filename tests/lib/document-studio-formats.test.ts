import { describe, expect, it } from "vitest"
import { FORMAT_GROUPS, OPEN_EXTENSIONS, WRITE_FORMATS } from "@/lib/documents/model"
import { createDocument, openDocumentBytes, resultFile } from "@/lib/documents/studio"
import { decodeText } from "@/lib/documents/structured-text"

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer
function read(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
const textFormats = FORMAT_GROUPS.slice(1).flatMap<string>(group => group.formats).filter(ext => ext !== "ipynb")
const examples: Record<string, string> = {
  json: '{"año": 2026}', jsonl: '{"año": 2026}\n{"año": 2030}\n', ndjson: '{"año": 2026}\n{"año": 2030}\n',
  xml: "<dato>2026</dato>", qdc: '<CodeBook xmlns="urn:QDA-XML:codebook:1.0"><Codes><Code name="2026" /></Codes></CodeBook>',
  csv: "Año,Mes\r\n2026,Enero\r\n", tsv: "Año\tMes\r\n2026\tEnero\r\n",
  py: 'print("año 2026")\n', js: 'const year = 2026\n', sps: '* Informe 2026.\n',
  html: '<h1>Año 2026</h1>', bib: '@book{ejemplo,year={2026}}', sql: "SELECT 2026;",
  vtt: "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nAño 2026\n",
}

describe("one catalog for local document creation and editing", () => {
  it("lists the same 48 distinct extensions in both directions", () => {
    expect([...new Set(WRITE_FORMATS)]).toHaveLength(48)
    expect(OPEN_EXTENSIONS.split(",")).toEqual(WRITE_FORMATS.map(format => "." + format))
    expect(textFormats).toHaveLength(38)
  })
  it.each(textFormats)("round trips .%s as UTF-8, preserving the original bytes", async extension => {
    const format = WRITE_FORMATS.find(item => item === extension)!
    const text = examples[extension] ?? "Año 2026 · referencia\n"
    const original = resultFile(await createDocument(format, text), "Entrega", format, false)
    expect(original.name).toBe("Entrega." + extension)
    const source = await read(original)
    const doc = await openDocumentBytes(original.name, source)
    const index = doc.blocks.findIndex(block => block.text.includes("2026"))
    expect(index).toBeGreaterThanOrEqual(0)
    const output = await doc.save(new Map([[index, doc.blocks[index].text.replace("2026", "2027")]]))
    const copy = resultFile(output, original.name, format, true)
    expect(copy.name).toBe("Entrega-v2." + extension)
    const exported = await read(copy)
    expect(decodeText(exported)).toBe(text.replace("2026", "2027"))
    expect((await openDocumentBytes(copy.name, exported)).blocks[index].text).toContain("2027")
    expect(decodeText(source)).toBe(text)
  })
  it("retains mixed line endings around changes and applies the source convention to insertions", async () => {
    const source = "\ufeffTítulo\r\ncentro\nfin\rotro\r\n"
    const input = bytes(source)
    const doc = await openDocumentBytes("mi-código.py", input)
    const edit = (text: string) => doc.save(new Map([[0, text]])).then(read).then(decodeText)
    expect(await edit("Título\nmedio\nfin\notro\n")).toBe(source.replace("centro", "medio"))
    expect(await edit("Título\ncentro\nnuevo\nfin\notro\n")).toBe("\ufeffTítulo\r\ncentro\nnuevo\r\nfin\rotro\r\n")
    expect(await edit("Título\nfin\notro\n")).toBe("\ufeffTítulo\r\nfin\rotro\r\n")
    expect(decodeText(input)).toBe(source)
  })
  it("checks each JSON Lines record in both directions and rejects unsupported binaries", async () => {
    await expect(createDocument("jsonl", '{"a":1}\n{')).rejects.toThrow("invalidJson")
    const doc = await openDocumentBytes("filas.ndjson", bytes('{"a":1}\n'))
    await expect(doc.save(new Map([[0, '{"a":1}\n[bad]']]))).rejects.toThrow("invalidJson")
    await expect(openDocumentBytes("archivo.bin", bytes("datos"))).rejects.toThrow("unsupported")
    await expect(openDocumentBytes("error.sql", new Uint8Array([255, 254, 253]).buffer)).rejects.toThrow("encoding")
  })
})
